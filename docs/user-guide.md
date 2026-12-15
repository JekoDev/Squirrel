# Squirrel user guide

Select the question mark in the top bar to search help without a model. Expand a topic and choose **Open page**. Restricted topics explain who can help. Queries stay in your browser.

Über das Fragezeichen oben kannst du ohne KI suchen. Öffne ein Thema und wähle **Seite öffnen**. Bei fehlenden Rechten erfährst du, wer dir helfen kann. Die Suche bleibt im Browser.

This guide is generated from the same curated articles used by Squirrel Brain’s `help.search` tool. Brain returns matching instructions in the selected UI language and includes access requirements. The help tool is read-only; it does not create or change records.

Diese Anleitung wird aus denselben redaktionell gepflegten Artikeln wie Squirrel Brains Tool `help.search` erzeugt. Brain gibt passende Anleitungen in der gewählten UI-Sprache zurück und nennt die Zugriffsanforderungen. Das Hilfetool ist schreibgeschützt und legt keine Datensätze an oder ändert sie.

Try **Help: How do I add a user?** in Brain. The Squirrel server answers recognized help questions directly, even without a configured model.

Frag Brain zum Beispiel **Wo kann ich einen Nutzer hinzufügen?**. Mit **Hilfe:** kannst du die Suche gezielt starten. Erkannte Hilfefragen beantwortet der Squirrel-Server auch ohne konfiguriertes Modell.

Regenerate this file after changing the help catalog with `pnpm docs:guide`.

## Control duplicate product names / Doppelte Artikelnamen zulassen oder sperren

**Access / Zugriff:** Workspace administrators. Administratoren des Arbeitsbereichs.

**English:** Open Catalog and turn off Allow duplicate product names. New products, imports and renames must then use a unique name, including against archived products. Existing duplicates remain editable. Turn it back on for warnings only.

**Deutsch:** Öffne Stammdaten und entferne den Haken bei „Doppelte Artikelnamen zulassen“. Beim Anlegen, Importieren und Umbenennen müssen Namen dann eindeutig sein. Auch archivierte Artikel zählen mit. Bestehende Duplikate bleiben bearbeitbar. Setze den Haken wieder, wenn eine Warnung genügt.

**If access is denied / Bei fehlendem Zugriff:** Ask a workspace administrator to change this setting. Bitte einen Administrator, diese Einstellung zu ändern.

## Review an agent draft / Agentenentwurf prüfen

**Access / Zugriff:** Users with catalog management and edit access to all warehouses. Stammdatenverwaltung mit Schreibrecht für alle Lager.

**English:** Keep the requesting session signed in. Within five minutes sign in separately to the same account, open Catalog → Review agent drafts, check the SKU and each proposed value, then reject or approve and save.

**Deutsch:** Lass die anfragende Sitzung angemeldet. Melde dich innerhalb von fünf Minuten separat mit demselben Konto an. Öffne Stammdaten → Agentenentwürfe prüfen, kontrolliere SKU und alle vorgeschlagenen Werte. Wähle Ablehnen oder Freigeben und speichern.

**If access is denied / Bei fehlendem Zugriff:** Ask a catalog manager about agent drafts. Frage die Stammdatenverwaltung nach Agentenentwürfen.

## Enable or disable QR sign-in / QR-Anmeldung aktivieren oder deaktivieren

**Access / Zugriff:** Workspace administrators. Administratoren des Arbeitsbereichs.

**English:** Open Account from your profile and toggle QR sign-in for this workspace. Switching it off invalidates pending codes and approvals. Password sign-in and active sessions stay available.

**Deutsch:** Öffne über dein Profil das Konto und schalte „QR-Anmeldung für diesen Arbeitsbereich“ ein oder aus. Beim Ausschalten verfallen offene Codes und Freigaben. Passwortanmeldung und aktive Sitzungen bleiben erhalten.

**If access is denied / Bei fehlendem Zugriff:** Ask a workspace administrator to change QR sign-in. Bitte einen Administrator, die QR-Anmeldung zu ändern.

## Sign in on a computer with a QR code / Mit dem Handy am Computer anmelden

**Access / Zugriff:** Accounts signed in on a phone. Personen, die auf dem Handy angemeldet sind.

**English:** Both devices need the same HTTPS address. The local Windows quick start only runs on your PC. Choose Sign in with QR code on your computer. Scan with the phone camera and open in your signed-in browser. Check the account and address, enter the six digits from your own computer, then approve. Confirm the username on the computer within 90 seconds. Never use a code sent to you. Choose Back to password to cancel.

**Deutsch:** Beide Geräte brauchen dieselbe HTTPS-Adresse. Der Windows-Schnellstart läuft nur auf deinem PC. Wähle am Computer „Mit QR-Code anmelden“. Scanne mit der Handykamera und öffne den Link im angemeldeten Browser. Prüfe Konto und Adresse, gib die sechs Ziffern vom eigenen Computer ein und bestätige. Bestätige den Benutzernamen am Computer innerhalb von 90 Sekunden. Verwende nie einen zugeschickten Code. „Zurück zum Passwort“ bricht den Vorgang ab.

**If access is denied / Bei fehlendem Zugriff:** Sign in on your phone first. Melde dich zuerst auf dem Handy an.

## Download an order confirmation / Auftragsbestätigung herunterladen

**Access / Zugriff:** Order readers can download existing documents. Issuing requires order write permission and edit access at the warehouse. Mit Leserechten lassen sich vorhandene Belege herunterladen. Zum Erstellen sind Schreibrechte für Aufträge und Bearbeitungsrechte im Lager erforderlich.

**English:** In Orders, open Order confirmation on the order card. Check the order and language before issuing. Select PDF or Print. The original keeps its document number, prices and language. Orders cancelled before issue cannot be confirmed.

**Deutsch:** Unter Aufträge am gewünschten Auftrag „Auftragsbestätigung“ öffnen. Vor dem Erstellen Auftrag und Sprache prüfen. Danach „PDF“ oder „Drucken“ wählen. Belegnummer, Preise und Sprache bleiben erhalten. Vor der Erstellung stornierte Aufträge können nicht bestätigt werden.

**If access is denied / Bei fehlendem Zugriff:** Request access to the order and warehouse. Zugriff auf Auftrag und Lager anfragen.

## Review external AI requests / Externe KI-Anfragen prüfen

**Access / Zugriff:** Workspace administrators when history is enabled on the server. Administratoren des Arbeitsbereichs bei serverseitig aktivierter Speicherung.

**English:** Open Squirrel Brain → External AI requests. Find the user, time and model, then select Open content. List and detail access are logged. Content is hidden after one minute. Local requests and connection tests are excluded.

