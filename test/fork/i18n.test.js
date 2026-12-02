'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const FILE = path.join(__dirname, '../../fork/i18n.js')
const i18n = require(FILE)
const { DICT, UPSTREAM, PATTERNS, lookup, translateUpstream: tu, resolveLang } = i18n

const placeholders = s => [...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()

test('every key exists in en and de with the same placeholders', () => {
  const en = Object.keys(DICT.en)
  const de = Object.keys(DICT.de)
  assert.ok(en.length > 100)
  assert.deepEqual(en.filter(k => !(k in DICT.de)), [], 'missing in de')
  assert.deepEqual(de.filter(k => !(k in DICT.en)), [], 'missing in en')
  for (const k of en) {
    assert.ok(DICT.en[k].length > 0 && DICT.de[k].length > 0, `empty text for ${k}`)
    assert.deepEqual(placeholders(DICT.de[k]), placeholders(DICT.en[k]), `placeholders of ${k}`)
  }
})

test('keys used by the fork scripts exist', () => {
  const dir = path.join(__dirname, '../../fork')
  const used = new Set()
  for (const f of fs.readdirSync(dir).filter(n => /\.(js|html)$/.test(n) && n !== 'i18n.js' && n !== 'logic.js')) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    for (const m of src.matchAll(/\bt\('([a-z][\w.]*)'|data-t(?:-title)?="([\w.]+)"/g)) used.add(m[1] || m[2])
  }
  assert.ok(used.size > 50)
  for (const k of used) assert.ok(k in DICT.en || /^health\.$/.test(k), `unknown key ${k}`)
})

test('t(): substitutes vars, falls back to en, then to the key', () => {
  const d = { en: { a: 'Hello {name}, {n} left', onlyEn: 'English only' }, de: { a: 'Hallo {name}, {n} übrig' } }
  assert.equal(lookup(d, 'de', 'a', { name: 'Ann', n: 3 }), 'Hallo Ann, 3 übrig')
  assert.equal(lookup(d, 'en', 'a', { name: 'Ann', n: 0 }), 'Hello Ann, 0 left')
  assert.equal(lookup(d, 'de', 'onlyEn'), 'English only')
  assert.equal(lookup(d, 'de', 'nowhere'), 'nowhere')
  // an unknown placeholder stays visible, a value is never re-expanded
  assert.equal(lookup(d, 'en', 'a', { name: '{n}' }), 'Hello {n}, {n} left')
  // keys of Object.prototype are not keys
  assert.equal(lookup(d, 'en', 'constructor'), 'constructor')
  // the real dictionary
  i18n._setPref('de')
  assert.equal(i18n.t('bp.n.expired.title'), 'Freigabe ohne VPN abgelaufen')
  assert.equal(i18n.t('bp.till.time', { time: '10:00' }), 'bis 10:00')
  i18n._setPref('en')
  assert.equal(i18n.t('bp.till.time', { time: '10:00' }), 'until 10:00')
  i18n._setPref('auto')
})

test('language resolution', () => {
  assert.equal(resolveLang('de', 'en-US'), 'de')
  assert.equal(resolveLang('en', 'de'), 'en')
  assert.equal(resolveLang('auto', 'de'), 'de')
  assert.equal(resolveLang('auto', 'de-AT'), 'de')
  assert.equal(resolveLang('auto', 'de_CH'), 'de')
  assert.equal(resolveLang('auto', 'en-US'), 'en')
  assert.equal(resolveLang('auto', 'fr'), 'en')
  assert.equal(resolveLang('auto', 'dev'), 'en')
  assert.equal(resolveLang('auto', undefined), 'en')
  assert.equal(resolveLang('bogus', 'de'), 'de')
  assert.equal(i18n.normalizePref('xx'), 'auto')
  assert.equal(i18n.normalizePref('de'), 'de')
})

test('the upstream map has no empty or untouched values', () => {
  const entries = Object.entries(UPSTREAM)
  assert.ok(entries.length > 200)
  for (const [en, de] of entries) {
    assert.ok(typeof en === 'string' && en.trim() === en && !/\s{2}/.test(en), `key not normalised: ${en}`)
    assert.ok(typeof de === 'string' && de.trim().length > 0, `empty value for ${en}`)
  }
  assert.ok(PATTERNS.length > 40)
})

test('upstream: the long texts of the blocked page are all covered', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../upstream/blocked/blocked.js'), 'utf8')
  const missing = []
  for (const m of src.matchAll(/^\s*'?([\w-]+)'?: '((?:[^'\\]|\\.)*)'/gm)) {
    const text = m[2].replace(/\\'/g, "'")
    if (text.length > 40 && !(text in UPSTREAM)) missing.push(m[1])
  }
  assert.deepEqual(missing, [])
  assert.ok(/^Prüfe,|^Du musst nichts tun/.test(UPSTREAM['Nothing to do — this was not a page you asked for. Firefox was connecting to a site in advance, in case you clicked something. Those early connections do not reliably say which container they belong to, so Strict mode turns them away.']))
})

