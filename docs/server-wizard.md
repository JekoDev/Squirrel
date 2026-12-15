# Squirrel auf einem privaten Testserver

Der Assistent richtet eine eigene PostgreSQL-Installation mit dem Compose-Projektnamen `squirrel-wizard` ein. Er benötigt Node.js ab 24.13 und Docker mit Compose v2 mit Unterstützung für `up --wait`. Nutze einen vertrauenswürdigen Docker-Host, einen privaten Ordner und ein Terminal ohne Sitzungsaufzeichnung. Verwende ausschließlich Beispieldaten.

Der [Docker-Test auf GitHub](https://github.com/JekoDev/Squirrel/actions/runs/49431390695) hat die Einrichtung auf einem frischen Linux-System geprüft. Der [Test](../scripts/test-server-wizard-compose.mjs) legt das erste Konto über die API an, führt den Assistenten erneut aus und prüft, dass die Anmeldung funktioniert und der alte Einrichtungscode abgewiesen wird. Der SSH-Zugang und die HTTPS-Konfiguration hängen von deinem Server ab.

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

## Was bleibt zu entscheiden?

Lege Benutzer, Rollen und Lagerrechte passend zum Betrieb fest. Prüfe benötigte Module und entscheide, ob ein KI-Anbieter überhaupt verwendet werden soll. Plane vor dem Echtbetrieb HTTPS, vertrauenswürdige Hosts, Mehrfaktor-Richtlinien und eine getestete Wiederherstellung. Der Assistent veröffentlicht keine Website und nimmt keine DNS- oder Firewall-Änderungen vor. Für bestehende Datenbanken und eigene Konfigurationen gilt die [Betriebsanleitung](postgres-migrations.md).
