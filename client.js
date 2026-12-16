/**
 * Client half of `dsh-shutdown-scheduler`.
 *
 * Registers one page in the sidebar's global panel list and the matching
 * `main` panel. There is no settings.section entry. The page picks between
 * shutdown, restart, and logout, then shows the live countdown, immediate and
 * delayed starts, a wall-clock schedule, the task-end trigger, and simulation.
 *
 * The host half owns every command; this file only renders its state and
 * posts one JSON envelope to `/dsh-shutdown/api`.
 */

window.__ModuleLoader__.load({
	id: 'dsh-shutdown-scheduler',
	factory(require) {
		const React = require('react')
		const h = React.createElement

		/** The host half's single route. */
		const API = '/dsh-shutdown/api'
		/** Locale namespace owned by this plugin. */
		const NS = 'dsh-shutdown-scheduler'
		/** Main-panel key; the sidebar row registers under the same id. */
		const PANEL_ID = 'shutdown'
		const ACTION_IDS = ['shutdown', 'restart', 'logout']

		/** Select the locale key for one action. */
		function actionKey(prefix, action) {
			return prefix + action.charAt(0).toUpperCase() + action.slice(1)
		}

		/** Older host snapshots did not carry an action. */
		function actionOf(state) {
			return ACTION_IDS.includes(state.action) ? state.action : 'shutdown'
		}

		const ZH = {
			nav: '电源与会话',
			sidebarLabel: '关机',
			pageIntro: '选择关机、重启或注销登录，立即倒计时、延时或定时执行；倒计时结束前可取消。',
			actionTitle: '执行操作',
			actionDesc: '选定后，下面的立即、延时、定时和任务结束触发都作用于该操作。',
			actionShutdown: '关机',
			actionShutdownDesc: '给系统下达关机命令，经过延时后关闭计算机。',
			actionRestart: '重启',
			actionRestartDesc: '给系统下达重启命令，经过延时后重新启动计算机。',
			actionLogout: '注销登录',
			actionLogoutDesc: '结束当前用户的会话，不关闭计算机电源。',
			bannerAction: '当前操作：{action}',
			loading: '正在读取操作状态…',
			unreachable: '无法连接 Harness 主机：{message}',
			retry: '重试',
			statusIdle: '当前没有计划中的操作。',
			statusTitle: '操作状态',
			statusScheduledClock: '已计划：{time}（{when}）执行{action}',
			statusScheduledDelay: '{when}后执行{action}',
			statusCountdown: '{action}倒计时',
			statusExecuting: '正在执行{action}…',
			countdownHint: '时间到后自动执行{action}，无需确认。',
			logoutCountdownHint: '倒计时由本插件维护；到点后自动执行注销。若 Harness 主机退出，计时会取消。',
			whenIn: '{duration}后',
			whenToday: '今天',
			whenTomorrow: '明天',
			sourceManual: '手动触发',
			sourceSchedule: '定时触发',
			sourceTaskEnd: '任务结束触发',
			lastEventArmedShutdown: '关机命令已下达',
			lastEventArmedRestart: '重启命令已下达',
			lastEventArmedLogout: '注销倒计时已开始，到点后执行注销',
			lastEventScheduled: '已设定{action}',
			lastEventCancelled: '已取消{action}',
			lastEventRescheduled: '已重新设定{action}',
			lastEventCancelFailed: '取消失败，原计划仍需处理',
			lastEventActionChanged: '已切换操作；尚未安排新的执行',
			lastEventExecuted: '已完成{action}',
			lastEventExecutedDry: '演练已完成（未真正执行{action}）',
			lastEventArmFailed: '{action}命令执行失败',
			lastEventExecutionFailed: '{action}命令执行失败',
			lastEventTaskStarted: '检测到新任务，已取消任务结束触发',
			cancel: '取消{action}',
			cancelSchedule: '取消定时',
			armTitle: '{action}',
			armDesc: '已选择{action}：{grace}后自动执行，期间可随时取消。',
			armButton: '开始倒计时',
			delayTitle: '延时{action}',
			delayDesc: '设定一个相对时间，到点后开始{action}，再经过{grace}的延时自动执行。',
			delay30: '+30 分钟',
			delay60: '+1 小时',
			delay120: '+2 小时',
			scheduleTitle: '定时{action}',
			scheduleDesc: '到达设定时间后开始{action}，再经过{grace}的延时自动执行。',
			scheduleButton: '设定定时',
			taskEndTitle: '任务结束后{action}',
			taskEndDesc: '开启后，当下一个任务运行结束、且没有其他任务在运行时，自动开始{action}。',
			taskEndWaiting: '已开启，等待任务结束…',
			taskEndRunning: '已开启，当前有 {count} 个任务运行中，等它们结束后执行。',
			taskEndIdle: '已开启，尚未检测到运行中的任务；下一个任务结束时会开始。',
			dryRunTitle: '安全演练',
			dryRunDesc: '开启后只记录将要执行的命令，不会真正执行{action}；切换时会先尝试取消待执行的计划，取消失败则保持原设置。',
			commandTitle: '当前平台命令',
			commandCancel: '取消命令',
			commandUnavailable: '无（此操作由插件计时）',
			lastError: '最后一次错误：{message}',
			busy: '处理中…',
		}

		const EN = {
			nav: 'Power & sessions',
			sidebarLabel: 'Shutdown',
			pageIntro: 'Choose shut down, restart, or log out, then start a countdown, delay, or schedule. Cancel before the countdown ends.',
			actionTitle: 'Action',
			actionDesc: 'The immediate, delayed, scheduled, and task-end triggers below all use this action.',
			actionShutdown: 'Shut down',
			actionShutdownDesc: 'Ask the OS to power off the computer after the grace delay.',
			actionRestart: 'Restart',
			actionRestartDesc: 'Ask the OS to restart the computer after the grace delay.',
			actionLogout: 'Log out',
			actionLogoutDesc: 'End the current user session without shutting down the computer.',
			bannerAction: 'Current action: {action}',
			loading: 'Reading action status…',
			unreachable: 'Cannot reach the Harness host: {message}',
			retry: 'Retry',
			statusIdle: 'No action is scheduled.',
			statusTitle: 'Action status',
			statusScheduledClock: '{action} scheduled for {time} ({when})',
			statusScheduledDelay: '{action} {when}',
			statusCountdown: '{action} countdown',
			statusExecuting: 'Executing {action}…',
			countdownHint: 'When it ends, {action} runs automatically without another confirmation.',
			logoutCountdownHint: 'This plugin keeps the countdown; logout runs at the deadline. Leaving the Harness host cancels the timer.',
			whenIn: 'in {duration}',
			whenToday: 'today',
			whenTomorrow: 'tomorrow',
			sourceManual: 'started by hand',
			sourceSchedule: 'scheduled time reached',
			sourceTaskEnd: 'task finished',
			lastEventArmedShutdown: 'Shutdown command issued',
			lastEventArmedRestart: 'Restart command issued',
			lastEventArmedLogout: 'Logout countdown started; logout runs when the plugin timer ends',
			lastEventScheduled: '{action} set',
			lastEventCancelled: '{action} cancelled',
			lastEventRescheduled: '{action} replaced',
			lastEventCancelFailed: 'Cancel failed; the original plan still needs attention',
			lastEventActionChanged: 'Action changed; nothing has been scheduled yet',
			lastEventExecuted: '{action} executed',
			lastEventExecutedDry: 'Simulation complete (no real {action})',
			lastEventArmFailed: 'The {action} command failed',
			lastEventExecutionFailed: 'The {action} command failed',
			lastEventTaskStarted: 'A new task started; the task-end trigger was cancelled',
			cancel: 'Cancel {action}',
			cancelSchedule: 'Cancel schedule',
			armTitle: '{action} now',
			armDesc: 'Start {action} with a {grace} countdown; cancel before the deadline.',
			armButton: 'Start countdown',
			delayTitle: 'Delay {action}',
			delayDesc: 'Pick a relative delay; then {action} starts after the {grace} countdown.',
			delay30: '+30 minutes',
			delay60: '+1 hour',
			delay120: '+2 hours',
			scheduleTitle: 'Scheduled {action}',
			scheduleDesc: 'At the chosen time, {action} starts after the {grace} countdown.',
			scheduleButton: 'Set schedule',
			taskEndTitle: '{action} when the task ends',
			taskEndDesc: 'When on, {action} starts once the next task finishes and no other task is running.',
			taskEndWaiting: 'On — waiting for a task to finish…',
			taskEndRunning: 'On — {count} task(s) running; it starts when they finish.',
			taskEndIdle: 'On — no running task seen yet; it starts when the next task finishes.',
			dryRunTitle: 'Simulation',
			dryRunDesc: 'When on, only {action} commands are recorded and never run. Switching simulation first tries to clear a pending plan; if that fails, the switch stays unchanged.',
			commandTitle: 'Command on this platform',
			commandCancel: 'Cancel command',
			commandUnavailable: 'None (this plugin owns the countdown)',
			lastError: 'Last error: {message}',
			busy: 'Working…',
		}

		const CSS = [
			'.dshsd-root{display:flex;flex-direction:column;width:100%}',
			'.dshsd-page{box-sizing:border-box;height:100%;overflow:auto;padding:0 clamp(24px,4vw,48px) 48px}',
			'.dshsd-page-inner{display:flex;flex-direction:column;max-width:720px;margin:0 auto}',
			'.dshsd-page-head{padding-top:28px}',
			'[data-platform=darwin] .dshsd-page-head{padding-top:calc(28px + var(--dsh-frame-top-clearance,0px))}',
			'.dshsd-page-title{margin:0;color:var(--dsw-alias-label-primary);font-size:20px;line-height:28px;font-weight:500}',
			'.dshsd-page-intro{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}',
			'.dshsd-page-body{margin-top:8px}',
			'.dshsd-row{display:flex;justify-content:space-between;align-items:center;gap:24px;padding:16px 0;border-bottom:.5px solid var(--dsw-alias-border-l2)}',
			'.dshsd-row:last-child{border-bottom:none}',
			'.dshsd-col{flex:1;min-width:0}',
			'.dshsd-title{color:var(--dsw-alias-label-primary);font-size:14px;line-height:20px}',
			'.dshsd-desc{color:var(--dsw-alias-label-secondary);margin-top:4px;font-size:12px;line-height:18px;overflow-wrap:anywhere}',
			'.dshsd-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto;flex-wrap:wrap;justify-content:flex-end}',
			'.dshsd-choices{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}',
			'.dshsd-choice{display:flex;flex-direction:column;align-items:flex-start;gap:4px;flex:1 1 150px;padding:10px 12px;text-align:left;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;cursor:pointer}',
			'.dshsd-choice:hover:enabled{border-color:var(--dsw-alias-brand-primary)}',
			'.dshsd-choice[aria-pressed="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
			'.dshsd-choice:disabled{opacity:.5;cursor:default}',
			'.dshsd-choice-label{font-size:13px;font-weight:600;line-height:18px}',
			'.dshsd-choice-note{font-size:11px;line-height:16px;opacity:.85}',
			'.dshsd-btn{display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 12px;border-radius:6px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px;line-height:1;cursor:pointer}',
			'.dshsd-btn:hover:enabled{background:var(--dsw-alias-bg-layer-1)}',
			'.dshsd-btn:disabled{opacity:.5;cursor:default}',
			'.dshsd-btn-danger{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary);font-weight:600}',
			'.dshsd-time{height:28px;padding:0 8px;border-radius:6px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-family:inherit;font-size:12px}',
			'.dshsd-switch{position:relative;flex:0 0 auto;width:34px;height:20px;padding:0;border-radius:10px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer}',
			'.dshsd-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary);border-color:transparent}',
			'.dshsd-switch:disabled{opacity:.5;cursor:default}',
			'.dshsd-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-secondary);transition:transform .15s ease}',
			'.dshsd-switch[aria-checked="true"] .dshsd-knob{transform:translateX(14px);background:var(--dsw-alias-bg-base)}',
			'.dshsd-banner{margin:8px 0 4px;padding:12px 16px;border-radius:8px;border:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
			'.dshsd-banner-warn{border-color:var(--dsw-alias-state-warn-primary)}',
			'.dshsd-banner-error{border-color:var(--dsw-alias-state-error-primary)}',
			'.dshsd-banner-title{color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;letter-spacing:.04em;text-transform:uppercase}',
			'.dshsd-count{margin-top:2px;color:var(--dsw-alias-state-warn-primary);font-size:24px;line-height:32px;font-weight:600;font-variant-numeric:tabular-nums}',
			'.dshsd-count-urgent{color:var(--dsw-alias-state-error-primary)}',
			'.dshsd-banner-body{margin-top:4px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}',
			'.dshsd-muted{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;margin-top:2px}',
			'.dshsd-code{margin-top:2px;color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;overflow-wrap:anywhere;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}',
			'.dshsd-error{color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;margin-top:2px;overflow-wrap:anywhere}',
		].join('')

		/**
		 * Post one envelope to the host half.
		 * @param method - host method name.
		 * @param payload - JSON payload.
		 * @returns the host's value.
		 */
		async function callHost(method, payload) {
			const response = await fetch(API, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ method, payload: payload === undefined ? null : payload }),
			})
			const parsed = await response.json().catch(() => null)
			if (parsed === null || parsed.ok !== true) {
				const message = parsed !== null && parsed.error !== undefined ? parsed.error.message : `HTTP ${response.status}`
				throw new Error(message)
			}
			return parsed.value
		}

		/** Format a millisecond remainder as `m:ss`. */
		function formatCountdown(ms) {
			const total = Math.max(0, Math.ceil(ms / 1000))
			return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
		}

		/** Format a millisecond duration as localized-ish `H小时M分` / `Hh Mm`. */
		function formatDuration(ms, zh) {
			const totalMinutes = Math.max(0, Math.round(ms / 60000))
			const hours = Math.floor(totalMinutes / 60)
			const minutes = totalMinutes % 60
			if (hours === 0) return zh ? `${minutes} 分钟` : `${minutes} min`
			if (minutes === 0) return zh ? `${hours} 小时` : `${hours} h`
			return zh ? `${hours} 小时 ${minutes} 分` : `${hours} h ${minutes} min`
		}

		/** Format the grace window in seconds for descriptions. */
		function formatGrace(seconds, zh) {
			if (seconds % 60 === 0) {
				const minutes = seconds / 60
				return zh ? `${minutes} 分钟` : `${minutes} minute${minutes === 1 ? '' : 's'}`
			}
			return zh ? `${seconds} 秒` : `${seconds} second${seconds === 1 ? '' : 's'}`
		}

		/**
		 * Map a `lastEvent` value onto its copy key.
		 * @param event - the host-reported event.
		 * @returns the locale key, or undefined.
		 */
		const EVENT_KEYS = {
			scheduled: 'lastEventScheduled',
			cancelled: 'lastEventCancelled',
			rescheduled: 'lastEventRescheduled',
			'cancel-failed': 'lastEventCancelFailed',
			executed: 'lastEventExecuted',
			'executed-dry-run': 'lastEventExecutedDry',
			'arm-failed': 'lastEventArmFailed',
			'execution-failed': 'lastEventExecutionFailed',
			'task-started': 'lastEventTaskStarted',
			'action-changed': 'lastEventActionChanged',
		}

		/** One labelled switch row. */
		function SwitchRow(props) {
			return h('div', { className: 'dshsd-row' }, [
				h('div', { className: 'dshsd-col', key: 'text' }, [
					h('div', { className: 'dshsd-title', key: 'title' }, props.title),
					props.description === undefined
						? null
						: h('div', { className: 'dshsd-desc', key: 'desc' }, props.description),
				]),
				h('button', {
					key: 'switch',
					type: 'button',
					role: 'switch',
					'aria-checked': props.checked ? 'true' : 'false',
					'aria-label': props.title,
					className: 'dshsd-switch',
					disabled: props.disabled === true,
					onClick: () => props.onChange(!props.checked),
				}, h('span', { className: 'dshsd-knob' })),
			])
		}

		/**
		 * Build the control body for the only page: one polling/action state
		 * machine and one element tree.
		 * @param ctx - the client plugin context.
		 * @param t - the locale-bound translate function.
		 * @returns the React component that renders the rows.
		 */
		function makeControls(ctx, t) {
			return function ShutdownControls() {
				const [state, setState] = React.useState(null)
				const [error, setError] = React.useState(null)
				const [busy, setBusy] = React.useState(false)
				const [tick, setTick] = React.useState(0)
				const [clock, setClock] = React.useState(() => defaultClock())
				const deadlineRef = React.useRef(0)
				const [localeRevision, setLocaleRevision] = React.useState(0)

				// Text follows the active locale without a remount.
				React.useEffect(() => ctx.locale.subscribe(() => setLocaleRevision((value) => value + 1)), [ctx])

				const applySnapshot = React.useCallback((next) => {
					if (next === null || next === undefined) return
					setState(next)
					deadlineRef.current = next.phase === 'countdown' ? Date.now() + Math.max(0, next.remainingMs) : 0
				}, [])

				const reload = React.useCallback(async () => {
					try {
						applySnapshot(await callHost('state'))
						setError(null)
					} catch (failure) {
						setError(failure instanceof Error ? failure.message : String(failure))
					}
				}, [applySnapshot])

				const send = React.useCallback(async (method, payload) => {
					setBusy(true)
					try {
						applySnapshot(await callHost(method, payload))
						setError(null)
					} catch (failure) {
						setError(failure instanceof Error ? failure.message : String(failure))
						void reload()
					} finally {
						setBusy(false)
					}
				}, [applySnapshot, reload])

				React.useEffect(() => {
					void reload()
					const ticker = window.setInterval(() => setTick((value) => value + 1), 500)
					const poller = window.setInterval(() => { void reload() }, 3000)
					return () => {
						window.clearInterval(ticker)
						window.clearInterval(poller)
					}
				}, [reload])

				const zh = ctx.locale.getLocale().active === 'zh'
				void localeRevision
				void tick

				const children = [
					h('style', { key: 'css', dangerouslySetInnerHTML: { __html: CSS } }),
				]

				if (state === null) {
					children.push(h('div', { className: 'dshsd-row', key: 'loading' }, [
						h('div', { className: 'dshsd-col', key: 'text' }, [
							h('div', { className: 'dshsd-title', key: 'title' }, error === null ? t('loading') : t('unreachable', { message: error })),
							error === null ? null : h('div', { className: 'dshsd-desc', key: 'desc' }, t('retry')),
						]),
						h('div', { className: 'dshsd-actions', key: 'actions' }, [
							h('button', { key: 'retry', type: 'button', className: 'dshsd-btn', onClick: () => { void reload() } }, t('retry')),
						]),
					]))
					return h('div', { className: 'dshsd-root' }, children)
				}

				const counting = state.phase === 'countdown'
				const executing = state.phase === 'executing'
				const action = actionOf(state)
				const actionLabel = t(actionKey('action', action))
				const pending = counting || executing
				const controlsDisabled = busy || executing
				const remaining = counting ? Math.max(0, deadlineRef.current - Date.now()) : 0
				const urgent = counting && remaining <= 60000
				const grace = formatGrace(state.graceSeconds, zh)
				const vocabulary = { action: actionLabel, grace }

				// Action picker: cards use pressed buttons for a single choice, so
				// they work without a custom arrow-key roving-focus implementation.
				const choices = ACTION_IDS.map((id) => h('button', {
					key: id,
					type: 'button',
					'aria-pressed': action === id ? 'true' : 'false',
					'aria-label': t(actionKey('action', id)),
					className: 'dshsd-choice',
					// The host also allows a switch before a schedule or a countdown
					// reaches its trigger. Disable during execution where it is refused.
					disabled: controlsDisabled || state.phase !== 'idle',
					onClick: () => { if (id !== action) void send('setAction', { action: id }) },
				}, [
					h('span', { className: 'dshsd-choice-label', key: 'label' }, t(actionKey('action', id))),
					h('span', { className: 'dshsd-choice-note', key: 'note' }, t(actionKey('action', id) + 'Desc')),
				]))
				children.push(h('div', { className: 'dshsd-row', key: 'actions' }, [
					h('div', { className: 'dshsd-col', key: 'text' }, [
						h('div', { className: 'dshsd-title', key: 'title' }, t('actionTitle')),
						h('div', { className: 'dshsd-desc', key: 'desc' }, t('actionDesc')),
					]),
				]))
				children.push(h('div', { className: 'dshsd-choices', key: 'action-choice', role: 'group', 'aria-label': t('actionTitle') }, choices))

				// Status banner.
				let bannerBody
				if (counting) {
					bannerBody = [
						h('div', { className: urgent ? 'dshsd-count dshsd-count-urgent' : 'dshsd-count', key: 'count' }, formatCountdown(remaining)),
						h('div', { className: 'dshsd-banner-body', key: 'hint' }, action === 'logout' ? t('logoutCountdownHint') : t('countdownHint', vocabulary)),
						...(action === 'logout' ? [] : [h('div', { className: 'dshsd-muted', key: 'src' }, state.source === 'task-end'
							? t('sourceTaskEnd')
							: state.source === 'schedule' ? t('sourceSchedule') : t('sourceManual'))]),
					]
				} else if (executing) {
					bannerBody = [h('div', { className: 'dshsd-banner-body', key: 'body' }, t('statusExecuting', vocabulary))]
				} else if (state.phase === 'scheduled') {
					const when = state.scheduleSource === 'clock'
						? dayLabel(state.scheduledAt, zh)
						: formatDuration(state.scheduledInMs, zh)
					bannerBody = [
						h('div', { className: 'dshsd-banner-body', key: 'body' }, state.scheduleSource === 'clock'
							? t('statusScheduledClock', { ...vocabulary, time: state.scheduleLabel, when })
							: t('statusScheduledDelay', { ...vocabulary, when })),
						h('div', { className: 'dshsd-muted', key: 'at' }, t('whenIn', { duration: formatDuration(state.scheduledInMs, zh) })),
					]
				} else {
					const idleCopy = action === 'logout' ? t('logoutCountdownHint') : t('statusIdle')
					bannerBody = [h('div', { className: 'dshsd-banner-body', key: 'body' }, idleCopy)]
				}
				if (state.lastError !== null && state.lastError !== undefined) {
					bannerBody.push(h('div', { className: 'dshsd-error', key: 'error' }, t('lastError', { message: state.lastError })))
				}

				const eventKey = EVENT_KEYS[state.lastEvent]
				const armedKey = 'lastEventArmed' + action.charAt(0).toUpperCase() + action.slice(1)
				const eventCopy = state.lastEvent === 'armed' ? t(armedKey, vocabulary)
					: eventKey === undefined ? undefined : t(eventKey, vocabulary)
				const statusRows = [
					h('div', {
						key: 'banner',
						className: pending ? 'dshsd-banner dshsd-banner-warn' : 'dshsd-banner',
					}, [
						h('div', { className: 'dshsd-banner-title', key: 'title' }, counting ? t('statusCountdown', vocabulary) : t('statusTitle')),
						h('div', { className: 'dshsd-muted', key: 'action' }, t('bannerAction', { action: actionLabel })),
						...bannerBody,
						eventCopy === undefined
							? null
							: h('div', { className: 'dshsd-muted', key: 'event' }, eventCopy),
					]),
				]

				children.push(h('div', { key: 'status' }, statusRows))

				// Cancel / immediate rows.
				const armActions = []
				if (counting) {
					armActions.push(h('button', {
						key: 'cancel',
						type: 'button',
						className: 'dshsd-btn dshsd-btn-danger',
						disabled: controlsDisabled,
						onClick: () => { void send('cancel') },
					}, t('cancel', vocabulary)))
				} else if (!executing) {
					armActions.push(h('button', {
						key: 'arm',
						type: 'button',
						className: 'dshsd-btn dshsd-btn-danger',
						disabled: controlsDisabled,
						onClick: () => { void send('arm', { action }) },
					}, t('armButton')))
					if (state.phase === 'scheduled') {
						armActions.push(h('button', {
							key: 'cancel-schedule',
							type: 'button',
							className: 'dshsd-btn',
							disabled: controlsDisabled,
							onClick: () => { void send('cancel') },
						}, t('cancelSchedule')))
					}
				}

				children.push(h('div', { className: 'dshsd-row', key: 'arm' }, [
					h('div', { className: 'dshsd-col', key: 'text' }, [
						h('div', { className: 'dshsd-title', key: 'title' }, t('armTitle', vocabulary)),
						h('div', { className: 'dshsd-desc', key: 'desc' }, t('armDesc', vocabulary)),
					]),
					h('div', { className: 'dshsd-actions', key: 'actions' }, armActions),
				]))

				// Wall-clock schedule row.
				children.push(h('div', { className: 'dshsd-row', key: 'schedule' }, [
					h('div', { className: 'dshsd-col', key: 'text' }, [
						h('div', { className: 'dshsd-title', key: 'title' }, t('scheduleTitle', vocabulary)),
						h('div', { className: 'dshsd-desc', key: 'desc' }, t('scheduleDesc', vocabulary)),
					]),
					h('div', { className: 'dshsd-actions', key: 'actions' }, [
						h('input', {
							key: 'time',
							type: 'time',
							className: 'dshsd-time',
							value: clock,
							disabled: controlsDisabled,
							'aria-label': t('scheduleTitle', vocabulary),
							onChange: (event) => setClock(event.target.value),
						}),
						h('button', {
							key: 'set',
							type: 'button',
							className: 'dshsd-btn',
							disabled: controlsDisabled || !/^\d{2}:\d{2}$/.test(clock),
							onClick: () => { void send('schedule', { action, at: clock }) },
						}, t('scheduleButton')),
					]),
				]))

				// Quick delay row.
				const quickActions = [30, 60, 120].map((minutes) => h('button', {
					key: `m${minutes}`,
					type: 'button',
					className: 'dshsd-btn',
					disabled: controlsDisabled,
					onClick: () => { void send('schedule', { action, inSeconds: minutes * 60 }) },
				}, t(minutes === 30 ? 'delay30' : minutes === 60 ? 'delay60' : 'delay120')))

				children.push(h('div', { className: 'dshsd-row', key: 'delay' }, [
					h('div', { className: 'dshsd-col', key: 'text' }, [
						h('div', { className: 'dshsd-title', key: 'title' }, t('delayTitle', vocabulary)),
						h('div', { className: 'dshsd-desc', key: 'desc' }, t('delayDesc', vocabulary)),
					]),
					h('div', { className: 'dshsd-actions', key: 'actions' }, quickActions),
				]))

				// Task-end switch. `runningAgents` arrived in a later host build, so a
				// host that does not report it still gets the neutral wording.
				const running = Number(state.runningAgents)
				const taskEndNote = Number.isFinite(running)
					? (running > 0 ? t('taskEndRunning', { ...vocabulary, count: running }) : t('taskEndIdle'))
					: t('taskEndWaiting')
				children.push(h(SwitchRow, {
					key: 'taskend',
					title: t('taskEndTitle', vocabulary),
					description: state.taskEndEnabled ? `${t('taskEndDesc', vocabulary)} ${taskEndNote}` : t('taskEndDesc', vocabulary),
					checked: state.taskEndEnabled,
					disabled: controlsDisabled,
					onChange: (next) => { void send('setTaskEnd', { enabled: next }) },
				}))

				// Simulation switch.
				children.push(h(SwitchRow, {
					key: 'dryrun',
					title: t('dryRunTitle'),
					description: t('dryRunDesc', vocabulary),
					checked: state.dryRun,
					disabled: controlsDisabled,
					onChange: (next) => { void send('setDryRun', { enabled: next }) },
				}))

				// The exact command this platform runs, for transparency.
				children.push(h('div', { className: 'dshsd-row', key: 'commands' }, [
					h('div', { className: 'dshsd-col', key: 'text' }, [
						h('div', { className: 'dshsd-title', key: 'title' }, t('commandTitle')),
						h('div', { className: 'dshsd-code', key: 'start' }, state.startCommandLine),
						action === 'logout'
							? null
							: h('div', { className: 'dshsd-code', key: 'cancel' }, `${t('commandCancel')}: ${state.cancelCommandLine ?? t('commandUnavailable')}`),
					]),
					controlsDisabled ? h('div', { className: 'dshsd-muted', key: 'busy' }, t('busy')) : null,
				]))

				return h('div', { className: 'dshsd-root' }, children)
			}
		}

		/**
		 * Build the standalone page the sidebar row opens in the centre column.
		 * The page owns its heading and scroll container because a `main`
		 * occupant gets the raw column, and entry-style pages pad their head by
		 * the frame's top clearance under the macOS traffic lights.
		 * @param ctx - the client plugin context.
		 * @param t - the locale-bound translate function.
		 * @returns the React component registered into `main`.
		 */
		function makePage(ctx, t) {
			const Controls = makeControls(ctx, t)
			return function ShutdownPage() {
				// The heading follows the active locale without a remount.
				const [, setLocaleRevision] = React.useState(0)
				React.useEffect(() => ctx.locale.subscribe(() => setLocaleRevision((value) => value + 1)), [ctx])
				return h('section', { className: 'dshsd-page', 'aria-label': t('nav') }, [
					h('div', { className: 'dshsd-page-inner', key: 'inner' }, [
						h('header', { className: 'dshsd-page-head', key: 'head' }, [
							h('h1', { className: 'dshsd-page-title', key: 'title' }, t('nav')),
							h('p', { className: 'dshsd-page-intro', key: 'intro' }, t('pageIntro')),
						]),
						h('div', { className: 'dshsd-page-body', key: 'body' }, h(Controls)),
					]),
				])
			}
		}

		/**
		 * Sidebar row glyph, the same power mark as the bundle icon, drawn in the
		 * sidebar's own text colour so it follows the theme and the active state.
		 * @param props - the row's requested square edge in pixels.
		 */
		function ShutdownPanelIcon(props) {
			const size = Number(props.size) > 0 ? Number(props.size) : 16
			return h('svg', {
				width: size,
				height: size,
				viewBox: '0 0 16 16',
				fill: 'none',
				'aria-hidden': 'true',
				focusable: 'false',
			}, [
				h('path', {
					key: 'stem',
					d: 'M8 3.5v4',
					stroke: 'currentColor',
					strokeWidth: 1.25,
					strokeLinecap: 'round',
				}),
				h('path', {
					key: 'arc',
					d: 'M9.75 5.22A3.5 3.5 0 1 1 6.25 5.22',
					stroke: 'currentColor',
					strokeWidth: 1.25,
					strokeLinecap: 'round',
				}),
			])
		}

		/** `HH:MM` one minute from now, as the time input's initial value. */
		function defaultClock() {
			const when = new Date(Date.now() + 60000)
			return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`
		}

		/**
		 * Localized label for the day a host timestamp falls on.
		 * @param timestamp - epoch milliseconds from the host.
		 * @param zh - whether the active locale is Chinese.
		 * @returns `today`/`明天` label, or the empty string when unknown.
		 */
		function dayLabel(timestamp, zh) {
			if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
			const target = new Date(timestamp)
			const today = new Date()
			const sameDay = target.getFullYear() === today.getFullYear()
				&& target.getMonth() === today.getMonth()
				&& target.getDate() === today.getDate()
			if (sameDay) return zh ? '今天' : 'today'
			const tomorrow = new Date(today.getTime() + 86400000)
			const isTomorrow = target.getFullYear() === tomorrow.getFullYear()
				&& target.getMonth() === tomorrow.getMonth()
				&& target.getDate() === tomorrow.getDate()
			if (isTomorrow) return zh ? '明天' : 'tomorrow'
			return `${target.getMonth() + 1}/${target.getDate()}`
		}

		return {
			name: NS,
			inject: ['slots', 'locale'],
			apply(ctx) {
				ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-shutdown-scheduler: zh dictionary')
				ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-shutdown-scheduler: en dictionary')
				const t = ctx.locale.bind(NS)
				// The standalone page: `main` keys the centre column, `sidebar.panellist`
				// draws the row that selects it. One id ties the two registrations
				// together; a missing main key would make the row throw on click.
				ctx.slots.inject('main', () => ctx.slots.register({
					name: 'main',
					key: PANEL_ID,
					locale: NS,
				}, makePage(ctx, t)))
				ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
					name: 'sidebar.panellist',
					id: PANEL_ID,
					order: 20,
					locale: NS,
					label: () => t('sidebarLabel'),
				}, ShutdownPanelIcon))
			},
		}
	},
})
