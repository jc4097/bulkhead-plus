'use strict'
// Failover integration tests: the real upstream background.js, the overlay,
// bypass.js and failover.js in one vm context (see harness.js).
//
// How health is driven: by calling the (wrapped) global markHealth() directly,
// not through fetch. markHealth is the single point upstream's own verdicts go
// through (probe() and the error listeners end in it), the overlay hooks it,
// and a direct call is exactly one deterministic report at an exact time, with
// no probe timers or races. The fetch stub therefore never answers probes
// (they hang, so upstream's own probe of a freshly written assignment cannot
// inject a verdict of its own); it only serves the relay list. Time is moved
// with h.setNow, which fakes Date.now() inside the context; failover and the
// bypass both read the clock only through Date.now().
const test = require('node:test')
const assert = require('node:assert/strict')
const { createHarness, flush } = require('./harness')

const ID = 'firefox-container-1'
const OTHER = 'firefox-container-2'
const SEC = 1000

const mkRelay = (hostname, cc, country, city, active = true) => ({
  type: 'wireguard', hostname, socks_name: hostname.replace('-wg-', '-wg-socks5-') + '.relays.mullvad.net', socks_port: 1080,
  country_code: cc, country_name: country, city_name: city, active, owned: true, network_port_speed: 10
})
const RELAYS = [
  mkRelay('de-dus-wg-101', 'de', 'Germany', 'Dusseldorf'),
  mkRelay('de-fra-wg-201', 'de', 'Germany', 'Frankfurt'),
  mkRelay('nl-ams-wg-301', 'nl', 'Netherlands', 'Amsterdam'),
  mkRelay('us-nyc-wg-501', 'us', 'USA', 'New York'),
  mkRelay('se-sto-wg-001', 'se', 'Sweden', 'Stockholm'),
  mkRelay('ch-zrh-wg-601', 'ch', 'Switzerland', 'Zurich'),
  mkRelay('de-ber-wg-401', 'de', 'Germany', 'Berlin', false)
]
const DNS = {
  'de-dus-wg-socks5-101': '10.124.0.5', 'de-fra-wg-socks5-201': '10.124.0.6', 'nl-ams-wg-socks5-301': '10.124.0.7',
  'us-nyc-wg-socks5-501': '10.124.0.8', 'se-sto-wg-socks5-001': '10.124.0.9', 'ch-zrh-wg-socks5-601': '10.124.0.10',
  'de-ber-wg-socks5-401': '10.124.0.11'
}
const entry = (host, city, country, cc) => {
  const socksHost = host.replace('-wg-', '-wg-socks5-')
  return { ip: DNS[socksHost], port: 1080, host, socksHost, city, country, cc }
}
const E1 = entry('de-dus-wg-101', 'Dusseldorf', 'Germany', 'de')
const E2 = entry('de-fra-wg-201', 'Frankfurt', 'Germany', 'de')
const E3 = entry('nl-ams-wg-301', 'Amsterdam', 'Netherlands', 'nl')
const E4 = entry('us-nyc-wg-501', 'New York', 'USA', 'us')
const E5 = entry('se-sto-wg-001', 'Stockholm', 'Sweden', 'se')
const E6 = entry('ch-zrh-wg-601', 'Zurich', 'Switzerland', 'ch')

const key = e => e && `${e.ip}:${e.port}|${e.host}|${e.socksHost}`
const sameKey = (a, b) => key(a) === key(b)
const inputsOf = (...es) => es.map((e, i) => i === 0 ? { relay: e.host } : i === 1 ? { socksHost: e.socksHost, ip: e.ip } : { relay: e.host })
const T0 = 1_800_000_000_000

function relayFetch (state) {
  return (url) => {
    if (String(url).startsWith('https://api.mullvad.net/www/relays/all')) {
      if (state.relaysDown) return Promise.reject(new TypeError('offline'))
      return Promise.resolve(new Response(JSON.stringify(RELAYS)))
    }
    return new Promise(() => {}) // probes and notices never answer
  }
}

/**
 * @param {{ containers?: Record<string, any>, chains?: Record<string, any[][]>, relaysDown?: boolean }} o
 * chains: id -> list of entries (first one must be the container's assignment)
 */
