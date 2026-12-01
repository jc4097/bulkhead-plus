#!/usr/bin/env node
// Holt den neuesten Upstream-Release-Tag und ersetzt upstream/ atomar.
// Usage: node tools/sync-upstream.mjs [--tag vX.Y.Z]
// Committet nichts, fuehrt nichts aus dem geklonten Repo aus.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const TAG_RE = /^v\d+\.\d+\.\d+$/;

function out(obj) {
  const lines = Object.entries(obj).map(([k, v]) => `${k}=${v}`);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
}

function git(args, opts = {}) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });
}

const cmpVer = (a, b) => {
  const pa = a.slice(1).split('.').map(Number);
  const pb = b.slice(1).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
};

function parseArgs() {
  const a = process.argv.slice(2);
  let tag = null;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--tag') tag = a[++i];
    else throw new Error(`Unbekanntes Argument: ${a[i]}`);
  }
  if (tag !== null && !TAG_RE.test(tag)) throw new Error(`Ungueltiger Tag (erwartet vX.Y.Z): ${tag}`);
  return { tag };
}

function assertNoSymlinks(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`Symlink im Upstream-Quellbaum abgelehnt: ${p}`);
    if (e.isDirectory()) assertNoSymlinks(p);
  }
}

function main() {
  const { tag: wanted } = parseArgs();
  const upPath = path.join(ROOT, 'UPSTREAM.json');
  const cfgPath = path.join(ROOT, 'fork', 'config.json');
  const up = JSON.parse(fs.readFileSync(upPath, 'utf8'));
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

  let tag = wanted;
  if (!tag) {
    const raw = git(['ls-remote', '--tags', '--refs', up.repo]);
    const tags = raw.split('\n').map((l) => l.split('\t')[1]?.replace('refs/tags/', ''))
      .filter((t) => t && TAG_RE.test(t));
    if (!tags.length) throw new Error('Keine passenden Release-Tags im Upstream gefunden.');
    tags.sort(cmpVer);
    tag = tags[tags.length - 1];
  }

  if (tag === up.tag) {
    console.log(`up-to-date (${tag})`);
    out({ changed: false });
    return;
  }

  // Frueh ausgeben, damit der Workflow bei einem Fehler weiss, welcher Tag betroffen war.
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `target_tag=${tag}\n`);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bulkhead-sync-'));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  let newDir = null;
  try {
    const clone = path.join(tmp, 'clone');
    // Hooks/Templates des Klons werden nie ausgefuehrt: nur clone + rev-parse.
    git(['-c', 'core.hooksPath=/dev/null', '-c', 'advice.detachedHead=false', 'clone', '--depth', '1', '--branch', tag, '--quiet', '--', up.repo, clone]);
    const commit = git(['-C', clone, 'rev-parse', 'HEAD']).trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Unerwarteter Commit-Hash: ${commit}`);

    const src = path.join(clone, 'src');
    if (!fs.statSync(src, { throwIfNoEntry: false })?.isDirectory()) throw new Error('src/ fehlt im Upstream-Tag.');
    assertNoSymlinks(src);
    const mf = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
    const version = tag.slice(1);
    if (mf.version !== version) throw new Error(`manifest.json-Version ${mf.version} != Tag ${version}`);

    // Atomarer Austausch: neues Verzeichnis als Geschwister bereitstellen, dann swap.
    const target = path.join(ROOT, 'upstream');
    newDir = path.join(ROOT, `.upstream.new-${process.pid}`);
    const oldDir = path.join(ROOT, `.upstream.old-${process.pid}`);
    fs.cpSync(src, newDir, { recursive: true });
    if (fs.existsSync(target)) fs.renameSync(target, oldDir);
    fs.renameSync(newDir, target);
    newDir = null;
    fs.rmSync(oldDir, { recursive: true, force: true });

    const oldTag = up.tag;
    fs.writeFileSync(upPath, JSON.stringify({ ...up, tag, version, commit }, null, 2) + '\n');
    fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, revision: 1 }, null, 2) + '\n');

    console.log(`updated ${oldTag} -> ${tag} (${commit})`);
    out({ changed: true, tag, version, old_tag: oldTag, commit });
  } finally {
    if (newDir) fs.rmSync(newDir, { recursive: true, force: true });
    cleanup();
  }
}

try {
  main();
} catch (e) {
  console.error(`sync-upstream: ${e.message}`);
  process.exit(1);
}
