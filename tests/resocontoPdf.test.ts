import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { costruisciResoconto, fogliResoconto, type RigaResoconto } from '../src/lib/resocontoAnnuale';
import { cellaResoconto, pdfResoconto } from '../src/lib/resocontoPdf';

const r = (o: Partial<RigaResoconto> = {}): RigaResoconto => ({
  checkin: '2026-03-10', checkout: '2026-03-13', canale: 'Diretto', alloggio: 'Alloggio 🌷', ospiti: 2, lordo: 12345.6, netto: 9876.5, impostaImporto: 2, impostaMaxNotti: null, ...o,
});

describe('PDF del resoconto', () => {
  const fogli = fogliResoconto(costruisciResoconto(2026, [r()], 1), costruisciResoconto(2025, [], 1));
  it('formatta importi, conteggi e variazioni mancanti', () => {
    const [mesi, , , , conf] = fogli;
    expect(cellaResoconto(mesi.nome, mesi.intestazioni, mesi.righe[2], 3)).toBe('9.876,50 €');
    expect(cellaResoconto(mesi.nome, mesi.intestazioni, mesi.righe[2], 1)).toBe('1');
    expect(cellaResoconto(conf.nome, conf.intestazioni, conf.righe[0], 4)).toBe('—');
  });
  it('genera un PDF anche con un nome che Helvetica non sa scrivere', async () => {
    const b = await pdfResoconto(2026, fogli);
    expect(Buffer.from(b.slice(0, 4)).toString()).toBe('%PDF');
    if (process.env.PDF_USCITA) fs.writeFileSync(process.env.PDF_USCITA, b);
  });
});