async function setup (o = {}) {
  const containers = o.containers || { [ID]: E1 }
  const fstate = { relaysDown: !!o.relaysDown }
  const h = await createHarness({ containers, withFailover: true, settle: false, fetch: relayFetch(fstate) })
  h.fstate = fstate
  h.dnsMap = { ...DNS }
  h.dnsCalls = []
  h.browser.dns.resolve = async (name) => {
    h.dnsCalls.push(name)
    const sh = name.replace(/\.relays\.mullvad\.net$/, '')
    if (h.dnsMap[sh] instanceof Error) throw h.dnsMap[sh]
    return { addresses: [].concat(h.dnsMap[sh] ?? []), isTRR: false }
  }
  h.clock = T0
  h.setNow(h.clock)
  h.chains = {}
  for (const [id, es] of Object.entries(o.chains || {})) {
    const r = await h.rpc('failoverSet', { cookieStoreId: id, entries: inputsOf(...es) })
    h.chains[id] = h.json(r.chain)
    assert.equal(r.chain.length, es.length)
  }
  for (const id of Object.keys(containers)) h.eval(`markHealth(${JSON.stringify(id)}, 'up', 'init', '192.0.2.1')`)
  await flush(10)
  return h
}
async function cleanup (h) { await h.dispose() }
async function run (o, fn) {
  const h = await setup(o)
  try {
    await fn(h)
    assert.deepEqual(h.errors, [])
  } finally {
    await cleanup(h)
  }
}

async function report (h, id, health, dtSec = 0) {
  h.clock += dtSec * SEC
  h.setNow(h.clock)
  h.eval(`markHealth(${JSON.stringify(id)}, ${JSON.stringify(health)}, 'test', ${health === 'up' ? "'192.0.2.7'" : 'undefined'})`)
  await flush(12)
}
const stored = (h, id) => h.json(h.storage.containers && h.storage.containers[id])
const healthOf = (h, id) => h.eval(`state.containers[${JSON.stringify(id)}] && state.containers[${JSON.stringify(id)}].health`)
const get = (h, id, over = {}) => h.request({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: id, ...over })
const routedTo = r => { const i = Array.isArray(r.routed) ? r.routed[0] : r.routed; return i && `${i.host}:${i.port}` }
const notes = (h, title) => h.calls.notifications.filter(n => n.options.title === title)
const snapOf = async (h, id) => (await h.rpc('state')).failover[id]

// The invariant of function B. Throws with the whole step log.
function invariant (h, log, label) {
  const fail = (msg) => assert.fail(`${msg}\nafter: ${label}\nstep log:\n  ${log.join('\n  ')}`)
  for (const [id, chain] of Object.entries(h.chains)) {
    const s = h.storage.containers && h.storage.containers[id]
    if (!s) fail(`${id}: containers[id] missing`)
    if (!chain.some(e => sameKey(e, s))) fail(`${id}: containers[id] ${key(s)} is not a chain entry`)
    const r = get(h, id)
    const info = Array.isArray(r.routed) ? r.routed[0] : r.routed
    if (!info || info.type !== 'socks') fail(`${id}: routed ${JSON.stringify(r.routed)}`)
    if (!chain.some(e => e.ip === info.host && e.port === info.port)) fail(`${id}: routed to ${info.host}:${info.port}, not a chain entry`)
    if (r.allowed && !r.proxyInfo) fail(`${id}: allowed without a proxy`)
    if (r.allowed && healthOf(h, id) !== 'up') fail(`${id}: allowed while health is ${healthOf(h, id)}`)
  }
}

// ---------------------------------------------------------------------------

