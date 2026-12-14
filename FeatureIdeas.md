# Feature Ideas – Ideenparkplatz

**Für 1.0 ausgewählt** sind alle zuletzt mit 6–10 bewerteten Funktionen sowie der visuelle Node-Editor, der GitHub-Auftritt, die Android-App und die Produktseite mit Live-Demo. Die [verbindlichen Erweiterungen mit Abnahmekriterien](docs/release-1.0.md) unterscheiden ausgewählte Teilfunktionen von weiterführenden Ideen. Neue Ideen bleiben bis zur Aufnahme in den Plan hier gesammelt.

## Module und Schnittstellen

### Shopware und eigener Onlineshop

- **Shopware-Anbindung** für bestehende Shops. Artikel und Varianten über SKU zuordnen, Bestellungen nach Squirrel übernehmen und den verfügbaren Bestand nach Reservierungen zurückmelden. Versandstatus, Retouren und Stornos in beiden Systemen abgleichen.
- **Einrichtung** über Squirrel Bridge. Pro Verkaufskanal die beteiligten Lager auswählen und festlegen, welches System für welche Daten maßgeblich ist. Vor dem ersten Abgleich eine Vorschau zeigen. Doppelte Bestellungen verhindern und Konflikte zur Prüfung vorlegen.
- **Eigener Shop in Squirrel** als größere Option für Teams ohne bestehenden Shop. Produktseiten, Warenkorb und Bestellannahme direkt mit dem Lager verbinden. Den Umfang für Zahlungen, Versand und Kundenkonten separat planen.

#### Agentenanbindung für Shopware und den eigenen Shop

- **Squirrel Brain und externe Agenten** erhalten über die Agentenschnittstelle (R22) gemeinsame Werkzeuge. Sie können Artikelvarianten zuordnen, verfügbare Bestände je Verkaufskanal vergleichen, Bestellungen suchen und fehlgeschlagene Synchronisierungen erklären.
- **Bei mehreren Treffern nachfragen.** „Ich habe zwei Varianten unter dieser Nummer gefunden. Meinst du 1) Grün, 250 ml oder 2) Grün, 500 ml?“ Erst nach der Auswahl darf der Agent eine Änderung vorbereiten.
- **Änderungen vorab zeigen.** Auf „Gleiche die Bestände mit Shopware ab“ zeigt der Agent je Variante den bisherigen Shopbestand, die verfügbare Menge nach Reservierungen und den vorgeschlagenen neuen Wert. Konflikte bleiben offen, bis jemand sie geklärt hat.
- **Rechte und Freigaben** pro Mandant, Lager, Verkaufskanal und Aktion prüfen. Nur ausdrücklich freigegebene Abläufe automatisch ausführen. Änderungen mit Auftraggeber, Agent, Freigabe und Ergebnis protokollieren. Wiederholungen dürfen keine doppelten Bestellungen, Stornos oder Erstattungen auslösen.
- **Ohne KI bedienbar bleiben.** Dieselbe Vorschau, Konfliktlösung und Freigabe auch direkt in Squirrel Bridge anbieten.

#### Shop-Ereignisse im visuellen Node-Editor

- **„Bestellung eingegangen“** stellt Bestellnummer, Verkaufskanal, Artikel, Mengen, Zahlungsstatus und zugeordnetes Lager für Folgeschritte bereit. Beispielablauf „Bestellung eingegangen → Zahlung prüfen → Bestand reservieren → Auftragsbestätigung vorbereiten“. Bei Fehlbestand stattdessen den Einkauf informieren.
- **„Kunde schreibt“** übergibt Kanal, Gesprächs-ID, Nachricht und eine eventuell verknüpfte Bestellung. Beispielablauf „Kunde schreibt → Bestellung zuordnen → Lieferstatus prüfen → Antwort entwerfen → Freigabe → im selben Kanal antworten“. Bei unklarer Zuordnung nachfragen. Eingehende Texte als Kundendaten behandeln und daraus keine Berechtigungen ableiten.
- **Weitere Auslöser** für Zahlungseingang, Storno, Retoure, Versand, neue Bewertung und wieder verfügbaren Bestand. Nach Shop, Lager oder Verkaufskanal filtern und die Verzweigungen mit Testereignissen ohne echten Versand durchspielen.
- **Squirrel Brain optional** zum Einordnen von Nachrichten und Formulieren von Antworten einsetzen. Alternativ Regeln und Vorlagen verwenden. Doppelte Ereignisse und eigene Antworten dürfen keine wiederholten Aktionen oder Antwortschleifen erzeugen.

