import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import { act, createElement as h } from 'react'
import { createReadingStore, registerAtelier } from '../dist/index.js'
import { binding, registerPageCommand } from '../dist/shortcuts.js'
import { createWorkspaceSelectionStore } from '../dist/workbench.js'

function source(value) {
  const listeners = new Set()
  return {
    getSnapshot: () => value,
    set(next) { value = next; for (const notify of listeners) notify() },
    subscribe(notify) { listeners.add(notify); return () => listeners.delete(notify) },
    listeners,
  }
}

const alpha = { workspaceId: 'a', path: '/a', title: 'A', sessionIds: ['s'] }
const beta = { workspaceId: 'b', path: '/b', title: 'B', sessionIds: [] }
const current = { id: 's', retainedBy: { mainView: 1 }, updatedAt: 20, cwd: '/sub' }
const command = id => ({ id, label: () => id })

async function setup(t) {
  const { window } = new JSDOM('<main></main>', { pretendToBeVisual: true, url: 'https://localhost/' })
  const { document, localStorage, sessionStorage } = window
  window.HTMLElement.prototype.scrollIntoView = () => {}
  const globals = { window, document, localStorage, sessionStorage, IS_REACT_ACT_ENVIRONMENT: true }
  Object.assign(globalThis, globals)
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(document.querySelector('main'))
  const list = source({ items: [alpha, beta], phase: 'ready' })
  const sessions = source({ byId: { s: current } })
  const panelInfo = source({ activePanelId: null })
  const keys = source([])
  const mounted = source('s')
  const effects = []
  const views = new Map()
  const commands = new Map()
  const inputs = new Set()
  const opens = []
  const resets = new Set()
  const dictionaries = new Map()
  const selectPanel = activePanelId => panelInfo.set({ activePanelId })
  function plugin(name = 'one', overrides = {}) {
    const cleanup = []
    function dispose() { while (cleanup.length) cleanup.pop()() }
    effects.push(dispose)
    const ctx = {
      effect(install) { cleanup.push(install()) },
      inject(_deps, fn) { fn(ctx) },
      on(event, fn) { assert.equal(event, 'connection/reset'); resets.add(fn); return () => resets.delete(fn) },
      locale: {
        register(ns, dicts) { dictionaries.set(ns, dicts); return () => dictionaries.delete(ns) },
        bind: ns => key => dictionaries.get(ns).en[key],
        subscribe: () => () => {}, getLocale: () => ({ active: 'en' }),
      },
      slots: {
        inject: (_name, install) => install(),
        register({ name, id, key }, component) {
          const address = `${name}/${key ?? id}`
          assert.ok(!views.has(address))
          views.set(address, component)
          return () => views.delete(address)
        },
      },
      sessions: { list: sessions }, workspaces: { list }, layout: { panelInfo, selectPanel },
      uiWorkspace: {
        openSession(id) { selectPanel(null); mounted.set(id) },
        async openWorkspace(id, prepare) { prepare(`new-${id}`); this.openSession(`new-${id}`) },
      },
      sidebarRightTabs: { register: () => () => {} },
      sidebarRight: { mounted, openTab: kind => opens.push(kind), active: () => null, isExpanded: () => false },
      shortcuts: {
        runtime: 'web', catalog: keys,
        register(command) { commands.set(command.id, command); return () => commands.delete(command.id) },
        observeFixedInput(fn) { inputs.add(fn); return () => inputs.delete(fn) },
      },
    }
    let rendered
    const api = registerAtelier(ctx, {
      panelId: name, namespace: name, storagePrefix: name, order: 1, Icon: () => null, navLabel: () => name,
      sidebar: { id: name, kind: name, guideId: name, title: () => name, description: () => name, order: 1 },
      shortcuts: { sidebar: command(name), workbench: command(`${name}.open`), close: command(`${name}.close`),
        refresh: command(`${name}.refresh`) },
      load: async () => ({}),
      renderBody(_module, props) { rendered = props; return h('article', {}, props.scopeId) },
      ...overrides,
    })
    return {
      ...api, ctx, dispose, props: () => rendered,
      main: () => act(async () => { selectPanel(name); root.render(h(views.get(`main/${name}`))) }),
      sidebar: (tab = { visible: true }) => act(async () => {
        selectPanel(null)
        root.render(h(views.get(`sidebar.right.pane.tab/${name}`), { sessionId: 's', useTabInfo: () => ({ tab }) }))
      }),
    }
  }
  t.after(() => {
    act(() => root.unmount())
    effects.forEach(dispose => dispose())
    window.close()
    for (const key of Object.keys(globals)) delete globalThis[key]
    for (const registry of [views, dictionaries, commands, inputs, resets, list.listeners, sessions.listeners, keys.listeners]) {
      assert.equal(registry.size, 0)
    }
  })
  return { plugin, list, sessions, keys, resets, commands, inputs, views, opens, panelInfo, selectPanel,
    clear: () => act(() => root.render(null)) }
}

