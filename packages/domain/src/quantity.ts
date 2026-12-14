export class DomainError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(code: string, message: string, statusCode = 400) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

const MAX_QUANTITY_MILLI = 9_000_000_000_000;

export function parseQuantity(value: unknown, { allowZero = false }: { allowZero?: boolean } = {}): number {
  if (typeof value !== 'string' || value.length > 32 || !/^(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(value)) {
    throw new DomainError('INVALID_QUANTITY', 'Enter a quantity with up to three decimal places.');
  }

  const [whole = '0', fraction = ''] = value.split('.');
  const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
  if (!Number.isSafeInteger(milli) || milli > MAX_QUANTITY_MILLI || (!allowZero && milli === 0)) {
    throw new DomainError('INVALID_QUANTITY', 'Quantity must be within the supported positive range.');
  }
  return milli;
}

export function formatQuantity(milli: number): string {
  if (!Number.isSafeInteger(milli)) throw new DomainError('INVALID_QUANTITY', 'Stored quantity is invalid.', 500);
  const sign = milli < 0 ? '-' : '';
  const absolute = Math.abs(milli);
  const whole = Math.floor(absolute / 1000);
  const fraction = String(absolute % 1000).padStart(3, '0').replace(/0+$/, '');
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}