### Weitere Schnittstellen

- **Vorlage für eigene Module:** Ein Template oder Generator, mit dem andere leicht eigene Squirrel-Module bauen können – mit verständlichem Beispiel, Manifest, Datenmodell, UI/API-Einstiegspunkten, Berechtigungen und Tests.
- **Plugin Dock mit Agent-Tools:** Ein zentraler Bereich, in dem Nutzer eigene Plugins erstellen und Squirrel erweitern können. Agent-Tools sollen beim Anlegen aus Vorlagen, beim Beschreiben der Funktionen und Berechtigungen sowie beim Validieren, Vorschauen und Verpacken helfen. Plugins brauchen einen klaren, versionierten Vertrag und ausdrücklich freigegebene Fähigkeiten, bevor sie installiert oder aktiviert werden.
- **Agentenschnittstelle:** Eine dokumentierte Schnittstelle, über die Agenten Squirrel-Funktionen und freigegebene Tools nutzen können.
- **Python-Schnittstelle:** Eine Python-API oder ein SDK, um eigene Skripte und Integrationen für Squirrel zu bauen.

## KI und Automatisierung

- **KI als Bedienweg für alle Funktionen:** Langfristig soll Squirrel Brain jede unterstützte Funktion der App bedienen können, sofern der angemeldete Nutzer dieselben Rechte dafür besitzt. Jede Funktion bekommt dafür ein enges, typisiertes Werkzeug, das dieselben serverseitigen Regeln und Befehle wie die Oberfläche nutzt. Änderungen werden je nach Risiko zuerst gezeigt und bestätigt; automatische Aktionen laufen nur über ausdrücklich eingerichtete und begrenzte Workflows. Diese übergreifende Anforderung ist noch nicht vollständig umgesetzt.
- **Squirrel versteht das Projekt:** Eine gute Projektdokumentation und ein Such- oder Hilfstool, das Squirrels KI benutzen kann. Beispiel: „Wo kann ich einen Nutzer hinzufügen?“ – „Oben links auf Nutzer klicken und dann Hinzufügen wählen.“ Die Antwort soll sich an der tatsächlichen App und der Dokumentation orientieren.
- **Experimentelles, proaktives Squirrel:** Squirrel könnte Routinearbeit wie Rechnungen vorbereiten oder erledigen und passende Kundenantworten formulieren. Ein Regelwerk legt fest, was automatisch passieren darf und was eine menschliche Freigabe braucht. Beispiel: Eine Rückerstattung wird nicht automatisch zugesagt; Squirrel schlägt stattdessen einen Rabatt auf die nächste Bestellung vor und bereitet die E-Mail vor. Ein Mensch prüft und bestätigt das mit wenigen Klicks.
- **Visueller Node-Editor für Automatisierungen:** Im Tab „Automatisierung“ gibt es eine Liste, in der Nutzer Abläufe hinzufügen, bearbeiten und entfernen. Ein visueller Editor verbindet Nodes wie „Wenn Artikel erstellt“, „E-Mail erstellen“, „E-Mail an Kunde senden“ oder optional „Squirrel AI“. Nodes und Verbindungen sollen verständliche Parameter, Validierung und eine Vorschau des Ablaufs bieten; Ausführung und Versand folgen Berechtigungen und konfigurierbaren Freigaben.
- **KI-Modell und Anbieter austauschbar:** Nutzer können zwischen einem lokalen Modell und Anbietern wie Claude oder ChatGPT wählen. Eine einfache, einheitliche Schnittstelle soll für Squirrel und seine Agenten gut verständlich sein.
- **Admin-Übersicht für externe KI-Anfragen:** Wenn Squirrel einen externen Modellanbieter nutzt, kann ein Admin nachvollziehen, wer wann welchen Prompt gesendet und welche Antwort erhalten hat. Eine Detailansicht könnte auch Anbieter/Modell und verwendete Werkzeuge zeigen. Weil Prompts sensible Betriebs- oder Personendaten enthalten können, müssen Admin-Rechte, Hinweis an Nutzer, Redaktion von Geheimnissen, Verschlüsselung und eine konfigurierbare Aufbewahrungs-/Löschfrist vor Umsetzung festgelegt werden. Für lokal ausgeführte Modelle soll diese vollständige Prompt-/Antwortübersicht standardmäßig nicht gelten.

