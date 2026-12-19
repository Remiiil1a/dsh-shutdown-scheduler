import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const BASE = {
  phase: 'idle',
  action: 'shutdown',
  source: null,
  graceSeconds: 180,
  remainingMs: 0,
  remaining: '0:00',
  scheduledInMs: 0,
  scheduledAt: 0,
  scheduleLabel: '',
  scheduleSource: null,
  taskEndEnabled: false,
  taskSeen: false,
  runningAgents: 0,
  dryRun: false,
  platform: 'win32',
  startCommandLine: 'shutdown /s /t 180 /c "DeepSeek Harness scheduled shutdown or restart."',
  cancelCommandLine: 'shutdown /a',
  lastEvent: 'ready',
  lastEventAt: 0,
  lastCommand: null,
  lastError: null,
}

function makeHarness(options = {}) {
  const locale = options.locale ?? 'zh'
  const requests = []
  let spec = null
  let hookIndex = 0
  let hookValues = []

  const React = {
    createElement(type, props, ...children) {
      const child = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(props ?? {}), ...(child === undefined ? {} : { children: child }) } }
    },
    useState(initial) {
      const slot = hookIndex
      hookIndex += 1
      const value = slot < hookValues.length ? hookValues[slot] : (typeof initial === 'function' ? initial() : initial)
      return [value, (next) => { hookValues[slot] = typeof next === 'function' ? next(value) : next }]
    },
    useEffect() {},
    useCallback(fn) { return fn },
    useRef(initial) {
      const slot = hookIndex
      hookIndex += 1
      return { current: slot < hookValues.length ? hookValues[slot] : initial }
    },
  }

  const dictionaries = {}
  const registrations = []
  const ctx = {
    effect(factory) {
      const disposer = factory()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    on() { return () => {} },
    locale: {
      register(ns, lang, dict) {
        assert.equal(ns, 'dsh-shutdown-scheduler')
        dictionaries[lang] = dict
        return () => {}
      },
      bind(ns) {
        return (key, params) => {
          const template = dictionaries[locale][key]
          if (typeof template !== 'string') throw new Error(`missing ${locale} locale key: ${key}`)
          return params === undefined ? template : template.replace(/\{(\w+)\}/g, (_, name) => {
            if (!Object.hasOwn(params, name)) throw new Error(`missing param ${name} for ${locale} key ${key}`)
            return String(params[name])
          })
        }
      },
      getLocale() { return { active: locale } },
      subscribe() { return () => {} },
    },
    slots: {
      inject(name, callback) {
        const disposer = callback()
        return typeof disposer === 'function' ? disposer : () => {}
      },
      register(registrationOptions, component) {
        registrations.push({ options: registrationOptions, component })
        return () => {}
      },
    },
  }

  let nextState = options.state ?? { ...BASE }
  let respond = options.respond
  const fetch = async (url, init) => {
    assert.equal(url, '/dsh-shutdown/api')
    const request = JSON.parse(init.body)
    requests.push(request)
    if (request.method !== 'state' && respond === undefined) throw new Error(`test harness only allows state requests, got ${request.method}`)
    if (respond !== undefined) {
      const result = await respond(request)
      if (result !== undefined) return { ok: true, json: async () => ({ ok: true, value: result }) }
    }
    return { ok: true, json: async () => ({ ok: true, value: nextState }) }
  }
  const window = {
    __ModuleLoader__: { load(candidate) { spec = candidate } },
    setInterval() { return 1 },
    clearInterval() {},
  }

  runInNewContext(source, {
    window, fetch, Date, Number, String, Math, JSON, Error, RegExp, Object, Array,
    console,
  })
  assert.ok(spec !== null, 'client registers a module')
  assert.equal(spec.id, 'dsh-shutdown-scheduler')
  const plugin = spec.factory((name) => {
    if (name === 'react') return React
    throw new Error(`unexpected module ${name}`)
  })
  plugin.apply(ctx)

  const bySlot = (name) => registrations.filter((entry) => entry.options.name === name)
  assert.equal(bySlot('settings.section').length, 0, 'no Settings entry')
  assert.equal(bySlot('main').length, 1, 'one main page')
  assert.equal(bySlot('sidebar.panellist').length, 1, 'one sidebar row')
  const page = bySlot('main')[0]
  const row = bySlot('sidebar.panellist')[0]
  assert.equal(page.options.key, 'shutdown')
  assert.equal(row.options.id, page.options.key)
  assert.equal(row.options.order, 20)

  function render(state = nextState, props = {}, displayError = null) {
    hookIndex = 0
    hookValues = [state, displayError, false, 0, '09:30', 0]
    const root = page.component(props)
    const nodes = []
    const text = []
    const walk = (node) => {
      if (node === null || node === undefined || node === false || node === true) return
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (typeof node === 'string' || typeof node === 'number') { text.push(String(node)); return }
      if (typeof node.type === 'function') {
        const outerHookIndex = hookIndex
        hookIndex = 0
        walk(node.type(node.props ?? {}))
        hookIndex = outerHookIndex
        return
      }
      assert.equal(typeof node.type, 'string', 'valid element')
      nodes.push(node)
      walk(node.props.children)
    }
    walk(root)
    return { nodes, text }
  }

  return {
    plugin, render, requests, dictionaries, page, row,
    setState(next) { nextState = next },
    setResponder(fn) { respond = fn },
  }
}

