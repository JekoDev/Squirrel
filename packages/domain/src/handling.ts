// Append only. Existing bit positions are persisted by both databases.
export const handlingCodes = ['fragile', 'corrosive', 'radioactive'] as const;
export type HandlingCode = typeof handlingCodes[number];
export type Handling = { markers: HandlingCode[]; markerVersion: number };
export type MarkerUpdate = Handling & { lotId?: string };

export function handlingFor(row:Record<string,unknown>):Handling {
  const flags=Number(row.handling_flags ?? 0);
  const markerVersion=Number(row.handling_version ?? 1);
  if (!Number.isSafeInteger(flags) || flags<0 || flags>=2**handlingCodes.length ||
      !Number.isSafeInteger(markerVersion) || markerVersion<1) throw Error('Invalid stored handling data');
  return {markers:handlingCodes.filter((_,index)=>flags & (1<<index)), markerVersion};
}

export function markerFlags(markers:HandlingCode[]) {
  if (!Array.isArray(markers) || markers.some(code=>!handlingCodes.includes(code)) ||
    new Set(markers).size!==markers.length) throw Error('Invalid handling markers');
  return markers.reduce((mask,code)=>mask | (1<<handlingCodes.indexOf(code)),0);
}