## Einrichtung und Bedienung

- **Einfache Installation mit Setup-Wizard:** Installation, erstes Lager, Admin-Konto und grundlegende Einstellungen Schritt für Schritt einrichten.
- **Lebendiger Erststart und Login:** Der Einrichtungsdialog soll als zentriertes Fenster mit Squirrel-Logo und dezenten Nordlichtern im Hintergrund erscheinen. Nach erfolgreicher Anmeldung führt ein kurzer Glitch-/Fade-Übergang in die App; falsche Zugangsdaten markieren das Passwortfeld rot und bewegen es kurz seitlich. Animationen respektieren reduzierte Bewegung. Eine lokalisierte „Passwort vergessen?“-Hilfe soll bei der lokalen Demo zum Admin führen, bis ein sicherer Selbstbedienungs-Reset existiert.
- **Anmeldung am Desktop per QR-Code:** Der Desktop zeigt einen kurzlebigen QR-Code, den eine bereits angemeldete Squirrel-App auf dem Mobilgerät scannt. Nach ausdrücklicher Bestätigung am Handy wird die Desktop-Sitzung angemeldet. Der QR-Code soll einmalig, kurz gültig und an genau diesen Browser gebunden sein; er darf kein dauerhaftes Sitzungstoken enthalten. Passwort-Login bleibt als Ausweichmöglichkeit verfügbar.
- **Testdaten und „Wipe all“ im Setup:** Im Wizard lässt sich per Checkbox optional ein Satz realistischer Testdaten anlegen. Admins können später alle Betriebsdaten löschen; Umfang, irreversible Folgen, erneute Admin-Einrichtung sowie Backup-/Wiederherstellung und eine eindeutige Mehrschrittbestätigung müssen vor Umsetzung festgelegt werden.
- **Übersichtlich, aber tief konfigurierbar:** Die wichtigsten Funktionen sind in einer klaren Standardansicht schnell erreichbar. Erweiterte Optionen lassen sich bei Bedarf über Bereiche wie „Advanced“ ausklappen, damit man die App detailliert an die eigenen Abläufe anpassen kann, ohne die Oberfläche für alle zu überladen.
- **Eigene, stimmige Icons:** Viele kleine, sorgfältig gestaltete Icons mit einem einheitlichen Stil – keine generischen KI- oder Emoji-Icons.
- **Dashboard mit wichtigen Kennzahlen:** Wichtige Informationen wie Warenbestand, offene Aufträge und Kunden auf einen Blick; Details und Kennzahlen sollen zu den aktivierten Modulen passen.
- **Nebula-Seitenleiste:** Teilweise umgesetzt: Die Leiste läuft von dunklem Waldgrün oben zu hellerem Grün unten; ein sanftes grün-türkises Nebelband und wenige langsam driftende Partikel liegen hinter der Navigation. Der Effekt respektiert reduzierte Bewegungspräferenzen. Feinschliff am endgültigen Theme bleibt offen.
- **Optionale Rust-Desktop-App:** Eine dünne Desktop-Hülle öffnet die bestehende Squirrel-Web-App in einem System-WebView. Sie kann Serveradresse und lokale Anzeigeeinstellungen verwalten und eine Anmeldung über ein Sitzungstoken im sicheren Betriebssystem-Schlüsselbund merken. Geschäftslogik bleibt in der vorhandenen App/API; Installer, Updates, Signierung, Sitzungsablauf und plattformspezifische Sicherheit brauchen vor einem Release klare Entscheidungen.

## Mobile und Offline