test('one body per activation, explicit jumps only, independent entry preferences and authoritative removals', async t => {
  const { plugin, views, opens, panelInfo, list, clear } = await setup(t)
  let loads = 0, installed = 0
  const removed = [], jumps = []
  const one = plugin('one', {
    load: async () => ++loads, install() { installed++; return () => installed-- },
    onRemove: workspace => removed.push(workspace.workspaceId), handoff: (...args) => jumps.push(args),
  })
  plugin('two')
  await one.sidebar({ visible: false })
  assert.equal(loads, 0)
  await one.sidebar()
  assert.equal(one.props().cwd, '/sub')
  act(() => one.props().viewJump.onJump())
  assert.equal(panelInfo.getSnapshot().activePanelId, 'one')
  await one.main()
  assert.equal(one.props().scopeId, 'ws:a')
  await act(async () => one.props().viewJump.onJump())
  assert.deepEqual(opens, ['one'])
  assert.deepEqual(jumps, [['s', 'ws:a', { preserveTiled: true }], ['ws:a', 's', { preserveTiled: false }]])
  act(() => one.openWorkspace('b'))
  assert.equal(one.props().scopeId, 'ws:b')
  assert.equal(one.props().viewJump.label, 'Open in a new session sidebar')
  assert.equal(jumps.length, 2)
  assert.equal(loads, 1)
  assert.equal(installed, 1)
  act(() => list.set({ phase: 'pending', items: [] }))
  assert.deepEqual(removed, [])
  act(() => list.set({ phase: 'ready', items: [alpha] }))
  assert.deepEqual(removed, ['b'])
  clear()
  one.preference.setEnabled(false)
  assert.equal(panelInfo.getSnapshot().activePanelId, null)
  assert.ok(!views.has('main/one') && !views.has('sidebar.panellist/one') && views.has('main/two'))
  await one.sidebar()
  assert.equal(one.props().viewJump, undefined)
  clear()
  one.dispose()
  assert.equal(installed, 0)
})

test('stale workspace navigation and pending module installation are cancelled on teardown', async t => {
  const { plugin, opens, clear } = await setup(t)
  const jump = Promise.withResolvers()
  const one = plugin('one', { handoff: () => assert.fail('stale handoff') })
  one.openWorkspace('b')
  one.ctx.uiWorkspace.openWorkspace = async (_, prepare) => { await jump.promise; prepare('s') }
  await one.main()
  one.props().viewJump.onJump()
  act(() => one.openWorkspace('a'))
  jump.resolve()
  await act(async () => {})
  assert.deepEqual(opens, [])
  const loading = Promise.withResolvers()
  const two = plugin('two', { load: () => loading.promise, install: () => assert.fail('installed after disposal') })
  await two.main()
  clear()
  two.dispose()
  loading.resolve({})
  await act(async () => {})
})

test('switching tabs during a cold connection cancels the host open before it changes the conversation', async t => {
  const { plugin, opens } = await setup(t)
  const ready = Promise.withResolvers()
  const handoffs = []
  const one = plugin('one', { handoff: (...args) => handoffs.push(args) })
  let opened = false
  one.ctx.uiWorkspace.openWorkspace = async (_, prepare) => {
    await ready.promise
    prepare('new-b')
    opened = true
  }
  await one.main()
  act(() => one.openWorkspace('b'))
  one.props().viewJump.onJump()
  act(() => document.querySelector('[role=tab]').click())
  ready.resolve()
  await act(async () => {})
  assert.equal(opened, false)
  assert.deepEqual(handoffs, [])
  assert.deepEqual(opens, [])
})

test('a failed cold open offers a localized retry and shares the successful result', async t => {
  const { plugin } = await setup(t)
  t.mock.method(console, 'warn', () => {})
  let attempts = 0
  const one = plugin('one', { async load() { if (++attempts === 1) throw new Error('offline'); return {} } })
  await one.main()
  assert.equal(document.querySelector('[role=alert]').textContent, 'Unable to load this view')
  await act(async () => document.querySelector('[role=alert] + button').click())
  await one.sidebar()
  assert.equal(attempts, 2)
  assert.equal(document.querySelector('article').textContent, 's')
})

