'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const ROOT = path.join(__dirname, '../..')
const UP = path.join(ROOT, 'upstream')
// every edit: the anchor (once in upstream) and what is inserted right after it
const HTML = {
  'blocked/blocked.html': [
    { anchor: '<link rel="stylesheet" href="blocked.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
    { anchor: '<script src="blocked.js"></script>', insert: '\n<script src="../fork/client.js"></script>\n<script src="../fork/ui-blocked.js"></script>' }
  ],
  'popup/popup.html': [
    { anchor: '<link rel="stylesheet" href="popup.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
    { anchor: '<script src="popup.js"></script>', insert: '\n  <script src="../fork/client.js"></script>\n  <script src="../fork/ui-popup.js"></script>' }
  ],
  'options/options.html': [
    { anchor: '<link rel="stylesheet" href="options.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
    { anchor: '<script src="options.js"></script>', insert: '\n<script src="../fork/client.js"></script>\n<script src="../fork/ui-options.js"></script>' }
  ]
}

let buildMod
const tmp = []
function tmpdir (p) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `bkh-${p}-`))
  tmp.push(d)
  return d
}
test.after(() => { for (const d of tmp) fs.rmSync(d, { recursive: true, force: true }) })

function walk (dir, base = dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, acc)
    else acc.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return acc
}

test('build', async (t) => {
  buildMod = await import('../../tools/apply-fork.mjs')
  const out = path.join(tmpdir('out'), 'b')
  const res = buildMod.build({ out, allowMissing: true })
  const up = JSON.parse(fs.readFileSync(path.join(UP, 'manifest.json'), 'utf8'))
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'fork/config.json'), 'utf8'))
  const m = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'))

  await t.test('version', () => {
    assert.match(res.version, /^\d+\.\d+\.\d+\.\d+$/)
    assert.equal(m.version, res.version)
    assert.equal(m.version, `${up.version}.${config.revision}`)
    assert.equal(buildMod.computeVersion(), res.version)
  })

  await t.test('manifest fields', () => {
    assert.equal(m.name, config.name)
    assert.equal(m.id, undefined)
    assert.equal(m.author, up.author)
    assert.equal(m.manifest_version, 2)
    const gecko = m.browser_specific_settings.gecko
    assert.equal(gecko.id, config.id)
    const [owner, repo] = config.repo.split('/')
    assert.equal(gecko.update_url, `https://${owner}.github.io/${repo}/updates.json`)
    assert.ok(gecko.update_url.startsWith('https://'))
    assert.equal(m.homepage_url, `https://github.com/${config.repo}`)
    assert.equal(gecko.strict_min_version, up.browser_specific_settings.gecko.strict_min_version)
    assert.deepEqual(gecko.data_collection_permissions, up.browser_specific_settings.gecko.data_collection_permissions)
    assert.ok(m.description.startsWith('Fork of Bulkhead by S4N-T0S'))
    assert.ok(m.description.length <= 250, 'AMO limit')
    assert.deepEqual(m.background.scripts, ['decide.js', 'relays.js', 'ui/fmt.js', 'fork/i18n.js', 'fork/logic.js', 'background.js', 'fork/overlay.js', 'fork/bypass.js', 'fork/failover.js'])
    assert.equal(m.background.persistent, true)
  })

  await t.test('permissions and CSP unchanged, everything else in the manifest unchanged', () => {
    assert.deepEqual(m.permissions, up.permissions)
    assert.equal(m.content_security_policy, up.content_security_policy)
    assert.equal(m.content_security_policy, "script-src 'self'; object-src 'none'")
    for (const k of ['manifest_version', 'author', 'browser_action', 'options_ui', 'icons']) assert.deepEqual(m[k], up[k], k)
    assert.equal(m.web_accessible_resources, undefined)
    assert.deepEqual(Object.keys(m).sort(), Object.keys(up).sort())
  })

  await t.test('manifest formatting', () => {
    const raw = fs.readFileSync(path.join(out, 'manifest.json'), 'utf8')
    assert.equal(raw, JSON.stringify(JSON.parse(raw), null, 2) + '\n')
  })

  await t.test('upstream files byte-identical except manifest and the three html files', () => {
    const files = walk(UP)
    assert.ok(files.length > 10)
    for (const f of files) {
      if (f === 'manifest.json' || HTML[f]) continue
      assert.ok(Buffer.from(fs.readFileSync(path.join(UP, f))).equals(fs.readFileSync(path.join(out, f))), f)
    }
  })

  await t.test('html files differ only by the inserted lines', () => {
    for (const [f, edits] of Object.entries(HTML)) {
      const a = fs.readFileSync(path.join(UP, f), 'utf8')
      const b = fs.readFileSync(path.join(out, f), 'utf8')
      assert.notEqual(a, b)
      let expected = a
      let added = 0
      for (const { anchor, insert } of edits) {
        assert.equal(a.split(anchor).length, 2, `${f}: anchor once upstream`)
        expected = expected.replace(anchor, anchor + insert)
        added += insert.length
      }
      assert.equal(b, expected, f)
      assert.equal(b.length, a.length + added)
      // the translator runs in <head>, before any upstream page script
      assert.equal(b.indexOf('<script'), b.indexOf('<script src="../fork/i18n.js">'), f)
    }
  })

  await t.test('no extra files besides upstream, fork/ and nothing from README/config', () => {
    const files = walk(out)
    const upFiles = new Set(walk(UP))
    for (const f of files) {
      if (upFiles.has(f)) continue
      assert.ok(f.startsWith('fork/'), `unexpected file ${f}`)
    }
    assert.ok(!files.includes('fork/README.md'))
    assert.ok(!files.includes('fork/config.json'))
    const forkFiles = walk(path.join(ROOT, 'fork')).filter(f => f !== 'README.md' && f !== 'config.json')
    for (const f of forkFiles) assert.ok(files.includes(`fork/${f}`), f)
    for (const f of ['logic.js', 'overlay.js', 'bypass.js']) assert.ok(files.includes(`fork/${f}`))
  })

  await t.test('anchors pass', () => {
    assert.equal(res.anchorCount, JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/anchors.json'), 'utf8')).length)
    assert.ok(res.anchorCount >= 14)
    const anchors = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/anchors.json'), 'utf8'))
    for (const a of anchors) assert.ok(fs.readFileSync(path.join(out, a.file), 'utf8').includes(a.pattern), `${a.file}: ${a.pattern}`)
  })

  await t.test('rebuilding replaces the output directory', () => {
    fs.writeFileSync(path.join(out, 'stale.txt'), 'x')
    buildMod.build({ out, allowMissing: true })
    assert.ok(!fs.existsSync(path.join(out, 'stale.txt')))
  })
})