**Deutsch:** In Squirrel Brain „Externe KI-Anfragen“ öffnen. Nutzer, Zeitpunkt und Modell prüfen und „Inhalt öffnen“ wählen. Listen- und Detailzugriffe werden protokolliert. Der Inhalt wird nach einer Minute ausgeblendet. Lokale Anfragen und Verbindungstests sind ausgenommen.

**If access is denied / Bei fehlendem Zugriff:** Only administrators can access this history. Nur Administratoren können diesen Verlauf einsehen.

## Choose and test a Brain model / Brain-Modell auswählen und testen

**Access / Zugriff:** Administrators. External choices must be enabled for this workspace on the server. Administratoren. Externe Modelle müssen auf dem Server für diesen Arbeitsbereich freigegeben sein.

**English:** Open Squirrel Brain → Model provider settings. Save a local endpoint and model, or select an approved external model, check the destination and confirm external processing. Use the provider check with a fresh confirmation for external tests. Save the local settings again to switch back.

**Deutsch:** In Squirrel Brain die Anbietereinstellungen öffnen. Lokalen Endpunkt und Modell speichern oder ein freigegebenes externes Modell wählen, Ziel prüfen und externe Verarbeitung bestätigen. Beim Anbietertest externe Aufrufe separat bestätigen. Zum Zurückwechseln die lokalen Einstellungen erneut speichern.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to change the model. Bitte einen Administrator um den Modellwechsel.

## Read and send private messages / Privatnachrichten lesen und senden

**Access / Zugriff:** Signed-in users in the same workspace while online. Angemeldete Nutzer im selben Arbeitsbereich mit aktiver Verbindung.

**English:** Open the envelope in the top bar. Pending shows emergencies first. Select Confirm reading to send a requested confirmation. For a private message, choose Compose, select one person, enter the text, review and send. Use Reply in an incoming private message to answer.

**Deutsch:** Oben den Briefumschlag öffnen. Unter „Offen“ stehen Notfälle zuerst. „Lesen bestätigen“ sendet eine angeforderte Bestätigung. Für eine Privatnachricht „Schreiben“ wählen, eine Person auswählen, Text eingeben, prüfen und senden. Bei eingehenden Privatnachrichten gibt es „Antworten“.

**If access is denied / Bei fehlendem Zugriff:** Sign in to access your inbox. Für den Posteingang anmelden.

## Send an announcement or emergency message / Rundschreiben oder Notfallmeldung senden

**Access / Zugriff:** Administrators. In-app messages require a connection and cannot guarantee immediate delivery. Administratoren. In-App-Nachrichten brauchen eine Verbindung. Eine sofortige Zustellung ist nicht garantiert.

**English:** Open the envelope → Compose. Choose Information or Emergency. Select up to 100 people or all active accounts. Optionally request confirmation. Review the audience and text before sending. See Sent → Confirmations to check requested receipts.

**Deutsch:** Briefumschlag → Schreiben öffnen. „Information“ oder „Notfall“ wählen. Bis zu 100 Personen oder alle aktiven Konten auswählen. Bei Bedarf eine Lesebestätigung anfordern. Empfänger und Text vor dem Senden prüfen. Unter „Gesendet“ → „Bestätigungen“ die angeforderten Rückmeldungen prüfen.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to send the announcement. Bitte einen Administrator um den Versand.

## Inventory notes / Notizen im Bestand

**Access / Zugriff:** Online inventory readers. Changes require catalog management and warehouse edit access. Online mit Bestandszugriff. Änderungen erfordern Katalogverwaltung und Bearbeitungsrechte im Lager.

**English:** Open Inventory and expand Notes under the product in the relevant row. Choose Add or Edit next to the product, lot or location. Product and lot notes are shared across warehouses and require edit access everywhere. Save the text, or empty it and select Clear note.

**Deutsch:** Unter Bestand in der passenden Zeile „Notizen“ unter dem Artikel aufklappen. Am Artikel, an der Charge oder am Lagerplatz „Hinzufügen“ oder „Bearbeiten“ wählen. Artikel- und Chargennotizen gelten lagerübergreifend und erfordern überall Bearbeitungsrechte. Text speichern oder leeren und „Notiz entfernen“ wählen.

**If access is denied / Bei fehlendem Zugriff:** Request access to inventory. Bestandszugriff anfragen.

## Mark a product or lot / Artikel oder Charge kennzeichnen

**Access / Zugriff:** Everyone with inventory access can filter by marker. Editing requires catalog management and edit access at every warehouse. Wer Bestand einsehen darf, kann nach Kennzeichnung filtern. Änderungen erfordern Katalogverwaltung und Bearbeitungsrechte in allen Lagern.

**English:** Open Inventory → Edit markers. Select a product, then choose Entire product or an individual lot. Check the markers and save. Picking shows both sets of markers. Offline devices show the last synced data.

**Deutsch:** Bestand → Kennzeichnungen bearbeiten öffnen. Artikel wählen, dann „Gesamter Artikel“ oder eine einzelne Charge auswählen. Kennzeichnungen ankreuzen und speichern. Beim Kommissionieren erscheinen beide Gruppen. Offline gilt der letzte synchronisierte Stand.

**If access is denied / Bei fehlendem Zugriff:** In Inventory, use Handling marker to filter by Fragile, Corrosive or Radioactive. Ask a catalog administrator to change markers. Im Bestand unter „Kennzeichnung“ nach Zerbrechlich, Ätzend oder Radioaktiv filtern. Für Änderungen die Katalogverwaltung kontaktieren.

## Add or manage a user / Nutzer anlegen oder verwalten

**Access / Zugriff:** Only administrators can manage user accounts. Nur Admins können Benutzerkonten verwalten.

**English:** Open Users in the left navigation and choose Add user. Set the role and warehouse view/edit access in the same form. Admins can also ask Squirrel Brain to prepare an unsaved user draft with an exact username, role and warehouse access; the initial password is entered locally in the proposal card after review.

**Deutsch:** Links „Benutzer“ öffnen und „Benutzer anlegen“ wählen. Rolle sowie Lese- und Bearbeitungsrechte für Lager werden im selben Formular festgelegt. Admins können Squirrel Brain auch um einen ungespeicherten Benutzerentwurf mit genauem Benutzernamen, Rolle und Lagerzugriff bitten; das Startpasswort wird erst nach der Prüfung lokal in der Vorschau eingegeben.

**If access is denied / Bei fehlendem Zugriff:** Ask a workspace administrator to create the account or change its access. Bitte einen Admin, das Konto anzulegen oder den Zugriff zu ändern.

