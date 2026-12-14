const code39Patterns: Record<string, string> = {
  '0': 'NNNWWNWNN',
  '1': 'WNNWNNNNW',
  '2': 'NNWWNNNNW',
  '3': 'WNWWNNNNN',
  '4': 'NNNWWNNNW',
  '5': 'WNNWWNNNN',
  '6': 'NNWWWNNNN',
  '7': 'NNNWNNWNW',
  '8': 'WNNWNNWNN',
  '9': 'NNWWNNWNN',
  A: 'WNNNNWNNW',
  B: 'NNWNNWNNW',
  C: 'WNWNNWNNN',
  D: 'NNNNWWNNW',
  E: 'WNNNWWNNN',
  F: 'NNWNWWNNN',
  Q: 'NNNNNNWWW',
  S: 'NNWNNNWWN',
  '-': 'NWNNNNWNW',
  '*': 'NWNNWNWNN',
};

export const INTERNAL_BARCODE_PATTERN = /^SQ-[0-9A-F]{16}$/;

export function generateInternalBarcode(existing: readonly (string | null | undefined)[] = []): string {
  if (!globalThis.crypto?.getRandomValues) throw new Error('Secure random number generation is unavailable.');
  const taken = new Set(existing.filter((value): value is string => Boolean(value)));
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(8));
    const code = `SQ-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
    if (!taken.has(code)) return code;
  }
  throw new Error('Could not generate a unique internal barcode. Try again.');
}

function barcodeGeometry(value: string) {
  if (!INTERNAL_BARCODE_PATTERN.test(value)) return null;
  const symbols = `*${value}*`;
  const rectangles: Array<{ x: number; width: number }> = [];
  let x = 10;
  for (const [characterIndex, character] of Array.from(symbols).entries()) {
    const pattern = code39Patterns[character];
    if (!pattern) return null;
    for (const [elementIndex, width] of Array.from(pattern).entries()) {
      const elementWidth = width === 'W' ? 2 : 1;
      if (elementIndex % 2 === 0) rectangles.push({ x, width: elementWidth });
      x += elementWidth;
    }
    if (characterIndex < symbols.length - 1) x += 1;
  }
  return { viewWidth: x + 10, rectangles };
}

export function downloadInternalBarcodeSvg(value: string): void {
  const geometry = barcodeGeometry(value);
  if (!geometry) return;
  const bars = geometry.rectangles.map((bar) => `<rect x="${bar.x}" y="4" width="${bar.width}" height="42" fill="#111"/>`).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="22mm" viewBox="0 0 ${geometry.viewWidth} 64"><rect x="0" y="0" width="${geometry.viewWidth}" height="64" fill="#fff"/>${bars}<text x="${geometry.viewWidth / 2}" y="59" text-anchor="middle" fill="#111" font-family="monospace" font-size="6">${value}</text></svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${value}.svg`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function InternalBarcodeSvg({ value, label }: { value: string; label: string }) {
  const geometry = barcodeGeometry(value);
  if (!geometry) return null;
  const { viewWidth, rectangles } = geometry;
  return <svg className="internal-barcode-svg" viewBox={`0 0 ${viewWidth} 64`} role="img" aria-label={`${label}: ${value}`} shapeRendering="crispEdges">
    <rect x="0" y="0" width={viewWidth} height="64" fill="#fff" />
    {rectangles.map((bar, index) => <rect key={index} x={bar.x} y="4" width={bar.width} height="42" fill="#111" />)}
    <text x={viewWidth / 2} y="59" textAnchor="middle" fill="#111" fontFamily="monospace" fontSize="6">{value}</text>
  </svg>;
}
