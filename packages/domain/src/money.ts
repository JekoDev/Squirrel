import { DomainError } from './quantity.ts';

const MAX_MINOR_UNITS = 9_000_000_000_000;

export function currencyMinorUnits(currencyCode: string): number {
  if (!/^[A-Z]{3}$/.test(currencyCode)) {
    throw new DomainError('INVALID_CURRENCY', 'Currency must be an uppercase ISO 4217 code.', 400);
  }
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currencyCode })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    throw new DomainError('INVALID_CURRENCY', 'Use a currency supported by this runtime.', 400);
  }
}

/** Parse a major-unit decimal string without binary floating-point arithmetic. */
export function parseMoneyMinor(value: string, currencyCode: string): number {
  const fractionDigits = currencyMinorUnits(currencyCode);
  const expression = fractionDigits === 0
    ? /^(?:0|[1-9][0-9]{0,11})$/
    : new RegExp(`^(?:0|[1-9][0-9]{0,11})(?:\\.[0-9]{1,${fractionDigits}})?$`);
  const normalized = value.trim();
  if (!expression.test(normalized)) {
    throw new DomainError('INVALID_MONEY_AMOUNT', `Enter a non-negative ${currencyCode} amount with at most ${fractionDigits} decimal places.`, 400);
  }
  const [whole = '0', fraction = ''] = normalized.split('.');
  const scale = 10n ** BigInt(fractionDigits);
  const minor = BigInt(whole) * scale + BigInt((fraction || '0').padEnd(fractionDigits, '0') || '0');
  if (minor > BigInt(MAX_MINOR_UNITS)) {
    throw new DomainError('MONEY_AMOUNT_TOO_LARGE', 'The amount exceeds the supported range.', 400);
  }
  return Number(minor);
}

/** Round non-negative per-unit minor amounts multiplied by thousandth quantities, half up. */
export function lineNetMinor(unitPriceMinor: number, quantityMilli: number): number {
  if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0
    || !Number.isSafeInteger(quantityMilli) || quantityMilli < 0) {
    throw new DomainError('INVALID_MONEY_CALCULATION', 'Price and quantity must be non-negative safe integers.', 400);
  }
  const result = (BigInt(unitPriceMinor) * BigInt(quantityMilli) + 500n) / 1000n;
  if (result > BigInt(MAX_MINOR_UNITS)) throw new DomainError('MONEY_AMOUNT_TOO_LARGE', 'The calculated amount exceeds the supported range.', 400);
  return Number(result);
}

/** Calculate a tax amount in basis points, rounded once per line, half up. */
export function taxMinor(netMinor: number, rateBasisPoints: number): number {
  if (!Number.isSafeInteger(netMinor) || netMinor < 0
    || !Number.isSafeInteger(rateBasisPoints) || rateBasisPoints < 0 || rateBasisPoints > 10_000) {
    throw new DomainError('INVALID_TAX_CALCULATION', 'Tax amount and rate must be non-negative safe integers; rates cannot exceed 100%.', 400);
  }
  const result = (BigInt(netMinor) * BigInt(rateBasisPoints) + 5_000n) / 10_000n;
  if (result > BigInt(MAX_MINOR_UNITS)) throw new DomainError('MONEY_AMOUNT_TOO_LARGE', 'The calculated amount exceeds the supported range.', 400);
  return Number(result);
}

export function salesMoney(minor: string, currency: string, locale: 'de' | 'en') {
  const format = new Intl.NumberFormat(locale === 'de' ? 'de-DE' : 'en-GB', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const scale = 10n ** BigInt(digits);
  const value = BigInt(minor);
  const abs = value < 0n ? -value : value;
  const whole = abs / scale;
  const signed = value >= 0n ? whole : whole === 0n ? -0 : -whole;
  return format.formatToParts(signed).map(part => part.type === 'fraction'
    ? String(abs % scale).padStart(digits, '0') : part.value).join('');
}
