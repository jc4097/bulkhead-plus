'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHarness, flush } = require('./harness')

const ID = 'firefox-container-1'
const OTHER = 'firefox-container-2'
const CONTAINERS = {
  [ID]: { ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101', city: 'Dusseldorf', country: 'Germany', cc: 'de' },
  [OTHER]: { ip: '10.124.0.6', port: 1080, host: 'se-sto-wg-001', socksHost: 'se-sto-wg-socks5-001', city: 'Stockholm', country: 'Sweden', cc: 'se' }
}
const MIN = 60 * 1000

async function withHarness (opts, fn) {
  if (typeof opts === 'function') { fn = opts; opts = {} }
  const h = await createHarness({ containers: CONTAINERS, ...opts })
  try {
    await fn(h)
    assert.deepEqual(h.errors, [])
  } finally {
    await h.dispose()
  }
}
const setHealth = (h, id, health) => h.eval(`markHealth(${JSON.stringify(id)}, ${JSON.stringify(health)}, 'test', ${health === 'up' ? "'192.0.2.1'" : 'undefined'})`)
const healthOf = (h, id) => h.eval(`state.containers[${JSON.stringify(id)}].health`)
const socksHost = r => r && r[0] && r[0].host
const req = (h, over = {}) => h.request({ url: 'https://example.org/page', type: 'main_frame', cookieStoreId: ID, ...over })

test('1. overlay self-test passes against current upstream', () => withHarness(async (h) => {
  assert.equal(h.eval('fork.ok'), true)
  assert.deepEqual(h.json(h.eval('fork.missing')), [])
  assert.equal(h.eval('decide.name'), 'forkDecide')
  assert.equal(h.eval('route.name'), 'forkRoute')
  assert.equal(h.eval('markHealth.name'), 'forkMarkHealth')
  assert.equal(h.eval('badgeTab.name'), 'forkBadgeTab')
  const snap = await h.rpc('state')
  assert.equal(snap.ok, true)
  assert.deepEqual(h.json(snap.missing), [])
  assert.deepEqual(h.json(snap.bypass), {})
  assert.equal(snap.version, '1.0.9.1')
}))

test('2. baseline without bypass: up is proxied and allowed, down is blocked', () => withHarness(async (h) => {
  setHealth(h, ID, 'up')
  let r = req(h)
  assert.equal(socksHost(r.routed), '10.124.0.5')
  assert.equal(r.proxyInfo.connectionIsolationKey, ID)
  assert.equal(r.allowed, true)
  assert.deepEqual(h.json(r.result), {})

  setHealth(h, ID, 'down')
  r = req(h)
  assert.equal(r.allowed, false)
  assert.deepEqual(h.json(r.result), { cancel: true })
  // the blocked page is shown
  assert.ok(h.calls.tabUpdates.some(u => u.props.url.includes('blocked/blocked.html') && u.props.url.includes('reason=proxy-down')))
  // a down container never goes direct on its own
  assert.notEqual(r.routed, null)
  // unmanaged container is untouched by the fork
  const u = req(h, { cookieStoreId: 'firefox-container-9' })
  assert.deepEqual(u.routed, { type: 'direct' })
  assert.equal(u.allowed, true)
}))

test('3. a bypass can only start on a down container', () => withHarness(async (h) => {
  for (const health of ['misrouted', 'taken']) {
    setHealth(h, ID, health)
    assert.equal(healthOf(h, ID), health)
    await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 }), /nur möglich/, health)
    assert.equal(h.eval('fork.bypasses.size'), 0, health)
    assert.equal(req(h).allowed, false, health)
  }
  // up/unknown: the click asks for a fresh check and waits for its verdict.
  // Nothing is open while it waits, and a proxy that answers gets no bypass.
  h.setFetch(() => new Promise(() => {}))
  for (const health of ['up', 'unknown']) {
    setHealth(h, ID, health)
    const p = h.rpc('bypassStart', { cookieStoreId: ID })
    p.catch(() => null)
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(h.eval('fork.bypasses.size'), 0, health)
    assert.equal(req(h).allowed, health === 'up', health)
    assert.notEqual(req(h).routed, null, health)
    setHealth(h, ID, 'up')
    await assert.rejects(p, /nur möglich/, health)
    assert.equal(h.eval('fork.bypasses.size'), 0, health)
    assert.notEqual(req(h).routed, null, health)
  }
  // a check that ends in a wrong exit gets none either
  {
    const p = h.rpc('bypassStart', { cookieStoreId: ID })
    p.catch(() => null)
    await new Promise(resolve => setTimeout(resolve, 20))
    setHealth(h, ID, 'misrouted')
    await assert.rejects(p, /nur möglich/)
    assert.equal(h.eval('fork.bypasses.size'), 0)
  }
  // the check convicts the proxy: now it starts
  {
    setHealth(h, ID, 'up')
    const p = h.rpc('bypassStart', { cookieStoreId: ID })
    await new Promise(resolve => setTimeout(resolve, 20))
    assert.equal(h.eval('fork.bypasses.size'), 0)
    setHealth(h, ID, 'down')
    assert.deepEqual(h.json(await p), { until: null })
    assert.equal(req(h).routed, null)
    await h.rpc('bypassEnd', { cookieStoreId: ID })
    h.calls.notifications.length = 0
  }
  h.setFetch(() => Promise.reject(new TypeError('NetworkError')))
  setHealth(h, ID, 'down')
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: 'firefox-container-9' }), /kein Proxy/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: 'firefox-default' }), /kein Proxy/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: '__proto__' }), /kein Proxy/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: 'constructor' }), /kein Proxy/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: 'toString' }), /kein Proxy/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: '' }), /Kein Container/)
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: 5 }), /Kein Container/)
  await assert.rejects(h.rpc('bypassStart', {}), /Kein Container/)
  await assert.rejects(h.rpc('bypassStart'), /Kein Container/)
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.deepEqual(h.json((await h.rpc('state')).bypass), {})
  assert.equal(h.calls.notifications.length, 0)
  // not ready
  h.eval('state.ready = false')
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID }), /startet noch/)
  h.eval('state.ready = true')
  // unknown command
  await assert.rejects(h.rpc('nope'), /unknown command/)
}))

