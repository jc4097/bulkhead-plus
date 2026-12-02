'use strict'
// Bulkhead Plus in the popup: loud bypass rows with a countdown, the compact
// two-step "open without VPN" offer, and failover status. The background
// enforces every rule; this only asks.

/* global forkRpc, forki18n */

;(() => {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '../fork/fork.css'
  document.head.append(link)

  const t = forki18n.t

  /** @param {string} tag @param {string} [cls] @param {string} [text] */
  function el (tag, cls, text) {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (text !== undefined) e.textContent = text
    return e
  }
  /** @param {number} t */
  const clock = t => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  /** @param {number} ms */
  function mmss (ms) {
    const s = Math.max(0, Math.ceil(ms / 1000))
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }
  /** @param {string} id @param {Record<string, string>} [names] */
  function nameOf (id, names) {
    if (id === 'firefox-default') return t('ctx.default')
    if (id === 'firefox-private') return t('ctx.private')
    return (names && Object.hasOwn(names, id) && names[id]) || id
  }
  /** @param {any} o @param {string} k */
  const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k)) ? o[k] : undefined

  const panel = el('div')
  panel.id = 'fork-panel'
  const secOff = el('div')
  const secBypass = el('div', 'fork-bypass-list')
  const secOffer = el('div', 'fork-bypass')
  const secFail = el('div', 'fork-failover')
  const secErr = el('div')
  panel.append(secOff, secBypass, secOffer, secFail, secErr)
  const header = document.querySelector('body > header')
  if (header) header.after(panel)
  else document.body.prepend(panel)

  /** @type {string} */
  let cookieStoreId = 'firefox-default'
  /** @type {number | undefined} */
  let tabId
  /** @type {Array<{ span: HTMLElement, until: number }>} */
  let counters = []
  let offerKey = ''
  let busy = false

  /** @param {unknown} e */
  function showError (e) {
    secErr.textContent = ''
    if (e === null) return
    const p = el('p', 'sub fork-error', e instanceof Error ? e.message : String(e))
    p.setAttribute('role', 'alert')
    secErr.append(p)
  }

  /** @param {() => Promise<any>} fn */
  async function act (fn) {
    try {
      await fn()
      showError(null)
    } catch (e) {
      showError(e)
    }
    tick()
  }

  // true while a click on the offer is waiting for the proxy check; the
  // offer is not redrawn under the user's finger meanwhile
  let busyOffer = false

  function updateCounters () {
    const now = Date.now()
    for (const c of counters) c.span.textContent = mmss(c.until - now)
    if (counters.some(c => c.until <= now)) tick()
  }

  /** @param {string} id @param {string} name @param {number | null} until */
  function bypassRow (id, name, until) {
    const row = el('div', 'banner danger fork-active row')
    const text = el('span', 'grow')
    const span = el('span', 'fork-countdown')
    if (until === null) text.append(t('pop.bypass.open', { name }))
    else text.append(t('pop.bypass.pre', { name }), span, t('pop.bypass.post', { time: clock(until) }))
    const end = el('button', '', t('pop.end'))
    end.addEventListener('click', () => { end.disabled = true; act(() => forkRpc('bypassEnd', { cookieStoreId: id })) })
    row.append(text, end)
    if (until !== null) {
      counters.push({ span, until })
      span.textContent = mmss(until - Date.now())
    }
    return row
  }

  /** @param {boolean} down */
  function renderOffer (down) {
    secOffer.textContent = ''
    secOffer.append(el('p', 'fork-title', t('pop.offer.title')))
    secOffer.append(el('p', 'sub', down ? t('pop.offer.down') : t('pop.offer.check')))
    const row = el('div', 'row wrap fork-row')
    const select = /** @type {HTMLSelectElement} */ (el('select', 'fork-duration'))
    select.setAttribute('aria-label', t('dur.label'))
    {
      const o = /** @type {HTMLOptionElement} */ (el('option', '', t('dur.none')))
      o.value = '0'
      o.selected = true
      select.append(o)
    }
    for (const m of [15, 30, 60]) {
      const o = /** @type {HTMLOptionElement} */ (el('option', '', t('dur.min', { n: m })))
      o.value = String(m)
      select.append(o)
    }
    const label = down ? t('pop.go.down') : t('pop.go.check')
    const go = /** @type {HTMLButtonElement} */ (el('button', down ? 'primary' : '', label))
    row.append(select, go)
    secOffer.append(row)
    const id = cookieStoreId
    const tid = tabId
    go.addEventListener('click', async () => {
      if (go.disabled) return
      go.disabled = true
      select.disabled = true
      go.textContent = t('pop.checking')
      busyOffer = true
      try {
        await forkRpc('bypassStart', { cookieStoreId: id, minutes: Number(select.value) })
        showError(null)
        if (tid !== undefined) browser.tabs.reload(tid).catch(() => null)
      } catch (e) {
        showError(e)
      }
      busyOffer = false
      offerKey = ''
      tick()
    })
  }

  /** @param {any} fs @param {any} st */
  function render (fs, st) {
    counters = []
    if (fs.ok === false) {
      secBypass.textContent = ''
      secFail.textContent = ''
      secOffer.textContent = ''
      offerKey = ''
      secOff.textContent = ''
      const missing = Array.isArray(fs.missing) ? fs.missing.join(', ') : ''
      secOff.append(el('p', 'sub', t('off.long', { missing })))
      return
    }
    secOff.textContent = ''
    const names = st && st.names
    const now = Date.now()

    // 2. every active bypass
    secBypass.textContent = ''
    const active = new Set()
    for (const id of Object.keys(fs.bypass || {})) {
      const b = fs.bypass[id]
      if (!b || !(b.unlimited === true || b.until > now)) continue
      active.add(id)
      secBypass.append(bypassRow(id, nameOf(id, names), b.until))
    }

    // 3. the offer
    const c = own(st && st.containers, cookieStoreId)
    // down: plain offer. up/unknown: the button checks the proxy first, so
    // nobody has to wait for a page load to time out. Never for a wrong exit.
    const on = fs.features || {}
    const mode = !c || on.bypass !== true || active.has(cookieStoreId) ? '' : c.health === 'down' ? 'down' : (c.health === 'up' || c.health === 'unknown') ? 'check' : ''
    const key = mode ? mode + ':' + cookieStoreId : ''
    if (key !== offerKey && !busyOffer) {
      offerKey = key
      secOffer.textContent = ''
      if (key) renderOffer(mode === 'down')
    }

    // 4. failover
    secFail.textContent = ''
    if (!c || on.failover !== true) return
    const f = own(fs.failover, cookieStoreId)
    if (f && Array.isArray(f.chain) && f.chain.length > 1) {
      const n = f.chain.length
      if (f.exhausted === true) {
        secFail.append(el('p', 'sub', t('pop.fo.exhausted')))
      } else if (f.index > 0) {
        const row = el('div', 'banner row')
        const host = f.chain[f.index] && f.chain[f.index].host
        row.append(el('span', 'grow', t('pop.fo.active', { pos: f.index + 1, n, host })))
        const back = el('button', '', t('pop.fo.back'))
        back.addEventListener('click', () => { back.disabled = true; act(() => forkRpc('failoverFirst', { cookieStoreId })) })
        row.append(back)
        secFail.append(row)
      } else {
        secFail.append(el('p', 'sub', t('pop.fo.count', { n: n - 1 })))
      }
    }
    const manage = el('button', 'quiet fork-link', t('pop.fo.manage'))
    manage.addEventListener('click', () => {
      browser.tabs.create({ url: browser.runtime.getURL('fork/failover.html') }).then(() => window.close(), showError)
    })
    secFail.append(manage)
  }

  async function tick () {
    if (busy) return
    busy = true
    try {
      const [fs, st] = await Promise.all([
        forkRpc('state'),
        browser.runtime.sendMessage({ cmd: 'getState' })
      ])
      render(fs, st)
    } catch (e) {
      showError(e)
    } finally {
      busy = false
    }
  }

  async function init () {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
      cookieStoreId = (tab && tab.cookieStoreId) || 'firefox-default'
      tabId = tab && tab.id
    } catch (e) {
      // keep the default
    }
    tick()
  }

  // a language change redraws everything the fork drew
  forki18n.onChange(() => { offerKey = ''; tick() })

  const poll = window.setInterval(tick, 3000)
  const clockTimer = window.setInterval(updateCounters, 1000)
  window.addEventListener('pagehide', () => { clearInterval(poll); clearInterval(clockTimer) })
  init()
})()
