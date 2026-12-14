import { DomainError } from '@squirrel/domain';

export type TaxProfile = { jurisdiction: string; source: string; version: string };

export const taxProfileSchema = {
  type: 'object', additionalProperties: false, required: ['jurisdiction', 'source', 'version'],
  properties: {
    jurisdiction: { type: 'string', minLength: 1, maxLength: 48 },
    source: { type: 'string', minLength: 1, maxLength: 160 },
    version: { type: 'string', minLength: 1, maxLength: 48 },
  },
} as const;

export function readTaxProfile(raw: unknown): TaxProfile | null {
  return raw == null ? null : JSON.parse(String(raw)) as TaxProfile;
}

export function configuredTaxProfile(input: TaxProfile | null | undefined, rate: number | null,
  previous?: { raw: unknown; rate: number | null }): string | null {
  const prior = readTaxProfile(previous?.raw);
  if (input === null || (input === undefined && rate === null)) return null;
  const profile = input ?? prior;
  if (!profile) return null;
  if (rate === null) throw new DomainError('TAX_PROFILE_WITHOUT_RATE', 'Set a price and rate for this profile.', 400);
  const field = (value: string, limit: number) => {
    if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value))
      throw new DomainError('INVALID_TAX_PROFILE', 'Enter a jurisdiction, source and rule version.', 400);
    return value.trim();
  };
  const clean = { jurisdiction: field(profile.jurisdiction, 48), source: field(profile.source, 160), version: field(profile.version, 48) };
  if (prior && clean.jurisdiction === prior.jurisdiction && clean.version === prior.version
      && (previous?.rate !== rate || clean.source !== prior.source)) {
    throw new DomainError('TAX_PROFILE_VERSION_REQUIRED', 'Change the rule version when changing its source or rate.', 400);
  }
  return JSON.stringify(clean);
}