test('1. failoverSet validation: nothing is written on any rejection', () => run({ chains: { [ID]: [E1, E2] } }, async (h) => {
  const before = h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover })
  const sock = (socksHost, ip, extra) => ({ socksHost, ip, ...extra })
  const S2 = 'de-fra-wg-socks5-201'
  const bad = [
    ['ip below range', { cookieStoreId: ID, entries: [{ relay: E1.host }, sock(S2, '10.63.255.255')] }, /Eintrag 2.*Tunneladresse/],
    ['ip above range', { cookieStoreId: ID, entries: [{ relay: E1.host }, sock(S2, '10.128.0.1')] }, /Eintrag 2.*Tunneladresse/],
    ['public ip', { cookieStoreId: ID, entries: [sock(S2, '8.8.8.8')] }, /Eintrag 1/],
    ['private lan ip', { cookieStoreId: ID, entries: [sock(S2, '192.168.1.1')] }, /Eintrag 1/],
    ['hostname as ip', { cookieStoreId: ID, entries: [sock(S2, 'de-fra-wg-socks5-201.relays.mullvad.net')] }, /Eintrag 1/],
    ['missing ip', { cookieStoreId: ID, entries: [sock(S2, undefined)] }, /Keine IP-Adresse/],
    ['port 0', { cookieStoreId: ID, entries: [sock(S2, E2.ip, { port: 0 })] }, /Port/],
    ['port 70000', { cookieStoreId: ID, entries: [sock(S2, E2.ip, { port: 70000 })] }, /Port/],
    ['port text', { cookieStoreId: ID, entries: [sock(S2, E2.ip, { port: 'abc' })] }, /Port/],
    ['bad socks name', { cookieStoreId: ID, entries: [sock('x', E2.ip)] }, /SOCKS-Name/],
    ['socks name not in list', { cookieStoreId: ID, entries: [sock('de-xxx-wg-socks5-999', E2.ip)] }, /Eintrag 1.*Serverliste/],
    ['unknown relay', { cookieStoreId: ID, entries: [{ relay: 'xx-yyy-wg-1' }] }, /unbekannt oder offline/],
    ['inactive relay', { cookieStoreId: ID, entries: [{ relay: 'de-ber-wg-401' }] }, /unbekannt oder offline/],
    ['6 entries', { cookieStoreId: ID, entries: [E1, E2, E3, E4, E5, E6].map(e => ({ relay: e.host })) }, /1 bis 5/],
    ['0 entries', { cookieStoreId: ID, entries: [] }, /1 bis 5/],
    ['entries not an array', { cookieStoreId: ID, entries: 'x' }, /1 bis 5/],
    ['entries missing', { cookieStoreId: ID }, /1 bis 5/],
    ['duplicate relay', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E1.host }] }, /Eintrag 2.*schon in der Liste/],
    ['duplicate manual', { cookieStoreId: ID, entries: [{ relay: E1.host }, sock(S2, E2.ip), sock(S2, E2.ip)] }, /Eintrag 3.*schon/],
    ['null entry', { cookieStoreId: ID, entries: [null] }, /ungültige Angabe/],
    ['string entry', { cookieStoreId: ID, entries: ['de-dus-wg-101'] }, /ungültige Angabe/],
    ['empty entry', { cookieStoreId: ID, entries: [{}] }, /ungültige Angabe/],
    ['unassignable id', { cookieStoreId: 'foo', entries: [{ relay: E1.host }] }, /Unbekannter Container/],
    ['proto id', { cookieStoreId: '__proto__', entries: [{ relay: E1.host }] }, /Unbekannter Container/],
    ['numeric id', { cookieStoreId: 5, entries: [{ relay: E1.host }] }, /Unbekannter Container/],
    ['missing id', { entries: [{ relay: E1.host }] }, /Unbekannter Container/]
  ]
  for (const [label, args, re] of bad) {
    await assert.rejects(h.rpc('failoverSet', args), re, label)
    assert.deepEqual(h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover }), before, label)
  }
  await flush()
  assert.deepEqual(h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover }), before)
  // the other commands refuse unassignable ids as well
  for (const cmd of ['failoverClear', 'failoverFirst']) {
    await assert.rejects(h.rpc(cmd, { cookieStoreId: 'foo' }), /Unbekannter Container/)
  }
  assert.deepEqual(h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover }), before)
  // exactly 5 entries is fine
  const r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [E1, E2, E3, E4, E5].map(e => ({ relay: e.host })) })
  assert.equal(r.chain.length, 5)
}))

test('1b. input kinds: known relay, relay via dns, manual with list, manual without list', () => run({ chains: {} }, async (h) => {
  // {relay} that is already the assignment: no list, no dns needed
  h.fstate.relaysDown = true
  let r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }] })
  assert.equal(r.chain.length, 1)
  assert.deepEqual(h.dnsCalls, [])
  // {relay} not known with the list down: German error naming the entry
  await assert.rejects(h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E2.host }] }), /Eintrag 2: Die Serverliste konnte nicht geladen werden/)
  // manual entry with the list down: accepted, host derived from the socks name
  r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { socksHost: 'De-Fra-WG-socks5-201.relays.mullvad.net ', ip: ' 10.124.0.6 ' }] })
  assert.equal(r.chain[1].host, 'de-fra-wg-201')
  assert.equal(r.chain[1].ip, '10.124.0.6')
  assert.equal(r.chain[1].port, 1080)
  // list up: {relay} resolved through dns.resolve, tunnel address taken
  h.fstate.relaysDown = false
  h.eval('relayMemo = { ts: 0, relays: [], offline: [] }')
  r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E3.host }] })
  assert.deepEqual(h.dnsCalls, ['nl-ams-wg-socks5-301.relays.mullvad.net'])
  assert.equal(key(r.chain[1]), key(E3))
  assert.equal(r.chain[1].city, 'Amsterdam')
  // manual entry matched against the list gets its city
  r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { socksHost: 'de-fra-wg-socks5-201', ip: E2.ip, port: 1080 }] })
  assert.equal(r.chain[1].city, 'Frankfurt')
  // dns returns a mix: the tunnel address is picked
  h.dnsMap['nl-ams-wg-socks5-301'] = ['93.184.216.34', '10.124.0.7']
  r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E3.host }] })
  assert.equal(r.chain[1].ip, '10.124.0.7')
}))

