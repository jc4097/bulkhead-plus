'use strict'
// Bulkhead Plus, function B: proxy failover. Background side.
//
// Every container keeps one ordered list of Mullvad proxies (storage key
// `forkFailover`). A failover is nothing but writing the next list entry into
// upstream's `containers[id]`; upstream then blocks the container, probes the
// new proxy and verifies its exit before it lets anything through. Which entry
// comes next is decided only by forklib.nextFailover. The engine never deletes
// or empties `containers[id]`, and never writes anything that is not a
// validated chain entry.

/* global fork, forklib, state, names, serialize, relaylib, refreshRelays, usableProxy, log, probe, PROBE_URL */

;(() => {
  if (!fork.ok) return
  const KEY = 'forkFailover'
  const DNS_HINT = 'Ist die Mullvad-App verbunden und DNS-über-HTTPS abgeschaltet? Notlösung: IP-Adresse von Hand eintragen.'

  /** @type {Record<string, any[]>} */
  let chains = {}
  /** @type {Map<string, ReturnType<typeof forklib.newEpisode>>} */
  const episodes = new Map()

  const nameOf = (/** @type {string} */ id) => names.get(id) || (id === 'firefox-default' ? 'Kein Container' : id === 'firefox-private' ? 'Private Fenster' : id)
  const valid = (/** @type {any} */ e) => forklib.validChainEntry(e, relaylib.isTunnelAddress, usableProxy)
  const own = (/** @type {any} */ o, /** @type {string} */ k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)
  const assignable = (/** @type {unknown} */ id) => id === 'firefox-default' || id === 'firefox-private' || (typeof id === 'string' && id.startsWith('firefox-container-'))
  /** @type {Map<string, any>} */
  const wake = new Map()
  const unwake = (/** @type {string} */ id) => { clearTimeout(wake.get(id)); wake.delete(id) }
  const forget = (/** @type {string} */ id) => { episodes.delete(id); unwake(id) }

  /** Must run inside serialize. */
  async function readStore () {
    const s = await browser.storage.local.get(['containers', KEY])
    const containers = s.containers && typeof s.containers === 'object' ? s.containers : {}
    const stored = s[KEY] && typeof s[KEY] === 'object' && !Array.isArray(s[KEY]) ? s[KEY] : {}
    return { containers, stored }
  }

  async function load () {
    try {
      const s = await browser.storage.local.get(KEY)
      chains = s[KEY] && typeof s[KEY] === 'object' ? s[KEY] : {}
    } catch (e) {
      log('[bulkhead+] could not load failover lists:', String(e))
    }
  }

  // The only function that writes `containers` for an automatic switch.
  /**
   * @param {string} id @param {number} idx index into the chain @param {any} from entry the decision was based on
   * @param {any} to chain[idx] as seen by the decision
   */
  function switchTo (id, idx, from, to) {
    return serialize(async () => {
      if (!fork.features.failover) return false // switched off while this was queued
      const { containers, stored } = await readStore()
      const chain = stored[id]
      const cur = own(containers, id) ? containers[id] : undefined
      if (!Array.isArray(chain) || !cur) return false // unassigned meanwhile: never resurrect
      if (!forklib.sameExit(cur, from) || forklib.chainIndex(chain, cur) < 0) return false // user changed it
      if (!chain[idx] || !forklib.sameExit(chain[idx], to)) return false
      const entry = forklib.cleanEntry(chain[idx])
      if (!valid(entry)) return false
      containers[id] = entry
      await browser.storage.local.set({ containers })
      return true
    })
  }

  // Explicit "back to entry 1" from the popup. Same guard, except that the
  // container only has to still be assigned.
  /** @param {string} id */
  function writeFirst (id) {
    return serialize(async () => {
      const { containers, stored } = await readStore()
      const chain = stored[id]
      const cur = own(containers, id) ? containers[id] : undefined
      if (!Array.isArray(chain) || !chain.length || !cur) return false
      if (forklib.chainIndex(chain, cur) === 0) return false
      const entry = forklib.cleanEntry(chain[0])
      if (!valid(entry)) return false
      containers[id] = entry
      await browser.storage.local.set({ containers })
      return true
    })
  }

  // ---- decisions -----------------------------------------------------------

  const needOn = () => { if (!fork.features.failover) throw new Error('Ausweich-Proxys sind in den Einstellungen nicht aktiviert.') }
  // switched off in the settings: nothing pending survives, lists stay stored
  fork.onFeatures(() => {
    if (fork.features.failover) return
    for (const id of [...wake.keys()]) unwake(id)
    episodes.clear()
  })

  fork.onHealth((id, health) => {
    if (!fork.features.failover) return
    const chain = chains[id]
    const c = own(state.containers, id) ? state.containers[id] : undefined
    if (!Array.isArray(chain) || chain.length < 2 || !c) return
    const current = forklib.chainIndex(chain, c)
    const r = forklib.nextFailover(episodes.get(id) || forklib.newEpisode(), chain.length, current, health, Date.now())
    episodes.set(id, r.ep)
    // A dead proxy that stays dead produces no further health report, and
    // without one nothing would ever switch. So ask upstream for a fresh
    // check when the next decision is due; its verdict comes back through
    // this listener. Only a check, never a write.
    unwake(id)
    if ((health === 'down' || health === 'misrouted') && r.switchTo === null) {
      const ms = forklib.nextCheckIn(r.ep, Date.now())
      if (ms !== null) wake.set(id, setTimeout(() => { wake.delete(id); probe(id) }, ms))
    }
    const name = nameOf(id)
    if (r.recovered) {
      fork.notify(`failover-${id}`, 'Proxy gewechselt',
        `„${name}“ läuft jetzt über ${c.host} (${c.city}). Neue Ausgangs-IP: ${c.exitIp || 'unbekannt'}. Eingeloggte Seiten sehen einen anderen Standort.`)
    }
    if (r.exhausted) {
      fork.notify(`failover-${id}`, 'Alle Proxys nicht erreichbar',
        `„${name}“ bleibt gesperrt. Keiner der ${chain.length} hinterlegten Proxys antwortet. Ist die Mullvad-App verbunden?`)
    }
    if (r.switchTo !== null) {
      const from = chain[current]
      const to = chain[r.switchTo]
      switchTo(id, r.switchTo, from, to).then(done => {
        if (done) {
          log(`[bulkhead+] ${id}: failover ${from.host} -> ${to.host}`)
        } else {
          log(`[bulkhead+] ${id}: failover to ${to.host} skipped, assignment changed`)
        }
      }).catch(e => log('[bulkhead+] failover write failed:', String(e)))
    }
  })

  // ---- reconcile with what the user does in upstream's UI ------------------

  // Drops lists of containers that are no longer assigned; follows a server
  // the user picked in upstream's UI by replacing entry 1 (only if it is a
  // valid chain entry, otherwise the list goes). Writes only `forkFailover`.
  function reconcile () {
    return serialize(async () => {
      const { containers, stored } = await readStore()
      let changed = false
      for (const id of Object.keys(stored)) {
        const chain = stored[id]
        const cur = own(containers, id) ? containers[id] : undefined
        if (!Array.isArray(chain) || !chain.length || !cur) {
          delete stored[id]
          changed = true
        } else if (forklib.chainIndex(chain, cur) < 0) {
          if (valid(cur)) chain[0] = forklib.cleanEntry(cur)
          else delete stored[id]
          changed = true
          forget(id) // a server the user just picked gets its own full wait
        }
      }
      if (changed) await browser.storage.local.set({ [KEY]: stored })
      chains = stored
      for (const id of [...episodes.keys()]) if (!own(chains, id)) forget(id)
    }).catch(e => log('[bulkhead+] failover reconcile failed:', String(e)))
  }

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes[KEY]) chains = changes[KEY].newValue && typeof changes[KEY].newValue === 'object' ? changes[KEY].newValue : {}
    if (changes.containers) reconcile()
  })

  // ---- list editing ---------------------------------------------------------

  /** @param {any} input @param {number} n @param {any[]} known */
  async function resolveEntry (input, n, known) {
    const label = `Eintrag ${n}`
    if (!input || typeof input !== 'object') throw new Error(`${label}: ungültige Angabe.`)
    /** @type {any} */
    let entry
    if (typeof input.relay === 'string') {
      const host = input.relay.trim()
      const hit = known.find(e => e && e.host === host)
      if (hit) {
        entry = forklib.cleanEntry(hit)
      } else {
        let memo
        try {
          memo = await refreshRelays(false)
        } catch (e) {
          throw new Error(`${label}: Die Serverliste konnte nicht geladen werden (${e instanceof Error ? e.message : String(e)}).`)
        }
        const relay = relaylib.findRelay(memo.relays, host)
        if (!relay || relay.active === false) throw new Error(`${label}: Server ${host} ist unbekannt oder offline.`)
        let addresses = []
        try {
          addresses = (await browser.dns.resolve(relay.socksName, ['disable_trr', 'bypass_cache'])).addresses || []
        } catch {
          throw new Error(`${label}: ${host} konnte nicht aufgelöst werden. ${DNS_HINT}`)
        }
        const ip = addresses.find((/** @type {string} */ a) => relaylib.isTunnelAddress(a))
        if (!ip) throw new Error(`${label}: ${host} konnte nicht aufgelöst werden. ${DNS_HINT}`)
        entry = { ip, port: relay.socksPort, host: relay.host, socksHost: relay.socksHost, city: relay.city, country: relay.country, cc: relay.cc }
      }
    } else if (typeof input.socksHost === 'string') {
      const socksHost = input.socksHost.trim().toLowerCase().replace(/\.relays\.mullvad\.net$/, '')
      const ip = typeof input.ip === 'string' ? input.ip.trim() : ''
      const port = input.port === undefined || input.port === '' ? 1080 : Number(input.port)
      if (!/^[a-z0-9-]{3,63}$/.test(socksHost)) throw new Error(`${label}: „${input.socksHost}“ ist kein gültiger SOCKS-Name.`)
      if (!relaylib.isTunnelAddress(ip)) throw new Error(`${label}: ${ip || 'Keine IP-Adresse'} ist keine Mullvad-Tunneladresse (10.64.0.0–10.127.255.255).`)
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${label}: Ungültiger Port.`)
      let relay
      try {
        relay = (await refreshRelays(false)).relays.find((/** @type {any} */ r) => r.socksHost === socksHost)
        if (!relay) throw new Error(`${label}: Der Server ${socksHost} steht nicht in der Mullvad-Serverliste.`)
      } catch (e) {
        if (e instanceof Error && e.message.startsWith(label)) throw e
        relay = undefined // list unavailable: fall back
      }
      entry = relay
        ? { ip, port, host: relay.host, socksHost, city: relay.city, country: relay.country, cc: relay.cc }
        : { ip, port, host: socksHost.replace('-socks5', ''), socksHost, city: '', country: '', cc: '' }
    } else {
      throw new Error(`${label}: ungültige Angabe.`)
    }
    entry = forklib.cleanEntry(entry)
    if (!relaylib.isTunnelAddress(entry.ip)) throw new Error(`${label}: ${entry.ip} ist keine Mullvad-Tunneladresse (10.64.0.0–10.127.255.255).`)
    if (!valid(entry)) throw new Error(`${label}: Dieser Proxy ist nicht zulässig.`)
    return entry
  }

  fork.setChainProvider(id => own(chains, id) && Array.isArray(chains[id]) ? chains[id] : [])

  fork.handle('failoverSet', async (/** @type {any} */ args) => {
    needOn()
    const id = args.cookieStoreId
    if (!assignable(id)) throw new Error('Unbekannter Container.')
    const inputs = args.entries
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > forklib.CHAIN_MAX) {
      throw new Error(`Die Liste braucht 1 bis ${forklib.CHAIN_MAX} Einträge.`)
    }
    const known = [...(Array.isArray(chains[id]) ? chains[id] : []), ...(own(state.containers, id) ? [state.containers[id]] : [])]
    /** @type {any[]} */
    const chain = []
    for (let i = 0; i < inputs.length; i++) {
      const entry = await resolveEntry(inputs[i], i + 1, known)
      if (chain.some(e => forklib.sameExit(e, entry))) throw new Error(`Eintrag ${i + 1}: ${entry.host} steht schon in der Liste.`)
      chain.push(entry)
    }
    await serialize(async () => {
      const { containers, stored } = await readStore()
      const clean = chain.map(forklib.cleanEntry)
      if (!clean.every(valid)) throw new Error('Die Liste enthält einen unzulässigen Proxy.')
      stored[id] = clean
      const cur = own(containers, id) ? containers[id] : undefined
      if (!cur || forklib.chainIndex(clean, cur) < 0) {
        // explicit user save: the container is managed from entry 1 on
        containers[id] = forklib.cleanEntry(clean[0])
        await browser.storage.local.set({ containers, [KEY]: stored })
      } else {
        await browser.storage.local.set({ [KEY]: stored })
      }
      chains = stored
    })
    forget(id)
    return { chain: chains[id] }
  })

  fork.handle('failoverClear', async (/** @type {any} */ args) => {
    const id = args.cookieStoreId
    if (!assignable(id)) throw new Error('Unbekannter Container.')
    await serialize(async () => {
      const { stored } = await readStore()
      delete stored[id]
      await browser.storage.local.set({ [KEY]: stored })
      chains = stored
    })
    forget(id)
    return {}
  })

  fork.handle('failoverFirst', async (/** @type {any} */ args) => {
    needOn()
    const id = args.cookieStoreId
    if (!assignable(id)) throw new Error('Unbekannter Container.')
    if (await writeFirst(id)) forget(id)
    return {}
  })

  // The user's "switch now" from the blocked page or the popup. Goes through
  // the same guarded write as an automatic switch.
  fork.handle('failoverNext', async (/** @type {any} */ args) => {
    needOn()
    const id = args.cookieStoreId
    if (!assignable(id)) throw new Error('Unbekannter Container.')
    const chain = chains[id]
    const c = own(state.containers, id) ? state.containers[id] : undefined
    if (!Array.isArray(chain) || chain.length < 2 || !c) throw new Error('Für diesen Container ist kein Ausweich-Proxy hinterlegt.')
    const current = forklib.chainIndex(chain, c)
    const r = forklib.manualNext(episodes.get(id) || forklib.newEpisode(), chain.length, current, Date.now())
    if (r.switchTo === null) throw new Error('Der aktive Server steht nicht in der Liste der Ausweich-Proxys.')
    const from = chain[current]
    const to = chain[r.switchTo]
    if (!await switchTo(id, r.switchTo, from, to)) throw new Error('Der Wechsel war nicht möglich: Die Zuweisung hat sich geändert.')
    unwake(id)
    episodes.set(id, r.ep)
    log(`[bulkhead+] ${id}: failover by the user ${from.host} -> ${to.host}`)
    return { host: to.host }
  })

  // ---- "re-check": ask every entry at once, take the first that answers ----

  const CHECK_TIMEOUT_MS = 6000

  // Does this list entry answer, and as the server it claims to be? Routed
  // and gated in overlay.js by the token; it cannot travel anything else.
  /** @param {string} id @param {any} entry @returns {Promise<boolean>} */
  async function reachable (id, entry) {
    if (!valid(entry)) return false
    try {
      return await fork.withCheck(id, entry, async (token) => {
        const res = await fetch(`${PROBE_URL}?bkp_check=${token}`, {
          cache: 'no-store',
          credentials: 'omit',
          referrer: 'no-referrer',
          redirect: 'error',
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
        })
        if (!res.ok) return false
        const j = await res.json()
        return !!j && !!j.mullvad_exit_ip && j.mullvad_exit_ip_hostname === entry.socksHost
      })
    } catch {
      return false
    }
  }

  /** @type {Map<string, Promise<any>>} */
  const bestRunning = new Map()

  /** @param {string} id */
  async function best (id) {
    const chain = chains[id]
    const c = own(state.containers, id) ? state.containers[id] : undefined
    if (!Array.isArray(chain) || chain.length < 2 || !c) return { checked: 0 }
    const current = forklib.chainIndex(chain, c)
    if (current < 0) return { checked: 0 }
    const results = await Promise.all(chain.map(e => reachable(id, e)))
    const to = forklib.bestReachable(results)
    const answered = results.filter(Boolean).length
    if (to === null) return { checked: chain.length, answered, host: null, switched: false }
    if (to === current) return { checked: chain.length, answered, host: chain[to].host, switched: false }
    const from = chain[current]
    if (!await switchTo(id, to, from, chain[to])) return { checked: chain.length, answered, host: null, switched: false }
    unwake(id)
    episodes.set(id, { ...forklib.newEpisode(), from: current })
    log(`[bulkhead+] ${id}: re-check picked ${chain[to].host} (${answered} of ${chain.length} answered), was ${from.host}`)
    return { checked: chain.length, answered, host: chain[to].host, switched: true }
  }

  fork.handle('failoverBest', (/** @type {any} */ args) => {
    needOn()
    const id = args.cookieStoreId
    if (!assignable(id)) throw new Error('Unbekannter Container.')
    let p = bestRunning.get(id)
    if (!p) {
      p = best(id).finally(() => bestRunning.delete(id))
      bestRunning.set(id, p)
    }
    return p
  })

  fork.extendSnapshot(() => {
    /** @type {Record<string, unknown>} */
    const out = {}
    const now = Date.now()
    for (const [id, chain] of Object.entries(chains)) {
      if (!Array.isArray(chain)) continue
      // "exhausted" = every entry failed and the engine is resting right now
      const ep = episodes.get(id)
      out[id] = { chain, index: forklib.chainIndex(chain, own(state.containers, id) ? state.containers[id] : undefined), exhausted: !!ep && now < ep.restUntil }
    }
    // off: the pages see no lists, so they offer nothing
    return { failover: fork.features.failover ? out : {} }
  })

  load().then(reconcile)
})()