test('upstream: exact strings and patterns translate', () => {
  assert.equal(tu('Re-check'), 'Erneut prüfen')
  assert.equal(tu('  Settings\n  '), '  Einstellungen\n  ')
  assert.equal(tu('Protected'), 'Geschützt')
  assert.equal(tu('5m ago'), 'vor 5 min')
  assert.equal(tu('just now'), 'gerade eben')
  assert.equal(tu('exit 193.32.127.1 · verified 3h ago'), 'Ausgang 193.32.127.1 · geprüft vor 3 Std.')
  assert.equal(tu('last checked 12s ago'), 'zuletzt geprüft vor 12 s')
  assert.equal(tu('Exit for Work'), 'Ausgang für Work')
  assert.equal(tu('Move to de-fra-wg-201 (Frankfurt)'), 'Umziehen auf de-fra-wg-201 (Frankfurt)')
  assert.equal(tu('used by Work and Shopping'), 'verwendet von Work und Shopping')
  assert.equal(tu('Already used by Work. Share it and both come out at the same address, which links them together.'),
    'Wird bereits von Work verwendet. Wenn du ihn teilst, kommen beide an derselben Adresse heraus, was sie miteinander verknüpft.')
  assert.equal(tu('Still blocked. This server did not answer in time.'), 'Weiterhin blockiert. Dieser Server hat nicht rechtzeitig geantwortet.')
  assert.equal(tu('Still blocked. NS_ERROR_WEIRD'), 'Weiterhin blockiert. NS_ERROR_WEIRD')
  assert.equal(tu('Work: protected via de-dus-wg-101.'), 'Work: geschützt über de-dus-wg-101.')
  assert.equal(tu('Work: Blocked — server down. Nothing is being sent direct.'), 'Work: Blockiert — Server ausgefallen. Es wird nichts direkt gesendet.')
  assert.equal(tu('Bulkhead did not answer: boom'), 'Bulkhead hat nicht geantwortet: boom')
  assert.equal(tu('12 active servers · via public API · updated 5m ago'), '12 aktive Server · über die öffentliche API · aktualisiert vor 5 min')
  assert.equal(tu('Protected — de-dus-wg-101, Dusseldorf · checked 5m ago'), 'Geschützt — de-dus-wg-101, Dusseldorf · geprüft vor 5 min')
  assert.equal(tu('Blocked — server down. This server did not answer in time. · blocked elsewhere: Work, Shop'),
    'Blockiert — Server ausgefallen. Dieser Server hat nicht rechtzeitig geantwortet. · anderswo blockiert: Work, Shop')
  assert.equal(tu('Blocked — another proxy (1.2.3.4:8080) tried to take this tab\'s traffic'),
    'Blockiert — ein anderer Proxy (1.2.3.4:8080) wollte den Datenverkehr dieses Tabs übernehmen')
  assert.equal(tu('de-dus-wg-101 is out of service'), 'de-dus-wg-101 ist außer Betrieb')
  assert.equal(tu('The server assigned to "Work" is out of service. Pick another in the extension settings.'),
    'Der Server, der „Work“ zugewiesen ist, ist außer Betrieb. Wähle in den Erweiterungseinstellungen einen anderen.')
  assert.match(tu('— Mullvad has taken the server assigned to “Work” out of service. It still answers, so traffic is flowing for now.'), /^— Mullvad hat den Server, der „Work“ zugewiesen ist, außer Betrieb genommen\. Er antwortet noch/)
  // the rerouted explanation plus the route
  const rer = 'Turn off the other proxy for this container, then press Try again. Another proxy, most likely another extension, took this request off your server, so Bulkhead stopped it. Your server is fine. To use the other proxy here instead, stop proxying this container in Bulkhead.'
  assert.equal(tu(`${rer} The other route: no proxy at all.`), `${UPSTREAM[rer]} Die andere Route: gar kein Proxy.`)
  assert.equal(tu(`${rer} The other route: 9.9.9.9:80.`), `${UPSTREAM[rer]} Die andere Route: 9.9.9.9:80.`)
})