test('4. a started bypass opens exactly that container for non-speculative requests without a proxy', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  setHealth(h, OTHER, 'down')
  const t0 = Date.now()
  const res = await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 15 })
  assert.ok(res.until >= t0 + 15 * MIN && res.until <= Date.now() + 15 * MIN)
  const snap = await h.rpc('state')
  assert.equal(snap.bypass[ID].until, res.until)
  assert.equal(snap.bypass[ID].startedAt, res.until - 15 * MIN)
  assert.deepEqual(Object.keys(snap.bypass), [ID])
  assert.equal(h.calls.notifications.length, 1)
  assert.equal(h.calls.notifications[0].options.title, 'Container ohne VPN geöffnet')

  // main_frame and sub-resources go direct and pass the real gate
  for (const type of ['main_frame', 'xmlhttprequest', 'image']) {
    const r = req(h, { type })
    assert.equal(r.routed, null, type)
    assert.equal(r.proxyInfo, undefined)
    assert.equal(r.allowed, true, type)
  }
  // another managed, down container stays blocked, and is still routed to its proxy
  const o = req(h, { cookieStoreId: OTHER })
  assert.equal(o.allowed, false)
  assert.equal(socksHost(o.routed), '10.124.0.6')
  // speculative in the bypassed container: refused at the router and the gate
  const s = req(h, { type: 'speculative' })
  assert.equal(s.allowed, false)
  assert.notEqual(s.routed, null)
  assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'speculative', cookieStoreId: ID })).cancel, true)
  // arrives at the gate WITH a proxy: blocked, even though a bypass is live
  const withProxy = h.gate({
    url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID,
    proxyInfo: { type: 'socks', host: '10.124.0.5', port: 1080, proxyDNS: true, connectionIsolationKey: ID }
  })
  assert.equal(h.json(withProxy).cancel, true)
  const foreign = h.gate({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID, proxyInfo: { type: 'http', host: '1.2.3.4', port: 8080 } })
  assert.equal(h.json(foreign).cancel, true)
  // no cookieStoreId (unattributed) is not helped by the bypass
  assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'main_frame', tabId: 3, cookieStoreId: undefined })).cancel, true)
  // the bypass is memory only and shows on the badge
  h.calls.badgeText.length = 0
  h.setTabs([{ id: 7, cookieStoreId: ID, url: 'https://example.org/' }, { id: 8, cookieStoreId: OTHER, url: 'https://example.org/' }])
  await h.eval('updateAllBadges()')
  await flush()
  assert.ok(h.calls.badgeText.some(c => c.tabId === 7 && c.text === 'IP!'))
  assert.ok(!h.calls.badgeText.some(c => c.tabId === 8 && c.text === 'IP!'))

  // a recheck in progress ('unknown') must not cut the user off; the bypass stays
  setHealth(h, ID, 'unknown')
  assert.equal(h.eval('fork.bypasses.has(' + JSON.stringify(ID) + ')'), true)
  assert.equal(req(h).allowed, true)
  setHealth(h, ID, 'down')
  assert.equal(req(h).allowed, true)
}))

