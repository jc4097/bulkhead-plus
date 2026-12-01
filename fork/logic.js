'use strict'
// Bulkhead Plus: every security-relevant decision the fork adds, as pure
// functions. No browser APIs, no storage, no clock (callers pass `now`).
// Loaded as a background script before background.js (attaches `forklib` to
// globalThis) and by node --test (module.exports).
//
// Two guarantees live here and nowhere else:
//   1. A container goes direct only while a bypass the user started by hand
//      is live for it (decideWithBypass, routesDirect, bypassLive).
//   2. Failover only ever moves a container onto another validated Mullvad
//      proxy from its own list (validChainEntry, nextFailover).
;(function (root) {
  const BYPASS_REASON = 'bypass'
  // How long bypassStart waits for a fresh check to convict the proxy.
  const BYPASS_CHECK_WAIT_MS = 12 * 1000
  const BYPASS_ALLOWED_MIN = [15, 30, 60]
  // "No time limit" still has a ceiling. Such a bypass normally ends when the
  // proxy answers again, but that is only noticed through upstream's check
  // endpoint; if that endpoint is out, nothing would ever end it.
  const BYPASS_MAX_MS = 12 * 60 * 60 * 1000
  const FAILOVER_AFTER_MS = 15 * 1000
  const FAILOVER_REST_MS = 5 * 60 * 1000
  const CHAIN_MAX = 5

  /** @param {unknown} o @param {string} k */
  function own (o, k) {
    return o != null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)
  }

  // ---- bypass ------------------------------------------------------------

  // A bypass may only be started on a container whose proxy has been
  // convicted as down. Not 'misrouted', not 'taken', not 'unknown'.
  // (bypassStart may ask upstream for a fresh check first and wait for its
  // verdict, see mayCheckForBypass; it still starts only on 'down'.)
  /** @param {{ health?: string } | undefined} container @returns {boolean} */
  function canStartBypass (container) {
    return !!container && container.health === 'down'
  }

  /** @param {{ health?: string } | undefined} container @returns {boolean} */
  function mayCheckForBypass (container) {
    return !!container && (container.health === 'up' || container.health === 'unknown')
  }

  // The default has no chosen time limit: the bypass then ends when the proxy
  // answers again, when the user ends it, after BYPASS_MAX_MS, or with the
  // browser (it is never stored). Only 0 or nothing means "no limit"; one of
  // the allowed values sets a limit; anything else is refused, so a mangled
  // value can never turn into "no limit".
  /** @param {unknown} minutes @returns {number | null | undefined} ms, null for no chosen limit, undefined if invalid */
  function bypassDuration (minutes) {
    if (minutes === undefined || minutes === null || minutes === 0) return null
    return BYPASS_ALLOWED_MIN.includes(/** @type {number} */ (minutes)) ? /** @type {number} */ (minutes) * 60 * 1000 : undefined
  }

  // Live means: started, not expired, and the container is still managed and
  // still without a working proxy. 'unknown' is included because a check in
  // progress (a recheck, a failover attempt) must not cut the user off for
  // the seconds it takes; every other state ends the bypass.
  //
  // It is also bound to the exits it was started for: the assignment at that
  // moment plus the container's failover list. A server the user assigns
  // afterwards starts out 'unknown' like any other, and must not inherit a
  // bypass granted for a different, dead one.
  /**
   * @param {{ until?: number | null, unlimited?: boolean, maxUntil?: number, exits?: any[] } | undefined} entry
   * @param {{ health?: string } | undefined} container
   * @param {number} now
   * @returns {boolean}
   */
  function bypassLive (entry, container, now) {
    if (!entry || !container) return false
    // Every entry has an end. "No limit" (only when the entry says so
    // explicitly) runs to its ceiling `maxUntil`, anything else to `until`;
    // a missing or broken end never counts as "forever".
    const end = entry.unlimited === true ? entry.maxUntil : entry.until
    if (typeof end !== 'number' || !Number.isFinite(end)) return false
    if (typeof now !== 'number' || !(now < end)) return false
    if (!Array.isArray(entry.exits) || !entry.exits.some(e => sameExit(e, container))) return false
    return container.health === 'down' || container.health === 'unknown'
  }

  // The gate. Upstream decides first and its verdict stands, except for the
  // two "this container's proxy is not up" blocks, and then only when a
  // bypass is live for exactly this container and the request carries no
  // proxy at all. Everything else upstream blocks stays blocked: probes,
  // other proxies' takeovers, speculative and unattributed requests,
  // misrouted exits, a state that is not ready.
  /**
   * @param {(state: any, req: any) => { verdict: string, reason: string }} upstreamDecide
   * @param {Map<string, any>} bypasses
   * @param {any} state
   * @param {any} req
   * @param {number} now
   * @param {{ PROXY_DOWN: string, NOT_VERIFIED: string }} reasons
   */
  function decideWithBypass (upstreamDecide, bypasses, state, req, now, reasons) {
    const out = upstreamDecide(state, req)
    if (!out || out.verdict !== 'block') return out
    if (out.reason !== reasons.PROXY_DOWN && out.reason !== reasons.NOT_VERIFIED) return out
    if (!state || state.ready !== true || !req) return out
    const id = req.cookieStoreId
    if (typeof id !== 'string' || id === '') return out
    if (!own(state.containers, id)) return out
    if (!(bypasses instanceof Map) || !bypassLive(bypasses.get(id), state.containers[id], now)) return out
    // Still carrying a proxy means the router did not send it direct, or
    // something else put a proxy on it. Neither is what the user approved.
    if (req.proxyInfo != null) return out
    if (req.type === 'speculative') return out
    return { verdict: 'allow', reason: BYPASS_REASON }
  }

  // The router's side of the same rule: true means "give this request no
  // proxy". Probes (anything carrying the probe marker) are never sent
  // direct, so the proxy can be seen recovering; preconnects stay with
  // upstream, which refuses them.
  /**
   * @param {Map<string, any>} bypasses
   * @param {any} state
   * @param {{ url?: string, type?: string, cookieStoreId?: string }} d
   * @param {number} now
   * @param {(url: string) => string | null} probeToken
   * @returns {boolean}
   */
  function routesDirect (bypasses, state, d, now, probeToken) {
    if (!state || state.ready !== true || !d) return false
    const id = d.cookieStoreId
    if (typeof id !== 'string' || id === '') return false
    if (d.type === 'speculative') return false
    if (typeof d.url !== 'string' || probeToken(d.url)) return false
    if (!own(state.containers, id)) return false
    return bypasses instanceof Map && bypassLive(bypasses.get(id), state.containers[id], now)
  }

  // ---- failover ----------------------------------------------------------

  // What a failover list may hold: a Mullvad SOCKS exit inside the tunnel
  // range, named so the exit check can verify it. No custom exits, no
  // credentials, no in-tunnel endpoint, nothing that is not a literal
  // tunnel address.
  /**
   * @param {any} e
   * @param {(ip: string) => boolean} isTunnelAddress
   * @param {(c: any) => boolean} usableProxy
   * @returns {boolean}
   */
  function validChainEntry (e, isTunnelAddress, usableProxy) {
    if (!e || typeof e !== 'object') return false
    if (e.custom === true || e.username || e.password) return false
    if (!usableProxy(e) || !isTunnelAddress(e.ip)) return false
    if (typeof e.socksHost !== 'string' || !/^[a-z0-9-]{3,63}$/.test(e.socksHost)) return false
    if (typeof e.host !== 'string' || !/^[a-z0-9-]{3,63}$/.test(e.host)) return false
    return e.host !== 'mullvad-direct'
  }

  // Only the fields upstream stores for a relay assignment; health and
  // anything else is dropped.
  /** @param {any} e */
  function cleanEntry (e) {
    const s = (/** @type {unknown} */ v) => typeof v === 'string' ? v.slice(0, 100) : ''
    return { ip: s(e.ip), port: e.port, host: s(e.host), socksHost: s(e.socksHost), city: s(e.city), country: s(e.country), cc: s(e.cc) }
  }

  /** @param {any} a @param {any} b @returns {boolean} */
  function sameExit (a, b) {
    return !!a && !!b && a.ip === b.ip && a.port === b.port && a.socksHost === b.socksHost && a.host === b.host
      && (a.custom === true) === (b.custom === true)
  }

  /** @param {any[]} chain @param {any} current @returns {number} */
  function chainIndex (chain, current) {
    if (!Array.isArray(chain) || !current) return -1
    return chain.findIndex(e => sameExit(e, current))
  }

  /** @returns {{ downSince: number | null, tried: number[], restUntil: number, from: number | null, exhausted: boolean }} */
  function newEpisode () {
    return { downSince: null, tried: [], restUntil: 0, from: null, exhausted: false }
  }

  // One health report in, at most one move out. `switchTo` is always an
  // index into the container's own list, or null for "stay". Never anything
  // that means "no proxy".
  //
  // - up: the episode ends; `recovered` says whether it ended on a different
  //   entry than it began on (the caller notifies).
  // - down/misrouted: after FAILOVER_AFTER_MS (15 s), try the next entry not yet
  //   tried this round. The clock restarts with every switch, so each entry
  //   gets its own FAILOVER_AFTER_MS and one bad check does not condemn it.
  //   When all were tried, go back to the first entry, rest FAILOVER_REST_MS,
  //   then start a new round.
  // - anything else ('unknown', 'taken'): wait.
  /**
   * @param {ReturnType<typeof newEpisode>} ep
   * @param {number} chainLen
   * @param {number} current index of the active entry, -1 if not in the list
   * @param {string | undefined} health
   * @param {number} now
   * @returns {{ ep: ReturnType<typeof newEpisode>, switchTo: number | null, recovered: boolean, exhausted: boolean }}
   */
  function nextFailover (ep, chainLen, current, health, now) {
    const stay = (/** @type {ReturnType<typeof newEpisode>} */ e) => ({ ep: e, switchTo: null, recovered: false, exhausted: false })
    if (health === 'up') {
      const recovered = ep.from !== null && current >= 0 && current !== ep.from
      return { ep: newEpisode(), switchTo: null, recovered, exhausted: false }
    }
    if (health !== 'down' && health !== 'misrouted') return stay(ep)
    if (!Number.isInteger(chainLen) || chainLen < 2 || !Number.isInteger(current) || current < 0 || current >= chainLen) return stay(ep)

    const e = { ...ep, tried: [...ep.tried] }
    if (e.downSince === null) e.downSince = now
    if (e.from === null) e.from = current
    if (now < e.restUntil) return stay(e)
    if (now - e.downSince < FAILOVER_AFTER_MS) return stay(e)

    if (!e.tried.includes(current)) e.tried.push(current)
    for (let step = 1; step < chainLen; step++) {
      const i = (current + step) % chainLen
      if (!e.tried.includes(i)) {
        e.downSince = now
        return { ep: e, switchTo: i, recovered: false, exhausted: false }
      }
    }
    // every entry failed this round
    const first = !e.exhausted
    e.downSince = now
    e.tried = []
    e.restUntil = now + FAILOVER_REST_MS
    e.exhausted = true
    return { ep: e, switchTo: current !== 0 ? 0 : null, recovered: false, exhausted: first }
  }

  // The user's own "switch now": the next entry not yet tried this round,
  // without waiting. Same promise as nextFailover: `switchTo` is an index
  // into the container's own list or null, never "no proxy". The entry it
  // lands on gets a full FAILOVER_AFTER_MS before the automatic rule moves on.
  /**
   * @param {ReturnType<typeof newEpisode>} ep @param {number} chainLen @param {number} current @param {number} now
   * @returns {{ ep: ReturnType<typeof newEpisode>, switchTo: number | null }}
   */
  function manualNext (ep, chainLen, current, now) {
    if (!Number.isInteger(chainLen) || chainLen < 2 || !Number.isInteger(current) || current < 0 || current >= chainLen) return { ep, switchTo: null }
    const e = { ...ep, tried: [...ep.tried] }
    if (e.from === null) e.from = current
    if (!e.tried.includes(current)) e.tried.push(current)
    let to = -1
    for (let step = 1; step < chainLen && to < 0; step++) {
      const i = (current + step) % chainLen
      if (!e.tried.includes(i)) to = i
    }
    if (to < 0) {
      e.tried = [current]
      to = (current + 1) % chainLen
    }
    e.downSince = now
    e.restUntil = 0
    e.exhausted = false
    return { ep: e, switchTo: to }
  }

  // ---- reachability checks of list entries ---------------------------------
  //
  // "Re-check" asks every entry of a container's list at once whether it
  // answers, so the best one can be picked without trying them one by one.
  // Such a check is a request from the background page to upstream's probe
  // endpoint, carried by exactly the list entry it is about. Its result only
  // chooses a candidate: the switch itself is the usual guarded write, and
  // upstream verifies the exit before the container may use it.

  const CHECK_REASON = 'fork-check'

  /** @param {unknown} url @returns {string | null} */
  function checkToken (url) {
    if (typeof url !== 'string') return null
    const m = url.match(/[?&]bkp_check=([0-9a-f]{32})(?:&|$)/)
    return m ? m[1] : null
  }

  // The check a request belongs to, or undefined. Only a token this session
  // issued and still holds counts, and only towards the probe endpoint; a
  // marker a web page pastes into a URL gets no special treatment.
  /**
   * @param {Map<string, { id: string, entry: any }>} checks @param {unknown} url
   * @param {(url: string) => boolean} isProbeUrl
   */
  function checkFor (checks, url, isProbeUrl) {
    if (!(checks instanceof Map) || checks.size === 0) return undefined // the usual case, on every request
    const token = checkToken(url)
    if (!token || !checks.has(token)) return undefined
    if (!isProbeUrl(/** @type {string} */ (url))) return undefined
    const t = checks.get(token)
    return t && typeof t.id === 'string' && t.entry ? t : undefined
  }

  // The gate for such a check: null means "not one of ours, ask the normal
  // gate". One of ours passes only if it is carried by the entry it checks,
  // built exactly as the router builds it; anything else, a direct
  // connection included, is blocked here and never reaches the normal gate.
  /**
   * @param {Map<string, { id: string, entry: any }>} checks @param {any} req
   * @param {(url: string) => boolean} isProbeUrl
   * @param {(via: any, c: any, id: string) => boolean} routedThrough
   * @returns {{ verdict: string, reason: string } | null}
   */
  function decideCheck (checks, req, isProbeUrl, routedThrough) {
    if (!req) return null
    const t = checkFor(checks, req.url, isProbeUrl)
    if (!t) return null
    const ok = req.proxyInfo != null && routedThrough(req.proxyInfo, t.entry, t.id) === true
    return { verdict: ok ? 'allow' : 'block', reason: CHECK_REASON }
  }

  // Which entry to use after a round of checks: the first that answered.
  /** @param {unknown} results one boolean per list entry @returns {number | null} */
  function bestReachable (results) {
    if (!Array.isArray(results)) return null
    const i = results.findIndex(r => r === true)
    return i >= 0 ? i : null
  }

  // When the next decision for a failing container is due, in ms from now,
  // or null when nothing is pending. nextFailover only acts on a health
  // report, and upstream sends none while a dead proxy just stays dead, so
  // the caller asks for a fresh check at this time.
  /** @param {ReturnType<typeof newEpisode> | undefined} ep @param {number} now @returns {number | null} */
  function nextCheckIn (ep, now) {
    if (!ep || ep.downSince === null) return null
    const due = Math.max(ep.downSince + FAILOVER_AFTER_MS, ep.restUntil)
    return Math.max(0, due - now) + 500
  }

  const api = {
    BYPASS_REASON, BYPASS_CHECK_WAIT_MS, BYPASS_ALLOWED_MIN, BYPASS_MAX_MS, FAILOVER_AFTER_MS, FAILOVER_REST_MS, CHAIN_MAX,
    canStartBypass, mayCheckForBypass, bypassDuration, bypassLive, decideWithBypass, routesDirect,
    validChainEntry, cleanEntry, sameExit, chainIndex, newEpisode, nextFailover, manualNext, nextCheckIn,
    CHECK_REASON, checkToken, checkFor, decideCheck, bestReachable
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.forklib = api
  }
})(globalThis)