test('1c. dns: non-tunnel answers are rejected, failures name the entry', () => run({ chains: {} }, async (h) => {
  const before = h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover })
  for (const answer of ['8.8.8.8', '10.63.0.1', '10.128.0.1', '192.168.0.2', ['1.1.1.1', '8.8.4.4'], [], 'de-fra.example']) {
    h.dnsMap['de-fra-wg-socks5-201'] = answer
    await assert.rejects(h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E2.host }] }), /Eintrag 2: de-fra-wg-201 konnte nicht aufgelöst werden/, JSON.stringify(answer))
  }
  h.dnsMap['de-fra-wg-socks5-201'] = new Error('NS_ERROR_UNKNOWN_HOST')
  await assert.rejects(h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E1.host }, { relay: E3.host }, { relay: E2.host }] }), /Eintrag 3: de-fra-wg-201 konnte nicht aufgelöst werden.*Mullvad-App/)
  assert.deepEqual(h.json({ containers: h.storage.containers, forkFailover: h.storage.forkFailover }), before)
}))

test('2. failoverSet on a managed container keeps its assignment; snapshot shows chain and index 0', () => run({}, async (h) => {
  const before = h.json(h.storage.containers)
  const r = await h.rpc('failoverSet', { cookieStoreId: ID, entries: inputsOf(E1, E2, E3) })
  assert.deepEqual(h.json(h.storage.containers), before)
  assert.equal(r.chain.length, 3)
  const f = await snapOf(h, ID)
  assert.equal(f.index, 0)
  assert.equal(f.exhausted, false)
  assert.deepEqual(f.chain.map(key), [E1, E2, E3].map(key))
  assert.deepEqual(Object.keys((await h.rpc('state')).failover), [ID])
  assert.deepEqual((await h.rpc('state')).failover[ID].chain.map(key), [E1, E2, E3].map(key))
  assert.deepEqual(h.json(h.storage.forkFailover[ID]).map(key), [E1, E2, E3].map(key))
  // the assignment is still the live, verified one
  assert.equal(get(h, ID).allowed, true)
  assert.equal(routedTo(get(h, ID)), '10.124.0.5:1080')
  // a list that does not contain the current assignment: container is moved to entry 1 and blocked until verified
  await h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E3.host }, { relay: E4.host }] })
  for (let i = 0; i < 20 && stored(h, ID).host !== E3.host; i++) await flush(1)
  assert.equal(key(stored(h, ID)), key(E3))
  await flush(10)
  assert.equal((await snapOf(h, ID)).index, 0)
  assert.equal(get(h, ID).allowed, false)
  // an unmanaged container gets its entry 1
  await h.rpc('failoverSet', { cookieStoreId: OTHER, entries: [{ relay: E5.host }] })
  assert.equal(key(stored(h, OTHER)), key(E5))
  await flush(10)
  assert.equal(get(h, OTHER, {}).allowed, false)
}))

test('3. failover: waits 15 s, writes entry 2, blocks while unknown, then proxies through entry 2', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  const log = []
  invariant(h, log, 'start')
  await report(h, ID, 'down', 5); log.push('first down'); invariant(h, log, 'first down')
  assert.equal(key(stored(h, ID)), key(E1))
  await report(h, ID, 'down', 7); log.push('down +7s'); invariant(h, log, 'down 7s')
  await report(h, ID, 'down', 7); log.push('down +7s (14 s)'); invariant(h, log, 'down 14s')
  assert.equal(key(stored(h, ID)), key(E1), 'no switch before 15 s')
  assert.equal(healthOf(h, ID), 'down')
  await report(h, ID, 'down', 1); log.push('down +1s (15 s)'); invariant(h, log, 'down 15s')
  assert.equal(key(stored(h, ID)), key(E2), 'switched at 15 s')
  assert.equal(healthOf(h, ID), 'unknown')
  assert.equal(h.eval(`state.containers[${JSON.stringify(ID)}].host`), 'de-fra-wg-201')
  // unknown: blocked, but routed to entry 2
  let r = get(h, ID)
  assert.equal(r.allowed, false)
  assert.equal(routedTo(r), '10.124.0.6:1080')
  await report(h, ID, 'unknown', 2); invariant(h, log, 'unknown')
  assert.equal(get(h, ID).allowed, false)
  assert.equal(notes(h, 'Proxy gewechselt').length, 0)
  // entry 2 verified
  await report(h, ID, 'up', 3); log.push('up'); invariant(h, log, 'up')
  r = get(h, ID)
  assert.equal(routedTo(r), '10.124.0.6:1080')
  assert.equal(r.allowed, true)
  assert.equal(r.proxyInfo.connectionIsolationKey, ID)
  const n = notes(h, 'Proxy gewechselt')
  assert.equal(n.length, 1)
  assert.match(n[0].options.message, /de-fra-wg-201/)
  assert.equal(n[0].options.message.includes('192.0.2.7'), true)
  assert.equal((await snapOf(h, ID)).index, 1)
  // later up reports do not notify again
  await report(h, ID, 'up', 600)
  assert.equal(notes(h, 'Proxy gewechselt').length, 1)
  // and a short blip that recovers on the same entry does not switch or notify
  await report(h, ID, 'down', 5); await report(h, ID, 'up', 5)
  assert.equal(key(stored(h, ID)), key(E2))
  assert.equal(notes(h, 'Proxy gewechselt').length, 1)
  invariant(h, log, 'end')
}))

