/**
 * PDF del resoconto annuale pensato per i proprietari: stesso stile di preventivi e conferme (logo, corallo, parole semplici).
 * I fogli di dettaglio (regime fiscale, tassa per alloggio) restano nell'Excel. Puro: nessun database.
 */
import { PDFDocument, StandardFonts, rgb, type PDFFont } from 'pdf-lib';
import { LOGO_SALZILLO_PNG_BASE64 } from './db/logoSalzillo';
import { NOMI_MESI, type Resoconto } from './resocontoAnnuale';

const CORAL = rgb(1, 0.353, 0.373), INK = rgb(0.11, 0.11, 0.12), MUTED = rgb(0.43, 0.43, 0.45);
const WASH = rgb(0.97, 0.97, 0.98), CORAL_WASH = rgb(1, 0.906, 0.894), LINEA = rgb(0.88, 0.88, 0.9);
const L = 595.28, A = 841.89, M = 50, R = L - M;

export const euro = (n: number) => `${n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' })} €`;

/** Helvetica scrive solo i caratteri WinAnsi: quelli che non ha si tolgono invece di far fallire il PDF. */
function scrivibile(f: PDFFont, s: string): string {
  return [...s].map((c) => { try { f.encodeText(c); return c; } catch { return ''; } }).join('').trim();
}

