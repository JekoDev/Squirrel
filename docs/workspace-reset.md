# Arbeitsbereich zurücksetzen · R18

**Stand 14.12.2026.** Die Oberfläche bietet eine schreibgeschützte Vorschau. Bei eingerichtetem Wartungsdienst können Admins nach erneuter Identitätsprüfung eine verschlüsselte Sicherung mit Wiederherstellungsprobe anfordern. Für SQLite und PostgreSQL kann der Betreiber die endgültige Bestätigung in einer Testinstallation freischalten. Die Auswahl der Beispieldaten im ersten Setup verändert keine vorhandenen Geschäftsdaten.

Öffne als Admin **Benutzer → Arbeitsbereich zurücksetzen · Nur Vorschau → Datenumfang prüfen**. Angezeigt werden Mandantenname und ID sowie Datensatzzahlen für den aktuellen Mandanten. Unter **Alle Tabellen anzeigen** sind die einzelnen Tabellen aufgelistet. Die Vorschau stellt keine Freigabe aus und veranlasst keine Sicherung oder Löschung. Die Anzeige ist eine Momentaufnahme. Die Abnahme des vollständigen Ablaufs steht noch aus.

Das [Tabellenverzeichnis](../packages/db/src/reset-preview.ts) unterscheidet Tabellen mit Mandantendaten, die Mandantenstammdaten, das getrennte Betriebsprotokoll und die globale Migrationshistorie. SQLite prüft das Hauptschema, PostgreSQL das Schema `public`. Wenn eine Tabelle fehlt, neu hinzukommt oder die erwartete Mandantenspalte fehlt, wird die gesamte Zählung zurückgehalten. Der Vergleich prüft keine vollständige Spaltendefinition und ersetzt keine Wiederherstellungsprobe.

## Identität bestätigen und abbrechen

Die [Admin-API](api.md) prüft das aktuelle Passwort und bei eingerichtetem Authenticator einen frischen zweiten Faktor. Wiederholte Fehlversuche werden auch über einen Neustart hinweg begrenzt. Die Vorschau-ID umfasst den aktuellen Admin, seine Sitzung, den Mandanten, dessen Generation und Namen sowie alle angezeigten Zahlen. Nach einem Fehlversuch kann sich die Anzahl der Anmeldebegrenzungen ändern. Dann ist eine neue Vorschau erforderlich. Änderungen innerhalb eines Datensatzes ohne geänderte Zählwerte erkennt erst der vollständige Archivvergleich.

Der Einmalnachweis gilt maximal fünf Minuten und endet spätestens mit der Sitzung. Die Datenbank speichert nur den Prüfwert. Ein neuer Nachweis ersetzt den bisherigen derselben Sitzung. Beim Abbruch kann genau eine Anfrage den Nachweis verbrauchen. Squirrel protokolliert Bestätigung und Abbruch ohne Passwort, Einmalcode oder Nachweis. PostgreSQL benötigt Migration 0041 und die aktualisierten Laufzeitrechte. Die [Tests](../tests/setup-samples.test.mjs) verwenden ausschließlich temporäre Arbeitsbereiche.

## Lokalen Wartungsdienst aktivieren

Ohne Konfiguration bleibt der Adminbereich bei der Vorschau. Für die Sicherungsprobe laufen API und [Wartungsdienst](../scripts/workspace-maintenance-service.mjs) als getrennte Prozesse auf demselben Rechner im selben Netzwerk-Namensraum. Der Dienst lauscht ausschließlich auf 127.0.0.1. Den Port nicht über einen Reverse Proxy oder eine Portfreigabe veröffentlichen.

1. Private Verzeichnisse für Schlüssel und Archive außerhalb des Projekts anlegen. Unter Windows die Zugriffsrechte über die ACLs beschränken. Auf Unix benötigt der Archivordner Modus 0700 und jede Schlüsseldatei 0600. Einen eigenen Schlüssel für die lokale Verbindung erzeugen. Das Kommando überschreibt keine vorhandene Datei.

```powershell
$env:SQUIRREL_MAINTENANCE_KEY_FILE = 'X:\SquirrelKeys\maintenance.key'
node --import tsx scripts/workspace-maintenance-service.mjs keygen
```