test('3b. a container without a list, or with a one-entry list, never switches', () => run({ containers: { [ID]: E1, [OTHER]: E5 }, chains: { [OTHER]: [E5] } }, async (h) => {
  for (const id of [ID, OTHER]) {
    await report(h, id, 'down', 1)
    await report(h, id, 'down', 600)
    await report(h, id, 'down', 600)
  }
  assert.equal(key(stored(h, ID)), key(E1))
  assert.equal(key(stored(h, OTHER)), key(E5))
  assert.equal(notes(h, 'Alle Proxys nicht erreichbar').length, 0)
  assert.equal((await h.rpc('state')).failover[ID], undefined)
}))

test('4. all down: walks 1,2,3, back to 1, one notification, rests 5 min, new round', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  const log = []
  const seq = []
  const step = async (health, dt) => { await report(h, ID, health, dt); log.push(`${health} +${dt}s -> ${stored(h, ID).host}`);  invariant(h, log, log.at(-1)); seq.push(stored(h, ID).host) }
  await step('down', 0)
  await step('down', 60)
  assert.equal(stored(h, ID).host, 'de-fra-wg-201')
  await step('unknown', 1)
  // the fallback gets its own 15 s: a first bad check moves nothing
  await step('down', 5)
  assert.equal(stored(h, ID).host, 'de-fra-wg-201')
  await step('down', 15)
  assert.equal(stored(h, ID).host, 'nl-ams-wg-301')
  await step('down', 20)
  // all three tried: back to entry 1, exhausted, notified once
  assert.equal(stored(h, ID).host, 'de-dus-wg-101')
  const exhaustedAt = h.clock
  assert.equal(notes(h, 'Alle Proxys nicht erreichbar').length, 1)
  assert.equal(notes(h, 'Alle Proxys nicht erreichbar')[0].options.message.includes('3 hinterlegten'), true)
  let f = await snapOf(h, ID)
  assert.equal(f.exhausted, true)
  assert.equal(f.index, 0)
  assert.equal(healthOf(h, ID), 'unknown')
  assert.equal(get(h, ID).allowed, false)
  // during the rest: nothing moves, whatever is reported
  const writesBefore = JSON.stringify(h.storage.containers)
  for (let t = 20; t < 300; t += 20) {
    await step(t % 40 === 0 ? 'down' : 'misrouted', ((exhaustedAt + t * SEC) - h.clock) / SEC)
    assert.equal(JSON.stringify(h.storage.containers), writesBefore, `rest t=${t}`)
  }
  assert.equal(notes(h, 'Alle Proxys nicht erreichbar').length, 1)
  assert.equal((await snapOf(h, ID)).exhausted, true)
  // after the rest: a new round starts
  await step('down', ((exhaustedAt + 300 * SEC) - h.clock) / SEC)
  assert.equal(stored(h, ID).host, 'de-fra-wg-201')
  await step('down', 20)
  assert.equal(stored(h, ID).host, 'nl-ams-wg-301')
  await step('down', 20)
  assert.equal(stored(h, ID).host, 'de-dus-wg-101')
  assert.equal(notes(h, 'Alle Proxys nicht erreichbar').length, 1, 'reported once per episode')
  // a verified exit ends the episode and clears the flag; no "switched" notice because it ended on entry 1
  await report(h, ID, 'up', 1)
  assert.equal((await snapOf(h, ID)).exhausted, false)
  assert.equal(notes(h, 'Proxy gewechselt').length, 0)
  assert.equal(get(h, ID).allowed, true)
  assert.equal(routedTo(get(h, ID)), '10.124.0.5:1080')
  invariant(h, log, 'end')
}))

test('5. never direct: randomized run over two containers', () => run({
  containers: { [ID]: E1, [OTHER]: E4 },
  chains: { [ID]: [E1, E2], [OTHER]: [E4, E5, E6] }
}, async (h) => {
  let seed = 987654321
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const pick = a => a[Math.floor(rnd() * a.length)]
  const log = []
  invariant(h, log, 'start')
  let switches = 0
  let ups = 0
  for (let i = 0; i < 300; i++) {
    const id = pick([ID, OTHER])
    const health = pick(['down', 'down', 'down', 'up', 'unknown', 'misrouted', 'taken'])
    const dt = pick([0, 0, 1, 5, 10, 30, 59, 60, 61, 120, 301])
    const before = key(stored(h, id))
    await report(h, id, health, dt)
    log.push(`#${i} ${id} ${health} +${dt}s -> stored ${stored(h, id).host}`)
    invariant(h, log, log.at(-1))
    if (key(stored(h, id)) !== before) switches++
    if (health === 'up') ups++
  }
  assert.ok(switches >= 10, `only ${switches} switches, the run proves little`)
  assert.ok(ups > 20)
}))

