'use strict'
// Bulkhead Plus, function A: "open this container without the VPN for a
// while". Background side. The rules (who may start one, when one is live)
// are in logic.js; the router and gate hooks are in overlay.js. This file
// only keeps the list, ends entries, and makes the state visible.
//
// A bypass is started by a click in one of the extension's own pages, never
// by anything in here. It lives in memory only.

/* global fork, forklib, state, names, updateAllBadges, log, probe, usableProxy */

;(() => {
  if (!fork.ok) return
  const bypasses = fork.bypasses

  /** @param {string} id @returns {string} */
  const nameOf = id => names.get(id) || (id === 'firefox-default' ? 'Kein Container' : id === 'firefox-private' ? 'Private Fenster' : id)
  /** @param {number} t @returns {string} */
  const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  /** @param {string} id */
  const containerOf = id => Object.prototype.hasOwnProperty.call(state.containers, id) ? state.containers[id] : undefined

  // Reload the container's tabs whenever a bypass ends, whatever the reason.
  // A request is gated when it starts, so a connection a page opened direct
  // (a websocket, a stream) would otherwise outlive the bypass; a reload
  // tears those down and sends the page back through the gate. Not covered:
  // a download already running and requests not tied to a tab keep the
  // connection they started with until they finish.
  /** @param {string} id */
  async function reloadTabs (id) {
    try {
      const tabs = await browser.tabs.query({ cookieStoreId: id })
      for (const tab of tabs) {
        if (tab.id === undefined || tab.discarded) continue
        if (!/^https?:/i.test(tab.url || '')) continue
        browser.tabs.reload(tab.id, { bypassCache: false }).catch(() => null)
      }
    } catch (e) {
      log('[bulkhead+] could not reload tabs:', String(e))
    }
  }

  /** @param {string} id @param {'recovered' | 'expired' | 'manual' | 'blocked' | 'gone' | 'carries'} why */
  function end (id, why) {
    const b = bypasses.get(id)
    if (!b) return
    clearTimeout(b.timer)
    bypasses.delete(id)
    secondAt.delete(id)
    log(`[bulkhead+] ${id}: bypass ended (${why})`)
    updateAllBadges()
    reloadTabs(id)
    const name = nameOf(id)
    if (why === 'recovered') {
      fork.notify(`bypass-${id}`, 'Wieder über den Proxy', `„${name}“: Der Proxy antwortet wieder. Die Freigabe ohne VPN ist beendet, die Tabs wurden neu geladen.`)
    } else if (why === 'expired') {
      fork.notify(`bypass-${id}`, 'Freigabe ohne VPN abgelaufen', `„${name}“ ist wieder gesperrt, bis der Proxy antwortet.`)
    } else if (why === 'carries') {
      fork.notify(`bypass-${id}`, 'Freigabe ohne VPN beendet', `„${name}“: Der Proxy leitet wieder Daten weiter, nur die Mullvad-Prüfung antwortet noch nicht. Der Container bleibt gesperrt, bis sie gelingt.`)
    } else if (why === 'blocked') {
      fork.notify(`bypass-${id}`, 'Freigabe ohne VPN beendet', `„${name}“ ist wieder gesperrt: Der Proxy antwortet, aber die Prüfung des Ausgangs schlug fehl.`)
    }
  }

  // People waiting in start() for a fresh verdict on their container.
  /** @type {Map<string, Set<() => void>>} */
  const waiting = new Map()
  // When upstream last reported a verdict for a container. A 'down' older
  // than this is checked again before a bypass may start on it; upstream
  // re-checks a dead proxy every 30 s, so normally nobody has to wait.
  /** @type {Map<string, number>} */
  const verdictAt = new Map()
  const VERDICT_FRESH_MS = 45 * 1000

  // Ask upstream for a check now and wait for its verdict, so the user does
  // not have to wait for a page load to time out first. This starts nothing
  // by itself: start() still requires 'down' afterwards.
  /** @param {string} id @returns {Promise<void>} */
  function freshVerdict (id) {
    return new Promise((resolve) => {
      const set = waiting.get(id) || new Set()
      waiting.set(id, set)
      const done = () => {
        clearTimeout(timer)
        set.delete(done)
        if (set.size === 0) waiting.delete(id)
        resolve()
      }
      const timer = setTimeout(done, forklib.BYPASS_CHECK_WAIT_MS)
      set.add(done)
      probe(id)
    })
  }

  /**
   * @param {{ cookieStoreId?: unknown, minutes?: unknown }} args
   * @param {{ alive: () => boolean }} [caller] the page that asked
   */
  async function start (args, caller) {
    const id = args.cookieStoreId
    if (typeof id !== 'string' || id === '') throw new Error('Kein Container angegeben.')
    const ms = forklib.bypassDuration(args.minutes)
    if (ms === undefined) throw new Error('Ungültige Dauer.')
    if (!fork.features.bypass) throw new Error('Die Freigabe ohne VPN ist in den Einstellungen nicht aktiviert.')
    if (state.ready !== true) throw new Error('Bulkhead startet noch.')
    let c = containerOf(id)
    if (!c) throw new Error('Diesem Container ist kein Proxy zugewiesen.')
    const stale = Date.now() - (verdictAt.get(id) || 0) > VERDICT_FRESH_MS
    if (forklib.mayCheckForBypass(c) || (forklib.canStartBypass(c) && stale)) {
      await freshVerdict(id)
      // The page that asked is gone (popup closed while waiting): nobody is
      // looking any more, so nothing starts.
      if (caller && !caller.alive()) throw new Error('Abgebrochen.')
      if (!fork.features.bypass) throw new Error('Die Freigabe ohne VPN ist in den Einstellungen nicht aktiviert.')
      if (state.ready !== true) throw new Error('Bulkhead startet noch.')
      c = containerOf(id)
      if (!c) throw new Error('Diesem Container ist kein Proxy zugewiesen.')
      if (c.health === 'up') throw new Error('Die Freigabe ist nur möglich, wenn der Proxy ausgefallen ist. Er antwortet gerade.')
    }
    if (!forklib.canStartBypass(c)) throw new Error('Die Freigabe ist nur möglich, wenn der Proxy ausgefallen ist.')
    const now = Date.now()
    const old = bypasses.get(id)
    if (old) clearTimeout(old.timer)
    // the exits this bypass stands in for; see forklib.bypassLive
    const exits = [forklib.cleanEntry(c), ...fork.chainFor(id).map(forklib.cleanEntry)]
    if (c.custom === true) exits[0].custom = true
    const entry = ms === null
      ? { startedAt: now, until: null, unlimited: true, maxUntil: now + forklib.BYPASS_MAX_MS, exits, timer: setTimeout(() => end(id, 'expired'), forklib.BYPASS_MAX_MS) }
      : { startedAt: now, until: now + ms, unlimited: false, exits, timer: setTimeout(() => end(id, 'expired'), ms) }
    bypasses.set(id, entry)
    const till = entry.until === null ? 'bis der Proxy wieder antwortet' : `bis ${clock(entry.until)}`
    log(`[bulkhead+] ${id}: bypass started by the user, ${entry.until === null ? 'no time limit' : 'until ' + clock(entry.until)}`)
    updateAllBadges()
    fork.notify(`bypass-${id}`, 'Container ohne VPN geöffnet', `„${nameOf(id)}“ surft ${till} ohne Proxy über deine echte Verbindung.`)
    return { until: entry.until }
  }

  // ---- second opinion ------------------------------------------------------
  // A bypass ends when upstream's check says the proxy is back. That check
  // has one target; while that target is out, a proxy that works again would
  // still read as "down" and the container would stay direct. So every time
  // upstream reports "down" for a bypassed container, ask the proxy to carry
  // one request to a second, unrelated address. If it does, the proxy is
  // alive: the bypass ends and the container is blocked like any other whose
  // exit is not verified. This can only ever END a bypass.
  const SECOND_CHECK_EVERY_MS = 25 * 1000
  const SECOND_CHECK_TIMEOUT_MS = 8000
  /** @type {Map<string, number>} */
  const secondAt = new Map()

  /** @param {string} id @param {any} c @returns {Promise<boolean>} true if the proxy carried the request */
  async function carries (id, c) {
    if (!usableProxy(c)) return false
    try {
      return await fork.withCheck(id, c, async (token) => {
        // any answer at all, even an error page, came through the proxy
        await fetch(`${fork.ALT_CHECK_URL}?bkp_check=${token}`, {
          method: 'HEAD',
          cache: 'no-store',
          credentials: 'omit',
          referrer: 'no-referrer',
          redirect: 'manual',
          signal: AbortSignal.timeout(SECOND_CHECK_TIMEOUT_MS)
        })
        return true
      })
    } catch {
      return false
    }
  }

  /** @param {string} id */
  async function secondOpinion (id) {
    const b = bypasses.get(id)
    const c = containerOf(id)
    if (!b || !c || c.health !== 'down') return
    const now = Date.now()
    if (now - (secondAt.get(id) || 0) < SECOND_CHECK_EVERY_MS) return
    secondAt.set(id, now)
    if (!await carries(id, c)) return
    // still the same bypass, the same server, and still "down"?
    const c2 = containerOf(id)
    if (bypasses.get(id) !== b || !c2 || c2.health !== 'down' || !forklib.sameExit(c, c2)) return
    end(id, 'carries')
  }

  // switched off in the settings: every running bypass ends at once
  fork.onFeatures(() => {
    if (fork.features.bypass) return
    for (const id of [...bypasses.keys()]) end(id, 'manual')
  })

  fork.handle('bypassStart', start)
  fork.handle('bypassEnd', (args) => {
    if (typeof args.cookieStoreId === 'string') end(args.cookieStoreId, 'manual')
    return {}
  })

  // The proxy is back (verified by upstream's own check): return at once.
  // Any other verdict than down/unknown ends it too, back to blocked.
  fork.onHealth((id, health) => {
    if (health !== 'unknown') {
      verdictAt.set(id, Date.now())
      for (const done of [...(waiting.get(id) || [])]) done()
    }
    if (!bypasses.has(id)) return
    if (health === 'up') end(id, 'recovered')
    else if (health === 'down') secondOpinion(id).catch(e => log('[bulkhead+] second check failed:', String(e)))
    else if (health !== 'unknown') end(id, 'blocked')
  })

  // An entry whose container was unassigned is already dead to the router
  // and the gate (bypassLive needs the container); this only tidies up.
  function sweep () {
    for (const [id, b] of [...bypasses]) {
      const c = containerOf(id)
      if (!c || !b.exits.some(e => forklib.sameExit(e, c))) end(id, 'gone')
    }
  }
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.containers) setTimeout(sweep, 1000)
  })

  fork.decorateBadge((tab) => {
    if (tab.id === undefined || !tab.cookieStoreId) return
    const b = bypasses.get(tab.cookieStoreId)
    if (!forklib.bypassLive(b, containerOf(tab.cookieStoreId), Date.now())) return
    const gone = () => null
    browser.browserAction.setBadgeText({ text: 'IP!', tabId: tab.id }).catch(gone)
    browser.browserAction.setBadgeBackgroundColor({ color: '#ff5400', tabId: tab.id }).catch(gone)
    browser.browserAction.setTitle({
      title: `UNGESCHÜTZT — „${nameOf(tab.cookieStoreId)}“ surft ohne Proxy über deine echte Verbindung (${b && b.until !== null ? 'bis ' + clock(b.until) : 'bis der Proxy wieder antwortet'})`,
      tabId: tab.id
    }).catch(gone)
  })
})()