test('4b. bypass durations: 15/30/60 or none; anything else is refused', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  for (const [minutes, expect] of [[15, 15], [60, 60], [30, 30], [undefined, null], [0, null]]) {
    const r = await h.rpc('bypassStart', { cookieStoreId: ID, minutes })
    const snap = await h.rpc('state')
    if (expect === null) {
      assert.equal(snap.bypass[ID].until, null, String(minutes))
      assert.equal(snap.bypass[ID].unlimited, true, String(minutes))
      assert.equal(req(h).routed, null, String(minutes))
    } else {
      assert.equal(snap.bypass[ID].unlimited, false, String(minutes))
      assert.equal(snap.bypass[ID].until - snap.bypass[ID].startedAt, expect * MIN, String(minutes))
    }
    assert.equal(r.until, snap.bypass[ID].until)
  }
  // a mangled value never becomes "no limit": it starts nothing
  h.eval('fork.bypasses.clear()')
  for (const minutes of [600, '15', -1, true]) {
    await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID, minutes }), /Ungültige Dauer/, String(minutes))
    assert.equal(h.eval('fork.bypasses.size'), 0, String(minutes))
  }
  await h.rpc('bypassStart', { cookieStoreId: ID })
  // "no limit" carries its 12 h ceiling
  assert.equal(h.eval(`fork.bypasses.get(${JSON.stringify(ID)}).maxUntil - fork.bypasses.get(${JSON.stringify(ID)}).startedAt`), 12 * 60 * MIN)
  // without a limit it still ends the moment the proxy answers again
  await h.rpc('bypassStart', { cookieStoreId: ID })
  setHealth(h, ID, 'up')
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.notEqual(req(h).routed, null)
  setHealth(h, ID, 'down')
  assert.equal(req(h).allowed, false)
  await h.rpc('bypassStart', { cookieStoreId: ID })
  assert.equal(h.eval('fork.bypasses.size'), 1)
}))

test('5. probe-marked URLs in a bypassed container are never routed direct', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  const forged = `https://am.i.mullvad.net/json?bkh_probe=${'c'.repeat(32)}`
  let r = req(h, { url: forged, type: 'xmlhttprequest' })
  assert.notEqual(r.routed, null)
  assert.equal(socksHost(r.routed), '10.124.0.5')
  assert.equal(r.allowed, false, 'forged probe: proxied, so the gate refuses it while down')
  // marker in an unrelated URL
  r = req(h, { url: `https://example.org/?bkh_probe=${'d'.repeat(32)}`, type: 'xmlhttprequest' })
  assert.notEqual(r.routed, null)
  // a real token (issued by upstream's probe) is routed to the container's proxy, not direct
  const tok = 'e'.repeat(32)
  h.eval(`probeTargets.set('${tok}', ${JSON.stringify(ID)}); state.probeTokens.add('${tok}')`)
  r = req(h, { url: `https://am.i.mullvad.net/json?bkh_probe=${tok}`, type: 'xmlhttprequest', cookieStoreId: 'firefox-default' })
  assert.equal(socksHost(r.routed), '10.124.0.5')
  assert.equal(r.allowed, true, 'valid probe through its own proxy is allowed by upstream')
  // the same probe seen without a proxy is refused, bypass or not
  const tok2 = 'f'.repeat(32)
  h.eval(`probeTargets.set('${tok2}', ${JSON.stringify(ID)}); state.probeTokens.add('${tok2}')`)
  const direct = h.gate({ url: `https://am.i.mullvad.net/json?bkh_probe=${tok2}`, type: 'xmlhttprequest', cookieStoreId: 'firefox-default' })
  assert.equal(h.json(direct).cancel, true)
}))