## Change your password / Eigenes Passwort ändern

**Access / Zugriff:** Every signed-in user can change their own password. Jeder angemeldete Nutzer kann das eigene Passwort ändern.

**English:** Open your account from the profile at the bottom of the left sidebar, then choose Change password. Enter your current password and a different new password of at least 12 characters. Other active sessions will be signed out.

**Deutsch:** Öffne dein Konto über das Profil unten in der linken Seitenleiste und wähle „Passwort ändern“. Gib dein aktuelles Passwort und ein anderes neues Passwort mit mindestens 12 Zeichen ein. Alle anderen aktiven Sitzungen werden abgemeldet.

**If access is denied / Bei fehlendem Zugriff:** Sign in to Squirrel before changing your password. Melde dich bei Squirrel an, bevor du dein Passwort änderst.

## Import employees from CSV / Mitarbeiter per CSV importieren

**Access / Zugriff:** Only administrators can create accounts. Nur Admins können Konten anlegen.

**English:** Open Users → Import employees from CSV. Use the sample header with 1–100 employees in a UTF-8 file. Leave out passwords. Separate warehouse grants with | as in WH-A:view|WH-B:edit. Admins have access to all sites. Fix every flagged row, check roles and confirm creation. Accounts are saved individually. Share generated passwords securely before clearing the preview or leaving the page. If interrupted, check the user list and reset missing passwords.

**Deutsch:** Benutzer → Mitarbeiter per CSV importieren öffnen. Die Beispielkopfzeile für 1–100 Personen in UTF-8 verwenden. Keine Passwörter eintragen. Lagerrechte mit | trennen, etwa WH-A:view|WH-B:edit. Admins haben Zugriff auf alle Lager. Markierte Zeilen korrigieren, Rollen prüfen und Anlage bestätigen. Konten werden einzeln gespeichert. Startpasswörter vor dem Leeren oder Verlassen sicher übergeben. Nach Abbruch die Benutzerliste prüfen und fehlende Passwörter zurücksetzen.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to import the accounts. Bitte einen Admin, die Konten zu importieren.

## Choose sample data during setup / Beispieldaten bei der Einrichtung auswählen

**Access / Zugriff:** The first administrator chooses during setup. Die Auswahl trifft der erste Admin bei der Einrichtung.

**English:** In step two, select Include sample data for one warehouse, four products and a reserved order. Clear the checkbox to start empty. The choice is saved when you create the first administrator. Existing workspaces keep their data. You cannot repeat this step to clear records.

**Deutsch:** Im zweiten Schritt „Beispieldaten anlegen“ für ein Lager, vier Artikel und einen reservierten Auftrag auswählen. Für einen leeren Start das Häkchen entfernen. Die Auswahl wird beim Anlegen des ersten Admins gespeichert. Bestehende Arbeitsbereiche behalten ihre Daten. Durch eine erneute Einrichtung lassen sich keine Daten löschen.

**If access is denied / Bei fehlendem Zugriff:** Ask the administrator who set up the workspace which sample records were included. Frage den Admin, der den Arbeitsbereich eingerichtet hat, welche Beispieldaten angelegt wurden.

## Preview a workspace reset / Arbeitsbereich zurücksetzen · Vorschau

**Access / Zugriff:** Only administrators can view counts for their own workspace. Nur Admins können den Datenumfang des eigenen Arbeitsbereichs prüfen.

**English:** Open Users → Reset workspace · Preview only → Review workspace data. Check the workspace name, record counts and outstanding work. Expand Show all tables for individual counts. The preview never deletes data. If the operator has enabled reset, only a verified backup unlocks the final confirmation. Cancel to keep your data.

**Deutsch:** Benutzer → Arbeitsbereich zurücksetzen · Nur Vorschau → Datenumfang prüfen öffnen. Namen des Arbeitsbereichs, Datensätze und offene Vorgänge prüfen. „Alle Tabellen anzeigen“ zeigt die einzelnen Zählungen. Die Vorschau löscht keine Daten. Wenn der Betreiber das Zurücksetzen aktiviert hat, erscheint die endgültige Bestätigung erst nach geprüfter Sicherung. Mit „Abbrechen“ bleiben die Daten erhalten.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to review the workspace. Bitte einen Admin, den Arbeitsbereich zu prüfen.

## Reset a user password / Benutzerpasswort zurücksetzen

**Access / Zugriff:** Only administrators can reset another user’s password. Nur Admins können das Passwort eines anderen Nutzers zurücksetzen.

**English:** Open Users, expand Admin controls on the user’s row, and set a new password of at least 12 characters. The user must sign in again on every device. Email-based recovery is not configured.

**Deutsch:** Öffne „Benutzer“, klappe in der Zeile des Nutzers die „Admin-Verwaltung“ aus und lege ein neues Passwort mit mindestens 12 Zeichen fest. Der Nutzer muss sich auf allen Geräten neu anmelden. Eine Wiederherstellung per E-Mail ist nicht eingerichtet.

**If access is denied / Bei fehlendem Zugriff:** Ask a workspace administrator to reset the account password. Bitte einen Arbeitsbereichs-Admin, das Passwort zurückzusetzen.

## Request warehouse access / Lagerzugriff anfragen

**Access / Zugriff:** Signed-in users can request view or edit access; an administrator or warehouse manager with edit access decides. Angemeldete Nutzer können Lese- oder Bearbeitungszugriff anfragen; ein Admin oder zuständiger Lagerleiter entscheidet.

**English:** Open Access requests in the left navigation, choose a warehouse and select view or edit access. Add a reason so the reviewer can decide.

**Deutsch:** Links „Zugriffsanfragen“ öffnen, ein Lager sowie Lese- oder Bearbeitungszugriff auswählen und eine Begründung ergänzen.

**If access is denied / Bei fehlendem Zugriff:** Sign in with an account that can request warehouse access. Melde dich mit einem Konto an, das Lagerzugriff anfragen darf.

## Archive or delete a product / Artikel archivieren oder löschen

**Access / Zugriff:** Catalog managers. Only administrators can permanently delete. Stammdatenverwaltung. Nur Admins dürfen endgültig löschen.

**English:** In Catalog, deactivate a product with zero stock. Open Archived products to reactivate it. To permanently delete an unused product, an administrator must enter its exact SKU. Linked records and audit history are protected.

**Deutsch:** Deaktiviere unter Stammdaten einen Artikel ohne Bestand. Unter Archivierte Artikel kannst du ihn wieder aktivieren. Zum endgültigen Löschen eines unbenutzten Artikels muss ein Admin die genaue SKU eingeben. Verknüpfte Daten und Prüfprotokolle bleiben geschützt.