- **Offline-Cache mit Aktionswarteschlange:** Teilweise umgesetzt: ein nutzer- und mandantengebundener Cache sowie lokale Warteschlangen für Inventurzählungen, Kommissionierungen bereits zugewiesener Aufträge, Wareneingänge offener Lieferbestellpositionen und Einlagerungen offener Putaway-Aufträge in bearbeitbaren Lagern. Ist Squirrel offline, werden geeignete Aktionen lokal vorgemerkt und direkt als „wartet auf Synchronisierung“ angezeigt; sobald die Verbindung zurückkehrt, wird automatisch abgeglichen. Der Server prüft jede Aktion erneut und Konflikte bleiben zur Prüfung sichtbar. Weitere Offline-Aktionen; der Status darf nie als abgeschlossen erscheinen, bevor der Server bestätigt hat, und Berechtigungsänderungen sowie ungültige Bestände müssen zur Prüfung vorgelegt werden.

## Kommunikation und Kontextinfos

- **Interne Mitteilungen:** Nachrichten für alle oder ausgewählte Teams, Standorte oder Nutzer. Dazu gehören Notfallmeldungen, dringende Betriebsinfos und allgemeine Hinweise, zum Beispiel eine angekündigte Wartung an einem bestimmten Lager. Notfallmeldungen sollen deutlich hervorgehoben werden und optional eine Lesebestätigung verlangen; Berechtigungen müssen festlegen, wer welche Mitteilungen veröffentlichen darf.
- **Private Nachrichten:** Direkte Nachrichten zwischen berechtigten Nutzern für kurze Abstimmungen im Arbeitsalltag.
- **Hinweise an Artikeln und Lagerplätzen:** Dauerhafte Kontextinfos lassen sich direkt bei einem Artikel, einer Charge oder einem Lagerplatz ablegen, damit wichtige Betriebsdetails dort auffindbar sind, wo sie gebraucht werden.

## Lieferanten und Beschaffung

- **Mehrere Lieferanten je Artikel und freigegebene Nachbestellung — teilweise umgesetzt:** Im lokalen SQLite-Profil lassen sich pro Artikel bis zu 20 Lieferanten mit Lieferantenartikelnummer, Einkaufspreis/Währung, Mindestmenge, Bestellschritt und Lieferzeit verknüpfen; ein aktives Angebot kann als bevorzugt markiert werden. Nachbestellvorschläge wählen diesen Anbieter (oder den einzigen Anbieter) und runden die Menge anhand der Bestellregeln auf. Ein Nutzer mit Beschaffungsrecht und Bearbeitungsrecht am ausgewählten Lager kann nach Bestätigung eine offene Lieferbestellung anlegen. Noch offen sind zeitgesteuerte automatische Bestellungen, Betrags-/Mengenlimits, konfigurierbare Freigabeworkflows, Lieferanten-E-Mail/Connectoren und die PostgreSQL-Laufzeit.

## Dokumente und Belege

- **Automatische PDF-Belege:** Squirrel erstellt Belege wie Rechnungen sowie Auftrags- und Eingangsbestätigungen automatisch als PDF. Jeder Beleg erhält eine eindeutige ID bzw. konfigurierbare Belegnummer und kann heruntergeladen, gedruckt oder – abhängig von den Versandregeln – per E-Mail verschickt werden. Vor Finanzfunktionen müssen Rechnungsinhalte, Nummernkreise, E-Mail-Vorlagen und rechtliche Anforderungen je Einsatzgebiet geklärt werden.

## Warenkennzeichnung und sichere Handhabung

- **Artikel-Barcodes, druckbare Etiketten und Scannen:** Teilweise umgesetzt: Squirrel kann einen tenant-eindeutigen internen Code 39 für einen Artikel erzeugen, als einzelnes SVG-Etikett herunterladen und in unterstützten Scan-Flows zusammen mit einem separaten Herstellerbarcode verwenden. Brain kann den internen Code für eine exakte SKU vorschlagen; gespeichert wird er erst nach ausdrücklicher Bestätigung. Offen bleiben Etikettenbögen, PDF und Direktdruck, auswählbare Formate/Layout/Anzahl, Etiketten mit Charge/Seriennummer/Lagerplatz, breitere Kameraunterstützung, Hardware- und separate Scanner-App. Vor diesen Erweiterungen sind Formate, Druckgrößen und der Umgang mit Hersteller-Barcodes festzulegen.
- **Gefahren- und Handhabungsmarker:** Artikel oder Chargen können gut erkennbare, filterbare Kennzeichnungen wie zerbrechlich, ätzend oder radioaktiv tragen. Die Marker sollen bei Lagerplatz, Bestand, Kommissionierung und passenden Arbeitsabläufen sichtbar sein; mögliche Lager- und Transportregeln sowie rechtliche Einstufungen müssen vor einer Umsetzung geklärt werden.

