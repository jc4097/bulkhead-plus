# Bulkhead Plus: fork internals

Fork of [Bulkhead](https://github.com/S4N-T0S/Bulkhead) by S4N-T0S (GPL-3.0-only).
Adds two opt-in features, both off until switched on in the settings
(storage key `forkSettings: { bypass, failover }`, enforced in the background):
a manual "open without VPN" bypass and proxy failover.

The bypass has no chosen time limit by default (optional 15/30/60 min). It
ends when upstream's check sees the proxy answer again, when a second,
independent request through the proxy (`fork.ALT_CHECK_URL`) gets through
while upstream still says "down", when the user ends it, on reassignment,
when the feature is switched off, and at the latest after
`forklib.BYPASS_MAX_MS` (12 h). It is never stored.

Known limits: a download already running and requests not tied to a tab keep
the direct connection they started with after a bypass ends. A failed
reachability check can make upstream run one extra probe for "no container"
(upstream's error handler does not know the fork's check requests).

## Layout

| Path | What |
|---|---|
| `upstream/` | Pristine copy of upstream `src/` at the tag in `UPSTREAM.json`. **Never edited.** |
| `fork/` | Everything the fork adds. Copied to `build/fork/`. |
| `fork/config.json` | `id`, `name`, `repo` (`owner/name`), `revision` (4th version part). |
| `tools/apply-fork.mjs` | Builds `build/` = upstream + fork + patched manifest/HTML. |
| `test/fork/` | `node --test` tests. |

## Background scripts, in load order

`decide.js, relays.js, ui/fmt.js, fork/i18n.js, fork/logic.js, background.js, fork/overlay.js, fork/bypass.js, fork/failover.js`

All are classic scripts in one page, so upstream's top-level names are visible
to the fork by bare identifier: `state` (`state.ready`, `state.containers[id]`
with `health: 'up'|'down'|'unknown'|'misrouted'|'taken'`, `healthDetail`,
`exitIp`, plus the config `ip, port, host, socksHost, city, country, cc`),
`names` (Map id → container name), `serialize(fn)` (the storage write queue;
**every** write to `storage.local` key `containers` must go through it),
`probe(id)`, `relaylib`, `refreshRelays(force)`, `usableProxy(c)`, `log(...)`,
`updateAllBadges()`, `containerName(id)`.

Upstream reacts to `storage.local.containers` changing: it re-reads, sets a
changed assignment to `health: 'unknown'` (which blocks) and probes it.

## `forklib` (fork/logic.js): pure rules

Security-relevant decisions only live here. See the file. Do not re-implement
any of them elsewhere.

## `fork` (fork/overlay.js): hooks

- `fork.ok` / `fork.missing`: self-test result. If `!fork.ok`, fork modules must do nothing.
- `fork.onHealth((id, health, prev) => …)`: called after every upstream `markHealth`.
- `fork.decorateBadge(tab => …)`: called after upstream's `badgeTab`.
- `fork.handle(cmd, async (args, caller) => result)`: register an RPC command. Throw an `Error` with a message from `forki18n.t(...)` to report failure. `caller.alive()` is false once the asking page has closed.
- `fork.features` / `fork.onFeatures(fn)`: the two switches, and a callback when they change.
- `fork.checks`, `fork.withCheck(id, entry, async token => …)`, `fork.ALT_CHECK_URL`: reachability checks. A request carrying the token is routed through `entry` only and blocked anywhere else.
- `fork.extendSnapshot(() => ({ key: … }))`: add keys to the `state` RPC result.
- `fork.notify(key, title, message)`: desktop notification.
- `fork.bypasses`: owned by bypass.js. Nothing else writes it. Entry: `{ startedAt, until, unlimited, maxUntil, exits, timer }` (`until` is `null` and `maxUntil` the 12 h ceiling when no limit was chosen); a bypass is only live while the container's assignment is one of `exits` (see `forklib.bypassLive`).
- `fork.chainFor(id)` / `fork.setChainProvider(fn)`: the container's failover list (failover.js provides it).

## RPC (extension pages ↔ background)

Port `browser.runtime.connect({ name: 'fork' })`. Request `{ rid, cmd, args }`,
reply `{ rid, ok: true, result }` or `{ rid, ok: false, error }`.
`fork/client.js` exposes `forkRpc(cmd, args) → Promise<result>` (rejects with `Error(error)`).

| cmd | args | result |
|---|---|---|
| `state` | – | snapshot, below |
| `bypassStart` | `{ cookieStoreId, minutes?: 0\|15\|30\|60 }` (0 or absent: no chosen limit; anything else is refused) | `{ until }` (`null` without a limit) |
| `settingsSet` | `{ bypass?: boolean, failover?: boolean }` | `{ bypass, failover }` |
| `bypassEnd` | `{ cookieStoreId }` | `{}` |
| `failoverSet` | `{ cookieStoreId, entries: Input[] }` | `{ chain: Entry[] }` |
| `failoverClear` | `{ cookieStoreId }` | `{}` |
| `failoverFirst` | `{ cookieStoreId }` | `{}` (switch back to entry 1) |
| `failoverNext` | `{ cookieStoreId }` | `{ host }` (switch to the next entry now) |
| `failoverBest` | `{ cookieStoreId }` | `{ checked, answered, host, switched }` (check all entries in parallel, move to the first that answers) |

`Input` is `{ relay: '<relay host, e.g. de-dus-wg-101>' }` (resolved in the
background) or `{ socksHost: 'de-dus-wg-socks5-101', ip: '10.124.0.x', port?: 1080 }` (manual).
`Entry` is `{ ip, port, host, socksHost, city, country, cc }`.

Snapshot:

```js
{
  ok: true, missing: [], now: 1700000000000, version: '1.0.9.1',
  features: { bypass: false, failover: false },
  bypass: { '<cookieStoreId>': { startedAt, until, unlimited } },  // live ones only
  failover: {                     // only containers that have a list
    '<cookieStoreId>': { chain: Entry[], index: 0, exhausted: false }
  }                               // index: active entry, -1 if none matches
                                  // exhausted: all entries failed, resting; {} while failover is off
}
```

Upstream's own RPC is still there for the pages:
`browser.runtime.sendMessage({ cmd: 'getState' })` (containers with health,
`names`, `ready`) and `{ cmd: 'getRelays' }` → `{ relays: [{ host, socksName,
socksHost, socksPort, cc, country, city, active }], ts }`.

## UI

Reuse upstream's `ui/base.css` classes (`row`, `sub`, `banner`,
`banner danger`, `card`, `pill`, `grow`, `mono`, `primary` on buttons).
Build DOM with `textContent` and `setAttribute` only, no HTML strings, no
inline scripts or handlers (CSP `script-src 'self'`), no remote resources.

