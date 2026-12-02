'use strict'
// Bulkhead Plus: German / English for the whole extension.
//
// Loaded first, in the background page and in every extension page.
//
// 1. forki18n.t(key, vars): the fork's own strings (DICT below).
// 2. A translator for upstream's English strings (UPSTREAM exact map plus a
//    few PATTERNS for strings with variables). In pages it rewrites text
//    nodes and the attributes title / placeholder / aria-label (and the value
//    of button inputs), and follows later changes with a MutationObserver.
//    In the background page it wraps notifications.create and
//    browserAction.setTitle, so upstream's notifications and badge titles
//    come out in the same language without touching upstream's code.
//
// Setting: storage.local `forkLang`: 'auto' | 'de' | 'en'. 'auto' is German
// if the browser UI language is German, English otherwise.
//
// Rules this file keeps:
// - Only textContent-like writes (Text.nodeValue) and setAttribute. No HTML
//   parsing, no eval.
// - A node is only touched when its WHOLE text matches a known upstream
//   string or pattern. Variables (server names, container names, times) are
//   copied into the translation exactly as found and never reordered
//   relative to the text around them. Text that matches nothing stays as it
//   is, so this can never break a page, only leave English behind.
// - #url, .urlcell and [data-i18n-skip] are never touched; #container only
//   for the two built-in names.

