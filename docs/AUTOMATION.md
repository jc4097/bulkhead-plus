# Automatisierung: Bulkhead Plus

Grundsatz: Die Automatik **bereitet nur vor** (Pull Request mit Upstream-Diff). Gemergt wird von Hand. Erst nach dem Merge wird signiert und veroeffentlicht. `main` wird nie automatisch veraendert.

## Einmalige Einrichtung

1. Oeffentliches Repo `<owner>/bulkhead-plus` auf GitHub anlegen und diesen Stand pushen.
2. In `fork/config.json` `GITHUB_USER` durch den echten Benutzernamen ersetzen (Add-on-ID, `repo`). Die ID danach nie mehr aendern, sonst gilt es fuer Firefox als anderes Add-on.
3. AMO-Entwicklerkonto anlegen und API-Zugangsdaten erzeugen: https://addons.mozilla.org/developers/addon/api/key/
4. GitHub: Settings -> Environments -> neues Environment `amo`. **In dieser Reihenfolge:**
   1. "Required reviewers" = du selbst eintragen. **Pflicht.** Erst damit wartet jede Signierung auf deinen Freigabe-Klick. Ohne diesen Eintrag signiert und veroeffentlicht jeder Push auf `main` mit neuer Version sofort, und installierte Kopien aktualisieren sich danach von selbst.
   2. "Deployment branches and tags" auf `main` beschraenken, damit kein anderer Branch an die Schluessel kommt.
   3. Erst danach die Secrets `AMO_JWT_ISSUER` (JWT issuer) und `AMO_JWT_SECRET` anlegen.
   4. Settings -> Branches (oder Rules): `main` schuetzen (Aenderungen nur per Pull Request, kein Force-Push).
5. Settings -> Pages: Source = Branch `gh-pages`, Ordner `/ (root)`. (Der Branch entsteht beim ersten Release; Pages danach einschalten.) `update_url` im Manifest zeigt auf `https://<owner>.github.io/<repo>/updates.json`.
6. Settings -> Actions -> General -> "Allow GitHub Actions to create and approve pull requests" aktivieren (sonst kann der Sync-Job keinen PR oeffnen).
7. Erster Release: Der erste Push nach `main` loest `release.yml` aus (neue Version ohne Tag). Der Lauf signiert bei AMO (kann Minuten dauern) und legt Release `v<version>` mit `bulkhead_plus-<version>.xpi` an. Installieren: Release-Seite oeffnen, die xpi in Firefox anklicken (oder nach `about:addons` ziehen) und bestaetigen.

## Workflows

| Datei | Zweck | Secrets |
|---|---|---|
| `ci.yml` | Tests, Build, `web-ext lint` bei PR und Push auf main | keine |
| `sync-upstream.yml` | taeglich (05:17 UTC) neuen Upstream-Tag suchen, pruefen, PR oeffnen | keine |
| `release.yml` | bei neuer Version auf main: signieren, Release, `updates.json` | nur Environment `amo` |

Hinweis zu `web-ext`: `package-lock.json` ist eingecheckt, die Workflows installieren exakt diese Versionen (`npm ci --ignore-scripts`). `release.yml` weigert sich ohne Lockfile zu signieren. Aktualisieren: `npm install --package-lock-only --ignore-scripts`, Diff ansehen, per PR einspielen.

`sync-upstream.yml` besteht aus getrennten Jobs: Der Job, der den neuen Upstream-Code in den Tests ausfuehrt, hat nur Leserechte. Der Job mit Schreibrechten fuehrt keinen Upstream-Code aus, holt den Tag selbst neu und prueft, dass er auf denselben Commit zeigt.

## So laeuft ein Upstream-Update