**If access is denied / Bei fehlendem Zugriff:** Ask a catalog manager. Bitte die Stammdatenverwaltung um Hilfe.

## Manage products and locations / Artikel und Lagerplätze verwalten

**Access / Zugriff:** Administrators and warehouse managers can manage the catalog; warehouse changes require access to that warehouse. Admins und Lagerleiter können Stammdaten verwalten; für Lageränderungen ist Zugriff auf das jeweilige Lager nötig.

**English:** Open Catalog in the left navigation. Use Products and Locations to add or edit items, warehouses and location paths. In a product form, open Advanced settings for safety stock, rotation, barcodes, volume, pricing and tax. Save the product to apply the changes.

**Deutsch:** Links „Stammdaten“ öffnen. In den Bereichen „Artikel“ und „Lagerplätze“ kannst du Artikel, Lager und Lagerplatzpfade bearbeiten. Im Artikelformular unter „Erweiterte Einstellungen“ findest du Sicherheitsbestand, Rotation, Barcodes, Volumen, Preise und Steuern. Speichere den Artikel, um die Änderungen zu übernehmen.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager to update the catalog. Bitte einen Admin oder Lagerleiter, die Stammdaten zu ändern.

## Schedule a stock check / Nachbestellungen planen

**Access / Zugriff:** Purchasing staff with warehouse edit access. Einkauf mit Bearbeitungsrecht im Lager.

**English:** Open Replenishment, choose a warehouse and expand Schedule and quantity limit. Enter minutes and maximum units per order. Save and check now. The worker repeats checks while running. Review available and incoming stock, supplier and pack size. Reject or approve each order. Approval creates one internal purchase order and sends no email. A new check replaces previous suggestions. Choose Stop schedule to end checks.

**Deutsch:** Öffne Nachbestellung, wähle das Lager und klappe Zeitplan und Mengenlimit auf. Trage Minuten und Höchstmenge pro Bestellung ein. Wähle Speichern und jetzt prüfen. Der laufende Hintergrunddienst wiederholt die Prüfung. Prüfe Bestand, Zulauf, Lieferant und Gebinde. Lehne den Vorschlag ab oder gib die Bestellung frei. Es entsteht eine interne Bestellung ohne E-Mail. Eine neue Prüfung ersetzt die Vorschläge. Mit Zeitplan stoppen beendest du die Prüfungen.

**If access is denied / Bei fehlendem Zugriff:** Ask a warehouse manager with edit access. Bitte die Lagerleitung mit Bearbeitungsrecht um Hilfe.

## Review replenishment suggestions / Nachbestellvorschläge prüfen

**Access / Zugriff:** Users can see suggestions calculated from inventory and incoming stock in warehouses they can view. Nutzer sehen Vorschläge auf Basis von Bestand und erwarteter Ware in Lagern, für die sie Leserechte haben.

**English:** Open Replenishment in the left navigation to review suggestions. Projected stock includes usable stock, open purchase-order quantities, stock in receiving and accepted goods awaiting putaway. A suggestion appears when projected stock falls below reorder point plus safety stock. If a maximum stock is configured, the suggestion fills to that value; otherwise the combined trigger is the target. Safety stock defaults to zero and does not reserve stock from customer orders. Linked supplier offers show the preferred supplier, or the only active supplier when there is just one, and round the suggested order quantity to its minimum and pack multiple. You can also ask Squirrel Brain to list the largest suggestions. Brain reads this report only. Users with purchase-order permission and warehouse edit access can create an open purchase order from a suggestion after reviewing and confirming it; no supplier email is sent.

**Deutsch:** Links „Nachbestellung“ öffnen und die Vorschläge prüfen. Der prognostizierte Bestand umfasst nutzbaren Bestand, offene Lieferbestellmengen, Ware im Wareneingang und freigegebene Ware, die noch eingelagert wird. Ein Vorschlag erscheint, wenn der prognostizierte Bestand unter Meldebestand plus Sicherheitsbestand fällt. Ist ein Maximalbestand gesetzt, wird bis zu diesem Wert aufgefüllt; sonst ist die Summe aus Melde- und Sicherheitsbestand das Ziel. Der Sicherheitsbestand ist standardmäßig null und reserviert keine Ware für Kundenaufträge. Verknüpfte Lieferantenangebote zeigen den bevorzugten oder – falls nur einer aktiv ist – den einzigen Lieferanten und runden die Bestellmenge auf Mindestmenge und Bestellschritt. Du kannst Squirrel Brain auch nach den größten Vorschlägen fragen. Nutzer mit Bestellrecht und Bearbeitungszugriff auf das Lager können nach Prüfung und Bestätigung eine offene Lieferbestellung aus einem Vorschlag anlegen. Eine Lieferanten-E-Mail wird nicht versendet.

**If access is denied / Bei fehlendem Zugriff:** Sign in with an account that has inventory view access. Melde dich mit einem Konto an, das Bestands-Leserechte hat.

## Create or manage a purchase order / Lieferantenbestellung anlegen oder verwalten

**Access / Zugriff:** Administrators and warehouse managers manage suppliers and purchase orders. Admins und Lagerleiter verwalten Lieferanten und Lieferantenbestellungen.

**English:** Open Catalog, expand a product and link up to 20 active supplier offers with supplier item number, unit cost/currency, minimum, order multiple and lead time; mark at most one as preferred. Offer changes require catalog-management permission and edit access to every warehouse. In Receiving & putaway, an authorized user with edit access to the selected warehouse can review a replenishment suggestion and confirm an open purchase order. If a product has linked offers, its order must use the selected preferred supplier (or the sole active supplier) and satisfy that offer’s minimum and pack multiple. Supplier terms are snapshotted on the order line. A purchase order can be partially received. You can also ask Squirrel Brain to prepare a draft for an exact existing supplier, warehouse code and product SKUs; check every line and explicitly confirm it. For cancellation, provide the exact PO number. Brain checks edit access and shows a version-bound preview with ordered, received and outstanding quantities; review and confirm it. No supplier email is sent.

