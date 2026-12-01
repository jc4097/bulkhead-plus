'use strict'
// Bulkhead Plus: management page for failover lists. DOM building only.

/* global forkRpc */

;(() => {
  const MAX = 5
  const IDS = [['firefox-default', 'Kein Container'], ['firefox-private', 'Private Fenster']]
  const cardsEl = /** @type {HTMLElement} */ (document.getElementById('cards'))

  /** @type {Map<string, any>} */
  const cards = new Map() // id -> { id, name, el, items, dirty, error, saved, confirm, mode }
  /** @type {any[]} */
  let relays = []
  let appState = /** @type {any} */ ({ containers: {} })
  let snap = /** @type {any} */ ({ failover: {} })

  /** @param {string} tag @param {string} [cls] @param {string} [text] */
  function el (tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }
  /** @param {string} label @param {() => void} fn @param {string} [cls] */
  function btn (label, fn, cls) {
    const b = /** @type {HTMLButtonElement} */ (el('button', cls, label))
    b.type = 'button'
    b.addEventListener('click', fn)
    return b
  }
  /** @param {string} placeholder */
  function input (placeholder) {
    const i = /** @type {HTMLInputElement} */ (el('input'))
    i.type = 'text'
    i.placeholder = placeholder
    i.setAttribute('aria-label', placeholder)
    i.autocomplete = 'off'
    i.spellcheck = false
    return i
  }

  // same rule as forklib.sameExit, which is not loaded in this page
  const sameEntry = (/** @type {any} */ a, /** @type {any} */ b) => !!a && !!b && a.ip === b.ip && a.port === b.port && a.socksHost === b.socksHost && a.host === b.host
  const relayByHost = (/** @type {string} */ h) => relays.find(r => r.host === h)

  /** @param {any} item */
  function describe (item) {
    if (item.entry) {
      const e = item.entry
      return { host: e.host, place: [e.city, e.country].filter(Boolean).join(', '), addr: `${e.ip}:${e.port}` }
    }
    if (item.relay) {
      const r = relayByHost(item.relay)
      return { host: item.relay, place: r ? [r.city, r.country].filter(Boolean).join(', ') : '', addr: 'wird beim Speichern aufgelöst' }
    }
    return { host: item.socksHost, place: '', addr: `${item.ip}:${item.port || 1080}` }
  }

  /** @param {any} item */
  const toInput = item => item.entry
    ? { socksHost: item.entry.socksHost, ip: item.entry.ip, port: item.entry.port }
    : item.relay ? { relay: item.relay } : { socksHost: item.socksHost, ip: item.ip }

  /** @param {any} card */
  function needsConfirm (card) {
    const cur = appState.containers[card.id]
    if (!cur) return 'Dem Container wird Eintrag 1 zugewiesen.'
    const inList = card.items.some((/** @type {any} */ it) => it.entry ? sameEntry(it.entry, cur) : it.relay === cur.host)
    return inList ? '' : 'Der aktive Server wird auf Eintrag 1 umgestellt.'
  }

  function touch (/** @type {any} */ card) {
    card.dirty = true
    card.saved = false
    card.confirm = false
    render(card)
  }

  /** @param {any} card */
  async function save (card) {
    card.error = ''
    try {
      const res = await forkRpc('failoverSet', { cookieStoreId: card.id, entries: card.items.map(toInput) })
      card.items = res.chain.map((/** @type {any} */ entry) => ({ entry }))
      card.dirty = false
      card.saved = true
    } catch (e) {
      card.error = e instanceof Error ? e.message : String(e)
    }
    card.confirm = false
    card.sig = ''
    render(card)
    refresh()
  }

  /** @param {any} card */
  async function clear (card) {
    card.error = ''
    try {
      await forkRpc('failoverClear', { cookieStoreId: card.id })
      card.items = []
      card.dirty = false
      card.saved = true
    } catch (e) {
      card.error = e instanceof Error ? e.message : String(e)
    }
    card.sig = ''
    render(card)
    refresh()
  }

  /** @param {any} card */
  function addRow (card) {
    const box = el('div', 'fo-add')
    const full = card.items.length >= MAX
    const tabs = el('div', 'row wrap')
    for (const [mode, label] of [['list', 'Aus der Serverliste'], ['manual', 'Von Hand']]) {
      const b = btn(label, () => { card.mode = mode; render(card) }, 'chip')
      b.setAttribute('aria-pressed', String(card.mode === mode))
      tabs.append(b)
    }
    box.append(tabs)
    if (full) {
      box.append(el('div', 'sub', `Mehr als ${MAX} Einträge sind nicht möglich.`))
      return box
    }
    if (card.mode === 'manual') {
      const name = input('SOCKS-Name (z. B. de-dus-wg-socks5-101)')
      const ip = input('IP-Adresse (10.x.x.x)')
      name.className = 'grow'
      const r = el('div', 'row wrap')
      r.append(name, ip, btn('Hinzufügen', () => {
        const socksHost = name.value.trim()
        if (!socksHost || !ip.value.trim()) return
        card.items.push({ socksHost, ip: ip.value.trim() })
        touch(card)
      }))
      box.append(r, el('div', 'sub', 'Notlösung, falls sich der Name nicht auflösen lässt. Bei verbundener Mullvad-App im Terminal: dig +short de-dus-wg-socks5-101.relays.mullvad.net'))
    } else {
      const filter = input('Filter, z. B. de-dus oder Düsseldorf')
      filter.className = 'grow'
      const sel = /** @type {HTMLSelectElement} */ (el('select'))
      sel.setAttribute('aria-label', 'Server')
      const fill = () => {
        const q = filter.value.trim().toLowerCase()
        sel.replaceChildren()
        const hits = relays.filter(x => x.active && `${x.host} ${x.city} ${x.country}`.toLowerCase().includes(q)).slice(0, 200)
        for (const x of hits) {
          const o = el('option', '', `${x.host} — ${x.city}, ${x.country}`)
          o.setAttribute('value', x.host)
          sel.append(o)
        }
      }
      filter.addEventListener('input', fill)
      fill()
      const r1 = el('div', 'row wrap')
      r1.append(filter)
      const r2 = el('div', 'row wrap')
      r2.append(sel, btn('Hinzufügen', () => {
        if (!sel.value) return
        if (card.items.some((/** @type {any} */ it) => describe(it).host === sel.value)) return
        card.items.push({ relay: sel.value })
        touch(card)
      }))
      box.append(r1, r2)
      if (!relays.length) box.append(el('div', 'sub', 'Die Serverliste ist nicht verfügbar. Nutze „Von Hand“.'))
    }
    return box
  }

  /** @param {any} card */
  function render (card) {
    const root = card.el
    root.replaceChildren()
    const info = appState.containers[card.id]
    const head = el('div', 'fo-head')
    head.append(el('h3', '', card.name))
    if (info) {
      head.append(el('span', `pill ${info.health || 'unknown'}`, info.health || 'unknown'))
      head.append(el('span', 'sub', `aktuell: ${info.host}${info.city ? `, ${info.city}` : ''}`))
    } else {
      head.append(el('span', 'sub', 'kein Proxy zugewiesen'))
    }
    root.append(head)

    const list = el('ol', 'fo-list')
    const activeIdx = (snap.failover[card.id] || {}).index
    card.items.forEach((/** @type {any} */ item, /** @type {number} */ i) => {
      const d = describe(item)
      const li = el('li', `fo-item${!card.dirty && i === activeIdx ? ' active' : ''}`)
      li.append(el('span', 'fo-pos', String(i + 1)))
      const text = el('div', 'grow')
      text.append(el('div', '', `${d.host}${d.place ? ` — ${d.place}` : ''}${i === 0 ? ' (Hauptproxy)' : ''}`), el('div', 'sub mono', d.addr))
      li.append(text)
      const up = btn('↑', () => { card.items.splice(i - 1, 0, card.items.splice(i, 1)[0]); touch(card) }, 'iconbtn')
      up.disabled = i === 0
      up.title = 'Nach oben'
      up.setAttribute('aria-label', `${d.host} nach oben`)
      const down = btn('↓', () => { card.items.splice(i + 1, 0, card.items.splice(i, 1)[0]); touch(card) }, 'iconbtn')
      down.disabled = i === card.items.length - 1
      down.title = 'Nach unten'
      down.setAttribute('aria-label', `${d.host} nach unten`)
      li.append(up, down, btn('Entfernen', () => { card.items.splice(i, 1); touch(card) }, 'quiet'))
      list.append(li)
    })
    if (!card.items.length) list.append(el('li', 'sub', 'Noch keine Ausweich-Proxys.'))
    root.append(list, addRow(card))

    if (card.error) {
      const err = el('div', 'banner danger', card.error)
      err.setAttribute('role', 'alert')
      root.append(err)
    }
    const warn = card.confirm ? needsConfirm(card) : ''
    if (warn) {
      const b = el('div', 'banner warn')
      b.append(el('p', '', warn))
      const r = el('div', 'row')
      r.append(btn('Trotzdem speichern', () => save(card), 'primary'), btn('Abbrechen', () => { card.confirm = false; render(card) }, 'quiet'))
      b.append(r)
      root.append(b)
    }
    const actions = el('div', 'fo-actions')
    const saveBtn = btn('Speichern', () => {
      if (!card.items.length) { card.error = 'Die Liste ist leer. Zum Entfernen nutze „Liste löschen“.'; render(card); return }
      if (needsConfirm(card)) { card.confirm = true; card.error = ''; render(card) } else save(card)
    }, 'primary')
    saveBtn.disabled = !card.dirty
    actions.append(saveBtn)
    const hasStored = !!snap.failover[card.id]
    const delBtn = btn('Liste löschen', () => clear(card), 'quiet')
    delBtn.disabled = !hasStored
    actions.append(delBtn)
    if (card.saved) {
      const note = el('span', 'ok-note', 'Gespeichert.')
      note.setAttribute('role', 'status')
      actions.append(note)
    }
    root.append(actions)
  }

  async function refresh () {
    try {
      const [st, sn] = await Promise.all([browser.runtime.sendMessage({ cmd: 'getState' }), forkRpc('state')])
      appState = st
      snap = sn
    } catch {
      return
    }
    for (const card of cards.values()) {
      if (card.dirty || card.confirm) continue
      const fo = snap.failover[card.id] || {}
      const stored = fo.chain || []
      const info = appState.containers[card.id]
      // Redraw only when something shown has changed, and never while the
      // user is typing in this card: a redraw rebuilds the inputs and would
      // throw away what was typed.
      const sig = JSON.stringify([stored, fo.index, info && [info.health, info.host, info.city], !!snap.failover[card.id]])
      if (sig === card.sig) continue
      const typing = card.el.contains(document.activeElement) ||
        [...card.el.querySelectorAll('input')].some(i => /** @type {HTMLInputElement} */ (i).value !== '')
      if (typing) continue
      card.sig = sig
      card.items = stored.map((/** @type {any} */ entry) => ({ entry }))
      render(card)
    }
  }

  async function init () {
    let sn
    try {
      sn = await forkRpc('state')
    } catch (e) {
      sn = { ok: false, missing: [String(e instanceof Error ? e.message : e)] }
    }
    if (sn.ok === false) {
      const d = /** @type {HTMLElement} */ (document.getElementById('disabled'))
      d.hidden = false
      d.textContent = `Bulkhead Plus ist deaktiviert (inkompatible Bulkhead-Version: ${(sn.missing || []).join(', ')})`
      ;/** @type {HTMLElement} */ (document.getElementById('intro')).hidden = true
      return
    }
    if (!sn.features || sn.features.failover !== true) {
      const d = /** @type {HTMLElement} */ (document.getElementById('disabled'))
      d.hidden = false
      d.textContent = 'Ausweich-Proxys sind nicht aktiviert. Schalte sie in den Bulkhead-Einstellungen unter „Bulkhead Plus“ ein und lade diese Seite neu.'
      ;/** @type {HTMLElement} */ (document.getElementById('intro')).hidden = true
      return
    }
    const contexts = [...IDS]
    try {
      for (const c of await browser.contextualIdentities.query({})) contexts.push([c.cookieStoreId, c.name])
    } catch {
      // no containers available
    }
    try {
      relays = (await browser.runtime.sendMessage({ cmd: 'getRelays' })).relays || []
    } catch {
      relays = []
    }
    for (const [id, name] of contexts) {
      const card = { id, name, el: el('section', 'card'), items: [], dirty: false, error: '', saved: false, confirm: false, mode: 'list', sig: '' }
      cards.set(id, card)
      cardsEl.append(card.el)
    }
    await refresh()
    setInterval(refresh, 5000)
  }

  init()
})()
