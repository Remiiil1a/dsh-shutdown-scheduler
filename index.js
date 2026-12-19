/**
 * Host half of `dsh-shutdown-scheduler`.
 *
 * Adds a scheduler for system shutdown, restart, and user logout to the
 * Harness host process:
 *
 *  - `arm`      starts the selected action with a grace delay (default 180 s):
 *               shutdown and restart issue their OS command now; logout keeps
 *               a plugin-owned countdown and issues its command at the deadline.
 *  - `schedule` starts that action at a wall-clock time or after a delay.
 *  - `taskEnd`  starts it once the next agent turn has actually finished.
 *  - `cancel`   rescinds an OS countdown before the deadline, or clears a
 *               logout timer before it fires.
 *
 * The OS owns the shutdown/restart countdown once its command is issued:
 * `shutdown /s /t 180` on Windows, `shutdown -h +N` elsewhere. The plugin owns
 * the logout countdown, so leaving the Host cancels it. This host half keeps
 * the mirror state the Client renders.
 *
 * The Client half talks to this file over one fenced HTTP route, because an
 * installed bundle's browser half has no package-private RPC bridge.
 */

import { execFile } from 'node:child_process'
import { userInfo } from 'node:os'

/** HTTP path prefix owned by this plugin. */
const ROUTE_PREFIX = '/dsh-shutdown'

/** Largest accepted request body. */
const BODY_LIMIT = 64 * 1024

const ACTIONS = ['shutdown', 'restart', 'logout']
const MAC_LOGOUT = 'tell application "loginwindow" to \u00abevent aevtrlgo\u00bb'

/** Tunables a Loader row `config` may override. */
const DEFAULTS = {
	/** Grace delay in seconds; also the logout countdown. */
	graceSeconds: 180,
	/** Simulate instead of running the command; togglable at runtime. */
	dryRun: false,
	/** Executable for the shutdown command (default: platform `shutdown`). */
	startBinary: '',
	/** Executable for the abort command (default: platform `shutdown`). */
	cancelBinary: '',
	/** Explicit argv for the shutdown command; `null` uses the platform default. */
	startArgs: null,
	/** Explicit argv for the abort command; `null` uses the platform default. */
	cancelArgs: null,
	/** Executable / argv overrides for restart. */
	restartBinary: '',
	restartArgs: null,
	/** Executable / argv overrides for logout. */
	logoutBinary: '',
	logoutArgs: null,
	/** Windows `/c` comment shown in the pending shutdown / restart notice. */
	comment: 'DeepSeek Harness scheduled shutdown or restart. Run "shutdown /a" to cancel.',
}

/** An error carrying the wire code the Client surfaces. */
class ApiError extends Error {
	constructor(code, message) {
		super(message)
		this.code = code
	}
}

/**
 * Validate an action name from a request.
 * @param value - untrusted payload field.
 * @returns a valid action.
 */
function parseAction(value) {
	if (!ACTIONS.includes(value)) throw new ApiError('bad-argument', `unknown action ${JSON.stringify(value)}`)
	return value
}

/**
 * Resolve the effective tunables from a Loader row config.
 * @param config - raw row config, possibly undefined.
 * @returns the resolved tunables.
 */
function resolveConfig(config) {
	const raw = config !== null && typeof config === 'object' ? config : {}
	const grace = Number(raw.graceSeconds)
	return {
		graceSeconds: Number.isFinite(grace) && grace >= 0 ? Math.min(Math.floor(grace), 86400) : DEFAULTS.graceSeconds,
		dryRun: raw.dryRun === true,
		startBinary: typeof raw.startBinary === 'string' && raw.startBinary !== '' ? raw.startBinary : '',
		cancelBinary: typeof raw.cancelBinary === 'string' && raw.cancelBinary !== '' ? raw.cancelBinary : '',
		startArgs: Array.isArray(raw.startArgs) ? raw.startArgs.map(String) : null,
		cancelArgs: Array.isArray(raw.cancelArgs) ? raw.cancelArgs.map(String) : null,
		restartBinary: typeof raw.restartBinary === 'string' && raw.restartBinary !== '' ? raw.restartBinary : '',
		restartArgs: Array.isArray(raw.restartArgs) ? raw.restartArgs.map(String) : null,
		logoutBinary: typeof raw.logoutBinary === 'string' && raw.logoutBinary !== '' ? raw.logoutBinary : '',
		logoutArgs: Array.isArray(raw.logoutArgs) ? raw.logoutArgs.map(String) : null,
		comment: typeof raw.comment === 'string' && raw.comment !== '' ? raw.comment : DEFAULTS.comment,
	}
}

