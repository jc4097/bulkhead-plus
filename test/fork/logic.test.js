'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const up = require(path.join(__dirname, '../../upstream/decide.js'))
const relaylib = require(path.join(__dirname, '../../upstream/relays.js'))
const fl = require(path.join(__dirname, '../../fork/logic.js'))
const { decide, R, probeToken, usableProxy } = up

const MIN = 60 * 1000
const NOW = 1_700_000_000_000
const ID = 'firefox-container-1'
const OTHER = 'firefox-container-2'
const TOKEN = 'a'.repeat(32)
const PROBE = `https://am.i.mullvad.net/json?bkh_probe=${TOKEN}`

function cfg (health, extra = {}) {
  return { ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101', health, ...extra }
}
function mkState (containers, extra = {}) {
  const c = Object.create(null)
  Object.assign(c, containers)
  return { ready: true, strict: true, allowLocal: false, containers: c, probeTokens: new Set(), ...extra }
}
function proxyFor (id, c) {
  return { type: 'socks', host: c.ip, port: c.port, proxyDNS: true, connectionIsolationKey: id }
}
const wrap = (bypasses, now = NOW) => (st, req) => fl.decideWithBypass(decide, bypasses, st, req, now, R)
const EXITS = [{ ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101' }]
const live = (id = ID, now = NOW) => new Map([[id, { startedAt: now - MIN, until: now + 10 * MIN, exits: EXITS }]])

test('decideWithBypass without any bypass equals upstream decide', () => {
  let n = 0
  for (const health of ['up', 'down', 'unknown', 'misrouted', 'taken', undefined]) {
    for (const pi of ['null', 'correct', 'wrong']) {
      for (const type of ['main_frame', 'xmlhttprequest', 'speculative']) {
        for (const ready of [true, false]) {
          for (const who of ['managed', 'unmanaged', 'none']) {
            const c = cfg(health)
            const st = mkState({ [ID]: c }, { ready })
            const req = {
              url: 'https://example.org/', type, tabId: 1, requestId: '1',
              cookieStoreId: who === 'managed' ? ID : who === 'unmanaged' ? 'firefox-container-9' : undefined,
              proxyInfo: pi === 'null' ? null : pi === 'correct' ? proxyFor(ID, c) : { type: 'socks', host: '1.2.3.4', port: 1080 }
            }
            for (const bp of [new Map(), undefined, null, {}]) {
              assert.deepEqual(fl.decideWithBypass(decide, bp, st, req, NOW, R), decide(st, req))
              n++
            }
          }
        }
      }
    }
  }
  assert.ok(n > 1000)
})

test('live bypass: allow exactly in the one allowed cell, identical to upstream elsewhere', () => {
  let allowed = 0
  for (const health of ['up', 'down', 'unknown', 'misrouted', 'taken']) {
    for (const pi of ['null', 'correct', 'wrong']) {
      for (const type of ['main_frame', 'xmlhttprequest', 'speculative']) {
        for (const ready of [true, false]) {
          for (const reqId of [ID, OTHER]) {
            const c = cfg(health)
            const st = mkState({ [ID]: c, [OTHER]: cfg('down') }, { ready })
            const req = {
              url: 'https://example.org/', type, tabId: 1, requestId: '1', cookieStoreId: reqId,
              proxyInfo: pi === 'null' ? null : pi === 'correct' ? proxyFor(ID, c) : { type: 'socks', host: '1.2.3.4', port: 1080 }
            }
            const got = wrap(live(ID))(st, req)
            const expectAllow = (health === 'down' || health === 'unknown') && pi === 'null' && type !== 'speculative' && ready && reqId === ID
            if (expectAllow) {
              assert.deepEqual(got, { verdict: 'allow', reason: 'bypass' })
              allowed++
            } else {
              assert.deepEqual(got, decide(st, req), JSON.stringify({ health, pi, type, ready, reqId }))
            }
          }
        }
      }
    }
  }
  assert.equal(allowed, 4)
})

test('bypass: proxyInfo undefined counts as no proxy; type-less request works', () => {
  const st = mkState({ [ID]: cfg('down') })
  assert.equal(wrap(live())(st, { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID }).reason, 'bypass')
})

test('bypass: other container, expiry and bad until values never open', () => {
  const st = mkState({ [ID]: cfg('down'), [OTHER]: cfg('down') })
  const req = { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID, proxyInfo: null }
  const base = decide(st, req)
  assert.equal(base.verdict, 'block')
  assert.deepEqual(wrap(live(OTHER))(st, req), base)
  assert.deepEqual(wrap(new Map([[ID, { until: NOW, exits: EXITS }]]))(st, req), base, 'now >= until')
  assert.deepEqual(wrap(new Map([[ID, { until: NOW - 1, exits: EXITS }]]))(st, req), base)
  assert.equal(wrap(new Map([[ID, { until: NOW + 1, exits: EXITS }]]))(st, req).reason, 'bypass')
  for (const until of [NaN, undefined, null, Infinity, -Infinity, '9999999999999', {}, true]) {
    assert.deepEqual(wrap(new Map([[ID, { until, exits: EXITS }]]))(st, req), base, String(until))
  }
  assert.deepEqual(wrap(new Map([[ID, undefined]]))(st, req), base)
  assert.deepEqual(wrap(new Map([[ID, null]]))(st, req), base)
  // a non-finite clock never opens
  for (const now of [NaN, undefined, Infinity, null, '1']) assert.deepEqual(fl.decideWithBypass(decide, live(ID), st, req, now, R), base)
})

test('bypass: bypasses not a Map, state and request oddities never open', () => {
  const st = mkState({ [ID]: cfg('down') })
  const req = { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID, proxyInfo: null }
  const base = decide(st, req)
  const plain = { [ID]: { until: NOW + MIN, exits: EXITS } }
  for (const b of [plain, [[ID, { until: NOW + MIN, exits: EXITS }]], null, undefined, 'x', 1, new Set([ID]), Object.create(null)]) {
    assert.deepEqual(fl.decideWithBypass(decide, b, st, req, NOW, R), base)
  }
  // not ready
  const st2 = mkState({ [ID]: cfg('down') }, { ready: false })
  assert.deepEqual(wrap(live())(st2, req), decide(st2, req))
  assert.equal(decide(st2, req).reason, 'not-ready')
  // ready must be exactly true
  assert.deepEqual(wrap(live())(mkState({ [ID]: cfg('down') }, { ready: 1 }), req), decide(mkState({ [ID]: cfg('down') }, { ready: 1 }), req))
  // empty / non-string cookieStoreId
  for (const cs of ['', undefined, null, 5, {}, ['firefox-container-1']]) {
    const r = { ...req, cookieStoreId: cs }
    assert.deepEqual(wrap(live())(st, r), decide(st, r))
  }
  // upstream returning something odd is passed through
  assert.equal(fl.decideWithBypass(() => undefined, live(), st, req, NOW, R), undefined)
  assert.deepEqual(fl.decideWithBypass(() => ({ verdict: 'allow', reason: 'x' }), live(), st, req, NOW, R), { verdict: 'allow', reason: 'x' })
  assert.throws(() => fl.decideWithBypass(() => { throw new Error('boom') }, live(), st, req, NOW, R), /boom/)
})

test('bypass: only the two "proxy not up" reasons are overridden', () => {
  // usableProxy false -> no-proxy stays
  const st = mkState({ [ID]: { ip: '', port: 1080, health: 'down' } })
  const req = { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID }
  assert.equal(decide(st, req).reason, 'no-proxy')
  assert.deepEqual(wrap(live())(st, req), decide(st, req))
  // misrouted, taken
  for (const health of ['misrouted', 'taken']) {
    const s = mkState({ [ID]: cfg(health) })
    assert.deepEqual(wrap(live())(s, req), decide(s, req))
  }
})

test('bypass: prototype-pollution ids never allow', () => {
  const ids = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']
  const makers = [
    () => mkState({}),
    () => ({ ready: true, strict: true, allowLocal: false, containers: {}, probeTokens: new Set() }),
    () => ({ ready: true, strict: true, allowLocal: false, containers: Object.create(null), probeTokens: new Set() })
  ]
  for (const make of makers) {
    for (const id of ids) {
      const st = make()
      const req = { url: 'https://e.org/', type: 'main_frame', cookieStoreId: id, proxyInfo: null }
      for (const bp of [live(id), new Map([[id, { until: NOW + MIN, exits: EXITS }]])]) {
        let up1
        try { up1 = decide(st, req) } catch (e) { up1 = null }
        let got
        try { got = fl.decideWithBypass(decide, bp, st, req, NOW, R) } catch (e) { got = null }
        assert.notEqual(got && got.reason, 'bypass', id)
        assert.deepEqual(got, up1)
        assert.equal(fl.routesDirect(bp, st, { cookieStoreId: id, type: 'main_frame', url: 'https://e.org/' }, NOW, probeToken), false, id)
      }
    }
  }
  // inherited container on a plain object with a bypass for the real id
  const st = { ready: true, strict: true, containers: { }, probeTokens: new Set() }
  assert.equal(fl.routesDirect(live(ID), st, { cookieStoreId: ID, type: 'main_frame', url: 'https://e.org/' }, NOW, probeToken), false)
})

test('probe requests are never turned into reason bypass', () => {
  const c = cfg('down')
  const st = mkState({ [ID]: c }, { probeTokens: new Set([TOKEN]) })
  const bp = live()
  const cases = [
    // valid token, probe URL, right proxy -> upstream allows as probe
    { url: PROBE, type: 'xmlhttprequest', cookieStoreId: 'firefox-default', probeFor: ID, proxyInfo: proxyFor(ID, c) },
    // valid token, probe URL, direct -> rerouted block, not bypass
    { url: PROBE, type: 'xmlhttprequest', cookieStoreId: 'firefox-default', probeFor: ID, proxyInfo: null },
    // probe from within the bypassed container itself
    { url: PROBE, type: 'xmlhttprequest', cookieStoreId: ID, probeFor: ID, proxyInfo: null },
  ]
  for (const req of cases) {
    const got = wrap(bp)(st, req)
    assert.deepEqual(got, decide(st, req), req.url)
  }
  // A forged marker (unknown token, or wrong endpoint) is an ordinary request to the
  // gate. With no proxy on it in a bypassed container it is allowed like any other;
  // the router (routesDirect) never sends one direct, see its test.
  for (const url of [`https://am.i.mullvad.net/json?bkh_probe=${'b'.repeat(32)}`, `https://evil.example/json?bkh_probe=${TOKEN}`]) {
    const req = { url, type: 'xmlhttprequest', cookieStoreId: ID, proxyInfo: null }
    assert.equal(wrap(bp)(st, req).reason, 'bypass')
    assert.equal(fl.routesDirect(bp, st, req, NOW, probeToken), false)
    // and it never inherits probe treatment: with a proxy on it, it stays blocked
    assert.equal(wrap(bp)(st, { ...req, proxyInfo: proxyFor(ID, cfg('down')) }).verdict, 'block')
  }
  assert.equal(wrap(bp)(st, cases[0]).reason, 'probe')
  assert.equal(wrap(bp)(st, cases[1]).reason, 'rerouted')
  assert.equal(wrap(bp)(st, cases[2]).reason, 'rerouted')
})

test('routesDirect', () => {
  const st = mkState({ [ID]: cfg('down') })
  const d = { url: 'https://example.org/x', type: 'main_frame', cookieStoreId: ID }
  const r = (b, s, dd, now = NOW) => fl.routesDirect(b, s, dd, now, probeToken)
  assert.equal(r(live(), st, d), true)
  assert.equal(r(live(), mkState({ [ID]: cfg('unknown') }), d), true)
  assert.equal(r(live(), st, { ...d, type: 'xmlhttprequest' }), true)
  // each violated condition
  assert.equal(r(new Map(), st, d), false)
  assert.equal(r(undefined, st, d), false)
  assert.equal(r({}, st, d), false)
  assert.equal(r(live(OTHER), st, d), false)
  assert.equal(r(live(), st, { ...d, cookieStoreId: OTHER }), false)
  assert.equal(r(live(), st, { ...d, cookieStoreId: undefined }), false)
  assert.equal(r(live(), st, { ...d, cookieStoreId: '' }), false)
  assert.equal(r(live(), st, { ...d, type: 'speculative' }), false)
  assert.equal(r(live(), mkState({ [ID]: cfg('down') }, { ready: false }), d), false)
  assert.equal(r(live(), null, d), false)
  assert.equal(r(live(), st, null), false)
  assert.equal(r(live(), st, d, NOW + 11 * MIN), false, 'expired')
  assert.equal(r(live(), st, { ...d, url: undefined }), false)
  assert.equal(r(live(), st, { ...d, url: 5 }), false)
  for (const h of ['up', 'misrouted', 'taken']) assert.equal(r(live(), mkState({ [ID]: cfg(h) }), d), false, h)
  // unmanaged container
  assert.equal(r(live('firefox-container-9'), st, { ...d, cookieStoreId: 'firefox-container-9' }), false)
  // probe markers
  assert.equal(r(live(), st, { ...d, url: `https://example.org/?bkh_probe=${'0123456789abcdef'.repeat(2)}` }), false)
  assert.equal(r(live(), st, { ...d, url: `https://am.i.mullvad.net/json?a=1&bkh_probe=${TOKEN}` }), false)
  assert.equal(r(live(), st, { ...d, url: PROBE }), false)
  // an unrecognisable marker (too short) is not a probe marker
  assert.equal(r(live(), st, { ...d, url: 'https://example.org/?bkh_probe=abc' }), true)
})

test('canStartBypass only for down', () => {
  for (const h of ['up', 'unknown', 'misrouted', 'taken', undefined, '', 'DOWN', null]) assert.equal(fl.canStartBypass({ health: h }), false, String(h))
  assert.equal(fl.canStartBypass({ health: 'down' }), true)
  assert.equal(fl.canStartBypass(undefined), false)
  assert.equal(fl.canStartBypass(null), false)
  assert.equal(fl.canStartBypass({}), false)
})

test('bypassDuration', () => {
  assert.equal(fl.bypassDuration(15), 15 * MIN)
  assert.equal(fl.bypassDuration(30), 30 * MIN)
  assert.equal(fl.bypassDuration(60), 60 * MIN)
  // only "nothing" or 0 means no chosen limit
  for (const v of [undefined, null, 0]) assert.equal(fl.bypassDuration(v), null, String(v))
  // anything else is invalid and must never turn into "no limit"
  for (const v of [600, -15, '30', '15', '0', '', NaN, Infinity, {}, [15], 15.5, true, false]) assert.equal(fl.bypassDuration(v), undefined, String(v))
})

test('bypassLive', () => {
  const c = cfg('down')
  assert.equal(fl.bypassLive({ until: NOW + 1, exits: EXITS }, c, NOW), true)
  assert.equal(fl.bypassLive({ until: NOW, exits: EXITS }, c, NOW), false)
  assert.equal(fl.bypassLive({ until: NOW + 1, exits: EXITS }, cfg('unknown'), NOW), true)
  for (const h of ['up', 'misrouted', 'taken']) assert.equal(fl.bypassLive({ until: NOW + 1, exits: EXITS }, cfg(h), NOW), false)
  assert.equal(fl.bypassLive(undefined, c, NOW), false)
  // no time limit: only with the explicit flag, and still bound to health and exits
  assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW + 1, exits: EXITS }, c, NOW), true)
  assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW + 1, exits: EXITS }, cfg('unknown'), NOW), true)
  for (const h of ['up', 'misrouted', 'taken']) assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW + 1, exits: EXITS }, cfg(h), NOW), false)
  assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW + 1, exits: [] }, c, NOW), false)
  assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW + 1 }, c, NOW), false)
  for (const u of [undefined, false, 1, 'true', {}]) assert.equal(fl.bypassLive({ until: null, unlimited: u, maxUntil: NOW + 1, exits: EXITS }, c, NOW), false, String(u))
  // "no limit" still has a ceiling, and without one it is dead
  assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: NOW, exits: EXITS }, c, NOW), false)
  for (const m of [undefined, null, NaN, Infinity, '9999999999999']) assert.equal(fl.bypassLive({ until: null, unlimited: true, maxUntil: m, exits: EXITS }, c, NOW), false, String(m))
  assert.equal(fl.BYPASS_MAX_MS, 12 * 60 * MIN)
  assert.equal(fl.mayCheckForBypass({ health: 'up' }), true)
  assert.equal(fl.mayCheckForBypass({ health: 'unknown' }), true)
  for (const h of ['down', 'misrouted', 'taken', undefined]) assert.equal(fl.mayCheckForBypass({ health: h }), false)
  assert.equal(fl.mayCheckForBypass(undefined), false)
  assert.equal(fl.bypassLive({ until: NOW + 1, exits: EXITS }, undefined, NOW), false)
})