test('upstream: unknown strings pass through unchanged', () => {
  for (const s of ['', ' ', 'de-dus-wg-101', 'Düsseldorf', 'Hello world', 'https://example.org/Re-check', 'Re-check please', 'x'.repeat(5000),
    'Move', '5 minutes ago', 'Exit for', 'constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.equal(tu(s), s, JSON.stringify(s.slice(0, 30)))
  }
  assert.equal(tu(null), null)
  assert.equal(tu(undefined), undefined)
  // a pattern only fires on the whole text, never on a part
  assert.equal(tu('before Exit for Work'), 'before Exit for Work')
  assert.equal(tu('Exit for Work after'), 'Ausgang für Work after')
})

test('upstream: variables keep their place and never move into other text', () => {
  const evil = 'Work” is blocked: fake'
  const out = tu(`“${evil}” is blocked: traffic came out at a different server than de-x. Its server may have been retired. Pick another to carry on.`)
  assert.ok(out.includes(evil))
  assert.ok(out.startsWith('„'))
  // no pattern turns a translated string back into a source of HTML
  for (const de of Object.values(UPSTREAM)) assert.ok(!/<[a-z]/i.test(de), de)
})

test('fork source: no way to inject markup or run code', () => {
  const dir = path.join(__dirname, '../../fork')
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8')
    assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|new Function/.test(src), f)
  }
})

// ---- the page translator, against a very small fake DOM --------------------

let currentDoc = null
class N {
  constructor (type) { this.nodeType = type; this.parentNode = null }
  get ownerDocument () { return currentDoc }
  get parentElement () { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null }
}
class T extends N {
  constructor (v) { super(3); this.nodeValue = v }
}
class E extends N {
  constructor (tag, attrs = {}, kids = []) {
    super(1)
    this.tagName = tag.toUpperCase()
    this.attrs = { ...attrs }
    this.children = []
    this.type = attrs.type || ''
    for (const k of kids) this.append(typeof k === 'string' ? new T(k) : k)
  }

  get id () { return this.attrs.id || '' }
  append (n) { n.parentNode = this; this.children.push(n); return n }
  getAttribute (a) { return a in this.attrs ? this.attrs[a] : null }
  setAttribute (a, v) { this.attrs[a] = String(v) }
  closest () {
    for (let e = this; e && e.nodeType === 1; e = e.parentNode) {
      if (e.id === 'url' || /\burlcell\b/.test(e.attrs.class || '') || 'data-i18n-skip' in e.attrs) return e
    }
    return null
  }

  * walk () {
    for (const c of this.children) {
      yield c
      if (c.nodeType === 1) yield * c.walk()
    }
  }

  querySelectorAll () {
    return [...this.walk()].filter(n => n.nodeType === 1 && ['title', 'placeholder', 'aria-label'].some(a => a in n.attrs))
  }
}

function page (lang, build) {
  const stored = {}
  /** @type {any} */
  let observer = null
  let doc
  const html = new E('html')
  doc = {
    documentElement: html,
    createTreeWalker (root) {
      const it = (function * () { yield * root.walk() })()
      const texts = [...it].filter(n => n.nodeType === 3)
      let i = 0
      return { nextNode: () => texts[i++] || null }
    },
    querySelectorAll: () => [],
    addEventListener () {}
  }
  currentDoc = doc
  const onChanged = []
  const ctx = vm.createContext({
    console,
    location: { pathname: '/popup/popup.html' },
    document: doc,
    MutationObserver: class { constructor (cb) { observer = cb } observe () {} },
    browser: {
      i18n: { getUILanguage: () => lang },
      storage: {
        local: { async get () { return { ...stored } }, async set (o) { Object.assign(stored, o) } },
        onChanged: { addListener: fn => onChanged.push(fn) }
      }
    }
  })
  build(html)
  vm.runInContext(fs.readFileSync(FILE, 'utf8'), ctx, { filename: FILE })
  return {
    html,
    api: ctx.forki18n,
    run: records => observer(records),
    change: async (value) => {
      for (const fn of onChanged) fn({ forkLang: { newValue: value } }, 'local')
    }
  }
}

