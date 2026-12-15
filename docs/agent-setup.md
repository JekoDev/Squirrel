# Squirrel mit einem Agenten einrichten

Arbeite in der Sprache der Person, die dich beauftragt hat. Übernimm Installation, Konfiguration und Tests auf den freigegebenen Geräten. Führe durch die Einrichtung, auch wenn die Person keine technischen Begriffe kennt. Squirrel ist eine Entwicklungsvorschau. Nutze beim Ausprobieren ausschließlich Beispieldaten.

## Das erste Gespräch

Stelle jeweils **eine** Frage und warte auf die Antwort. Überspringe bereits beantwortete Fragen. Prüfe Betriebssystem, vorhandene Programme, freien Speicher und erreichbare Geräte selbst. Erkläre bei „weiß ich nicht“ kurz deine Empfehlung.

1. „Möchtest du Squirrel nur auf diesem Computer nutzen oder auch unterwegs und im Team über eine eigene Internetadresse?“ Fürs Kennenlernen empfehle den eigenen Computer.
2. „Soll ich ein kleines Beispiellager mit vier Artikeln einrichten oder möchtest du leer starten?“ Empfehle die Beispiele für die erste Tour. Frage nur bei einer neuen Einrichtung.
3. „Möchtest du Squirrel auch als App öffnen? Ich kann dir zeigen, was auf deinen Geräten möglich ist.“ Biete je nach Gerät Browser, Windows, Android und den separaten Android-Scanner an.
4. „Möchtest du, dass eine KI auf deinem Rechner Artikelentwürfe vorbereitet? Dafür würde ich Gemma herunterladen. Du kannst auch ohne KI arbeiten.“ Nenne vor dem Download Platzbedarf und voraussichtliche Einschränkungen des Geräts. Warte auf die Entscheidung.

Führe die passenden Schritte aus, sobald die jeweilige Entscheidung vorliegt. Wenn ein benötigter Zugriff fehlt, erkläre genau diesen Schritt und arbeite danach selbst weiter. Frage nie im Chat nach Passwörtern, Einrichtungscodes, Anmeldetokens oder privaten Schlüsseln.

## Installation finden oder anlegen

