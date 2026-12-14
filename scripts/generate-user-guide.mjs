import { writeFile } from 'node:fs/promises';
import { squirrelHelpGuides } from '../packages/brain/src/help.ts';

const lines = [
  '# Squirrel user guide',
  '',
  'Select the question mark in the top bar to search help without a model. Expand a topic and choose **Open page**. Restricted topics explain who can help. Queries stay in your browser.',
  '',
  'Über das Fragezeichen oben kannst du ohne KI suchen. Öffne ein Thema und wähle **Seite öffnen**. Bei fehlenden Rechten erfährst du, wer dir helfen kann. Die Suche bleibt im Browser.',
  '',
  'This guide is generated from the same curated articles used by Squirrel Brain’s `help.search` tool. Brain returns matching instructions in the selected UI language and includes access requirements. The help tool is read-only; it does not create or change records.',
  '',
  'Diese Anleitung wird aus denselben redaktionell gepflegten Artikeln wie Squirrel Brains Tool `help.search` erzeugt. Brain gibt passende Anleitungen in der gewählten UI-Sprache zurück und nennt die Zugriffsanforderungen. Das Hilfetool ist schreibgeschützt und legt keine Datensätze an oder ändert sie.',
  '',
  'Try **Help: How do I add a user?** in Brain. The Squirrel server answers recognized help questions directly, even without a configured model.',
  '',
  'Frag Brain zum Beispiel **Wo kann ich einen Nutzer hinzufügen?**. Mit **Hilfe:** kannst du die Suche gezielt starten. Erkannte Hilfefragen beantwortet der Squirrel-Server auch ohne konfiguriertes Modell.',
  '',
  'Regenerate this file after changing the help catalog with `pnpm docs:guide`.',
  '',
];

for (const guide of squirrelHelpGuides) {
  lines.push(`## ${guide.title.en} / ${guide.title.de}`, '');
  lines.push(`**Access / Zugriff:** ${guide.audience.en} ${guide.audience.de}`, '');
  lines.push(`**English:** ${guide.instruction.en}`, '');
  lines.push(`**Deutsch:** ${guide.instruction.de}`, '');
  lines.push(`**If access is denied / Bei fehlendem Zugriff:** ${guide.denied.en} ${guide.denied.de}`, '');
}

await writeFile(new URL('../docs/user-guide.md', import.meta.url), `${lines.join('\n')}\n`, 'utf8');