function upstreamCopy (mutate) {
  const dir = path.join(tmpdir('up'), 'upstream')
  fs.cpSync(UP, dir, { recursive: true })
  mutate(dir)
  return dir
}
function expectFail (opts, re) {
  const out = path.join(tmpdir('neg'), 'b')
  assert.throws(() => buildMod.build({ out, allowMissing: true, ...opts }), re)
  assert.ok(!fs.existsSync(path.join(out, 'manifest.json')), 'no half-built output')
}

test('negative: altered upstream makes the build fail', async () => {
  buildMod = await import('../../tools/apply-fork.mjs')
  // the gate-call anchor
  const edit = (file, from, to) => dir => {
    const p = path.join(dir, file)
    const s = fs.readFileSync(p, 'utf8')
    assert.ok(s.includes(from))
    fs.writeFileSync(p, s.replace(from, to))
  }
  expectFail({ upstreamDir: upstreamCopy(edit('background.js', 'browser.proxy.onRequest.addListener(d => route(d),', 'browser.proxy.onRequest.addListener(route,')) }, /background\.js.*addListener\(d => route\(d\),/s)
  expectFail({ upstreamDir: upstreamCopy(edit('background.js', '=> route(d, false)', '=> route(d)')) }, /route\(d, false\)/)
  expectFail({ upstreamDir: upstreamCopy(edit('background.js', 'out = decide(state, {', 'out = decideX(state, {')) }, /decide\(state/)
  expectFail({ upstreamDir: upstreamCopy(edit('decide.js', 'Object.assign(root, api)', 'root.decide = api.decide')) }, /decide\.js.*Object\.assign/s)
  expectFail({ upstreamDir: upstreamCopy(edit('decide.js', "PROXY_DOWN: 'proxy-down'", "PROXY_DOWN: 'down'")) }, /PROXY_DOWN/)
})

test('negative: upstream shape changes fail with a clear message', async () => {
  buildMod = await import('../../tools/apply-fork.mjs')
  const manifestEdit = fn => dir => {
    const p = path.join(dir, 'manifest.json')
    const m = JSON.parse(fs.readFileSync(p, 'utf8'))
    fn(m)
    fs.writeFileSync(p, JSON.stringify(m, null, 2))
  }
  expectFail({ upstreamDir: upstreamCopy(manifestEdit(m => { m.background.scripts.push('extra.js') })) }, /background\.scripts/)
  expectFail({ upstreamDir: upstreamCopy(manifestEdit(m => { m.content_security_policy = "script-src 'self' 'unsafe-eval'; object-src 'none'" })) }, /content_security_policy/)
  expectFail({ upstreamDir: upstreamCopy(manifestEdit(m => { m.version = '9.9.9' })) }, /version/)
  // html anchor missing / duplicated
  const htmlEdit = (f, fn) => dir => {
    const p = path.join(dir, f)
    fs.writeFileSync(p, fn(fs.readFileSync(p, 'utf8')))
  }
  expectFail({ upstreamDir: upstreamCopy(htmlEdit('popup/popup.html', s => s.replace('<script src="popup.js"></script>', ''))) }, /popup\/popup\.html.*popup\.js.*0 times/s)
  expectFail({ upstreamDir: upstreamCopy(htmlEdit('options/options.html', s => s + '<script src="options.js"></script>')) }, /options\/options\.html.*2 times/s)
  expectFail({ upstreamDir: upstreamCopy(htmlEdit('blocked/blocked.html', s => s.replace('blocked.js', 'b.js'))) }, /blocked\/blocked\.html/)
})

test('negative: --release rejects the placeholder, missing files fail without allowMissing', async () => {
  buildMod = await import('../../tools/apply-fork.mjs')
  const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'fork/config.json'), 'utf8'))
  const cfgDir = tmpdir('cfg')
  const write = c => { const p = path.join(cfgDir, 'config.json'); fs.writeFileSync(p, JSON.stringify(c)); return p }
  expectFail({ release: true, configPath: write({ ...config, id: 'bulkhead-plus@GITHUB_USER.github', repo: 'real/repo' }) }, /GITHUB_USER/)
  expectFail({ release: true, configPath: write({ ...config, id: 'x@real.github', repo: 'GITHUB_USER/bulkhead-plus' }) }, /GITHUB_USER/)
  assert.doesNotThrow(() => buildMod.build({ out: path.join(tmpdir('rel'), 'b'), release: true, allowMissing: true, configPath: write({ ...config, id: 'x@real.github', repo: 'real/repo' }) }))
  for (const revision of [0, -1, 1.5, '1', null, undefined]) {
    expectFail({ configPath: write({ ...config, revision }) }, /revision/)
  }
  expectFail({ configPath: write({ ...config, repo: 'noslash' }) }, /repo/)
  // missing referenced file: use a fork dir without the page scripts
  const forkDir = path.join(tmpdir('fork'), 'fork')
  fs.mkdirSync(forkDir)
  for (const f of ['i18n.js', 'logic.js', 'overlay.js', 'bypass.js']) fs.copyFileSync(path.join(ROOT, 'fork', f), path.join(forkDir, f))
  const out = path.join(tmpdir('miss'), 'b')
  assert.throws(() => buildMod.build({ out, forkDir }), /referenced file missing in build: fork\/(failover|client|ui-)/)
  const r = buildMod.build({ out, forkDir, allowMissing: true })
  assert.ok(r.warnings.length >= 4)
  assert.ok(r.warnings.some(w => w.includes('fork/client.js')))
})