test('only the sidebar row and main page are registered; dictionaries match', () => {
  const harness = makeHarness({ locale: 'zh' })
  const zh = harness.dictionaries.zh
  const en = harness.dictionaries.en
  for (const locale of ['zh', 'en']) {
    assert.equal(harness.dictionaries[locale].nav, harness.dictionaries[locale].sidebarLabel)
  }
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  assert.equal(harness.row.options.label(), '电源与会话')
  const page = harness.render(BASE)
  assert.ok(page.text.includes('电源与会话'))
  assert.ok(page.text.includes('关机'))
  assert.ok(page.text.includes('重启'))
  assert.ok(page.text.includes('注销登录'))
  const radios = page.nodes.filter((node) => node.props.role === undefined && node.props['aria-pressed'] !== undefined)
  assert.equal(radios.length, 3)
  for (const radio of radios) assert.equal(typeof radio.props['aria-label'], 'string')
  assert.equal(radios.filter((node) => node.props['aria-pressed'] === 'true').length, 1)
})

test('action switching is disabled whenever something is pending', () => {
  for (const phase of ['countdown', 'scheduled', 'executing']) {
    const harness = makeHarness()
    const page = harness.render({ ...BASE, phase })
    const radios = page.nodes.filter((node) => node.props['aria-pressed'] !== undefined)
    assert.ok(radios.every((radio) => radio.props.disabled === true), `disabled in ${phase}`)
  }
})

test('interactive controls send action-aware commands', () => {
  for (const action of ['shutdown', 'restart', 'logout']) {
    const harness = makeHarness()
    harness.setResponder((request) => ({ ...BASE, ...(request.payload ?? {}) }))
    const tree = harness.render({ ...BASE, action })
    const click = (node, expected) => {
      assert.ok(node !== undefined, `${action} control exists`)
      assert.notEqual(node.props.disabled, true, `${action} control enabled`)
      node.props.onClick()
      assert.deepEqual(harness.requests.at(-1), expected)
    }
    const byKey = (key) => tree.nodes.find((node) => node.type === 'button' && typeof node.props.onClick === 'function' && node.props.key === key)
    click(byKey('arm'), { method: 'arm', payload: { action } })
    click(byKey('set'), { method: 'schedule', payload: { action, at: '09:30' } })
    for (const minutes of [30, 60, 120]) {
      click(byKey(`m${minutes}`), { method: 'schedule', payload: { action, inSeconds: minutes * 60 } })
    }
    const actionButtons = tree.nodes.filter((node) => node.props['aria-pressed'] !== undefined)
    assert.equal(actionButtons.length, 3)
    for (const target of ['shutdown', 'restart', 'logout']) {
      if (target === action) continue
      const label = harness.dictionaries.zh[`action${target.charAt(0).toUpperCase()}${target.slice(1)}`]
      click(actionButtons.find((node) => node.props['aria-label'] === label), { method: 'setAction', payload: { action: target } })
    }
    const switches = tree.nodes.filter((node) => node.props.role === 'switch')
    assert.equal(switches.length, 2)
    click(switches[0], { method: 'setTaskEnd', payload: { enabled: true } })
    click(switches[1], { method: 'setDryRun', payload: { enabled: true } })
  }
  const cancelHarness = makeHarness()
  cancelHarness.setResponder(() => BASE)
  const counting = cancelHarness.render({ ...BASE, action: 'logout', phase: 'countdown', remainingMs: 120000 })
  counting.nodes.find((node) => node.props.key === 'cancel').props.onClick()
  assert.deepEqual(cancelHarness.requests.at(-1), { method: 'cancel', payload: null })
  assert.ok(counting.text.includes('取消注销登录'))
  const scheduled = cancelHarness.render({ ...BASE, action: 'restart', phase: 'scheduled', scheduleSource: 'clock', scheduleLabel: '23:30', scheduledAt: Date.now() + 100000, scheduledInMs: 100000 })
  scheduled.nodes.find((node) => node.props.key === 'cancel-schedule').props.onClick()
  assert.deepEqual(cancelHarness.requests.at(-1), { method: 'cancel', payload: null })
})