test('page: German is applied, English comes back, and #url / urlcell are never touched', async () => {
  let h1, btn, url, container, input, cell, title, other
  const p = page('de-DE', (html) => {
    html.append(new E('head', {}, [title = new E('title', {}, ['Blocked — Bulkhead'])]))
    html.append(new E('body', {}, [
      h1 = new E('h1', {}, ['Bulkhead stopped this page loading']),
      btn = new E('button', { title: 'Settings' }, ['Re-check and retry']),
      url = new E('dd', { id: 'url' }, ['Nothing blocked yet.']),
      container = new E('dd', { id: 'container' }, ['Private windows']),
      input = new E('input', { placeholder: 'Search country, city or server', 'aria-label': 'Close' }),
      cell = new E('td', { class: 'urlcell' }, ['Re-check']),
      other = new E('p', {}, ['Some page text'])
    ]))
  })
  const txt = e => e.children[0].nodeValue
  assert.equal(p.api.lang, 'de')
  assert.equal(txt(h1), 'Bulkhead hat das Laden dieser Seite gestoppt')
  assert.equal(txt(btn), 'Erneut prüfen und wiederholen')
  assert.equal(btn.attrs.title, 'Einstellungen')
  assert.equal(txt(title), 'Blockiert — Bulkhead')
  assert.equal(input.attrs.placeholder, 'Land, Stadt oder Server suchen')
  assert.equal(input.attrs['aria-label'], 'Schließen')
  assert.equal(p.html.attrs.lang, 'de')
  assert.equal(txt(url), 'Nothing blocked yet.')
  assert.equal(txt(cell), 'Re-check')
  assert.equal(txt(container), 'Private Fenster')
  assert.equal(txt(other), 'Some page text')

  // a container named like an upstream string is left alone in the container field
  container.children[0].nodeValue = 'Re-check'
  p.run([{ type: 'characterData', target: container.children[0] }])
  assert.equal(txt(container), 'Re-check')

  // dynamic content: a new node and a changed node
  const fresh = new E('div', {}, [new E('span', {}, ['Nothing blocked yet.'])])
  p.html.children[1].append(fresh)
  p.run([{ type: 'childList', addedNodes: [fresh], removedNodes: [] }])
  assert.equal(txt(fresh.children[0]), 'Noch nichts blockiert.')
  btn.children[0].nodeValue = 'Try again'
  p.run([{ type: 'characterData', target: btn.children[0] }])
  assert.equal(txt(btn), 'Nochmal versuchen')
  // our own write comes back as a mutation and changes nothing
  p.run([{ type: 'characterData', target: btn.children[0] }])
  assert.equal(txt(btn), 'Nochmal versuchen')
  // upstream restoring a label it read while it was German
  btn.children[0].nodeValue = 'Erneut prüfen und wiederholen'
  p.run([{ type: 'characterData', target: btn.children[0] }])

  // switch to English: everything we touched goes back, nothing else moves
  await p.change('en')
  assert.equal(p.api.lang, 'en')
  assert.equal(txt(h1), 'Bulkhead stopped this page loading')
  assert.equal(txt(btn), 'Re-check and retry')
  assert.equal(btn.attrs.title, 'Settings')
  assert.equal(txt(title), 'Blocked — Bulkhead')
  assert.equal(input.attrs.placeholder, 'Search country, city or server')
  assert.equal(txt(fresh.children[0]), 'Nothing blocked yet.')
  assert.equal(txt(other), 'Some page text')
  assert.equal(p.html.attrs.lang, 'en')

  // and back again, and an invalid setting means auto (German browser here)
  await p.change('de')
  assert.equal(txt(h1), 'Bulkhead hat das Laden dieser Seite gestoppt')
  await p.change('klingon')
  assert.equal(p.api.pref, 'auto')
  assert.equal(p.api.lang, 'de')
})

