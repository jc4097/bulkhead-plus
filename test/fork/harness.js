'use strict'
// Integration harness: loads the REAL background scripts, in manifest order,
// into ONE vm context (classic-script semantics, so top-level const/let/function
// are shared between scripts exactly as in a browser background page) with a
// stub `browser`.
//
//   const { createHarness } = require('./harness')
//   const h = await createHarness({ containers, withFailover, ... })
//   ... await h.dispose()
//
// Options
//   containers          storage.local `containers` seed, id -> { ip, port, host, socksHost, city, country, cc }
//                       (default: one container 'firefox-container-1', Dusseldorf)
//   storage             extra initial storage.local keys
//   withFailover        also load fork/failover.js (only if the file exists; otherwise throws)
//   mutateBackground    (src) => src, applied to upstream/background.js before it is run
//                       (simulates upstream changing shape; filename stays background.js)
//   mutate              { 'decide.js': src => src, ... } same for any other script (key = path in load order)
//   fetch               (url, init) => Response | Promise  decides probe results. Default: rejects.
//                       Can be replaced later with h.setFetch(fn)
//   tabs                initial tab list for tabs.query, e.g. [{ id: 5, cookieStoreId, url, discarded }]
//   settle              wait until the first-hydrate probes are done (default true)
//   verbose             let the scripts' console.log through (default silent)
//   uiLanguage          what browser.i18n.getUILanguage() returns (default "de", so the German texts the tests assert are the active ones)
//
// API
//   h.route(details)    run every registered proxy.onRequest listener; returns the first-registered one's result
//   h.gate(details)     run the webRequest.onBeforeRequest listener; { cancel: true } = blocked, {} = allowed
//   h.request(details)  route, then gate with the routed proxy as proxyInfo, as Firefox does.
//                       -> { routed, proxyInfo, result, allowed }. `routed` is JSON-normalised.
//   h.eval(code)        evaluate in the context (read/poke globals: state, fork, markHealth(...), ...)
//   h.rpc(cmd, args)    through the real runtime.onConnect port path with a legit extension-page sender.
//                       Resolves with `result`, rejects with Error(error). Rejects if the port was disconnected.
//   h.openPort(sender)  raw port: { port, disconnected, replies, send(msg), settle() } for sender checks
//   h.calls             { notifications, reloads, tabUpdates, badgeText, badgeColor, badgeTitle, tabsQuery }
//   h.setTabs(list)     replace what tabs.query sees
//   h.setNow(ms|null)   freeze/shift Date.now() inside the context (null: real clock). Host timers are unaffected.
//   h.setFetch(fn)
//   h.flush(n)          let microtasks and a few macrotasks run
//   h.storage           the in-memory storage.local data object (JSON values)
//   h.browser, h.ctx    stub browser and vm context
//   h.dispose()         clear every timer the scripts started
//
// Everything that comes out of the context is a cross-realm object; use h.json(x) (JSON round trip)
// before deepEqual against host literals.

const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '../..')
const MANIFEST_VERSION = '1.0.9.1'
const EXT_ID = 'bulkhead-plus@test'
const EXT_BASE = 'moz-extension://test-uuid/'

const clone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v))
const json = clone

function makeEvent () {
  const listeners = []
  return {
    listeners,
    addListener (fn, ...rest) { listeners.push(fn); this.last = { fn, rest } },
    removeListener (fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1) },
    hasListener (fn) { return listeners.includes(fn) }
  }
}

const DEFAULT_CONTAINERS = {
  'firefox-container-1': { ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101', city: 'Dusseldorf', country: 'Germany', cc: 'de' }
}

async function flush (n = 5) {
  for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve))
}

