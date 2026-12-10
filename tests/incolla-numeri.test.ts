import { describe, expect, it } from 'vitest';
import { leggiImporto, notti, nottiTesto } from '../src/app/nuovo/utilita';
import { validaTelefono } from '../src/lib/ospitiQualita';

// Numeri incollati nei preventivi (10/12/2026): importi all'italiana o all'inglese e telefoni copiati da WhatsApp.
describe('leggiImporto', () => {
  it.each([
    ['120', '120'], ['120,50', '120.5'], ['120.50', '120.5'], ['1.471,00 €', '1471'], ['€ 1,471.00', '1471'],
    ['1.471', '1471'], ['1 471,5', '1471.5'], ['  85 ', '85'], ['80,', '80'], ['', ''], ['abc', ''],
  ])('%s → %s', (dentro, fuori) => expect(leggiImporto(dentro)).toBe(fuori));
});

describe('notti', () => {
  it('conta le notti', () => { expect(notti('2026-12-10', '2026-12-13')).toBe(3); expect(nottiTesto(1)).toBe('1 notte'); expect(notti('', '2026-12-13')).toBe(0); });
});

describe('telefono incollato', () => {
  it('toglie i caratteri invisibili di WhatsApp', () => {
    expect(validaTelefono('‪+39 333 123 4567‬')).toEqual({ ok: true, valore: '+393331234567' });
    expect(validaTelefono('333 123‑4567')).toEqual({ ok: true, valore: '+393331234567' });
  });
});