test('6a. user unassigns a down container: failover never re-creates it', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  // the race: a switching report and the user's unassign land back to back
  h.clock += 61 * SEC; h.setNow(h.clock)
  h.eval(`markHealth(${JSON.stringify(ID)}, 'down', 'test')`)
  await h.browser.storage.local.set({ containers: {} })
  await flush(15)
  assert.equal(h.storage.containers[ID], undefined, 'not resurrected by the pending switch')
  assert.equal(h.storage.forkFailover[ID], undefined, 'chain removed')
  assert.equal(h.eval(`${JSON.stringify(ID)} in state.containers`), false)
  assert.equal((await h.rpc('state')).failover[ID], undefined)
  // and later reports change nothing
  for (const health of ['down', 'down', 'up', 'misrouted', 'down']) {
    await report(h, ID, health, 120)
    assert.equal(h.storage.containers[ID], undefined)
  }
  assert.deepEqual(h.json(h.storage.containers), {})
  // the container is unmanaged now: not blocked
  assert.equal(get(h, ID).allowed, true)
}))

test('6b. user assigns another valid server: it replaces entry 1 and a pending switch does not overwrite it', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  h.clock += 61 * SEC; h.setNow(h.clock)
  h.eval(`markHealth(${JSON.stringify(ID)}, 'down', 'test')`) // would switch to E2 ...
  await h.browser.storage.local.set({ containers: { [ID]: E4 } }) // ... but the user picks E4 first
  await flush(15)
  assert.equal(key(stored(h, ID)), key(E4), 'the user choice stands')
  const chain = h.json(h.storage.forkFailover[ID])
  assert.deepEqual(chain.map(key), [E4, E2, E3].map(key))
  const f = await snapOf(h, ID)
  assert.equal(f.index, 0)
  // the new assignment is unverified: blocked, routed to the new server
  assert.equal(get(h, ID).allowed, false)
  assert.equal(routedTo(get(h, ID)), `${E4.ip}:1080`)
  // later: late reports apply to the new list and episode
  h.chains[ID] = chain
  // the user's pick starts a fresh episode: it gets its own 60 s
  await report(h, ID, 'down', 1)
  assert.equal(key(stored(h, ID)), key(E4), 'no switch before the new server had its 60 s')
  await report(h, ID, 'down', 61)
  assert.ok([E2, E3].some(e => key(stored(h, ID)) === key(e)), 'moved on within the new list')
  assert.ok(h.chains[ID].some(e => key(e) === key(stored(h, ID))))
  // a user choice that is already in the list only moves the index
  await h.browser.storage.local.set({ containers: { [ID]: E3 } })
  await flush(15)
  assert.deepEqual(h.json(h.storage.forkFailover[ID]).map(key), [E4, E2, E3].map(key))
  assert.equal((await snapOf(h, ID)).index, 2)
}))

test('6c. user assigns a custom exit: the list is dropped, no switch follows', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  const custom = { ip: '10.124.0.5', port: 1080, host: 'custom:abc', socksHost: '', city: '', country: '', cc: '', custom: true }
  await h.browser.storage.local.set({ containers: { [ID]: custom } })
  await flush(15)
  assert.equal(h.storage.forkFailover[ID], undefined)
  assert.equal((await h.rpc('state')).failover[ID], undefined)
  for (const dt of [1, 61, 600, 600]) await report(h, ID, 'down', dt)
  assert.deepEqual(stored(h, ID), custom)
}))