1. `sync-upstream.yml` findet einen neuen Tag, ersetzt `upstream/` im Runner, prueft gegen die von Mozilla veroeffentlichte xpi (`tools/verify-amo.mjs`), fuehrt `npm test` und den Build aus und oeffnet erst dann den PR `sync/<tag>` (Fork-Version: `<upstream>.1`).
   - PRs, die mit dem `GITHUB_TOKEN` erstellt werden, loesen `ci.yml` nicht aus. Tests und Build laufen deshalb schon im Sync-Job.
   - Listet AMO die Version noch nicht, passiert nichts: kein Test, kein PR. Der naechste taegliche Lauf versucht es erneut.
   - Der Build bricht ab, wenn Upstream eine neue Berechtigung oder einen neuen Manifest-Schluessel mitbringt. Dann die Aenderung pruefen und `EXPECTED_PERMISSIONS` bzw. `EXPECTED_KEYS` in `tools/apply-fork.mjs` bewusst erweitern.
2. Du liest den Diff unter `upstream/` (besonders `background.js`, `decide.js`, Permissions in `manifest.json`) und mergst.
3. Der Push auf `main` startet `release.yml`: Tests, Build im Release-Modus, AMO-Verifikation (bei Fehler oder "nicht gelistet" wird **nie** signiert), Lint, `web-ext sign --channel=unlisted`, GitHub-Release, `updates.json` auf `gh-pages`.
4. Firefox holt das Update selbst (Pruefung ca. alle 24 h) oder sofort ueber `about:addons` -> Zahnrad -> "Nach Updates suchen".

Existiert `sync/<tag>` schon (oder ein offener PR), beendet sich der Sync-Job ohne Fehler. Willst du neu starten: PR schliessen, Branch loeschen, Workflow per "Run workflow" (optional mit Tag) starten.

## Fork-eigener Fix

Code in `fork/` aendern, `revision` in `fork/config.json` um 1 erhoehen (1.0.9.1 -> 1.0.9.2), per PR nach `main`. `release.yml` erkennt die neue Version und veroeffentlicht. Ohne Erhoehung passiert bei einem Push nichts.

## Wenn der Sync-Job fehlschlaegt

Der Job legt ein Issue `Upstream sync failed: <tag>` an (oder kommentiert ein offenes) und schlaegt fehl; `main` ist unveraendert. Meist ist ein Einfuegeanker oder eine umhuellte Funktion im neuen Upstream verschwunden.
Lokal: `node tools/sync-upstream.mjs --tag <tag>`, dann Anker/Overlay in `fork/` bzw. `tools/apply-fork.mjs` anpassen, `npm test`, `node tools/apply-fork.mjs`. Danach auf einem eigenen Branch committen (`upstream/`, `UPSTREAM.json`, `fork/`) und als PR einreichen. Eine Abweichung bei der AMO-Verifikation ist ein Sicherheitsfall: nicht mergen, erst klaeren.

## Signierung laeuft in den Timeout

`--approval-timeout` ist auf 30 Minuten gesetzt. Dauert die Pruefung bei AMO laenger, schlaegt der Schritt fehl, die Versionsnummer ist bei AMO aber schon belegt. Es existiert noch kein Tag, ein erneuter Lauf scheitert also an "Version already exists". Wege:
- Signierte Datei im AMO Developer Hub (Add-on -> Versionen) herunterladen, als `bulkhead_plus-<version>.xpi` selbst per `gh release create v<version> ...` hochladen und `updates.json` lokal mit `node tools/make-updates.mjs --xpi ... --version ... --out ... --existing ...` erzeugen und auf `gh-pages` pushen; oder
- `revision` erhoehen und neu mergen (die haengende Version bleibt ungenutzt).

Schlaegt nur der letzte Schritt (gh-pages) fehl, existiert der Tag schon und `release.yml` tut nichts mehr. Dann `updates.json` wie oben von Hand nachziehen.

## Rollback

`updates.json` behaelt alle alten Eintraege. Firefox installiert aber nie automatisch eine aeltere Version: die alte `bulkhead_plus-<version>.xpi` von der Release-Seite manuell installieren. Soll Firefox bei der neuen Version bleiben, eine Fix-Version mit hoeherer `revision` veroeffentlichen.