**Deutsch:** Im „Katalog“ einen Artikel aufklappen und bis zu 20 aktive Lieferantenangebote verknüpfen: Lieferantenartikelnummer, Einkaufspreis/Währung, Mindestmenge, Bestellschritt und Lieferzeit. Höchstens ein Angebot kann bevorzugt sein. Änderungen brauchen das Stammdatenrecht und Bearbeitungszugriff auf alle Lager. Unter „Wareneingang & Einlagerung“ können berechtigte Nutzer mit Bearbeitungszugriff auf das ausgewählte Lager einen Nachbestellvorschlag prüfen und eine offene Lieferbestellung bestätigen. Verknüpfte Artikel müssen beim bevorzugten oder einzigen aktiven Lieferanten bestellt werden und dessen Mindestmenge sowie Bestellschritt einhalten. Die Lieferantenkonditionen werden in der Bestellposition festgehalten. Eine Bestellung kann teilweise angenommen werden. Du kannst Squirrel Brain auch bitten, einen Entwurf für einen exakten bestehenden Lieferanten, Lagercode und Artikel-SKUs vorzubereiten. Prüfe jede Position und bestätige ausdrücklich. Für eine Stornierung nenne die genaue PO-Nummer. Brain prüft den Lagerzugriff und zeigt eine an die Bestellversion gebundene Vorschau mit bestellten, eingegangenen und offenen Mengen. Prüfe und bestätige sie. Eine Lieferanten-E-Mail wird nicht versendet.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager to manage suppliers or purchase orders. Bitte einen Admin oder Lagerleiter, Lieferanten oder Bestellungen zu verwalten.

## Record an advance shipment notice / Lieferavis erfassen

**Access / Zugriff:** Administrators and warehouse managers with edit access to the purchase-order warehouse can create and update notices. Admins und Lagerleiter mit Bearbeitungszugriff auf das Bestelllager können Lieferavise anlegen und aktualisieren.

**English:** Open Receiving & putaway and find Advance shipment notices below the purchase-order section. Expand an open purchase order, enter the expected arrival, optional tracking reference and expected quantities, then create the notice. Packaging units are optional. If you add them, give every package a unique code and type, optionally place it inside an earlier package, then allocate every expected ASN quantity to leaf packages exactly. Parent containers cannot also hold items. The tree can have up to eight levels. Mark the notice arrived when the shipment reaches the site, or cancel it while it is still announced. This notice and its package tree do not book goods or stock; use the normal scanned purchase-order receipt form to record the physical delivery.

**Deutsch:** „Wareneingang & Einlagerung“ öffnen und unter dem Bestellbereich „Lieferavise“ suchen. Eine offene Lieferbestellung aufklappen, erwartete Ankunft, optionale Sendungsreferenz und erwartete Mengen eintragen und das Avis anlegen. Verpackungseinheiten sind optional. Wenn du sie verwendest, erhält jedes Packstück einen eindeutigen Code und Typ, kann in ein zuvor angelegtes Packstück gelegt werden und bekommt die erwarteten Avismengen vollständig zugeordnet. Die Mengen müssen genau stimmen; übergeordnete Behälter enthalten keine Artikel direkt. Die Struktur darf bis zu acht Ebenen haben. Das Avis bei Ankunft als eingetroffen markieren oder stornieren, solange es noch angekündigt ist. Avis und Packstruktur buchen keine Ware und keinen Bestand; die tatsächliche Lieferung wird weiterhin über das normale, gescannte Wareneingangsformular der Lieferbestellung erfasst.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager with edit access to the purchase-order warehouse to manage the notice. Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Bestelllager, das Avis zu verwalten.

## Receive incoming goods / Wareneingang buchen

**Access / Zugriff:** Users need edit access to the receiving warehouse; received stock remains unavailable until quality inspection. Nutzer brauchen Bearbeitungszugriff auf das Empfangslager; neue Ware bleibt bis zur Qualitätsprüfung gesperrt.

**English:** Open Receiving & putaway, choose an open purchase order and receive its outstanding quantity. Scan the required product barcode and receiving location when configured.

**Deutsch:** „Wareneingang & Einlagerung“ öffnen, eine offene Bestellung wählen und die offene Menge annehmen. Falls eingerichtet, Artikelbarcode und Empfangslagerplatz scannen.

**If access is denied / Bei fehlendem Zugriff:** Request edit access to the receiving warehouse or ask its manager for help. Frage Bearbeitungszugriff für das Empfangslager an oder wende dich an dessen Lagerleiter.

## Report a receiving discrepancy / Wareneingangsabweichung melden

**Access / Zugriff:** Users need stock-write permission and edit access to the purchase-order warehouse. Nutzer brauchen Schreibrecht für den Bestand und Bearbeitungszugriff auf das Bestelllager.

**English:** Open Receiving & putaway, find the purchase-order line and expand its discrepancy form. Select the issue type, enter the observed quantity and describe it. The report records the difference for review; it does not change stock, receipt quantities or the order.

**Deutsch:** „Wareneingang & Einlagerung“ öffnen, die Bestellposition suchen und das Abweichungsformular aufklappen. Art auswählen, beobachtete Menge eintragen und den Fall beschreiben. Die Meldung hält die Abweichung zur Prüfung fest; sie ändert weder Bestand noch Wareneingang oder Bestellung.

**If access is denied / Bei fehlendem Zugriff:** Request edit access to the purchase-order warehouse or ask its manager to report the issue. Frage Bearbeitungszugriff für das Bestelllager an oder bitte den zuständigen Lagerleiter, die Abweichung zu melden.

## Resolve a receiving discrepancy / Wareneingangsabweichung klären

**Access / Zugriff:** Administrators and warehouse managers with edit access to the purchase-order warehouse can resolve reports. Admins und Lagerleiter mit Bearbeitungszugriff auf das Bestelllager können Meldungen klären.

**English:** Open Receiving & putaway and review the discrepancy history. Find the report using its saved order, line, SKU and warehouse details. Choose supplier credit, replacement, refund, no action or other, then enter a short resolution note. This records the decision; it does not settle money, post stock or change receipts.

**Deutsch:** „Wareneingang & Einlagerung“ öffnen und die Abweichungshistorie prüfen. Die Meldung anhand der gespeicherten Angaben zu Bestellung, Position, SKU und Lager finden. Gutschrift, Ersatzlieferung, Rückerstattung, keine Maßnahme oder Sonstiges auswählen und eine kurze Lösung notieren. Die Entscheidung wird dokumentiert; es wird kein Geld gebucht, kein Bestand gebucht und keine Wareneingangsmenge geändert.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager with edit access to the purchase-order warehouse to resolve it. Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Bestelllager, die Meldung zu klären.

## Inspect received goods / Wareneingang prüfen

**Access / Zugriff:** Administrators and warehouse managers with edit access can accept, hold or reject inspected quantities. Admins und Lagerleiter mit Bearbeitungszugriff können geprüfte Mengen freigeben, zurückstellen oder ablehnen.