test('6. recovery (up) ends the bypass, notifies, reloads tabs, and traffic is proxied again', () => withHarness(async (h) => {
  h.setTabs([
    { id: 7, cookieStoreId: ID, url: 'https://example.org/' },
    { id: 8, cookieStoreId: ID, url: 'http://example.net/' },
    { id: 9, cookieStoreId: ID, url: 'about:blank' },
    { id: 10, cookieStoreId: ID, url: 'moz-extension://x/blocked.html' },
    { id: 11, cookieStoreId: ID, url: 'https://discarded.example/', discarded: true },
    { id: 12, cookieStoreId: OTHER, url: 'https://other.example/' }
  ])
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  assert.equal(req(h).allowed, true)
  h.calls.notifications.length = 0
  setHealth(h, ID, 'up')
  await flush()
  const snap = await h.rpc('state')
  assert.deepEqual(h.json(snap.bypass), {})
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.equal(h.calls.notifications.length, 1)
  assert.equal(h.calls.notifications[0].options.title, 'Wieder über den Proxy')
  assert.deepEqual(h.calls.reloads.map(c => c.tabId).sort(), [7, 8])
  const r = req(h)
  assert.equal(socksHost(r.routed), '10.124.0.5')
  assert.equal(r.allowed, true)
}))

test('7. misrouted ends the bypass and blocks', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  assert.equal(req(h).allowed, true)
  h.calls.notifications.length = 0
  setHealth(h, ID, 'misrouted')
  await flush()
  assert.deepEqual(h.json((await h.rpc('state')).bypass), {})
  assert.equal(h.calls.notifications.at(-1).options.title, 'Freigabe ohne VPN beendet')
  const r = req(h)
  assert.equal(r.allowed, false)
  assert.notEqual(r.routed, null)
  // taken ends it as well
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID })
  setHealth(h, ID, 'taken')
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.equal(req(h).allowed, false)
}))

test('8. bypassEnd and expiry block again', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  assert.equal(req(h).allowed, true)
  assert.deepEqual(h.json(await h.rpc('bypassEnd', { cookieStoreId: ID })), {})
  assert.deepEqual(h.json((await h.rpc('state')).bypass), {})
  assert.equal(req(h).allowed, false)
  // ending something that is not there is harmless
  await h.rpc('bypassEnd', { cookieStoreId: ID })
  await h.rpc('bypassEnd', { cookieStoreId: 5 })
  await h.rpc('bypassEnd', {})

  // expiry by time: the entry is still in the map, but dead to router and gate
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 15 })
  assert.equal(req(h).allowed, true)
  h.setNow(Date.now() + 14 * MIN)
  assert.equal(req(h).allowed, true)
  h.setNow(Date.now() + 16 * MIN)
  assert.equal(h.eval('fork.bypasses.size'), 1)
  const r = req(h)
  assert.equal(r.allowed, false)
  assert.notEqual(r.routed, null)
  h.setNow(null)
  // the entry itself in the past
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 15 })
  h.eval(`fork.bypasses.get(${JSON.stringify(ID)}).until = Date.now() - 1`)
  assert.equal(req(h).allowed, false)
  for (const bad of ['NaN', 'undefined', 'Infinity', 'null', "'9999999999999'"]) {
    h.eval(`fork.bypasses.get(${JSON.stringify(ID)}).until = ${bad}`)
    assert.equal(req(h).allowed, false, bad)
  }
  // the expiry timer ends the entry (fire it by hand) and notifies
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 15 })
  h.calls.notifications.length = 0
  h.eval(`(() => { const b = fork.bypasses.get(${JSON.stringify(ID)}); b.until = Date.now() - 1 })()`)
  assert.equal(req(h).allowed, false)
}))

test('8b. unassigning the container (or a new health state) leaves no usable bypass behind', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID })
  // container removed from state: the stale entry opens nothing (container is simply not managed any more)
  h.eval(`delete state.containers[${JSON.stringify(ID)}]`)
  const r = h.request({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID })
  assert.deepEqual(r.routed, { type: 'direct' })
  assert.equal(h.eval('forklib.routesDirect(fork.bypasses, state, { url: "https://a/", type: "main_frame", cookieStoreId: ' + JSON.stringify(ID) + ' }, Date.now(), probeToken)'), false)
  // and a new assignment with the same id does not inherit the stale bypass unless the user starts one:
  // health 'unknown' (fresh assignment) is covered by bypassLive on purpose, so the id must be re-checked
  // by the user; the entry above is still in the map, which the sweep removes after a storage change.
  assert.equal(h.eval('fork.bypasses.size'), 1)
}))

