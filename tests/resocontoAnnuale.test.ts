import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { confrontoAnni, costruisciResoconto, fogliResoconto, nottiNelMese, tassaPrenotazione, type RigaResoconto } from '../src/lib/resocontoAnnuale';

const r = (o: Partial<RigaResoconto> = {}): RigaResoconto => ({
  checkin: '2026-03-10', checkout: '2026-03-13', canale: 'Diretto', alloggio: 'A', ospiti: 2, lordo: 300, impostaImporto: 2, impostaMaxNotti: null, ...o,
});

describe('resoconto annuale', () => {
  it('tassa: notti (max dell\'alloggio) × ospiti × importo', () => {
    expect(tassaPrenotazione(r())).toBe(12);
    expect(tassaPrenotazione(r({ impostaMaxNotti: 2 }))).toBe(8);
    expect(tassaPrenotazione(r({ impostaImporto: 0 }))).toBe(0);
  });
  it('notti a cavallo di due mesi', () => {
    const x = { checkin: '2026-03-30', checkout: '2026-04-03' };
    expect(nottiNelMese(x, 2026, 3)).toBe(2);
    expect(nottiNelMese(x, 2026, 4)).toBe(2);
    expect(nottiNelMese(x, 2026, 5)).toBe(0);
    expect(nottiNelMese({ checkin: '2026-12-30', checkout: '2027-01-02' }, 2026, 12)).toBe(2);
  });
  it('totali = somma dei mesi; incassi per canale e tassa per alloggio', () => {
    const c = costruisciResoconto(2026, [r(), r({ checkin: '2026-04-01', checkout: '2026-04-02', canale: 'Airbnb', alloggio: 'B', lordo: 100, ospiti: 1 })], 2);
    expect(c.totali).toMatchObject({ prenotazioni: 2, lordo: 400, tassa: 14, nottiOccupate: 4 });
    expect(c.mesi[2]).toMatchObject({ prenotazioni: 1, lordo: 300, tassa: 12, nottiOccupate: 3 });
    expect(c.perCanale).toEqual([{ canale: 'Airbnb', prenotazioni: 1, lordo: 100, netto: 0 }, { canale: 'Diretto', prenotazioni: 1, lordo: 300, netto: 0 }]);
    expect(c.tassaPerAlloggio.find((x) => x.alloggio === 'A')).toMatchObject({ totale: 12 });
    expect(c.mesi[2].occupazione).toBe(Math.round((3 / (2 * 31)) * 1000) / 10);
  });
  it('una prenotazione con check-in l\'anno prima porta la quota delle notti di gennaio (26/12/2026: proporzionale alle notti)', () => {
    // 30/12 → 03/01: 4 notti, 2 nel 2025 e 2 nel 2026; la pulizia (20) è del check-out, cioè del 2026
    const c = costruisciResoconto(2026, [r({ checkin: '2025-12-30', checkout: '2026-01-03', lordo: 500, commissione: 100, pulizia: 20, netto: 380 })], 1);
    expect(c.totali.lordo).toBe(250);
    expect(c.mesi[0].nottiOccupate).toBe(2);
    expect(c.mesi[0].prenotazioni).toBe(0); // il numero di prenotazioni resta nel mese del check-in
    expect(c.trattenute).toMatchObject({ commissione: 50, pulizia: 20 });
    expect(c.totali.netto).toBe(180); // metà di (380 + 20) = 200, meno la pulizia 20
  });
  it('soggiorno a cavallo tra due mesi: incassi divisi per notti, pulizia nel mese del check-out, somma = totale', () => {
    // 29/03 → 03/04: 5 notti, 3 a marzo e 2 ad aprile
    const c = costruisciResoconto(2026, [r({ checkin: '2026-03-29', checkout: '2026-04-03', lordo: 500, commissione: 75, cedolare: 90, pulizia: 20, netto: 315 })], 1);
    expect(c.mesi[2]).toMatchObject({ prenotazioni: 1, lordo: 300, netto: 201, nottiOccupate: 3 });
    expect(c.mesi[3]).toMatchObject({ prenotazioni: 0, lordo: 200, netto: 114, nottiOccupate: 2 });
    expect(c.totali).toMatchObject({ lordo: 500, netto: 315 });
    expect(c.trattenute).toMatchObject({ commissione: 75, cedolare: 90, pulizia: 20 });
    expect(c.perCanale[0]).toMatchObject({ prenotazioni: 1, lordo: 500, netto: 315 });
  });
  it('netto: sommato per mese, anno e canale', () => {
    const c = costruisciResoconto(2026, [r({ netto: 210.5 }), r({ checkin: '2026-04-01', checkout: '2026-04-02', lordo: 100, netto: 70.25 })], 1);
    expect(c.mesi[2].netto).toBe(210.5);
    expect(c.totali.netto).toBe(280.75);
    expect(c.perCanale[0].netto).toBe(280.75);
  });
  it('confronto e fogli', () => {
    const a = costruisciResoconto(2026, [r({ lordo: 300 })], 1), b = costruisciResoconto(2025, [r({ checkin: '2025-03-10', checkout: '2025-03-13', lordo: 200 })], 1);
    expect(confrontoAnni(a, b).lordo).toEqual({ corrente: 300, precedente: 200, differenza: 100, percentuale: 50 });
    expect(confrontoAnni(a, costruisciResoconto(2025, [], 1)).lordo.percentuale).toBeNull();
    const fogli = fogliResoconto(a, b);
    expect(fogli.map((f) => f.nome)).toEqual(['Mesi', 'Per canale', 'Per regime fiscale', 'Tassa per alloggio', 'Confronto']);
    expect(fogli[0].righe).toHaveLength(13);
  });
});

function urlDb(): string | null {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try { return fs.readFileSync(path.resolve(__dirname, '../.env.local'), 'utf8').split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))?.slice(13).replace(/^"|"$/g, '') ?? null; } catch { return null; }
}
const url = urlDb();
if (url) process.env.DATABASE_URL = url;

describe.skipIf(!(process.env.RUN_DB_TESTS === '1' && url))('resoconto annuale = Dashboard (sola lettura, dati veri)', () => {
  it('lordo, tassa e occupazione di ogni mese coincidono con la Dashboard', async () => {
    const { leggiResoconto } = await import('../src/lib/db/resocontoAnnuale');
    const { riepilogoDashboard } = await import('../src/lib/db/dashboard');
    const res = await leggiResoconto(2026, 'tutti');
    for (const mese of [1, 6, 9, 11]) {
      const dash = await riepilogoDashboard(2026, mese, null, 'tutti');
      const m = res.mesi[mese - 1];
      expect(m.lordo).toBeCloseTo(dash.totali.lordo, 2);
      expect(m.tassa).toBeCloseTo(dash.totali.tassaRiscossa, 2);
      expect(m.prenotazioni).toBe(dash.totali.prenotazioni);
      expect(m.nottiOccupate).toBe(dash.totali.nottiOccupate);
      expect(m.occupazione).toBe(dash.totali.occupazione);
    }
  }, 120_000);
});

describe('penale', () => {
  it('entra in lordo e netto, non in prenotazioni, notti e tassa', () => {
    const c = costruisciResoconto(2026, [r({ netto: 200 }), r({ checkin: '2026-03-20', checkout: '2026-03-22', lordo: 50, netto: 50, penale: true })], 1);
    expect(c.totali).toMatchObject({ prenotazioni: 1, lordo: 350, netto: 250, tassa: 12, nottiOccupate: 3 });
    expect(c.perCanale).toEqual([{ canale: 'Diretto', prenotazioni: 1, lordo: 350, netto: 250 }]);
  });
});
