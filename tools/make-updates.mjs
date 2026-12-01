#!/usr/bin/env node
// Erzeugt/erweitert den Firefox-Update-Manifest (updates.json).
// Usage: node tools/make-updates.mjs --xpi <path> --version <v> --out <path> [--existing <path>]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');

function fail(msg) {
  console.error(`make-updates: ${msg}`);
  process.exit(1);
}

const { values: a } = parseArgs({
  options: { xpi: { type: 'string' }, version: { type: 'string' }, out: { type: 'string' }, existing: { type: 'string' } },
});
if (!a.xpi || !a.version || !a.out) fail('benoetigt --xpi, --version, --out');
if (!/^\d+(\.\d+){1,3}$/.test(a.version)) fail(`ungueltige Version: ${a.version}`);

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'fork', 'config.json'), 'utf8'));
if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo)) fail(`ungueltiges repo in fork/config.json: ${cfg.repo}`);

const manifestPath = [path.join(ROOT, 'build', 'manifest.json'), path.join(ROOT, 'upstream', 'manifest.json')]
  .find((p) => fs.existsSync(p));
if (!manifestPath) fail('weder build/manifest.json noch upstream/manifest.json gefunden');
const minVer = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).browser_specific_settings?.gecko?.strict_min_version
  ?? JSON.parse(fs.readFileSync(manifestPath, 'utf8')).applications?.gecko?.strict_min_version;
if (!minVer) fail(`strict_min_version fehlt in ${manifestPath}`);

const hash = crypto.createHash('sha256').update(fs.readFileSync(a.xpi)).digest('hex');
const entry = {
  version: a.version,
  update_link: `https://github.com/${cfg.repo}/releases/download/v${a.version}/${path.basename(a.xpi)}`,
  update_hash: `sha256:${hash}`,
  applications: { gecko: { strict_min_version: minVer } },
};

let prev = [];
if (a.existing && fs.existsSync(a.existing)) {
  const old = JSON.parse(fs.readFileSync(a.existing, 'utf8'));
  prev = old?.addons?.[cfg.id]?.updates ?? [];
  if (!Array.isArray(prev)) fail('bestehende updates.json hat unerwartetes Format');
}
const updates = [...prev.filter((u) => u.version !== a.version), entry];

fs.mkdirSync(path.dirname(path.resolve(a.out)), { recursive: true });
fs.writeFileSync(a.out, JSON.stringify({ addons: { [cfg.id]: { updates } } }, null, 2) + '\n');
console.log(`updates.json: ${updates.length} Eintraege, neu: ${a.version}`);