2. In API und Dienst denselben absoluten Pfad für `SQUIRREL_MAINTENANCE_KEY_FILE` und denselben freien Port für `SQUIRREL_MAINTENANCE_PORT` setzen, beispielsweise 19382. Die Verbindung verschlüsselt Anfragen und Antworten und bindet die Antwort an die jeweilige Anfrage. Die API erhält keinen Sicherungsschlüssel und keine Wartungszugänge für PostgreSQL.
3. Nur im Dienst `SQUIRREL_RESET_ARCHIVE_DIR`, `SQUIRREL_BACKUP_KEY_FILE` und `SQUIRREL_DB_DRIVER` setzen. Für SQLite zusätzlich `SQUIRREL_DB_PATH` als absoluten Pfad zur bereits migrierten Datenbank angeben. Für PostgreSQL die unten beschriebenen Verbindungen `SQUIRREL_ARCHIVE_DATABASE_URL` und `SQUIRREL_PROBE_DATABASE_URL` bereitstellen. Bei aktiver MFA braucht der Dienst den zur Installation passenden `SQUIRREL_TOTP_KEY`. Alle drei Schlüssel müssen verschieden sein.
4. Den Dienst mit `node --import tsx scripts/workspace-maintenance-service.mjs` starten. Die API mit ihrer eigenen Konfiguration neu starten. Im Adminbereich **Datenumfang prüfen → Identität bestätigen → Sicherung erstellen und prüfen** wählen. Nach der Prüfung zeigt Squirrel Zeitpunkt, Anzahl der Datensätze, Vorgangs-ID und Prüfsumme. **Beenden** oder **Abbrechen** verbraucht den Nachweis. Das Archiv bleibt erhalten.

Der Dienst prüft die aktive Sitzung und den Prüfwert direkt in der Quelldatenbank. Er gleicht die angezeigten Zahlen unter der Sperre erneut ab. Audit, Postausgang und Anmeldebegrenzungen sind nur von diesem zweiten Zählvergleich ausgenommen, weil die Identitätsprüfung sie selbst verändert. Die Archivprüfung erfasst alle Felder der fachlichen und sicherheitsrelevanten Tabellen. Der Dienst bearbeitet jeweils eine Anfrage. Wiederholungen mit einem noch gültigen Nachweis prüfen das vorhandene Archiv erneut und liefern denselben Beleg. Für einen neuen Datenstand die Identität erneut bestätigen.

Archiv und JSON-Beleg tragen die Vorgangs-ID im Dateinamen. Beide Dateien geschützt aufbewahren. Ein Archiv ohne Erfolgsbeleg berechtigt zu keiner weiteren Aktion. Nach einem Verbindungsabbruch zuerst den Status mit demselben Nachweis prüfen. Bei Ablauf die Probe neu beginnen. Für die manuelle Archivprüfung gelten die folgenden Befehle.

## Endgültige Bestätigung für SQLite und PostgreSQL