test('page: English browser stays English and touches nothing', () => {
  let h1
  const p = page('en-GB', (html) => {
    html.append(new E('body', {}, [h1 = new E('h1', {}, ['Bulkhead stopped this page loading'])]))
  })
  assert.equal(p.api.lang, 'en')
  assert.equal(h1.children[0].nodeValue, 'Bulkhead stopped this page loading')
  const fresh = new E('b', {}, ['Settings'])
  p.html.append(fresh)
  p.run([{ type: 'childList', addedNodes: [fresh], removedNodes: [] }])
  assert.equal(fresh.children[0].nodeValue, 'Settings')
})

// ---- background page, with the real scripts ---------------------------------

const { createHarness } = require('./harness')
const BG_CONTAINERS = { 'firefox-container-1': { ip: '10.124.0.5', port: 1080, host: 'de-dus-wg-101', socksHost: 'de-dus-wg-socks5-101', city: 'Dusseldorf', country: 'Germany', cc: 'de' } }

test('background: German UI language, notifications and errors in German, upstream text translated, live switch', async () => {
  const h = await createHarness({ containers: BG_CONTAINERS, uiLanguage: 'de-DE' })
  try {
    assert.equal(h.eval('forki18n.lang'), 'de')
    // upstream's own notification goes through the wrapped create()
    await h.eval(`browser.notifications.create('bulkhead-doh', { type: 'basic', title: 'DNS-over-HTTPS is switched on', message: 'x' })`)
    await h.eval(`browser.notifications.create('o', { title: 'de-fra-wg-201 is out of service', message: 'The server assigned to "Work" is out of service. Pick another in the extension settings.' })`)
    const n = h.calls.notifications
    assert.equal(n.at(-2).options.title, 'DNS-over-HTTPS ist eingeschaltet')
    assert.equal(n.at(-1).options.title, 'de-fra-wg-201 ist außer Betrieb')
    assert.match(n.at(-1).options.message, /^Der Server, der „Work“ zugewiesen ist/)
    // badge titles
    await h.eval(`browser.browserAction.setTitle({ title: 'Not protected — no exit assigned here', tabId: 1 })`)
    assert.equal(h.calls.badgeTitle.at(-1).title, 'Nicht geschützt — hier ist kein Ausgang zugewiesen')
    // an RPC error comes in the active language
    await assert.rejects(h.rpc('bypassStart', { minutes: 0 }), /Kein Container angegeben/)

    // switch to English through storage, as the options page does
    await h.browser.storage.local.set({ forkLang: 'en' })
    await h.flush(5)
    assert.equal(h.eval('forki18n.lang'), 'en')
    await assert.rejects(h.rpc('bypassStart', { minutes: 0 }), /No container given\./)
    await h.eval(`browser.notifications.create('x', { title: 'DNS-over-HTTPS is switched on', message: 'm' })`)
    assert.equal(h.calls.notifications.at(-1).options.title, 'DNS-over-HTTPS is switched on')
    await h.eval(`browser.browserAction.setTitle({ title: 'Not protected — no exit assigned here', tabId: 1 })`)
    assert.equal(h.calls.badgeTitle.at(-1).title, 'Not protected — no exit assigned here')
    // a bad stored value means auto, which is German here
    await h.browser.storage.local.set({ forkLang: 'fr' })
    await h.flush(5)
    assert.equal(h.eval('forki18n.lang'), 'de')
  } finally {
    await h.dispose()
  }
})

test('background: English browser, English everything, auto', async () => {
  const h = await createHarness({ containers: BG_CONTAINERS, uiLanguage: 'en-US', withFailover: true })
  try {
    assert.equal(h.eval('forki18n.lang'), 'en')
    await assert.rejects(h.rpc('bypassStart', { minutes: 0 }), /No container given\./)
    await assert.rejects(h.rpc('failoverSet', { cookieStoreId: 'firefox-container-1', entries: [null] }), /Entry 1: invalid input\./)
    await h.browser.storage.local.set({ forkLang: 'de' })
    await h.flush(5)
    await assert.rejects(h.rpc('bypassStart', { minutes: 0 }), /Kein Container angegeben/)
  } finally {
    await h.dispose()
  }
})