test('9. RPC: only the extension\'s own pages get an answer', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  const bad = [
    { id: h.EXT_ID, url: 'https://evil.example/' },
    { id: h.EXT_ID, url: 'https://evil.example/' + h.EXT_BASE },
    { id: h.EXT_ID, url: 'moz-extension://test-uuid.evil.example/popup.html' },
    { id: h.EXT_ID, url: 'moz-extension://other-uuid/popup/popup.html' },
    { id: h.EXT_ID },
    { id: 'someone-else@example.org', url: h.EXT_BASE + 'popup/popup.html' },
    { url: h.EXT_BASE + 'popup/popup.html' },
    { id: 'someone-else@example.org', url: 'https://evil.example/' },
    undefined,
    null
  ]
  for (const sender of bad) {
    const p = h.openPort(sender)
    assert.equal(p.disconnected, true, JSON.stringify(sender))
    await p.send({ rid: 1, cmd: 'bypassStart', args: { cookieStoreId: ID } })
    await p.send({ rid: 2, cmd: 'state' })
    await flush()
    assert.deepEqual(p.replies, [], JSON.stringify(sender))
  }
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.equal(req(h).allowed, false)
  // a port with another name is not ours: no reply (and it is not a way in)
  const other = h.openPort(h.legitSender(), 'something-else')
  await other.send({ rid: 1, cmd: 'bypassStart', args: { cookieStoreId: ID } })
  await flush()
  assert.deepEqual(other.replies, [])
  assert.equal(h.eval('fork.bypasses.size'), 0)
  // the legit one works, and malformed messages are ignored
  const ok = h.openPort(h.legitSender())
  assert.equal(ok.disconnected, false)
  for (const m of [null, 5, 'x', {}, { cmd: 5 }, { rid: 1 }]) await ok.send(m)
  await flush()
  assert.deepEqual(ok.replies, [])
  await ok.send({ rid: 'r1', cmd: 'bypassStart', args: { cookieStoreId: ID } })
  await ok.waitReply()
  assert.equal(ok.replies[0].rid, 'r1')
  assert.equal(ok.replies[0].ok, true)
  assert.equal(h.eval('fork.bypasses.size'), 1)
  // upstream's own sender rule is unchanged: its onMessage refuses foreign senders
  const up = h.events.onMessage.listeners[0]
  assert.deepEqual(h.json(await up({ cmd: 'getState' }, { id: h.EXT_ID, url: 'https://evil.example/' })), { ok: false, error: 'refused' })
}))

test('10. self-test failure: nothing is wrapped, bypass is refused, down stays blocked', async () => {
  const mutateBackground = (src) => {
    assert.ok(src.includes('function route ('))
    return src.replace('function route (', 'function routeRenamedByUpstream (')
  }
  await withHarness({ mutateBackground }, async (h) => {
    assert.equal(h.eval('fork.ok'), false)
    assert.ok(h.json(h.eval('fork.missing')).includes('route'))
    // nothing wrapped
    assert.notEqual(h.eval('decide.name'), 'forkDecide')
    assert.notEqual(h.eval('markHealth.name'), 'forkMarkHealth')
    assert.notEqual(h.eval('badgeTab.name'), 'forkBadgeTab')
    setHealth(h, ID, 'down')
    await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 }), /deaktiviert/)
    await assert.rejects(h.rpc('bypassEnd', { cookieStoreId: ID }), /deaktiviert/)
    await assert.rejects(h.rpc('failoverSet'), /deaktiviert/)
    assert.equal(h.eval('fork.bypasses.size'), 0)
    // even if something wrote an entry into the map, the unwrapped gate ignores it
    h.eval(`fork.bypasses.set(${JSON.stringify(ID)}, { startedAt: Date.now(), until: Date.now() + 600000 })`)
    const withProxy = { type: 'socks', host: '10.124.0.5', port: 1080, proxyDNS: true, connectionIsolationKey: ID }
    assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID, proxyInfo: withProxy })).cancel, true)
    assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID })).cancel, true)
    // the state RPC still answers, and says why
    const snap = await h.rpc('state')
    assert.equal(snap.ok, false)
    assert.ok(snap.missing.includes('route'))
  })
})