export async function pdfResoconto(c: Resoconto, p: Resoconto, oggi = new Date()): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logo = null;
  try { logo = await pdf.embedPng(Buffer.from(LOGO_SALZILLO_PNG_BASE64, 'base64')); } catch { /* logo opzionale */ }
  let page = pdf.addPage([L, A]);
  let y = 0;

  const testo = (s: string, x: number, yy: number, size = 10, f = font, color = INK) => page.drawText(scrivibile(f, s), { x, y: yy, size, font: f, color });
  const destra = (s: string, xr: number, yy: number, size = 10, f = font, color = INK) => { const t = scrivibile(f, s); page.drawText(t, { x: xr - f.widthOfTextAtSize(t, size), y: yy, size, font: f, color }); };
  const riga = (yy: number, color = LINEA) => page.drawLine({ start: { x: M, y: yy }, end: { x: R, y: yy }, thickness: 0.7, color });
  const fascia = (yy: number, alta: number, color = WASH) => page.drawRectangle({ x: M, y: yy, width: R - M, height: alta, color });
  /** Testo lungo a capo sulla larghezza della pagina. */
  const paragrafo = (s: string, size = 8.5, color = MUTED) => {
    let linea = '';
    for (const parola of scrivibile(font, s).split(' ')) {
      const prova = linea ? `${linea} ${parola}` : parola;
      if (linea && font.widthOfTextAtSize(prova, size) > R - M) { spazio(size + 4); testo(linea, M, y, size, font, color); y -= size + 4; linea = parola; } else linea = prova;
    }
    if (linea) { spazio(size + 4); testo(linea, M, y, size, font, color); y -= size + 4; }
  };
  const spazio = (serve: number) => { if (y - serve < 55) { page = pdf.addPage([L, A]); y = 790; } };
  const titolo = (s: string, serve: number) => { spazio(serve + 30); y -= 14; testo(s, M, y, 13, bold); y -= 9; page.drawRectangle({ x: M, y, width: 34, height: 2.5, color: CORAL }); y -= 16; };

  // ── Intestazione
  if (logo) { const w = 74, h = (w * logo.height) / logo.width; page.drawImage(logo, { x: M, y: 836 - h, width: w, height: h }); }
  else testo('SALZILLO HOSPITALITY', M, 818, 10, bold, CORAL);
  testo(`Resoconto ${c.anno}`, 140, 803, 22, bold);
  testo(c.immobili.join('  ·  ') || 'Affitti brevi', 140, 787, 10, font, MUTED);
  riga(773, MUTED);
  y = 752;
  const inCorso = c.anno === oggi.getFullYear();
  paragrafo(inCorso
    ? `Situazione al ${oggi.toLocaleDateString('it-IT')}: l'anno non è ancora finito e i totali comprendono anche le prenotazioni già registrate per i prossimi giorni.`
    : `Riepilogo dell'intero anno ${c.anno}.`, 9);
  y -= 8;

  // ── Tre numeri grandi
  const t = c.totali;
  const carte: [string, string, string][] = [
    ['Pagato dagli ospiti', euro(t.lordo), 'incasso lordo'],
    ['Resta al proprietario', euro(t.netto), 'netto'],
    ['Soggiorni', String(t.prenotazioni), `${t.nottiOccupate} notti occupate`],
  ];
  const cw = (R - M - 20) / 3;
  carte.forEach(([etichetta, valore, sotto], i) => {
    const x = M + i * (cw + 10), forte = i === 1;
    page.drawRectangle({ x, y: y - 66, width: cw, height: 70, color: forte ? CORAL_WASH : WASH });
    testo(etichetta.toUpperCase(), x + 12, y - 13, 7.5, bold, MUTED);
    testo(valore, x + 12, y - 39, 18, bold, forte ? CORAL : INK);
    testo(sotto, x + 12, y - 55, 8, font, MUTED);
  });
  y -= 80;

  // ── Dal pagato al netto
  titolo('Come si arriva a quello che resta', 140);
  const voce = (nome: string, spiega: string, importo: string, forte = false) => {
    if (forte) fascia(y - 7, 23, CORAL_WASH);
    testo(nome, M + 8, y, 10, forte ? bold : font);
    testo(spiega, M + 185, y, 8, font, MUTED);
    destra(importo, R - 8, y, 10, forte ? bold : font, forte ? CORAL : INK);
    if (!forte) riga(y - 7);
    y -= 21;
  };
  const tr = c.trattenute;
  const meno = (n: number) => (n > 0.005 ? `- ${euro(n)}` : euro(0));
  voce('Pagato dagli ospiti', 'tutto quello che è stato incassato', euro(t.lordo));
  voce('Commissioni dei portali', 'quello che trattengono Booking, Airbnb, ecc.', meno(tr.commissione));
  voce('Cedolare secca', 'la tassa sul reddito da affitto', meno(tr.cedolare));
  voce('Pulizie', 'il costo di pulizia di ogni soggiorno', meno(tr.pulizia));
  voce('Gestione', 'il compenso per chi segue gli alloggi', meno(tr.gestione));
  voce('Resta al proprietario', 'prima di eventuali altre spese', euro(t.netto), true);

  // ── Tabelle: stessa forma per mesi e canali
  const colonne = [M + 8, M + 215, M + 280, M + 385, R - 8];
  const tabella = (intestazioni: string[], righe: string[][], totale?: string[]) => {
    const testata = () => {
      intestazioni.forEach((h, i) => (i === 0 ? testo(h, colonne[0], y, 8, bold, MUTED) : destra(h, colonne[i], y, 8, bold, MUTED)));
      y -= 6; riga(y, MUTED); y -= 14;
    };
    spazio(60); testata();
    righe.forEach((r, k) => {
      if (y < 70) { page = pdf.addPage([L, A]); y = 790; testata(); }
      if (k % 2 === 1) fascia(y - 5, 17);
      r.forEach((v, i) => (i === 0 ? testo(v, colonne[0], y, 9.5) : destra(v, colonne[i], y, 9.5, i === 4 ? bold : font)));
      y -= 17;
    });
    if (totale) {
      spazio(30); y -= 5; fascia(y - 7, 22, CORAL_WASH);
      totale.forEach((v, i) => (i === 0 ? testo(v, colonne[0], y, 10, bold) : destra(v, colonne[i], y, 10, bold, i === 4 ? CORAL : INK)));
      y -= 24;
    }
  };
  const INTESTA = ['Soggiorni', 'Notti', 'Pagato', 'Resta'];

  titolo('Mese per mese', 290);
  tabella(['Mese', ...INTESTA], c.mesi.map((m, i) => [NOMI_MESI[i], String(m.prenotazioni), String(m.nottiOccupate), euro(m.lordo), euro(m.netto)]),
    ['Totale', String(t.prenotazioni), String(t.nottiOccupate), euro(t.lordo), euro(t.netto)]);
  paragrafo('I soldi di un soggiorno a cavallo di due mesi sono divisi in proporzione alle notti dormite in ciascun mese; le spese di pulizia sono nel mese della partenza.');

  if (c.perCanale.length) {
    titolo('Da dove arrivano le prenotazioni', 40 + c.perCanale.length * 17);
    tabella(['Canale', 'Soggiorni', '', 'Pagato', 'Resta'], c.perCanale.map((x) => [x.canale, String(x.prenotazioni), '', euro(x.lordo), euro(x.netto)]));
  }

  if (p.totali.prenotazioni > 0 || p.totali.lordo > 0) {
    titolo(`Rispetto al ${p.anno}`, 110);
    const diff = (a: number, b: number, soldi: boolean) => { const d = Math.round((a - b) * 100) / 100; return `${d > 0 ? '+' : ''}${soldi ? euro(d) : d}`; };
    tabella(['', '', String(p.anno), String(c.anno), 'Differenza'], [
      ['Soggiorni', '', String(p.totali.prenotazioni), String(t.prenotazioni), diff(t.prenotazioni, p.totali.prenotazioni, false)],
      ['Notti occupate', '', String(p.totali.nottiOccupate), String(t.nottiOccupate), diff(t.nottiOccupate, p.totali.nottiOccupate, false)],
      ['Pagato dagli ospiti', '', euro(p.totali.lordo), euro(t.lordo), diff(t.lordo, p.totali.lordo, true)],
      ['Resta al proprietario', '', euro(p.totali.netto), euro(t.netto), diff(t.netto, p.totali.netto, true)],
    ]);
  }

  if (t.tassa > 0) {
    titolo('Tassa di soggiorno', 40);
    paragrafo(`Calcolata per i soggiorni del ${c.anno}: ${euro(t.tassa)}. È la tassa del Comune, separata dalle cifre di queste pagine.`, 9.5, INK);
  }

  const pagine = pdf.getPages();
  pagine.forEach((pg, i) => {
    page = pg;
    riga(40);
    testo(`Salzillo Hospitality — documento generato il ${oggi.toLocaleDateString('it-IT')}`, M, 28, 7.5, font, MUTED);
    destra(`Pagina ${i + 1} di ${pagine.length}`, R, 28, 7.5, font, MUTED);
  });
  return pdf.save();
}
