#!/usr/bin/env node
// Prueft, dass upstream/ byte-genau dem entspricht, was Mozilla (AMO) veroeffentlicht hat.
// Exit 0 = verifiziert, 1 = Abweichung/Fehler, 2 = Version (noch) nicht bei AMO gelistet.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');
const SLUG = 'bulkhead';
const API = `https://addons.mozilla.org/api/v5/addons/addon/${SLUG}/versions/`;
const AMO_HOSTS = new Set(['addons.mozilla.org', 'addons.cdn.mozilla.net']);

class NotListed extends Error {}

function safeUrl(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || !AMO_HOSTS.has(url.hostname)) throw new Error(`Unerwarteter Host: ${u}`);
  return url;
}

async function findVersion(version) {
  let next = API + '?page_size=50';
  for (let guard = 0; next && guard < 50; guard++) {
    const res = await fetch(safeUrl(next), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`AMO-API ${res.status} fuer ${next}`);
    const data = await res.json();
    const hit = (data.results || []).find((v) => v.version === version);
    if (hit) return hit;
    next = data.next;
  }
  throw new NotListed(`Version ${version} ist bei AMO (${SLUG}) nicht gelistet.`);
}

function walk(dir, base = dir, acc = new Map()) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error(`Symlink abgelehnt: ${p}`);
    if (e.isDirectory()) walk(p, base, acc);
    else if (e.isFile()) acc.set(path.relative(base, p).split(path.sep).join('/'), p);
  }
  return acc;
}

function assertInside(root, files) {
  const r = fs.realpathSync(root) + path.sep;
  for (const [rel, p] of files) {
    const real = fs.realpathSync(p);
    if (!real.startsWith(r) || rel.split('/').includes('..')) throw new Error(`Zip-Slip: ${rel}`);
  }
}

async function main() {
  const up = JSON.parse(fs.readFileSync(path.join(ROOT, 'UPSTREAM.json'), 'utf8'));
  const entry = await findVersion(up.version);
  const file = entry.file || {};
  const m = /^sha256:([0-9a-f]{64})$/.exec(file.hash || '');
  if (!file.url || !m) throw new Error('AMO-Eintrag ohne file.url / sha256-Hash.');
  const expected = m[1];

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bulkhead-amo-'));
  try {
    const res = await fetch(safeUrl(file.url));
    if (!res.ok) throw new Error(`Download ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const actual = crypto.createHash('sha256').update(buf).digest('hex');
    if (actual !== expected) throw new Error(`SHA-256 stimmt nicht: AMO ${expected}, heruntergeladen ${actual}`);

    const xpi = path.join(tmp, 'addon.xpi');
    const dest = path.join(tmp, 'x');
    fs.writeFileSync(xpi, buf);
    fs.mkdirSync(dest);
    // Pfade vorab pruefen (Zip-Slip), dann entpacken; nie etwas daraus ausfuehren.
    const listing = execFileSync('unzip', ['-Z1', xpi], { encoding: 'utf8' }).split('\n').filter(Boolean);
    for (const n of listing) {
      const resolved = path.resolve(dest, n);
      if (n.startsWith('/') || n.includes('\\') || (resolved !== dest && !resolved.startsWith(dest + path.sep))) {
        throw new Error(`Zip-Slip: unzulaessiger Eintrag ${n}`);
      }
    }
    execFileSync('unzip', ['-q', '-d', dest, xpi], { stdio: ['ignore', 'inherit', 'inherit'] });

    const xFiles = walk(dest);
    assertInside(dest, xFiles);
    for (const k of [...xFiles.keys()]) if (k === 'META-INF' || k.startsWith('META-INF/')) xFiles.delete(k);
    const uFiles = walk(path.join(ROOT, 'upstream'));

    const problems = [];
    for (const k of uFiles.keys()) if (!xFiles.has(k)) problems.push(`fehlt in AMO-xpi: ${k}`);
    for (const k of xFiles.keys()) if (!uFiles.has(k)) problems.push(`fehlt in upstream/: ${k}`);
    for (const [k, up_] of uFiles) {
      const xp = xFiles.get(k);
      if (!xp) continue;
      if (k === 'manifest.json') {
        const a = JSON.parse(fs.readFileSync(up_, 'utf8'));
        const b = JSON.parse(fs.readFileSync(xp, 'utf8'));
        if (!isDeepStrictEqual(a, b)) problems.push(`abweichend (JSON): ${k}`);
      } else if (!fs.readFileSync(up_).equals(fs.readFileSync(xp))) {
        problems.push(`abweichend: ${k}`);
      }
    }
    if (problems.length) {
      console.error(`MISMATCH: upstream/ (${up.tag}) weicht von AMO-Version ${up.version} ab:`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exit(1);
    }
    console.log(`OK: upstream/ (${up.tag}) == AMO-Version ${up.version} (${uFiles.size} Dateien, sha256 ${expected.slice(0, 16)}...)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  if (e instanceof NotListed) {
    console.error(`NOT-YET-VERIFIABLE: ${e.message}`);
    process.exit(2);
  }
  console.error(`verify-amo: ${e.message}`);
  process.exit(1);
});