Nur in einer Wegwerfinstallation testen. Der Dienst erlaubt standardmäßig ausschließlich die Sicherungsprobe. Für den vollständigen Test im Wartungsdienst zusätzlich `SQUIRREL_ALLOW_WORKSPACE_RESET=true` und `SQUIRREL_RESET_CODE_DIR` setzen. Das Codeverzeichnis muss privat und vom Archivverzeichnis getrennt sein. Den [Betreiberzugang zum Einmalcode](#einmalcode-für-die-neueinrichtung) vorab prüfen. Alle Geräte synchronisieren und ausstehende externe Vorgänge klären.

Nach der Sicherungsprobe den Zeitpunkt, die Datensätze, die betroffenen Tabellen und die Vorgangs-ID prüfen. Für einen Abbruch **Abbrechen** wählen. Nur für die endgültige Löschung die exakte Mandanten-ID ins leere Feld eingeben, den Zugriffsverlust bestätigen und **Daten löschen und alle abmelden** wählen. Bei geänderten Daten die Vorschau und Sicherung erneut durchführen.

Der Dienst reserviert den SQLite-Schreibzugriff mit `BEGIN IMMEDIATE`. Während dieser Transaktion warten auch andere Mandanten auf Schreibzugriff. Er prüft die Sitzung, die Generation, die aktuelle Sicherung und den vollständigen Datenstand. Neun unveränderliche Journale erlauben die Löschung ausschließlich im Rahmen der Wartungstransaktion. Der Dienst vergleicht alle Trigger mit dem Anwendungsschema, entfernt die neun Löschsperren innerhalb der Transaktion und stellt sie vor dem Commit aus dem geprüften Schema wieder her. Fremdschlüssel und Mandantensperren bleiben aktiv. Datensatzanzahlen und Gesamtzahl der Änderungen müssen übereinstimmen.

Bei unklarer Antwort keine neue Löschung anfordern. Als Betreiber zuerst den unten beschriebenen Status prüfen. Bei einem Rückimport wird die ID wieder geleert und die Generation erneut erhöht. Ein Abbruch kurz vor dem Commit kann eine ungültige Codedatei zurücklassen. Bei mehreren Dateien für denselben Mandanten und dieselbe Generation den Code über den Betreiberbefehl erneuern und nur die dort ausgegebene Datei verwenden. Das System lässt sich bis zum Anlegen des ersten Kontos aus der Sicherung wiederherstellen.

### PostgreSQL einrichten

Migration 0044 anwenden und die Laufzeitrechte aktualisieren. Eine eigene Login-Rolle `squirrel_reset_operator` ohne Rollenmitgliedschaften, Eigentümerrechte oder erhöhte Rechte anlegen. Als Datenbankadministrator [die Betreiberrechte einrichten](../scripts/postgres-grant-reset.sql). Im Wartungsdienst `SQUIRREL_RESET_DATABASE_URL` für diese Rolle setzen. Das Ziel muss dieselbe Datenbank wie `SQUIRREL_ARCHIVE_DATABASE_URL` sein. Die Rolle für Sicherungen behält ihre Leserechte. Die separate Prüfdatenbank bleibt erforderlich.

Der Dienst hält die exklusive Mandantensperre bis zum Commit. Er prüft die Sicherung in der isolierten Datenbank und vergleicht den aktuellen Datenstand mit der Prüfsumme. Die Trigger für Bestandsbewegungen und Seriennummern erlauben die mandantenbezogene Löschung nur mit einer neuen Protokollzeile aus derselben Transaktion und den erforderlichen Betreiberrechten. Zeilensicherheit und Fremdschlüssel bleiben aktiv. Eine normale API-Sitzung erhält keine Betreiberrechte.

### Ergebnis nach Verbindungsverlust prüfen

Auf dem Betreiberrechner mit derselben Datenbankkonfiguration wie für die Codeerneuerung ausführen. Die Vorgangs-ID steht im Sicherungsbeleg.

```sh
node --import tsx scripts/reset-setup.mjs status <Mandanten-ID> <Vorgangs-ID>
```

- `unconfirmed` bedeutet, dass kein abgeschlossener Vorgang sichtbar war. Auch eine laufende Transaktion kann diesen Zustand ergeben. Den Vorgang nicht erneut auslösen. Zuerst den Wartungsdienst prüfen und den Status noch einmal abfragen.
- `completed` bestätigt den damaligen Commit. Prüfsumme und Generation mit dem Beleg abgleichen. Nur wenn `setupPending` wahr ist, wartet genau dieser Wechsel noch auf die Neueinrichtung. Nach dem Rückimport oder einem späteren Reset zeigt `currentGeneration` einen höheren Wert.

Das getrennte Betriebsprotokoll `workspace_reset_log` enthält für jeden übernommenen Reset Mandant, Vorgang, Admin-ID, Zeitpunkt, Prüfsumme, Ergebnis und neue Generation. Ein fehlgeschlagener Commit hinterlässt dort keinen Erfolgseintrag. Die Tabelle bleibt bei Reset und Rückimport erhalten und gehört nicht ins Einzelarchiv. Für den Rückimport müssen die Prüfsumme des Archivs, der protokollierte Vorgang und der ausstehende Wechsel zusammenpassen. Eine ältere Sicherung derselben Generation genügt nicht.

## SQLite-Wiederherstellungsprobe für Betreiber

Der [Wartungsbefehl](../scripts/workspace-archive.mjs) liest einen konsistenten Stand eines einzelnen Mandanten. Die Quelldatenbank wird schreibgeschützt geöffnet. Die Probe erteilt keine Löschfreigabe und sperrt keine anderen Schreibzugriffe.

Zuerst den [Sicherungsschlüssel](encrypted-backups.md) bereitstellen. Bei aktiver MFA zusätzlich den passenden, separaten Schlüssel über die geschützte Prozessumgebung `SQUIRREL_TOTP_KEY` bereitstellen. Schlüssel und Archiv gehören in private Verzeichnisse außerhalb des Projekts. Das Zielverzeichnis muss vorhanden sein. Für jede Probe einen neuen Dateinamen wählen.

```powershell
$env:SQUIRREL_BACKUP_KEY_FILE = 'X:\SquirrelKeys\backup-01.key'
$file = 'X:\PrivateBackups\lab-01.sqbak'
$result = node --import tsx scripts/workspace-archive.mjs 'X:\Lab\fixture.sqlite' demo-leafypaw $file
if ($LASTEXITCODE -ne 0) { throw 'Probe fehlgeschlagen' }
$report = $result | ConvertFrom-Json
node --import tsx scripts/workspace-archive.mjs verify demo-leafypaw $file $report.digest
if ($LASTEXITCODE -ne 0) { throw 'Archivprüfung fehlgeschlagen' }
```

Den Erfolgsbericht mit Mandanten-ID, Tabellenzahlen und SHA-256 des logischen Datenstands getrennt und zugriffsgeschützt aufbewahren. Bei einer späteren Prüfung den gespeicherten Wert für `digest` verwenden. Das verschlüsselte Archiv enthält auch Sitzungs- und Kontodaten. Es ist kein SQLite-Dateiabbild. Ausschließlich mit der passenden Squirrel-Schemaversion prüfen. Ein Archiv kann schon vor dem Ende der Probe auf der Festplatte stehen. Nur ein erfolgreicher Prozessabschluss gilt als bestandene Prüfung.

Die Probe baut das aktuelle Schema in einer leeren Datenbank im Arbeitsspeicher auf. Sie prüft alle wieder eingelesenen Felder einschließlich Audit, Fremdschlüssel, SQLite-Integrität, fünf Bestands- und Reservierungsabgleiche und die Entschlüsselbarkeit eingerichteter MFA-Geheimnisse. Die Archivnutzlast ist auf 64 MiB begrenzt. Für die Verarbeitung wird zusätzlicher Arbeitsspeicher benötigt.

## PostgreSQL-Wiederherstellungsprobe für Betreiber

Der [PostgreSQL-Befehl](../scripts/postgres-workspace-archive.mjs) verwendet dasselbe Verschlüsselungsformat und dieselbe Größenbegrenzung. Die logischen Daten sind an PostgreSQL und den Stand der Migrationen gebunden. Die Sicherung enthält nur einen Mandanten. Die Datenbank-Gesamtsicherung bleibt eine eigene Betriebsaufgabe.

1. Für `SQUIRREL_ARCHIVE_DATABASE_URL` ein getrenntes Wartungskonto mit Leserecht auf die geprüften Tabellen im Schema `public` einschließlich Audit und Migrationshistorie bereitstellen. Die API-Rolle behält ihre eingeschränkten Rechte. Die Quelle wird in einer schreibgeschützten Transaktion unter `REPEATABLE READ` gelesen.
2. Für `SQUIRREL_PROBE_DATABASE_URL` eine leere, isolierte Datenbank aus `template0` vorbereiten. Der Name muss mit `squirrel_probe_` beginnen, gefolgt von 1–40 Kleinbuchstaben, Ziffern oder Unterstrichen. Das Probenkonto benötigt Rechte zum Erstellen der Tabellen, Indizes und Funktionen in `public`. Beide Verbindungen erfordern Rollen ohne Superuser- oder BYPASSRLS-Recht. Zugangsdaten ausschließlich im geschützten Wartungsprozess setzen. Keine Worker, API-Verbindungen oder Integrationen an die Probe anschließen.
3. Die Schlüssel wie bei SQLite bereitstellen. Der Betreiber schützt auch den temporären Datenbankserver, dessen Datenträger, WAL und Protokolle. Ein Rollback garantiert keine physische Löschung. Die isolierte Umgebung nach der Probe gemäß der eigenen Aufbewahrungsregel entfernen.

```powershell
$file = 'X:\PrivateBackups\lab-pg-01.sqbak'
$result = node --import tsx scripts/postgres-workspace-archive.mjs create lab-01 $file
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL-Probe fehlgeschlagen' }
$report = $result | ConvertFrom-Json
node --import tsx scripts/postgres-workspace-archive.mjs verify lab-01 $file $report.digest
if ($LASTEXITCODE -ne 0) { throw 'Archivprüfung fehlgeschlagen' }
```

Für die spätere Prüfung mit `verify` reichen Archiv, gesicherter Bericht, Schlüssel und Probenverbindung. Die Probe führt die lokalen Migrationen in einer Transaktion aus und lädt die Datensätze in der Reihenfolge der Fremdschlüssel. Anschließend prüft sie alle zurückgestellten Bedingungen, den vollständigen Datenabgleich einschließlich generierter Spalten, die Bestands- und Reservierungsprojektionen sowie MFA. Abschließend wird die Transaktion auch bei Erfolg zurückgerollt.

Beide Erstellungsbefehle lesen nach der Probe den aktuellen Mandanten erneut. Wenn sich der logische Datenstand inzwischen geändert hat, schlägt der Befehl auch bei unveränderten Zeilenzahlen fehl. Änderungen anderer Mandanten beeinflussen den Vergleich nicht. Der separate Befehl `verify` kontrolliert ausschließlich das gespeicherte Archiv.

## Sicherung unter Wartungssperre

Für eine isolierte Wartungsprobe verwenden Betreiber den Modus `prepare`. Er sperrt Schreibzugriffe für genau einen Mandanten während Sicherung, Wiederherstellungsprobe und erneutem Datenabgleich. Die normalen Befehle oben bleiben für Sicherungen im laufenden Betrieb verfügbar. Ein erfolgreicher Abschluss gibt die Sperre wieder frei. Es werden weder Geschäftsdaten gelöscht noch Konten abgemeldet.

```powershell
node --import tsx scripts/workspace-archive.mjs prepare 'X:\Lab\fixture.sqlite' demo-leafypaw 'X:\PrivateBackups\lab-locked.sqbak'
if ($LASTEXITCODE -ne 0) { throw 'SQLite-Wartungsprobe fehlgeschlagen' }
node --import tsx scripts/postgres-workspace-archive.mjs prepare lab-01 'X:\PrivateBackups\pg-locked.sqbak'
if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL-Wartungsprobe fehlgeschlagen' }
```

- **SQLite** benötigt im Modus `prepare` Schreibzugriff auf die bereits migrierte Quelldatei. Die Sperre wird in den Mandantenstammdaten vermerkt. Nur das Setzen und Aufheben belegt kurzzeitig den datenbankweiten Schreibzugriff. Nach einem Prozessabbruch endet der Schutz spätestens nach fünf Minuten. Eine abgelaufene oder ersetzte Sperre macht das Ergebnis ungültig. Die Sperrfelder bleiben im Archiv leer.
- **PostgreSQL** benötigt Migration 0042. Jede Änderung einer geschützten Zeile nimmt eine gemeinsame transaktionsgebundene Sperre. Der Wartungsprozess fordert für den Mandanten eine exklusive Sperre an. Er bricht bei einem noch aktiven Schreiber ab. Andere Mandanten bleiben nutzbar. Die Sperre endet mit der Transaktion. Die Wartungsverbindung beendet eine fünf Minuten lang ungenutzte Transaktion.
- **Vor der Wartung** laufende Aufträge und ausgehende Aktionen prüfen. Aktive Worker, laufende Workflows, unvollständige externe KI-Anfragen mit Protokolleintrag und ungeklärte Integrationsläufe verhindern die Probe. Fehlende Schutztrigger und unbekannte Tabellen führen ebenfalls zum Abbruch. Fehlgeschlagene Zustellungen vor einem erneuten Versuch mit dem Zielsystem abgleichen. Bereits extern ausgelöste Aktionen können durch diese Sperre nicht zurückgenommen werden.
- **Während der Sperre** bleiben Lesezugriffe möglich. Direkte Schreibkonflikte meldet die API mit HTTP 503 und `WORKSPACE_MAINTENANCE`. Nach einem Fehler nur mit einem neuen Archivziel wiederholen. Keine parallelen Schemaänderungen oder direkten administrativen Eingriffe in die Sperrfelder vornehmen.

Der Vergleich muss vor dem Zurücksetzen innerhalb der gesperrten Wartungstransaktion wiederholt werden. Ein bestandener Archivtest ist keine Löschfreigabe.

## Rückimport vor der Neueinrichtung

Vor dem Wechsel alle Geräte synchronisieren. Ein nicht verbundenes Gerät erkennt den Wechsel erst beim nächsten Kontakt mit dem Server. Der Browser trennt lokale Daten, Schlüssel und Warteschlangen nach Mandant, Nutzer und Generation. Bei einem Wechsel verwirft er die alte Warteschlange. Für Inventur, Kommissionierung, Wareneingang und Einlagerung lehnt die API Anfragen mit alter Generation ab. [Hinweise für externe Clients](api.md#authentication-and-sessions) beachten.

Der Betreiber kann den unmittelbar vorangegangenen Stand übernehmen, solange der Mandant noch auf seinen Einrichtungscode wartet. Derzeit diesen Ablauf ausschließlich mit Wegwerfdaten testen. Den normalen Betrieb einschließlich Worker und Synchronisation vor dem Versuch anhalten. Die Prüfsumme aus der ursprünglichen Sicherungsquittung verwenden. Die Generation ist die aktuell ausstehende Reset-Generation, also um eins höher als im Archiv.

```sh
node --import tsx scripts/workspace-archive.mjs restore <Mandanten-ID> <Archiv> <SQLite-Datei> <SHA256> <Generation>
node --import tsx scripts/postgres-workspace-archive.mjs restore <Mandanten-ID> <Archiv> <SHA256> <Generation>
```

Absolute Pfade und dieselben Schlüssel wie bei der Wiederherstellungsprobe verwenden. Für PostgreSQL die isolierte Prüfdatenbank über `SQUIRREL_PROBE_DATABASE_URL` und das Ziel über `SQUIRREL_RESET_DATABASE_URL` angeben. Die separate Betreiberrolle braucht unter erzwungener Zeilensicherheit Leserechte für die Prüfung und Einfügerechte für die wiederherzustellenden Tabellen. Sie braucht außerdem DELETE auf pending_reset_setup, dashboard_layout_state und auth_sessions sowie UPDATE auf tenants, user_accounts, event_outbox, background_jobs und connector_runs. Der normalen API und der Sicherungsrolle diese Rechte nicht erteilen.

Die Übernahme prüft das Archiv isoliert und gleicht vor dem Commit alle eingespielten Felder mit der Prüfsumme ab. Bei falscher Generation, fehlender Einrichtungssperre oder neuen Nutzdaten bricht sie ab. Nur ein automatisch initialisierter leerer Dashboard-Zustand ist erlaubt. Die Transaktion entfernt alte Sitzungen einschließlich Reset-Freigaben, verwirft Wiederherstellungscodes für Passwörter und erhöht die Generation erneut. Der Einrichtungscode verfällt. Die Ausgabe enthält die ursprünglichen Tabellenzahlen, die neue Generation und unter `held` die Anzahl zurückgehaltener Aufträge.

Vor Wiederaufnahme alle mit `RESTORE_REVIEW` zurückgehaltenen Ereignisse, Hintergrundaufträge und Konnektorläufe einzeln mit externen Ergebnissen abgleichen. Diese Einträge bleiben im Status `dead_lettered`. Keine pauschale Wiederholung auslösen. Nach einem Verbindungsverlust zuerst Generation und Einrichtungssperre prüfen. Nach bereits abgeschlossener Neueinrichtung ist dieser Rückweg gesperrt.

### Externe Aufträge und Aufbewahrung

Für zurückgehaltene Konnektorläufe verlangt die [Warteschlange](user-guide.md#work-while-offline--offline-weiterarbeiten) einen Prüfgrund und die Bestätigung, dass der Vorgang im Zielsystem noch nicht ausgeführt wurde. Squirrel prüft diese Entscheidung nicht beim externen Dienst. Den Beleg dort anhand der ursprünglichen Vorgangskennung suchen. Bei unklarem Ausgang die Sperre bestehen lassen. Ein erneuter Versuch verwendet denselben Idempotenzschlüssel.

Vor einem Reset im Betriebsprotokoll des Betreibers Verantwortliche, Speicherort, Aufbewahrungsfrist und Wiedervorlage festhalten. Archiv und Beleg getrennt vom Schlüssel sichern. Die Wiederherstellbarkeit bis zur Freigabe prüfen. Bei Fristablauf offene Rückfragen und Aufbewahrungspflichten klären. Nach Freigabe das betreffende Archiv und seine Kopien nach der eigenen Löschrichtlinie entfernen, die Ausführung dokumentieren und den separaten Reset-Nachweis erhalten. Gemeinsame Schlüssel bleiben für andere Archive erforderlich. Keine automatische Löschung durch Squirrel.

## Einmalcode für die Neueinrichtung

Der Assistent unterstützt bereits den Zustand nach einem Reset. Bei einem erfolgreichen Reset erzeugt der Wartungsdienst diesen Zustand. Die reguläre Erstinstallation bleibt unverändert.

Für einen zurückgesetzten Mandanten ohne Konten verlangt der Assistent einen 64-stelligen Hex-Code. Der Code gilt 15 Minuten und ist an Mandant und Reset-Generation gebunden. Der bisherige Bootstrap-Token und der lokale Zugriff allein reichen nicht aus. Beispieldaten sind zunächst abgewählt. Das Anlegen des ersten Admins und der Verbrauch des Codes erfolgen in derselben Transaktion.

Der Betreiber benötigt ein eigenes, bereits vorhandenes Verzeichnis außerhalb des Projekts. Setze `SQUIRREL_RESET_CODE_DIR` auf dessen absoluten Pfad. Unter Unix nur dem Eigentümer Zugriff geben, unter Windows die ACL auf das Betreiberkonto beschränken. Das Verzeichnis von Webserver, Synchronisierung und Sicherungen ausschließen.

Bei Verlust oder Ablauf kann der Betreiber einen **bereits ausstehenden** Code erneuern. Für SQLite sind `SQUIRREL_DB_DRIVER=sqlite` und der absolute Pfad zur vorhandenen Datei in `SQUIRREL_DB_PATH` erforderlich. Für PostgreSQL werden `SQUIRREL_DB_DRIVER=postgres` und `SQUIRREL_RESET_DATABASE_URL` mit einer separaten Betreiberrolle benötigt. Diese Rolle benötigt Leserechte auf Mandant, Konten und ausstehenden Vorgang sowie Änderungsrechte für Hash und Ablaufzeit. Superuser und Rollen mit BYPASSRLS werden abgewiesen.

```sh
node --import tsx scripts/reset-setup.mjs reissue <Mandanten-ID> <Generation>
```

Nach erfolgreichem Commit zeigt der Befehl Dateipfad und Ablaufzeit an. Nur die dort genannte Datei enthält den neuen gültigen Code. Den Code vertraulich an den vorgesehenen Admin übergeben und die Datei anschließend entfernen. Eine erfolgreiche Erneuerung entwertet den vorherigen Code. Nach einem Abbruch können ungültige Dateien zurückbleiben. Diese ebenfalls entfernen. Eine fehlende Freigabe lässt sich mit dem Befehl nicht anlegen.

## Ziel und Grenzen

Ein erneut authentifizierter Admin kann den gesamten eigenen Arbeitsbereich in einen neu einzurichtenden Zustand versetzen. Die Einheit ist genau ein Mandant. Die Installation, die Daten anderer Mandanten und die Sicherheitskonfiguration des Servers bleiben erhalten. Die Webanwendung erhält weder Datenbank-Eigentümerrechte noch einen frei wählbaren Pfad oder SQL-Zugriff.

| Bereich | Ergebnis nach erfolgreichem Zurücksetzen |
| --- | --- |
| Warenwirtschaft | Lager, Plätze, Artikel, Codes, Lieferanten, Kunden, Chargen, Seriennummern, Bewegungen, Bestände, Reservierungen, Inventuren, Bestellungen, Aufträge, Prüfungen, Sendungen, Retouren, Dokumente und Finanzdaten des Mandanten verschwinden aus dem aktiven System. |
| Zusammenarbeit und Automatisierung | Notizen, Nachrichten, Workflows, Entwürfe, Freigaben, Zustellaufträge, Jobs, Wiederholungen und Integrationsdaten werden entfernt. Eine früher ausgelöste externe Zustellung kann Squirrel nicht zurückholen. |
| Konten und Einstellungen | Alle Konten einschließlich des ausführenden Admins, Rechte, Sitzungen, MFA- und Wiederherstellungsdaten, QR-Anmeldungen, Dashboard-Revisionen, lokale Modellwahl, KI-Protokolle und Modulaktivierungen werden zurückgesetzt. |
| Historie | Die alte Historie bleibt im geschützten Wiederherstellungsarchiv. Im aktiven Mandanten gibt es keine alten Audit-, Outbox- oder Idempotenzdaten mehr. Ein getrenntes Betriebsprotokoll hält Vorgangs-ID, Mandanten-ID, Admin-ID, Zeitpunkt, Archivprüfsumme, Ergebnis und neue Generation fest. Es enthält keine Fachinhalte oder Zugangsdaten. |
| Bleibt erhalten | Mandanten-ID, Name, Sprache, Zeitzone, Basiswährung, Schema und Migrationen, installierte Module, Serverrichtlinien und zentral verwaltete Schlüssel. Die Einrichtung erzeugt die Standardkonfiguration für einen neuen Mandanten. |
| Außerhalb des Systems | Bereits exportierte Dateien, Drucke, externe Dienste, Sicherungen und getrennte Geräte bleiben außerhalb der unmittelbaren Kontrolle. Bei der nächsten Verbindung werden alte lokale Daten verworfen. |

Der Dialog zeigt diese Grenzen vor der Bestätigung. Ein Zurücksetzen ist keine garantierte physische Vernichtung aller Kopien. Bestehende Aufbewahrungssperren, fehlende Berechtigungen oder unbekannte Tabellen blockieren den Vorgang.

## Ablauf

1. **Vorschau öffnen.** Nur die Admin-Seite des angemeldeten Mandanten bietet die Aktion an. Der Server leitet den Mandanten aus der Sitzung ab, prüft CSRF und Rolle und liefert Name, ID, Datenmengen je Bereich und offene Arbeiten. Brain, Workflows, Agenten und der normale Erststart können die Aktion nicht anstoßen.
2. **Identität erneut bestätigen.** Aktuelles Passwort und gegebenenfalls frischen zweiten Faktor prüfen. Fehlversuche begrenzen. Eine einmalige Berechtigung an Admin, Sitzung, Mandant, Generation und Vorschau binden. Sie verfällt nach fünf Minuten, bei Abmeldung, Rollenwechsel oder Abbruch. Keine Passwörter oder Bestätigungscodes protokollieren.
3. **Sichern.** Ein getrennter Wartungsdienst sperrt Schreibzugriffe dieses Mandanten auch für andere API-Instanzen, Worker und Synchronisation. Laufende externe Aktionen müssen beendet oder eindeutig geklärt sein. Datenstand erneut abgleichen. Bei Abweichung zurück zur Vorschau. Die Sperre wird nach Abbruch kontrolliert aufgehoben.
4. **Wiederherstellung nachweisen.** Verschlüsseltes Archiv außerhalb des Projektverzeichnisses erzeugen und mit dem getrennten [Sicherungsschlüssel](encrypted-backups.md) überprüfen. In einer isolierten Datenbank ohne Versand, Worker und externe Verbindungen wiederherstellen. Tabellenumfang, Datensätze, Fremdschlüssel, Bestände, Reservierungen, Audit und Zugänglichkeit der MFA-Schlüssel prüfen. Bei gemeinsam genutzten Datenbanken bleibt die Gesamtsicherung beim Betreiber. Mandantenadmins erhalten weder das Archiv anderer Mandanten noch Schlüssel. Ohne geprüften mandantenspezifischen Rückweg bleibt die Aktion gesperrt.
5. **Endgültig bestätigen.** Archivzeitpunkt, Löschumfang und Folgen anzeigen. Der Admin bestätigt den Verlust des laufenden Zugriffs, tippt die exakte Mandanten-ID und betätigt eine zweite, eindeutig beschriftete Schaltfläche. Keine vorausgewählte Zustimmung. Die Bestätigung ist nur für diesen geprüften Stand gültig. Bei Ablauf neue Authentifizierung verlangen.
6. **Atomar wechseln.** Der Wartungsdienst prüft die Berechtigung erneut und verbraucht sie genau einmal. Eine Transaktion ersetzt den Mandantenzustand, erhöht die Generation, entzieht alle Sitzungen, setzt eine einmalige Einrichtungssperre und speichert das Ergebnis. Keine globale Löschung, keine Deaktivierung von Fremdschlüsseln oder RLS. Unveränderliche Journale brauchen einen explizit geprüften Wartungspfad. Bei Fehler bleibt der alte Zustand erhalten. Wiederholungen mit derselben Vorgangs-ID liefern nur den vorhandenen Status.
7. **Neu einrichten.** Einmaligen, kurzlebigen Einrichtungscode über einen getrennten Betreiberkanal bereitstellen. Alte Admin-Sitzungen, frühere Bootstrap-Tokens und bloßer Zugriff über localhost reichen nicht. Code nur gehasht speichern, an ID und Generation binden und nach Verwendung verwerfen. Nach Ablauf kann nur der Betreiber ihn erneut ausstellen. Ersten Admin neu anlegen, MFA-Richtlinie anwenden, Beispieldaten standardmäßig abwählen. Worker und Integrationen erst nach Einrichtung und erneuter Prüfung aktivieren.

## Wiederherstellung und Abnahme

Eine Wiederherstellung ist ein separater Wartungsvorgang. Der Betreiber stellt das Archiv zunächst isoliert wieder her. In einer Umgebung mit mehreren Mandanten darf er ausschließlich den betroffenen Datenbestand übernehmen. Dabei erhöht sich die Generation erneut. Alte Sitzungen, Freigabecodes und Offline-Aufträge bleiben ungültig. Ausgehende Aufträge und bereits versandte Nachrichten vor einer Wiederaufnahme einzeln abgleichen. Bei unklarem Transaktionsergebnis zunächst die Vorgangs-ID prüfen und jede erneute Ausführung blockieren.

Ausschließlich kurzlebige Testdatenbanken verwenden, mit zwei Mandanten und synthetischen Konten. Vor der Abnahme müssen SQLite und PostgreSQL dieselben Prüfungen bestehen.

- [x] [Tabellenliste gegen beide Schemata prüfen](../tests/reset-preview.test.mjs). Neue Tabellen ohne Zuordnung verhindern die Freigabe. Die Sicherung enthält keine Zeilen des separaten Betriebsprotokolls.
- [x] [SQLite](../tests/maintenance-service.test.mjs) und [PostgreSQL](../tests/helpers/postgres-workspace-archive.mjs) vor und nach dem Commit unterbrechen, Ergebnis abfragen, korrekte Sicherung zurückspielen und einen anderen gültigen Stand derselben Generation abweisen.
- [ ] Fremder Mandant, fehlende Rolle, falsches Passwort, falscher zweiter Faktor, abgelaufene Berechtigung, anderer Browser und wiederverwendeter Code scheitern.
- [ ] Abbruch vor jeder Bestätigung, fehlender Schlüssel, beschädigtes Archiv und fehlgeschlagene Wiederherstellung lassen alle Betriebsdaten bestehen.
- [x] Zwei Admins bestätigen während einer offenen Schreibtransaktion auf der Warteschlange. [SQLite](../tests/maintenance-service.test.mjs) und [PostgreSQL](../tests/helpers/postgres-workspace-archive.mjs) blockieren beide Versuche. Danach kann nur der aktuelle Datenstand übernommen werden.
- [x] Sitzungen eines zweiten Mandanten bleiben erhalten. SQLite prüft den angemeldeten Nutzer über die API, PostgreSQL vergleicht die Sitzungszeilen vor und nach den Tests.
- [x] [Chrome mit SQLite](../tests/helpers/offline-recovery.mjs) und einer zweiten API-Sitzung durchläuft Reset und Rückimport bei blockiertem Netzwerkzugriff der App. Die [Browserprüfung](../tests/helpers/session-browser.js) verwirft die widerrufene Sitzung und die alte Zählung, synchronisiert eine neue und fordert die Bestätigung vor der Konnektorfreigabe. Ein lokaler Worker übernimmt den Testauftrag genau einmal.
- [ ] Auf einem zweiten physischen Gerät mit echter Netzunterbrechung wiederholen. Einen externen Testdienst mit prüfbarem Empfangsprotokoll für die Abnahme verwenden.
- [ ] Ersteinrichtung in Deutsch und Englisch mit und ohne Beispieldaten prüfen. Einmalcode, MFA, Rollen und neue leere Historie kontrollieren.
- [x] Der Rückimport vergleicht den rekonstruierten Stand vor dem Sperren alter Sitzungen und Aufträge mit der Archivprüfsumme. Die [Aufbewahrung und spätere Löschung](#externe-aufträge-und-aufbewahrung) sind beschrieben.