**English:** Open Receiving & putaway and go to Quality inspection. Select Open only, then enter the exact lot code and choose Search or use Next for older receipts. Check the warehouse and SKU before accepting, holding or rejecting quantities. Scan the required locations and give a reason. Held or rejected stock cannot be picked.

**Deutsch:** Öffne „Wareneingang & Einlagerung“ und gehe zu „Qualitätsprüfung“. Wähle „Nur offene“. Gib die genaue Chargennummer ein und klicke auf „Suchen“ oder blättere mit „Weiter“ zu älteren Eingängen. Prüfe Lager und SKU, bevor du Mengen freigibst, zurückstellst oder ablehnst. Scanne die geforderten Lagerplätze und gib einen Grund an. Gesperrte oder abgelehnte Ware ist nicht kommissionierbar.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager with edit access to review the inspection. Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff, die Prüfung zu übernehmen.

## Scrap rejected stock / Abgelehnte Ware aussondern

**Access / Zugriff:** Administrators and warehouse managers with edit access to the inspection warehouse can dispose of rejected quantities. Admins und Lagerleiter mit Bearbeitungszugriff auf das Prüf-Lager können abgelehnte Mengen aussondern.

**English:** Open Receiving & putaway and find the inspection with rejected quantity remaining. Enter the full or partial quantity to scrap, scan the quarantine source location and provide a reason. For serial-tracked products, enter the exact rejected serials being removed. Squirrel records the stock adjustment and audit entry; the quantity is no longer in inventory.

**Deutsch:** „Wareneingang & Einlagerung“ öffnen und die Prüfung mit noch abgelehnter Menge suchen. Vollständige oder teilweise auszusondernde Menge eingeben, den Quellplatz in der Quarantäne scannen und einen Grund angeben. Bei seriennummerngeführten Artikeln die exakten abgelehnten Seriennummern eintragen. Squirrel bucht die Menge aus dem Bestand aus und protokolliert den Vorgang.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator or warehouse manager with edit access to the inspection warehouse to record the disposal. Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Prüf-Lager, die Aussonderung zu erfassen.

## Put accepted goods away / Freigegebene Ware einlagern

**Access / Zugriff:** Users need edit access to the warehouse; only quality-accepted stock has a putaway task. Nutzer brauchen Bearbeitungszugriff auf das Lager; nur qualitätsfreigegebene Ware erhält einen Einlagerungsauftrag.

**English:** Open Receiving & putaway. In Putaway tasks, search by exact lot code or choose Next for older tasks. Check the SKU and suggested destination, scan the source and destination location codes, then complete the quantity.

**Deutsch:** Öffne „Wareneingang & Einlagerung“. Suche unter „Einlagerungsaufträge“ nach der genauen Chargennummer oder blättere mit „Weiter“ zu älteren Aufträgen. Prüfe SKU und Ziel, scanne Quell- und Ziellagerplatz und buche die Menge.

**If access is denied / Bei fehlendem Zugriff:** Request edit access to the warehouse or ask its manager to complete the task. Frage Bearbeitungszugriff für das Lager an oder bitte den Lagerleiter, den Auftrag abzuschließen.

## Use Squirrel Scanner / Squirrel Scanner verwenden

**Access / Zugriff:** Users with access to the warehouse. Nutzer mit Zugriff auf das Lager.

**English:** Open /scanner/ on your Squirrel server or sign in with Squirrel Scanner. Tap the camera beside each field or type the product barcode or SKU and location code. Choose between matches and select the lot if prompted. With count and warehouse edit rights, enter the quantity and confirm. After offline work, reconnect and check the queue before signing out.

**Deutsch:** Öffne /scanner/ auf deinem Squirrel-Server oder melde dich in Squirrel Scanner an. Tippe auf die Kamera neben jedem Feld oder gib Artikelbarcode oder SKU und Lagerplatzcode ein. Wähle bei mehreren Treffern den passenden Eintrag und gegebenenfalls die Charge. Mit Zählrecht und Schreibzugriff auf das Lager kannst du die Menge eingeben und bestätigen. Nach Offline-Arbeit wieder verbinden und vor dem Abmelden die Warteschlange prüfen.

**If access is denied / Bei fehlendem Zugriff:** Request inventory access. Bestandszugriff anfragen.

## Print barcode labels / Barcode-Etiketten drucken

**Access / Zugriff:** Users with inventory access while online. Nutzer mit Bestandszugriff und aktiver Verbindung.

**English:** Open Inventory → Barcode labels. Choose a product and optionally a location and lot. For serialised stock, enter the serial at its location and select Verify. Choose the code, format and copies. On A4, set the first unused position counting from the top left across each row. Download the PDF or print at 100% without margins.

**Deutsch:** Unter Bestand → Barcode-Etiketten den Artikel und optional Lagerplatz und Charge wählen. Bei Serienartikeln am Lagerplatz die Seriennummer eingeben und „Prüfen“ wählen. Code, Format und Anzahl festlegen. Bei A4 die erste freie Position zeilenweise von links oben zählen. PDF laden oder randlos bei 100 % drucken.

**If access is denied / Bei fehlendem Zugriff:** Request inventory access. Bestandszugriff anfragen.

## Count inventory / Bestand zählen

**Access / Zugriff:** Users need edit access to the warehouse. Count differences require approval before stock changes. Nutzer brauchen Bearbeitungszugriff auf das Lager. Zähldifferenzen müssen vor der Bestandsänderung freigegeben werden.

**English:** Open Inventory, choose Cycle count, select a product and location, then submit the counted quantity with a reason. Administrators or warehouse managers review the adjustment.

**Deutsch:** „Bestand“ öffnen, „Inventur“ wählen, Artikel und Lagerplatz auswählen und die gezählte Menge mit Begründung einreichen. Admins oder Lagerleiter prüfen die Korrektur.

**If access is denied / Bei fehlendem Zugriff:** Request edit access to the warehouse before submitting a count. Frage zuerst Bearbeitungszugriff für das Lager an.

## Create and fulfill a customer order / Kundenauftrag anlegen und bearbeiten

**Access / Zugriff:** Users need edit access to the selected warehouse; only authorized warehouse users can pick or ship. Nutzer brauchen Bearbeitungszugriff auf das gewählte Lager; kommissionieren und versenden dürfen nur berechtigte Lagerkonten.

**English:** Open Orders and choose Create & reserve order. Select the customer, warehouse and product lines. You can also ask Squirrel Brain to prepare an order draft for an existing customer; review it and explicitly confirm before stock is reserved. For cancellation, give Brain the exact SO order number. It previews the customer, warehouse, lines and reservations; only an explicit confirmation cancels an open order with no picked or shipped stock. Assigned pick tasks show who may confirm the pick. After scanning the required source bins and dispatch staging location, enter a unique package code and pack quantities from the staged picks; serial-tracked items require their exact scanned serial numbers. Select the packed packages you want to ship. A packed package can be voided with a reason if you need to repack it.

