export type BrainHelpGuide = {
  id: string;
  permission: string;
  keywords: readonly string[];
  title: { en: string; de: string };
  audience: { en: string; de: string };
  instruction: { en: string; de: string };
  denied: { en: string; de: string };
};

export const squirrelHelpGuides: readonly BrainHelpGuide[] = [
  {
    id:'product-names',permission:'users.manage',
    keywords:['Doppelte Artikelnamen','Duplikate verbieten','Artikelnamen sperren','duplicate product names','prevent duplicate titles'],
    title:{en:'Control duplicate product names',de:'Doppelte Artikelnamen zulassen oder sperren'},
    audience:{en:'Workspace administrators.',de:'Administratoren des Arbeitsbereichs.'},
    instruction:{en:'Open Catalog and turn off Allow duplicate product names. New products, imports and renames must then use a unique name, including against archived products. Existing duplicates remain editable. Turn it back on for warnings only.',de:'Öffne Stammdaten und entferne den Haken bei „Doppelte Artikelnamen zulassen“. Beim Anlegen, Importieren und Umbenennen müssen Namen dann eindeutig sein. Auch archivierte Artikel zählen mit. Bestehende Duplikate bleiben bearbeitbar. Setze den Haken wieder, wenn eine Warnung genügt.'},
    denied:{en:'Ask a workspace administrator to change this setting.',de:'Bitte einen Administrator, diese Einstellung zu ändern.'},
  },
  {
    id:'agent-reviews', permission:'catalog.manage',
    keywords:['agent drafts','agent approval','review agent drafts','agentenentwürfe','agenten freigabe','agentenvorschlag'],
    title:{en:'Review an agent draft',de:'Agentenentwurf prüfen'},
    audience:{en:'Users with catalog management and edit access to all warehouses.',de:'Stammdatenverwaltung mit Schreibrecht für alle Lager.'},
    instruction:{en:'Keep the requesting session signed in. Within five minutes sign in separately to the same account, open Catalog → Review agent drafts, check the SKU and each proposed value, then reject or approve and save.',de:'Lass die anfragende Sitzung angemeldet. Melde dich innerhalb von fünf Minuten separat mit demselben Konto an. Öffne Stammdaten → Agentenentwürfe prüfen, kontrolliere SKU und alle vorgeschlagenen Werte. Wähle Ablehnen oder Freigeben und speichern.'},
    denied:{en:'Ask a catalog manager about agent drafts.',de:'Frage die Stammdatenverwaltung nach Agentenentwürfen.'},
  },
  {
    id:'qr-settings',permission:'users.manage',
    keywords:['QR-Login deaktivieren','QR-Login aktivieren','QR-Anmeldung ausschalten','QR-Anmeldung einschalten','QR-Anmeldung deaktivieren','QR-Anmeldung aktivieren','disable QR login','enable QR login','QR sign-in settings'],
    title:{en:'Enable or disable QR sign-in',de:'QR-Anmeldung aktivieren oder deaktivieren'},
    audience:{en:'Workspace administrators.',de:'Administratoren des Arbeitsbereichs.'},
    instruction:{en:'Open Account from your profile and toggle QR sign-in for this workspace. Switching it off invalidates pending codes and approvals. Password sign-in and active sessions stay available.',de:'Öffne über dein Profil das Konto und schalte „QR-Anmeldung für diesen Arbeitsbereich“ ein oder aus. Beim Ausschalten verfallen offene Codes und Freigaben. Passwortanmeldung und aktive Sitzungen bleiben erhalten.'},
    denied:{en:'Ask a workspace administrator to change QR sign-in.',de:'Bitte einen Administrator, die QR-Anmeldung zu ändern.'},
  },
  {
    id: 'qr-sign-in', permission: 'account.password',
    keywords: ['QR-Login','mit Handy anmelden','QR code login','QR-Code scannen','sign in with phone'],
    title: { en: 'Sign in on a computer with a QR code', de: 'Mit dem Handy am Computer anmelden' },
    audience: { en: 'Accounts signed in on a phone.', de: 'Personen, die auf dem Handy angemeldet sind.' },
    instruction: {
      en: 'Both devices need the same HTTPS address. The local Windows quick start only runs on your PC. Choose Sign in with QR code on your computer. Scan with the phone camera and open in your signed-in browser. Check the account and address, enter the six digits from your own computer, then approve. Confirm the username on the computer within 90 seconds. Never use a code sent to you. Choose Back to password to cancel.',
      de: 'Beide Geräte brauchen dieselbe HTTPS-Adresse. Der Windows-Schnellstart läuft nur auf deinem PC. Wähle am Computer „Mit QR-Code anmelden“. Scanne mit der Handykamera und öffne den Link im angemeldeten Browser. Prüfe Konto und Adresse, gib die sechs Ziffern vom eigenen Computer ein und bestätige. Bestätige den Benutzernamen am Computer innerhalb von 90 Sekunden. Verwende nie einen zugeschickten Code. „Zurück zum Passwort“ bricht den Vorgang ab.',
    },
    denied: { en: 'Sign in on your phone first.', de: 'Melde dich zuerst auf dem Handy an.' },
  },
  {
    id: 'order-confirmation', permission: 'orders.read',
    keywords: ['order confirmation','confirmation PDF','print order','Auftragsbestätigung','Bestätigung drucken','Auftrag als PDF'],
    title: { en: 'Download an order confirmation', de: 'Auftragsbestätigung herunterladen' },
    audience: { en: 'Order readers can download existing documents. Issuing requires order write permission and edit access at the warehouse.', de: 'Mit Leserechten lassen sich vorhandene Belege herunterladen. Zum Erstellen sind Schreibrechte für Aufträge und Bearbeitungsrechte im Lager erforderlich.' },
    instruction: { en: 'In Orders, open Order confirmation on the order card. Check the order and language before issuing. Select PDF or Print. The original keeps its document number, prices and language. Orders cancelled before issue cannot be confirmed.', de: 'Unter Aufträge am gewünschten Auftrag „Auftragsbestätigung“ öffnen. Vor dem Erstellen Auftrag und Sprache prüfen. Danach „PDF“ oder „Drucken“ wählen. Belegnummer, Preise und Sprache bleiben erhalten. Vor der Erstellung stornierte Aufträge können nicht bestätigt werden.' },
    denied: { en: 'Request access to the order and warehouse.', de: 'Zugriff auf Auftrag und Lager anfragen.' },
  },
  {
    id: 'brain-history', permission: 'brain.history',
    keywords: ['external AI history','external prompts','prompt log','externe KI-Anfragen','Promptverlauf','KI-Protokoll'],
    title: { en: 'Review external AI requests', de: 'Externe KI-Anfragen prüfen' },
    audience: { en: 'Workspace administrators when history is enabled on the server.', de: 'Administratoren des Arbeitsbereichs bei serverseitig aktivierter Speicherung.' },
    instruction: { en: 'Open Squirrel Brain → External AI requests. Find the user, time and model, then select Open content. List and detail access are logged. Content is hidden after one minute. Local requests and connection tests are excluded.', de: 'In Squirrel Brain „Externe KI-Anfragen“ öffnen. Nutzer, Zeitpunkt und Modell prüfen und „Inhalt öffnen“ wählen. Listen- und Detailzugriffe werden protokolliert. Der Inhalt wird nach einer Minute ausgeblendet. Lokale Anfragen und Verbindungstests sind ausgenommen.' },
    denied: { en: 'Only administrators can access this history.', de: 'Nur Administratoren können diesen Verlauf einsehen.' },
  },
  {
    id: 'brain-provider', permission: 'dashboard.manage',
    keywords: ['change model','model provider','external provider','Ollama','Modell wechseln','Anbieter wechseln','externes Modell','Modell testen'],
    title: { en: 'Choose and test a Brain model', de: 'Brain-Modell auswählen und testen' },
    audience: { en: 'Administrators. External choices must be enabled for this workspace on the server.', de: 'Administratoren. Externe Modelle müssen auf dem Server für diesen Arbeitsbereich freigegeben sein.' },
    instruction: { en: 'Open Squirrel Brain → Model provider settings. Save a local endpoint and model, or select an approved external model, check the destination and confirm external processing. Use the provider check with a fresh confirmation for external tests. Save the local settings again to switch back.', de: 'In Squirrel Brain die Anbietereinstellungen öffnen. Lokalen Endpunkt und Modell speichern oder ein freigegebenes externes Modell wählen, Ziel prüfen und externe Verarbeitung bestätigen. Beim Anbietertest externe Aufrufe separat bestätigen. Zum Zurückwechseln die lokalen Einstellungen erneut speichern.' },
    denied: { en: 'Ask an administrator to change the model.', de: 'Bitte einen Administrator um den Modellwechsel.' },
  },
  {
    id: 'messages', permission: 'messages.use',
    keywords: ['direct message','private message','inbox','confirm reading','Privatnachricht','Posteingang','Nachrichten','Lesen bestätigen'],
    title: { en: 'Read and send private messages', de: 'Privatnachrichten lesen und senden' },
    audience: { en: 'Signed-in users in the same workspace while online.', de: 'Angemeldete Nutzer im selben Arbeitsbereich mit aktiver Verbindung.' },
    instruction: { en: 'Open the envelope in the top bar. Pending shows emergencies first. Select Confirm reading to send a requested confirmation. For a private message, choose Compose, select one person, enter the text, review and send. Use Reply in an incoming private message to answer.', de: 'Oben den Briefumschlag öffnen. Unter „Offen“ stehen Notfälle zuerst. „Lesen bestätigen“ sendet eine angeforderte Bestätigung. Für eine Privatnachricht „Schreiben“ wählen, eine Person auswählen, Text eingeben, prüfen und senden. Bei eingehenden Privatnachrichten gibt es „Antworten“.' },
    denied: { en: 'Sign in to access your inbox.', de: 'Für den Posteingang anmelden.' },
  },
  {
    id: 'broadcasts', permission: 'messages.broadcast',
    keywords: ['broadcast','emergency','announcement','read receipts','Notfallmeldung','Rundschreiben','Lesebestätigung','alle informieren'],
    title: { en: 'Send an announcement or emergency message', de: 'Rundschreiben oder Notfallmeldung senden' },
    audience: { en: 'Administrators. In-app messages require a connection and cannot guarantee immediate delivery.', de: 'Administratoren. In-App-Nachrichten brauchen eine Verbindung. Eine sofortige Zustellung ist nicht garantiert.' },
    instruction: { en: 'Open the envelope → Compose. Choose Information or Emergency. Select up to 100 people or all active accounts. Optionally request confirmation. Review the audience and text before sending. See Sent → Confirmations to check requested receipts.', de: 'Briefumschlag → Schreiben öffnen. „Information“ oder „Notfall“ wählen. Bis zu 100 Personen oder alle aktiven Konten auswählen. Bei Bedarf eine Lesebestätigung anfordern. Empfänger und Text vor dem Senden prüfen. Unter „Gesendet“ → „Bestätigungen“ die angeforderten Rückmeldungen prüfen.' },
    denied: { en: 'Ask an administrator to send the announcement.', de: 'Bitte einen Administrator um den Versand.' },
  },
  {
    id: 'context-notes', permission: 'stock.read',
    keywords: ['notes','context notes','bin note','lot note','Notizen','Kontextnotiz','Lagerplatznotiz','Chargennotiz','Artikelnotiz'],
    title: { en: 'Inventory notes', de: 'Notizen im Bestand' },
    audience: { en: 'Online inventory readers. Changes require catalog management and warehouse edit access.', de: 'Online mit Bestandszugriff. Änderungen erfordern Katalogverwaltung und Bearbeitungsrechte im Lager.' },
    instruction: { en: 'Open Inventory and expand Notes under the product in the relevant row. Choose Add or Edit next to the product, lot or location. Product and lot notes are shared across warehouses and require edit access everywhere. Save the text, or empty it and select Clear note.', de: 'Unter Bestand in der passenden Zeile „Notizen“ unter dem Artikel aufklappen. Am Artikel, an der Charge oder am Lagerplatz „Hinzufügen“ oder „Bearbeiten“ wählen. Artikel- und Chargennotizen gelten lagerübergreifend und erfordern überall Bearbeitungsrechte. Text speichern oder leeren und „Notiz entfernen“ wählen.' },
    denied: { en: 'Request access to inventory.', de: 'Bestandszugriff anfragen.' },
  },
  {
    id: 'handling-markers', permission: 'catalog.manage',
    keywords: ['handling markers','fragile','corrosive','radioactive','hazard markers','Kennzeichnungen','Gefahrenmarker','zerbrechlich','aetzend','radioaktiv'],
    title: { en: 'Mark a product or lot', de: 'Artikel oder Charge kennzeichnen' },
    audience: { en: 'Everyone with inventory access can filter by marker. Editing requires catalog management and edit access at every warehouse.', de: 'Wer Bestand einsehen darf, kann nach Kennzeichnung filtern. Änderungen erfordern Katalogverwaltung und Bearbeitungsrechte in allen Lagern.' },
    instruction: { en: 'Open Inventory → Edit markers. Select a product, then choose Entire product or an individual lot. Check the markers and save. Picking shows both sets of markers. Offline devices show the last synced data.', de: 'Bestand → Kennzeichnungen bearbeiten öffnen. Artikel wählen, dann „Gesamter Artikel“ oder eine einzelne Charge auswählen. Kennzeichnungen ankreuzen und speichern. Beim Kommissionieren erscheinen beide Gruppen. Offline gilt der letzte synchronisierte Stand.' },
    denied: { en: 'In Inventory, use Handling marker to filter by Fragile, Corrosive or Radioactive. Ask a catalog administrator to change markers.', de: 'Im Bestand unter „Kennzeichnung“ nach Zerbrechlich, Ätzend oder Radioaktiv filtern. Für Änderungen die Katalogverwaltung kontaktieren.' },
  },
  {
    id: 'users', permission: 'users.manage',
    keywords: ['user', 'users', 'employee', 'staff', 'account', 'add user', 'create user', 'create account', 'nutzer', 'benutzer', 'mitarbeiter', 'konto', 'hinzufuegen', 'anlegen'],
    title: { en: 'Add or manage a user', de: 'Nutzer anlegen oder verwalten' },
    audience: { en: 'Only administrators can manage user accounts.', de: 'Nur Admins können Benutzerkonten verwalten.' },
    instruction: { en: 'Open Users in the left navigation and choose Add user. Set the role and warehouse view/edit access in the same form. Admins can also ask Squirrel Brain to prepare an unsaved user draft with an exact username, role and warehouse access; the initial password is entered locally in the proposal card after review.', de: 'Links „Benutzer“ öffnen und „Benutzer anlegen“ wählen. Rolle sowie Lese- und Bearbeitungsrechte für Lager werden im selben Formular festgelegt. Admins können Squirrel Brain auch um einen ungespeicherten Benutzerentwurf mit genauem Benutzernamen, Rolle und Lagerzugriff bitten; das Startpasswort wird erst nach der Prüfung lokal in der Vorschau eingegeben.' },
    denied: { en: 'Ask a workspace administrator to create the account or change its access.', de: 'Bitte einen Admin, das Konto anzulegen oder den Zugriff zu ändern.' },
  },
  {
    id: 'change-password', permission: 'account.password',
    keywords: ['change password', 'my password', 'password change', 'passwort ändern', 'passwort aendern', 'eigenes passwort', 'anmeldepasswort'],
    title: { en: 'Change your password', de: 'Eigenes Passwort ändern' },
    audience: { en: 'Every signed-in user can change their own password.', de: 'Jeder angemeldete Nutzer kann das eigene Passwort ändern.' },
    instruction: { en: 'Open your account from the profile at the bottom of the left sidebar, then choose Change password. Enter your current password and a different new password of at least 12 characters. Other active sessions will be signed out.', de: 'Öffne dein Konto über das Profil unten in der linken Seitenleiste und wähle „Passwort ändern“. Gib dein aktuelles Passwort und ein anderes neues Passwort mit mindestens 12 Zeichen ein. Alle anderen aktiven Sitzungen werden abgemeldet.' },
    denied: { en: 'Sign in to Squirrel before changing your password.', de: 'Melde dich bei Squirrel an, bevor du dein Passwort änderst.' },
  },
  {
    id: 'employee-csv', permission: 'users.manage',
    keywords: ['mitarbeiter per csv', 'csv importieren', 'benutzer per csv', 'employee import', 'employee csv', 'import employees', 'import users', 'bulk users', 'csv import', 'csv datei', 'mitarbeiter importieren', 'benutzer importieren', 'mitarbeiter csv', 'sammelanlage', 'personalimport'],
    title: { en: 'Import employees from CSV', de: 'Mitarbeiter per CSV importieren' },
    audience: { en: 'Only administrators can create accounts.', de: 'Nur Admins können Konten anlegen.' },
    instruction: { en: 'Open Users → Import employees from CSV. Use the sample header with 1–100 employees in a UTF-8 file. Leave out passwords. Separate warehouse grants with | as in WH-A:view|WH-B:edit. Admins have access to all sites. Fix every flagged row, check roles and confirm creation. Accounts are saved individually. Share generated passwords securely before clearing the preview or leaving the page. If interrupted, check the user list and reset missing passwords.', de: 'Benutzer → Mitarbeiter per CSV importieren öffnen. Die Beispielkopfzeile für 1–100 Personen in UTF-8 verwenden. Keine Passwörter eintragen. Lagerrechte mit | trennen, etwa WH-A:view|WH-B:edit. Admins haben Zugriff auf alle Lager. Markierte Zeilen korrigieren, Rollen prüfen und Anlage bestätigen. Konten werden einzeln gespeichert. Startpasswörter vor dem Leeren oder Verlassen sicher übergeben. Nach Abbruch die Benutzerliste prüfen und fehlende Passwörter zurücksetzen.' },
    denied: { en: 'Ask an administrator to import the accounts.', de: 'Bitte einen Admin, die Konten zu importieren.' },
  },
  {
    id: 'initial-samples', permission: 'users.manage',
    keywords: ['sample data','demo data','empty workspace','setup wizard','beispieldaten','testdaten','leerer start','leer starten','einrichtungsassistent'],
    title: { en: 'Choose sample data during setup', de: 'Beispieldaten bei der Einrichtung auswählen' },
    audience: { en: 'The first administrator chooses during setup.', de: 'Die Auswahl trifft der erste Admin bei der Einrichtung.' },
    instruction: { en: 'In step two, select Include sample data for one warehouse, four products and a reserved order. Clear the checkbox to start empty. The choice is saved when you create the first administrator. Existing workspaces keep their data. You cannot repeat this step to clear records.', de: 'Im zweiten Schritt „Beispieldaten anlegen“ für ein Lager, vier Artikel und einen reservierten Auftrag auswählen. Für einen leeren Start das Häkchen entfernen. Die Auswahl wird beim Anlegen des ersten Admins gespeichert. Bestehende Arbeitsbereiche behalten ihre Daten. Durch eine erneute Einrichtung lassen sich keine Daten löschen.' },
    denied: { en: 'Ask the administrator who set up the workspace which sample records were included.', de: 'Frage den Admin, der den Arbeitsbereich eingerichtet hat, welche Beispieldaten angelegt wurden.' },
  },
  {
    id: 'reset-preview', permission: 'workspace.reset',
    keywords: ['reset workspace','reset my workspace','reset the workspace','reset preview','wipe all','delete all data','arbeitsbereich zurücksetzen','alle daten löschen','datenumfang prüfen','löschvorschau'],
    title: { en: 'Preview a workspace reset', de: 'Arbeitsbereich zurücksetzen · Vorschau' },
    audience: { en: 'Only administrators can view counts for their own workspace.', de: 'Nur Admins können den Datenumfang des eigenen Arbeitsbereichs prüfen.' },
    instruction: { en: 'Open Users → Reset workspace · Preview only → Review workspace data. Check the workspace name, record counts and outstanding work. Expand Show all tables for individual counts. The preview never deletes data. If the operator has enabled reset, only a verified backup unlocks the final confirmation. Cancel to keep your data.', de: 'Benutzer → Arbeitsbereich zurücksetzen · Nur Vorschau → Datenumfang prüfen öffnen. Namen des Arbeitsbereichs, Datensätze und offene Vorgänge prüfen. „Alle Tabellen anzeigen“ zeigt die einzelnen Zählungen. Die Vorschau löscht keine Daten. Wenn der Betreiber das Zurücksetzen aktiviert hat, erscheint die endgültige Bestätigung erst nach geprüfter Sicherung. Mit „Abbrechen“ bleiben die Daten erhalten.' },
    denied: { en: 'Ask an administrator to review the workspace.', de: 'Bitte einen Admin, den Arbeitsbereich zu prüfen.' },
  },
  {
    id: 'reset-user-password', permission: 'users.manage',
    keywords: ['reset password', 'forgot password', 'user password', 'reset a user', 'passwort zurücksetzen', 'passwort zuruecksetzen', 'benutzerpasswort', 'konto zurücksetzen', 'konto zuruecksetzen'],
    title: { en: 'Reset a user password', de: 'Benutzerpasswort zurücksetzen' },
    audience: { en: 'Only administrators can reset another user’s password.', de: 'Nur Admins können das Passwort eines anderen Nutzers zurücksetzen.' },
    instruction: { en: 'Open Users, expand Admin controls on the user’s row, and set a new password of at least 12 characters. The user must sign in again on every device. Email-based recovery is not configured.', de: 'Öffne „Benutzer“, klappe in der Zeile des Nutzers die „Admin-Verwaltung“ aus und lege ein neues Passwort mit mindestens 12 Zeichen fest. Der Nutzer muss sich auf allen Geräten neu anmelden. Eine Wiederherstellung per E-Mail ist nicht eingerichtet.' },
    denied: { en: 'Ask a workspace administrator to reset the account password.', de: 'Bitte einen Arbeitsbereichs-Admin, das Passwort zurückzusetzen.' },
  },
  {
    id: 'warehouse-access', permission: 'warehouse_access.request',
    keywords: ['warehouse access', 'warehouse permission', 'access request', 'view access', 'edit access', 'lagerzugriff', 'lagerrechte', 'zugriff anfragen', 'berechtigung', 'freigabe'],
    title: { en: 'Request warehouse access', de: 'Lagerzugriff anfragen' },
    audience: { en: 'Signed-in users can request view or edit access; an administrator or warehouse manager with edit access decides.', de: 'Angemeldete Nutzer können Lese- oder Bearbeitungszugriff anfragen; ein Admin oder zuständiger Lagerleiter entscheidet.' },
    instruction: { en: 'Open Access requests in the left navigation, choose a warehouse and select view or edit access. Add a reason so the reviewer can decide.', de: 'Links „Zugriffsanfragen“ öffnen, ein Lager sowie Lese- oder Bearbeitungszugriff auswählen und eine Begründung ergänzen.' },
    denied: { en: 'Sign in with an account that can request warehouse access.', de: 'Melde dich mit einem Konto an, das Lagerzugriff anfragen darf.' },
  },
  {
    id: 'product-archive', permission: 'catalog.manage',
    keywords: ['archive product','delete product','restore product','artikel löschen','artikel archivieren','artikel wiederherstellen','archivierte artikel'],
    title: {en:'Archive or delete a product',de:'Artikel archivieren oder löschen'},
    audience: {en:'Catalog managers. Only administrators can permanently delete.',de:'Stammdatenverwaltung. Nur Admins dürfen endgültig löschen.'},
    instruction: {en:'In Catalog, deactivate a product with zero stock. Open Archived products to reactivate it. To permanently delete an unused product, an administrator must enter its exact SKU. Linked records and audit history are protected.',de:'Deaktiviere unter Stammdaten einen Artikel ohne Bestand. Unter Archivierte Artikel kannst du ihn wieder aktivieren. Zum endgültigen Löschen eines unbenutzten Artikels muss ein Admin die genaue SKU eingeben. Verknüpfte Daten und Prüfprotokolle bleiben geschützt.'},
    denied: {en:'Ask a catalog manager.',de:'Bitte die Stammdatenverwaltung um Hilfe.'},
  },
  {
    id: 'catalog', permission: 'catalog.manage',
    keywords: ['catalog', 'product', 'products', 'item', 'items', 'sku', 'barcode', 'location', 'locations', 'bin', 'artikel', 'stammdaten', 'lagerplatz', 'lagerplaetze', 'produkt', 'advanced settings', 'erweiterte einstellungen', 'safety stock', 'sicherheitsbestand'],
    title: { en: 'Manage products and locations', de: 'Artikel und Lagerplätze verwalten' },
    audience: { en: 'Administrators and warehouse managers can manage the catalog; warehouse changes require access to that warehouse.', de: 'Admins und Lagerleiter können Stammdaten verwalten; für Lageränderungen ist Zugriff auf das jeweilige Lager nötig.' },
    instruction: { en: 'Open Catalog in the left navigation. Use Products and Locations to add or edit items, warehouses and location paths. In a product form, open Advanced settings for safety stock, rotation, barcodes, volume, pricing and tax. Save the product to apply the changes.', de: 'Links „Stammdaten“ öffnen. In den Bereichen „Artikel“ und „Lagerplätze“ kannst du Artikel, Lager und Lagerplatzpfade bearbeiten. Im Artikelformular unter „Erweiterte Einstellungen“ findest du Sicherheitsbestand, Rotation, Barcodes, Volumen, Preise und Steuern. Speichere den Artikel, um die Änderungen zu übernehmen.' },
    denied: { en: 'Ask an administrator or warehouse manager to update the catalog.', de: 'Bitte einen Admin oder Lagerleiter, die Stammdaten zu ändern.' },
  },
  {
    id: 'scheduled-reorders', permission: 'procurement.manage',
    keywords: ['scheduled reorder','schedule restock','reorder approval','Nachbestellung freigeben','automatisch nachbestellen','Zeitplan und Mengenlimit'],
    title: {en:'Schedule a stock check',de:'Nachbestellungen planen'},
    audience: {en:'Purchasing staff with warehouse edit access.',de:'Einkauf mit Bearbeitungsrecht im Lager.'},
    instruction: {
      en:'Open Replenishment, choose a warehouse and expand Schedule and quantity limit. Enter minutes and maximum units per order. Save and check now. The worker repeats checks while running. Review available and incoming stock, supplier and pack size. Reject or approve each order. Approval creates one internal purchase order and sends no email. A new check replaces previous suggestions. Choose Stop schedule to end checks.',
      de:'Öffne Nachbestellung, wähle das Lager und klappe Zeitplan und Mengenlimit auf. Trage Minuten und Höchstmenge pro Bestellung ein. Wähle Speichern und jetzt prüfen. Der laufende Hintergrunddienst wiederholt die Prüfung. Prüfe Bestand, Zulauf, Lieferant und Gebinde. Lehne den Vorschlag ab oder gib die Bestellung frei. Es entsteht eine interne Bestellung ohne E-Mail. Eine neue Prüfung ersetzt die Vorschläge. Mit Zeitplan stoppen beendest du die Prüfungen.'
    },
    denied:{en:'Ask a warehouse manager with edit access.',de:'Bitte die Lagerleitung mit Bearbeitungsrecht um Hilfe.'}
  },
  {
    id: 'replenishment', permission: 'stock.read',
    keywords: ['replenishment', 'reorder', 'restock', 'reorder suggestion', 'low stock', 'nachbestellen', 'nachbestellung', 'bestellvorschlag', 'nachschub', 'unterbestand', 'wiederauffuellen'],
    title: { en: 'Review replenishment suggestions', de: 'Nachbestellvorschläge prüfen' },
    audience: { en: 'Users can see suggestions calculated from inventory and incoming stock in warehouses they can view.', de: 'Nutzer sehen Vorschläge auf Basis von Bestand und erwarteter Ware in Lagern, für die sie Leserechte haben.' },
    instruction: { en: 'Open Replenishment in the left navigation to review suggestions. Projected stock includes usable stock, open purchase-order quantities, stock in receiving and accepted goods awaiting putaway. A suggestion appears when projected stock falls below reorder point plus safety stock. If a maximum stock is configured, the suggestion fills to that value; otherwise the combined trigger is the target. Safety stock defaults to zero and does not reserve stock from customer orders. Linked supplier offers show the preferred supplier, or the only active supplier when there is just one, and round the suggested order quantity to its minimum and pack multiple. You can also ask Squirrel Brain to list the largest suggestions. Brain reads this report only. Users with purchase-order permission and warehouse edit access can create an open purchase order from a suggestion after reviewing and confirming it; no supplier email is sent.', de: 'Links „Nachbestellung“ öffnen und die Vorschläge prüfen. Der prognostizierte Bestand umfasst nutzbaren Bestand, offene Lieferbestellmengen, Ware im Wareneingang und freigegebene Ware, die noch eingelagert wird. Ein Vorschlag erscheint, wenn der prognostizierte Bestand unter Meldebestand plus Sicherheitsbestand fällt. Ist ein Maximalbestand gesetzt, wird bis zu diesem Wert aufgefüllt; sonst ist die Summe aus Melde- und Sicherheitsbestand das Ziel. Der Sicherheitsbestand ist standardmäßig null und reserviert keine Ware für Kundenaufträge. Verknüpfte Lieferantenangebote zeigen den bevorzugten oder – falls nur einer aktiv ist – den einzigen Lieferanten und runden die Bestellmenge auf Mindestmenge und Bestellschritt. Du kannst Squirrel Brain auch nach den größten Vorschlägen fragen. Nutzer mit Bestellrecht und Bearbeitungszugriff auf das Lager können nach Prüfung und Bestätigung eine offene Lieferbestellung aus einem Vorschlag anlegen. Eine Lieferanten-E-Mail wird nicht versendet.' },
    denied: { en: 'Sign in with an account that has inventory view access.', de: 'Melde dich mit einem Konto an, das Bestands-Leserechte hat.' },
  },
  {
    id: 'purchase-orders', permission: 'procurement.manage',
    keywords: ['supplier', 'purchase order', 'purchase orders', 'po', 'procurement', 'vendor', 'lieferant', 'lieferantenbestellung', 'bestellung beim lieferanten', 'einkauf'],
    title: { en: 'Create or manage a purchase order', de: 'Lieferantenbestellung anlegen oder verwalten' },
    audience: { en: 'Administrators and warehouse managers manage suppliers and purchase orders.', de: 'Admins und Lagerleiter verwalten Lieferanten und Lieferantenbestellungen.' },
    instruction: { en: 'Open Catalog, expand a product and link up to 20 active supplier offers with supplier item number, unit cost/currency, minimum, order multiple and lead time; mark at most one as preferred. Offer changes require catalog-management permission and edit access to every warehouse. In Receiving & putaway, an authorized user with edit access to the selected warehouse can review a replenishment suggestion and confirm an open purchase order. If a product has linked offers, its order must use the selected preferred supplier (or the sole active supplier) and satisfy that offer’s minimum and pack multiple. Supplier terms are snapshotted on the order line. A purchase order can be partially received. You can also ask Squirrel Brain to prepare a draft for an exact existing supplier, warehouse code and product SKUs; check every line and explicitly confirm it. For cancellation, provide the exact PO number. Brain checks edit access and shows a version-bound preview with ordered, received and outstanding quantities; review and confirm it. No supplier email is sent.', de: 'Im „Katalog“ einen Artikel aufklappen und bis zu 20 aktive Lieferantenangebote verknüpfen: Lieferantenartikelnummer, Einkaufspreis/Währung, Mindestmenge, Bestellschritt und Lieferzeit. Höchstens ein Angebot kann bevorzugt sein. Änderungen brauchen das Stammdatenrecht und Bearbeitungszugriff auf alle Lager. Unter „Wareneingang & Einlagerung“ können berechtigte Nutzer mit Bearbeitungszugriff auf das ausgewählte Lager einen Nachbestellvorschlag prüfen und eine offene Lieferbestellung bestätigen. Verknüpfte Artikel müssen beim bevorzugten oder einzigen aktiven Lieferanten bestellt werden und dessen Mindestmenge sowie Bestellschritt einhalten. Die Lieferantenkonditionen werden in der Bestellposition festgehalten. Eine Bestellung kann teilweise angenommen werden. Du kannst Squirrel Brain auch bitten, einen Entwurf für einen exakten bestehenden Lieferanten, Lagercode und Artikel-SKUs vorzubereiten. Prüfe jede Position und bestätige ausdrücklich. Für eine Stornierung nenne die genaue PO-Nummer. Brain prüft den Lagerzugriff und zeigt eine an die Bestellversion gebundene Vorschau mit bestellten, eingegangenen und offenen Mengen. Prüfe und bestätige sie. Eine Lieferanten-E-Mail wird nicht versendet.' },
    denied: { en: 'Ask an administrator or warehouse manager to manage suppliers or purchase orders.', de: 'Bitte einen Admin oder Lagerleiter, Lieferanten oder Bestellungen zu verwalten.' },
  },
  {
    id: 'advance-shipment-notices', permission: 'procurement.manage',
    keywords: ['ASN', 'advance shipment notice', 'shipment notice', 'delivery notice', 'expected delivery', 'package', 'packaging unit', 'carton', 'pallet', 'lieferavis', 'lieferankündigung', 'lieferankuendigung', 'avis erfassen', 'sendungsreferenz', 'packstück', 'packstueck', 'karton', 'palette'],
    title: { en: 'Record an advance shipment notice', de: 'Lieferavis erfassen' },
    audience: { en: 'Administrators and warehouse managers with edit access to the purchase-order warehouse can create and update notices.', de: 'Admins und Lagerleiter mit Bearbeitungszugriff auf das Bestelllager können Lieferavise anlegen und aktualisieren.' },
    instruction: { en: 'Open Receiving & putaway and find Advance shipment notices below the purchase-order section. Expand an open purchase order, enter the expected arrival, optional tracking reference and expected quantities, then create the notice. Packaging units are optional. If you add them, give every package a unique code and type, optionally place it inside an earlier package, then allocate every expected ASN quantity to leaf packages exactly. Parent containers cannot also hold items. The tree can have up to eight levels. Mark the notice arrived when the shipment reaches the site, or cancel it while it is still announced. This notice and its package tree do not book goods or stock; use the normal scanned purchase-order receipt form to record the physical delivery.', de: '„Wareneingang & Einlagerung“ öffnen und unter dem Bestellbereich „Lieferavise“ suchen. Eine offene Lieferbestellung aufklappen, erwartete Ankunft, optionale Sendungsreferenz und erwartete Mengen eintragen und das Avis anlegen. Verpackungseinheiten sind optional. Wenn du sie verwendest, erhält jedes Packstück einen eindeutigen Code und Typ, kann in ein zuvor angelegtes Packstück gelegt werden und bekommt die erwarteten Avismengen vollständig zugeordnet. Die Mengen müssen genau stimmen; übergeordnete Behälter enthalten keine Artikel direkt. Die Struktur darf bis zu acht Ebenen haben. Das Avis bei Ankunft als eingetroffen markieren oder stornieren, solange es noch angekündigt ist. Avis und Packstruktur buchen keine Ware und keinen Bestand; die tatsächliche Lieferung wird weiterhin über das normale, gescannte Wareneingangsformular der Lieferbestellung erfasst.' },
    denied: { en: 'Ask an administrator or warehouse manager with edit access to the purchase-order warehouse to manage the notice.', de: 'Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Bestelllager, das Avis zu verwalten.' },
  },
  {
    id: 'receiving', permission: 'stock.write',
    keywords: ['receive', 'receiving', 'receipt', 'incoming goods', 'delivery', 'wareneingang', 'ware annehmen', 'lieferung annehmen', 'eingang buchen'],
    title: { en: 'Receive incoming goods', de: 'Wareneingang buchen' },
    audience: { en: 'Users need edit access to the receiving warehouse; received stock remains unavailable until quality inspection.', de: 'Nutzer brauchen Bearbeitungszugriff auf das Empfangslager; neue Ware bleibt bis zur Qualitätsprüfung gesperrt.' },
    instruction: { en: 'Open Receiving & putaway, choose an open purchase order and receive its outstanding quantity. Scan the required product barcode and receiving location when configured.', de: '„Wareneingang & Einlagerung“ öffnen, eine offene Bestellung wählen und die offene Menge annehmen. Falls eingerichtet, Artikelbarcode und Empfangslagerplatz scannen.' },
    denied: { en: 'Request edit access to the receiving warehouse or ask its manager for help.', de: 'Frage Bearbeitungszugriff für das Empfangslager an oder wende dich an dessen Lagerleiter.' },
  },
  {
    id: 'report-receiving-discrepancy', permission: 'stock.write',
    keywords: ['discrepancy', 'shortage', 'overage', 'wrong item', 'damaged delivery', 'missing goods', 'abweichung', 'fehlmenge', 'mehrmenge', 'falscher artikel', 'ware beschädigt', 'beschädigte ware'],
    title: { en: 'Report a receiving discrepancy', de: 'Wareneingangsabweichung melden' },
    audience: { en: 'Users need stock-write permission and edit access to the purchase-order warehouse.', de: 'Nutzer brauchen Schreibrecht für den Bestand und Bearbeitungszugriff auf das Bestelllager.' },
    instruction: { en: 'Open Receiving & putaway, find the purchase-order line and expand its discrepancy form. Select the issue type, enter the observed quantity and describe it. The report records the difference for review; it does not change stock, receipt quantities or the order.', de: '„Wareneingang & Einlagerung“ öffnen, die Bestellposition suchen und das Abweichungsformular aufklappen. Art auswählen, beobachtete Menge eintragen und den Fall beschreiben. Die Meldung hält die Abweichung zur Prüfung fest; sie ändert weder Bestand noch Wareneingang oder Bestellung.' },
    denied: { en: 'Request edit access to the purchase-order warehouse or ask its manager to report the issue.', de: 'Frage Bearbeitungszugriff für das Bestelllager an oder bitte den zuständigen Lagerleiter, die Abweichung zu melden.' },
  },
  {
    id: 'resolve-receiving-discrepancy', permission: 'procurement.manage',
    keywords: ['resolve discrepancy', 'close discrepancy', 'discrepancy resolution', 'supplier credit', 'replacement shipment', 'supplier refund', 'no supplier action', 'abweichung klären', 'abweichung auflösen', 'abweichung abschließen', 'gutschrift', 'ersatzlieferung', 'rückerstattung', 'keine maßnahme'],
    title: { en: 'Resolve a receiving discrepancy', de: 'Wareneingangsabweichung klären' },
    audience: { en: 'Administrators and warehouse managers with edit access to the purchase-order warehouse can resolve reports.', de: 'Admins und Lagerleiter mit Bearbeitungszugriff auf das Bestelllager können Meldungen klären.' },
    instruction: { en: 'Open Receiving & putaway and review the discrepancy history. Find the report using its saved order, line, SKU and warehouse details. Choose supplier credit, replacement, refund, no action or other, then enter a short resolution note. This records the decision; it does not settle money, post stock or change receipts.', de: '„Wareneingang & Einlagerung“ öffnen und die Abweichungshistorie prüfen. Die Meldung anhand der gespeicherten Angaben zu Bestellung, Position, SKU und Lager finden. Gutschrift, Ersatzlieferung, Rückerstattung, keine Maßnahme oder Sonstiges auswählen und eine kurze Lösung notieren. Die Entscheidung wird dokumentiert; es wird kein Geld gebucht, kein Bestand gebucht und keine Wareneingangsmenge geändert.' },
    denied: { en: 'Ask an administrator or warehouse manager with edit access to the purchase-order warehouse to resolve it.', de: 'Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Bestelllager, die Meldung zu klären.' },
  },
  {
    id: 'quality', permission: 'quality.manage',
    keywords: ['quality', 'inspection', 'inspect', 'quarantine', 'hold', 'reject goods', 'qualitaet', 'pruefung', 'pruefen', 'quarantaene', 'sperren', 'ablehnen'],
    title: { en: 'Inspect received goods', de: 'Wareneingang prüfen' },
    audience: { en: 'Administrators and warehouse managers with edit access can accept, hold or reject inspected quantities.', de: 'Admins und Lagerleiter mit Bearbeitungszugriff können geprüfte Mengen freigeben, zurückstellen oder ablehnen.' },
    instruction: { en: 'Open Receiving & putaway and go to Quality inspection. Select Open only, then enter the exact lot code and choose Search or use Next for older receipts. Check the warehouse and SKU before accepting, holding or rejecting quantities. Scan the required locations and give a reason. Held or rejected stock cannot be picked.', de: 'Öffne „Wareneingang & Einlagerung“ und gehe zu „Qualitätsprüfung“. Wähle „Nur offene“. Gib die genaue Chargennummer ein und klicke auf „Suchen“ oder blättere mit „Weiter“ zu älteren Eingängen. Prüfe Lager und SKU, bevor du Mengen freigibst, zurückstellst oder ablehnst. Scanne die geforderten Lagerplätze und gib einen Grund an. Gesperrte oder abgelehnte Ware ist nicht kommissionierbar.' },
    denied: { en: 'Ask an administrator or warehouse manager with edit access to review the inspection.', de: 'Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff, die Prüfung zu übernehmen.' },
  },
  {
    id: 'quality-disposal', permission: 'quality.manage',
    keywords: ['scrap rejected stock', 'dispose rejected goods', 'discard rejected return', 'scrap damaged goods', 'quality disposal', 'ausschuss entsorgen', 'ware aussondern', 'abgelehnte ware entsorgen', 'retoure entsorgen', 'quarantänebestand ausbuchen'],
    title: { en: 'Scrap rejected stock', de: 'Abgelehnte Ware aussondern' },
    audience: { en: 'Administrators and warehouse managers with edit access to the inspection warehouse can dispose of rejected quantities.', de: 'Admins und Lagerleiter mit Bearbeitungszugriff auf das Prüf-Lager können abgelehnte Mengen aussondern.' },
    instruction: { en: 'Open Receiving & putaway and find the inspection with rejected quantity remaining. Enter the full or partial quantity to scrap, scan the quarantine source location and provide a reason. For serial-tracked products, enter the exact rejected serials being removed. Squirrel records the stock adjustment and audit entry; the quantity is no longer in inventory.', de: '„Wareneingang & Einlagerung“ öffnen und die Prüfung mit noch abgelehnter Menge suchen. Vollständige oder teilweise auszusondernde Menge eingeben, den Quellplatz in der Quarantäne scannen und einen Grund angeben. Bei seriennummerngeführten Artikeln die exakten abgelehnten Seriennummern eintragen. Squirrel bucht die Menge aus dem Bestand aus und protokolliert den Vorgang.' },
    denied: { en: 'Ask an administrator or warehouse manager with edit access to the inspection warehouse to record the disposal.', de: 'Bitte einen Admin oder Lagerleiter mit Bearbeitungszugriff auf das Prüf-Lager, die Aussonderung zu erfassen.' },
  },
  {
    id: 'putaway', permission: 'stock.write',
    keywords: ['putaway', 'put away', 'storage', 'bin transfer', 'einlagern', 'einlagerung', 'umlagerung', 'lagerplatz wechseln'],
    title: { en: 'Put accepted goods away', de: 'Freigegebene Ware einlagern' },
    audience: { en: 'Users need edit access to the warehouse; only quality-accepted stock has a putaway task.', de: 'Nutzer brauchen Bearbeitungszugriff auf das Lager; nur qualitätsfreigegebene Ware erhält einen Einlagerungsauftrag.' },
    instruction: { en: 'Open Receiving & putaway. In Putaway tasks, search by exact lot code or choose Next for older tasks. Check the SKU and suggested destination, scan the source and destination location codes, then complete the quantity.', de: 'Öffne „Wareneingang & Einlagerung“. Suche unter „Einlagerungsaufträge“ nach der genauen Chargennummer oder blättere mit „Weiter“ zu älteren Aufträgen. Prüfe SKU und Ziel, scanne Quell- und Ziellagerplatz und buche die Menge.' },
    denied: { en: 'Request edit access to the warehouse or ask its manager to complete the task.', de: 'Frage Bearbeitungszugriff für das Lager an oder bitte den Lagerleiter, den Auftrag abzuschließen.' },
  },
  {
    id: 'mobile-scanner', permission: 'stock.read',
    keywords: ['scanner','scanner app','camera scan','scan labels','kamerascanner','kamera','etiketten scannen','scanner-app'],
    title: { en: 'Use Squirrel Scanner', de: 'Squirrel Scanner verwenden' },
    audience: { en: 'Users with access to the warehouse.', de: 'Nutzer mit Zugriff auf das Lager.' },
    instruction: { en: 'Open /scanner/ on your Squirrel server or sign in with Squirrel Scanner. Tap the camera beside each field or type the product barcode or SKU and location code. Choose between matches and select the lot if prompted. With count and warehouse edit rights, enter the quantity and confirm. After offline work, reconnect and check the queue before signing out.', de: 'Öffne /scanner/ auf deinem Squirrel-Server oder melde dich in Squirrel Scanner an. Tippe auf die Kamera neben jedem Feld oder gib Artikelbarcode oder SKU und Lagerplatzcode ein. Wähle bei mehreren Treffern den passenden Eintrag und gegebenenfalls die Charge. Mit Zählrecht und Schreibzugriff auf das Lager kannst du die Menge eingeben und bestätigen. Nach Offline-Arbeit wieder verbinden und vor dem Abmelden die Warteschlange prüfen.' },
    denied: { en: 'Request inventory access.', de: 'Bestandszugriff anfragen.' },
  },
  {
    id: 'barcode-labels', permission: 'stock.read',
    keywords: ['barcode labels','print labels','barcode pdf','etiketten','barcode drucken','etikettenbogen'],
    title: { en: 'Print barcode labels', de: 'Barcode-Etiketten drucken' },
    audience: { en: 'Users with inventory access while online.', de: 'Nutzer mit Bestandszugriff und aktiver Verbindung.' },
    instruction: { en: 'Open Inventory → Barcode labels. Choose a product and optionally a location and lot. For serialised stock, enter the serial at its location and select Verify. Choose the code, format and copies. On A4, set the first unused position counting from the top left across each row. Download the PDF or print at 100% without margins.', de: 'Unter Bestand → Barcode-Etiketten den Artikel und optional Lagerplatz und Charge wählen. Bei Serienartikeln am Lagerplatz die Seriennummer eingeben und „Prüfen“ wählen. Code, Format und Anzahl festlegen. Bei A4 die erste freie Position zeilenweise von links oben zählen. PDF laden oder randlos bei 100 % drucken.' },
    denied: { en: 'Request inventory access.', de: 'Bestandszugriff anfragen.' },
  },
  {
    id: 'cycle-count', permission: 'stock.write',
    keywords: ['count', 'cycle count', 'inventory count', 'stock adjustment', 'count stock', 'inventur', 'bestand zaehlen', 'zaehlen', 'bestand korrigieren'],
    title: { en: 'Count inventory', de: 'Bestand zählen' },
    audience: { en: 'Users need edit access to the warehouse. Count differences require approval before stock changes.', de: 'Nutzer brauchen Bearbeitungszugriff auf das Lager. Zähldifferenzen müssen vor der Bestandsänderung freigegeben werden.' },
    instruction: { en: 'Open Inventory, choose Cycle count, select a product and location, then submit the counted quantity with a reason. Administrators or warehouse managers review the adjustment.', de: '„Bestand“ öffnen, „Inventur“ wählen, Artikel und Lagerplatz auswählen und die gezählte Menge mit Begründung einreichen. Admins oder Lagerleiter prüfen die Korrektur.' },
    denied: { en: 'Request edit access to the warehouse before submitting a count.', de: 'Frage zuerst Bearbeitungszugriff für das Lager an.' },
  },
  {
    id: 'orders', permission: 'orders.write',
    keywords: ['order', 'customer order', 'reserve stock', 'pick order', 'pack order', 'package order', 'ship order', 'auftrag', 'kundenauftrag', 'reservieren', 'kommissionieren', 'verpacken', 'paket', 'versand', 'verschicken'],
    title: { en: 'Create and fulfill a customer order', de: 'Kundenauftrag anlegen und bearbeiten' },
    audience: { en: 'Users need edit access to the selected warehouse; only authorized warehouse users can pick or ship.', de: 'Nutzer brauchen Bearbeitungszugriff auf das gewählte Lager; kommissionieren und versenden dürfen nur berechtigte Lagerkonten.' },
    instruction: { en: 'Open Orders and choose Create & reserve order. Select the customer, warehouse and product lines. You can also ask Squirrel Brain to prepare an order draft for an existing customer; review it and explicitly confirm before stock is reserved. For cancellation, give Brain the exact SO order number. It previews the customer, warehouse, lines and reservations; only an explicit confirmation cancels an open order with no picked or shipped stock. Assigned pick tasks show who may confirm the pick. After scanning the required source bins and dispatch staging location, enter a unique package code and pack quantities from the staged picks; serial-tracked items require their exact scanned serial numbers. Select the packed packages you want to ship. A packed package can be voided with a reason if you need to repack it.', de: '„Aufträge“ öffnen und „Auftrag anlegen & reservieren“ wählen. Kunde, Lager und Artikelpositionen auswählen. Du kannst Squirrel Brain auch bitten, einen Auftragsentwurf für einen bestehenden Kunden vorzubereiten. Prüfe ihn und bestätige ausdrücklich, bevor Bestand reserviert wird. Für eine Stornierung nenne Brain die genaue SO-Auftragsnummer. Die Vorschau zeigt Kunde, Lager, Positionen und Reservierungen; erst nach ausdrücklicher Bestätigung wird ein offener Auftrag ohne kommissionierte oder versendete Ware storniert. Zugewiesene Kommissionieraufträge zeigen, wer den Pick bestätigen darf. Nach dem Scan der benötigten Quelllagerplätze und des Versandplatzes einen eindeutigen Paketcode eingeben und Mengen aus den bereitgestellten Picks verpacken; bei serialisierten Artikeln sind die exakt gescannten Seriennummern erforderlich. Anschließend die Pakete auswählen, die versendet werden sollen. Ein verpacktes Paket kann mit Begründung storniert und neu verpackt werden.' },
    denied: { en: 'Request edit access to the order warehouse or ask its manager to assign the task.', de: 'Frage Bearbeitungszugriff für das Auftragslager an oder bitte den Lagerleiter um Zuweisung.' },
  },
  {
    id: 'returns', permission: 'orders.write',
    keywords: ['return', 'returns', 'customer return', 'refund', 'returned item', 'retoure', 'retouren', 'rueckgabe', 'zurueckgeben', 'erstattung'],
    title: { en: 'Receive a customer return', de: 'Kundenretoure annehmen' },
    audience: { en: 'Users need edit access to the receiving warehouse. Returns are limited to quantities previously shipped from the order.', de: 'Nutzer brauchen Bearbeitungszugriff auf das Empfangslager. Retouren sind auf zuvor aus dem Auftrag versandte Mengen begrenzt.' },
    instruction: { en: 'Open Orders, find the shipped order and use its return action. Choose a receiving location and scan the required location, product barcode and exact serial number where applicable. Returned stock enters quality inspection.', de: '„Aufträge“ öffnen, den versendeten Auftrag suchen und die Retourenaktion wählen. Empfangslagerplatz auswählen und je nach Artikel Lagerplatz, Artikelbarcode und exakte Seriennummer scannen. Retouren gehen zuerst in die Qualitätsprüfung.' },
    denied: { en: 'Ask a user with edit access to the receiving warehouse to record the return.', de: 'Bitte einen Nutzer mit Bearbeitungszugriff auf das Empfangslager, die Retoure zu erfassen.' },
  },
  {
    id: 'shipment-journal', permission: 'orders.read',
    keywords: ['accounting export', 'shipment journal', 'journal draft', 'export to accounting', 'buchhaltungsexport', 'buchungsentwurf', 'buchungsjournal', 'export für die buchhaltung'],
    title: { en: 'Download a draft shipment journal', de: 'Buchungsentwurf herunterladen' },
    audience: { en: 'Requires order access and warehouse visibility.', de: 'Erfordert Leserechte für Aufträge und das jeweilige Lager.' },
    instruction: {
      en: 'Open Reports → Shipment values. Apply the UTC dates and warehouse, then expand Accounting export to download the draft JSON. If prices or tax rates are missing, use the report CSV to find affected lines. Check tax profiles, account mapping and overlapping periods before importing. No entries are posted.',
      de: 'Öffne Berichte → Versandwerte. Wähle UTC-Zeitraum und Lager und führe den Bericht aus. Klappe Buchhaltungsexport auf und lade den JSON-Entwurf herunter. Bei fehlenden Preisen oder Steuersätzen findest du die betroffenen Positionen in der Berichts-CSV. Prüfe vor dem Import Steuerprofile, Kontenzuordnung und Überschneidungen der Zeiträume. Es wird nichts gebucht.',
    },
    denied: { en: 'Ask an administrator for order and warehouse read access.', de: 'Bitte einen Admin um Leserechte für Aufträge und Lager.' },
  },
  {
    id: 'reports', permission: 'stock.read',
    keywords: ['report', 'reports', 'movement history', 'movement report', 'capacity', 'capacity utilization', 'capacity report', 'recall trace', 'lot trace', 'serial trace', 'batch trace', 'export csv', 'bericht', 'berichte', 'bewegungsverlauf', 'bewegungsbericht', 'kapazität', 'auslastung', 'kapazitätsbericht', 'rückverfolgung', 'chargenrückverfolgung', 'seriennummer zurückverfolgen', 'csv export'],
    title: { en: 'View movement, capacity and trace reports', de: 'Bewegungs-, Kapazitäts- und Rückverfolgungsberichte ansehen' },
    audience: { en: 'Users can see only warehouses they are allowed to view.', de: 'Nutzer sehen nur Lager, für die sie Leserechte haben.' },
    instruction: { en: 'Open Reports and choose Movements, Capacity or Recall trace. For Movements, set the UTC date range and warehouse filter. For Capacity, review current utilization of capacity-limited locations; products without a unit volume are flagged as unknown. You can also ask Squirrel Brain for a short capacity overview, including locations with unmeasured stock or known over-capacity; it covers only warehouses you can view. In Recall trace, search by SKU and lot code or by exact serial number; add SKU if the serial code is shared by multiple products. The page shows lot-wide stock separately from an exact serial’s state. You can also ask Squirrel Brain for a recent trace summary using the exact SKU plus lot code or exact serial number; results are limited to warehouses you can view. Transfer entries appear only when you can view both warehouses. This is operational evidence only; it does not place recall holds or notify customers. Movement and Capacity reports export matching rows as CSV. You can also ask Squirrel Brain for an aggregate movement summary for today, yesterday, the last 7 or 30 days, month to date, the previous month, or an explicit UTC date range; results cover only warehouses you can view.', de: '„Berichte“ öffnen und „Bewegungen“, „Kapazität“ oder „Rückverfolgung“ wählen. Für Bewegungen UTC-Zeitraum und Lagerfilter setzen. Für Kapazität die aktuelle Auslastung kapazitätsgeführter Lagerplätze prüfen; Artikel ohne Stückvolumen werden als unbekannt markiert. Bitte Squirrel Brain auch um eine kurze Kapazitätsübersicht mit Plätzen mit ungemessenem Bestand oder bekannter Überschreitung; angezeigt werden nur Lager, die du sehen darfst. In „Rückverfolgung“ nach Artikelnummer und Charge oder einer exakten Seriennummer suchen; kommt der Seriencode bei mehreren Artikeln vor, ergänze die Artikelnummer. Der Chargenbestand wird getrennt vom Status der einzelnen Seriennummer angezeigt. Du kannst Squirrel Brain auch um eine aktuelle Rückverfolgung anhand der genauen SKU plus Charge oder einer exakten Seriennummer bitten; Ergebnisse sind auf deine sichtbaren Lager begrenzt. Umlagerungen erscheinen nur, wenn beide Lager sichtbar sind. Die Ansicht liefert operative Nachweise; sie sperrt keine Rückrufware und benachrichtigt keine Kunden. Bewegungs- und Kapazitätsberichte exportieren die passenden Zeilen als CSV. Bitte Squirrel Brain auch um eine aggregierte Bewegungsübersicht für heute, gestern, die letzten 7 oder 30 Tage, den aktuellen Monat bis heute, den Vormonat oder einen expliziten UTC-Zeitraum; Ergebnisse sind auf sichtbare Lager begrenzt.' },
    denied: { en: 'Sign in with an account that has inventory view access.', de: 'Melde dich mit einem Konto an, das Bestands-Leserechte hat.' },
  },
  {
    id:'shared-device-logout', permission:'stock.read',
    keywords:['sign out','log out','logout','shared device','offline storage','unsent tasks','abmelden','abmeldung','gemeinsames gerät','offline-speicher','ungesendete vorgänge'],
    title:{en:'Sign out on a shared device',de:'Auf einem gemeinsam genutzten Gerät abmelden'},
    audience:{en:'Anyone signed in. The server must be reachable.',de:'Alle angemeldeten Personen. Der Server muss erreichbar sein.'},
    instruction:{
      en:'Reconnect and check the queue in every tab. Sync unsent work first. Choose Sign out at the bottom of the navigation menu. Cancel to keep pending tasks. If local cleanup fails, you can still end the server session. Wait for confirmation and keep the device private. Restore storage access and sign in again to finish cleanup, which deletes unsent tasks. If cleanup could not be scheduled, clear site data before reuse. This also discards unsent work.',
      de:'Verbinde dich wieder und prüfe die Warteschlange in allen Tabs. Synchronisiere offene Vorgänge zuerst. Wähle unten im Menü Abmelden. Mit Abbrechen bleiben ausstehende Vorgänge erhalten. Scheitert die lokale Bereinigung, kannst du trotzdem die Serversitzung beenden. Warte auf die Bestätigung und gib das Gerät noch nicht weiter. Behebe das Speicherproblem und melde dich erneut an. Die Bereinigung löscht ungesendete Vorgänge. Konnte sie nicht vorgemerkt werden, lösche vor der nächsten Nutzung die Websitedaten. Auch dabei gehen ungesendete Vorgänge verloren.',
    },
    denied:{en:'Keep the device private and ask an administrator to revoke the session.',de:'Gib das Gerät nicht weiter und bitte einen Admin, die Sitzung zu widerrufen.'},
  },
  {
    id: 'offline', permission: 'stock.read',
    keywords: ['offline', 'no internet', 'sync', 'queue', 'server unavailable', 'putaway', 'put away', 'putaway task', 'einlagern', 'einlagerung', 'ohne internet', 'synchronisieren', 'warteschlange', 'nicht erreichbar'],
    title: { en: 'Work while offline', de: 'Offline weiterarbeiten' },
    audience: { en: 'Offline commands are limited to cached data and tasks assigned or accessible to the signed-in user.', de: 'Offline-Befehle sind auf Cache-Daten sowie dem Nutzer zugewiesene oder zugängliche Aufgaben begrenzt.' },
    instruction: { en: 'When the server is unavailable, the PWA can show cached inventory and queue cycle counts, assigned picks, receipts for cached open purchase-order lines, and putaway for cached open tasks in editable warehouses. Putaway can be split into multiple partial moves; scan the exact source and destination and select only the serials being moved. Queued work is not complete until the server confirms it. Sync from the queue when connected again; conflicts stay visible for review.', de: 'Wenn der Server nicht erreichbar ist, zeigt die PWA zwischengespeicherten Bestand und kann Inventuren, zugewiesene Kommissionierungen, Wareneingänge für offene Bestellpositionen sowie Einlagerungen für offene Aufgaben in bearbeitbaren Lagern vormerken. Einlagerungen können in mehrere Teilmengen aufgeteilt werden; Quell- und Zielplatz müssen exakt gescannt und nur die bewegten Seriennummern gewählt werden. Vorgemerkte Arbeit gilt erst als abgeschlossen, wenn der Server sie bestätigt. Nach Wiederverbindung synchronisiert die Warteschlange; Konflikte bleiben zur Prüfung sichtbar.' },
    denied: { en: 'Sign in online first and make sure the required inventory or task data is available in this device cache.', de: 'Melde dich zuerst online an und stelle sicher, dass die benötigten Bestands- oder Auftragsdaten auf diesem Gerät zwischengespeichert sind.' },
  },
  {
    id: 'module-starter', permission: 'module.manage',
    keywords: ['module template', 'create a module', 'build a module', 'custom module', 'module starter', 'modulvorlage', 'modul erstellen', 'modul anlegen', 'eigenes modul'],
    title: { en: 'Create a dashboard module', de: 'Eigenes Dashboard-Modul erstellen' },
    audience: { en: 'Requires access to the project files. An administrator activates the module.', de: 'Du brauchst Zugriff auf die Projektdateien. Ein Admin aktiviert das Modul.' },
    instruction: { en: 'In the project root, run pnpm module:create --module-id acme.inventory.orders --name Orders --metric openOrderCount and then pnpm module:test modules/acme.inventory.orders. Restart the API, enable the card in Module Library and add it to the dashboard in Studio.', de: 'Im Projektordner zuerst pnpm module:create --module-id acme.inventory.orders --name Orders --metric openOrderCount ausführen, danach pnpm module:test modules/acme.inventory.orders. API neu starten, die Karte in der Modulbibliothek aktivieren und im Studio zum Dashboard hinzufügen.' },
    denied: { en: 'Ask an administrator to install and activate the module.', de: 'Bitte einen Admin, das Modul zu installieren und zu aktivieren.' },
  },
  {
    id: 'workflows', permission: 'workflow.manage',
    keywords: ['workflow', 'workflows', 'automation', 'automate', 'schedule', 'approval flow', 'automatisierung', 'ablauf', 'zeitplan', 'freigabeprozess'],
    title: { en: 'Create or review a workflow', de: 'Workflow anlegen oder prüfen' },
    audience: { en: 'Only administrators can create or edit workflows in the current local profile.', de: 'Im aktuellen lokalen Profil können nur Admins Workflows anlegen oder bearbeiten.' },
    instruction: { en: 'Open Workflows and choose New workflow. Choose an event template such as Product created, a custom event or a schedule. Load example replaces edited preview data. Use + on a connection to insert a condition, approval, email draft or notification. For a local draft, enter one recipient and use {{sku}} in the subject or message for a product event. Optionally add Squirrel Brain after the draft. Request a local rewrite in the drafts list and compare the wording before accepting or discarding it. Add Request delivery last if needed. An admin must check and confirm the rendered draft. Delivery requires a configured relay. Select a node to edit its fields. Drag it to another connection or use the arrows below. Run the preview and check the order before saving. To remove a saved workflow, select it and confirm Archive workflow. Pending approvals remain.', de: 'Links „Workflows“ öffnen und „Neuer Workflow“ wählen. Eine Vorlage wie „Artikel erstellt“, ein eigenes Ereignis oder einen Zeitplan wählen. „Beispiel laden“ ersetzt bearbeitete Vorschaudaten. Mit + auf einer Verbindung eine Bedingung, Freigabe, einen E-Mail-Entwurf oder eine Mitteilung einfügen. Für einen lokalen Entwurf einen Empfänger eintragen und bei Artikelereignissen {{sku}} im Betreff oder Text verwenden. Optional nach dem Entwurf „Squirrel Brain“ einfügen. In der Entwurfsliste eine lokale Umformulierung anfordern, vergleichen und übernehmen oder verwerfen. Für den Versand zuletzt „Versand anfordern“ einfügen. Ein Admin muss den fertigen Entwurf prüfen und bestätigen. Dafür muss ein Maildienst eingerichtet sein. Knoten zum Bearbeiten auswählen. Zum Verschieben auf eine andere Verbindung ziehen oder die Pfeile unten verwenden. Reihenfolge vor dem Speichern in der Vorschau prüfen. Zum Entfernen gespeicherten Workflow auswählen und „Workflow archivieren“ bestätigen. Offene Freigaben bleiben erhalten.' },
    denied: { en: 'Ask an administrator to create or edit workflows.', de: 'Bitte einen Admin, den Workflow anzulegen oder zu bearbeiten.' },
  },
];

function normalizeHelpQuery(value: string): string {
  return value.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
}

export function searchSquirrelHelp(query: string, limit = 3): BrainHelpGuide[] {
  const normalizedQuery = normalizeHelpQuery(query);
  if (!normalizedQuery) return [];
  const maximum = Math.max(1, Math.min(3, Math.floor(limit)));
  const padded = ' ' + normalizedQuery + ' ';
  return squirrelHelpGuides.map((guide) => {
    // Keep compound matches, but rank complete terms above fragments such as "count" in "accounting".
    const matches = guide.keywords.map(normalizeHelpQuery).filter(term => normalizedQuery.includes(term));
    const exact = matches.filter(term => padded.includes(' ' + term + ' '));
    return { guide, score: matches.length, whole: exact.length, longest: Math.max(0, ...exact.map(term => term.length)) };
  }).filter((match) => match.score > 0)
    .sort((left, right) => right.whole - left.whole || right.longest - left.longest
      || right.score - left.score || left.guide.id.localeCompare(right.guide.id))
    .slice(0, maximum).map((match) => match.guide);
}