/** Whether this host is Windows. */
function isWindows() {
	return process.platform === 'win32'
}

/**
 * Render one command as a single readable line.
 * @param binary - executable name or path.
 * @param args - argv passed to it.
 * @returns the display form, with spaced arguments quoted.
 */
function commandLine(binary, args) {
	return [binary, ...args]
		.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part))
		.join(' ')
}

/**
 * Decide whether one request may reach this plugin's route: the browser must
 * have sent it from the same origin the page was served from. A cross-site
 * request is refused, which is what stops a foreign page from powering the
 * machine off through a form post.
 * @param req - node HTTP request.
 * @returns whether the request is same-origin.
 */
function isTrustedRequest(req) {
	const host = req.headers.host
	if (typeof host !== 'string' || host === '') return false
	if (req.headers['sec-fetch-site'] === 'cross-site') return false
	const origin = req.headers.origin
	if (origin === undefined) return true
	try {
		const parsed = new URL(origin)
		return parsed.host === host
	} catch {
		return false
	}
}

/**
 * Read and parse a JSON request body.
 * @param req - node HTTP request.
 * @returns the parsed body, or an empty object for an empty body.
 * @throws {ApiError} when the body is too large or is not JSON.
 */
async function readJson(req) {
	const chunks = []
	let size = 0
	for await (const chunk of req) {
		size += chunk.length
		if (size > BODY_LIMIT) throw new ApiError('body-too-large', 'request body exceeds 64 KiB')
		chunks.push(chunk)
	}
	if (size === 0) return {}
	try {
		const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
		return parsed !== null && typeof parsed === 'object' ? parsed : {}
	} catch {
		throw new ApiError('bad-json', 'request body is not JSON')
	}
}

/**
 * Write one JSON response.
 * @param res - node HTTP response.
 * @param status - HTTP status code.
 * @param body - JSON-serializable payload.
 */
function send(res, status, body) {
	const text = JSON.stringify(body)
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(text),
		'cache-control': 'no-store',
	})
	res.end(text)
}