;(function (root) {
  const KEY = 'forkLang'
  const LANGS = ['auto', 'de', 'en']

  // The background page is an HTML page too, so the DOM cannot tell it apart.
  const isBackground = typeof location === 'undefined' || /_generated_background_page/.test(String(location.pathname))

  // ---- the fork's own strings ----------------------------------------------
  // Placeholders {name} must be the same in both languages (tested).
  /** @type {{ en: Record<string, string>, de: Record<string, string> }} */
  const DICT = {
    en: {
      'ctx.default': 'No container',
      'ctx.private': 'Private windows',
      'unknown': 'unknown',

      'lang.label': 'Sprache / Language',
      'lang.auto': 'Automatic',
      'lang.de': 'Deutsch',
      'lang.en': 'English',

      'client.unknownError': 'Unknown error.',
      'client.disconnected': 'Connection to Bulkhead lost.',
      'client.noAnswer': 'Bulkhead is not responding.',

      'off.short': 'Bulkhead Plus is disabled (incompatible Bulkhead version: {missing}).',
      'off.long': 'Bulkhead Plus is disabled (incompatible Bulkhead version: {missing}). Bulkhead itself keeps protecting you.',
      'err.disabled': 'Bulkhead Plus is disabled: incompatible Bulkhead version.',

      'bp.till.proxy': 'until the proxy answers again',
      'bp.till.time': 'until {time}',
      'bp.badge': 'UNPROTECTED — “{name}” is browsing without the proxy over your real connection ({till})',
      'bp.n.recovered.title': 'Back on the proxy',
      'bp.n.recovered.body': '“{name}”: The proxy is answering again. The release without VPN has ended and the tabs were reloaded.',
      'bp.n.expired.title': 'Release without VPN expired',
      'bp.n.expired.body': '“{name}” is blocked again until the proxy answers.',
      'bp.n.ended.title': 'Release without VPN ended',
      'bp.n.carries.body': '“{name}”: The proxy forwards data again, only the Mullvad check does not answer yet. The container stays blocked until it succeeds.',
      'bp.n.blocked.body': '“{name}” is blocked again: The proxy answers, but the check of the exit failed.',
      'bp.n.started.title': 'Container opened without VPN',
      'bp.n.started.body': '“{name}” is browsing without the proxy over your real connection, {till}.',
      'bp.err.noContainer': 'No container given.',
      'bp.err.badDuration': 'Invalid duration.',
      'bp.err.off': 'The release without VPN is not enabled in the settings.',
      'bp.err.starting': 'Bulkhead is still starting.',
      'bp.err.noProxy': 'This container has no proxy assigned.',
      'bp.err.cancelled': 'Cancelled.',
      'bp.err.answering': 'The release is only possible when the proxy is down. It is answering right now.',
      'bp.err.onlyDown': 'The release is only possible when the proxy is down.',

      'fo.dnsHint': 'Is the Mullvad app connected and DNS-over-HTTPS turned off? Workaround: enter the IP address by hand.',
      'fo.n.switched.title': 'Proxy switched',
      'fo.n.switched.body': '“{name}” now runs via {host} ({city}). New exit IP: {ip}. Logged-in sites will see a different location.',
      'fo.n.exhausted.title': 'All proxies unreachable',
      'fo.n.exhausted.body': '“{name}” stays blocked. None of the {n} saved proxies is answering. Is the Mullvad app connected?',
      'fo.err.off': 'Failover proxies are not enabled in the settings.',
      'fo.err.unknownContainer': 'Unknown container.',
      'fo.err.size': 'The list needs 1 to {max} entries.',
      'fo.err.invalid': 'Entry {n}: invalid input.',
      'fo.err.relayList': 'Entry {n}: The server list could not be loaded ({reason}).',
      'fo.err.relayOffline': 'Entry {n}: Server {host} is unknown or offline.',
      'fo.err.resolve': 'Entry {n}: {host} could not be resolved. {hint}',
      'fo.err.socksName': 'Entry {n}: “{name}” is not a valid SOCKS name.',
      'fo.err.tunnelIp': 'Entry {n}: {ip} is not a Mullvad tunnel address (10.64.0.0–10.127.255.255).',
      'fo.noIp': 'No IP address',
      'fo.err.port': 'Entry {n}: Invalid port.',
      'fo.err.notListed': 'Entry {n}: The server {host} is not in the Mullvad server list.',
      'fo.err.notAllowed': 'Entry {n}: This proxy is not allowed.',
      'fo.err.duplicate': 'Entry {n}: {host} is already in the list.',
      'fo.err.listNotAllowed': 'The list contains a proxy that is not allowed.',
      'fo.err.noBackup': 'No failover proxy is saved for this container.',
      'fo.err.notInList': 'The active server is not in the list of failover proxies.',
      'fo.err.switchFailed': 'The switch was not possible: The assignment has changed.',

      'opt.desc': 'Fork of Bulkhead (S4N-T0S, GPL-3.0) with an emergency release without VPN and failover proxies.',
      'opt.manage': 'Manage failover proxies',
      'opt.bypass.title': 'Open containers without VPN',
      'opt.bypass.text': 'When a proxy is down, shows a button that lets the container browse over your real connection until the proxy answers again. Off: The button appears nowhere, a failed proxy stays blocked.',
      'opt.failover.title': 'Failover proxies',
      'opt.failover.text': 'On failure, switches to the next Mullvad proxy in the container’s list, never to the direct connection. Off: Nothing is ever switched, saved lists stay stored.',
      'opt.version': 'Version {version}',
      'opt.noAnswer': 'Bulkhead Plus is not responding.',

      'pop.bypass.pre': '⚠ “{name}” is browsing without VPN: ',
      'pop.bypass.post': ' left (until {time})',
      'pop.bypass.open': '⚠ “{name}” is browsing without VPN until the proxy answers again',
      'pop.end': 'End now',
      'pop.offer.title': 'Open without VPN',
      'pop.offer.down': 'The proxy is not reachable. Release means: real IP address, until the proxy answers again.',
      'pop.offer.check': 'Checks the proxy right away and only releases if it is down. Release means: real IP address, until the proxy answers again.',
      'dur.label': 'Duration',
      'dur.none': 'No time limit (12 h at most)',
      'dur.min': '{n} minutes',
      'pop.go.down': 'Open without VPN',
      'pop.go.check': 'Check and open without VPN',
      'pop.checking': 'Checking proxy…',
      'pop.fo.exhausted': 'None of the saved proxies is reachable.',
      'pop.fo.active': 'Failover proxy active ({pos}/{n}): {host}',
      'pop.fo.back': 'Back to the first',
      'pop.fo.count': 'Failover proxies: {n} saved',
      'pop.fo.manage': 'Manage failover proxies',

      'bl.title': 'Open without VPN',
      'bl.down': 'This container’s proxy is not reachable. ',
      'bl.check': 'This container’s proxy is still being checked. The button checks it right away and only releases if it is down. ',
      'bl.tail': 'With the release, the container browses over your real connection: websites see your real IP address (or the Mullvad app’s, if it is connected). The release ends automatically as soon as the proxy answers again.',
      'bl.go': 'Open container without VPN',
      'bl.question': 'Really open without VPN? Websites in this container will then see your real IP address.',
      'bl.cancel': 'Cancel',
      'bl.yes': 'Yes, open without VPN',
      'bl.checking': 'Checking proxy…',
      'bl.done': 'Release active.',
      'bl.active.open': 'This container is released without VPN until the proxy answers again.',
      'bl.active.time': 'This container is released without VPN until {time}.',
      'bl.load': 'Load page now',
      'bl.end': 'End release',
      'bl.fo.title': 'Failover proxy',
      'bl.fo.checking': 'The proxy {host} is being checked. If it answers, the page loads by itself.',
      'bl.fo.exhausted': 'None of the {n} saved proxies answered. Bulkhead Plus tries again in a few minutes.',
      'bl.fo.down': '{host} is not answering. Bulkhead Plus switches to the next proxy in the list by itself after about 15 seconds and then loads the page. “Re-check and retry” checks all proxies in the list at once and picks the topmost one that answers.',
      'bl.fo.now': 'Switch now to {host}',
      'bl.recheckAll': 'Checking all proxies…',
      'bl.taken': 'Common cause: This container still has a proxy of its own, e.g. in “Firefox Multi-Account Containers” (edit container → proxy). Remove it there, or take the container out of the assignment in Bulkhead. It can also be another extension or a Firefox proxy setting.',

      'health.up': 'up',
      'health.down': 'down',
      'health.unknown': 'unknown',
      'health.misrouted': 'wrong exit',
      'health.taken': 'another proxy',

      'fp.title': 'Bulkhead Plus – Failover proxies',
      'fp.sub': 'A list of Mullvad servers per container that take over one after another when one fails',
      'fp.intro1': 'The order matters: entry 1 is the main proxy, the others take over in turn.',
      'fp.intro2': 'After about 15 seconds of failure, Bulkhead Plus switches automatically, only between the listed Mullvad servers and never to a direct connection.',
      'fp.intro3': 'Every switch changes the exit IP; you get a notification.',
      'fp.intro4': 'While a failover proxy is running, the container stays there; go back in the popup with “Back to the first”. If no entry in the list answers, Bulkhead Plus returns to entry 1 and tries again after a few minutes.',
      'fp.disabled': 'Failover proxies are not enabled. Turn them on in the Bulkhead settings under “Bulkhead Plus” and reload this page.',
      'fp.resolveLater': 'resolved on save',
      'fp.main': ' (main proxy)',
      'fp.up': 'Move up',
      'fp.down': 'Move down',
      'fp.upOf': '{host} up',
      'fp.downOf': '{host} down',
      'fp.remove': 'Remove',
      'fp.none': 'No failover proxies yet.',
      'fp.current': 'current: {host}',
      'fp.noProxy': 'no proxy assigned',
      'fp.confirm.none': 'Entry 1 will be assigned to the container.',
      'fp.confirm.switch': 'The active server will be switched to entry 1.',
      'fp.saveAnyway': 'Save anyway',
      'fp.cancel': 'Cancel',
      'fp.save': 'Save',
      'fp.clear': 'Delete list',
      'fp.saved': 'Saved.',
      'fp.empty': 'The list is empty. To remove it, use “Delete list”.',
      'fp.tab.list': 'From the server list',
      'fp.tab.manual': 'By hand',
      'fp.full': 'More than {max} entries are not possible.',
      'fp.ph.socks': 'SOCKS name (e.g. de-dus-wg-socks5-101)',
      'fp.ph.ip': 'IP address (10.x.x.x)',
      'fp.add': 'Add',
      'fp.manualHint': 'Workaround if the name cannot be resolved. With the Mullvad app connected, in a terminal: dig +short de-dus-wg-socks5-101.relays.mullvad.net',
      'fp.ph.filter': 'Filter, e.g. de-dus or Düsseldorf',
      'fp.server': 'Server',
      'fp.noRelays': 'The server list is not available. Use “By hand”.'
    },
    de: {
      'ctx.default': 'Kein Container',
      'ctx.private': 'Private Fenster',
      'unknown': 'unbekannt',

      'lang.label': 'Sprache / Language',
      'lang.auto': 'Automatisch',
      'lang.de': 'Deutsch',
      'lang.en': 'English',

      'client.unknownError': 'Unbekannter Fehler.',
      'client.disconnected': 'Verbindung zu Bulkhead getrennt.',
      'client.noAnswer': 'Bulkhead antwortet nicht.',

      'off.short': 'Bulkhead Plus ist deaktiviert (inkompatible Bulkhead-Version: {missing}).',
      'off.long': 'Bulkhead Plus ist deaktiviert (inkompatible Bulkhead-Version: {missing}). Bulkhead selbst schützt weiter.',
      'err.disabled': 'Bulkhead Plus ist deaktiviert: inkompatible Bulkhead-Version.',

      'bp.till.proxy': 'bis der Proxy wieder antwortet',
      'bp.till.time': 'bis {time}',
      'bp.badge': 'UNGESCHÜTZT — „{name}“ surft ohne Proxy über deine echte Verbindung ({till})',
      'bp.n.recovered.title': 'Wieder über den Proxy',
      'bp.n.recovered.body': '„{name}“: Der Proxy antwortet wieder. Die Freigabe ohne VPN ist beendet, die Tabs wurden neu geladen.',
      'bp.n.expired.title': 'Freigabe ohne VPN abgelaufen',
      'bp.n.expired.body': '„{name}“ ist wieder gesperrt, bis der Proxy antwortet.',
      'bp.n.ended.title': 'Freigabe ohne VPN beendet',
      'bp.n.carries.body': '„{name}“: Der Proxy leitet wieder Daten weiter, nur die Mullvad-Prüfung antwortet noch nicht. Der Container bleibt gesperrt, bis sie gelingt.',
      'bp.n.blocked.body': '„{name}“ ist wieder gesperrt: Der Proxy antwortet, aber die Prüfung des Ausgangs schlug fehl.',
      'bp.n.started.title': 'Container ohne VPN geöffnet',
      'bp.n.started.body': '„{name}“ surft {till} ohne Proxy über deine echte Verbindung.',
      'bp.err.noContainer': 'Kein Container angegeben.',
      'bp.err.badDuration': 'Ungültige Dauer.',
      'bp.err.off': 'Die Freigabe ohne VPN ist in den Einstellungen nicht aktiviert.',
      'bp.err.starting': 'Bulkhead startet noch.',
      'bp.err.noProxy': 'Diesem Container ist kein Proxy zugewiesen.',
      'bp.err.cancelled': 'Abgebrochen.',
      'bp.err.answering': 'Die Freigabe ist nur möglich, wenn der Proxy ausgefallen ist. Er antwortet gerade.',
      'bp.err.onlyDown': 'Die Freigabe ist nur möglich, wenn der Proxy ausgefallen ist.',

      'fo.dnsHint': 'Ist die Mullvad-App verbunden und DNS-über-HTTPS abgeschaltet? Notlösung: IP-Adresse von Hand eintragen.',
      'fo.n.switched.title': 'Proxy gewechselt',
      'fo.n.switched.body': '„{name}“ läuft jetzt über {host} ({city}). Neue Ausgangs-IP: {ip}. Eingeloggte Seiten sehen einen anderen Standort.',
      'fo.n.exhausted.title': 'Alle Proxys nicht erreichbar',
      'fo.n.exhausted.body': '„{name}“ bleibt gesperrt. Keiner der {n} hinterlegten Proxys antwortet. Ist die Mullvad-App verbunden?',
      'fo.err.off': 'Ausweich-Proxys sind in den Einstellungen nicht aktiviert.',
      'fo.err.unknownContainer': 'Unbekannter Container.',
      'fo.err.size': 'Die Liste braucht 1 bis {max} Einträge.',
      'fo.err.invalid': 'Eintrag {n}: ungültige Angabe.',
      'fo.err.relayList': 'Eintrag {n}: Die Serverliste konnte nicht geladen werden ({reason}).',
      'fo.err.relayOffline': 'Eintrag {n}: Server {host} ist unbekannt oder offline.',
      'fo.err.resolve': 'Eintrag {n}: {host} konnte nicht aufgelöst werden. {hint}',
      'fo.err.socksName': 'Eintrag {n}: „{name}“ ist kein gültiger SOCKS-Name.',
      'fo.err.tunnelIp': 'Eintrag {n}: {ip} ist keine Mullvad-Tunneladresse (10.64.0.0–10.127.255.255).',
      'fo.noIp': 'Keine IP-Adresse',
      'fo.err.port': 'Eintrag {n}: Ungültiger Port.',
      'fo.err.notListed': 'Eintrag {n}: Der Server {host} steht nicht in der Mullvad-Serverliste.',
      'fo.err.notAllowed': 'Eintrag {n}: Dieser Proxy ist nicht zulässig.',
      'fo.err.duplicate': 'Eintrag {n}: {host} steht schon in der Liste.',
      'fo.err.listNotAllowed': 'Die Liste enthält einen unzulässigen Proxy.',
      'fo.err.noBackup': 'Für diesen Container ist kein Ausweich-Proxy hinterlegt.',
      'fo.err.notInList': 'Der aktive Server steht nicht in der Liste der Ausweich-Proxys.',
      'fo.err.switchFailed': 'Der Wechsel war nicht möglich: Die Zuweisung hat sich geändert.',

      'opt.desc': 'Fork von Bulkhead (S4N-T0S, GPL-3.0) mit Notfall-Freigabe ohne VPN und Ausweich-Proxys.',
      'opt.manage': 'Ausweich-Proxys verwalten',
      'opt.bypass.title': 'Container ohne VPN öffnen',
      'opt.bypass.text': 'Zeigt bei ausgefallenem Proxy einen Knopf, der den Container über deine echte Verbindung surfen lässt, bis der Proxy wieder antwortet. Aus: Der Knopf erscheint nirgends, ein ausgefallener Proxy bleibt gesperrt.',
      'opt.failover.title': 'Ausweich-Proxys',
      'opt.failover.text': 'Wechselt bei Ausfall auf den nächsten Mullvad-Proxy aus der Liste des Containers, nie auf die direkte Verbindung. Aus: Es wird nie gewechselt, hinterlegte Listen bleiben gespeichert.',
      'opt.version': 'Version {version}',
      'opt.noAnswer': 'Bulkhead Plus antwortet nicht.',

      'pop.bypass.pre': '⚠ „{name}“ surft ohne VPN: noch ',
      'pop.bypass.post': ' (bis {time})',
      'pop.bypass.open': '⚠ „{name}“ surft ohne VPN, bis der Proxy wieder antwortet',
      'pop.end': 'Jetzt beenden',
      'pop.offer.title': 'Ohne VPN öffnen',
      'pop.offer.down': 'Der Proxy ist nicht erreichbar. Freigabe heißt: echte IP-Adresse, bis der Proxy wieder antwortet.',
      'pop.offer.check': 'Prüft den Proxy sofort und gibt nur frei, wenn er ausgefallen ist. Freigabe heißt: echte IP-Adresse, bis der Proxy wieder antwortet.',
      'dur.label': 'Dauer',
      'dur.none': 'Ohne Zeitlimit (höchstens 12 Std.)',
      'dur.min': '{n} Minuten',
      'pop.go.down': 'Ohne VPN öffnen',
      'pop.go.check': 'Prüfen und ohne VPN öffnen',
      'pop.checking': 'Prüfe Proxy…',
      'pop.fo.exhausted': 'Alle hinterlegten Proxys sind nicht erreichbar.',
      'pop.fo.active': 'Ausweich-Proxy aktiv ({pos}/{n}): {host}',
      'pop.fo.back': 'Zurück zum ersten',
      'pop.fo.count': 'Ausweich-Proxys: {n} hinterlegt',
      'pop.fo.manage': 'Ausweich-Proxys verwalten',

      'bl.title': 'Ohne VPN öffnen',
      'bl.down': 'Der Proxy dieses Containers ist nicht erreichbar. ',
      'bl.check': 'Der Proxy dieses Containers wird noch geprüft. Der Knopf prüft ihn sofort und gibt nur frei, wenn er ausgefallen ist. ',
      'bl.tail': 'Mit der Freigabe surft der Container über deine echte Verbindung: Webseiten sehen deine echte IP-Adresse (oder die der Mullvad-App, falls sie verbunden ist). Die Freigabe endet automatisch, sobald der Proxy wieder antwortet.',
      'bl.go': 'Container ohne VPN öffnen',
      'bl.question': 'Wirklich ohne VPN öffnen? Webseiten in diesem Container sehen dann deine echte IP-Adresse.',
      'bl.cancel': 'Abbrechen',
      'bl.yes': 'Ja, ohne VPN öffnen',
      'bl.checking': 'Prüfe Proxy…',
      'bl.done': 'Freigabe aktiv.',
      'bl.active.open': 'Dieser Container ist ohne VPN freigegeben, bis der Proxy wieder antwortet.',
      'bl.active.time': 'Dieser Container ist bis {time} ohne VPN freigegeben.',
      'bl.load': 'Seite jetzt laden',
      'bl.end': 'Freigabe beenden',
      'bl.fo.title': 'Ausweich-Proxy',
      'bl.fo.checking': 'Der Proxy {host} wird gerade geprüft. Antwortet er, lädt die Seite von selbst.',
      'bl.fo.exhausted': 'Keiner der {n} hinterlegten Proxys hat geantwortet. Bulkhead Plus versucht es in einigen Minuten erneut.',
      'bl.fo.down': '{host} antwortet nicht. Bulkhead Plus wechselt nach etwa 15 Sekunden von selbst auf den nächsten Proxy der Liste und lädt die Seite dann. „Erneut prüfen und wiederholen“ prüft alle Proxys der Liste gleichzeitig und nimmt den obersten, der antwortet.',
      'bl.fo.now': 'Jetzt wechseln auf {host}',
      'bl.recheckAll': 'Prüfe alle Proxys…',
      'bl.taken': 'Häufige Ursache: Für diesen Container ist noch ein eigener Proxy hinterlegt, z. B. in „Firefox Multi-Account Containers“ (Container bearbeiten → Proxy). Entferne ihn dort, oder nimm den Container in Bulkhead aus der Zuweisung. Es kann aber auch eine andere Erweiterung oder eine Proxy-Einstellung von Firefox sein.',

      'health.up': 'aktiv',
      'health.down': 'ausgefallen',
      'health.unknown': 'unbekannt',
      'health.misrouted': 'falscher Ausgang',
      'health.taken': 'anderer Proxy',

      'fp.title': 'Bulkhead Plus – Ausweich-Proxys',
      'fp.sub': 'Pro Container eine Liste von Mullvad-Servern, die bei einem Ausfall der Reihe nach übernehmen',
      'fp.intro1': 'Die Reihenfolge zählt: Eintrag 1 ist der Hauptproxy, die weiteren kommen der Reihe nach dran.',
      'fp.intro2': 'Nach etwa 15 Sekunden Ausfall wechselt Bulkhead Plus automatisch, nur zwischen den gelisteten Mullvad-Servern und nie auf eine direkte Verbindung.',
      'fp.intro3': 'Jeder Wechsel ändert die Ausgangs-IP, du bekommst eine Benachrichtigung.',
      'fp.intro4': 'Läuft ein Ausweich-Proxy, bleibt der Container dort; zurück geht es im Popup mit „Zurück zum ersten“. Antwortet kein Eintrag der Liste, kehrt Bulkhead Plus zu Eintrag 1 zurück und versucht es nach einigen Minuten erneut.',
      'fp.disabled': 'Ausweich-Proxys sind nicht aktiviert. Schalte sie in den Bulkhead-Einstellungen unter „Bulkhead Plus“ ein und lade diese Seite neu.',
      'fp.resolveLater': 'wird beim Speichern aufgelöst',
      'fp.main': ' (Hauptproxy)',
      'fp.up': 'Nach oben',
      'fp.down': 'Nach unten',
      'fp.upOf': '{host} nach oben',
      'fp.downOf': '{host} nach unten',
      'fp.remove': 'Entfernen',
      'fp.none': 'Noch keine Ausweich-Proxys.',
      'fp.current': 'aktuell: {host}',
      'fp.noProxy': 'kein Proxy zugewiesen',
      'fp.confirm.none': 'Dem Container wird Eintrag 1 zugewiesen.',
      'fp.confirm.switch': 'Der aktive Server wird auf Eintrag 1 umgestellt.',
      'fp.saveAnyway': 'Trotzdem speichern',
      'fp.cancel': 'Abbrechen',
      'fp.save': 'Speichern',
      'fp.clear': 'Liste löschen',
      'fp.saved': 'Gespeichert.',
      'fp.empty': 'Die Liste ist leer. Zum Entfernen nutze „Liste löschen“.',
      'fp.tab.list': 'Aus der Serverliste',
      'fp.tab.manual': 'Von Hand',
      'fp.full': 'Mehr als {max} Einträge sind nicht möglich.',
      'fp.ph.socks': 'SOCKS-Name (z. B. de-dus-wg-socks5-101)',
      'fp.ph.ip': 'IP-Adresse (10.x.x.x)',
      'fp.add': 'Hinzufügen',
      'fp.manualHint': 'Notlösung, falls sich der Name nicht auflösen lässt. Bei verbundener Mullvad-App im Terminal: dig +short de-dus-wg-socks5-101.relays.mullvad.net',
      'fp.ph.filter': 'Filter, z. B. de-dus oder Düsseldorf',
      'fp.server': 'Server',
      'fp.noRelays': 'Die Serverliste ist nicht verfügbar. Nutze „Von Hand“.'
    }
  }

  /**
   * Pure lookup: dicts[lang][key], else dicts.en[key], else the key itself;
   * {name} is replaced from vars (unknown placeholders stay as they are).
   * @param {{ en: Record<string, string>, de: Record<string, string> }} dicts
   * @param {string} lang @param {string} key @param {Record<string, unknown>} [vars]
   */
  function lookup (dicts, lang, key, vars) {
    const own = (/** @type {any} */ o, /** @type {string} */ k) => !!o && Object.prototype.hasOwnProperty.call(o, k)
    const s = own(dicts[/** @type {'en' | 'de'} */ (lang)], key)
      ? dicts[/** @type {'en' | 'de'} */ (lang)][key]
      : own(dicts.en, key) ? dicts.en[key] : key
    return s.replace(/\{(\w+)\}/g, (m, name) => vars && own(vars, name) ? String(vars[name]) : m)
  }

  // ---- upstream's strings, English -> German --------------------------------
  // Keys are the text with runs of whitespace collapsed to one space.
  /** @type {Record<string, string>} */
  const UPSTREAM = Object.assign(Object.create(null), {
    // popup
    'Settings': 'Einstellungen',
    'by S4N-T0S': 'von S4N-T0S',
    'Bulkhead is starting up. All traffic is blocked until it finishes.': 'Bulkhead startet. Der gesamte Datenverkehr bleibt blockiert, bis es fertig ist.',
    'Starting up — traffic stays blocked until settings load.': 'Startet — der Datenverkehr bleibt blockiert, bis die Einstellungen geladen sind.',
    'Nothing to manage here — this page sits outside the container system.': 'Hier gibt es nichts zu verwalten — diese Seite liegt außerhalb des Container-Systems.',
    'DNS-over-HTTPS is on — it links your containers back together. Fix it →': 'DNS-over-HTTPS ist an — es verknüpft deine Container wieder miteinander. Jetzt beheben →',
    'Setup unfinished — two about:config settings still to set →': 'Einrichtung unvollständig — zwei about:config-Einstellungen fehlen noch →',
    'No container': 'Kein Container',
    'Private windows': 'Private Fenster',
    'Deleted container': 'Gelöschter Container',
    'another container': 'ein anderer Container',
    'Not protected': 'Nicht geschützt',
    'Private windows use your ordinary connection — private browsing hides nothing from the network. Give them a server of their own and they get the same treatment as everything else.': 'Private Fenster nutzen deine normale Verbindung — privates Surfen verbirgt nichts vor dem Netzwerk. Gib ihnen einen eigenen Server, dann werden sie wie alles andere behandelt.',
    'Tabs outside any container use your ordinary connection, and so do Bulkhead\'s own background requests. Give them a server of their own and they get the same treatment as everything else.': 'Tabs außerhalb von Containern nutzen deine normale Verbindung, ebenso die Hintergrundanfragen von Bulkhead selbst. Gib ihnen einen eigenen Server, dann werden sie wie alles andere behandelt.',
    'Use the Mullvad tunnel exit': 'Mullvad-Tunnelausgang verwenden',
    '10.64.0.1 — follows whatever server the Mullvad app is connected to': '10.64.0.1 — folgt dem Server, mit dem die Mullvad-App verbunden ist',
    'Choose server…': 'Server wählen…',
    'This container uses your ordinary connection. Give it a server of its own, and if that server ever stops working Bulkhead blocks this container instead of letting it fall back.': 'Dieser Container nutzt deine normale Verbindung. Gib ihm einen eigenen Server; fällt dieser aus, blockiert Bulkhead den Container, statt ihn auf die normale Verbindung zurückfallen zu lassen.',
    'Proxy this container': 'Diesen Container über Proxy leiten',
    'not checked yet': 'noch nicht geprüft',
    'Verifying this exit. Traffic here is blocked until it checks out.': 'Dieser Ausgang wird geprüft. Der Datenverkehr hier bleibt blockiert, bis die Prüfung besteht.',
    'This server is not answering.': 'Dieser Server antwortet nicht.',
    'Re-check': 'Erneut prüfen',
    'Checking…': 'Prüfe…',
    'Change server': 'Server ändern',
    'Change': 'Ändern',
    'Stop proxying': 'Proxy beenden',
    'Use direct': 'Direkt verbinden',
    'Remove this exit — traffic here goes over your ordinary connection': 'Diesen Ausgang entfernen — der Datenverkehr hier läuft dann über deine normale Verbindung',
    '‹ Back': '‹ Zurück',
    'Exit for private windows': 'Ausgang für private Fenster',
    'Exit for default traffic': 'Ausgang für Standard-Datenverkehr',
    'Loading server list…': 'Lade Serverliste…',
    'Could not load the Mullvad server list. Check the Mullvad app is connected. Custom exits are still listed below.': 'Die Mullvad-Serverliste konnte nicht geladen werden. Prüfe, ob die Mullvad-App verbunden ist. Eigene Ausgänge sind unten weiterhin aufgeführt.',
    'Assignment failed.': 'Zuweisung fehlgeschlagen.',

    // blocked page
    'Blocked — Bulkhead': 'Blockiert — Bulkhead',
    'Bulkhead stopped this page loading': 'Bulkhead hat das Laden dieser Seite gestoppt',
    'Nothing was sent.': 'Es wurde nichts gesendet.',
    'Bulkhead cancelled this request inside Firefox, so your real address was never used for it.': 'Bulkhead hat diese Anfrage innerhalb von Firefox abgebrochen, deine echte Adresse wurde dafür also nie verwendet.',
    'Container': 'Container',
    'Reason': 'Grund',
    'Requested': 'Angefragt',
    'Re-check and retry': 'Erneut prüfen und wiederholen',
    'Try again': 'Nochmal versuchen',
    'Nothing to do — the page will load on its own once the check passes, usually within a second or two. Bulkhead checks a container\'s server before it lets anything through, and this check has not finished. Normal right after Firefox starts or after Mullvad reconnects.': 'Du musst nichts tun — die Seite lädt von selbst, sobald die Prüfung besteht, meist nach ein bis zwei Sekunden. Bulkhead prüft den Server eines Containers, bevor es etwas durchlässt, und diese Prüfung ist noch nicht fertig. Normal direkt nach dem Start von Firefox oder nach einer Neuverbindung von Mullvad.',
    'Check this container\'s server is running — for a Mullvad exit, that the app is connected — then press Re-check and retry. The server did not answer, so Bulkhead cancelled the request rather than let Firefox find another way out. On a Mullvad exit this often clears by itself — its servers go quiet for a few seconds on every reconnect.': 'Prüfe, ob der Server dieses Containers läuft — bei einem Mullvad-Ausgang, ob die App verbunden ist — und drücke dann „Erneut prüfen und wiederholen“. Der Server hat nicht geantwortet, deshalb hat Bulkhead die Anfrage abgebrochen, statt Firefox einen anderen Weg nach draußen finden zu lassen. Bei einem Mullvad-Ausgang erledigt sich das oft von selbst — die Server sind bei jeder Neuverbindung ein paar Sekunden still.',
    'Press Re-check and retry — if it keeps happening, pick a different server in Settings. The server answered, but traffic came out at a different exit than the one you chose.': 'Drücke „Erneut prüfen und wiederholen“ — wenn es weiter passiert, wähle in den Einstellungen einen anderen Server. Der Server hat geantwortet, aber der Datenverkehr kam an einem anderen Ausgang heraus als dem gewählten.',
    'Turn off the other proxy for this container, then press Try again. Another proxy, most likely another extension, took this request off your server, so Bulkhead stopped it. Your server is fine. To use the other proxy here instead, stop proxying this container in Bulkhead.': 'Schalte den anderen Proxy für diesen Container ab und drücke dann „Nochmal versuchen“. Ein anderer Proxy, wahrscheinlich eine andere Erweiterung, hat diese Anfrage von deinem Server weggeholt, deshalb hat Bulkhead sie gestoppt. Dein Server ist in Ordnung. Willst du stattdessen den anderen Proxy hier nutzen, beende in Bulkhead das Proxying für diesen Container.',
    'Turn off any proxy another extension sets for all of Firefox or for requests outside containers, then press Re-check and retry. Once it is off, this page also loads on its own within about a minute. That proxy took the check on this container\'s server, so Bulkhead cannot confirm where the container\'s traffic would go, and blocks it instead.': 'Schalte jeden Proxy ab, den eine andere Erweiterung für ganz Firefox oder für Anfragen außerhalb von Containern setzt, und drücke dann „Erneut prüfen und wiederholen“. Sobald er aus ist, lädt diese Seite auch von selbst innerhalb von etwa einer Minute. Dieser Proxy hat die Prüfung auf dem Server dieses Containers abgefangen, deshalb kann Bulkhead nicht bestätigen, wohin der Datenverkehr des Containers ginge, und blockiert ihn stattdessen.',
    'Nothing to do — the page will load on its own once Bulkhead has finished starting, usually within a second or two. Firefox had only just started and Bulkhead had not finished loading its settings. Until it has, it blocks everything rather than guess which containers are meant to be protected.': 'Du musst nichts tun — die Seite lädt von selbst, sobald Bulkhead fertig gestartet ist, meist nach ein bis zwei Sekunden. Firefox war gerade erst gestartet und Bulkhead hatte seine Einstellungen noch nicht geladen. Bis dahin blockiert es alles, statt zu raten, welche Container geschützt werden sollen.',
    'If this keeps happening on a site you trust, turn off Strict mode in Bulkhead\'s settings. Firefox did not say which container this request belonged to, so there was no way to tell whether it came from a protected one.': 'Wenn das auf einer Seite, der du vertraust, immer wieder passiert, schalte den Strikten Modus in den Bulkhead-Einstellungen ab. Firefox hat nicht gesagt, zu welchem Container diese Anfrage gehörte, deshalb ließ sich nicht feststellen, ob sie aus einem geschützten kam.',
    'Nothing to do — this was not a page you asked for. Firefox was connecting to a site in advance, in case you clicked something. Those early connections do not reliably say which container they belong to, so Strict mode turns them away.': 'Du musst nichts tun — das war keine Seite, die du aufgerufen hast. Firefox hat sich vorab mit einer Seite verbunden, falls du etwas anklickst. Diese frühen Verbindungen sagen nicht verlässlich, zu welchem Container sie gehören, deshalb weist der Strikte Modus sie ab.',
    'Open Settings and pick a server for this container. It is set to be protected, but there is no working server saved for it, so there is nowhere for its traffic to go.': 'Öffne die Einstellungen und wähle einen Server für diesen Container. Er soll geschützt werden, aber es ist kein funktionierender Server für ihn gespeichert, der Datenverkehr kann also nirgendwohin.',
    'Press Re-check and retry. Something went wrong inside Bulkhead itself, and it blocked rather than let traffic through — so nothing escaped. If it keeps happening, "Recently blocked" in Settings has the details worth reporting.': 'Drücke „Erneut prüfen und wiederholen“. In Bulkhead selbst ist etwas schiefgegangen und es hat blockiert, statt Datenverkehr durchzulassen — es ist also nichts entkommen. Wenn es weiter passiert, stehen unter „Zuletzt blockiert“ in den Einstellungen die Details, die sich zu melden lohnen.',
    'Press Re-check and retry. Bulkhead blocked this request but did not record why.': 'Drücke „Erneut prüfen und wiederholen“. Bulkhead hat diese Anfrage blockiert, aber nicht festgehalten, warum.',
    'If the Mullvad app is connected and this keeps failing, close Firefox completely and open it yourself. None of your Mullvad servers is answering, which is what a Firefox outside the tunnel looks like: one opened by an app that Mullvad\'s split tunnelling excludes (a link clicked in Steam, say). Tabs with no server set are then on your real connection.': 'Wenn die Mullvad-App verbunden ist und das immer wieder fehlschlägt, schließe Firefox vollständig und öffne es selbst. Keiner deiner Mullvad-Server antwortet, so sieht ein Firefox außerhalb des Tunnels aus: einer, den eine App geöffnet hat, die vom Split-Tunneling von Mullvad ausgenommen ist (zum Beispiel ein in Steam angeklickter Link). Tabs ohne gesetzten Server laufen dann über deine echte Verbindung.',
    'This page will not load on its own while the other proxy holds the route.': 'Diese Seite lädt nicht von selbst, solange der andere Proxy die Route hält.',
    'The check failed. This page will still load on its own once one passes.': 'Die Prüfung ist fehlgeschlagen. Diese Seite lädt trotzdem von selbst, sobald eine besteht.',
    'This container no longer has a server set.': 'Für diesen Container ist kein Server mehr gesetzt.',
    'This request had no container, so there is nothing to re-check. Turn off Strict mode in Settings if you need it through.': 'Diese Anfrage hatte keinen Container, es gibt also nichts erneut zu prüfen. Schalte den Strikten Modus in den Einstellungen ab, wenn du sie durchlassen willst.',
    'Exit is back — reload page': 'Ausgang ist wieder da — Seite neu laden',
    'Exit is back': 'Ausgang ist wieder da',
    'Press Try again to load the page.': 'Drücke „Nochmal versuchen“, um die Seite zu laden.',
    'Press Re-check and retry to load the page.': 'Drücke „Erneut prüfen und wiederholen“, um die Seite zu laden.',
    'no proxy at all': 'gar kein Proxy',

    // fmt.js
    'just now': 'gerade eben',
    'Protected': 'Geschützt',
    'Blocked — server down': 'Blockiert — Server ausgefallen',
    'Blocked — wrong exit': 'Blockiert — falscher Ausgang',
    'Blocked — checking': 'Blockiert — wird geprüft',
    'Blocked — another proxy': 'Blockiert — anderer Proxy',
    'Blocked — unknown state': 'Blockiert — unbekannter Zustand',
    'Nothing answered at this server. Usually that means the Mullvad app is not connected.': 'An diesem Server hat nichts geantwortet. Meist heißt das, dass die Mullvad-App nicht verbunden ist.',
    'Could not find this server\'s address. Usually that means the Mullvad app is not connected.': 'Die Adresse dieses Servers wurde nicht gefunden. Meist heißt das, dass die Mullvad-App nicht verbunden ist.',
    'This server answered with an error.': 'Dieser Server hat mit einem Fehler geantwortet.',
    'This server did not answer in time.': 'Dieser Server hat nicht rechtzeitig geantwortet.',
    'This server refused the connection. Usually that means Firefox reached it from outside the Mullvad tunnel.': 'Dieser Server hat die Verbindung abgelehnt. Meist heißt das, dass Firefox ihn von außerhalb des Mullvad-Tunnels erreicht hat.',
    'This server rejected the connection.': 'Dieser Server hat die Verbindung zurückgewiesen.',
    'The connection to this server was dropped part way through.': 'Die Verbindung zu diesem Server wurde mittendrin getrennt.',
    'This server refused to open the connection.': 'Dieser Server hat sich geweigert, die Verbindung aufzubauen.',
    'The connection to this server ended before it finished.': 'Die Verbindung zu diesem Server endete, bevor sie fertig war.',
    'Nothing answered at this server. Check it is running, on that port.': 'An diesem Server hat nichts geantwortet. Prüfe, ob er läuft, und zwar auf diesem Port.',
    'Could not find this server\'s address. Check the hostname, or use an IP address.': 'Die Adresse dieses Servers wurde nicht gefunden. Prüfe den Hostnamen oder nutze eine IP-Adresse.',
    'This server refused the username and password saved for it.': 'Dieser Server hat den dafür gespeicherten Benutzernamen und das Passwort abgelehnt.',
    'This server rejected the connection. If it needs a username and password, check them.': 'Dieser Server hat die Verbindung zurückgewiesen. Braucht er Benutzername und Passwort, prüfe sie.',
    'The connection to this server was dropped part way through. Check it is still running.': 'Die Verbindung zu diesem Server wurde mittendrin getrennt. Prüfe, ob er noch läuft.',
    'This server refused to open the connection. Check it is running, on that port.': 'Dieser Server hat sich geweigert, die Verbindung aufzubauen. Prüfe, ob er läuft, und zwar auf diesem Port.',
    'Traffic came out at a different server than the one set for this container.': 'Der Datenverkehr kam an einem anderen Server heraus als dem, der für diesen Container gesetzt ist.',
    'This server could not be reached.': 'Dieser Server war nicht erreichbar.',
    'The connection to this server failed.': 'Die Verbindung zu diesem Server ist fehlgeschlagen.',
    'Server not answering': 'Server antwortet nicht',
    'Server not checked yet': 'Server noch nicht geprüft',
    'Came out at the wrong server': 'Am falschen Server herausgekommen',
    'Another proxy took over': 'Ein anderer Proxy hat übernommen',
    'Another proxy took the check': 'Ein anderer Proxy hat die Prüfung abgefangen',
    'Bulkhead was still starting': 'Bulkhead startete noch',
    'No container given': 'Kein Container angegeben',
    'Speculative connection': 'Spekulative Verbindung',
    'No server set': 'Kein Server gesetzt',
    'Bulkhead error — blocked to be safe': 'Bulkhead-Fehler — sicherheitshalber blockiert',
    'Mullvad tunnel exit': 'Mullvad-Tunnelausgang',
    'custom exit': 'eigener Ausgang',
    'Custom exit': 'Eigener Ausgang',

    // picker
    'Search country, city or server': 'Land, Stadt oder Server suchen',
    'Mullvad-owned': 'Mullvad-eigen',
    'owned': 'eigen',
    'Runs on Mullvad-owned hardware': 'Läuft auf Hardware von Mullvad',
    'Keep looking': 'Weitersuchen',
    'Share anyway': 'Trotzdem teilen',
    'follows the app’s server': 'folgt dem Server der App',
    'Routes through 10.64.0.1, the SOCKS endpoint of whatever server the Mullvad app is connected to. Unreachable — and therefore blocked — whenever the app is off.': 'Läuft über 10.64.0.1, den SOCKS-Endpunkt des Servers, mit dem die Mullvad-App verbunden ist. Nicht erreichbar — und damit blockiert —, solange die App aus ist.',
    'Quick picks': 'Schnellauswahl',
    'Custom exits': 'Eigene Ausgänge',
    'No servers match.': 'Keine passenden Server.',

    // options page
    'Bulkhead — settings': 'Bulkhead — Einstellungen',
    'Every container gets its own exit, or nothing gets out': 'Jeder Container bekommt seinen eigenen Ausgang, sonst kommt nichts raus',
    'Two settings to set by hand': 'Zwei Einstellungen von Hand setzen',
    'confirmed': 'bestätigt',
    'Show': 'Anzeigen',
    'Hide': 'Ausblenden',
    'Two Firefox settings close gaps no extension can reach. There is no API for them — set once, by hand, in': 'Zwei Firefox-Einstellungen schließen Lücken, die keine Erweiterung erreichen kann. Dafür gibt es keine API — einmal von Hand setzen, in',
    'set to': 'setzen auf',
    'Copy name': 'Namen kopieren',
    'Copied': 'Kopiert',
    'Defence in depth. As of Firefox 154 a failed container exit does not fall back to a direct connection for ordinary page loads, but that gating has changed between versions and this is one line to set.': 'Mehrfach abgesichert. Ab Firefox 154 fällt ein ausgefallener Container-Ausgang bei normalen Seitenaufrufen nicht mehr auf eine direkte Verbindung zurück, aber diese Regel hat sich zwischen Versionen schon geändert, und das hier ist nur eine Zeile.',
    'Turns off DNS-over-HTTPS. Sounds backwards, and it isn\'t: with DoH on, every container resolves names through the same provider over your ordinary connection, which ties your containers straight back together. With it off, each container\'s own Mullvad server does its lookups.': 'Schaltet DNS-over-HTTPS ab. Klingt verkehrt, ist es aber nicht: Mit DoH löst jeder Container Namen über denselben Anbieter über deine normale Verbindung auf, was deine Container direkt wieder miteinander verknüpft. Ohne DoH macht der eigene Mullvad-Server jedes Containers die Abfragen.',
    'The trade-off: tabs that aren\'t going through Bulkhead will use whatever your computer normally uses for lookups. While the Mullvad app is running that is inside the tunnel; while it isn\'t, that is your internet provider.': 'Der Preis dafür: Tabs, die nicht über Bulkhead laufen, nutzen das, was dein Computer sonst für Namensabfragen verwendet. Solange die Mullvad-App läuft, geschieht das im Tunnel; sonst ist es dein Internetanbieter.',
    'DNS-over-HTTPS is active — Firefox answered a lookup from a trusted recursive resolver, so this pref is not at 5.': 'DNS-over-HTTPS ist aktiv — Firefox hat eine Abfrage von einem vertrauenswürdigen rekursiven Resolver beantworten lassen, die Einstellung steht also nicht auf 5.',
    'No DoH seen on the last check. Firefox exposes no way to read this pref directly, so this is not a confirmation — only the absence of a warning.': 'Bei der letzten Prüfung wurde kein DoH gesehen. Firefox bietet keine Möglichkeit, diese Einstellung direkt zu lesen, das ist also keine Bestätigung — nur das Fehlen einer Warnung.',
    'Open a new tab → type': 'Neuen Tab öffnen → eingeben:',
    '→ accept the warning → paste the name → set the value. Repeat for the second one.': '→ Warnung akzeptieren → Namen einfügen → Wert setzen. Für die zweite Einstellung wiederholen.',
    'Both are set — I checked in about:config': 'Beide sind gesetzt — ich habe in about:config nachgesehen',
    'What Bulkhead can\'t protect you from': 'Wovor Bulkhead dich nicht schützen kann',
    'Pages on addons.mozilla.org and other sites Firefox hides from extensions. Bulkhead routes them through the container\'s server, but can\'t block them.': 'Seiten auf addons.mozilla.org und andere Seiten, die Firefox vor Erweiterungen verbirgt. Bulkhead leitet sie über den Server des Containers, kann sie aber nicht blockieren.',
    'All your containers sharing one DNS provider. That is what the second setting above is for.': 'Alle deine Container, die sich einen DNS-Anbieter teilen. Dafür ist die zweite Einstellung oben da.',
    'Bulkhead being switched off, crashed or uninstalled. Nothing protects you then.': 'Bulkhead, wenn es ausgeschaltet, abgestürzt oder deinstalliert ist. Dann schützt dich nichts.',
    'Anything that leaves Firefox entirely: other browsers, apps, your operating system.': 'Alles, was Firefox ganz verlässt: andere Browser, Apps, dein Betriebssystem.',
    'There is deliberately no “test for leaks” button: three detectors were built for one, and all three answered the same with the failover pref in either position — a check that can say': 'Es gibt bewusst keinen Knopf „Auf Lecks testen“: Drei Detektoren wurden dafür gebaut, und alle drei antworteten gleich, egal wie die Failover-Einstellung stand — eine Prüfung, die',
    'safe': 'sicher',
    'when it cannot tell is worse than no check. What Bulkhead does instead is keep checking. Each container you have set up is tested against': 'sagen kann, obwohl sie es nicht wissen kann, ist schlechter als keine Prüfung. Stattdessen prüft Bulkhead laufend. Jeder eingerichtete Container wird getestet gegen',
    '— through that container\'s own server — about every ten minutes, and about every thirty seconds while something is wrong. Each check is a few seconds apart from the others on purpose, so they cannot be lined up with each other. If traffic comes out anywhere but the server you chose, that container is blocked.': '— über den eigenen Server des Containers — etwa alle zehn Minuten, und etwa alle dreißig Sekunden, solange etwas nicht stimmt. Die Prüfungen liegen absichtlich ein paar Sekunden auseinander, damit man sie nicht miteinander in Beziehung setzen kann. Kommt der Datenverkehr irgendwo anders heraus als am gewählten Server, wird dieser Container blockiert.',
    'Containers': 'Container',
    'Re-check all': 'Alle erneut prüfen',
    'Server': 'Server',
    'Status': 'Status',
    'You don\'t have any containers yet.': 'Du hast noch keine Container.',
    'Containers keep cookies and logins apart, so a work tab and a personal tab can be signed in to the same site as two different people. Bulkhead pins each one to its own Mullvad exit and blocks it whenever that exit is not confirmed working. The two rows above cover everything outside a container.': 'Container halten Cookies und Logins getrennt, sodass ein Arbeits-Tab und ein privater Tab auf derselben Seite als zwei verschiedene Personen angemeldet sein können. Bulkhead bindet jeden an einen eigenen Mullvad-Ausgang und blockiert ihn, sobald dieser Ausgang nicht als funktionierend bestätigt ist. Die zwei Zeilen oben decken alles außerhalb von Containern ab.',
    'To make one: open a new tab and press and hold the': 'Um einen anzulegen: Öffne einen neuen Tab und halte die Taste',
    'button, or install Multi-Account Containers.': 'gedrückt, oder installiere Multi-Account Containers.',
    'Protection': 'Schutz',
    'Strict mode': 'Strikter Modus',
    'Blocks requests when Firefox doesn\'t say which container they came from, and the connections Firefox makes to links before you click them.': 'Blockiert Anfragen, bei denen Firefox nicht sagt, aus welchem Container sie kommen, und die Verbindungen, die Firefox zu Links aufbaut, bevor du sie anklickst.',
    'Turning this off lets those requests use your ordinary connection instead.': 'Schaltest du das ab, nutzen diese Anfragen stattdessen deine normale Verbindung.',
    'That is fine for most browsing, but it is a real gap. A container whose server is down stays blocked either way.': 'Das ist für das meiste Surfen in Ordnung, aber es ist eine echte Lücke. Ein Container, dessen Server ausgefallen ist, bleibt in jedem Fall blockiert.',
    'Allow loopback addresses': 'Loopback-Adressen erlauben',
    'Lets requests to this computer — localhost, 127.0.0.1, ::1 — through even while a container is blocked. Apps that finish a sign-in on a local port need this; the traffic cannot leave your machine, and no name lookup is involved. With Firefox\'s default settings these are never sent through a proxy anyway, so this only opens the killswitch for them.': 'Lässt Anfragen an diesen Computer — localhost, 127.0.0.1, ::1 — auch dann durch, wenn ein Container blockiert ist. Apps, die eine Anmeldung über einen lokalen Port abschließen, brauchen das; der Datenverkehr kann deinen Rechner nicht verlassen, und es ist keine Namensauflösung beteiligt. Mit den Standardeinstellungen von Firefox werden sie ohnehin nie über einen Proxy geschickt, das öffnet den Notaus also nur für sie.',
    'A blocked container\'s pages can then still reach services listening locally.': 'Seiten eines blockierten Containers können dann trotzdem lokal lauschende Dienste erreichen.',
    'Leave it off unless something you use needs it.': 'Lass es aus, außer etwas, das du benutzt, braucht es.',
    'Browser hardening': 'Browser-Härtung',
    'Closes two leak paths at the source: WebRTC is forced through the proxy, and prefetch — Firefox connecting to links before you click — is switched off entirely.': 'Schließt zwei Leckpfade an der Quelle: WebRTC wird durch den Proxy gezwungen, und Prefetch — Firefox verbindet sich mit Links, bevor du klickst — wird ganz abgeschaltet.',
    'This usually stops browser video calls working': 'Das legt meist Videoanrufe im Browser lahm',
    '— Meet, Jitsi, Discord in a tab; turn it off if you need one. Whole-browser settings, not per-container, and they are restored exactly as they were.': '— Meet, Jitsi, Discord im Tab; schalte es ab, wenn du einen brauchst. Es sind Einstellungen für den ganzen Browser, nicht pro Container, und sie werden genau so wiederhergestellt, wie sie waren.',
    'WebRTC routing': 'WebRTC-Routing',
    'Prefetch / prerender': 'Prefetch / Prerender',
    'Mullvad server list': 'Mullvad-Serverliste',
    'Refresh': 'Aktualisieren',
    'Refreshing…': 'Aktualisiere…',
    'Your own SOCKS5 servers — an SSH tunnel, a server you are trying out. They are held to the same rule as every Mullvad exit: checked by fetching': 'Deine eigenen SOCKS5-Server — ein SSH-Tunnel, ein Server, den du ausprobierst. Für sie gilt dieselbe Regel wie für jeden Mullvad-Ausgang: Geprüft wird durch Abrufen von',
    'through the server itself, blocked whenever that check fails or does not travel through it. What no check can tell you is where a foreign exit comes out — “Protected” on one of these means it answered, not that anyone vouched for it.': 'über den Server selbst; blockiert wird, sobald diese Prüfung fehlschlägt oder nicht über ihn läuft. Was keine Prüfung verraten kann, ist, wo ein fremder Ausgang herauskommt — „Geschützt“ heißt bei einem davon nur, dass er geantwortet hat, nicht, dass jemand für ihn bürgt.',
    'Name': 'Name',
    'Host — 127.0.0.1': 'Host — 127.0.0.1',
    'Host': 'Host',
    'Port': 'Port',
    'Username': 'Benutzername',
    'Password': 'Passwort',
    'Password — unchanged': 'Passwort — unverändert',
    'Add': 'Hinzufügen',
    'Cancel': 'Abbrechen',
    'Save': 'Speichern',
    'Saving…': 'Speichere…',
    'Edit': 'Bearbeiten',
    'Delete': 'Löschen',
    'credentials': 'Zugangsdaten',
    'A hostname here is looked up by your system resolver on every connection — use an IP address where you can. Credentials are stored in this Firefox profile unencrypted, and go only to the server itself — in the clear, because SOCKS5 offers nothing better. When editing, an empty password box keeps the saved one; clear the username to drop both.': 'Ein Hostname wird hier bei jeder Verbindung von deinem System-Resolver aufgelöst — nutze eine IP-Adresse, wo es geht. Zugangsdaten werden unverschlüsselt in diesem Firefox-Profil gespeichert und gehen nur an den Server selbst — im Klartext, weil SOCKS5 nichts Besseres bietet. Beim Bearbeiten behält ein leeres Passwortfeld das gespeicherte; leere den Benutzernamen, um beides zu entfernen.',
    'Recently blocked': 'Zuletzt blockiert',
    'kept in memory only · cleared when Firefox closes': 'nur im Arbeitsspeicher · wird beim Schließen von Firefox gelöscht',
    'Clear': 'Leeren',
    'Nothing blocked yet.': 'Noch nichts blockiert.',
    'Time': 'Zeit',
    'Why': 'Warum',
    'Type': 'Typ',
    'Request': 'Anfrage',
    'source': 'Quellcode',
    'not affiliated with Mullvad VPN AB': 'nicht mit Mullvad VPN AB verbunden',
    'Close': 'Schließen',
    'From Mullvad:': 'Von Mullvad:',
    'via public API': 'über die öffentliche API',
    'Not fetched yet. Loads when you choose a server.': 'Noch nicht abgerufen. Wird geladen, sobald du einen Server wählst.',
    'Choose exit': 'Ausgang wählen',
    'Choose another…': 'Anderen wählen…',
    'nothing else uses it': 'wird sonst von nichts verwendet',
    'Tunnel exit': 'Tunnelausgang',
    'Not set': 'Nicht gesetzt',
    'Copy about:addons': 'about:addons kopieren',
    'Copied — paste in a new tab': 'Kopiert — in einem neuen Tab einfügen',
    'Firefox hides private windows from extensions until you allow it.': 'Firefox verbirgt private Fenster vor Erweiterungen, bis du es erlaubst.',
    'Private windows are assigned, but Bulkhead is not allowed to run in them — so they are browsing unprotected. Open about:addons → Bulkhead → Details and turn on "Run in Private Windows".': 'Private Fenster sind zugewiesen, aber Bulkhead darf darin nicht laufen — sie surfen also ungeschützt. Öffne about:addons → Bulkhead → Details und schalte „In privaten Fenstern ausführen“ ein.',
    'It still answers, so traffic is flowing for now.': 'Er antwortet noch, der Datenverkehr fließt also vorerst.',
    'Its traffic is blocked while the check runs.': 'Sein Datenverkehr ist blockiert, solange die Prüfung läuft.',
    'Its traffic is blocked: it came out at the wrong server.': 'Sein Datenverkehr ist blockiert: Er kam am falschen Server heraus.',
    'Its traffic is blocked: another proxy took its check.': 'Sein Datenverkehr ist blockiert: Ein anderer Proxy hat seine Prüfung abgefangen.',
    'Its traffic stays blocked until you move it.': 'Sein Datenverkehr bleibt blockiert, bis du ihn umziehst.',
    'It is not answering, so its traffic is blocked.': 'Er antwortet nicht, deshalb ist sein Datenverkehr blockiert.',
    'No free server nearby to move it to.': 'Kein freier Server in der Nähe, auf den er sich umziehen ließe.',
    'Could not delete this exit.': 'Dieser Ausgang konnte nicht gelöscht werden.',
    'Could not save this exit.': 'Dieser Ausgang konnte nicht gespeichert werden.',

    // health details written by the background page
    'The last check did not travel this server. Checking again.': 'Die letzte Prüfung lief nicht über diesen Server. Prüfe erneut.',
    'A different server carried the check, not this one.': 'Ein anderer Server hat die Prüfung getragen, nicht dieser.',
    'The check bypassed this server entirely, so it is not carrying traffic.': 'Die Prüfung hat diesen Server komplett umgangen, er leitet also keinen Datenverkehr weiter.',
    'Traffic came out somewhere that is not a Mullvad server.': 'Der Datenverkehr kam an einer Stelle heraus, die kein Mullvad-Server ist.',
    'The last check came out at a different server. Checking again.': 'Die letzte Prüfung kam an einem anderen Server heraus. Prüfe erneut.',
    'Turn off any proxy another extension sets for all of Firefox or for requests outside containers. It took the check meant for this server.': 'Schalte jeden Proxy ab, den eine andere Erweiterung für ganz Firefox oder für Anfragen außerhalb von Containern setzt. Er hat die Prüfung abgefangen, die für diesen Server gedacht war.',

    // errors from the background page
    'bad assignment': 'Ungültige Zuweisung',
    'That custom exit no longer exists.': 'Dieser eigene Ausgang existiert nicht mehr.',
    'Refused an unroutable proxy configuration.': 'Eine nicht routbare Proxy-Konfiguration wurde abgelehnt.',
    'A custom exit needs a host — an IP address or a name, nothing else.': 'Ein eigener Ausgang braucht einen Host — eine IP-Adresse oder einen Namen, sonst nichts.',
    'Port must be a number from 1 to 65535.': 'Der Port muss eine Zahl von 1 bis 65535 sein.',
    'A password needs a username too.': 'Zu einem Passwort gehört auch ein Benutzername.',
    'That exit no longer exists. It may have been deleted in another tab.': 'Dieser Ausgang existiert nicht mehr. Er wurde vielleicht in einem anderen Tab gelöscht.',
    'The username changed, so the password has to be entered again.': 'Der Benutzername hat sich geändert, deshalb muss das Passwort neu eingegeben werden.',
    'This exit is still assigned. Move those containers to another server first.': 'Dieser Ausgang ist noch zugewiesen. Setze diese Container zuerst auf einen anderen Server.',
    // upstream notifications
    'DNS-over-HTTPS is switched on': 'DNS-over-HTTPS ist eingeschaltet',
    'Every container is resolving names through one provider over your main connection, which links them back together. Set network.trr.mode to 5 in about:config.': 'Jeder Container löst Namen über einen einzigen Anbieter über deine Hauptverbindung auf, was sie wieder miteinander verknüpft. Setze network.trr.mode in about:config auf 5.',
    // badge titles
    'Blocked — verifying this exit. Nothing is being sent direct.': 'Blockiert — dieser Ausgang wird geprüft. Nichts wird direkt gesendet.',
    'Not protected — no exit assigned here': 'Nicht geschützt — hier ist kein Ausgang zugewiesen'
  })

  // ---- patterns for upstream strings with variables -------------------------
  // Each: [anchored regex, (match, tr) => German text or null]. `tr` translates
  // a captured piece that is itself one of upstream's strings; it returns the
  // piece unchanged when it is not (a name, an address, a raw error).

  // the built-in contexts, which are the only names the blocked page's
  // container field may translate
  const CONTEXT_NAMES = Object.assign(Object.create(null), {
    'No container': 'Kein Container',
    'Private windows': 'Private Fenster'
  })
  const BUILTIN_NAMES = Object.assign(Object.create(null), CONTEXT_NAMES, {
    'another container': 'ein anderer Container'
  })

  /** "A, B and C": translate the joiner, and the built-in names inside it. */
  function nameList (/** @type {string} */ s) {
    return s.split(/(, | and )/).map((p, i) => {
      if (i % 2 === 1) return p === ' and ' ? ' und ' : p
      return BUILTIN_NAMES[p] || p
    }).join('')
  }

  /** @type {Array<[RegExp, (m: RegExpExecArray, tr: (s: string) => string) => string | null]>} */
  const PATTERNS = [
    [/^(\d+)s ago$/, m => `vor ${m[1]} s`],
    [/^(\d+)m ago$/, m => `vor ${m[1]} min`],
    [/^(\d+)h ago$/, m => `vor ${m[1]} Std.`],
    [/^(\d+)d ago$/, m => `vor ${m[1]} Tg.`],
    [/^exit (\S+)$/, m => `Ausgang ${m[1]}`],
    [/^verified (.+)$/, (m, tr) => `geprüft ${tr(m[1])}`],
    [/^checked (.+)$/, (m, tr) => `geprüft ${tr(m[1])}`],
    [/^last checked (.+)$/, (m, tr) => `zuletzt geprüft ${tr(m[1])}`],
    [/^updated (.+)$/, (m, tr) => `aktualisiert ${tr(m[1])}`],
    [/^(\d+) active servers$/, m => `${m[1]} aktive Server`],
    [/^Exit for (.+)$/, m => `Ausgang für ${m[1]}`],
    [/^used by (.+)$/, m => `verwendet von ${nameList(m[1])}`],
    [/^Used by (.+)$/, m => `Verwendet von ${nameList(m[1])}`],
    [/^Share (.+)\?$/, m => `${m[1]} teilen?`],
    [/^Already used by (.+)\. Share it and (all of them|both) come out at the same address, which links them together\.$/,
      m => `Wird bereits von ${nameList(m[1])} verwendet. Wenn du ihn teilst, kommen ${m[2] === 'both' ? 'beide' : 'alle'} an derselben Adresse heraus, was sie miteinander verknüpft.`],
    [/^Favourite (.+)$/, m => `${m[1]} als Favorit`],
    [/^Move to (.+)$/, m => `Umziehen auf ${m[1]}`],
    [/^\(want (.+)\)$/, m => `(erwartet: ${m[1]})`],
    [/^— controlled elsewhere \((.+)\)$/, m => `— anderweitig gesteuert (${m[1]})`],
    [/^Bulkhead did not answer: (.+)$/, m => `Bulkhead hat nicht geantwortet: ${m[1]}`],
    [/^Bulkhead could not load: (.+)$/, m => `Bulkhead konnte nicht geladen werden: ${m[1]}`],
    [/^Bulkhead could not read its own settings: (.+)$/, m => `Bulkhead konnte seine eigenen Einstellungen nicht lesen: ${m[1]}`],
    [/^Cannot read settings: (.+) — retrying\.$/, m => `Einstellungen nicht lesbar: ${m[1]} — neuer Versuch.`],
    [/^Could not load the server list: (.+)$/, m => `Die Serverliste konnte nicht geladen werden: ${m[1]}`],
    [/^Unknown server (\S+)\.$/, m => `Unbekannter Server ${m[1]}.`],
    [/^Could not look up (\S+)\. DNS-over-HTTPS is switched on, and at its strictest setting Firefox will not ask Mullvad's resolver — so this name cannot be found\. Set network\.trr\.mode to 5 \(the setup card in Settings walks through it\), then try again\.$/,
      m => `${m[1]} konnte nicht aufgelöst werden. DNS-over-HTTPS ist eingeschaltet, und in der strengsten Stufe fragt Firefox den Resolver von Mullvad nicht — dieser Name lässt sich also nicht finden. Setze network.trr.mode auf 5 (die Einrichtungskarte in den Einstellungen führt dich durch), dann versuche es erneut.`],
    [/^Could not look up (\S+)\. Check the Mullvad app is connected — these names only exist inside the tunnel\.$/,
      m => `${m[1]} konnte nicht aufgelöst werden. Prüfe, ob die Mullvad-App verbunden ist — diese Namen gibt es nur im Tunnel.`],
    [/^(\S+) was answered from outside the tunnel, so it was refused\. DNS-over-HTTPS is switched on — set network\.trr\.mode to 5 \(the setup card in Settings walks through it\), then try again\.$/,
      m => `${m[1]} wurde von außerhalb des Tunnels beantwortet und deshalb abgelehnt. DNS-over-HTTPS ist eingeschaltet — setze network.trr.mode auf 5 (die Einrichtungskarte in den Einstellungen führt dich durch), dann versuche es erneut.`],
    [/^(\S+) was answered from outside the tunnel, so it was refused\. Check the Mullvad app is connected\.$/,
      m => `${m[1]} wurde von außerhalb des Tunnels beantwortet und deshalb abgelehnt. Prüfe, ob die Mullvad-App verbunden ist.`],
    [/^Still blocked\.(?: (.+))?$/, (m, tr) => m[1] ? `Weiterhin blockiert. ${tr(m[1])}` : 'Weiterhin blockiert.'],
    [/^Bulkhead is still starting\.(?: It cannot read its settings: (.+))?$/, m => m[1] ? `Bulkhead startet noch. Es kann seine Einstellungen nicht lesen: ${m[1]}` : 'Bulkhead startet noch.'],
    // the rerouted explanation with the route appended
    [/^(.+) The other route: (.+)\.$/, (m, tr) => {
      const head = tr(m[1])
      if (head === m[1]) return null
      return `${head} Die andere Route: ${m[2] === 'no proxy at all' ? 'gar kein Proxy' : m[2]}.`
    }],
    // popup status line (screen readers)
    [/^(.+): blocked, another proxy tried to take this tab's traffic\.$/, m => `${m[1]}: blockiert, ein anderer Proxy wollte den Datenverkehr dieses Tabs übernehmen.`],
    [/^(.+): protected via (.+)\.$/, (m, tr) => `${m[1]}: geschützt über ${tr(m[2])}.`],
    [/^(.+): not protected\. Traffic uses your ordinary connection\.$/, m => `${m[1]}: nicht geschützt. Der Datenverkehr nutzt deine normale Verbindung.`],
    [/^(.+): (Blocked — .+)\. Nothing is being sent direct\.$/, (m, tr) => {
      const label = tr(m[2])
      return label === m[2] ? null : `${m[1]}: ${label}. Es wird nichts direkt gesendet.`
    }],
    // rerouted notes
    [/^Turn the other proxy off for this container, then (press Try again on the page|reload the page)\. (.+), and Bulkhead stopped it\.$/, (m, tr) => {
      const what = tr(m[2])
      if (what === m[2]) return null
      return `Schalte den anderen Proxy für diesen Container ab und ${m[1] === 'reload the page' ? 'lade die Seite neu' : 'drücke auf der Seite „Nochmal versuchen“'}. ${what}, und Bulkhead hat sie gestoppt.`
    }],
    [/^Another proxy \((.+)\) tried to take this tab's traffic$/, m => `Ein anderer Proxy (${m[1]}) wollte den Datenverkehr dieses Tabs übernehmen`],
    [/^Another proxy setting tried to send this tab's traffic direct$/, () => 'Eine andere Proxy-Einstellung wollte den Datenverkehr dieses Tabs direkt senden'],
    [/^another proxy \((.+)\) tried to take this tab's traffic$/, m => `ein anderer Proxy (${m[1]}) wollte den Datenverkehr dieses Tabs übernehmen`],
    [/^another proxy setting tried to send this tab's traffic direct$/, () => 'eine andere Proxy-Einstellung wollte den Datenverkehr dieses Tabs direkt senden'],
    [/^Turn the other proxy off, then reload the affected tab\. (.+) The server checks out\.$/, (m, tr) => {
      const what = tr(m[1])
      if (what === m[1]) return null
      return `Schalte den anderen Proxy ab und lade dann den betroffenen Tab neu. ${what} Der Server ist in Ordnung.`
    }],
    [/^Another proxy \((.+)\) tried to take its traffic\.$/, m => `Ein anderer Proxy (${m[1]}) wollte seinen Datenverkehr übernehmen.`],
    [/^Another proxy setting tried to send its traffic direct\.$/, () => 'Eine andere Proxy-Einstellung wollte seinen Datenverkehr direkt senden.'],
    // options: offline / renamed servers
    [/^Mullvad appears to have renamed (\S+) to (\S+)\. Traffic for “(.+)” is blocked until you confirm, because a different server name is also what a real misroute looks like\.$/,
      m => `Mullvad hat ${m[1]} offenbar in ${m[2]} umbenannt. Der Datenverkehr für „${m[3]}“ bleibt blockiert, bis du bestätigst, denn ein anderer Servername ist auch das, was eine echte Fehlleitung ausmacht.`],
    [/^“(.+)” is blocked: traffic came out at a different server than (\S+)\. Its server may have been retired\. Pick another to carry on\.$/,
      m => `„${m[1]}“ ist blockiert: Der Datenverkehr kam an einem anderen Server heraus als ${m[2]}. Sein Server wurde vielleicht stillgelegt. Wähle einen anderen, um weiterzumachen.`],
    [/^— Mullvad has taken the server assigned to “(.+)” out of service\. (.+)$/, (m, tr) => `— Mullvad hat den Server, der „${m[1]}“ zugewiesen ist, außer Betrieb genommen. ${tr(m[2])}`],
    [/^— the server assigned to “(.+)” has gone from Mullvad's server list\. (.+)$/, (m, tr) => `— der Server, der „${m[1]}“ zugewiesen ist, ist aus der Serverliste von Mullvad verschwunden. ${tr(m[2])}`],
    // upstream notifications
    [/^(\S+) is out of service$/, m => `${m[1]} ist außer Betrieb`],
    [/^(\S+) has left Mullvad's server list$/, m => `${m[1]} ist aus der Serverliste von Mullvad verschwunden`],
    [/^The server assigned to "(.+)" is out of service\. Pick another in the extension settings\.$/, m => `Der Server, der „${m[1]}“ zugewiesen ist, ist außer Betrieb. Wähle in den Erweiterungseinstellungen einen anderen.`],
    [/^The server assigned to "(.+)" is no longer listed\. It keeps working while it answers and is blocked if it stops; pick another in the extension settings when you can\.$/,
      m => `Der Server, der „${m[1]}“ zugewiesen ist, steht nicht mehr in der Liste. Er funktioniert weiter, solange er antwortet, und wird blockiert, wenn er aufhört; wähle in den Erweiterungseinstellungen einen anderen, sobald du kannst.`],
    // badge titles
    [/^Protected — (.+)$/, (m, tr) => `Geschützt — ${tr(m[1])}`],
    [/^Blocked — (wrong exit|another proxy|server down)\.(?: (.+))?$/, (m, tr) => {
      const why = { 'wrong exit': 'falscher Ausgang', 'another proxy': 'anderer Proxy', 'server down': 'Server ausgefallen' }[m[1]]
      return `Blockiert — ${why}.${m[2] ? ' ' + tr(m[2]) : ''}`
    }],
    [/^Blocked — (another proxy .+)$/, (m, tr) => {
      const what = tr(m[1])
      return what === m[1] ? null : `Blockiert — ${what}`
    }],
    [/^blocked elsewhere: (.+)$/, m => `anderswo blockiert: ${m[1]}`]
  ]

  /** @type {Map<string, string> | null} */
  let reverse = null
  function reverseMap () {
    if (!reverse) {
      reverse = new Map()
      for (const [en, de] of Object.entries(UPSTREAM)) if (!reverse.has(de)) reverse.set(de, en)
    }
    return reverse
  }

  const MAX_LEN = 4000
  /** @param {string} norm whitespace-collapsed text @returns {string | null} German text, or null when not an upstream string */
  function core (norm) {
    if (!norm || norm.length > MAX_LEN) return null
    if (Object.prototype.hasOwnProperty.call(UPSTREAM, norm)) return UPSTREAM[norm]
    if (!norm.includes(' ')) return null
    const tr = (/** @type {string} */ s) => {
      const r = core(s)
      return r === null ? s : r
    }
    for (const [re, fn] of PATTERNS) {
      const m = re.exec(norm)
      if (!m) continue
      const out = fn(m, tr)
      if (out !== null) return out
    }
    // "a · b · c": upstream glues pieces together with a middle dot
    if (norm.includes(' · ')) {
      const parts = norm.split(' · ')
      let any = false
      const out = parts.map((p) => {
        const r = core(p)
        if (r !== null) any = true
        return r === null ? p : r
      })
      if (any) return out.join(' · ')
    }
    return null
  }

  /**
   * German version of an upstream string, or the string itself.
   * Leading and trailing whitespace is kept.
   * @param {string} s @returns {string}
   */
  function translateUpstream (s) {
    if (typeof s !== 'string' || s.length > MAX_LEN) return s
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s)
    if (!m || !m[2]) return s
    const r = core(m[2].replace(/\s+/g, ' '))
    return r === null ? s : m[1] + r + m[3]
  }

  // ---- language state ---------------------------------------------------------

  /** @param {unknown} v @returns {'auto' | 'de' | 'en'} */
  const normalizePref = v => v === 'de' || v === 'en' ? v : 'auto'

  /** @param {string} pref @param {string} [ui] browser UI language @returns {'de' | 'en'} */
  function resolveLang (pref, ui) {
    if (pref === 'de' || pref === 'en') return pref
    return /^de(?:[-_]|$)/i.test(ui || '') ? 'de' : 'en'
  }

  function uiLanguage () {
    try {
      return String(browser.i18n.getUILanguage())
    } catch {
      return ''
    }
  }

  /** @type {'auto' | 'de' | 'en'} */
  let pref = 'auto'
  /** @type {'de' | 'en'} */
  let lang = resolveLang('auto', uiLanguage())
  /** @type {Array<(lang: 'de' | 'en', pref: 'auto' | 'de' | 'en') => void>} */
  const listeners = []

  /** @param {unknown} v */
  function setPref (v) {
    const p = normalizePref(v)
    const l = resolveLang(p, uiLanguage())
    if (p === pref && l === lang) return
    pref = p
    lang = l
    applyAll()
    for (const fn of listeners) {
      try {
        fn(lang, pref)
      } catch (e) {
        console.error('[bulkhead+] language listener failed:', String(e))
      }
    }
  }

  /** @param {string} key @param {Record<string, unknown>} [vars] */
  function t (key, vars) {
    return lookup(DICT, lang, key, vars)
  }

  // ---- DOM ------------------------------------------------------------------

  const ATTRS = ['title', 'placeholder', 'aria-label', 'value']
  const SKIP = '#url, .urlcell, [data-i18n-skip]'
  const NO_TEXT = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, NOSCRIPT: 1 }
  /** @type {WeakMap<Node, { orig: string, shown: string }>} */
  const textRec = new WeakMap()
  /** @type {WeakMap<Element, Map<string, { orig: string, shown: string }>>} */
  const attrRec = new WeakMap()

  /**
   * What a piece of text should read like now.
   * @param {Element} parent @param {string} orig @param {boolean} inContainerField
   */
  function wanted (parent, orig, inContainerField) {
    if (lang !== 'de') return orig
    if (inContainerField) {
      const k = orig.trim()
      return CONTEXT_NAMES[k] ? orig.replace(k, CONTEXT_NAMES[k]) : orig
    }
    return translateUpstream(orig)
  }

  /** @param {Element} parent */
  function skipped (parent) {
    return !!(/** @type {any} */ (NO_TEXT)[parent.tagName]) || (typeof parent.closest === 'function' && !!parent.closest(SKIP))
  }

  /** @param {Node} node */
  function processText (node) {
    const parent = node.parentElement
    if (!parent) return
    const cur = node.nodeValue || ''
    const rec = textRec.get(node)
    if (!rec && lang !== 'de') return
    if (!/\S/.test(cur) || cur.length > MAX_LEN) return
    if (skipped(parent)) return
    let orig = rec && cur === rec.shown ? rec.orig : cur
    if ((!rec || cur !== rec.shown) && parent.tagName === 'BUTTON') {
      // a button label that upstream saved while it was German and puts back
      const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(cur)
      const en = m && reverseMap().get(m[2].replace(/\s+/g, ' '))
      if (m && en) orig = m[1] + en + m[3]
    }
    const want = wanted(parent, orig, parent.id === 'container')
    if (want !== cur) node.nodeValue = want
    textRec.set(node, { orig, shown: want })
  }

  /** @param {Element} el @param {string} attr */
  function processAttr (el, attr) {
    const cur = el.getAttribute(attr)
    if (cur === null) return
    let recs = attrRec.get(el)
    const rec = recs && recs.get(attr)
    if (!rec && lang !== 'de') return
    if (attr === 'value' && !(el.tagName === 'INPUT' && ['button', 'submit', 'reset'].includes(/** @type {HTMLInputElement} */ (el).type))) return
    if (!cur.trim() || cur.length > MAX_LEN) return
    if (skipped(el)) return
    const orig = rec && cur === rec.shown ? rec.orig : cur
    const want = lang === 'de' ? translateUpstream(orig) : orig
    if (want !== cur) el.setAttribute(attr, want)
    if (!recs) {
      recs = new Map()
      attrRec.set(el, recs)
    }
    recs.set(attr, { orig, shown: want })
  }

  /** @param {Node} root */
  function scan (root) {
    if (root.nodeType === 3) {
      processText(root)
      return
    }
    if (root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return
    const doc = root.ownerDocument || /** @type {Document} */ (root)
    const walker = doc.createTreeWalker(root, 0x4) // SHOW_TEXT
    for (let n = walker.nextNode(); n; n = walker.nextNode()) processText(n)
    const scope = /** @type {ParentNode} */ (root)
    if (root.nodeType === 1) for (const a of ATTRS) processAttr(/** @type {Element} */ (root), a)
    for (const el of scope.querySelectorAll('[title],[placeholder],[aria-label],input[type=button],input[type=submit],input[type=reset]')) {
      for (const a of ATTRS) processAttr(el, a)
    }
  }

  function applyAll () {
    if (isBackground || typeof document === 'undefined' || !document.documentElement || typeof document.createTreeWalker !== 'function') return
    try {
      document.documentElement.setAttribute('lang', lang)
      scan(document.documentElement)
      for (const el of document.querySelectorAll('[data-t],[data-t-title]')) applyStatic(el)
    } catch (e) {
      console.error('[bulkhead+] translation failed:', String(e))
    }
  }

  // The fork's own static markup: data-t="key" sets the text, data-t-title the title.
  /** @param {Element} el */
  function applyStatic (el) {
    const k = el.getAttribute('data-t')
    if (k) el.textContent = t(k)
    const kt = el.getAttribute('data-t-title')
    if (kt) el.setAttribute('title', t(kt))
  }

  function startDom () {
    if (isBackground || typeof document === 'undefined' || !document.documentElement || typeof MutationObserver !== 'function') return
    applyAll()
    new MutationObserver((records) => {
      if (lang !== 'de') return
      try {
        for (const r of records) {
          if (r.type === 'childList') for (const n of r.addedNodes) scan(n)
          else if (r.type === 'characterData') processText(r.target)
          else if (r.type === 'attributes' && r.attributeName) processAttr(/** @type {Element} */ (r.target), r.attributeName)
        }
      } catch (e) {
        console.error('[bulkhead+] translation failed:', String(e))
      }
    }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS })
    // markup that arrives after the first scan (this script runs in <head>)
    document.addEventListener('DOMContentLoaded', applyAll, { once: true })
  }

  // ---- background page: upstream's notifications and badge titles -----------

  function wrapBackground () {
    if (typeof browser === 'undefined' || !isBackground) return
    /** @param {any} o */
    const localize = (o) => {
      if (lang !== 'de' || !o || typeof o !== 'object') return o
      const out = { ...o }
      if (typeof out.title === 'string') out.title = translateUpstream(out.title)
      if (typeof out.message === 'string') out.message = translateUpstream(out.message)
      return out
    }
    try {
      const n = browser.notifications
      if (n && typeof n.create === 'function') {
        const orig = n.create
        n.create = function (/** @type {any} */ a, /** @type {any} */ b) {
          return typeof a === 'string' ? orig.call(this, a, localize(b)) : orig.call(this, localize(a))
        }
      }
      const ba = browser.browserAction
      if (ba && typeof ba.setTitle === 'function') {
        const orig = ba.setTitle
        ba.setTitle = function (/** @type {any} */ d) {
          return orig.call(this, localize(d))
        }
      }
    } catch (e) {
      console.error('[bulkhead+] could not wrap notifications:', String(e))
    }
  }

  function start () {
    if (typeof browser === 'undefined' || !browser.storage || !browser.storage.local) return
    // a change event that arrives before the first read is the newer value
    let changed = false
    browser.storage.local.get(KEY).then((s) => { if (!changed) setPref(s && s[KEY]) }).catch(() => null)
    browser.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) {
        changed = true
        setPref(changes[KEY].newValue)
      }
    })
  }

  /** The language setting from the pages: 'auto' | 'de' | 'en'. */
  function savePref (/** @type {string} */ v) {
    return browser.storage.local.set({ [KEY]: normalizePref(v) })
  }

  const api = {
    t,
    lookup,
    DICT,
    UPSTREAM,
    PATTERNS,
    LANGS,
    translateUpstream,
    resolveLang,
    normalizePref,
    savePref,
    get lang () { return lang },
    get pref () { return pref },
    /** @param {(lang: 'de' | 'en', pref: 'auto' | 'de' | 'en') => void} fn */
    onChange: (fn) => { listeners.push(fn) },
    /** test hook */
    _setPref: setPref
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.forki18n = api
    wrapBackground()
    startDom()
    start()
  }
})(globalThis)
