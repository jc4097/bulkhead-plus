'use strict'
// Bulkhead Plus overlay. Loaded after background.js, in the same page. It
// does not edit upstream code: it wraps four of its global functions and
// serves the fork's own pages over a port named 'fork'.
//
// If upstream ever changes shape so that a wrapped name is gone, the
// self-test fails, nothing is wrapped, and the extension behaves exactly
// like stock Bulkhead (which blocks). The fork's pages then say so.

/* global forki18n, decide, route, markHealth, badgeTab, probe, serialize, state, names, relaylib, R, usableProxy, probeToken, updateAllBadges, containerName, refreshRelays, log, forklib */

// eslint-disable-next-line no-unused-vars
const fork = (() => {
  /** @returns {string[]} names upstream no longer provides in the expected shape */
  function selftest () {
    /** @type {string[]} */
    const missing = []
    const check = (/** @type {string} */ name, /** @type {() => unknown} */ fn) => {
      try {
        if (!fn()) missing.push(name)
      } catch {
        missing.push(name)
      }
    }
    // Wrapped: each must be a plain global property, or replacing it would
    // not reach upstream's own call sites.
    const g = /** @type {any} */ (globalThis)
    check('decide', () => typeof decide === 'function' && g.decide === decide)
    check('route', () => typeof route === 'function' && g.route === route)
    check('markHealth', () => typeof markHealth === 'function' && g.markHealth === markHealth)
    check('badgeTab', () => typeof badgeTab === 'function' && g.badgeTab === badgeTab)
    // Used:
    check('probe', () => typeof probe === 'function')
    check('serialize', () => typeof serialize === 'function')
    check('updateAllBadges', () => typeof updateAllBadges === 'function')
    check('containerName', () => typeof containerName === 'function')
    check('refreshRelays', () => typeof refreshRelays === 'function')
    check('usableProxy', () => typeof usableProxy === 'function')
    check('probeToken', () => typeof probeToken === 'function')
    check('log', () => typeof log === 'function')
    check('state', () => state && typeof state === 'object' && typeof state.containers === 'object' && typeof state.ready === 'boolean')
    check('names', () => names instanceof Map)
    check('relaylib', () => typeof relaylib.isTunnelAddress === 'function' && typeof relaylib.findRelay === 'function')
    check('R', () => R.PROXY_DOWN === 'proxy-down' && R.NOT_VERIFIED === 'proxy-unverified')
    check('socksInfo', () => typeof socksInfo === 'function')
    check('routedThrough', () => typeof routedThrough === 'function')
    check('isProbeUrl', () => typeof isProbeUrl === 'function' && typeof PROBE_URL === 'string')
    check('UNROUTABLE', () => UNROUTABLE.type === 'socks')
    check('forklib', () => typeof forklib.decideWithBypass === 'function')
    return missing
  }

  const missing = selftest()
  const ok = missing.length === 0

  // cookieStoreId -> a bypass the user started. Memory only, on purpose: a
  // restarted browser has none. Written only by bypass.js.
  /** @type {Map<string, { startedAt: number, until: number | null, unlimited: boolean, maxUntil?: number, exits: any[], timer?: any }>} */
  const bypasses = new Map()
  // token -> the list entry a reachability check is about. Written only by
  // failover.js, for the seconds a check runs.
  /** @type {Map<string, { id: string, entry: any }>} */
  const checks = new Map()
  // A check may go to upstream's probe endpoint or to this second, unrelated
  // address, and nowhere else. The second one answers the question "does the
  // proxy carry traffic at all?" when the probe endpoint itself is out.
  const ALT_CHECK_URL = 'https://mullvad.net/'
  const isCheckUrl = (/** @type {string} */ u) => isProbeUrl(u) || (typeof u === 'string' && u.startsWith(ALT_CHECK_URL + '?'))
  // Runs `fn` with a fresh, unguessable token that makes the router carry
  // the request through `entry` (and the gate block it anywhere else). The
  // token is dropped again whatever happens.
  /** @template T @param {string} id @param {any} entry @param {(token: string) => Promise<T>} fn @returns {Promise<T>} */
  async function withCheck (id, entry, fn) {
    const bytes = crypto.getRandomValues(new Uint8Array(16))
    const token = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('')
    checks.set(token, { id, entry })
    try {
      return await fn(token)
    } finally {
      checks.delete(token)
    }
  }
  /** @type {Array<(id: string, health: string, prev: string | undefined) => void>} */
  const healthListeners = []
  /** @type {Array<(tab: browser.tabs.Tab) => void>} */
  const badgeDecorators = []
  // The two features are opt-in, each with its own switch in the settings
  // (storage key `forkSettings`). Off is the default and off means off in
  // here, not just hidden in the pages: the gate and the router ignore the
  // bypass list, and bypass.js / failover.js refuse to act.
  const features = { bypass: false, failover: false }
  /** @type {Array<() => void>} */
  const featureListeners = []
  const NO_BYPASSES = new Map()
  /** @param {any} v */
  function applyFeatures (v) {
    features.bypass = !!v && v.bypass === true
    features.failover = !!v && v.failover === true
    for (const fn of featureListeners) {
      try {
        fn()
      } catch (e) {
        console.error('[bulkhead+] feature listener failed:', String(e))
      }
    }
  }

  /** @type {Map<string, (args: any, caller: { alive: () => boolean }) => unknown>} */
  const handlers = new Map()
  /** @type {Array<() => Record<string, unknown>>} */
  const snapshotParts = []
  // set by failover.js: a container's failover list, [] if it has none
  /** @type {(id: string) => any[]} */
  let chainProvider = () => []

  if (ok) {
    const up = { decide, route, markHealth, badgeTab }
    const g = /** @type {any} */ (globalThis)

    // Gate. A throw here lands in upstream's own try/catch, which blocks.
    g.decide = function forkDecide (/** @type {any} */ st, /** @type {any} */ req) {
      // the fork's own reachability checks: decided here, never further down
      const check = forklib.decideCheck(checks, req, isCheckUrl, routedThrough)
      if (check) return check
      return forklib.decideWithBypass(up.decide, features.bypass ? bypasses : NO_BYPASSES, st, req, Date.now(), R)
    }

    // Router. THE ONLY PLACE THE FORK SENDS ANYTHING DIRECT: null means "no
    // proxy" (upstream returns the same for loopback in a managed container).
    // If the check itself fails, upstream routes and the gate blocks.
    g.route = function forkRoute (/** @type {any} */ d, /** @type {boolean | undefined} */ note) {
      // A reachability check travels the list entry it is about, or nowhere.
      const t = forklib.checkFor(checks, d && d.url, isCheckUrl)
      if (t) return usableProxy(t.entry) ? socksInfo(t.entry, t.id) : [UNROUTABLE, null]
      let direct = false
      try {
        direct = features.bypass && forklib.routesDirect(bypasses, state, d, Date.now(), probeToken) === true
      } catch (e) {
        direct = false
        log('[bulkhead+] route check failed:', String(e))
      }
      if (direct) return null
      return up.route(d, note)
    }

    g.markHealth = function forkMarkHealth (/** @type {string} */ id, /** @type {any} */ health, /** @type {string} */ detail, /** @type {string | undefined} */ exitIp) {
      const c = state.containers[id]
      const prev = c ? c.health : undefined
      up.markHealth(id, health, detail, exitIp)
      for (const fn of healthListeners) {
        try {
          fn(id, health, prev)
        } catch (e) {
          log('[bulkhead+] health listener failed:', String(e))
        }
      }
    }

    g.badgeTab = function forkBadgeTab (/** @type {browser.tabs.Tab} */ tab) {
      up.badgeTab(tab)
      for (const fn of badgeDecorators) {
        try {
          fn(tab)
        } catch (e) {
          log('[bulkhead+] badge decorator failed:', String(e))
        }
      }
    }
    // badge titles are set once per tab; redo them in the new language
    forki18n.onChange(() => { updateAllBadges().catch(() => null) })
    log('[bulkhead+] overlay active')
  } else {
    console.error('[bulkhead+] overlay disabled, upstream changed:', missing.join(', '))
  }

  function snapshot () {
    /** @type {Record<string, unknown>} */
    const out = {
      ok,
      missing,
      now: Date.now(),
      version: browser.runtime.getManifest().version,
      features: { bypass: features.bypass, failover: features.failover },
      // only what the gate would honour right now, so the pages never show
      // a bypass that is already dead (e.g. after a reassignment)
      bypass: Object.fromEntries([...bypasses]
        .filter(([id, b]) => features.bypass && ok && forklib.bypassLive(b, Object.prototype.hasOwnProperty.call(state.containers, id) ? state.containers[id] : undefined, Date.now()))
        .map(([id, b]) => [id, { startedAt: b.startedAt, until: b.until, unlimited: b.unlimited === true }]))
    }
    for (const part of snapshotParts) Object.assign(out, part())
    return out
  }
  handlers.set('state', snapshot)

  // One at a time, so two quick toggles cannot overwrite each other.
  /** @type {Promise<unknown>} */
  let settingsQueue = Promise.resolve()
  handlers.set('settingsSet', (/** @type {any} */ args) => {
    const run = settingsQueue.then(async () => {
      const next = { bypass: features.bypass, failover: features.failover }
      if (typeof args.bypass === 'boolean') next.bypass = args.bypass
      if (typeof args.failover === 'boolean') next.failover = args.failover
      await browser.storage.local.set({ forkSettings: next })
      applyFeatures(next)
      return next
    })
    settingsQueue = run.catch(() => null)
    return run
  })
  if (ok) {
    // if this fails both features simply stay off
    browser.storage.local.get('forkSettings').then(s => applyFeatures(s.forkSettings))
      .catch(e => log('[bulkhead+] could not read the settings, both features stay off:', String(e)))
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.forkSettings) applyFeatures(changes.forkSettings.newValue)
    })
  }

  // The fork's pages talk over a port, because upstream's onMessage listener
  // answers every message, unknown commands included, and would race a
  // second listener. Same sender rule as upstream's RPC.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== 'fork') return
    const s = port.sender
    if (!s || s.id !== browser.runtime.id || !s.url || !s.url.startsWith(browser.runtime.getURL(''))) {
      port.disconnect()
      return
    }
    let open = true
    port.onDisconnect.addListener(() => { open = false })
    const caller = { alive: () => open }
    port.onMessage.addListener(async (/** @type {any} */ msg) => {
      if (!msg || typeof msg.cmd !== 'string') return
      const rid = msg.rid
      /** @type {Record<string, unknown>} */
      let reply
      try {
        if (!ok && msg.cmd !== 'state') throw new Error(forki18n.t('err.disabled'))
        const h = handlers.get(msg.cmd)
        if (!h) throw new Error('unknown command')
        reply = { rid, ok: true, result: await h(msg.args || {}, caller) }
      } catch (e) {
        reply = { rid, ok: false, error: e instanceof Error ? e.message : String(e) }
      }
      try {
        port.postMessage(reply)
      } catch {
        // the page closed meanwhile
      }
    })
  })

  /** @param {string} key @param {string} title @param {string} message */
  function notify (key, title, message) {
    browser.notifications.create(`bulkhead-plus-${key}`, { type: 'basic', title, message }).catch(() => null)
  }

  return {
    ok,
    missing,
    bypasses,
    checks,
    withCheck,
    ALT_CHECK_URL,
    features,
    /** @param {() => void} fn */
    onFeatures: (fn) => { featureListeners.push(fn) },
    notify,
    snapshot,
    /** @param {string} id @returns {any[]} */
    chainFor: (id) => {
      const chain = chainProvider(id)
      return Array.isArray(chain) ? chain : []
    },
    /** @param {(id: string) => any[]} fn */
    setChainProvider: (fn) => { chainProvider = fn },
    /** @param {(id: string, health: string, prev: string | undefined) => void} fn */
    onHealth: (fn) => { healthListeners.push(fn) },
    /** @param {(tab: browser.tabs.Tab) => void} fn */
    decorateBadge: (fn) => { badgeDecorators.push(fn) },
    /** @param {string} cmd @param {(args: any, caller: { alive: () => boolean }) => unknown} fn */
    handle: (cmd, fn) => { handlers.set(cmd, fn) },
    /** @param {() => Record<string, unknown>} fn */
    extendSnapshot: (fn) => { snapshotParts.push(fn) }
  }
})()
