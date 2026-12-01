import { ERROR_CODES, SUPPORTED_LOCALES } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { NAMESPACES, resources } from './index.ts';

function keys(obj: unknown, prefix = ''): string[] {
  if (typeof obj !== 'object' || obj === null) return [prefix];
  return Object.entries(obj).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

/** Plural forms differ per language (en: one/other, ru: one/few/many/other), so compare base keys. */
const baseKeys = (obj: unknown) =>
  [...new Set(keys(obj).map((k) => k.replace(/_(zero|one|two|few|many|other)$/, '')))].sort();

describe('locales', () => {
  it('has resources for every supported locale', () => {
    expect(Object.keys(resources).sort()).toEqual([...SUPPORTED_LOCALES].sort());
  });

  for (const ns of NAMESPACES) {
    it(`namespace "${ns}" has identical keys in all locales`, () => {
      const [base, ...rest] = SUPPORTED_LOCALES.map((l) => baseKeys(resources[l][ns]));
      for (const other of rest) expect(other).toEqual(base);
    });
  }

  it('translates every API error code', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const translated = Object.keys(resources[locale].errors);
      for (const code of ERROR_CODES) expect(translated, `${locale}: ${code}`).toContain(code);
    }
  });
});
