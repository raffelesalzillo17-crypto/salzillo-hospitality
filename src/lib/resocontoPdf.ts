/** PDF del resoconto annuale: gli stessi fogli dell'Excel, in tabelle su A4 orizzontale. Puro: nessun database. */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import type { fogliResoconto } from './resocontoAnnuale';

type Foglio = ReturnType<typeof fogliResoconto>[number];

const L = 841.89, A = 595.28, M = 36;

const numero = (n: number, decimali: number) => n.toLocaleString('it-IT', { minimumFractionDigits: decimali, maximumFractionDigits: decimali, useGrouping: 'always' });

/** Testo di una cella: gli importi con due decimali (e € fuori dalla tabella della tassa, che ha 14 colonne). */
export function cellaResoconto(foglio: string, intestazioni: string[], riga: (string | number | null)[], i: number): string {
  const v = riga[i];
  if (v === null || v === undefined) return '—';
  if (typeof v !== 'number') return v;
  if (foglio === 'Tassa per alloggio') return numero(v, 2);
  if (foglio === 'Confronto') {
    if (intestazioni[i] === 'Variazione %' || riga[0] === 'Occupazione %') return numero(v, 1);
    return /lordo|netto|tassa/i.test(String(riga[0])) ? `${numero(v, 2)} €` : numero(v, 0);
  }
  if (/lordo|netto|tassa/i.test(intestazioni[i])) return `${numero(v, 2)} €`;
  return numero(v, /occupazione/i.test(intestazioni[i]) ? 1 : 0);
}

/** Helvetica scrive solo i caratteri WinAnsi: quelli che non ha diventano "?" invece di far fallire il PDF. */
function scrivibile(f: PDFFont, s: string): string {
  return [...s].map((c) => { try { f.encodeText(c); return c; } catch { return '?'; } }).join('');
}

export async function pdfResoconto(anno: number, fogli: Foglio[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.11, 0.11, 0.12), muted = rgb(0.43, 0.43, 0.45);
  let page = pdf.addPage([L, A]);
  let y = A - M;
  const nuovaPagina = () => { page = pdf.addPage([L, A]); y = A - M; };

  page.drawText(`Salzillo Hospitality — Resoconto annuale ${anno}`, { x: M, y: y - 14, size: 16, font: bold, color: ink });
  y -= 34;

  for (const f of fogli) {
    const n = f.intestazioni.length;
    const size = n > 11 ? 7 : 8.5;
    const prima = n > 11 ? 100 : 130;
    const larg = Math.min((L - 2 * M - prima) / (n - 1), 100);
    const xDestra = (i: number) => M + prima + i * larg; // bordo destro della colonna i (≥ 1)

    const scrivi = (testo: string, i: number, fnt: PDFFont, colore = ink) => {
      const max = (i === 0 ? prima : larg) - 4;
      let s = scrivibile(fnt, testo);
      while (s.length > 1 && fnt.widthOfTextAtSize(s, size) > max) s = s.slice(0, -1);
      page.drawText(s, { x: i === 0 ? M : xDestra(i) - fnt.widthOfTextAtSize(s, size), y, size, font: fnt, color: colore });
    };
    const testata = () => {
      // intestazioni su più righe quando non entrano nella colonna
      const righe = f.intestazioni.map((h, i) => {
        const max = (i === 0 ? prima : larg) - 4;
        const out: string[] = [];
        for (const parola of h.split(' ')) {
          const prova = out.length ? `${out[out.length - 1]} ${parola}` : parola;
          if (out.length && bold.widthOfTextAtSize(scrivibile(bold, prova), size) <= max) out[out.length - 1] = prova;
          else out.push(parola);
        }
        return out;
      });
      const alte = Math.max(...righe.map((r) => r.length));
      for (let k = 0; k < alte; k++) { righe.forEach((r, i) => { if (r[k]) scrivi(r[k], i, bold, muted); }); y -= size + 2; }
      page.drawLine({ start: { x: M, y: y + size - 1 }, end: { x: xDestra(n - 1), y: y + size - 1 }, thickness: 0.7, color: muted });
      y -= 6;
    };

    if (y < M + 110) nuovaPagina();
    page.drawText(f.nome, { x: M, y: y - 6, size: 12, font: bold, color: ink });
    y -= 26;
    testata();
    for (const riga of f.righe) {
      if (y < M) { nuovaPagina(); testata(); }
      const totale = String(riga[0]).startsWith('Totale');
      riga.forEach((_, i) => scrivi(cellaResoconto(f.nome, f.intestazioni, riga, i), i, totale ? bold : font));
      y -= size + 5;
    }
    for (const nota of f.note ?? []) {
      // le note vanno a capo sulla larghezza della pagina
      let linea = '';
      const stampa = () => { if (y < M) nuovaPagina(); page.drawText(linea, { x: M, y, size: 7.5, font, color: muted }); y -= 10; };
      for (const parola of scrivibile(font, nota).split(' ')) {
        const prova = linea ? `${linea} ${parola}` : parola;
        if (linea && font.widthOfTextAtSize(prova, 7.5) > L - 2 * M) { stampa(); linea = parola; } else linea = prova;
      }
      stampa();
    }
    y -= 14;
  }
  return pdf.save();
}
