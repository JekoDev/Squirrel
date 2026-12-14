/** Explicit guide lookups bypass model selection and never authorize a proposal. */
export function helpQuestion(message:string):string|null {
  const match=message.trim().match(/^(?:hilfe(?:\s+zu)?|help(?:\s+with)?|wo (?:kann ich|finde ich|klicke ich)|wie (?:kann ich|lege ich|erstelle ich|ändere ich|aendere ich|funktioniert)|how (?:do i|can i|to)|where (?:do i|can i))[\s:–-]+([^\s:–-].*)$/iu);
  return match?.[1]?.trim().slice(0,100) || null;
}
