'use strict'
// Bulkhead Plus: a block in upstream's settings page that points to the
// fork's own pages. Runs after options.js. DOM building only.

/* global forkRpc, forki18n */

;(() => {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '../fork/fork.css'
  document.head.append(link)

  const t = forki18n.t
  // texts that depend on the language, redrawn when it changes
  /** @type {Array<() => void>} */
  const relabel = []

  const card = document.createElement('section')
  card.className = 'card'
  const head = document.createElement('div')
  head.className = 'row'
  const h = document.createElement('h2')
  h.textContent = 'Bulkhead Plus'
  const ver = document.createElement('span')
  ver.className = 'sub'
  head.append(h, ver)
  const p = document.createElement('p')
  relabel.push(() => { p.textContent = t('opt.desc') })
  const bad = document.createElement('div')
  bad.className = 'banner danger'
  bad.hidden = true
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'primary'
  relabel.push(() => { open.textContent = t('opt.manage') })
  open.addEventListener('click', () => {
    browser.tabs.create({ url: browser.runtime.getURL('fork/failover.html') }).catch(() => null)
  })
  // The two features, each opt-in. The background enforces the switch; a
  // feature that is off shows no button anywhere.
  /** @param {'bypass' | 'failover'} key @param {string} titleKey @param {string} textKey */
  function toggle (key, titleKey, textKey) {
    const label = document.createElement('label')
    label.className = 'row fork-toggle'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.disabled = true
    const body = document.createElement('span')
    body.className = 'grow'
    const strong = document.createElement('strong')
    const d = document.createElement('div')
    d.className = 'sub'
    relabel.push(() => {
      strong.textContent = t(titleKey)
      d.textContent = t(textKey)
    })
    body.append(strong, d)
    label.append(box, body)
    box.addEventListener('change', async () => {
      box.disabled = true
      try {
        show(await forkRpc('settingsSet', { [key]: box.checked }))
      } catch (e) {
        box.checked = !box.checked
        bad.hidden = false
        bad.textContent = e instanceof Error ? e.message : String(e)
      }
      box.disabled = false
    })
    return { label, box }
  }
  const tA = toggle('bypass', 'opt.bypass.title', 'opt.bypass.text')
  const tB = toggle('failover', 'opt.failover.title', 'opt.failover.text')

  // Language: the label always names both languages, the language names are
  // always written in their own language.
  const langRow = document.createElement('label')
  langRow.className = 'row fork-toggle'
  const langText = document.createElement('strong')
  langText.className = 'grow'
  langText.textContent = t('lang.label')
  const langSel = document.createElement('select')
  langSel.className = 'fork-lang'
  /** @type {Record<string, HTMLOptionElement>} */
  const langOpts = {}
  for (const v of ['auto', 'de', 'en']) {
    const o = document.createElement('option')
    o.value = v
    langOpts[v] = o
    langSel.append(o)
  }
  relabel.push(() => {
    langOpts.auto.textContent = t('lang.auto')
    langOpts.de.textContent = t('lang.de')
    langOpts.en.textContent = t('lang.en')
    langSel.value = forki18n.pref
  })
  langSel.addEventListener('change', () => {
    langSel.disabled = true
    Promise.resolve(forki18n.savePref(langSel.value)).catch(() => null).finally(() => { langSel.disabled = false })
  })
  langRow.append(langText, langSel)
  /** @param {any} f */
  function show (f) {
    tA.box.checked = !!f && f.bypass === true
    tB.box.checked = !!f && f.failover === true
    open.disabled = !tB.box.checked
  }
  open.disabled = true
  card.append(head, p, langRow, bad, tA.label, tB.label, open)
  for (const fn of relabel) fn()

  const footer = document.querySelector('footer')
  if (footer && footer.parentNode) footer.parentNode.insertBefore(card, footer)
  else document.body.append(card)

  // what the banner and version line currently say, so a language change can redo them
  /** @type {() => void} */
  let redoStatus = () => {}
  forki18n.onChange(() => {
    for (const fn of relabel) fn()
    redoStatus()
  })

  forkRpc('state').then(s => {
    redoStatus = () => { ver.textContent = t('opt.version', { version: s.version }) }
    redoStatus()
    if (s.ok === false) {
      const note = () => { bad.textContent = t('off.short', { missing: (s.missing || []).join(', ') }) }
      redoStatus = () => { ver.textContent = t('opt.version', { version: s.version }); note() }
      bad.hidden = false
      redoStatus()
      open.disabled = true
      return
    }
    show(s.features)
    tA.box.disabled = false
    tB.box.disabled = false
  }).catch(() => {
    bad.hidden = false
    redoStatus = () => { bad.textContent = t('opt.noAnswer') }
    redoStatus()
  })
})()