## Benutzerverwaltung und Unternehmensintegration

- **Mitarbeiterkonten mit HR-/Personalsoftware synchronisieren:** Bestehende Mitarbeiter sollen gesammelt aus einer Personalsoftware wie SAP übernommen und als Squirrel-Konten angelegt werden können, damit niemand dutzende Konten einzeln einrichten muss. Danach werden neue Mitarbeiter und Änderungen laufend synchronisiert; Austritte oder deaktivierte HR-Konten können Squirrel-Zugänge gesammelt deaktivieren. Eine konfigurierbare Zuordnung legt Rolle sowie Lager-Ansehen/-Bearbeiten fest. Vor Umsetzung müssen unterstützte Schnittstellen (z. B. SCIM oder ein freigegebener HR-Connector), Genehmigungen, minimale Rechte, Protokollierung und der Umgang mit abweichenden Squirrel-Konten festgelegt werden.

## Sicherheit und Sitzungen

- **Lagerbezogene Rechte mit Freigabeanfragen:** Für das lokale Profil umgesetzt: Admins können pro Nutzer und Lager „Ansehen“ oder „Bearbeiten“ vergeben. Ein Mitarbeiter aus Lager A kann Vorgänge in Lager B ohne passende Rechte weder ändern noch annehmen. Er kann Zugriff oder ein Upgrade anfragen; Admins sowie der zuständige Lagerleiter mit Bearbeitungsrecht am betroffenen Lager können genehmigen oder mit Begründung ablehnen. Entscheidungen werden protokolliert, Freigabe und Rechteänderung laufen gemeinsam in einer Transaktion. Ein allgemeines Ressourcenrichtlinien-System und PostgreSQL/RLS sind weiterhin offen.
- **Vertrauenswürdiges WLAN mit automatischer Abmeldung:** Admins können ein oder mehrere vertrauenswürdige WLANs bzw. Netzwerke festlegen. Ein Gerät bleibt dort angemeldet. Wechselt es in ein anderes WLAN oder auf Mobilfunk (z. B. 5G), beginnt eine Toleranz von fünf Minuten; danach wird die Sitzung automatisch beendet. Die Umsetzung muss ein verlässliches Netz- oder Gerätesignal nutzen, da eine normale Browser-App die WLAN-SSID nicht zuverlässig auslesen kann. Das soll eine zusätzliche Schutzebene sein, kein Ersatz für Sitzungsablauf oder andere Sicherheitskontrollen.

## Audit und Änderungshistorie

- **Squirrel TimeMachine:** Eine Git-ähnliche, nachvollziehbare Historie für jede relevante Datenänderung, mit prüfbaren Vorher-/Nachher-Diffs. Sie hält fest, wer die Änderung durchgeführt hat, mit welchem Gerät und aus welchem Netzwerk, wann sie erfolgte und ob sie manuell, durch KI oder durch einen Workflow ausgelöst wurde. Berechtigte Nutzer sollen jede einzelne Änderung gezielt zurücksetzen können. Ein Reset wird als neue, verknüpfte Gegenänderung gespeichert; die bestehende Historie wird nie still überschrieben. Vor der Umsetzung müssen erfasste Daten, Zugriffsrechte, Datenschutz und Aufbewahrungsfristen festgelegt werden.

## Vor der Umsetzung klären

- Welche Idee passt in welche Phase des Projektplans?
- Welche Daten darf die Projekthilfe oder ein externer KI-Anbieter sehen?
- Welche Aktionen brauchen immer eine menschliche Freigabe und welche könnten später ausdrücklich automatisiert werden?
- Wie bleiben optionale Module und KI-Anbieter einfach austauschbar und lokal nutzbar?