**Deutsch:** „Aufträge“ öffnen und „Auftrag anlegen & reservieren“ wählen. Kunde, Lager und Artikelpositionen auswählen. Du kannst Squirrel Brain auch bitten, einen Auftragsentwurf für einen bestehenden Kunden vorzubereiten. Prüfe ihn und bestätige ausdrücklich, bevor Bestand reserviert wird. Für eine Stornierung nenne Brain die genaue SO-Auftragsnummer. Die Vorschau zeigt Kunde, Lager, Positionen und Reservierungen; erst nach ausdrücklicher Bestätigung wird ein offener Auftrag ohne kommissionierte oder versendete Ware storniert. Zugewiesene Kommissionieraufträge zeigen, wer den Pick bestätigen darf. Nach dem Scan der benötigten Quelllagerplätze und des Versandplatzes einen eindeutigen Paketcode eingeben und Mengen aus den bereitgestellten Picks verpacken; bei serialisierten Artikeln sind die exakt gescannten Seriennummern erforderlich. Anschließend die Pakete auswählen, die versendet werden sollen. Ein verpacktes Paket kann mit Begründung storniert und neu verpackt werden.

**If access is denied / Bei fehlendem Zugriff:** Request edit access to the order warehouse or ask its manager to assign the task. Frage Bearbeitungszugriff für das Auftragslager an oder bitte den Lagerleiter um Zuweisung.

## Receive a customer return / Kundenretoure annehmen

**Access / Zugriff:** Users need edit access to the receiving warehouse. Returns are limited to quantities previously shipped from the order. Nutzer brauchen Bearbeitungszugriff auf das Empfangslager. Retouren sind auf zuvor aus dem Auftrag versandte Mengen begrenzt.

**English:** Open Orders, find the shipped order and use its return action. Choose a receiving location and scan the required location, product barcode and exact serial number where applicable. Returned stock enters quality inspection.

**Deutsch:** „Aufträge“ öffnen, den versendeten Auftrag suchen und die Retourenaktion wählen. Empfangslagerplatz auswählen und je nach Artikel Lagerplatz, Artikelbarcode und exakte Seriennummer scannen. Retouren gehen zuerst in die Qualitätsprüfung.

**If access is denied / Bei fehlendem Zugriff:** Ask a user with edit access to the receiving warehouse to record the return. Bitte einen Nutzer mit Bearbeitungszugriff auf das Empfangslager, die Retoure zu erfassen.

## Download a draft shipment journal / Buchungsentwurf herunterladen

**Access / Zugriff:** Requires order access and warehouse visibility. Erfordert Leserechte für Aufträge und das jeweilige Lager.

**English:** Open Reports → Shipment values. Apply the UTC dates and warehouse, then expand Accounting export to download the draft JSON. If prices or tax rates are missing, use the report CSV to find affected lines. Check tax profiles, account mapping and overlapping periods before importing. No entries are posted.

**Deutsch:** Öffne Berichte → Versandwerte. Wähle UTC-Zeitraum und Lager und führe den Bericht aus. Klappe Buchhaltungsexport auf und lade den JSON-Entwurf herunter. Bei fehlenden Preisen oder Steuersätzen findest du die betroffenen Positionen in der Berichts-CSV. Prüfe vor dem Import Steuerprofile, Kontenzuordnung und Überschneidungen der Zeiträume. Es wird nichts gebucht.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator for order and warehouse read access. Bitte einen Admin um Leserechte für Aufträge und Lager.

## View movement, capacity and trace reports / Bewegungs-, Kapazitäts- und Rückverfolgungsberichte ansehen

**Access / Zugriff:** Users can see only warehouses they are allowed to view. Nutzer sehen nur Lager, für die sie Leserechte haben.

**English:** Open Reports and choose Movements, Capacity or Recall trace. For Movements, set the UTC date range and warehouse filter. For Capacity, review current utilization of capacity-limited locations; products without a unit volume are flagged as unknown. You can also ask Squirrel Brain for a short capacity overview, including locations with unmeasured stock or known over-capacity; it covers only warehouses you can view. In Recall trace, search by SKU and lot code or by exact serial number; add SKU if the serial code is shared by multiple products. The page shows lot-wide stock separately from an exact serial’s state. You can also ask Squirrel Brain for a recent trace summary using the exact SKU plus lot code or exact serial number; results are limited to warehouses you can view. Transfer entries appear only when you can view both warehouses. This is operational evidence only; it does not place recall holds or notify customers. Movement and Capacity reports export matching rows as CSV. You can also ask Squirrel Brain for an aggregate movement summary for today, yesterday, the last 7 or 30 days, month to date, the previous month, or an explicit UTC date range; results cover only warehouses you can view.

**Deutsch:** „Berichte“ öffnen und „Bewegungen“, „Kapazität“ oder „Rückverfolgung“ wählen. Für Bewegungen UTC-Zeitraum und Lagerfilter setzen. Für Kapazität die aktuelle Auslastung kapazitätsgeführter Lagerplätze prüfen; Artikel ohne Stückvolumen werden als unbekannt markiert. Bitte Squirrel Brain auch um eine kurze Kapazitätsübersicht mit Plätzen mit ungemessenem Bestand oder bekannter Überschreitung; angezeigt werden nur Lager, die du sehen darfst. In „Rückverfolgung“ nach Artikelnummer und Charge oder einer exakten Seriennummer suchen; kommt der Seriencode bei mehreren Artikeln vor, ergänze die Artikelnummer. Der Chargenbestand wird getrennt vom Status der einzelnen Seriennummer angezeigt. Du kannst Squirrel Brain auch um eine aktuelle Rückverfolgung anhand der genauen SKU plus Charge oder einer exakten Seriennummer bitten; Ergebnisse sind auf deine sichtbaren Lager begrenzt. Umlagerungen erscheinen nur, wenn beide Lager sichtbar sind. Die Ansicht liefert operative Nachweise; sie sperrt keine Rückrufware und benachrichtigt keine Kunden. Bewegungs- und Kapazitätsberichte exportieren die passenden Zeilen als CSV. Bitte Squirrel Brain auch um eine aggregierte Bewegungsübersicht für heute, gestern, die letzten 7 oder 30 Tage, den aktuellen Monat bis heute, den Vormonat oder einen expliziten UTC-Zeitraum; Ergebnisse sind auf sichtbare Lager begrenzt.