test('7. failoverFirst and failoverClear', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  // from index 0 nothing happens
  const before = h.json(h.storage)
  await h.rpc('failoverFirst', { cookieStoreId: ID })
  await flush(10)
  assert.deepEqual(h.json(h.storage), before)
  assert.equal(get(h, ID).allowed, true, 'still verified')
  // move to index 1
  await report(h, ID, 'down', 1)
  await report(h, ID, 'down', 60)
  assert.equal(key(stored(h, ID)), key(E2))
  await report(h, ID, 'up', 1)
  assert.equal((await snapOf(h, ID)).index, 1)
  assert.equal(get(h, ID).allowed, true)
  await h.rpc('failoverFirst', { cookieStoreId: ID })
  for (let i = 0; i < 20 && key(stored(h, ID)) !== key(E1); i++) await flush(1)
  await flush(10)
  assert.equal(key(stored(h, ID)), key(E1))
  assert.equal(healthOf(h, ID), 'unknown')
  const r = get(h, ID)
  assert.equal(r.allowed, false, 'blocked until verified')
  assert.equal(routedTo(r), '10.124.0.5:1080')
  assert.equal((await snapOf(h, ID)).index, 0)
  await report(h, ID, 'up', 1)
  assert.equal(get(h, ID).allowed, true)
  // failoverFirst for a container without a list or assignment does nothing
  const snap = h.json(h.storage)
  await h.rpc('failoverFirst', { cookieStoreId: OTHER })
  await flush(10)
  assert.deepEqual(h.json(h.storage), snap)

  // clear: removes the list, never touches containers
  const containersBefore = h.json(h.storage.containers)
  await h.rpc('failoverClear', { cookieStoreId: ID })
  await flush(10)
  assert.equal(h.storage.forkFailover[ID], undefined)
  assert.deepEqual(h.json(h.storage.containers), containersBefore)
  assert.equal((await h.rpc('state')).failover[ID], undefined)
  assert.deepEqual(h.json((await h.rpc('state')).failover), {})
  // and with a down container: no failover afterwards
  await report(h, ID, 'down', 1)
  await report(h, ID, 'down', 600)
  assert.deepEqual(h.json(h.storage.containers), containersBefore)
  // clearing a container without a list is harmless
  await h.rpc('failoverClear', { cookieStoreId: OTHER })
  assert.deepEqual(h.json(h.storage.containers), containersBefore)
}))

test('8. bypass x failover: the bypass follows the list and ends on a verified entry', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  const log = []
  h.setTabs([{ id: 7, cookieStoreId: ID, url: 'https://example.org/' }])
  await report(h, ID, 'down', 1)
  await h.rpc('bypassStart', { cookieStoreId: ID, minutes: 60 })
  let r = get(h, ID)
  assert.equal(r.routed, null)
  assert.equal(r.allowed, true)
  const exits = h.json(h.eval(`fork.bypasses.get(${JSON.stringify(ID)}).exits`))
  assert.deepEqual(exits.map(key), [E1, E1, E2, E3].map(key))
  // failover moves to entry 2: 'unknown' is still covered by the bypass
  await report(h, ID, 'down', 61)
  assert.equal(key(stored(h, ID)), key(E2))
  assert.equal(healthOf(h, ID), 'unknown')
  assert.equal(h.eval('fork.bypasses.size'), 1)
  r = get(h, ID)
  assert.equal(r.routed, null)
  assert.equal(r.allowed, true)
  // entry 2 also down: next entry, still bypassed
  await report(h, ID, 'down', 20)
  assert.equal(key(stored(h, ID)), key(E3))
  r = get(h, ID)
  assert.equal(r.allowed, true)
  assert.equal(r.routed, null)
  // a different, unlisted server assigned by the user is NOT covered
  await h.browser.storage.local.set({ containers: { [ID]: E5 } })
  await flush(15)
  r = get(h, ID)
  assert.equal(r.allowed, false)
  assert.equal(routedTo(r), `${E5.ip}:1080`)
  // back on a list entry (user picks entry 3 of the chain again): covered again, until it is verified
  await h.browser.storage.local.set({ containers: { [ID]: E3 } })
  await flush(15)
  log.push('user back on E3')
  await report(h, ID, 'up', 2)
  assert.equal(h.eval('fork.bypasses.size'), 0, 'bypass ended by the verified entry')
  assert.deepEqual(h.calls.reloads.map(c => c.tabId), [7])
  r = get(h, ID)
  assert.equal(r.allowed, true)
  assert.equal(routedTo(r), `${E3.ip}:1080`)
  assert.ok(r.proxyInfo)
}))

test('8b. bypass x failover: entry reported up after a switch ends the bypass and proxies through that entry', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  await h.rpc('bypassStart', { cookieStoreId: ID })
  await report(h, ID, 'down', 61) // -> E2, unknown
  assert.equal(get(h, ID).routed, null)
  await report(h, ID, 'up', 1)
  assert.deepEqual(h.json((await h.rpc('state')).bypass), {})
  const r = get(h, ID)
  assert.equal(routedTo(r), `${E2.ip}:1080`)
  assert.equal(r.allowed, true)
  assert.equal(notes(h, 'Wieder über den Proxy').length, 1)
  assert.equal(notes(h, 'Proxy gewechselt').length, 1)
}))

test('12. failoverNext: the user\'s "switch now" moves to the next list entry at once, never to no proxy', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  assert.equal(key(stored(h, ID)), key(E1))
  assert.deepEqual(h.json(await h.rpc('failoverNext', { cookieStoreId: ID })), { host: E2.host })
  assert.equal(key(stored(h, ID)), key(E2))
  await h.flush()
  assert.notEqual(healthOf(h, ID), 'up')
  const r = h.request({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID })
  assert.equal(r.allowed, false, 'blocked until the new exit is verified')
  assert.notEqual(r.routed, null)
  // again: on to entry 3, then round again; always an entry of the list
  await h.rpc('failoverNext', { cookieStoreId: ID }); await h.flush()
  assert.equal(key(stored(h, ID)), key(E3))
  await h.rpc('failoverNext', { cookieStoreId: ID }); await h.flush()
  assert.equal(key(stored(h, ID)), key(E1))
  // no list, unknown container
  await assert.rejects(h.rpc('failoverNext', { cookieStoreId: 'firefox-container-77' }), /kein Ausweich-Proxy/)
  await assert.rejects(h.rpc('failoverNext', { cookieStoreId: 'evil' }), /Unbekannter Container/)
}))