test('10b. self-test failure when a wrapped name stops being a plain global property', async () => {
  // a function expression bound by const is still callable by bare name, but is not
  // a property of the global object, so replacing globalThis[name] would not reach upstream
  const cases = [
    ['function markHealth (id, health, detail, exitIp) {', 'const markHealth = function (id, health, detail, exitIp) {', 'markHealth'],
    ['function badgeTab (tab) {', 'const badgeTab = function (tab) {', 'badgeTab'],
    ['function route (d, note = true) {', 'const route = function (d, note = true) {', 'route']
  ]
  for (const [from, to, name] of cases) {
    const mutateBackground = src => { assert.ok(src.includes(from), from); return src.replace(from, to) }
    await withHarness({ mutateBackground }, async (h) => {
      assert.equal(h.eval('fork.ok'), false, name)
      assert.ok(h.json(h.eval('fork.missing')).includes(name), name)
      assert.notEqual(h.eval('decide.name'), 'forkDecide', name)
      assert.notEqual(h.eval('route.name'), 'forkRoute', name)
      setHealth(h, ID, 'down')
      await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID }), /deaktiviert/)
      assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID })).cancel, true)
    })
  }
})

test('10c. upstream no longer provides decide: overlay off, gate fails closed', async () => {
  const mutate = { 'decide.js': src => src.replace('Object.assign(root, api)', 'const { decide: _gone, ...rest } = api; Object.assign(root, rest)') }
  await withHarness({ mutate }, async (h) => {
    assert.equal(h.eval('fork.ok'), false)
    assert.ok(h.json(h.eval('fork.missing')).includes('decide'))
    await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID }), /deaktiviert/)
    assert.equal(h.json(h.gate({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID })).cancel, true)
  })
})

test('11. re-assigning a bypassed container to another relay ends the bypass', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  h.setFetch(() => new Promise(() => {})) // the new assignment's check never answers: it stays 'unknown'
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  assert.equal(req(h).allowed, true)
  const other = { ip: '10.124.0.9', port: 1080, host: 'nl-ams-wg-301', socksHost: 'nl-ams-wg-socks5-301', city: 'Amsterdam', country: 'Netherlands', cc: 'nl' }
  // what upstream's assign() does
  await h.browser.storage.local.set({ containers: { ...CONTAINERS, [ID]: other } })
  for (let i = 0; i < 50 && healthOf(h, ID) !== 'unknown'; i++) await flush(1)
  assert.equal(healthOf(h, ID), 'unknown')
  assert.equal(h.eval(`state.containers[${JSON.stringify(ID)}].host`), 'nl-ams-wg-301')
  // immediately: blocked, routed to the NEW proxy, never direct
  let r = req(h)
  assert.equal(r.allowed, false)
  assert.equal(socksHost(r.routed), '10.124.0.9')
  // after the sweep the bypass is gone
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.deepEqual(h.json((await h.rpc('state')).bypass), {})
  r = req(h)
  assert.equal(r.allowed, false)
  assert.equal(socksHost(r.routed), '10.124.0.9')
}))

test('11b. unknown without a config change keeps the bypass', () => withHarness(async (h) => {
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 30 })
  h.eval(`markHealth(${JSON.stringify(ID)}, 'unknown', 'recheck')`)
  assert.equal(healthOf(h, ID), 'unknown')
  const r = req(h)
  assert.equal(r.routed, null)
  assert.equal(r.allowed, true)
  // a storage write that leaves the assignment alone does not end it either
  await h.browser.storage.local.set({ containers: CONTAINERS })
  await new Promise(resolve => setTimeout(resolve, 1200))
  assert.ok(Object.hasOwn(h.json((await h.rpc('state')).bypass), ID))
}))

test('20. both features are off until switched on, and off is enforced in the background', () => withHarness({ storage: { forkSettings: undefined } }, async (h) => {
  assert.deepEqual(h.json((await h.rpc('state')).features), { bypass: false, failover: false })
  setHealth(h, ID, 'down')
  await assert.rejects(h.rpc('bypassStart', { cookieStoreId: ID }), /nicht aktiviert/)
  // an entry that got into the list anyway opens nothing while the switch is off
  h.eval(`fork.bypasses.set(${JSON.stringify(ID)}, { startedAt: Date.now(), until: null, unlimited: true, maxUntil: Date.now() + 60000, exits: [state.containers[${JSON.stringify(ID)}]] })`)
  assert.equal(req(h).allowed, false)
  assert.notEqual(req(h).routed, null)
  h.eval('fork.bypasses.clear()')

  // on: works; garbage values are ignored
  assert.deepEqual(h.json(await h.rpc('settingsSet', { bypass: true, failover: 'yes' })), { bypass: true, failover: false })
  assert.deepEqual(h.json(h.storage.forkSettings), { bypass: true, failover: false })
  await h.rpc('bypassStart', { cookieStoreId: ID })
  assert.equal(req(h).routed, null)
  // off again: the running bypass ends at once
  await h.rpc('settingsSet', { bypass: false })
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.equal(req(h).allowed, false)
  assert.notEqual(req(h).routed, null)
}))

