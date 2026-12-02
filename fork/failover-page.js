'use strict'
// Bulkhead Plus: management page for failover lists. DOM building only.

/* global forkRpc, forki18n */

;(() => {
  const MAX = 5
  const t = forki18n.t
  // the two built-in contexts are named in the current language when drawn
  const IDS = ['firefox-default', 'firefox-private']
  const ctxName = (/** @type {string} */ id) => id === 'firefox-private' ? t('ctx.private') : t('ctx.default')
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
      return { host: item.relay, place: r ? [r.city, r.country].filter(Boolean).join(', ') : '', addr: t('fp.resolveLater') }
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
    if (!cur) return t('fp.confirm.none')
    const inList = card.items.some((/** @type {any} */ it) => it.entry ? sameEntry(it.entry, cur) : it.relay === cur.host)
    return inList ? '' : t('fp.confirm.switch')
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
    for (const [mode, label] of [['list', t('fp.tab.list')], ['manual', t('fp.tab.manual')]]) {
      const b = btn(label, () => { card.mode = mode; render(card) }, 'chip')
      b.setAttribute('aria-pressed', String(card.mode === mode))
      tabs.append(b)
    }
    box.append(tabs)
    if (full) {
      box.append(el('div', 'sub', t('fp.full', { max: MAX })))
      return box
    }
    if (card.mode === 'manual') {
      const name = input(t('fp.ph.socks'))
      const ip = input(t('fp.ph.ip'))
      name.className = 'grow'
      const r = el('div', 'row wrap')
      r.append(name, ip, btn(t('fp.add'), () => {
        const socksHost = name.value.trim()
        if (!socksHost || !ip.value.trim()) return
        card.items.push({ socksHost, ip: ip.value.trim() })
        touch(card)
      }))
      box.append(r, el('div', 'sub', t('fp.manualHint')))
    } else {
      const filter = input(t('fp.ph.filter'))
      filter.className = 'grow'
      const sel = /** @type {HTMLSelectElement} */ (el('select'))
      sel.setAttribute('aria-label', t('fp.server'))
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
      r2.append(sel, btn(t('fp.add'), () => {
        if (!sel.value) return
        if (card.items.some((/** @type {any} */ it) => describe(it).host === sel.value)) return
        card.items.push({ relay: sel.value })
        touch(card)
      }))
      box.append(r1, r2)
      if (!relays.length) box.append(el('div', 'sub', t('fp.noRelays')))
    }
    return box
  }

  /** @param {any} card */
  function render (card) {
    const root = card.el
    root.replaceChildren()
    const info = appState.containers[card.id]
    const head = el('div', 'fo-head')
    head.append(el('h3', '', card.builtin ? ctxName(card.id) : card.name))
    if (info) {
      const hk = `health.${info.health || 'unknown'}`
      head.append(el('span', `pill ${info.health || 'unknown'}`, t(hk) === hk ? String(info.health) : t(hk)))
      head.append(el('span', 'sub', t('fp.current', { host: `${info.host}${info.city ? `, ${info.city}` : ''}` })))
    } else {
      head.append(el('span', 'sub', t('fp.noProxy')))
    }
    root.append(head)

    const list = el('ol', 'fo-list')
    const activeIdx = (snap.failover[card.id] || {}).index
    card.items.forEach((/** @type {any} */ item, /** @type {number} */ i) => {
      const d = describe(item)
      const li = el('li', `fo-item${!card.dirty && i === activeIdx ? ' active' : ''}`)
      li.append(el('span', 'fo-pos', String(i + 1)))
      const text = el('div', 'grow')
      text.append(el('div', '', `${d.host}${d.place ? ` — ${d.place}` : ''}${i === 0 ? t('fp.main') : ''}`), el('div', 'sub mono', d.addr))
      li.append(text)
      const up = btn('↑', () => { card.items.splice(i - 1, 0, card.items.splice(i, 1)[0]); touch(card) }, 'iconbtn')
      up.disabled = i === 0
      up.title = t('fp.up')
      up.setAttribute('aria-label', t('fp.upOf', { host: d.host }))
      const down = btn('↓', () => { card.items.splice(i + 1, 0, card.items.splice(i, 1)[0]); touch(card) }, 'iconbtn')
      down.disabled = i === card.items.length - 1
      down.title = t('fp.down')
      down.setAttribute('aria-label', t('fp.downOf', { host: d.host }))
      li.append(up, down, btn(t('fp.remove'), () => { card.items.splice(i, 1); touch(card) }, 'quiet'))
      list.append(li)
    })
    if (!card.items.length) list.append(el('li', 'sub', t('fp.none')))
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
      r.append(btn(t('fp.saveAnyway'), () => save(card), 'primary'), btn(t('fp.cancel'), () => { card.confirm = false; render(card) }, 'quiet'))
      b.append(r)
      root.append(b)
    }
    const actions = el('div', 'fo-actions')
    const saveBtn = btn(t('fp.save'), () => {
      if (!card.items.length) { card.error = t('fp.empty'); render(card); return }
      if (needsConfirm(card)) { card.confirm = true; card.error = ''; render(card) } else save(card)
    }, 'primary')
    saveBtn.disabled = !card.dirty
    actions.append(saveBtn)
    const hasStored = !!snap.failover[card.id]
    const delBtn = btn(t('fp.clear'), () => clear(card), 'quiet')
    delBtn.disabled = !hasStored
    actions.append(delBtn)
    if (card.saved) {
      const note = el('span', 'ok-note', t('fp.saved'))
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

  /** what to redo when the language changes */
  let redo = () => {}
  forki18n.onChange(() => redo())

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
      redo = () => { d.textContent = t('off.short', { missing: (sn.missing || []).join(', ') }) }
      redo()
      ;/** @type {HTMLElement} */ (document.getElementById('intro')).hidden = true
      return
    }
    if (!sn.features || sn.features.failover !== true) {
      const d = /** @type {HTMLElement} */ (document.getElementById('disabled'))
      d.hidden = false
      redo = () => { d.textContent = t('fp.disabled') }
      redo()
      ;/** @type {HTMLElement} */ (document.getElementById('intro')).hidden = true
      return
    }
    /** @type {Array<[string, string, boolean]>} */
    const contexts = IDS.map(id => [id, ctxName(id), true])
    try {
      for (const c of await browser.contextualIdentities.query({})) contexts.push([c.cookieStoreId, c.name, false])
    } catch {
      // no containers available
    }
    try {
      relays = (await browser.runtime.sendMessage({ cmd: 'getRelays' })).relays || []
    } catch {
      relays = []
    }
    for (const [id, name, builtin] of contexts) {
      const card = { id, name, builtin, el: el('section', 'card'), items: [], dirty: false, error: '', saved: false, confirm: false, mode: 'list', sig: '' }
      cards.set(id, card)
      cardsEl.append(card.el)
    }
    await refresh()
    setInterval(refresh, 5000)
    // redraw in the new language (what the user typed or has not saved stays)
    redo = () => { for (const card of cards.values()) render(card) }
  }

  init()
})()