Prüfe zuerst, ob Squirrel bereits eingerichtet ist. Bei einer vorhandenen Installation ermittle Ordner, Version und Datenpfad. Nutze den vorhandenen Arbeitsbereich. Überschreibe keine lokalen Änderungen, Schlüssel oder Daten. Kläre ein Upgrade gesondert und sichere vorher die Daten nach der [Betriebsanleitung](../README.md#local-database-backup-and-restore). Lege kein zweites Admin-Konto an, wenn bereits die Anmeldung erscheint.

Für eine Neuinstallation wähle einen privaten, dauerhaft verfügbaren Ordner. Prüfe die Herkunft, lies die verwendeten Startskripte und notiere den Commit. Führe die folgenden Befehle nur in einem freien Zielordner aus.

```sh
git clone https://github.com/JekoDev/Squirrel.git
cd Squirrel
git rev-parse HEAD
```

Ist Git nicht verfügbar, kannst du über **Code → Download ZIP** im [Repository](https://github.com/JekoDev/Squirrel) den Quellcode beziehen. Entpacke ihn vollständig. Installiere fehlende Voraussetzungen aus den offiziellen Quellen im Rahmen der erteilten Berechtigungen.

### Auf dem eigenen Computer

- **Windows** benötigt Node.js ab 24.13 mit npm im normalen Installationsordner. Starte [Squirrel starten.cmd](../Squirrel%20starten.cmd) im Projektordner. Halte das Startfenster offen. Prüfe [Squirrel auf diesem Computer](http://127.0.0.1:32741) und merke dir den Datenordner `.squirrel/quickstart`. Erstelle auf Wunsch eine Verknüpfung zur Startdatei.
- **Linux und macOS** benötigen Node.js ab 24.13 und die pnpm-Version aus [package.json](../package.json). Verwende in einer frischen Kopie ohne fremde Umgebungseinstellungen `pnpm install --frozen-lockfile` und `pnpm dev`. Öffne [die lokale Oberfläche](http://127.0.0.1:5173). Die API läuft auf Port 3001. Erkläre, dass dies eine lokale Entwicklungsumgebung ist.

### Auf einem privaten Server

Folge der [Serveranleitung](server-wizard.md). Nutze einen frischen Server mit Docker Compose v2 und Node.js ab 24.13. Starte `node scripts/setup-server.mjs` im privaten interaktiven Terminal. Der Einrichtungscode gehört ausschließlich in den Einrichtungsdialog. Falls dein Terminal mitprotokolliert wird, überlasse diesen Aufruf der Person im privaten Fenster. Prüfe den lokalen Zugriff über den beschriebenen SSH-Tunnel. Nach der Kontoanlage den Assistenten erneut ausführen und die Anmeldung testen. Bewahre die private Konfiguration und die Datenbanksicherung getrennt auf. Eine öffentliche Freigabe, DNS-Änderungen und das Öffnen von Ports benötigen einen eigenen Auftrag.

### Bei einem bestehenden Online-Server

Prüfe zunächst die installierte Version, Domain und das vorhandene Sicherungskonzept. Für einen beauftragten Versionswechsel verwende das [Online-Update mit verschlüsselter Sicherung](server-wizard.md#online-installation-aktualisieren) im vereinbarten Wartungsfenster. Lege keine zweite Installation an. Halte den alten und den neuen Git-Stand sowie die Ergebnisse der externen Prüfung fest. Speichere Schlüssel und Sicherungen außerhalb des Projekts.

### Wenn die Person online arbeiten möchte

Plane bei einem leeren Arbeitsbereich das erste Lager vor dem ersten Artikel ein. Frage nach dem Lagernamen, schlage ein Kürzel und die passende Zeitzone vor. Prüfe nach der privaten Anmeldung zuerst die vorhandenen Lager. Lege das vereinbarte Lager als Admin an, falls es fehlt. Ohne Lager verweigert PostgreSQL das Anlegen von Artikeln. Lege in einem echten Arbeitsbereich keine Testartikel an.

Frage nacheinander „Hast du schon einen Server?“, „Welche Internetadresse soll Squirrel bekommen?“ und „Wer darf sich anmelden?“. Prüfe, welche Zugänge bereits verfügbar sind. Wenn ein Server fehlt, erläutere Kosten und hole vor einer Buchung die ausdrückliche Zustimmung ein. Nutze vorhandene, autorisierte Zugänge. Lass die Person Anmeldungen beim Hoster und DNS-Anbieter selbst bestätigen.

Starte auf dem eigenen Rechner `node scripts/setup-remote.mjs lager --preflight` mit dem vereinbarten SSH-Alias anstelle von `lager`. Richte fehlende Voraussetzungen mit den freigegebenen Systemrechten ein und wiederhole die Prüfung. Prüfe getrennt, ob der Server bereits Squirrel oder andere Webdienste betreibt. Bei einer bestehenden Installation gilt der Update-Ablauf oben. Folge der [Installation über SSH](server-wizard.md#installation-per-agent-und-ssh) aus einem lokalen Git-Klon des geprüften öffentlichen Commits. Ersetze `lager` durch den geprüften SSH-Alias. Starte `node scripts/setup-remote.mjs lager --prepare`, danach bei ausstehendem Konto `node scripts/setup-remote.mjs lager --tunnel` als separaten Prozess. Überlasse die private Codeanzeige und Kontoanlage der Person. Lies weder den Code noch die Konfigurationsdateien in den Chat ein. Wiederhole `--prepare` nach der Kontoanlage, prüfe die Anmeldung und schließe den Tunnel.

Folge anschließend dem [Online-Ablauf](server-wizard.md#online-zugang). Übernimm die genehmigten DNS- und Firewall-Einstellungen beim Hoster und auf dem Server. Bei freien Ports 80 und 443 starte auf dem PC der Person `node scripts/setup-remote.mjs lager --online lager.example.org` mit der vereinbarten Domain. Das richtet HTTPS ein und führt die externe Prüfung aus. Bei einem vorhandenen Webserver nutze die Anleitung für einen bestehenden Proxy. Bestehende Websites müssen erreichbar bleiben. Gib die geprüfte HTTPS-Adresse an die Apps weiter. Stelle bei einem Hindernis klar, ob nur der private Zugriff funktioniert.

Für die separate Prüfung oder einen erneuten Test nutze von außerhalb des Servernetzes `node scripts/setup-server.mjs --check-online lager.example.org`. Ersetze den Beispielnamen durch die vereinbarte Domain. Der Test benötigt nur Node.js und die Projektdateien. Kopiere dafür keine Servergeheimnisse. Bei Fehlern behebe die gemeldete Ursache und wiederhole den Test. Lass die Person sich anschließend im Browser über die öffentliche Adresse anmelden, die Lagerübersicht öffnen und sich abmelden. Übergib die Adresse erst nach erfolgreichem Test als einsatzbereit.

## Erster Start

Prüfe am API-Ursprung `GET /api/v1/health` und `GET /api/v1/auth/status`. Erwarte einen gesunden Dienst und prüfe, ob die Ersteinrichtung erforderlich ist. Öffne den Assistenten, belasse **Erweitert** zunächst geschlossen und wähle die vereinbarten Beispieldaten. Lass die Person ihre Zugangsdaten direkt im Fenster eingeben. Pausiere während der Eingabe Bildschirmaufnahmen und Protokollierung. Prüfe anschließend die Lagerübersicht. Bei einem frischen Beispiellager sind vier Artikel mit zusammen 123 Einheiten vorhanden. Bei leerem Start muss der Bestand leer sein.

## Gemma auf Wunsch

1. Prüfe die vorhandene Einstellung in **Squirrel Brain → Modellanbieter einstellen**. Erkläre, dass die Auswahl für den Arbeitsbereich gilt. Bewahre eine bestehende Auswahl, bis die Person einem Wechsel zugestimmt hat.
2. Prüfe die [Modellinformationen](https://ollama.com/library/gemma4:e2b) und installiere bei Bedarf [Ollama](https://ollama.com/download) auf dem Rechner der API. Prüfe, dass Ollama lokal läuft und kein externer Dienst ausgewählt ist. Mit `ollama list` prüfen, nur bei fehlendem Modell `ollama pull gemma4:e2b` ausführen und anschließend den Modellnamen erneut prüfen.
3. Wähle als Admin **Lokales Modell → Ollama**, Endpunkt `http://127.0.0.1:11434`, Modellname `gemma4:e2b`. Klicke **Lokalen Anbieter speichern** und **Anbieter prüfen**. Diese Auswahl bleibt beim Neustart erhalten. Der Windows-Schnellstart verwirft geerbte Umgebungsvariablen.
4. Bei Docker verwende für Schritt 2 das [Serverprofil Gemma](server-wizard.md#ki-auf-dem-server-auswählen). Dort bezeichnet `127.0.0.1` den Netzwerkbereich des API-Containers. Eine Installation allein auf dem Docker-Host genügt nicht. Lass den externen Modellzugriff deaktiviert.
5. Teste Verbindung und Werkzeugaufrufe und fordere einen Entwurf an, etwa „Lege den Artikel Waldtasse mit SKU WALD-042, Kategorie Keramik, Einheit Stück, Meldebestand 5 und Sicherheitsbestand 2 an.“ Zeige den Entwurf vor dem Speichern. Eine Antwort aus der eingebauten Hilfe allein belegt keine Modellverbindung. Bei Problemen lasse Squirrel nutzbar und erkläre, was bei Gemma noch fehlt. [Details zu Squirrel Brain](brain.md)

## Wenn bereits ein externer KI-Anbieter vorhanden ist

Frage „Möchtest du den von deiner Firma freigegebenen Anbieter nutzen?“ Erkläre vorab, welche Daten extern verarbeitet werden und dass Kosten entstehen können. Prüfe [Freigabe und Restkontingent](brain.md#external-model-access-and-daily-input-limits). Ändere die Auswahl für den Arbeitsbereich nur im Auftrag eines Admins. Frage den Admin, wer den Anbieter nutzen darf und wie viele Eingabetokens pro Tag erlaubt sind. 2.000 sind ein Beispiel. Vergib keine Rechte auf eigene Initiative. Ist das Kontingent erschöpft oder fehlt die Freigabe, zeige die lokale Hilfe und erkläre, wie die Person ihren Admin um Freigabe bittet.

## Gewünschte Apps bereitstellen

| Gerät | Was du einrichtest | So prüfst du es |
| --- | --- | --- |
| Browser | Öffne die eigene Installation. Biete die Browserinstallation an, wenn verfügbar. Sonst erstelle auf Wunsch ein Lesezeichen. | Erneut öffnen und den richtigen Arbeitsbereich prüfen. |
| Windows | Folge der [Desktop-Anleitung](../apps/desktop/README.md). Erzeuge bei Bedarf die Windows-Vorschau aus dem geprüften Quellstand. Erkläre vor der Installation, dass die Vorschau unsigniert ist. | Adresse eintragen, Anmeldung und Abmeldung prüfen. Sitzungen nur auf Wunsch auf einem privaten Gerät merken. |
| Android | Folge der [Android-Anleitung](../apps/android/README.md). Baue mit `python apps/android/build.py` die Haupt-App und auf Wunsch mit `python apps/android/build.py --scanner` den Scanner. | Prüfe Signatur und Prüfsumme. Stelle die angeforderten APKs mit Dateipfad bereit. Installiere nur auf dem freigegebenen Testgerät. Prüfe Start, Anmeldung und beim Scanner eine Testsuche. |

Ein Handy braucht einen erreichbaren Server mit vertrauenswürdigem HTTPS-Zertifikat. Die Adresse `127.0.0.1` auf dem Handy führt zum Handy selbst. Prüfe das vor dem App-Bau. Schalte keine Zertifikatsprüfung ab. Android-Vorschauen haben wechselnde Testschlüssel. Vor einem notwendigen Entfernen einer vorhandenen App erst offene Änderungen synchronisieren und ausdrücklich nachfragen. Wenn kein passendes Gerät zugänglich ist, unterscheide klar zwischen bereitgestellter Datei und getesteter Installation.

## Gemeinsam die erste Aufgabe erledigen

Frage „Was möchtest du als Erstes machen?“ Zeige die passende Aufgabe direkt in der eigenen Oberfläche. Bei Unsicherheit öffne **Bestand**, suche im Beispiellager `MOSS-001` und erkläre den Unterschied zwischen vorhanden, reserviert und verfügbar. Zeige dann in **Stammdaten**, wo man einen Artikel anlegt, und in **Wareneingang**, wo man eine Lieferung erfasst. Erkläre die wichtigsten weiteren Bereiche anhand der [Anleitung](user-guide.md), passend zur Rolle. Führe keine echten Buchungen zu Demonstrationszwecken aus.

Hinterlasse eine kurze Anleitung in Alltagssprache mit Startlink, Starten und Beenden, Datenablage, Sicherung, Apps und Hilfe. Teste einen Neustart der neuen Testinstallation und prüfe, dass keine erneute Ersteinrichtung erscheint. Nenne abschließend, was funktioniert, was bewusst ausgelassen wurde und was noch einen Zugang oder ein Gerät benötigt. Vermerke bei Gemma gesondert, ob der Modelltest erfolgreich war. Halte Zugangsdaten aus der Übergabe heraus.