test('21. second opinion: a proxy that carries traffic again ends the bypass even while the probe endpoint is out', () => withHarness(async (h) => {
  const T = 1_700_000_000_000
  h.setNow(T)
  h.setTabs([{ id: 7, cookieStoreId: ID, url: 'https://example.org/' }])
  setHealth(h, ID, 'down')
  await h.rpc('bypassStart', { cookieStoreId: ID })
  assert.equal(req(h).routed, null)

  // proxy still dead: the second check fails too, the bypass stays
  const urls = []
  h.setFetch((url) => { urls.push(String(url)); return Promise.reject(new TypeError('NetworkError')) })
  setHealth(h, ID, 'down')
  await flush(10)
  assert.equal(h.eval('fork.bypasses.size'), 1)
  assert.equal(urls.length, 1)
  assert.match(urls[0], /^https:\/\/mullvad\.net\/\?bkp_check=[0-9a-f]{32}$/)
  assert.equal(h.eval('fork.checks.size'), 0)

  // not more than one such check per 25 s
  h.setNow(T + 10_000)
  setHealth(h, ID, 'down')
  await flush(10)
  assert.equal(urls.length, 1)

  // the proxy carries the request (the probe endpoint still says "down"): the bypass ends, the container is blocked
  let checked = 0
  h.setFetch((url) => {
    checked++
    // it travels the container's own proxy and nothing else
    const d = { url: String(url), type: 'xmlhttprequest', cookieStoreId: 'firefox-default', tabId: -1 }
    const r = h.request(d)
    assert.equal(r.routed[0].host, CONTAINERS[ID].ip)
    assert.equal(r.allowed, true)
    assert.deepEqual(h.json(h.eval(`decide(state, ${JSON.stringify(d)})`)), { verdict: 'block', reason: 'fork-check' }, 'never direct')
    return new Response('', { status: 503 })
  })
  h.setNow(T + 40_000)
  setHealth(h, ID, 'down')
  await flush(10)
  assert.equal(checked, 1)
  assert.equal(h.eval('fork.bypasses.size'), 0)
  const r = req(h)
  assert.equal(r.allowed, false)
  assert.notEqual(r.routed, null)
  assert.ok(h.calls.reloads.some(x => x.tabId === 7), 'tabs go back through the gate')

  // the second address gets no special treatment without a token this session holds
  const f = h.request({ url: 'https://mullvad.net/?bkp_check=' + 'a'.repeat(32), type: 'main_frame', cookieStoreId: ID })
  assert.equal(f.allowed, false)
  assert.notEqual(f.routed, null)
}))

test('22. a bypass asked for by a page that closed while the proxy was being checked does not start', () => withHarness(async (h) => {
  h.setFetch(() => new Promise(() => {})) // the check hangs
  setHealth(h, ID, 'unknown')
  const p = h.openPort(h.legitSender())
  const sending = p.send({ rid: 1, cmd: 'bypassStart', args: { cookieStoreId: ID } })
  await flush(5)
  assert.equal(p.replies.length, 0, 'still waiting for the verdict')
  for (const fn of [...p.port.onDisconnect.listeners]) fn(p.port) // the popup closes
  setHealth(h, ID, 'down') // the verdict that would have allowed it
  await sending
  await flush(5)
  assert.equal(h.eval('fork.bypasses.size'), 0)
  assert.equal(p.replies[0].ok, false)
  assert.equal(req(h).allowed, false)

  // the same sequence with the page still open starts it
  setHealth(h, ID, 'unknown')
  const q = h.openPort(h.legitSender())
  const s2 = q.send({ rid: 2, cmd: 'bypassStart', args: { cookieStoreId: ID } })
  await flush(5)
  setHealth(h, ID, 'down')
  await s2
  assert.equal(q.replies[0].ok, true)
  assert.equal(h.eval('fork.bypasses.size'), 1)
}))