/** Format a millisecond remainder as `m:ss` for the wire. */
function formatRemaining(ms) {
	const total = Math.max(0, Math.ceil(ms / 1000))
	const minutes = Math.floor(total / 60)
	const seconds = total % 60
	return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/**
 * Host half body.
 * @param ctx - host plugin context; must carry `webServer`.
 * @param config - Loader row config.
 */
export function apply(ctx, config) {
	const cfg = resolveConfig(config)
	const grace = cfg.graceSeconds

	/** Mirror state the Client renders; the OS or plugin owns the real countdown. */
	const state = {
		action: 'shutdown',
		phase: 'idle',
		source: null,
		deadlineAt: 0,
		scheduleAt: 0,
		scheduleLabel: '',
		scheduleSource: null,
		taskEndEnabled: false,
		taskSeen: false,
		dryRun: cfg.dryRun,
		commandIssued: false,
		executing: false,
		lastEvent: 'ready',
		lastEventAt: Date.now(),
		lastCommand: null,
		lastError: null,
		/** Agent lifecycle transitions observed since this host half loaded. */
		agentTransitions: { running: 0, idle: 0 },
		lastAgentEventAt: 0,
	}

	let scheduleTimer = null
	let graceTimer = null
	let scheduleToken = 0
	let graceToken = 0
	let commandChain = Promise.resolve()

	/**
	 * Serialise every operation that can issue, abort, or schedule a command.
	 * A browser request can arrive while a timer is already issuing the logout
	 * command, when no synchronous `executing` flag could have prevented it.
	 */
	function exclusive(work) {
		const run = commandChain.then(work, work)
		commandChain = run.then(() => {}, () => {})
		return run
	}

	/** Queue a wire method; always returns a Promise for the handler. */
	function queued(method) {
		return (payload) => {
			if (state.executing) return Promise.reject(new ApiError('in-progress', 'the logout command is already being issued'))
			return exclusive(() => method(payload))
		}
	}

	function planFor(action) {
		if (action === 'restart') {
			const binary = cfg.restartBinary !== '' ? cfg.restartBinary : 'shutdown'
			if (cfg.restartArgs !== null) return { binary, args: cfg.restartArgs }
			if (isWindows()) return { binary, args: ['/r', '/t', String(grace), '/c', cfg.comment] }
			return { binary, args: ['-r', `+${Math.max(1, Math.ceil(grace / 60))}`] }
		}
		if (action === 'logout') {
			const defaultBinary = isWindows() ? 'shutdown' : (process.platform === 'darwin' ? 'osascript' : 'loginctl')
			const binary = cfg.logoutBinary !== '' ? cfg.logoutBinary : defaultBinary
			if (cfg.logoutArgs !== null) return { binary, args: cfg.logoutArgs }
			if (isWindows()) return { binary, args: ['/l'] }
			if (process.platform === 'darwin') return { binary, args: ['-e', MAC_LOGOUT] }
			return { binary, args: ['terminate-user', userInfo().username] }
		}
		const binary = cfg.startBinary !== '' ? cfg.startBinary : 'shutdown'
		if (cfg.startArgs !== null) return { binary, args: cfg.startArgs }
		if (isWindows()) return { binary, args: ['/s', '/t', String(grace), '/c', cfg.comment] }
		return { binary, args: ['-h', `+${Math.max(1, Math.ceil(grace / 60))}`] }
	}

	function cancelPlan(action) {
		if (action === 'logout') return null
		const mac = process.platform === 'darwin'
		const binary = cfg.cancelBinary !== '' ? cfg.cancelBinary : (mac ? 'killall' : 'shutdown')
		if (cfg.cancelArgs !== null) return { binary, args: cfg.cancelArgs }
		if (isWindows()) return { binary, args: ['/a'] }
		if (mac && binary === 'killall') return { binary, args: ['shutdown'] }
		return { binary, args: ['-c'] }
	}

	function assertNotExecuting() {
		if (state.executing) throw new ApiError('in-progress', 'the logout command is already being issued')
	}

	function armGraceTimer(work = state.action === 'logout' ? onLogoutDeadline : onGraceElapsed, delay = state.deadlineAt - Date.now()) {
		const token = ++graceToken
		graceTimer = setTimeout(() => {
			graceTimer = null
			if (token !== graceToken) return
			void exclusive(() => {
				if (token !== graceToken) return
				return work()
			}).catch((error) => {
				ctx.logger?.warn?.(`dsh-shutdown-scheduler: deadline handler failed: ${error instanceof Error ? error.message : String(error)}`)
			})
		}, Math.max(0, delay))
	}

	function clearScheduleTimer() {
		scheduleToken += 1
		if (scheduleTimer !== null) {
			clearTimeout(scheduleTimer)
			scheduleTimer = null
		}
	}

	function clearGraceTimer() {
		graceToken += 1
		if (graceTimer !== null) {
			clearTimeout(graceTimer)
			graceTimer = null
		}
	}


	/**
	 * Run one command, or record it without running when simulating.
	 * @param spec - executable and argv.
	 * @param simulate - record only; defaults to the current switch.
	 * @returns the outcome, including the display line.
	 */
	function runCommand(spec, simulate = state.dryRun) {
		const line = commandLine(spec.binary, spec.args)
		if (simulate) {
			state.lastCommand = { line, ok: true, error: null, at: Date.now(), dryRun: true }
			return Promise.resolve({ ok: true, line, error: null, dryRun: true })
		}
		return new Promise((resolve) => {
			execFile(spec.binary, spec.args, { windowsHide: true, timeout: 15000 }, (error, _stdout, stderr) => {
				const detail = error === null
					? null
					: (typeof stderr === 'string' && stderr.trim() !== '' ? stderr.trim() : error.message)
				state.lastCommand = { line, ok: error === null, error: detail, at: Date.now(), dryRun: false }
				if (error !== null) state.lastError = detail
				resolve({ ok: error === null, line, error: detail, dryRun: false })
			})
		})
	}

	/**
	 * Rescind the OS-level countdown this plugin issued.
	 * @returns the command outcome, or `null` when nothing was issued.
	 */
	async function abortIssuedShutdown() {
		if (!state.commandIssued) return null
		const plan = cancelPlan(state.action)
		if (plan === null) return null
		// A real OS countdown must be cancelled for real even after simulation
		// was switched on following a failed abort.
		const outcome = await runCommand(plan, false)
		if (outcome.ok) state.commandIssued = false
		return outcome
	}

	/** The wire projection of the mirror state. */
	function snapshot() {
		const now = Date.now()
		const remainingMs = state.phase === 'countdown' ? Math.max(0, state.deadlineAt - now) : 0
		const start = planFor(state.action)
		const cancel = cancelPlan(state.action)
		return {
			action: state.action,
			phase: state.phase,
			source: state.source,
			graceSeconds: grace,
			remainingMs,
			remaining: remainingMs > 0 ? formatRemaining(remainingMs) : '0:00',
			scheduledInMs: state.phase === 'scheduled' ? Math.max(0, state.scheduleAt - now) : 0,
			scheduledAt: state.phase === 'scheduled' ? state.scheduleAt : 0,
			scheduleLabel: state.scheduleLabel,
			scheduleSource: state.scheduleSource,
			taskEndEnabled: state.taskEndEnabled,
			taskSeen: state.taskSeen,
			runningAgents: countRunning(),
			agentTransitions: { ...state.agentTransitions },
			lastAgentEventAt: state.lastAgentEventAt,
			dryRun: state.dryRun,
			platform: process.platform,
			startCommandLine: commandLine(start.binary, start.args),
			cancelCommandLine: cancel === null ? null : commandLine(cancel.binary, cancel.args),
			lastEvent: state.lastEvent,
			lastEventAt: state.lastEventAt,
			lastCommand: state.lastCommand,
			lastError: state.lastError,
		}
	}

	/** The OS-owned grace window elapsed, so the scheduled OS action is due. */
	function onGraceElapsed() {
		graceTimer = null
		if (state.phase !== 'countdown' || state.action === 'logout') return
		const issued = state.commandIssued
		state.phase = 'idle'
		state.source = null
		state.deadlineAt = 0
		state.commandIssued = false
		state.lastEvent = issued ? 'executed' : 'executed-dry-run'
		state.lastEventAt = Date.now()
		ctx.logger?.info?.(`dsh-shutdown-scheduler: grace window elapsed; the platform ${state.action} command is due now`)
	}

	/** The plugin-owned logout countdown elapsed, so issue logout now. */
	async function onLogoutDeadline() {
		graceTimer = null
		if (state.phase !== 'countdown' || state.action !== 'logout') return
		const plan = planFor('logout')
		state.phase = 'executing'
		state.deadlineAt = 0
		state.executing = true
		try {
			const result = await runCommand(plan)
			state.phase = 'idle'
			state.source = null
			if (result.ok) {
				state.lastError = null
				state.lastEvent = result.dryRun ? 'executed-dry-run' : 'executed'
			} else {
				state.lastEvent = 'execution-failed'
			}
		} catch (error) {
			state.lastError = error instanceof Error ? error.message : String(error)
			state.lastEvent = 'execution-failed'
		} finally {
			state.executing = false
			state.phase = 'idle'
			state.source = null
			state.lastEventAt = Date.now()
		}
	}

	/**
	 * Start a countdown for the selected action. Logout only plans its command
	 * here; shutdown and restart issue theirs immediately.
	 * @param source - manual, schedule, or task-end.
	 * @param requestedAction - optional action to select as part of arming.
	 * @returns the command outcome; for logout this is the plan, not an execution.
	 */
	async function startAction(source, requestedAction) {
		assertNotExecuting()
		const action = parseAction(requestedAction === undefined ? state.action : requestedAction)
		if (action !== state.action && state.phase !== 'idle') {
			throw new ApiError('busy', 'the action cannot change while something is pending')
		}
		if (state.executing) throw new ApiError('in-progress', 'an OS command is still being resolved')
		const previous = { action: state.action, phase: state.phase, source: state.source, deadlineAt: state.deadlineAt }
		clearScheduleTimer()
		clearGraceTimer()
		const abort = await abortIssuedShutdown()
		if (abort !== null && !abort.ok) {
			Object.assign(state, previous)
			if (previous.phase === 'countdown' && previous.deadlineAt > Date.now()) armGraceTimer()
			state.lastEvent = 'cancel-failed'
			state.lastEventAt = Date.now()
			state.lastError = abort.error
			throw new ApiError('cancel-failed', `the pending shutdown could not be rescinded: ${abort.error ?? 'unknown error'}`)
		}
		state.action = action
		if (action === 'logout') {
			if (state.phase === 'executing') {
				state.phase = previous.phase
				throw new ApiError('in-progress', 'an OS command is still being resolved')
			}
			state.phase = 'countdown'
			state.source = source
			state.scheduleAt = 0
			state.scheduleLabel = ''
			state.scheduleSource = null
			state.deadlineAt = Date.now() + grace * 1000
			state.commandIssued = false
			state.lastError = null
			state.lastEvent = 'armed'
			state.lastEventAt = Date.now()
			armGraceTimer(onLogoutDeadline)
			const plan = planFor('logout')
			return { ok: true, line: commandLine(plan.binary, plan.args), error: null, dryRun: state.dryRun }
		}
		const plan = planFor(action)
		const result = await runCommand(plan)
		if (state.phase === 'executing') {
			state.action = previous.action
			throw new ApiError('in-progress', 'an OS command is still being resolved')
		}
		if (!result.ok && !state.dryRun) {
			state.phase = 'idle'
			state.source = null
			state.deadlineAt = 0
			state.scheduleAt = 0
			state.scheduleLabel = ''
			state.scheduleSource = null
			if (previous.phase !== 'scheduled') state.action = previous.action
			state.lastEvent = 'arm-failed'
			state.lastEventAt = Date.now()
			return result
		}
		state.phase = 'countdown'
		state.source = source
		state.scheduleAt = 0
		state.scheduleLabel = ''
		state.scheduleSource = null
		state.deadlineAt = Date.now() + grace * 1000
		state.commandIssued = !result.dryRun
		state.lastError = null
		state.lastEvent = 'armed'
		state.lastEventAt = Date.now()
		armGraceTimer(onGraceElapsed)
		return result
	}

	/**
	 * Clear every pending timer and rescind the issued shutdown.
	 * @param reason - the `lastEvent` value describing why.
	 * @returns whether a countdown was running and how the abort went.
	 */
	async function cancelActive(reason) {
		assertNotExecuting()
		if (state.phase === 'idle' && !state.commandIssued) return { wasCountdown: false, abort: null }
		const previous = {
			action: state.action,
			phase: state.phase,
			source: state.source,
			deadlineAt: state.deadlineAt,
			scheduleAt: state.scheduleAt,
			scheduleLabel: state.scheduleLabel,
			scheduleSource: state.scheduleSource,
			// Kept so a failed abort leaves the issue flag set and the next
			// cancel attempt retries the platform abort instead of skipping it.
			commandIssued: state.commandIssued,
		}
		clearGraceTimer()
		clearScheduleTimer()
		const abort = await abortIssuedShutdown()
		if (abort !== null && !abort.ok) {
			// The platform still holds the countdown: report it instead of
			// pretending the machine is safe.
			Object.assign(state, previous)
			if (previous.phase === 'countdown' && previous.deadlineAt > Date.now()) armGraceTimer()
			state.lastEvent = 'cancel-failed'
			state.lastEventAt = Date.now()
			state.lastError = abort.error
			return { wasCountdown: previous.phase === 'countdown', abort }
		}
		state.action = previous.action
		state.phase = 'idle'
		state.source = null
		state.deadlineAt = 0
		state.scheduleAt = 0
		state.scheduleLabel = ''
		state.scheduleSource = null
		state.lastEvent = reason
		state.lastEventAt = Date.now()
		state.lastError = null
		return { wasCountdown: previous.phase === 'countdown', abort }
	}

	/**
	 * Arm the shutdown at a wall-clock time or after a delay.
	 * @param payload - `{ at: 'HH:MM' }` or `{ inSeconds: number }`.
	 * @returns the refreshed snapshot.
	 */
	async function scheduleAction(payload) {
		assertNotExecuting()
		const at = typeof payload.at === 'string' ? payload.at.trim() : null
		const inSeconds = Number(payload.inSeconds)
		const action = parseAction(payload.action === undefined ? state.action : payload.action)
		if (action !== state.action && state.phase !== 'idle') {
			throw new ApiError('busy', 'the action cannot change while something is pending')
		}
		const now = Date.now()
		let target
		let label = ''
		let source
		if (at !== null) {
			const match = /^(\d{1,2}):(\d{2})$/.exec(at)
			if (match === null) throw new ApiError('bad-argument', 'at must be "HH:MM"')
			const hours = Number(match[1])
			const minutes = Number(match[2])
			if (hours > 23 || minutes > 59) throw new ApiError('bad-argument', 'at must be a valid 24-hour time')
			const when = new Date(now)
			when.setSeconds(0, 0)
			when.setHours(hours, minutes, 0, 0)
			if (when.getTime() <= now) when.setDate(when.getDate() + 1)
			target = when.getTime()
			label = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
			source = 'clock'
		} else if (Number.isFinite(inSeconds) && inSeconds > 0) {
			target = now + Math.min(Math.floor(inSeconds), 30 * 24 * 3600) * 1000
			source = 'delay'
		} else {
			throw new ApiError('bad-argument', 'payload needs { at: "HH:MM" } or { inSeconds: n }')
		}
		const cleared = await cancelActive('rescheduled')
		if (cleared.abort !== null && !cleared.abort.ok) {
			// The platform still holds the previous countdown; refuse the new
			// schedule instead of reporting a state the machine is not in.
			throw new ApiError('cancel-failed', `the pending shutdown could not be rescinded: ${cleared.abort.error ?? 'unknown error'}`)
		}
		state.action = action
		state.phase = 'scheduled'
		state.source = null
		state.scheduleAt = target
		state.scheduleLabel = label
		state.scheduleSource = source
		state.lastEvent = 'scheduled'
		state.lastEventAt = Date.now()
		state.lastError = null
		const token = scheduleToken
		scheduleTimer = setTimeout(() => {
			scheduleTimer = null
			if (token !== scheduleToken) return
			void exclusive(() => {
				if (token !== scheduleToken || state.phase !== 'scheduled') return
				state.scheduleAt = 0
				return startAction('schedule')
			}).catch(() => {})
		}, Math.max(0, target - Date.now()))
		return snapshot()
	}

	/** Whether any live agent other than `exclude` is still running. */
	function othersRunning(exclude) {
		const agents = ctx.get('agents')
		if (agents === undefined || agents === null) return false
		try {
			return agents.list().some((agent) => agent !== exclude && agent.status === 'running')
		} catch {
			return false
		}
	}

	/** How many live agents the host currently reports as running. */
	function countRunning() {
		const agents = ctx.get('agents')
		if (agents === undefined || agents === null) return 0
		try {
			return agents.list().filter((agent) => agent.status === 'running').length
		} catch {
			return 0
		}
	}

	/** Whether any live agent is running. */
	function anyRunning() {
		return othersRunning(undefined)
	}

	/**
	 * Select the action used by future arms, schedules, and task-end triggers.
	 * @param payload - `{ action: 'shutdown' | 'restart' | 'logout' }`.
	 * @returns the refreshed snapshot.
	 */
	function setAction(payload) {
		assertNotExecuting()
		const action = parseAction(payload?.action)
		if (state.phase !== 'idle' && action !== state.action) {
			throw new ApiError('busy', 'the action cannot change while something is pending')
		}
		if (action !== state.action) {
			state.action = action
			state.lastEvent = 'action-changed'
			state.lastError = null
		}
		state.lastEventAt = Date.now()
		return snapshot()
	}

	/**
	 * Enable or disable shutdown-after-task-end.
	 * @param enabled - the new switch value.
	 * @returns the refreshed snapshot.
	 */
	function setTaskEnd(enabled) {
		assertNotExecuting()
		state.taskEndEnabled = enabled === true
		if (!state.taskEndEnabled) {
			state.taskSeen = false
		} else if (anyRunning()) {
			// A task is mid-flight: its end is the trigger.
			state.taskSeen = true
		}
		state.lastEvent = state.taskEndEnabled ? 'task-end-enabled' : 'task-end-disabled'
		state.lastEventAt = Date.now()
		return snapshot()
	}

	/**
	 * Switch simulation mode; any pending shutdown is rescinded first so the
	 * toggle can never leave a real command armed while reporting simulation.
	 * @param enabled - the new switch value.
	 * @returns the refreshed snapshot.
	 */
	async function setDryRun(enabled) {
		assertNotExecuting()
		const cleared = await cancelActive('dry-run-changed')
		if (cleared.abort === null || cleared.abort.ok) {
			state.dryRun = enabled === true
			state.lastEvent = state.dryRun ? 'dry-run-enabled' : 'dry-run-disabled'
			state.lastEventAt = Date.now()
		}
		return snapshot()
	}

	/**
	 * Observe agent lifecycle transitions for the task-end trigger.
	 * @param payload - the `agent/status` payload.
	 */
	function onAgentStatus(payload) {
		const status = payload?.status
		const agent = payload?.agent
		if (status === 'running') {
			state.agentTransitions.running += 1
			state.lastAgentEventAt = Date.now()
			if (state.taskEndEnabled) state.taskSeen = true
			if (state.phase === 'countdown' && state.source === 'task-end') {
				void exclusive(() => {
					if (state.phase === 'countdown' && state.source === 'task-end') return cancelActive('task-started')
				}).catch(() => {})
			}
			return
		}
		if (status !== 'idle') return
		state.agentTransitions.idle += 1
		state.lastAgentEventAt = Date.now()
		if (!state.taskEndEnabled || !state.taskSeen) return
		if (state.phase !== 'idle') return
		if (othersRunning(agent)) return
		void exclusive(() => {
			if (state.phase !== 'idle' || !state.taskEndEnabled || !state.taskSeen || othersRunning(agent)) return
			state.taskSeen = false
			return startAction('task-end')
		}).catch(() => {})
	}

	/** Wire methods the Client half may call. */
	const methods = {
		state: () => snapshot(),
		arm: queued(async (payload) => {
			if (payload !== null && payload !== undefined && typeof payload?.action !== 'string') {
				throw new ApiError('bad-argument', 'arm payload must be an object')
			}
			await startAction('manual', payload?.action)
			return snapshot()
		}),
		schedule: queued((payload) => scheduleAction(payload ?? {})),
		cancel: queued(async () => {
			const outcome = await cancelActive('cancelled')
			return { ...snapshot(), wasCountdown: outcome.wasCountdown }
		}),
		setAction: queued((payload) => setAction(payload)),
		setTaskEnd: queued((payload) => setTaskEnd(payload?.enabled)),
		setDryRun: queued((payload) => setDryRun(payload?.enabled)),
	}

	/**
	 * The single fenced route: one JSON `{ method, payload }` envelope in, one
	 * `{ ok, value | error }` envelope out.
	 * @param req - node HTTP request.
	 * @param res - node HTTP response.
	 */
	async function handleRequest(req, res) {
		if (!isTrustedRequest(req)) {
			send(res, 403, { ok: false, error: { code: 'forbidden', message: 'forbidden' } })
			return
		}
		if (req.method !== 'POST') {
			send(res, 405, { ok: false, error: { code: 'method-not-allowed', message: 'POST only' } })
			return
		}
		try {
			const body = await readJson(req)
			const method = Object.hasOwn(methods, body.method) ? methods[body.method] : undefined
			if (method === undefined) {
				throw new ApiError('unknown-method', `unknown method ${JSON.stringify(body.method)}`)
			}
			const value = await method(body.payload)
			send(res, 200, { ok: true, value })
		} catch (error) {
			const code = error instanceof ApiError ? error.code : 'internal'
			const message = error instanceof Error ? error.message : String(error)
			if (code === 'internal') ctx.logger?.warn?.(`dsh-shutdown-scheduler: ${message}`)
			send(res, code === 'internal' ? 500 : 400, { ok: false, error: { code, message } })
		}
	}

	ctx.effect(
		() => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handleRequest }),
		'dsh-shutdown-scheduler: control route',
	)
	ctx.effect(() => ctx.on('agent/status', onAgentStatus), 'dsh-shutdown-scheduler: task-end trigger')
	ctx.effect(() => () => {
		clearScheduleTimer()
		clearGraceTimer()
	}, 'dsh-shutdown-scheduler: timer teardown')
}

/** This host half cannot work without the HTTP carrier. */
export const inject = ['webServer']