**If access is denied / Bei fehlendem Zugriff:** Sign in with an account that has inventory view access. Melde dich mit einem Konto an, das Bestands-Leserechte hat.

## Sign out on a shared device / Auf einem gemeinsam genutzten Gerät abmelden

**Access / Zugriff:** Anyone signed in. The server must be reachable. Alle angemeldeten Personen. Der Server muss erreichbar sein.

**English:** Reconnect and check the queue in every tab. Sync unsent work first. Choose Sign out at the bottom of the navigation menu. Cancel to keep pending tasks. If local cleanup fails, you can still end the server session. Wait for confirmation and keep the device private. Restore storage access and sign in again to finish cleanup, which deletes unsent tasks. If cleanup could not be scheduled, clear site data before reuse. This also discards unsent work.

**Deutsch:** Verbinde dich wieder und prüfe die Warteschlange in allen Tabs. Synchronisiere offene Vorgänge zuerst. Wähle unten im Menü Abmelden. Mit Abbrechen bleiben ausstehende Vorgänge erhalten. Scheitert die lokale Bereinigung, kannst du trotzdem die Serversitzung beenden. Warte auf die Bestätigung und gib das Gerät noch nicht weiter. Behebe das Speicherproblem und melde dich erneut an. Die Bereinigung löscht ungesendete Vorgänge. Konnte sie nicht vorgemerkt werden, lösche vor der nächsten Nutzung die Websitedaten. Auch dabei gehen ungesendete Vorgänge verloren.

**If access is denied / Bei fehlendem Zugriff:** Keep the device private and ask an administrator to revoke the session. Gib das Gerät nicht weiter und bitte einen Admin, die Sitzung zu widerrufen.

## Work while offline / Offline weiterarbeiten

**Access / Zugriff:** Offline commands are limited to cached data and tasks assigned or accessible to the signed-in user. Offline-Befehle sind auf Cache-Daten sowie dem Nutzer zugewiesene oder zugängliche Aufgaben begrenzt.

**English:** When the server is unavailable, the PWA can show cached inventory and queue cycle counts, assigned picks, receipts for cached open purchase-order lines, and putaway for cached open tasks in editable warehouses. Putaway can be split into multiple partial moves; scan the exact source and destination and select only the serials being moved. Queued work is not complete until the server confirms it. Sync from the queue when connected again; conflicts stay visible for review.

**Deutsch:** Wenn der Server nicht erreichbar ist, zeigt die PWA zwischengespeicherten Bestand und kann Inventuren, zugewiesene Kommissionierungen, Wareneingänge für offene Bestellpositionen sowie Einlagerungen für offene Aufgaben in bearbeitbaren Lagern vormerken. Einlagerungen können in mehrere Teilmengen aufgeteilt werden; Quell- und Zielplatz müssen exakt gescannt und nur die bewegten Seriennummern gewählt werden. Vorgemerkte Arbeit gilt erst als abgeschlossen, wenn der Server sie bestätigt. Nach Wiederverbindung synchronisiert die Warteschlange; Konflikte bleiben zur Prüfung sichtbar.

**If access is denied / Bei fehlendem Zugriff:** Sign in online first and make sure the required inventory or task data is available in this device cache. Melde dich zuerst online an und stelle sicher, dass die benötigten Bestands- oder Auftragsdaten auf diesem Gerät zwischengespeichert sind.

## Create a dashboard module / Eigenes Dashboard-Modul erstellen

**Access / Zugriff:** Requires access to the project files. An administrator activates the module. Du brauchst Zugriff auf die Projektdateien. Ein Admin aktiviert das Modul.

**English:** In the project root, run pnpm module:create --module-id acme.inventory.orders --name Orders --metric openOrderCount and then pnpm module:test modules/acme.inventory.orders. Restart the API, enable the card in Module Library and add it to the dashboard in Studio.

**Deutsch:** Im Projektordner zuerst pnpm module:create --module-id acme.inventory.orders --name Orders --metric openOrderCount ausführen, danach pnpm module:test modules/acme.inventory.orders. API neu starten, die Karte in der Modulbibliothek aktivieren und im Studio zum Dashboard hinzufügen.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to install and activate the module. Bitte einen Admin, das Modul zu installieren und zu aktivieren.

## Create or review a workflow / Workflow anlegen oder prüfen

**Access / Zugriff:** Only administrators can create or edit workflows in the current local profile. Im aktuellen lokalen Profil können nur Admins Workflows anlegen oder bearbeiten.

**English:** Open Workflows and choose New workflow. Choose an event template such as Product created, a custom event or a schedule. Load example replaces edited preview data. Use + on a connection to insert a condition, approval, email draft or notification. For a local draft, enter one recipient and use {{sku}} in the subject or message for a product event. Optionally add Squirrel Brain after the draft. Request a local rewrite in the drafts list and compare the wording before accepting or discarding it. Add Request delivery last if needed. An admin must check and confirm the rendered draft. Delivery requires a configured relay. Select a node to edit its fields. Drag it to another connection or use the arrows below. Run the preview and check the order before saving. To remove a saved workflow, select it and confirm Archive workflow. Pending approvals remain.

**Deutsch:** Links „Workflows“ öffnen und „Neuer Workflow“ wählen. Eine Vorlage wie „Artikel erstellt“, ein eigenes Ereignis oder einen Zeitplan wählen. „Beispiel laden“ ersetzt bearbeitete Vorschaudaten. Mit + auf einer Verbindung eine Bedingung, Freigabe, einen E-Mail-Entwurf oder eine Mitteilung einfügen. Für einen lokalen Entwurf einen Empfänger eintragen und bei Artikelereignissen {{sku}} im Betreff oder Text verwenden. Optional nach dem Entwurf „Squirrel Brain“ einfügen. In der Entwurfsliste eine lokale Umformulierung anfordern, vergleichen und übernehmen oder verwerfen. Für den Versand zuletzt „Versand anfordern“ einfügen. Ein Admin muss den fertigen Entwurf prüfen und bestätigen. Dafür muss ein Maildienst eingerichtet sein. Knoten zum Bearbeiten auswählen. Zum Verschieben auf eine andere Verbindung ziehen oder die Pfeile unten verwenden. Reihenfolge vor dem Speichern in der Vorschau prüfen. Zum Entfernen gespeicherten Workflow auswählen und „Workflow archivieren“ bestätigen. Offene Freigaben bleiben erhalten.

**If access is denied / Bei fehlendem Zugriff:** Ask an administrator to create or edit workflows. Bitte einen Admin, den Workflow anzulegen oder zu bearbeiten.