test('refresh sources pause for hidden documents and command bindings follow visible tabs', async t => {
  const { plugin, resets, sessions } = await setup(t)
  const marks = []
  const one = plugin('one', { onInvalidate: reason => marks.push(reason) })
  let commands
  const actions = { bindCommands(value) { commands = value; return () => { commands = undefined } } }
  await one.sidebar({ visible: true, actions })
  assert.equal(one.props().refresh, null)
  act(() => commands.refresh())
  assert.equal(one.props().refresh.reason, 'manual')
  act(() => sessions.set({ byId: { s: { ...current, updatedAt: 42 } } }))
  assert.equal(one.props().refresh.reason, 'activity')
  act(() => window.dispatchEvent(new window.Event('blur')))
  act(() => window.dispatchEvent(new window.Event('focus')))
  assert.equal(one.props().refresh.reason, 'focus')
  act(() => resets.forEach(fn => fn()))
  assert.deepEqual(one.props().refresh, { reason: 'reset', revision: 4 })
  const visibility = value => act(() => {
    Object.defineProperty(document, 'visibilityState', { value, configurable: true })
    document.dispatchEvent(new window.Event('visibilitychange'))
  })
  visibility('hidden')
  assert.ok(!document.querySelector('article'))
  assert.equal(commands, undefined)
  act(() => resets.forEach(fn => fn()))
  assert.deepEqual(marks, ['blur', 'reset', 'hidden', 'reset'])
  visibility('visible')
  assert.equal(document.querySelector('article').textContent, 's')
  await one.sidebar({ visible: false, actions })
  assert.equal(commands, undefined)
})

test('two installed plugins follow Web rebinding and only the focused active panel consumes a gesture', async t => {
  const { plugin, keys, inputs, commands, selectPanel } = await setup(t)
  const one = plugin('one'), two = plugin('two')
  await one.main()
  await two.main()
  const target = document.querySelector('article')
  const context = { modal: null, target, region: 'page' }
  assert.equal(commands.get('one').resolve(context).status, 'pass')
  assert.equal(commands.get('one.open').resolve({ ...context, modal: 'dialog' }).status, 'pass')
  function press(changes = {}, owner = context) {
    let consumed = 0
    const gesture = { code: 'KeyY', alt: true, meta: true, shift: false, control: false, ...changes }
    act(() => inputs.forEach(fn => fn({ type: 'keydown', gesture, context: owner, consume() { consumed++ } })))
    return consumed
  }
  const row = id => ({ id, aria: 'Alt+Meta+Y', binding: { code: 'KeyY', modifiers: ['alt', 'meta'] } })
  assert.equal(press(), 0)
  act(() => keys.set([row('page.refresh')]))
  for (const change of [{ composing: true }, { defaultPrevented: true }, { meta: false }, { code: 'KeyR' }, { shift: true }]) {
    assert.equal(press(change), 0)
  }
  for (const change of [{ target: document.body }, { region: 'terminal' }, { modal: 'dialog' }, { source: 'menu' }]) {
    assert.equal(press({}, { ...context, ...change }), 0)
  }
  assert.equal(press(), 1)
  assert.equal(press({ repeat: true }), 1)
  assert.deepEqual(two.props().refresh, { reason: 'manual', revision: 1 })
  assert.equal(one.props().refresh, null)
  act(() => keys.set([row('page.close')]))
  assert.equal(press(), 1)
  assert.equal(localStorage.getItem('two.tabs'), '[]')
  assert.equal(localStorage.getItem('one.tabs'), '["a"]')
  selectPanel(null)
  assert.equal(commands.get('one').resolve(context).status, 'handled')
})

test('Desktop retains editable command identities on default conflicts and drops stale dispatch', () => {
  const attempts = []
  const host = { runtime: 'desktop', catalog: source([{ id: 'example.refresh', aria: 'Meta+Y' }]),
    register(value) { attempts.push(value); if (attempts.length === 1) throw new Error('conflicting default'); return () => {} } }
  const selection = createWorkspaceSelectionStore('desk', null)
  selection.select('a')
  const config = command('example.refresh')
  const refreshes = []
  registerPageCommand(host, 'refresh', config, selection, () => true, id => refreshes.push(id))
  assert.equal(attempts[0].defaults['desktop:macos'].code, 'KeyR')
  assert.deepEqual(attempts[1].defaults, {})
  assert.equal(binding(host, 'refresh', config).aria, 'Meta+Y')
  assert.equal(binding(host, 'refresh'), undefined)
  const shell = { isConnected: true, dataset: { vcsWorkbench: 'a' } }
  const invoke = () => attempts[1].resolve({ modal: null, target: { closest: () => shell } })
  invoke().run()
  const queued = invoke()
  selection.select('b')
  queued.run()
  assert.equal(invoke().status, 'pass')
  assert.deepEqual(refreshes, ['a'])
})

test('reading handoff copies once and rejects corrupt persisted state', () => {
  const store = new Map()
  globalThis.sessionStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }
  try {
    const reading = createReadingStore('reader', value => typeof value === 'string' ? value : undefined)
    reading.set('s', 'first')
    reading.handoff('s', 'ws:a')
    reading.set('s', 'next')
    reading.dispose()
    assert.equal(reading.get('ws:a'), 'first')
    store.set('reader:s', '{}')
    assert.equal(reading.get('s'), undefined)
    reading.drop('ws:a')
    assert.equal(reading.get('ws:a'), undefined)
  } finally { delete globalThis.sessionStorage }
})
