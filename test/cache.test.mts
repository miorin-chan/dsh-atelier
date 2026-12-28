import assert from 'node:assert/strict'
import test from 'node:test'
import { createSnapshotCache, createWorkspaceStore } from '../dist/cache.js'

test('canonical data keys share across scopes, a changed range never falls back to the old scope', () => {
  const store = createWorkspaceStore({ create: key => ({ key }) })
  const entry = store.bind('session', 'alias', '/real')
  assert.equal(store.resolve('ws:id', 'alias'), entry)
  assert.equal(store.resolve('ws:id'), entry)
  assert.equal(store.resolve('session', 'changed'), null)
  store.drop('', '/real')
  store.bind('new', '/real', '/real')
  assert.equal(store.resolve('session'), null)
  assert.equal(store.resolve('ws:id', 'alias'), null)
  assert.throws(() => createWorkspaceStore({ create: String, maxWorkspaces: 0 }), RangeError)
})

test('residency is bounded by visits, not elapsed time', async () => {
  let clock = 10
  const cache = createSnapshotCache<string>({ freshMs: 1, now: () => clock })
  const visit = (key: string) => cache.read(key, key, async () => ({ key, data: key }))
  for (let i = 0; i < 10; i++) await visit(String(i))
  clock += 600_000
  assert.equal(cache.get('0').data, '0')
  await visit('10')
  assert.equal(cache.get('0').data, '0')
  assert.equal(cache.get('1').data, undefined)
})

test('one pending read per resource, cancellation only tears down the last reader', async () => {
  const store = createWorkspaceStore({ create: String })
  const seen: AbortSignal[] = []
  const reader = async (signal: AbortSignal) => { seen.push(signal); return 1 }
  const a = new AbortController()
  const b = new AbortController()
  const first = store.request('s', 'cwd', 'log', reader, a.signal)
  const second = store.request('ws:id', 'cwd', 'log', reader, b.signal)
  const distinct = store.request('ws:id', 'cwd', 'status', reader, b.signal)
  await Promise.resolve()
  a.abort()
  assert.equal(seen.length, 2)
  assert.equal(seen[0].aborted, false)
  await assert.rejects(first, { name: 'AbortError' })
  assert.deepEqual(await Promise.all([second, distinct]), [1, 1])
  const last = store.request('s', 'cwd', 'log', reader, b.signal)
  await Promise.resolve()
  b.abort()
  assert.equal(seen.at(-1)?.aborted, true)
  await assert.rejects(last, { name: 'AbortError' })
})

test('cold scope binds to a confirmed key, stale reloads retain content, errors allow retry', async () => {
  let clock = 500
  const cache = createSnapshotCache<number>({ freshMs: 10, now: () => clock })
  let calls = 0
  const load = async () => ({ key: 'dir|tasks', data: ++calls })
  await cache.read('s', null, load)
  const first = cache.get('s')
  await cache.read('ws:id', 'dir|tasks', load)
  assert.equal(cache.get('ws:id'), first)
  assert.equal(calls, 1)
  clock += 10
  const failure = new Error('Disconnected')
  const pending = cache.read('s', null, async () => { throw failure })
  assert.equal(cache.get('s').data, 1)
  assert.equal(cache.get('s').loading, true)
  await pending
  assert.deepEqual(cache.get('s'), { data: 1, loading: false, invalidated: false, error: failure })
  await cache.read('s', null, load)
  await cache.read('s', null, load, { activityAt: clock + 1 })
  assert.equal(cache.get('ws:id').data, 3)
  assert.equal(cache.get('s', 'dir|other').data, undefined)
})

test('writes and reconnects invalidate observers and reject late data even from non-cancellable readers', async () => {
  const cache = createSnapshotCache<number>({ freshMs: 1000 })
  let calls = 0
  const load = async () => ({ key: 'dir', data: ++calls })
  await cache.read('ws:id', 'dir', load)
  const stale = Promise.withResolvers<{ key: string; data: number }>()
  const old = cache.read('s', 'dir', () => stale.promise, { force: true })
  await Promise.resolve()
  let notified = 0
  const stop = cache.subscribe(() => { notified++ })
  cache.invalidate('s', 'dir')
  assert.equal(cache.get('ws:id').invalidated, true)
  const fresh = cache.read('ws:id', 'dir', load)
  const duplicate = cache.read('s', 'dir', load, { force: true })
  await Promise.all([fresh, duplicate])
  assert.equal(notified, 3)
  stop()
  stale.resolve({ key: 'dir', data: -1 })
  await old
  assert.equal(calls, 2)
  assert.equal(cache.get('s').data, 2)
  cache.invalidateAll()
  assert.equal(cache.get('s').invalidated, true)
  assert.equal(notified, 3)
})

test('different cold scopes resolving to the same canonical key keep the latest result', async () => {
  const cache = createSnapshotCache<number>({ freshMs: 1000 })
  const stale = Promise.withResolvers<{ key: string; data: number }>()
  const old = cache.read('s', null, () => stale.promise)
  await cache.read('ws:id', null, async () => ({ key: 'dir', data: 2 }))
  stale.resolve({ key: 'dir', data: 1 })
  await old
  assert.equal(cache.get('s').data, 2)
  assert.equal(cache.get('s'), cache.get('ws:id'))
})

test('coalesced cold scopes all follow the confirmed directory and can remove it without the hint', async () => {
  const cache = createSnapshotCache<number>({ freshMs: 1000 })
  let calls = 0
  const read = (scope: string) => cache.read(scope, 'alias', async () => ({ key: 'dir', data: ++calls }))
  await Promise.all([read('s'), read('ws:id')])
  assert.equal(calls, 1)
  assert.equal(cache.get('ws:id').data, 1)
  cache.drop('ws:id')
  assert.equal(cache.get('s').data, undefined)
  assert.equal(cache.get('s', 'alias').data, undefined)
})

test('a late cold lookup cannot rebind a moved scope, blur silently expires its current snapshot', async () => {
  const cache = createSnapshotCache<number>({ freshMs: 1000 })
  for (const hint of [null, 'old-alias']) {
    const scope = hint ?? 's'
    const stale = Promise.withResolvers<{ key: string; data: number }>()
    const old = cache.read(scope, hint, () => stale.promise)
    await cache.read(scope, 'new', async () => ({ key: 'new', data: 2 }))
    stale.resolve({ key: 'old', data: 1 })
    await old
    assert.equal(cache.get(scope).data, 2)
  }
  const stop = cache.subscribe(() => assert.fail('blur must not wake readers'))
  cache.markAllStale()
  stop()
  await cache.read('s', 'new', async () => ({ key: 'new', data: 3 }))
  assert.equal(cache.get('s').data, 3)
})

test('drop and disposal cancel outstanding loads without recreating evicted entries', async () => {
  const cache = createSnapshotCache<number>({ freshMs: 10 })
  const signals: AbortSignal[] = []
  const load = async (signal: AbortSignal) => { signals.push(signal); return { key: 'dir', data: 1 } }
  const old = cache.read('s', 'dir', load)
  await Promise.resolve()
  cache.drop('s')
  await old
  assert.equal(cache.get('s', 'dir').data, undefined)
  const next = cache.read('s', 'dir', load)
  await Promise.resolve()
  cache.dispose()
  await next
  await cache.read('s', 'dir', load)
  assert.equal(cache.get('s', 'dir').data, undefined)
  assert.deepEqual(signals.map(signal => signal.aborted), [true, true])
})