test('executing state disables editing and has no cancel or arm buttons', () => {
  const harness = makeHarness()
  const executing = harness.render({ ...BASE, action: 'logout', phase: 'executing' })
  assert.ok(executing.text.some((text) => text.includes('正在执行注销')))
  assert.equal(executing.nodes.find((node) => node.type === 'button' && node.props.key === 'cancel'), undefined)
  assert.equal(executing.nodes.find((node) => node.type === 'button' && node.props.key === 'arm'), undefined)
  for (const control of executing.nodes.filter((node) => ['button', 'input'].includes(node.type))) {
    assert.equal(control.props.disabled, true)
  }
})

test('every control renders without missing locale keys in both languages', () => {
  for (const locale of ['zh', 'en']) {
    const harness = makeHarness({ locale })
    const variants = [
      { ...BASE },
      { ...BASE, action: 'restart', phase: 'countdown', source: 'manual', remainingMs: 120000, lastEvent: 'armed' },
      { ...BASE, action: 'logout', phase: 'countdown', source: 'schedule', remainingMs: 120000, lastEvent: 'armed' },
      { ...BASE, action: 'restart', phase: 'scheduled', scheduleSource: 'delay', scheduledInMs: 120000, lastEvent: 'scheduled' },
      { ...BASE, action: 'logout', phase: 'scheduled', scheduleSource: 'clock', scheduleLabel: '09:30', scheduledAt: Date.now() + 200000, scheduledInMs: 200000, lastEvent: 'scheduled' },
      { ...BASE, action: 'restart', taskEndEnabled: true, runningAgents: 2, lastEvent: 'task-end-enabled' },
      { ...BASE, action: 'logout', taskEndEnabled: true, lastEvent: 'task-end-enabled' },
      { ...BASE, action: 'restart', lastError: 'cannot cancel', lastEvent: 'cancel-failed' },
      { ...BASE, action: 'restart', lastError: 'restart failed', lastEvent: 'arm-failed' },
      { ...BASE, lastEvent: 'action-changed' },
      { ...BASE, lastEvent: 'cancelled' },
      { ...BASE, lastEvent: 'rescheduled' },
      { ...BASE, lastEvent: 'task-started' },
      { ...BASE, action: 'logout', phase: 'executing', lastEvent: 'armed' },
      { ...BASE, action: 'logout', lastEvent: 'executed' },
      { ...BASE, lastEvent: 'executed-dry-run' },
      { ...BASE, lastEvent: 'execution-failed' },
    ]
    for (const state of variants) harness.render(state)
    const loading = harness.render(null)
    assert.ok(loading.text.includes(harness.dictionaries[locale].loading))
    const offline = harness.render(null, {}, 'offline')
    assert.ok(offline.text.some((text) => text.includes('offline')))
    assert.ok(offline.nodes.some((node) => node.type === 'button' && node.props.key === 'retry'))
  }
})

for (const action of ['shutdown', 'restart', 'logout']) {
  test(`${action} page reflects selected action and shows its commands`, () => {
    const harness = makeHarness({ locale: 'zh' })
    const page = harness.render({ ...BASE, action })
    const actionLabel = harness.dictionaries.zh['action' + action.charAt(0).toUpperCase() + action.slice(1)]
    assert.ok(page.text.includes(`当前操作：${actionLabel}`))
    const selected = page.nodes.find((node) => node.props['aria-pressed'] === 'true')
    assert.equal(selected.props['aria-label'], harness.dictionaries.zh['action' + action.charAt(0).toUpperCase() + action.slice(1)])
    if (action === 'logout') {
      assert.equal(page.text.some((text) => text.includes('倒计时由本插件维护')), true)
      assert.equal(page.text.some((text) => text.includes('取消命令')), false)
    }
  })
}

