import test from 'node:test'
import assert from 'node:assert/strict'
import { userInfo } from 'node:os'
import { apply } from '../index.js'

const NODE = process.execPath
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Every real-execution test replaces every binary with Node and -e scripts.
function safeConfig(more = {}) {
  return {
    dryRun: false,
    graceSeconds: 30,
    startBinary: NODE, startArgs: ['-e', 'process.exit(0)'],
    restartBinary: NODE, restartArgs: ['-e', 'process.exit(0)'],
    logoutBinary: NODE, logoutArgs: ['-e', 'process.exit(0)'],
    cancelBinary: NODE, cancelArgs: ['-e', 'process.exit(0)'],
    ...more,
  }
}

function display(binary, args) {
  return [binary, ...args].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ')
}

function mount(config) {
  const routes = []
  const listeners = new Map()
  const disposers = []
  const services = { agents: { list: () => [] } }
  const ctx = {
    effect(factory) {
      const value = factory()
      if (typeof value === 'function') disposers.push(value)
      return value
    },
    on(name, listener) { listeners.set(name, listener); return () => {} },
    get(name) { return services[name] },
    webServer: { register(route) { routes.push(route); return () => {} } },
    logger: { info() {}, warn() {} },
  }
  apply(ctx, config)
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/dsh-shutdown')

  async function request(body, options = {}) {
    const raw = options.rawBody !== undefined ? options.rawBody : (body === undefined ? '' : JSON.stringify(body))
    const req = {
      method: options.method ?? 'POST',
      headers: { host: '127.0.0.1:9700', ...options.headers },
      async *[Symbol.asyncIterator]() { if (raw !== '') yield Buffer.from(raw) },
    }
    let status = 0
    let text = ''
    const res = { writeHead(code) { status = code }, end(chunk) { text = chunk ?? '' } }
    await routes[0].handler(req, res)
    return { status, text }
  }

  async function call(method, payload) {
    const result = await request({ method, payload: payload ?? null })
    return { status: result.status, body: JSON.parse(result.text) }
  }

  async function value(method, payload) {
    const result = await call(method, payload)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    return result.body.value
  }

  async function waitFor(predicate, timeout = 3000) {
    const until = Date.now() + timeout
    let last
    do {
      last = await value('state')
      if (predicate(last)) return last
      await sleep(10)
    } while (Date.now() < until)
    throw new Error(`state did not match: ${JSON.stringify(last)}`)
  }

  return {
    request, call, value, waitFor,
    emit(name, payload) { return listeners.get(name)(payload) },
    dispose() { for (const dispose of disposers) dispose() },
  }
}

async function withPlatform(platform, work) {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { ...descriptor, value: platform })
  try { return await work() } finally { Object.defineProperty(process, 'platform', descriptor) }
}