async function createHarness (opts = {}) {
  const timers = new Set()
  const calls = { notifications: [], reloads: [], tabUpdates: [], badgeText: [], badgeColor: [], badgeTitle: [], tabsQuery: [] }
  const data = clone({ forkSettings: { bypass: true, failover: true }, ...(opts.storage || {}) })
  data.containers = clone(opts.containers || DEFAULT_CONTAINERS)
  let tabList = clone(opts.tabs || [])
  let fetchFn = opts.fetch || (() => Promise.reject(new TypeError('NetworkError when attempting to fetch resource.')))

  // ---- storage ----
  const storageOnChanged = makeEvent()
  const localOnChanged = makeEvent()
  const pick = (keys) => {
    if (keys == null) return clone(data)
    const out = {}
    if (typeof keys === 'string') keys = [keys]
    if (Array.isArray(keys)) {
      for (const k of keys) if (k in data) out[k] = clone(data[k])
    } else {
      for (const [k, dflt] of Object.entries(keys)) out[k] = k in data ? clone(data[k]) : dflt
    }
    return out
  }
  const fire = (changes) => {
    // asynchronous, like the real one
    setImmediate(() => {
      for (const fn of [...localOnChanged.listeners]) fn(clone(changes))
      for (const fn of [...storageOnChanged.listeners]) fn(clone(changes), 'local')
    })
  }
  const storageLocal = {
    onChanged: localOnChanged,
    async get (keys) { return pick(keys) },
    async set (items) {
      const changes = {}
      for (const [k, v] of Object.entries(items)) {
        const oldValue = clone(data[k])
        data[k] = clone(v)
        changes[k] = { oldValue, newValue: clone(v) }
        if (oldValue === undefined) delete changes[k].oldValue
      }
      fire(changes)
    },
    async remove (keys) {
      const changes = {}
      for (const k of [].concat(keys)) {
        if (!(k in data)) continue
        changes[k] = { oldValue: clone(data[k]) }
        delete data[k]
      }
      if (Object.keys(changes).length) fire(changes)
    },
    async clear () { for (const k of Object.keys(data)) delete data[k] }
  }

  // ---- other events / APIs ----
  const events = {
    proxyOnRequest: makeEvent(),
    onBeforeRequest: makeEvent(),
    onCompleted: makeEvent(),
    onErrorOccurred: makeEvent(),
    tabsOnRemoved: makeEvent(),
    tabsOnUpdated: makeEvent(),
    alarmsOnAlarm: makeEvent(),
    ciOnUpdated: makeEvent(),
    ciOnRemoved: makeEvent(),
    onMessage: makeEvent(),
    onConnect: makeEvent(),
    onInstalled: makeEvent()
  }
  const matches = (tab, q) => Object.entries(q || {}).every(([k, v]) => tab[k] === v)
  const prefApi = (value) => ({
    async get () { return { value, levelOfControl: 'controllable_by_this_extension' } },
    async set () {},
    async clear () {}
  })

  const browser = {
    storage: { local: storageLocal, onChanged: storageOnChanged },
    proxy: { onRequest: events.proxyOnRequest },
    webRequest: { onBeforeRequest: events.onBeforeRequest, onCompleted: events.onCompleted, onErrorOccurred: events.onErrorOccurred },
    tabs: {
      onRemoved: events.tabsOnRemoved,
      onUpdated: events.tabsOnUpdated,
      async query (q) { calls.tabsQuery.push(clone(q)); return clone(tabList.filter(t => matches(t, q))) },
      async get (id) {
        const t = tabList.find(x => x.id === id)
        if (!t) throw new Error(`Invalid tab ID: ${id}`)
        return clone(t)
      },
      async update (id, props) { calls.tabUpdates.push({ tabId: id, props: clone(props) }); return {} },
      async reload (id, props) { calls.reloads.push({ tabId: id, props: clone(props) }) },
      async getCurrent () { return undefined }
    },
    i18n: { getUILanguage: () => opts.uiLanguage || 'de' },
    alarms: { create () {}, clear: async () => true, onAlarm: events.alarmsOnAlarm },
    notifications: {
      create (id, options) { calls.notifications.push({ id, options: clone(options) }); return Promise.resolve(id) },
      clear: async () => true
    },
    browserAction: {
      async setBadgeText (a) { calls.badgeText.push(clone(a)) },
      async setBadgeBackgroundColor (a) { calls.badgeColor.push(clone(a)) },
      async setTitle (a) { calls.badgeTitle.push(clone(a)) }
    },
    contextualIdentities: {
      onUpdated: events.ciOnUpdated,
      onRemoved: events.ciOnRemoved,
      async get (id) { return { cookieStoreId: id, name: opts.containerNames?.[id] || `Container ${id.replace(/^.*-/, '')}` } },
      async query () { return Object.keys(data.containers || {}).map(id => ({ cookieStoreId: id, name: `Container ${id.replace(/^.*-/, '')}` })) }
    },
    runtime: {
      id: EXT_ID,
      getURL: p => EXT_BASE + p,
      getManifest: () => ({ version: MANIFEST_VERSION, name: 'Bulkhead Plus' }),
      onMessage: events.onMessage,
      onConnect: events.onConnect,
      onInstalled: events.onInstalled,
      async openOptionsPage () {}
    },
    dns: { async resolve () { return { addresses: ['127.0.0.1'], isTRR: false } } },
    privacy: { network: { webRTCIPHandlingPolicy: prefApi('default'), networkPredictionEnabled: prefApi(true) } },
    extension: { async isAllowedIncognitoAccess () { return true } }
  }

  // ---- context ----
  const trackedSetTimeout = (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref(); timers.add(t); return t }
  const trackedSetInterval = (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref(); timers.add(t); return t }
  const sandbox = {
    browser,
    fetch: (...a) => Promise.resolve().then(() => fetchFn(...a)),
    AbortSignal, AbortController, crypto: globalThis.crypto, URL, URLSearchParams, performance, Response, Blob, TextEncoder, TextDecoder,
    setTimeout: trackedSetTimeout,
    clearTimeout: t => { clearTimeout(t); timers.delete(t) },
    setInterval: trackedSetInterval,
    clearInterval: t => { clearInterval(t); timers.delete(t) },
    queueMicrotask,
    console: opts.verbose ? console : { log () {}, info () {}, debug () {}, warn () {}, error () {} },
    document: {
      body: { append () {} },
      createElement: () => ({ addEventListener () {}, remove () {}, contentWindow: null, style: {} })
    }
  }
  const ctx = vm.createContext(sandbox)
  const errors = []
  ctx.addEventListener = () => {}
  sandbox.__reportError = e => errors.push(e)

  const scripts = [
    ['decide.js', 'upstream'], ['relays.js', 'upstream'], ['ui/fmt.js', 'upstream'], ['fork/i18n.js', 'fork'], ['fork/logic.js', 'fork'], ['background.js', 'upstream'],
    ['fork/overlay.js', 'fork'], ['fork/bypass.js', 'fork']
  ]
  if (opts.withFailover) {
    if (!fs.existsSync(path.join(ROOT, 'fork/failover.js'))) throw new Error('withFailover: fork/failover.js does not exist')
    scripts.push(['fork/failover.js', 'fork'])
  }
  for (const [name, where] of scripts) {
    const file = where === 'fork' ? path.join(ROOT, name) : path.join(ROOT, 'upstream', name)
    let src = fs.readFileSync(file, 'utf8')
    if (name === 'background.js' && opts.mutateBackground) src = opts.mutateBackground(src)
    if (opts.mutate && opts.mutate[name]) src = opts.mutate[name](src)
    vm.runInContext(src, ctx, { filename: file })
  }

  const evalIn = code => vm.runInContext(code, ctx, { filename: 'harness-eval.js' })

  // ---- request helpers ----
  let reqSeq = 0
  const fill = (d) => ({
    requestId: String(++reqSeq), timeStamp: Date.now(), tabId: 1, type: 'main_frame', method: 'GET', url: 'https://example.org/',
    frameId: 0, cookieStoreId: 'firefox-container-1', ...d
  })
  const route = (details) => {
    const d = details.requestId ? details : fill(details)
    let first
    let i = 0
    for (const fn of [...events.proxyOnRequest.listeners]) {
      const r = fn(d)
      if (i++ === 0) first = r
    }
    return first
  }
  const gate = (details) => {
    const d = details.requestId ? details : fill(details)
    const fns = events.onBeforeRequest.listeners
    if (fns.length !== 1) throw new Error(`expected exactly one onBeforeRequest listener, found ${fns.length}`)
    return fns[0](d)
  }
  function proxyInfoOf (routed) {
    const first = Array.isArray(routed) ? routed[0] : routed
    if (!first || first.type === 'direct') return undefined
    const { type, host, port, proxyDNS, connectionIsolationKey } = first
    return { type, host, port, proxyDNS, connectionIsolationKey, failoverTimeout: first.failoverTimeout }
  }
  const request = (details) => {
    const d = details.requestId ? details : fill(details)
    const routed = route(d)
    const proxyInfo = proxyInfoOf(routed)
    const gd = { ...d }
    if (proxyInfo) gd.proxyInfo = proxyInfo
    const result = gate(gd)
    return { routed: clone(routed), proxyInfo, result, allowed: !(result && result.cancel) }
  }

  // ---- ports ----
  const legitSender = () => ({ id: EXT_ID, url: browser.runtime.getURL('popup/popup.html') })
  function openPort (sender, name = 'fork') {
    const onMessage = makeEvent()
    const onDisconnect = makeEvent()
    const handle = { replies: [], disconnected: false }
    const waiters = []
    const port = {
      name, sender,
      onMessage, onDisconnect,
      postMessage (m) { handle.replies.push(clone(m)); for (const w of waiters.splice(0)) w() },
      disconnect () { handle.disconnected = true; for (const w of waiters.splice(0)) w() }
    }
    handle.port = port
    for (const fn of [...events.onConnect.listeners]) fn(port)
    handle.send = async (msg) => { for (const fn of [...onMessage.listeners]) await fn(clone(msg)) }
    handle.waitReply = (ms = 500) => new Promise((resolve) => {
      const t = setTimeout(resolve, ms)
      waiters.push(() => { clearTimeout(t); resolve() })
    })
    handle.settle = () => flush(10)
    return handle
  }
  let ridSeq = 0
  async function rpc (cmd, args = {}) {
    const p = openPort(legitSender())
    if (p.disconnected) throw new Error('port was disconnected')
    const rid = ++ridSeq
    const sending = p.send({ rid, cmd, args })
    const started = Date.now()
    while (!p.replies.length && !p.disconnected && Date.now() - started < 2000) await flush(1)
    await sending
    if (!p.replies.length) throw new Error(p.disconnected ? 'port was disconnected' : `no reply to ${cmd}`)
    const reply = p.replies[0]
    if (reply.rid !== rid) throw new Error('reply for another request')
    if (!reply.ok) throw new Error(reply.error)
    return reply.result
  }

  const h = {
    ctx, browser, calls, errors, events,
    storage: data,
    json,
    flush,
    route, gate, request, rpc, openPort,
    eval: evalIn,
    setTabs (list) { tabList = clone(list) },
    setFetch (fn) { fetchFn = fn },
    setNow (ms) {
      if (ms == null) evalIn('Date.now = Date.__realNow || Date.now')
      else {
        evalIn('Date.__realNow = Date.__realNow || Date.now')
        sandbox.__now = ms
        evalIn('Date.now = () => globalThis.__now')
      }
    },
    legitSender,
    EXT_ID, EXT_BASE,
    async dispose () {
      for (const t of timers) clearTimeout(t)
      timers.clear()
      await flush(2)
    }
  }

  // wait for hydrate, then for the first-round probes to finish
  const t0 = Date.now()
  while (!evalIn('state.ready')) {
    if (Date.now() - t0 > 3000) throw new Error('state.ready never became true')
    await flush(1)
  }
  if (opts.settle !== false) {
    while (evalIn('probesInFlight.size') > 0) {
      if (Date.now() - t0 > 3000) throw new Error('first probes never finished')
      await flush(1)
    }
    await flush(5)
  }
  return h
}

module.exports = { createHarness, flush, EXT_ID, DEFAULT_CONTAINERS }
