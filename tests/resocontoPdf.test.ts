import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { costruisciResoconto, type RigaResoconto } from '../src/lib/resocontoAnnuale';
import { euro, pdfResoconto } from '../src/lib/resocontoPdf';

const r = (mese: number, o: Partial<RigaResoconto> = {}): RigaResoconto => ({
  checkin: `2026-${String(mese).padStart(2, '0')}-10`, checkout: `2026-${String(mese).padStart(2, '0')}-13`, canale: 'Booking', alloggio: 'A', immobile: 'Via di Prova 1 🌷', ospiti: 2,
  lordo: 300, commissione: 54, cedolare: 63, pulizia: 10, gestione: 0, netto: 173, impostaImporto: 2, impostaMaxNotti: null, ...o,
});

describe('PDF del resoconto', () => {
  const c = costruisciResoconto(2026, [r(3), r(4, { canale: 'Diretto', commissione: 0, netto: 227 }), r(8)], 2);
  const p = costruisciResoconto(2025, [r(3, { checkin: '2025-03-10', checkout: '2025-03-12', lordo: 200, netto: 120 })], 2);
  it('le trattenute portano dal lordo al netto', () => {
    const t = c.trattenute;
    expect(c.totali.lordo - t.commissione - t.cedolare - t.pulizia - t.gestione).toBeCloseTo(c.totali.netto, 2);
    expect(euro(12345.6)).toBe('12.345,60 €');
  });
  it('genera un PDF anche con caratteri che Helvetica non ha', async () => {
    const b = await pdfResoconto(c, p, new Date('2026-12-16T12:00:00Z'));
    expect(Buffer.from(b.slice(0, 4)).toString()).toBe('%PDF');
    if (process.env.PDF_USCITA) fs.writeFileSync(process.env.PDF_USCITA, b);
  });
});
