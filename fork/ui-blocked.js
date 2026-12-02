'use strict'
// Bulkhead Plus on the blocked page: the two-step "open without VPN" offer
// (button, then an explicit confirmation), only while the container's proxy
// is down, and a loud notice while one is active. The background enforces every rule; this only asks.

/* global forkRpc, forki18n */

;(() => {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '../fork/fork.css'
  document.head.append(link)

  const q = new URLSearchParams(location.search)
  const container = q.get('container') || ''
  const url = q.get('url') || ''
  const safeTarget = /^https?:\/\//i.test(url) ? url : ''
  const actions = document.querySelector('.actions')
  if (!actions) return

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

  /** @param {string} id @param {Record<string, string>} [names] */
  function nameOf (id, names) {
    if (id === 'firefox-default') return t('ctx.default')
    if (id === 'firefox-private') return t('ctx.private')
    return (names && Object.hasOwn(names, id) && names[id]) || id
  }

  /** @type {HTMLElement | null} */
  let section = null
  let shownKey = ''
  let sub = /** @type {HTMLElement | null} */ (null)

  function ensureSection () {
    if (!section) {
      section = /** @type {HTMLElement} */ (el('section', 'fork-bypass'))
      ;(foSection || actions).after(section)
    }
    return section
  }
  function removeSection () {
    if (section) section.remove()
    section = null
  }

  /** @param {HTMLElement} box @param {string} text */
  function setError (box, text) {
    let e = box.querySelector('.fork-error')
    if (!e) {
      e = el('p', 'sub fork-error')
      e.setAttribute('role', 'alert')
      box.append(e)
    }
    e.textContent = text
  }

  /** @param {HTMLElement} box @param {boolean} down */
  function renderOffer (box, down) {
    box.textContent = ''
    box.append(el('h2', 'fork-title', t('bl.title')))
    box.append(el('p', 'fork-text', (down ? t('bl.down') : t('bl.check')) + t('bl.tail')))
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
    const go = /** @type {HTMLButtonElement} */ (el('button', 'primary', t('bl.go')))
    row.append(select, go)
    box.append(row)

    // Second step. "Abbrechen" takes the place the first button had, so a
    // double click (or a click a page lured there) cancels instead of
    // confirming; the confirming button sits next to it.
    const confirmRow = el('div', 'row wrap fork-row')
    confirmRow.hidden = true
    const question = el('p', 'fork-text', t('bl.question'))
    question.hidden = true
    const cancel = /** @type {HTMLButtonElement} */ (el('button', '', t('bl.cancel')))
    const yes = /** @type {HTMLButtonElement} */ (el('button', 'primary', t('bl.yes')))
    confirmRow.append(cancel, yes)
    box.append(question, confirmRow)

    const step = (/** @type {boolean} */ confirming) => {
      row.hidden = confirming
      question.hidden = !confirming
      confirmRow.hidden = !confirming
    }
    go.addEventListener('click', () => { step(true); cancel.focus() })
    cancel.addEventListener('click', () => { step(false); go.focus() })

    yes.addEventListener('click', async () => {
      if (yes.disabled) return
      yes.disabled = true
      cancel.disabled = true
      yes.textContent = t('bl.checking')
      try {
        await forkRpc('bypassStart', { cookieStoreId: container, minutes: Number(select.value) })
        if (safeTarget) location.replace(safeTarget)
        else {
          box.textContent = ''
          box.append(el('p', 'fork-text', t('bl.done')))
        }
      } catch (e) {
        yes.disabled = false
        cancel.disabled = false
        yes.textContent = t('bl.yes')
        step(false)
        setError(box, e instanceof Error ? e.message : String(e))
      }
    })
  }

  /** @param {HTMLElement} box @param {number | null} until */
  function renderActive (box, until) {
    box.textContent = ''
    box.append(el('div', 'banner danger fork-active', until === null ? t('bl.active.open') : t('bl.active.time', { time: clock(until) })))
    const row = el('div', 'row wrap fork-row')
    if (safeTarget) {
      const load = el('button', 'primary', t('bl.load'))
      load.addEventListener('click', () => location.replace(safeTarget))
      row.append(load)
    }
    const end = el('button', '', t('bl.end'))
    end.addEventListener('click', async () => {
      end.disabled = true
      try {
        await forkRpc('bypassEnd', { cookieStoreId: container })
        shownKey = ''
        tick()
      } catch (e) {
        end.disabled = false
        setError(box, e instanceof Error ? e.message : String(e))
      }
    })
    row.append(end)
    box.append(row)
  }

  // ---- failover: say what happens, and let the user skip the wait --------
  /** @type {HTMLElement | null} */
  let foSection = null
  let foKey = ''
  let foBusy = false

  /** @param {any} fs @param {any} c */
  function renderFailover (fs, c) {
    const fo = fs.failover && Object.hasOwn(fs.failover, container) ? fs.failover[container] : null
    // only for the states the engine acts on; 'taken' is another extension's
    // proxy in the way, which no switch would cure
    const show = fo && Array.isArray(fo.chain) && fo.chain.length > 1 && fo.index >= 0 && c && (c.health === 'down' || c.health === 'misrouted' || c.health === 'unknown')
    const key = show ? `${fo.index}:${fo.chain.length}:${c.health}:${fo.exhausted}` : ''
    if (key === foKey || foBusy) return
    foKey = key
    if (!show) {
      if (foSection) foSection.remove()
      foSection = null
      return
    }
    if (!foSection) {
      foSection = /** @type {HTMLElement} */ (el('section', 'fork-bypass fork-failover'))
      actions.after(foSection)
    }
    const box = foSection
    box.textContent = ''
    box.append(el('h2', 'fork-title', t('bl.fo.title')))
    const active = fo.chain[fo.index]
    const next = fo.chain[(fo.index + 1) % fo.chain.length]
    const text = c.health === 'unknown'
      ? t('bl.fo.checking', { host: active.host })
      : fo.exhausted
        ? t('bl.fo.exhausted', { n: fo.chain.length })
        : t('bl.fo.down', { host: active.host })
    box.append(el('p', 'fork-text', text))
    const row = el('div', 'row wrap fork-row')
    const go = /** @type {HTMLButtonElement} */ (el('button', 'primary', t('bl.fo.now', { host: next.host })))
    go.addEventListener('click', async () => {
      if (go.disabled) return
      go.disabled = true
      foBusy = true
      try {
        await forkRpc('failoverNext', { cookieStoreId: container })
      } catch (e) {
        setError(box, e instanceof Error ? e.message : String(e))
        go.disabled = false
      }
      foBusy = false
      foKey = ''
      tick()
    })
    row.append(go)
    box.append(row)
  }

  // ---- upstream's "Re-check and retry": first ask all list entries at once --
  // If the container has a failover list, the click first has the background
  // check every entry in parallel and move the container to the first one
  // that answers. Then upstream's own handler runs as usual: it verifies the
  // assignment and loads the page.
  let hasChain = false
  let passing = false
  const retry = /** @type {HTMLButtonElement | null} */ (document.getElementById('retry'))
  if (retry && container) {
    retry.addEventListener('click', async (ev) => {
      if (passing || !hasChain) return
      ev.stopImmediatePropagation()
      ev.preventDefault()
      const label = retry.textContent
      retry.disabled = true
      retry.textContent = t('bl.recheckAll')
      try {
        await forkRpc('failoverBest', { cookieStoreId: container })
      } catch (e) {
        // upstream's own check still runs below
      }
      retry.disabled = false
      retry.textContent = label
      foKey = ''
      passing = true
      try { retry.click() } finally { passing = false }
    }, true)
  }

  /** @param {any} fs */
  function renderDisabled (fs) {
    removeSection()
    if (!sub) {
      sub = el('p', 'sub fork-disabled')
      actions.after(sub)
    }
    const missing = Array.isArray(fs.missing) ? fs.missing.join(', ') : ''
    sub.textContent = t('off.long', { missing })
  }

  /** @param {any} fs @param {any} st */
  function render (fs, st) {
    if (fs.ok === false) {
      hasChain = false
      const key = 'off:' + JSON.stringify(fs.missing)
      if (key !== shownKey) { shownKey = key; renderDisabled(fs) }
      return
    }
    const containers = st && st.containers
    const c = container && containers && Object.hasOwn(containers, container) ? containers[container] : null
    const fo = fs.failover && Object.hasOwn(fs.failover, container) ? fs.failover[container] : null
    hasChain = !!(c && fo && Array.isArray(fo.chain) && fo.chain.length > 1 && fo.index >= 0)
    renderFailover(fs, c)
    if (!c) {
      if (shownKey !== 'none') { shownKey = 'none'; removeSection() }
      return
    }
    const b = fs.bypass && Object.hasOwn(fs.bypass, container) ? fs.bypass[container] : null
    const now = Date.now()
    let key
    if (b && (b.unlimited === true || b.until > now)) key = 'active:' + b.until
    else if (!fs.features || fs.features.bypass !== true) key = 'none'
    else if (c.health === 'down') key = 'offer'
    else if (c.health === 'unknown') key = 'offer-check'
    else key = 'none'
    if (key === shownKey) return
    shownKey = key
    if (key === 'none') { removeSection(); return }
    const box = ensureSection()
    if (key === 'offer' || key === 'offer-check') renderOffer(box, key === 'offer')
    else renderActive(box, b.until)
  }

  let busy = false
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
      // show nothing; the next tick tries again
      console.warn('[bulkhead+] blocked page update failed:', String(e))
    } finally {
      busy = false
    }
  }

  // ---- "another proxy took over": name the most common cause -----------
  // Upstream keeps the shown reason in #reason's title (it can change while
  // the page is open), so follow that rather than the URL.
  const reasonEl = document.getElementById('reason')
  const explainEl = document.getElementById('explain')
  /** @type {HTMLElement | null} */
  let takenNote = null
  function syncTakenNote () {
    const show = !!reasonEl && reasonEl.title === 'rerouted'
    if (!show) {
      if (takenNote) takenNote.remove()
      takenNote = null
      return
    }
    if (takenNote || !explainEl) return
    takenNote = el('p', 'fork-note')
    takenNote.append(
      el('span', 'fork-note-icon', 'i'),
      el('span', '', t('bl.taken'))
    )
    takenNote.firstElementChild?.setAttribute('aria-hidden', 'true')
    explainEl.after(takenNote)
  }
  if (reasonEl) new MutationObserver(syncTakenNote).observe(reasonEl, { attributes: true, attributeFilter: ['title'] })
  syncTakenNote()

  // a language change redraws everything the fork drew
  forki18n.onChange(() => {
    shownKey = ''
    foKey = ''
    if (takenNote) takenNote.remove()
    takenNote = null
    syncTakenNote()
    tick()
  })

  const poll = window.setInterval(tick, 2000)
  tick()
  window.addEventListener('pagehide', () => clearInterval(poll))
})()
