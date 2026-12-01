'use strict'
// Bulkhead Plus: a block in upstream's settings page that points to the
// fork's own pages. Runs after options.js. DOM building only.

/* global forkRpc */

;(() => {
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = '../fork/fork.css'
  document.head.append(link)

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
  p.textContent = 'Fork von Bulkhead (S4N-T0S, GPL-3.0) mit Notfall-Freigabe ohne VPN und Ausweich-Proxys.'
  const bad = document.createElement('div')
  bad.className = 'banner danger'
  bad.hidden = true
  const open = document.createElement('button')
  open.type = 'button'
  open.className = 'primary'
  open.textContent = 'Ausweich-Proxys verwalten'
  open.addEventListener('click', () => {
    browser.tabs.create({ url: browser.runtime.getURL('fork/failover.html') }).catch(() => null)
  })
  // The two features, each opt-in. The background enforces the switch; a
  // feature that is off shows no button anywhere.
  /** @param {'bypass' | 'failover'} key @param {string} title @param {string} text */
  function toggle (key, title, text) {
    const label = document.createElement('label')
    label.className = 'row fork-toggle'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.disabled = true
    const body = document.createElement('span')
    body.className = 'grow'
    const t = document.createElement('strong')
    t.textContent = title
    const d = document.createElement('div')
    d.className = 'sub'
    d.textContent = text
    body.append(t, d)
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
  const tA = toggle('bypass', 'Container ohne VPN öffnen', 'Zeigt bei ausgefallenem Proxy einen Knopf, der den Container über deine echte Verbindung surfen lässt, bis der Proxy wieder antwortet. Aus: Der Knopf erscheint nirgends, ein ausgefallener Proxy bleibt gesperrt.')
  const tB = toggle('failover', 'Ausweich-Proxys', 'Wechselt bei Ausfall auf den nächsten Mullvad-Proxy aus der Liste des Containers, nie auf die direkte Verbindung. Aus: Es wird nie gewechselt, hinterlegte Listen bleiben gespeichert.')
  /** @param {any} f */
  function show (f) {
    tA.box.checked = !!f && f.bypass === true
    tB.box.checked = !!f && f.failover === true
    open.disabled = !tB.box.checked
  }
  open.disabled = true
  card.append(head, p, bad, tA.label, tB.label, open)

  const footer = document.querySelector('footer')
  if (footer && footer.parentNode) footer.parentNode.insertBefore(card, footer)
  else document.body.append(card)

  forkRpc('state').then(s => {
    ver.textContent = `Version ${s.version}`
    if (s.ok === false) {
      bad.hidden = false
      bad.textContent = `Bulkhead Plus ist deaktiviert (inkompatible Bulkhead-Version: ${(s.missing || []).join(', ')})`
      open.disabled = true
      return
    }
    show(s.features)
    tA.box.disabled = false
    tB.box.disabled = false
  }).catch(() => {
    bad.hidden = false
    bad.textContent = 'Bulkhead Plus antwortet nicht.'
  })
})()
