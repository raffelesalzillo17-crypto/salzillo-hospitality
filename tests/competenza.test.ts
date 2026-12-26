import { describe, expect, it } from 'vitest';
import { importiNelPeriodo, nottiNelPeriodo, periodoMese, pulizieNelPeriodo, quotaProporzionale, toccaIlPeriodo } from '../src/lib/competenza';

// 29/01 → 03/02: 5 notti, 3 a gennaio (29, 30, 31) e 2 a febbraio (1, 2)
const s = { checkin: '2027-01-29', checkout: '2027-02-03' };
const [gDa, gA] = periodoMese(2027, 1);
const [fDa, fA] = periodoMese(2027, 2);

describe('competenza: soggiorno a cavallo di due mesi', () => {
  it('conta le notti di ciascun mese', () => {
    expect(nottiNelPeriodo(s, gDa, gA)).toBe(3);
    expect(nottiNelPeriodo(s, fDa, fA)).toBe(3 - 1);
  });
  it('divide in proporzione alle notti: 3/5 e 2/5', () => {
    expect(quotaProporzionale(500, s, gDa, gA)).toBe(300);
    expect(quotaProporzionale(500, s, fDa, fA)).toBe(200);
  });
  it('la somma dei mesi dà esattamente il totale, senza centesimi persi', () => {
    for (const tot of [100.01, 333.33, 99.99, 0.07, 1234.56]) {
      expect(Math.round((quotaProporzionale(tot, s, gDa, gA) + quotaProporzionale(tot, s, fDa, fA)) * 100)).toBe(Math.round(tot * 100));
    }
  });
  it('un soggiorno dentro un solo mese resta tutto lì', () => {
    const d = { checkin: '2027-03-10', checkout: '2027-03-14' };
    const [mDa, mA] = periodoMese(2027, 3);
    expect(quotaProporzionale(400, d, mDa, mA)).toBe(400);
    expect(quotaProporzionale(400, d, ...periodoMese(2027, 4))).toBe(0);
  });
  it('la pulizia va tutta nel mese del check-out', () => {
    expect(pulizieNelPeriodo(20, s, gDa, gA)).toBe(0);
    expect(pulizieNelPeriodo(20, s, fDa, fA)).toBe(20);
  });
  it('le notti di dicembre-gennaio si dividono tra gli anni', () => {
    const c = { checkin: '2026-12-30', checkout: '2027-01-02' };
    expect(quotaProporzionale(300, c, ...periodoMese(2026, 12))).toBe(200);
    expect(quotaProporzionale(300, c, ...periodoMese(2027, 1))).toBe(100);
  });
  it('0 notti: tutto nel mese del check-in', () => {
    const z = { checkin: '2027-05-31', checkout: '2027-05-31' };
    expect(quotaProporzionale(50, z, ...periodoMese(2027, 5))).toBe(50);
    expect(quotaProporzionale(50, z, ...periodoMese(2027, 6))).toBe(0);
  });
});

describe('competenza: importi di una prenotazione', () => {
  // lordo 500, commissione 75, cedolare 90, pulizia 20, fee 0 → utile = netto = 315
  const i = { lordo: 500, commissione: 75, cedolare: 90, feeGestione: 0, costoPulizia: 20, utile: 315, nettoProprietario: 315 };
  const gen = importiNelPeriodo(s, i, gDa, gA), feb = importiNelPeriodo(s, i, fDa, fA);
  it('gennaio: 3/5 degli importi, nessuna pulizia', () => {
    expect(gen).toMatchObject({ lordo: 300, commissione: 45, cedolare: 54, costoPulizia: 0 });
    expect(gen.nettoProprietario).toBe(201); // 3/5 di (315 + 20) = 201, senza pulizia
  });
  it('febbraio: 2/5 degli importi e tutta la pulizia', () => {
    expect(feb).toMatchObject({ lordo: 200, commissione: 30, cedolare: 36, costoPulizia: 20 });
    expect(feb.nettoProprietario).toBe(114); // 2/5 di 335 = 134, meno 20 di pulizia
  });
  it('la somma dei due mesi coincide con la prenotazione intera', () => {
    expect(gen.lordo + feb.lordo).toBe(500);
    expect(gen.nettoProprietario + feb.nettoProprietario).toBe(315);
    expect(gen.utile + feb.utile).toBe(315);
    expect(gen.costoPulizia + feb.costoPulizia).toBe(20);
  });
  it('una prenotazione normale resta identica', () => {
    const d = { checkin: '2027-03-10', checkout: '2027-03-14' };
    expect(importiNelPeriodo(d, i, ...periodoMese(2027, 3))).toEqual(i);
  });
});

describe('competenza: quali prenotazioni toccano il mese', () => {
  it('check-out il primo del mese: tocca il mese (pulizia) anche con 0 notti dentro', () => {
    const t = { checkin: '2027-01-30', checkout: '2027-02-01' };
    expect(nottiNelPeriodo(t, fDa, fA)).toBe(0);
    expect(toccaIlPeriodo(t, fDa, fA)).toBe(true);
    expect(pulizieNelPeriodo(20, t, fDa, fA)).toBe(20);
  });
  it('un soggiorno finito il mese prima non tocca', () => {
    expect(toccaIlPeriodo({ checkin: '2027-01-10', checkout: '2027-01-15' }, fDa, fA)).toBe(false);
  });
});
