# Squirrel auf dem Server einrichten und online stellen

Der Assistent richtet eine eigene PostgreSQL-Installation mit dem Compose-Projektnamen `squirrel-wizard` ein. Er benötigt Node.js ab 24.13 und Docker mit Compose v2 mit Unterstützung für `up --wait`. Nutze einen vertrauenswürdigen Docker-Host, einen privaten Ordner und ein Terminal ohne Sitzungsaufzeichnung. Verwende ausschließlich Beispieldaten.

Der [Docker-Test auf GitHub](https://github.com/JekoDev/Squirrel/actions/runs/49431390695) hat die Einrichtung auf einem frischen Linux-System geprüft. Der [Test](../scripts/test-server-wizard-compose.mjs) legt das erste Konto über die API an, führt den Assistenten erneut aus und prüft, dass die Anmeldung funktioniert und der alte Einrichtungscode abgewiesen wird. Der SSH-Zugang und die HTTPS-Konfiguration hängen von deinem Server ab.

## Installation per Agent und SSH

Für einen frischen Linux-Server mit Git, Node.js und Docker kann dein Agent die Installation per SSH vorbereiten. Verwende einen geprüften SSH-Zugang und einen eigenen Projektordner. Die folgenden Beispiele setzen den SSH-Alias `lager` voraus. Vor der ersten Verbindung den Hostschlüssel beim Hoster abgleichen. Der Agent prüft die gewünschte Git-Version auf dem Server vor dem Start.

Prüfe zuerst vom PC aus mit `node scripts/setup-remote.mjs lager --preflight`, ob Linux, Git, Node.js ab 24.13, Docker-Zugriff, Compose mit `--wait` und ein beschreibbarer Heimatordner verfügbar sind. Der Befehl installiert nichts und startet keine Container. Behebe gemeldete Probleme und wiederhole die Prüfung. Prüfe bestehende Installationen, DNS und die Belegung der Ports separat. Für einen neuen Server geht es so weiter.

```sh
node scripts/setup-remote.mjs lager --prepare
node scripts/setup-remote.mjs lager --tunnel
```

Beide Befehle laufen auf deinem PC im geprüften Git-Klon mit Node.js ab 24.13 und OpenSSH. Der SSH-Alias muss ohne Passwortabfrage funktionieren. Der erste Befehl holt den lokalen Commit aus dem öffentlichen Repository nach `~/squirrel` auf dem Server. Ein vorhandener Ordner wird nur bei passender Herkunft, identischer Revision und sauberem Git-Stand verwendet. Eine zusätzliche `.env` blockiert die Einrichtung.

Bei „Konto ausstehend“ öffnet der Agent mit dem zweiten Befehl in einem eigenen Prozess den [SSH-Tunnel](#zugang-von-deinem-pc) und anschließend den Browser. Bei belegtem Port abbrechen. **Nur du** öffnest ein eigenes Terminal ohne Aufzeichnung und lässt dir den Code anzeigen.

```sh
ssh -t lager 'cd squirrel && node scripts/setup-server.mjs --show-code'
```

Übertrage ihn direkt in den Einrichtungsdialog und wähle dein Passwort. Gib beides niemals in den Chat ein. Melde dem Agenten einfach „Konto erstellt“. Er wiederholt nur den Befehl mit `--prepare`. Der entfernt den Code nach der Kontoanlage. Bei „Konto eingerichtet“ die private Anmeldung testen, den Tunnel schließen und die Voraussetzungen für den [Online-Zugang](#online-zugang) einschließlich DNS und Firewall erfüllen. Der Agent führt dann auf deinem PC diesen Befehl aus, der den Online-Befehl auf dem Server und die externe Prüfung kombiniert.

```sh
node scripts/setup-remote.mjs lager --online lager.example.org
```

Der Befehl verändert keine DNS-Einträge oder Firewall-Regeln. Bei verzögerter Zertifikatsausstellung nur die externe Prüfung mit `--check-online` wie unten wiederholen. Die Website kann bereits erreichbar sein. Bei einem vorhandenen Online-Server gilt die [Update-Anleitung](#online-installation-aktualisieren).

## Zugang von deinem PC

Führe auf dem Server im entpackten Projektordner `node scripts/setup-server.mjs` aus. Die Datenbank bleibt im internen Docker-Netz. Die Weboberfläche lauscht nur auf dem Server selbst. Wenn du dich bereits mit SSH verbindest, öffne auf deinem eigenen PC ein zweites Terminal und ersetze `name` und `server` durch deine SSH-Zugangsdaten.

```sh
ssh -N -L 127.0.0.1:3001:127.0.0.1:3001 name@server
```

Überprüfe bei der ersten Verbindung den Hostschlüssel über einen vertrauenswürdigen Kanal. Lass dieses Fenster offen und öffne [Squirrel](http://127.0.0.1:3001) auf deinem PC. Stelle sicher, dass dort der Einrichtungsdialog für deinen Server erscheint. Gib den privaten Einrichtungscode nur in diesem Dialog ein. Nach dem Anlegen des Kontos führe im Serverterminal erneut `node scripts/setup-server.mjs` aus. Dann kannst du den Tunnel mit Strg+C schließen.

## Was ist vorbereitet?

- Der Assistent erzeugt getrennte Zufallswerte für den Datenbankbesitzer, die Anwendung, den ersten Zugang und die Verschlüsselung der Authenticator-Schlüssel. Bewahre `.env.squirrel-wizard` mit privaten Zugriffsrechten auf. Die Datei enthält nach Abschluss weiterhin Schlüssel. Der ausgegebene Einrichtungscode ist bis zur Kontoerstellung vertraulich.
- Der Arbeitsbereich heißt `main`. Die vorgegebene Auswahl lässt die Datenbank leer. Beispieldaten kannst du bei der Einrichtung wählen. Mit **Erweitert** lässt sich bei der Anmeldung an einen bereits angelegten Arbeitsbereich dessen Kennung wählen.
- Die bestehende Compose-Konfiguration richtet die Tabellen ein, startet die Anwendung und den Hintergrunddienst und prüft die Erreichbarkeit der API. Der zweite Aufruf liest den Kontostatus aus der API, entfernt den Einrichtungscode und startet den API-Dienst neu.
- Prüfe die Dienste mit `docker compose --project-name squirrel-wizard --env-file .env.squirrel-wizard -f compose.postgres.yaml ps -a`. Der einmalige Dienst `setup` soll mit Code 0 beendet sein. Zum Stoppen verwende denselben Befehl mit `stop` anstelle von `ps -a`. Zum Fortsetzen verwende `start`. Bewahre das Volume und die Schlüssel zusammengehörig auf.

## Online-Zugang

Dieser Weg ist für eine eigene Subdomain auf einem Linux-Server mit freien TCP-Ports 80 und 443 vorgesehen. Die Freigabe macht die Anmeldung öffentlich erreichbar. Verwende für die Entwicklungsvorschau einen eigenen Testserver mit Beispieldaten. Lege vor der Freigabe ein starkes Admin-Passwort an, aktiviere den Authenticator und sichere die Daten und die private Konfiguration. Prüfe, dass du weiter per SSH auf den Server kommst.

1. Wähle eine eigene Adresse wie `lager.example.org`. Ersetze den Beispielnamen in allen Befehlen. Kontrolliere beim Hoster, dass der A-Eintrag auf diesen Server zeigt. Setze AAAA nur mit funktionierendem IPv6. Prüfe die Auflösung von außerhalb. Verwende direktes DNS ohne weiteren vorgeschalteten Proxy.
2. Prüfe, dass die Ports frei sind und das Docker-Netz `172.30.217.0/28` keine vorhandenen Netze überlappt. Verwende ein aktuelles Docker Compose v2 mit [Unterstützung für `!reset`](https://docs.docker.com/reference/compose-file/merge/). Bei bereits belegten Ports folge der [Anleitung für einen vorhandenen Proxy](reverse-proxy.md). Stoppe keine fremden Dienste.
3. Erlaube nach Freigabe TCP 80 und 443 beim Hoster und in der Server-Firewall. Lass API-Port 3001, Datenbank und Modellserver von außen geschlossen. Führe im eingerichteten Projektordner folgenden Befehl aus.

```sh
node scripts/setup-server.mjs --online lager.example.org
```

Der Assistent prüft die private Einrichtung, speichert den Namen in `.env.squirrel-online` und startet [Caddy](https://caddyserver.com/docs/automatic-https) mit einem eigenen Zertifikatsvolume. Die API hat im Online-Modus keinen veröffentlichten Host-Port. Der [Proxy](../deploy/Caddyfile) erreicht sie über das eigene Docker-Netz. Nur der konfigurierte Proxy wird als direkter Vermittler akzeptiert.

4. Öffne auf deinem PC außerhalb des Servernetzes den Projektordner und prüfe die Adresse. Dafür brauchst du Node.js ab 24.13. Die privaten Konfigurationsdateien bleiben auf dem Server.

```sh
node scripts/setup-server.mjs --check-online lager.example.org
```

Der Test prüft die Weiterleitung auf HTTPS, das Zertifikat, die Weboberfläche, PostgreSQL, den abgeschlossenen Einrichtungsdialog und die Bestandssperre für Besucher. Bei Fehlern nennt er den betroffenen Schritt und endet mit Code 1. Ein erfolgreicher Test auf dem Server selbst belegt nur den Zugriff von dort. Prüfe die An- und Abmeldung zusätzlich im Browser.

Für eine manuelle Kontrolle der Weiterleitung und der API helfen diese Befehle. Erwarte `bootstrapRequired: false` und HTTP 401. Verwende keine Option zum Überspringen der Zertifikatsprüfung.

```sh
curl -I http://lager.example.org/
curl -fsS https://lager.example.org/api/v1/auth/status
curl -sS -o /dev/null -w '%{http_code}\n' https://lager.example.org/api/v1/inventory
```

5. Teste Anmeldung, Bestand und Abmeldung im Browser. Öffne anschließend die gleiche HTTPS-Adresse in den Apps. Prüfe nach einem geplanten Neustart, dass Daten und Anmeldung erhalten bleiben. Der Assistent kann mit derselben Domain erneut ausgeführt werden. Für Status und Stoppen verwende beide Konfigurationsdateien.

```sh
docker compose -p squirrel-wizard --env-file .env.squirrel-wizard --env-file .env.squirrel-online -f compose.postgres.yaml -f compose.online.yaml ps -a
```

Falls die Prüfung fehlschlägt, ersetze `ps -a` durch `stop edge`, um den öffentlichen Zugang zu stoppen. Behalte alle Volumes und die beiden Konfigurationsdateien. Prüfe DNS, Portbelegung, Zertifikatsausstellung und den Zustand der Dienste, bevor du den Online-Befehl wiederholst. Bei einem bestehenden Online-Projekt müssen auch bei Updates beide Compose-Dateien geladen werden.

## Online-Installation aktualisieren

Der Befehl `--online` startet das vorhandene Image. Verwende für einen Versionswechsel `--update-online`. Plane ein Wartungsfenster für Sicherung, Build und Migration ein. Prüfe vorher die [Wiederherstellung](encrypted-backups.md), den freien Speicher und die private Sicherung beider Konfigurationsdateien. Bewahre die bisherige Git-Revision auf. Stelle die geprüfte neue Version im gleichen Projektordner bereit. Datenbank, API, Hintergrunddienst und Proxy müssen vor dem Start laufen.

Verwende einen eigenen Sicherungsschlüssel außerhalb des Projekts. Das folgende Beispiel setzt ein privates Verzeichnis für Schlüssel und ein getrenntes Sicherungsziel voraus. Passe die Pfade an. Erzeuge den Schlüssel nur beim ersten Mal und hinterlege eine geschützte Kopie separat.

```sh
export SQUIRREL_BACKUP_KEY_FILE="$HOME/squirrel-keys/backup.key"
node scripts/backup-archive.mjs keygen
```

Setze bei jeder weiteren Wartung dieselbe Umgebungsvariable. Verwende für jeden Lauf einen neuen absoluten Dateinamen.

```sh
node scripts/setup-server.mjs --update-online lager.example.org "/backups/squirrel-$(date -u +%Y%m%dT%H%M%SZ).sqbak"
```

Der Assistent stoppt die schreibenden Dienste, verschlüsselt den PostgreSQL-Export und vergleicht den entschlüsselten Inhalt mit dem Export. Die Sicherung enthält alle Arbeitsbereiche. Bis zu 32 GiB Exportgröße werden unterstützt. Bei einem Fehler vor der Migration versucht der Assistent, die bisherigen Container wieder zu starten. Prüfe deren Zustand. Nach Beginn der Migration darfst du bei einem Fehler erst nach Prüfung des Schemas und der Sicherung zurückwechseln. Bewahre alle Volumes auf.

Während der Wartung sperrt der Assistent weitere Online-Aufrufe im Projektordner. Bleibt nach einem Prozessabbruch das leere Verzeichnis `.env.squirrel-maintenance` zurück, prüfe zuerst laufende Prozesse, Dienstzustand und Migrationsstand. Entferne die leere Sperre erst, wenn keine Wartung mehr läuft.

Prüfe anschließend von außen mit `--check-online` wie oben beschrieben. Teste Anmeldung, vorhandene Artikel, Hintergrunddienst und gegebenenfalls Gemma. Kontrolliere die Wiederherstellbarkeit der Sicherung in einer getrennten Umgebung. Der Lesetest allein belegt keine erfolgreiche Datenbankwiederherstellung.

## KI auf dem Server auswählen

Squirrel läuft ohne KI. Wenn die Person ausdrücklich Gemma möchte, prüfe Speicherplatz, RAM und die [Modellinformationen](brain.md) vor dem Download. Das optionale Compose-Profil `gemma` startet Ollama im Netzwerkbereich der API, gebunden an deren Loopback-Adresse. Es veröffentlicht keinen eigenen Port. Die folgenden Beispiele sind für den Online-Modus. Bei privater Installation entfallen `--env-file .env.squirrel-online` und `-f compose.online.yaml`.

```sh
stack() {
  docker compose -p squirrel-wizard --env-file .env.squirrel-wizard --env-file .env.squirrel-online -f compose.postgres.yaml -f compose.online.yaml --profile gemma "$@"
}
stack up -d --no-deps ollama
stack exec ollama ollama pull gemma4:e2b
stack exec ollama ollama list
```

Wähle anschließend im Arbeitsbereich [Ollama als lokalen Anbieter](agent-setup.md#gemma-auf-wunsch) und prüfe einen Entwurf. Nach einer Neuerstellung des API-Containers führe `stack up -d --no-deps --force-recreate ollama` aus, damit der Modelldienst den aktuellen Netzwerkbereich verwendet.

Für einen externen Anbieter kann die Administration stattdessen das [Profil TEAM](brain.md#offer-multiple-external-models-to-a-workspace) in der privaten Datei `.env.squirrel-wizard` hinterlegen. Verwende beim Assistenten `tenantId` mit dem Wert `main`. Nur die API erhält `SQUIRREL_AI_REMOTE_ENABLED`, `SQUIRREL_AI_REMOTE_PROFILES` und `SQUIRREL_AI_PROFILE_TEAM_KEY`. Gib die Datei und die Ausgabe von `docker compose config` niemals im Chat aus. Starte den Assistenten erneut im gewählten Modus, aktiviere das Profil als Admin und vergib die [persönlichen Tageslimits](brain.md#external-model-access-and-daily-input-limits).

## Optionaler Versand nach Freigabe

Standardmäßig bleibt der Versand aus. Für einen passenden [HTTPS-Maildienst](../WORKFLOW_SPEC.md) ergänze in der privaten Datei `.env.squirrel-wizard` die vier Werte `SQUIRREL_MAIL_TENANT=main`, `SQUIRREL_MAIL_RECIPIENTS` mit einzelnen erlaubten Adressen durch Komma getrennt, `SQUIRREL_MAIL_RELAY_URL` mit der HTTPS-Adresse ohne Zugangsdaten oder Abfrageparameter und `SQUIRREL_MAIL_RELAY_TOKEN` mit dem geheimen Dienstschlüssel. Starte den Assistenten erneut im bisherigen Modus. Nur die API erhält diese Einstellungen.

Prüfe den Ablauf mit einem freigegebenen Testpostfach. Der Hintergrunddienst erstellt den Entwurf. Nach Admin-Freigabe bestätigt HTTP 202 nur die Annahme durch den Dienst. Prüfe den Eingang separat. Bei unklarem Status zuerst beim Dienst anhand des Vorgangsschlüssels nachsehen, um Doppelversand zu vermeiden.

## Was bleibt zu entscheiden?

Lege Benutzer, Rollen und Lagerrechte passend zum Betrieb fest. Prüfe benötigte Module und entscheide, ob ein KI-Anbieter verwendet werden soll. Plane Mehrfaktor-Richtlinien und eine getestete Wiederherstellung. Der Online-Befehl startet den Webzugang. DNS und Firewall werden beim Hoster und auf dem Server separat eingerichtet. Für bestehende Datenbanken und eigene Konfigurationen gilt die [Betriebsanleitung](postgres-migrations.md).