test('13. failoverBest: checks every entry at once and moves to the first that answers', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  const seen = []
  // a check answers as the entry its token stands for; E1 is dead
  h.setFetch((url) => {
    const m = String(url).match(/bkp_check=([0-9a-f]{32})/)
    if (!m) return Promise.reject(new TypeError('NetworkError'))
    const t = h.json(h.eval(`fork.checks.get(${JSON.stringify(m[1])})`))
    seen.push(t.entry.host)
    // the router sends it through exactly that entry, and the gate lets only that pass
    const r = h.request({ url: String(url), type: 'xmlhttprequest', cookieStoreId: 'firefox-default', tabId: -1 })
    assert.equal(r.routed[0].host, t.entry.ip)
    assert.equal(r.allowed, true)
    const stripped = h.json(h.eval(`decide(state, ${JSON.stringify({ url: String(url), type: 'xmlhttprequest', cookieStoreId: 'firefox-default', tabId: -1 })})`))
    assert.deepEqual(stripped, { verdict: 'block', reason: 'fork-check' }, 'a check that lost its proxy is blocked')
    if (t.entry.host === E1.host) return Promise.reject(new TypeError('NetworkError'))
    return new Response(JSON.stringify({ mullvad_exit_ip: true, mullvad_exit_ip_hostname: t.entry.socksHost }), { status: 200 })
  })
  const res = h.json(await h.rpc('failoverBest', { cookieStoreId: ID }))
  assert.deepEqual(res, { checked: 3, answered: 2, host: E2.host, switched: true })
  assert.deepEqual([...seen].sort(), [E1.host, E2.host, E3.host].sort())
  assert.equal(key(stored(h, ID)), key(E2))
  assert.equal(h.eval('fork.checks.size'), 0)
  await flush(5)
  // the container itself is still blocked until upstream has verified the new exit
  assert.notEqual(h.request({ url: 'https://example.org/', type: 'main_frame', cookieStoreId: ID }).routed, null)

  // nothing answers: nothing changes
  h.setFetch(() => Promise.reject(new TypeError('NetworkError')))
  const none = h.json(await h.rpc('failoverBest', { cookieStoreId: ID }))
  assert.deepEqual(none, { checked: 3, answered: 0, host: null, switched: false })
  assert.equal(key(stored(h, ID)), key(E2))
  // a stale or foreign marker gets no route and no pass of its own
  const u = 'https://am.i.mullvad.net/json?bkp_check=' + 'c'.repeat(32)
  assert.equal(h.json(h.eval(`forklib.checkFor(fork.checks, ${JSON.stringify(u)}, isProbeUrl) === undefined`)), true)
  assert.deepEqual(h.json(await h.rpc('failoverBest', { cookieStoreId: 'firefox-container-77' })), { checked: 0 })
}))

test('14. failover switched off in the settings: nothing switches, no command acts, the pages see no list', () => run({ chains: { [ID]: [E1, E2, E3] } }, async (h) => {
  await report(h, ID, 'down', 1)
  assert.deepEqual(h.json(await h.rpc('settingsSet', { failover: false })), { bypass: true, failover: false })
  for (const dt of [20, 60, 600]) await report(h, ID, 'down', dt)
  assert.equal(key(stored(h, ID)), key(E1), 'never switched')
  await assert.rejects(h.rpc('failoverNext', { cookieStoreId: ID }), /nicht aktiviert/)
  await assert.rejects(h.rpc('failoverBest', { cookieStoreId: ID }), /nicht aktiviert/)
  await assert.rejects(h.rpc('failoverFirst', { cookieStoreId: ID }), /nicht aktiviert/)
  await assert.rejects(h.rpc('failoverSet', { cookieStoreId: ID, entries: [{ relay: E2.host }] }), /nicht aktiviert/)
  assert.deepEqual(h.json((await h.rpc('state')).failover), {})
  assert.equal(key(stored(h, ID)), key(E1))
  // the list itself is kept, and switching the feature back on resumes
  await h.rpc('settingsSet', { failover: true })
  assert.equal(h.json((await h.rpc('state')).failover)[ID].chain.length, 3)
  await report(h, ID, 'down', 1)
  await report(h, ID, 'down', 20)
  assert.equal(key(stored(h, ID)), key(E2))
}))
