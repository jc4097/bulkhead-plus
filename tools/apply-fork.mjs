#!/usr/bin/env node
// Builds the extension: upstream/ + fork/ + patched manifest and HTML.
//   node tools/apply-fork.mjs [--out <dir>] [--release] [--print-version] [--allow-missing]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const EXPECTED_SCRIPTS = ['decide.js', 'relays.js', 'ui/fmt.js', 'background.js']
const NEW_SCRIPTS = ['decide.js', 'relays.js', 'ui/fmt.js', 'fork/i18n.js', 'fork/logic.js', 'background.js', 'fork/overlay.js', 'fork/bypass.js', 'fork/failover.js']
const EXPECTED_CSP = "script-src 'self'; object-src 'none'"
// AMO allows 250 characters. Upstream's own text is not repeated: its
// promise ("tabs stop loading rather than fall back") is exactly what the
// fork's optional button relaxes, so the fork states its own.
const DESCRIPTION = 'Fork of Bulkhead by S4N-T0S. Gives each Firefox container its own Mullvad server and blocks it when that server fails. Adds opt-in failover between Mullvad servers and an opt-in manual "open without VPN" button. Unofficial, not by Mullvad VPN AB.'
const DESCRIPTION_MAX = 250
// What upstream's manifest may contain. Anything new (a permission, content
// scripts, a way for web pages or other add-ons to reach the extension)
// stops the build until a human has looked at it and extended these lists.
const EXPECTED_PERMISSIONS = ['<all_urls>', 'proxy', 'webRequest', 'webRequestBlocking', 'storage', 'contextualIdentities', 'cookies', 'dns', 'alarms', 'notifications', 'privacy', 'clipboardWrite']
const EXPECTED_KEYS = ['author', 'background', 'browser_action', 'browser_specific_settings', 'content_security_policy', 'description', 'homepage_url', 'icons', 'manifest_version', 'name', 'options_ui', 'permissions', 'version']
// Hooks in upstream's pages the fork's page scripts hang on to. If one goes,
// the fork's buttons would silently not appear.
const HTML_HOOKS = [
  { file: 'blocked/blocked.html', pattern: 'class="actions"' },
  { file: 'blocked/blocked.html', pattern: 'id="retry"' }
]