test('validChainEntry', () => {
  const good = () => ({ ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101', city: 'Dusseldorf', country: 'Germany', cc: 'de' })
  const v = e => fl.validChainEntry(e, relaylib.isTunnelAddress, usableProxy)
  assert.equal(v(good()), true)
  assert.equal(v({ ...good(), ip: '10.64.0.2' }), true)
  assert.equal(v({ ...good(), ip: '10.127.255.255' }), true)
  const bad = [
    { ...good(), custom: true },
    { ...good(), username: 'u' },
    { ...good(), password: 'p' },
    { ...good(), username: 'u', password: 'p' },
    { ...good(), ip: '10.63.255.255' },
    { ...good(), ip: '10.128.0.1' },
    { ...good(), ip: '192.168.1.1' },
    { ...good(), ip: '8.8.8.8' },
    { ...good(), ip: '10.124.0.256' },
    { ...good(), ip: 'de-dus-wg-socks5-101.relays.mullvad.net' },
    { ...good(), ip: 'localhost' },
    { ...good(), ip: '' },
    { ...good(), ip: undefined },
    { ...good(), ip: 1 },
    { ...good(), socksHost: undefined },
    { ...good(), socksHost: '' },
    { ...good(), socksHost: 'x' },
    { ...good(), socksHost: 'UPPER-CASE-1' },
    { ...good(), socksHost: 'a.b.c' },
    { ...good(), host: 'mullvad-direct' },
    { ...good(), host: undefined },
    { ...good(), host: 'has space' },
    { ...good(), port: 0 },
    { ...good(), port: 70000 },
    { ...good(), port: 65536 },
    { ...good(), port: -1 },
    { ...good(), port: 1080.5 },
    { ...good(), port: '1080' },
    { ...good(), port: undefined },
    null, undefined, 0, '', 'str', [], [good()], true
  ]
  for (const e of bad) assert.equal(v(e), false, JSON.stringify(e))
  // port 1 and 65535 are valid ports
  assert.equal(v({ ...good(), port: 65535 }), true)
  assert.equal(v({ ...good(), port: 1 }), true)
})

test('cleanEntry keeps only relay fields and truncates', () => {
  const e = fl.cleanEntry({ ip: '10.124.0.5', port: 1080, host: 'h', socksHost: 's', city: 'c', country: 'x', cc: 'de', health: 'up', username: 'u', password: 'p', custom: true })
  assert.deepEqual(Object.keys(e).sort(), ['cc', 'city', 'country', 'host', 'ip', 'port', 'socksHost'])
  assert.equal(fl.cleanEntry({ ip: 'a'.repeat(500) }).ip.length, 100)
  assert.equal(fl.cleanEntry({ ip: 5 }).ip, '')
})

test('sameExit and chainIndex', () => {
  const a = { ip: '10.124.0.5', port: 1080, host: 'h1', socksHost: 's1' }
  const b = { ip: '10.124.0.6', port: 1080, host: 'h2', socksHost: 's2' }
  assert.equal(fl.sameExit(a, { ...a, health: 'down', city: 'x' }), true)
  assert.equal(fl.sameExit(a, b), false)
  assert.equal(fl.sameExit(a, null), false)
  assert.equal(fl.sameExit(a, { ...a, custom: true }), false)
  assert.equal(fl.chainIndex([a, b], b), 1)
  assert.equal(fl.chainIndex([a, b], { ip: '1.1.1.1' }), -1)
  assert.equal(fl.chainIndex(null, a), -1)
  assert.equal(fl.chainIndex([a], null), -1)
})

// ---- failover --------------------------------------------------------

const T0 = 1_000_000
const SEC = 1000

test('nextFailover: waits 15 s, then moves on, walks 0 -> 1 -> 2', () => {
  let ep = fl.newEpisode()
  let r = fl.nextFailover(ep, 3, 0, 'down', T0)
  assert.equal(r.switchTo, null); ep = r.ep
  r = fl.nextFailover(ep, 3, 0, 'down', T0 + 14 * SEC)
  assert.equal(r.switchTo, null); ep = r.ep
  r = fl.nextFailover(ep, 3, 0, 'down', T0 + 60 * SEC)
  assert.equal(r.switchTo, 1); assert.equal(r.exhausted, false); ep = r.ep
  // unknown while the new entry is checked: wait
  r = fl.nextFailover(ep, 3, 1, 'unknown', T0 + 61 * SEC)
  assert.equal(r.switchTo, null); ep = r.ep
  // the new entry gets its own 15 s: one bad check right after the switch moves nothing
  r = fl.nextFailover(ep, 3, 1, 'down', T0 + 70 * SEC)
  assert.equal(r.switchTo, null); assert.equal(r.exhausted, false); ep = r.ep
  r = fl.nextFailover(ep, 3, 1, 'down', T0 + 76 * SEC)
  assert.equal(r.switchTo, 2); ep = r.ep
})

test('nextFailover: one failed check on the fallback does not exhaust a two-entry list', () => {
  let r = fl.nextFailover(fl.newEpisode(), 2, 0, 'down', T0)
  r = fl.nextFailover(r.ep, 2, 0, 'down', T0 + 16 * SEC)
  assert.equal(r.switchTo, 1)
  r = fl.nextFailover(r.ep, 2, 1, 'down', T0 + 17 * SEC)
  assert.equal(r.switchTo, null)
  assert.equal(r.exhausted, false)
  assert.equal(r.ep.restUntil, 0)
  // it recovers: no rest, no exhaustion
  r = fl.nextFailover(r.ep, 2, 1, 'up', T0 + 20 * SEC)
  assert.equal(r.recovered, true)
})

test('nextFailover: all tried returns to 0 once, rests 5 min, then a new round', () => {
  let ep = fl.newEpisode()
  let t = T0
  let r = fl.nextFailover(ep, 3, 0, 'down', t); ep = r.ep
  t += 60 * SEC
  r = fl.nextFailover(ep, 3, 0, 'down', t); assert.equal(r.switchTo, 1); ep = r.ep
  t += 20 * SEC
  r = fl.nextFailover(ep, 3, 1, 'down', t); assert.equal(r.switchTo, 2); ep = r.ep
  t += 20 * SEC
  r = fl.nextFailover(ep, 3, 2, 'down', t)
  assert.equal(r.switchTo, 0); assert.equal(r.exhausted, true); ep = r.ep
  const restStart = t
  // during the rest nothing moves, whatever is reported
  for (let dt = 1; dt < 5 * MIN; dt += 20 * SEC) {
    for (const h of ['down', 'misrouted']) {
      r = fl.nextFailover(ep, 3, 0, h, restStart + dt)
      assert.equal(r.switchTo, null, `dt=${dt}`)
      assert.equal(r.exhausted, false)
      ep = r.ep
    }
  }
  // new round after the rest
  t = restStart + 5 * MIN
  r = fl.nextFailover(ep, 3, 0, 'down', t)
  assert.equal(r.switchTo, 1); assert.equal(r.exhausted, false); ep = r.ep
  t += 20 * SEC
  r = fl.nextFailover(ep, 3, 1, 'down', t); assert.equal(r.switchTo, 2); ep = r.ep
  t += 20 * SEC
  r = fl.nextFailover(ep, 3, 2, 'down', t)
  assert.equal(r.switchTo, 0)
  assert.equal(r.exhausted, false, 'exhaustion is reported once per episode')
})

test('nextFailover: up resets; recovered only on a different index than the start', () => {
  let ep = fl.newEpisode()
  let r = fl.nextFailover(ep, 3, 0, 'down', T0); ep = r.ep
  r = fl.nextFailover(ep, 3, 0, 'down', T0 + 60 * SEC); ep = r.ep
  assert.equal(r.switchTo, 1)
  r = fl.nextFailover(ep, 3, 1, 'up', T0 + 70 * SEC)
  assert.equal(r.recovered, true); assert.equal(r.switchTo, null)
  assert.deepEqual(r.ep, fl.newEpisode())
  // same entry comes back: not "recovered"
  ep = fl.nextFailover(fl.newEpisode(), 3, 0, 'down', T0).ep
  r = fl.nextFailover(ep, 3, 0, 'up', T0 + 5 * SEC)
  assert.equal(r.recovered, false)
  // up without an episode
  r = fl.nextFailover(fl.newEpisode(), 3, 0, 'up', T0)
  assert.equal(r.recovered, false)
  // up resets the rest as well
  ep = { ...fl.newEpisode(), restUntil: T0 + 10 * MIN, exhausted: true }
  r = fl.nextFailover(ep, 3, 0, 'up', T0)
  assert.equal(r.ep.restUntil, 0)
  // current index unknown while up: not recovered
  ep = fl.nextFailover(fl.newEpisode(), 3, 0, 'down', T0).ep
  assert.equal(fl.nextFailover(ep, 3, -1, 'up', T0 + SEC).recovered, false)
})

test('nextFailover: unknown/taken/other never switch; short chain and bad current never switch', () => {
  let ep = fl.newEpisode()
  ep = fl.nextFailover(ep, 3, 0, 'down', T0).ep
  for (const h of ['unknown', 'taken', undefined, 'bogus', null, '']) {
    const r = fl.nextFailover(ep, 3, 0, h, T0 + 10 * MIN)
    assert.equal(r.switchTo, null, String(h)); assert.equal(r.recovered, false); assert.equal(r.exhausted, false)
  }
  for (const [len, cur] of [[1, 0], [0, 0], [3, -1], [3, 3], [3, 7], [2, -1], [NaN, 0], [3, NaN], [2.5, 0], [3, 0.5], [undefined, 0], [3, undefined]]) {
    const r = fl.nextFailover(fl.newEpisode(), len, cur, 'down', T0 + 99 * MIN)
    assert.equal(r.switchTo, null, `${len}/${cur}`)
    const r2 = fl.nextFailover(r.ep, len, cur, 'misrouted', T0 + 199 * MIN)
    assert.equal(r2.switchTo, null)
  }
})

test('nextFailover: misrouted counts like down', () => {
  let ep = fl.nextFailover(fl.newEpisode(), 2, 0, 'misrouted', T0).ep
  const r = fl.nextFailover(ep, 2, 0, 'misrouted', T0 + 60 * SEC)
  assert.equal(r.switchTo, 1)
})

test('nextFailover: does not mutate its input episode', () => {
  const ep = fl.newEpisode()
  Object.freeze(ep); Object.freeze(ep.tried)
  fl.nextFailover(ep, 3, 0, 'down', T0)
  fl.nextFailover(ep, 3, 0, 'down', T0 + 99 * MIN)
  fl.nextFailover(ep, 3, 0, 'up', T0)
})

test('nextFailover property: switchTo is null or a valid, different index', () => {
  let seed = 12345
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const pick = a => a[Math.floor(rnd() * a.length)]
  const healths = ['up', 'down', 'down', 'down', 'unknown', 'misrouted', 'taken', undefined]
  let switches = 0
  let exhaustions = 0
  for (let run = 0; run < 5000; run++) {
    let chainLen = 1 + Math.floor(rnd() * 5)
    let current = chainLen > 1 && rnd() < 0.95 ? Math.floor(rnd() * chainLen) : -1
    let ep = fl.newEpisode()
    let now = T0
    const steps = 5 + Math.floor(rnd() * 60)
    for (let s = 0; s < steps; s++) {
      now += pick([0, 1, 5, 10, 30, 59, 60, 61, 120, 299, 300, 301, 600]) * SEC
      if (rnd() < 0.05) { chainLen = 1 + Math.floor(rnd() * 5); if (current >= chainLen) current = rnd() < 0.5 ? -1 : 0 }
      const r = fl.nextFailover(ep, chainLen, current, pick(healths), now)
      assert.ok(r.switchTo === null || (Number.isInteger(r.switchTo) && r.switchTo >= 0 && r.switchTo < chainLen),
        `switchTo ${r.switchTo} for chainLen ${chainLen}`)
      assert.notEqual(r.switchTo, current)
      if (chainLen < 2 || current < 0) assert.equal(r.switchTo, null)
      assert.equal(typeof r.recovered, 'boolean')
      assert.equal(typeof r.exhausted, 'boolean')
      ep = r.ep
      if (r.switchTo !== null) { current = r.switchTo; switches++ }
      if (r.exhausted) exhaustions++
    }
  }
  assert.ok(switches > 1000)
  assert.ok(exhaustions > 10)
})

test('bypassLive requires the container to match one of the entry exits', () => {
  const c = cfg('down')
  const base = { until: NOW + MIN }
  const ex = o => ({ ...EXITS[0], ...o })
  assert.equal(fl.bypassLive({ ...base, exits: [ex({})] }, c, NOW), true)
  for (const exits of [undefined, null, 'x', {}, 5, new Set(EXITS), [], [null], [undefined, 5]]) {
    assert.equal(fl.bypassLive({ ...base, exits }, c, NOW), false, JSON.stringify(exits))
  }
  assert.equal(fl.bypassLive(base, c, NOW), false)
  for (const o of [{ ip: '10.124.0.6' }, { port: 1081 }, { socksHost: 'de-fra-wg-socks5-201' }, { host: 'de-fra-wg-201' }, { custom: true }]) {
    assert.equal(fl.bypassLive({ ...base, exits: [ex(o)] }, c, NOW), false, JSON.stringify(o))
  }
  assert.equal(fl.bypassLive({ ...base, exits: [ex({ ip: '10.124.0.6' }), ex({ host: 'x-y-1' }), ex({})] }, c, NOW), true)
  assert.equal(fl.bypassLive({ ...base, exits: [ex({ ip: '10.124.0.6' }), ex({ port: 2 })] }, c, NOW), false)
  // custom exits keep their flag
  assert.equal(fl.bypassLive({ ...base, exits: [ex({ custom: true })] }, cfg('down', { custom: true }), NOW), true)
  // health still has to be down/unknown
  assert.equal(fl.bypassLive({ ...base, exits: [ex({})] }, cfg('up'), NOW), false)
  // decide: a container re-assigned to another exit is not opened
  const st = mkState({ [ID]: cfg('unknown', { ip: '10.124.0.9', host: 'nl-ams-wg-301', socksHost: 'nl-ams-wg-socks5-301' }) })
  const req = { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID, proxyInfo: null }
  assert.deepEqual(wrap(live())(st, req), decide(st, req))
  assert.equal(fl.routesDirect(live(), st, { url: 'https://e.org/', type: 'main_frame', cookieStoreId: ID }, NOW, probeToken), false)
})

test('nextCheckIn: a failing container gets a fresh check when its next decision is due', () => {
  assert.equal(fl.nextCheckIn(undefined, NOW), null)
  assert.equal(fl.nextCheckIn(fl.newEpisode(), NOW), null)
  const first = fl.nextFailover(fl.newEpisode(), 2, 0, 'down', NOW)
  assert.equal(first.switchTo, null)
  const ms = fl.nextCheckIn(first.ep, NOW)
  assert.ok(ms > fl.FAILOVER_AFTER_MS && ms <= fl.FAILOVER_AFTER_MS + 1000)
  // the report that check produces is the one that switches
  assert.equal(fl.nextFailover(first.ep, 2, 0, 'down', NOW + ms).switchTo, 1)
  // overdue: at once, never negative
  assert.equal(fl.nextCheckIn(first.ep, NOW + 10 * fl.FAILOVER_AFTER_MS), 500)
  // resting after a full failed round: not before the rest is over
  const rest = { ...first.ep, restUntil: NOW + fl.FAILOVER_REST_MS }
  assert.equal(fl.nextCheckIn(rest, NOW), fl.FAILOVER_REST_MS + 500)
})

test('manualNext: always an index of the list, never the current one, null when there is nothing to switch to', () => {
  for (let len = 2; len <= 5; len++) {
    for (let cur = 0; cur < len; cur++) {
      let ep = fl.newEpisode()
      let at = cur
      for (let i = 0; i < 12; i++) {
        const r = fl.manualNext(ep, len, at, NOW + i)
        assert.ok(Number.isInteger(r.switchTo) && r.switchTo >= 0 && r.switchTo < len && r.switchTo !== at)
        assert.equal(r.ep.downSince, NOW + i)
        ep = r.ep; at = r.switchTo
      }
    }
  }
  for (const [len, cur] of [[1, 0], [0, 0], [3, -1], [3, 3], [NaN, 0], [3, 1.5]]) assert.equal(fl.manualNext(fl.newEpisode(), len, cur, NOW).switchTo, null)
})

test('reachability checks: only a held token, only the probe endpoint, only carried by the entry it is about', () => {
  const TOKEN = 'a'.repeat(32)
  const entry = { ip: '10.124.0.9', port: 1080, host: 'de-fra-wg-201', socksHost: 'de-fra-wg-socks5-201' }
  const checks = new Map([[TOKEN, { id: ID, entry }]])
  const isProbeUrl = u => { try { const x = new URL(u); return x.origin + x.pathname === 'https://am.i.mullvad.net/json' } catch { return false } }
  const routedThrough = (via, c, id) => !!via && via.type === 'socks' && via.proxyDNS === true && via.connectionIsolationKey === id && via.host === c.ip && via.port === c.port
  const good = { type: 'socks', host: '10.124.0.9', port: 1080, proxyDNS: true, connectionIsolationKey: ID }
  const url = `https://am.i.mullvad.net/json?bkp_check=${TOKEN}`
  assert.equal(fl.checkToken(url), TOKEN)
  assert.deepEqual(fl.decideCheck(checks, { url, proxyInfo: good }, isProbeUrl, routedThrough), { verdict: 'allow', reason: 'fork-check' })
  // not carried by its entry: blocked here, whatever else is true. Direct above all.
  for (const via of [undefined, null, { type: 'direct' }, { ...good, host: '10.124.0.10' }, { ...good, port: 1 }, { ...good, proxyDNS: false }, { ...good, connectionIsolationKey: 'firefox-container-2' }, { ...good, type: 'http' }]) {
    assert.deepEqual(fl.decideCheck(checks, { url, proxyInfo: via }, isProbeUrl, routedThrough), { verdict: 'block', reason: 'fork-check' }, JSON.stringify(via))
  }
  // not one of ours: no opinion, the normal gate decides
  for (const u of [
    'https://example.org/?bkp_check=' + TOKEN, 'https://am.i.mullvad.net/jsonx?bkp_check=' + TOKEN, 'http://am.i.mullvad.net/json?bkp_check=' + TOKEN,
    'https://am.i.mullvad.net/json?bkp_check=' + 'b'.repeat(32), 'https://am.i.mullvad.net/json?bkp_check=' + TOKEN + 'ff', 'https://am.i.mullvad.net/json?bkp_check=abc',
    'https://am.i.mullvad.net/json', '', undefined, 5
  ]) {
    assert.equal(fl.decideCheck(checks, { url: u, proxyInfo: good }, isProbeUrl, routedThrough), null, String(u))
    assert.equal(fl.checkFor(checks, u, isProbeUrl), undefined, String(u))
  }
  for (const bad of [null, undefined, {}, [], new Map(), new Map([[TOKEN, null]]), new Map([[TOKEN, { id: 5, entry }]]), new Map([[TOKEN, { id: ID }]])]) {
    assert.equal(fl.decideCheck(bad, { url, proxyInfo: good }, isProbeUrl, routedThrough), null)
  }
  assert.equal(fl.decideCheck(checks, undefined, isProbeUrl, routedThrough), null)
  assert.equal(fl.bestReachable([false, true, true]), 1)
  assert.equal(fl.bestReachable([true, true]), 0)
  assert.equal(fl.bestReachable([false, false]), null)
  for (const v of [[], undefined, null, [1, 'true', {}], 'x']) assert.equal(fl.bestReachable(v), null)
})