test('fence, payload validation and method lookup are strict', async (t) => {
  const host = mount({ dryRun: true })
  t.after(() => host.dispose())
  const idle = await host.value('state')
  assert.equal(idle.action, 'shutdown')
  assert.equal(idle.phase, 'idle')
  assert.equal((await host.request({ method: 'state' }, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await host.request({ method: 'state' }, { headers: { origin: 'https://evil.example' } })).status, 403)
  assert.equal((await host.request({ method: 'state' }, { headers: { origin: 'http://127.0.0.1:9701' } })).status, 403)
  assert.equal((await host.request({ method: 'state' }, { headers: { origin: 'http://127.0.0.1:9700' } })).status, 200)
  assert.equal((await host.request({ method: 'state' }, { headers: { host: undefined } })).status, 403)
  assert.equal((await host.request(undefined, { method: 'GET' })).status, 405)
  for (const method of ['__proto__', 'toString', 'constructor']) {
    const refused = await host.request({ method })
    assert.equal(JSON.parse(refused.text).error.code, 'unknown-method')
  }
  assert.equal(JSON.parse((await host.request(undefined, { rawBody: '{not json' })).text).error.code, 'bad-json')
  for (const action of ['format', 'hibernate', '', 5]) {
    const refused = await host.call('setAction', { action })
    assert.equal(refused.status, 400)
    assert.equal(refused.body.error.code, 'bad-argument')
  }
  assert.equal((await host.value('state')).action, 'shutdown')
})

test('default platform plans for shutdown, restart and logout', async (t) => {
  const host = mount({ dryRun: true, graceSeconds: 180 })
  t.after(() => host.dispose())
  const comment = 'DeepSeek Harness scheduled shutdown or restart. Run "shutdown /a" to cancel.'
  await withPlatform('win32', async () => {
    const shutdown = await host.value('setAction', { action: 'shutdown' })
    assert.equal(shutdown.startCommandLine, display('shutdown', ['/s', '/t', '180', '/c', comment]))
    assert.equal(shutdown.cancelCommandLine, 'shutdown /a')
    const restart = await host.value('setAction', { action: 'restart' })
    assert.equal(restart.startCommandLine, display('shutdown', ['/r', '/t', '180', '/c', comment]))
    assert.equal(restart.cancelCommandLine, 'shutdown /a')
    const logout = await host.value('setAction', { action: 'logout' })
    assert.equal(logout.startCommandLine, 'shutdown /l')
    assert.equal(logout.cancelCommandLine, null)
  })
  await withPlatform('linux', async () => {
    assert.equal((await host.value('setAction', { action: 'shutdown' })).startCommandLine, 'shutdown -h +3')
    assert.equal((await host.value('state')).cancelCommandLine, 'shutdown -c')
    assert.equal((await host.value('setAction', { action: 'restart' })).startCommandLine, 'shutdown -r +3')
    const logout = await host.value('setAction', { action: 'logout' })
    assert.equal(logout.startCommandLine, display('loginctl', ['terminate-user', userInfo().username]))
    assert.equal(logout.cancelCommandLine, null)
  })
  await withPlatform('darwin', async () => {
    const shutdown = await host.value('setAction', { action: 'shutdown' })
    assert.equal(shutdown.startCommandLine, 'shutdown -h +3')
    assert.equal(shutdown.cancelCommandLine, 'killall shutdown')
    const logout = await host.value('setAction', { action: 'logout' })
    assert.equal(logout.startCommandLine, display('osascript', ['-e', 'tell application "loginwindow" to «event aevtrlgo»']))
    assert.equal(logout.cancelCommandLine, null)
    const restart = await host.value('setAction', { action: 'restart' })
    assert.equal(restart.startCommandLine, 'shutdown -r +3')
    assert.equal(restart.cancelCommandLine, 'killall shutdown')
  })
})

test('overrides stay separate for every action', async (t) => {
  const host = mount({
    dryRun: true,
    startBinary: 'shutdown-custom', startArgs: ['--poweroff'],
    restartBinary: 'restart-custom', restartArgs: ['--restart', 'two words'],
    logoutBinary: 'logout-beta', logoutArgs: ['--logout'],
    cancelBinary: 'cancel-tool', cancelArgs: ['--undo'],
    comment: 'custom comment',
  })
  t.after(() => host.dispose())
  assert.equal((await host.value('state')).startCommandLine, 'shutdown-custom --poweroff')
  assert.equal((await host.value('state')).cancelCommandLine, 'cancel-tool --undo')
  const restart = await host.value('setAction', { action: 'restart' })
  assert.equal(restart.startCommandLine, 'restart-custom --restart "two words"')
  assert.equal(restart.cancelCommandLine, 'cancel-tool --undo')
  const logout = await host.value('setAction', { action: 'logout' })
  assert.equal(logout.startCommandLine, 'logout-beta --logout')
  assert.equal(logout.cancelCommandLine, null)
})

test('restart uses the shared countdown and a Node stand-in', async (t) => {
  const host = mount(safeConfig({ graceSeconds: 0 }))
  t.after(() => host.dispose())
  const armed = await host.value('arm', { action: 'restart' })
  assert.equal(armed.action, 'restart')
  assert.equal(armed.phase, 'countdown')
  assert.equal(armed.source, 'manual')
  assert.equal(armed.lastEvent, 'armed')
  const done = await host.waitFor((state) => state.phase === 'idle' && state.lastEvent === 'executed')
  assert.equal(done.action, 'restart')
  assert.equal(done.lastCommand.ok, true)
  assert.equal(done.lastCommand.dryRun, false)
  assert.equal(done.lastError, null)
  assert.match(done.startCommandLine, /-e process\.exit\(0\)/)
})

test('logout waits for its plugin-owned countdown and can be cancelled before it', async (t) => {
  const dry = mount({ dryRun: true, graceSeconds: 1 })
  t.after(() => dry.dispose())
  const armed = await dry.value('arm', { action: 'logout' })
  assert.equal(armed.phase, 'countdown')
  assert.equal(armed.action, 'logout')
  assert.equal(armed.source, 'manual')
  assert.equal(armed.lastCommand, null)
  assert.equal(armed.cancelCommandLine, null)
  assert.equal((await dry.call('setAction', { action: 'restart' })).status, 400)
  const cancelled = await dry.value('cancel')
  assert.equal(cancelled.phase, 'idle')
  assert.equal(cancelled.wasCountdown, true)
  assert.equal(cancelled.lastEvent, 'cancelled')
  assert.equal(cancelled.action, 'logout')
  assert.equal(cancelled.lastCommand, null)
  await sleep(1100)
  const still = await dry.value('state')
  assert.equal(still.phase, 'idle')
  assert.equal(still.lastCommand, null)

  const host = mount(safeConfig({ graceSeconds: 0 }))
  t.after(() => host.dispose())
  const pending = await host.value('arm', { action: 'logout' })
  assert.equal(pending.action, 'logout')
  assert.equal(pending.phase, 'countdown')
  assert.equal(pending.lastCommand, null)
  const done = await host.waitFor((state) => state.phase === 'idle' && state.lastEvent === 'executed')
  assert.equal(done.lastCommand.ok, true)
  assert.equal(done.lastCommand.dryRun, false)
  assert.equal(done.lastError, null)
  assert.equal(done.action, 'logout')
  assert.equal(done.source, null)
  assert.equal(done.startCommandLine, pending.startCommandLine)
})

test('logout failure is reported honestly', async (t) => {
  const host = mount(safeConfig({ graceSeconds: 0, logoutArgs: ['-e', 'process.exit(7)'] }))
  t.after(() => host.dispose())
  const armed = await host.value('arm', { action: 'logout' })
  assert.equal(armed.action, 'logout')
  const after = await host.waitFor((state) => state.phase === 'idle' && state.lastEvent === 'execution-failed')
  assert.equal(after.lastCommand.ok, false)
  assert.ok(typeof after.lastError === 'string' && after.lastError.length > 0)
  assert.equal(after.action, 'logout')
  assert.equal(after.source, null)
})

test('an in-flight logout cannot be cancelled or replaced', async (t) => {
  const host = mount(safeConfig({ graceSeconds: 0, logoutArgs: ['-e', 'setTimeout(() => process.exit(0), 300)'] }))
  t.after(() => host.dispose())
  await host.value('arm', { action: 'logout' })
  const executing = await host.waitFor((state) => state.phase === 'executing')
  assert.equal(executing.action, 'logout')
  assert.equal(executing.cancelCommandLine, null)
  const cancelled = await host.call('cancel')
  assert.equal(cancelled.status, 400)
  assert.equal(cancelled.body.error.code, 'in-progress')
  const armed = await host.call('arm', { action: 'shutdown' })
  assert.equal(armed.status, 400)
  assert.equal(armed.body.error.code, 'in-progress')
  const done = await host.waitFor((state) => /^executed/.test(state.lastEvent))
  assert.equal(done.phase, 'idle')
  assert.equal(done.lastEvent, 'executed')
})

test('delayed schedules carry the selected action', async (t) => {
  const host = mount({ dryRun: true, graceSeconds: 5 })
  t.after(() => host.dispose())
  const restart = await host.value('schedule', { action: 'restart', inSeconds: 1 })
  assert.equal(restart.phase, 'scheduled')
  assert.equal(restart.scheduleSource, 'delay')
  assert.equal(restart.action, 'restart')
  const counting = await host.waitFor((state) => state.phase === 'countdown', 2000)
  assert.equal(counting.action, 'restart')
  assert.equal(counting.source, 'schedule')
  assert.equal(counting.lastEvent, 'armed')
  assert.equal(counting.lastCommand.dryRun, true)
  const stopped = await host.value('cancel')
  assert.equal(stopped.phase, 'idle')
  assert.equal(stopped.lastEvent, 'cancelled')
  assert.equal(stopped.wasCountdown, true)
  const previousCommand = stopped.lastCommand

  const logout = await host.value('schedule', { action: 'logout', inSeconds: 1 })
  assert.equal(logout.phase, 'scheduled')
  assert.equal(logout.action, 'logout')
  const pending = await host.waitFor((state) => state.phase === 'countdown', 2000)
  assert.equal(pending.action, 'logout')
  assert.equal(pending.source, 'schedule')
  assert.deepEqual(pending.lastCommand, previousCommand)
  const cancelled = await host.value('cancel')
  assert.equal(cancelled.phase, 'idle')
  assert.deepEqual(cancelled.lastCommand, previousCommand)
  await sleep(100)
  assert.equal((await host.value('state')).lastEvent, 'cancelled')
  assert.deepEqual((await host.value('state')).lastCommand, previousCommand)
})

test('task-end uses the current action and is cancelled by a new task', async (t) => {
  const host = mount({ dryRun: true, graceSeconds: 10 })
  t.after(() => host.dispose())
  assert.equal((await host.value('setAction', { action: 'logout' })).action, 'logout')
  const waiting = await host.value('setTaskEnd', { enabled: true })
  assert.equal(waiting.taskEndEnabled, true)
  assert.equal(waiting.phase, 'idle')
  host.emit('agent/status', { agent: {}, status: 'running' })
  await sleep(10)
  host.emit('agent/status', { agent: {}, status: 'idle' })
  const armed = await host.waitFor((state) => state.phase === 'countdown')
  assert.equal(armed.action, 'logout')
  assert.equal(armed.source, 'task-end')
  assert.equal(armed.lastCommand, null)
  host.emit('agent/status', { agent: {}, status: 'running' })
  const cancelled = await host.waitFor((state) => state.phase === 'idle')
  assert.equal(cancelled.lastEvent, 'task-started')
  assert.equal(cancelled.lastCommand, null)
  assert.equal(cancelled.taskEndEnabled, true)
  await host.value('setTaskEnd', { enabled: false })
})

test('failed abort stays visibly pending and does not flip simulation on', async (t) => {
  const failedHost = mount(safeConfig({ graceSeconds: 30, cancelArgs: ['-e', 'process.exit(3)'] }))
  t.after(() => failedHost.dispose())
  const armed = await failedHost.value('arm', { action: 'restart' })
  assert.equal(armed.action, 'restart')
  assert.equal(armed.phase, 'countdown')
  const failed = await failedHost.value('cancel')
  assert.equal(failed.phase, 'countdown')
  assert.equal(failed.action, 'restart')
  assert.equal(failed.lastEvent, 'cancel-failed')
  assert.match(failed.lastCommand.line, /exit\(3\)/)
  assert.ok(typeof failed.lastError === 'string' && failed.lastError.length > 0)
  const refused = await failedHost.call('schedule', { action: 'logout', inSeconds: 60 })
  assert.equal(refused.status, 400)
  assert.equal(refused.body.error.code, 'busy')
  const refusedReschedule = await failedHost.call('schedule', { action: 'restart', inSeconds: 60 })
  assert.equal(refusedReschedule.status, 400)
  assert.equal(refusedReschedule.body.error.code, 'cancel-failed')
  const refusedArm = await failedHost.call('arm', { action: 'restart' })
  assert.equal(refusedArm.status, 400)
  assert.equal(refusedArm.body.error.code, 'cancel-failed')
  const untouched = await failedHost.value('state')
  assert.equal(untouched.phase, 'countdown')
  assert.equal(untouched.action, 'restart')
  assert.equal(untouched.lastCommand.ok, false)
  const simulated = await failedHost.value('setDryRun', { enabled: true })
  assert.equal(simulated.dryRun, false)
  assert.equal(simulated.phase, 'countdown')
  assert.equal(simulated.lastEvent, 'cancel-failed')
  assert.equal(simulated.lastCommand.dryRun, false)
  assert.equal(simulated.lastCommand.ok, false)
  assert.ok(typeof simulated.lastError === 'string' && simulated.lastError.length > 0)

  const working = mount(safeConfig({ graceSeconds: 30 }))
  t.after(() => working.dispose())
  assert.equal((await working.value('arm', { action: 'restart' })).phase, 'countdown')
  const cancelled = await working.value('cancel')
  assert.equal(cancelled.phase, 'idle')
  assert.equal(cancelled.lastEvent, 'cancelled')
  assert.equal(cancelled.lastError, null)
  assert.equal(cancelled.lastCommand.ok, true)
})

test('dry run never spawns and toggling it cancels a pending logout countdown', async (t) => {
  const host = mount({ dryRun: false, graceSeconds: 5 })
  t.after(() => host.dispose())
  assert.equal((await host.value('setDryRun', { enabled: true })).dryRun, true)
  const armed = await host.value('arm', { action: 'restart' })
  assert.equal(armed.phase, 'countdown')
  assert.equal(armed.lastCommand.dryRun, true)
  const off = await host.value('setDryRun', { enabled: false })
  assert.equal(off.dryRun, false)
  assert.equal(off.phase, 'idle')
  assert.equal(off.lastEvent, 'dry-run-disabled')
  await sleep(20)
  assert.equal((await host.value('state')).phase, 'idle')
  assert.equal((await host.value('setDryRun', { enabled: true })).dryRun, true)
  const previousCommand = off.lastCommand
  const pending = await host.value('arm', { action: 'logout' })
  assert.equal(pending.phase, 'countdown')
  const stopped = await host.value('setDryRun', { enabled: true })
  assert.equal(stopped.phase, 'idle')
  assert.equal(stopped.lastEvent, 'dry-run-enabled')
  assert.deepEqual(stopped.lastCommand, previousCommand)

  const impossible = mount({ dryRun: true, graceSeconds: 5, startBinary: 'definitely-not-a-real-binary', startArgs: ['x'] })
  t.after(() => impossible.dispose())
  const recorded = await impossible.value('arm', { action: 'restart' })
  assert.equal(recorded.phase, 'countdown')
  assert.equal(recorded.lastCommand.dryRun, true)
  assert.equal(recorded.lastCommand.ok, true)
  await impossible.value('cancel')
})

test('a command in flight is serialised against a second arm, cancel, or schedule', async (t) => {
  for (const competitor of ['arm', 'cancel', 'schedule']) {
    const host = mount(safeConfig({
      graceSeconds: 30,
      startArgs: ['-e', 'setTimeout(() => process.exit(0), 200)'],
    }))
    t.after(() => host.dispose())
    const first = host.call('arm', { action: 'restart' })
    const second = host.call(competitor, competitor === 'schedule'
      ? { action: 'restart', inSeconds: 120 }
      : competitor === 'arm' ? { action: 'logout' } : undefined)
    const [one, two] = await Promise.all([first, second])
    assert.equal(one.status, 200, `${competitor}: first arm succeeds`)
    assert.equal(one.body.value.phase, 'countdown')
    if (competitor === 'arm') {
      assert.equal(two.status, 400)
      assert.equal(two.body.error.code, 'busy')
      const state = await host.value('state')
      assert.equal(state.phase, 'countdown')
      assert.equal(state.action, 'restart')
    } else if (competitor === 'cancel') {
      assert.equal(two.status, 200)
      assert.equal(two.body.value.phase, 'idle')
      assert.equal(two.body.value.lastEvent, 'cancelled')
      assert.equal(two.body.value.wasCountdown, true)
    } else {
      assert.equal(two.status, 200)
      assert.equal(two.body.value.phase, 'scheduled')
      assert.equal(two.body.value.lastEvent, 'scheduled')
    }
    await host.value('cancel')
  }
})

test('a task-ending event waits for an arm in flight instead of issuing a second command', async (t) => {
  const host = mount(safeConfig({
    graceSeconds: 3,
    startArgs: ['-e', 'setTimeout(() => process.exit(0), 200)'],
  }))
  t.after(() => host.dispose())
  await host.value('setTaskEnd', { enabled: true })
  host.emit('agent/status', { agent: {}, status: 'running' })
  const armRequest = host.call('arm', { action: 'restart' })
  await sleep(10)
  host.emit('agent/status', { agent: {}, status: 'idle' })
  const response = await armRequest
  assert.equal(response.status, 200)
  const state = await host.value('state')
  assert.equal(state.phase, 'countdown')
  assert.equal(state.action, 'restart')
  assert.equal(state.source, 'manual')
  await host.value('cancel')
})