// Each page gets the translator in <head> (so it runs before upstream's page
// scripts and the first paint is already translated) and the fork's page
// scripts after upstream's own.
const HTML_EDITS = [
  { file: 'blocked/blocked.html', anchor: '<link rel="stylesheet" href="blocked.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
  { file: 'popup/popup.html', anchor: '<link rel="stylesheet" href="popup.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
  { file: 'options/options.html', anchor: '<link rel="stylesheet" href="options.css">', insert: '\n<script src="../fork/i18n.js"></script>' },
  { file: 'blocked/blocked.html', anchor: '<script src="blocked.js"></script>', insert: '\n<script src="../fork/client.js"></script>\n<script src="../fork/ui-blocked.js"></script>' },
  { file: 'popup/popup.html', anchor: '<script src="popup.js"></script>', insert: '\n  <script src="../fork/client.js"></script>\n  <script src="../fork/ui-popup.js"></script>' },
  { file: 'options/options.html', anchor: '<script src="options.js"></script>', insert: '\n<script src="../fork/client.js"></script>\n<script src="../fork/ui-options.js"></script>' }
]

class BuildError extends Error {}

function paths (opts = {}) {
  const root = opts.root ? path.resolve(opts.root) : ROOT
  return {
    root,
    upstream: opts.upstreamDir ? path.resolve(opts.upstreamDir) : path.join(root, 'upstream'),
    fork: opts.forkDir ? path.resolve(opts.forkDir) : path.join(root, 'fork'),
    upstreamJson: path.join(root, 'UPSTREAM.json'),
    config: opts.configPath ? path.resolve(opts.configPath) : path.join(root, 'fork', 'config.json'),
    anchors: opts.anchorsPath ? path.resolve(opts.anchorsPath) : path.join(root, 'tools', 'anchors.json')
  }
}

function readJson (file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (e) {
    throw new BuildError(`cannot read ${file}: ${e.message}`)
  }
}

function loadInputs (opts) {
  const p = paths(opts)
  const up = readJson(p.upstreamJson)
  const config = readJson(p.config)
  const manifest = readJson(path.join(p.upstream, 'manifest.json'))
  if (typeof up.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(up.version)) {
    throw new BuildError(`UPSTREAM.json: bad version ${JSON.stringify(up.version)}`)
  }
  if (manifest.version !== up.version) {
    throw new BuildError(`upstream/manifest.json version ${manifest.version} differs from UPSTREAM.json version ${up.version}`)
  }
  if (!Number.isInteger(config.revision) || config.revision < 1) {
    throw new BuildError(`fork/config.json: revision must be a positive integer, got ${JSON.stringify(config.revision)}`)
  }
  return { p, up, config, manifest }
}

export function computeVersion (opts = {}) {
  const { up, config } = loadInputs(opts)
  return `${up.version}.${config.revision}`
}

function checkAnchors (p) {
  const anchors = readJson(p.anchors)
  const problems = []
  for (const a of anchors) {
    const file = path.join(p.upstream, a.file)
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      problems.push(`${a.file}: file missing (anchor ${JSON.stringify(a.pattern)})`)
      continue
    }
    if (!text.includes(a.pattern)) problems.push(`${a.file}: anchor not found: ${JSON.stringify(a.pattern)} (${a.why})`)
  }
  if (problems.length) {
    throw new BuildError(`upstream changed shape, the overlay would not reach its call sites:\n  ${problems.join('\n  ')}`)
  }
  return anchors.length
}

function copyDir (src, dst, skip = () => false) {
  fs.mkdirSync(dst, { recursive: true })
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    if (skip(ent.name)) continue
    const s = path.join(src, ent.name)
    const d = path.join(dst, ent.name)
    if (ent.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

function insertAfter (text, file, anchor, insert) {
  const n = text.split(anchor).length - 1
  if (n !== 1) throw new BuildError(`${file}: anchor ${JSON.stringify(anchor)} occurs ${n} times, expected exactly once`)
  const i = text.indexOf(anchor) + anchor.length
  return text.slice(0, i) + insert + text.slice(i)
}

export function build (opts = {}) {
  const { p, up, config, manifest } = loadInputs(opts)
  const version = `${up.version}.${config.revision}`
  const warnings = []
  const out = path.resolve(opts.out || path.join(p.root, 'build'))

  if (opts.release) {
    for (const k of ['id', 'repo']) {
      if (typeof config[k] === 'string' && config[k].includes('GITHUB_USER')) {
        throw new BuildError(`--release: fork/config.json "${k}" still contains the placeholder GITHUB_USER`)
      }
    }
  }
  if (typeof config.id !== 'string' || !config.id) throw new BuildError('fork/config.json: id missing')
  if (typeof config.name !== 'string' || !config.name) throw new BuildError('fork/config.json: name missing')
  const m = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(config.repo || '')
  if (!m) throw new BuildError(`fork/config.json: repo must be "owner/name", got ${JSON.stringify(config.repo)}`)
  const [, owner, repoName] = m

  // Upstream preconditions, before anything is written.
  const anchorCount = checkAnchors(p)
  const scripts = manifest.background && manifest.background.scripts
  if (JSON.stringify(scripts) !== JSON.stringify(EXPECTED_SCRIPTS)) {
    throw new BuildError(`upstream manifest background.scripts is ${JSON.stringify(scripts)}, expected ${JSON.stringify(EXPECTED_SCRIPTS)}`)
  }
  if (manifest.content_security_policy !== EXPECTED_CSP) {
    throw new BuildError(`upstream manifest content_security_policy is ${JSON.stringify(manifest.content_security_policy)}, expected ${JSON.stringify(EXPECTED_CSP)}`)
  }
  const gecko = manifest.browser_specific_settings && manifest.browser_specific_settings.gecko
  if (!gecko) throw new BuildError('upstream manifest has no browser_specific_settings.gecko')
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : []
  const extraPerms = perms.filter(x => !EXPECTED_PERMISSIONS.includes(x))
  if (extraPerms.length) throw new BuildError(`upstream manifest asks for new permissions: ${JSON.stringify(extraPerms)}. Review them, then extend EXPECTED_PERMISSIONS.`)
  const extraKeys = Object.keys(manifest).filter(k => !EXPECTED_KEYS.includes(k))
  if (extraKeys.length) throw new BuildError(`upstream manifest has new top-level keys: ${JSON.stringify(extraKeys)}. Review them, then extend EXPECTED_KEYS.`)
  if (DESCRIPTION.length > DESCRIPTION_MAX) throw new BuildError(`description is ${DESCRIPTION.length} characters, AMO allows ${DESCRIPTION_MAX}`)
  for (const h of HTML_HOOKS) {
    let text = ''
    try {
      text = fs.readFileSync(path.join(p.upstream, h.file), 'utf8')
    } catch {
      throw new BuildError(`${h.file}: file missing`)
    }
    if (!text.includes(h.pattern)) throw new BuildError(`${h.file}: ${h.pattern} not found, the fork's page script would not find its place`)
  }

  // HTML anchors are checked against the source before anything is written.
  // A page may have several edits; they apply one after the other.
  /** @type {Map<string, string>} */
  const htmlText = new Map()
  for (const e of HTML_EDITS) {
    let text = htmlText.get(e.file)
    if (text === undefined) {
      try {
        text = fs.readFileSync(path.join(p.upstream, e.file), 'utf8')
      } catch {
        throw new BuildError(`${e.file}: file missing`)
      }
    }
    htmlText.set(e.file, insertAfter(text, e.file, e.anchor, e.insert))
  }
  const htmlOut = HTML_EDITS.map(e => ({ ...e, text: /** @type {string} */ (htmlText.get(e.file)) }))

  // Never delete something that is not a build output by accident.
  const within = (dir, base) => dir === base || dir.startsWith(base + path.sep)
  const sources = [p.upstream, p.fork, ...['tools', 'test', 'docs', '.github', '.git', 'upstream-repo', 'node_modules'].map(d => path.join(p.root, d))]
  if (out === p.root || out === path.parse(out).root || within(p.root, out) || sources.some(s => within(out, s) || within(s, out))) {
    throw new BuildError(`refusing to use ${out} as the output directory`)
  }
  fs.rmSync(out, { recursive: true, force: true })
  copyDir(p.upstream, out)
  copyDir(p.fork, path.join(out, 'fork'), name => name === 'README.md' || name === 'config.json')

  // manifest
  manifest.name = config.name
  manifest.version = version
  manifest.description = DESCRIPTION
  manifest.homepage_url = `https://github.com/${config.repo}`
  gecko.id = config.id
  gecko.update_url = `https://${owner}.github.io/${repoName}/updates.json`
  manifest.background.scripts = [...NEW_SCRIPTS]
  fs.writeFileSync(path.join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

  // html
  const referenced = new Set(NEW_SCRIPTS)
  for (const e of htmlOut) {
    fs.writeFileSync(path.join(out, e.file), e.text)
    for (const m2 of e.insert.matchAll(/src="([^"]+)"/g)) referenced.add(path.posix.normalize(path.posix.join(path.posix.dirname(e.file), m2[1])))
  }

  // every referenced file exists
  for (const f of referenced) {
    if (fs.existsSync(path.join(out, f))) continue
    const msg = `referenced file missing in build: ${f}`
    if (opts.allowMissing) warnings.push(msg)
    else throw new BuildError(msg)
  }
  return { out, version, anchorCount, warnings }
}

function cli (argv) {
  const opts = {}
  let printVersion = false
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--out') opts.out = argv[++i]
    else if (a === '--release') opts.release = true
    else if (a === '--print-version') printVersion = true
    else if (a === '--allow-missing') opts.allowMissing = true
    else throw new BuildError(`unknown argument ${a}`)
  }
  if (opts.out === undefined && argv.includes('--out')) throw new BuildError('--out needs a directory')
  if (printVersion) {
    console.log(computeVersion())
    return
  }
  const r = build(opts)
  for (const w of r.warnings) console.warn(`warning: ${w}`)
  console.log(`built ${r.version} in ${r.out} (${r.anchorCount} anchors ok)`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    cli(process.argv.slice(2))
  } catch (e) {
    if (e instanceof BuildError) {
      console.error(`build failed: ${e.message}`)
      process.exit(1)
    }
    throw e
  }
}