test('localized dictionaries use identical placeholders', () => {
  const harness = makeHarness()
  const zh = harness.dictionaries.zh
  const en = harness.dictionaries.en
  for (const key of Object.keys(zh)) {
    const z = [...String(zh[key]).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    const e = [...String(en[key]).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()
    assert.deepEqual(z, e, `placeholders for ${key}`)
  }
})

test('operation status uses the same copy structure for every action', () => {
  for (const locale of ['zh', 'en']) {
    const harness = makeHarness({ locale })
    const copy = harness.dictionaries[locale]
    const warningMarker = locale === 'zh' ? '倒计时由本插件维护' : 'owns the logout countdown'
    const collectText = (node) => {
      if (node === null || node === undefined || typeof node === 'boolean') return []
      if (Array.isArray(node)) return node.flatMap(collectText)
      if (typeof node === 'string' || typeof node === 'number') return [String(node)]
      return collectText(node.props?.children)
    }
    const banner = (tree) => tree.nodes.find((node) => String(node.props.className).split(' ').includes('dshsd-banner'))
    const bannerText = (tree) => collectText(banner(tree))

    const noteTree = harness.render({ ...BASE, lastEvent: 'action-changed' })
    for (const card of noteTree.nodes.filter((node) => node.props['aria-pressed'] !== undefined)) {
      const name = card.props['aria-label']
      const target = ['shutdown', 'restart', 'logout'].find((id) => name === copy['action' + id.charAt(0).toUpperCase() + id.slice(1)])
      assert.ok(target, `${locale} action card has a label`)
      const note = noteTree.nodes.find((node) => node.props.id === card.props['aria-describedby'])
      assert.equal(note?.type, 'span', `${target} card references its note`)
      const noteCopy = collectText(note).join(' ')
      assert.equal(noteCopy, copy['action' + target.charAt(0).toUpperCase() + target.slice(1) + 'Desc'])
      assert.equal(noteCopy.includes(warningMarker), target === 'logout', `${locale}/${target} warning is in its note only`)
    }

    for (const action of ['shutdown', 'restart', 'logout']) {
      const label = copy['action' + action.charAt(0).toUpperCase() + action.slice(1)]
      const idle = harness.render({ ...BASE, action, lastEvent: 'action-changed' })
      const idleBanner = bannerText(idle)
      for (const line of [
        copy.statusTitle,
        `当前操作：${label}`,
      ]) {
        if (locale === 'zh') assert.ok(idleBanner.includes(line), `${action} idle includes ${line}`)
      }
      assert.ok(idleBanner.includes(locale === 'zh'
        ? copy.statusIdle.replace('{action}', label)
        : copy.statusIdle), `${action} shows the shared idle status`)
      assert.ok(idleBanner.includes(locale === 'zh'
        ? copy.lastEventActionChanged
        : copy.lastEventActionChanged), `${action} shows the same action-changed note`)
      assert.equal(idleBanner.some((line) => line.includes(warningMarker)), false, `${action} has no logout timer copy in the status banner`)
      assert.equal(idleBanner.some((line) => line.includes(locale === 'zh' ? '尚未安排' : 'nothing has been scheduled')), true)

      const armed = harness.render({ ...BASE, action, phase: 'countdown', source: 'manual', remainingMs: 120000, lastEvent: 'armed' })
      assert.ok(banner(armed) !== undefined, `${locale}/${action} has a status banner while counting down`)
      const expectedTitle = copy.statusCountdown.replace('{action}', label)
      const expectedHint = copy.countdownHint.replace('{action}', label)
      const armedBanner = bannerText(armed)
      for (const line of [expectedTitle, expectedHint, copy.sourceManual, copy.lastEventArmed.replace('{action}', label)]) {
        assert.ok(armedBanner.includes(line), `${locale}/${action} countdown includes ${line}`)
      }
      const states = [
        { phase: 'idle', tree: idle },
        { phase: 'countdown', tree: armed },
        { phase: 'countdown', tree: harness.render({ ...BASE, action, phase: 'countdown', source: 'schedule', remainingMs: 120000, lastEvent: 'armed' }) },
        { phase: 'scheduled', tree: harness.render({ ...BASE, action, phase: 'scheduled', scheduleSource: 'delay', scheduledInMs: 120000, lastEvent: 'scheduled' }) },
        { phase: 'executing', tree: harness.render({ ...BASE, action, phase: 'executing', lastEvent: null }) },
      ]
      for (const { phase, tree } of states) {
        const body = bannerText(tree)
        const title = phase === 'countdown'
          ? copy.statusCountdown.replace('{action}', label)
          : copy.statusTitle
        assert.ok(body.includes(title), `${locale}/${action} ${phase} banner title: expected ${JSON.stringify(title)}, got ${JSON.stringify(body)}`)
        assert.ok(body.includes(copy.bannerAction.replace('{action}', label)), `${locale}/${action} banner names the current action`)
        assert.equal(body.some((line) => line.includes(warningMarker)), false, `${locale}/${action} status banner never mixes in the logout-only caveat`)
      }
    }
  }
})