## Language (fork/i18n.js)

Storage key `forkLang`: `'auto' | 'de' | 'en'` (`auto`: German if
`browser.i18n.getUILanguage()` starts with `de`, else English). The selector
is in the fork's block on the options page. Changes apply live: pages listen
to `storage.onChanged`, the background uses the new language for the next
notification, badge title or error.

`fork/i18n.js` is loaded first, in the background page (manifest) and in
`<head>` of popup, options and blocked page (`tools/apply-fork.mjs`), and in
`fork/failover.html`. It provides `forki18n`:

- `forki18n.t(key, vars)`: the fork's own strings. Every text lives in
  `DICT.en` and `DICT.de` (same `{placeholders}`, tested). Never write a
  user-visible string directly into a fork script. Unknown key: English,
  then the key itself. Static markup in fork pages uses `data-t="key"`.
- `forki18n.onChange(fn)`: redraw what the script drew itself.
- A translator for upstream's English UI: an exact map (`UPSTREAM`) plus
  anchored regex `PATTERNS` for strings with variables. In pages a
  `MutationObserver` rewrites text nodes and `title`, `placeholder`,
  `aria-label` (and `value` of button inputs), remembering the original per
  node so English is restored without a reload. In the background it wraps
  `notifications.create` and `browserAction.setTitle`. Only a node whose
  whole text matches is touched, variables are copied unchanged, `#url`,
  `.urlcell` and `[data-i18n-skip]` are never touched, `#container` only for
  the two built-in names. An upstream string without an entry stays English.
  After an upstream sync, new strings in `upstream/` show up English until
  they are added to `UPSTREAM` / `PATTERNS`.
