// Blocchi di testo condivisi tra i digest (/api/cron/digest-mattina, /api/cron/digest-sera) e
// le vecchie route individuali (checkin-reminder, checkout-reminder, ...), rimaste richiamabili
// a mano/in dryRun per test ma non più schedulate una per una in vercel.json dal 15/09/2026 —
// troppi messaggi Telegram sparsi durante la giornata (richiesta di Raffaele). Ogni funzione
// qui sotto fa SOLO il lavoro (calcolo/lettura dati, eventuali scritture) e ritorna il testo del
// blocco o null se non c'è nulla da segnalare — l'invio vero a Telegram resta a chi chiama,
// così i digest possono incollare più blocchi in un unico messaggio.

import { google } from 'googleapis';
import { gmailClientBnb } from './gmailAuth';
import { leggiPrenotazioni } from './prenotazioni';
import { getStruttura } from './strutture';
import { fasiGestiteDalMotore, URL_GESTIONALE } from './db/regole';
import { leggiPulizieDb, leggiPreventiviDb, leggiEventiLocaliDb } from './db/queries';
import { schedineInScadenza } from './alloggiatiInvio';
import { controllaTuttiICalendari } from './db/ical';
import { getSheetsClient, ensureSheetWithHeaders, fileIdForTab } from './sheets';
import { getDb } from './db/index';
import { eventiLocali } from './db/schema';
import { creaEventoLocale } from './db/mutations';
import { eq, and } from 'drizzle-orm';
import { GoogleGenAI } from '@google/genai';
import { parseAirbnbEmail, estrattoDiagnostico } from './airbnbEmail';
import { registraPrenotazioneAirbnb } from './db/prenotazioneDaEmail';
import { ErroreSovrapposizione } from './db/disponibilita';

/** Invio con lo stesso schema a doppio tentativo (Markdown, poi testo semplice se fallisce)
 *  usato ovunque nel progetto — un posto solo invece di 6 copie identiche. */
export async function inviaTelegram(text: string): Promise<void> {
  const chatId = process.env.ALLOWED_CHAT_ID;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!chatId || !token) return;
  const send = (parseMode?: string) => fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, ...(parseMode ? { parse_mode: parseMode } : {}) }),
  });
  const res = await send('Markdown');
  if (!res.ok) await send();
}

type Booking = { checkin: string; checkout: string; ospite: string; stanza: string; stato: string; telefono?: string };

function parseItDate(d: string): Date | null {
  const m = d.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;
  return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
}
function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}


// ── Check-in e check-out di oggi ───────────────────────────────────────────────
// Pacchetto B (11/12/2026). Finché la fase corrispondente NON è attiva nel motore delle regole, restano i
// blocchi di prima (guida di check-in e richiesta di recensione con il link WhatsApp), invariati: non si
// toglie una funzione prima che quella nuova la sostituisca. Quando la fase istruzioni (o recensione) è
// attiva, il blocco diventa un riepilogo operativo senza testi per gli ospiti, con il collegamento ai
// Promemoria del gestionale, dove il messaggio si prepara una volta sola e con lo stato reale dell'invio.
function toWaNumber(raw: string): string | null {
  const digits = raw.replace(/[^\d+]/g, '');
  if (!digits) return null;
  let n = digits.startsWith('+') ? digits.slice(1) : digits;
  if (n.startsWith('00')) n = n.slice(2);
  if (!n.startsWith('39') && n.length <= 10) n = '39' + n;
  return n;
}


// ── Check-in di oggi (ex /api/cron/checkin-reminder) ───────────────────────────
function guideMessage(stanza: string): string | null {
  const s = getStruttura(stanza);
  if (!s?.infoGuideUrl || !s.guideMessageText) return null;
  return `${s.guideMessageText}\n${s.emoji ?? ''} ${s.infoGuideUrl}`;
}
async function testoCheckinOggiVecchio(): Promise<string | null> {
  const prenotazioni = await leggiPrenotazioni();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const checkinOggi = (prenotazioni as Booking[]).filter((b) => b.stato === 'Attiva' && (() => { const ci = parseItDate(b.checkin); return ci ? sameDay(ci, today) : false; })());
  if (checkinOggi.length === 0) return null;
  const righe = checkinOggi.map((b) => {
    const guida = guideMessage(b.stanza);
    const num = b.telefono ? toWaNumber(b.telefono) : null;
    if (!guida) return `👤 *${b.ospite}* — ${b.stanza}\n⚠️ Nessuna guida web per questa stanza ancora — invia le info a mano.`;
    if (!num) return `👤 *${b.ospite}* — ${b.stanza}\n⚠️ Nessun numero registrato, invia a mano la guida di check-in.`;
    const link = `https://wa.me/${num}?text=${encodeURIComponent(guida)}`;
    return `👤 *${b.ospite}* — ${b.stanza}\n👉 [Tocca per inviare la guida di check-in](${link})`;
  });
  return `☀️ *Check-in di oggi*\n\n${righe.join('\n\n')}\n\nMandala con comodo prima delle 15:00, così l'ospite arriva già informato.`;
}

// ── Check-out di oggi (ex /api/cron/checkout-reminder) ─────────────────────────
function reviewMessage(stanza: string): string {
  const link = 'https://g.page/r/CVxuMMgN8XDNEAE/review';
  if (stanza === 'Tulipano') {
    return `Grazie per aver soggiornato al B&B Il Tulipano! 🌷\n\nSperiamo che tutto sia andato per il meglio e che vi siate trovati bene con noi.\n\nSe vi va, una recensione su Google ci aiuterebbe moltissimo — bastano due minuti:\n⭐ ${link}\n\nGrazie di cuore, per noi è un piccolo gesto che conta davvero.\n\nA presto! 🌷\nSalzillo Hospitality — B&B Il Tulipano`;
  }
  if (stanza === 'Rosa') {
    return `Grazie per aver soggiornato alla Stanza Rosa! 🌸\n\nSperiamo che tutto sia andato per il meglio e che vi siate trovati bene con noi.\n\nSe vi va, una recensione su Google ci aiuterebbe moltissimo — bastano due minuti:\n⭐ ${link}\n\nGrazie di cuore, per noi è un piccolo gesto che conta davvero.\n\nA presto! 🌸\nSalzillo Hospitality — Stanza Rosa`;
  }
  return `Grazie per aver soggiornato con noi! 🏡\n\nSperiamo che tutto sia andato per il meglio.\n\nSe vi va, una recensione su Google ci aiuterebbe moltissimo — bastano due minuti:\n⭐ ${link}\n\nGrazie di cuore!\n\nA presto!\nSalzillo Hospitality`;
}
async function testoCheckoutOggiVecchio(): Promise<string | null> {
  const prenotazioni = await leggiPrenotazioni();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const checkoutOggi = (prenotazioni as Booking[]).filter((b) => b.stato === 'Attiva' && (() => { const co = parseItDate(b.checkout); return co ? sameDay(co, today) : false; })());
  if (checkoutOggi.length === 0) return null;
  const righe = checkoutOggi.map((b) => {
    const num = b.telefono ? toWaNumber(b.telefono) : null;
    if (!num) return `👤 *${b.ospite}* — ${b.stanza}\n⚠️ Nessun numero registrato, invia a mano la richiesta recensione.`;
    const testo = encodeURIComponent(reviewMessage(b.stanza));
    const link = `https://wa.me/${num}?text=${testo}`;
    return `👤 *${b.ospite}* — ${b.stanza}\n👉 [Tocca per inviare la richiesta recensione](${link})`;
  });
  return `🌙 *Check-out di oggi*\n\n${righe.join('\n\n')}\n\nSuggerimento: mandalo stasera o domani mattina, non subito — l'ospite è ancora in viaggio.`;
}


const PROMEMORIA_GESTIONALE = `${URL_GESTIONALE}/nuovo/promemoria`;

async function prenotazioniDelGiorno(campo: 'checkin' | 'checkout'): Promise<Booking[]> {
  const prenotazioni = await leggiPrenotazioni();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return (prenotazioni as Booking[]).filter((b) => b.stato === 'Attiva' && (() => { const x = parseItDate(b[campo]); return x ? sameDay(x, today) : false; })());
}

export async function testoCheckinOggi(): Promise<string | null> {
  if (!(await fasiGestiteDalMotore()).includes('istruzioni')) return testoCheckinOggiVecchio();
  const arrivi = await prenotazioniDelGiorno('checkin');
  if (arrivi.length === 0) return null;
  const righe = arrivi.map((b) => `👤 *${b.ospite}* — ${b.stanza}`);
  return `☀️ *Check-in di oggi*\n\n${righe.join('\n')}\n\nLe istruzioni di check-in si preparano e si segnano come inviate nei [Promemoria del gestionale](${PROMEMORIA_GESTIONALE}).`;
}

export async function testoCheckoutOggi(): Promise<string | null> {
  if (!(await fasiGestiteDalMotore()).includes('recensione')) return testoCheckoutOggiVecchio();
  const partenze = await prenotazioniDelGiorno('checkout');
  if (partenze.length === 0) return null;
  const righe = partenze.map((b) => `👤 *${b.ospite}* — ${b.stanza}`);
  return `🌙 *Check-out di oggi*\n\n${righe.join('\n')}\n\nRingraziamento e richiesta di recensione arrivano nei [Promemoria del gestionale](${PROMEMORIA_GESTIONALE}) ai giorni previsti.`;
}

// ── Controllo calendari iCal (ex /api/cron/controllo-calendari) ────────────────
export async function testoControlloCalendari(): Promise<string | null> {
  const esiti = await controllaTuttiICalendari();
  const problemi = esiti.filter((e) => e.errore || e.mancano.length || e.inPiu.length || e.importate.length);
  if (problemi.length === 0) return null;
  return ['⚠️ *Controllo calendari — qualcosa non torna:*', '',
    ...problemi.map((p) => {
      const righe = [`*${p.alloggio} · ${p.calendario}*`];
      if (p.errore) righe.push(`  errore: ${p.errore}`);
      p.importate.forEach((m) => righe.push(`  ✅ ${m.start}→${m.end}: importata da ${p.calendario} come segnaposto — completa ospite e importo`));
      p.mancano.forEach((m) => righe.push(`  📥 ${m.start}→${m.end}: c'è su ${p.calendario} ma non da noi`));
      p.inPiu.forEach((m) => righe.push(`  📤 ${m.start}→${m.end} (${m.ospite}): da noi ma non su ${p.calendario}`));
      return righe.join('\n');
    })].join('\n');
}

// ── Preventivi in scadenza (ex /api/cron/preventivo-scadenza) ──────────────────
function fmtEuro(n: string | number | null): string {
  const v = typeof n === 'string' ? Number(n) : n ?? 0;
  return v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function dataItISO(d: string): string {
  const [y, m, gg] = d.split('-');
  return `${gg}/${m}/${y}`;
}
export async function testoPreventiviScadenza(): Promise<string | null> {
  const preventivi = await leggiPreventiviDb();
  const ora = new Date();
  const fraUnGiorno = new Date(ora.getTime() + 24 * 60 * 60 * 1000);
  const inScadenza: string[] = [];
  const giaScaduti: string[] = [];
  for (const p of preventivi) {
    if (p.stato !== 'Inviato') continue;
    const partenza = p.inviatoIl ?? p.creatoIl;
    if (!partenza) continue;
    const scadenza = new Date(new Date(partenza).getTime() + p.validoOre * 60 * 60 * 1000);
    const nome = [p.ospiteNome, p.ospiteCognome].filter(Boolean).join(' ') || '(ospite non indicato)';
    const riga = `• *${p.codice}* — ${nome}, ${p.alloggio}, ${dataItISO(p.checkin)}→${dataItISO(p.checkout)}, ${fmtEuro(p.totale)} €`;
    if (scadenza < ora) giaScaduti.push(riga);
    else if (scadenza <= fraUnGiorno) inScadenza.push(riga);
  }
  if (inScadenza.length === 0 && giaScaduti.length === 0) return null;
  const blocchi: string[] = ['⏳ *Preventivi in scadenza*'];
  if (inScadenza.length > 0) blocchi.push('Scadono entro domani:\n' + inScadenza.join('\n'));
  if (giaScaduti.length > 0) blocchi.push('Già scaduti (ancora segnati "Inviato" — valuta se aggiornarli):\n' + giaScaduti.join('\n'));
  return blocchi.join('\n\n');
}

// ── Schedine Alloggiati Web vicine alla scadenza delle 6h/24h ──────────────────
// Aggiunto in un audit del 23/09/2026: prima l'unico modo di sapere che una schedina stava per
// scadere era aprire la dashboard e leggere la data a occhio, senza nessun avviso proattivo.
// Chiamata da entrambi i digest (mattina e sera): la finestra di 6-24h è troppo corta per un
// avviso al giorno soltanto.
export async function testoSchedineInScadenza(): Promise<string | null> {
  const righe = await schedineInScadenza(12);
  if (righe.length === 0) return null;
  const ora = new Date();
  const testo = righe.map((r) => {
    const scaduta = r.scadeIl < ora;
    const orario = r.scadeIl.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    return `• *${r.ospiteNomeCompleto}* — ${r.alloggioNome} — ${scaduta ? `SCADUTA (${orario})` : `entro le ${orario}`}`;
  }).join('\n');
  return `🚨 *Schedine Alloggiati Web da inviare urgentemente*\n\n${testo}\n\nVai su "Alloggiati Web" e invia adesso.`;
}

// ── Pulizie da fare domani (ex /api/cron/pulizie-reminder) ─────────────────────
export async function testoPulizieDomani(): Promise<string | null> {
  const domani = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const tutte = await leggiPulizieDb();
  const daFareDomani = tutte.filter((p) => p.data === domani && !p.confermataIl);
  if (daFareDomani.length === 0) return null;
  const [gg, mm, aa] = [domani.slice(8, 10), domani.slice(5, 7), domani.slice(0, 4)];
  const righe = daFareDomani.map((p) => `🧹 *${p.alloggio}*${p.note ? ` — ${p.note}` : ''}${p.pagata ? ' (pagata dall’ospite)' : ''}`);
  return `🧹 *Pulizie da fare domani (${gg}/${mm}/${aa})*\n\n${righe.join('\n')}\n\nSegna fatta dalla scheda Pulizie appena finita.`;
}

// ── Nuovi eventi in zona (ex /api/cron/eventi-locali, gira una volta a settimana) ──
// Dal 23/09/2026 Gemini invece di Claude (credito Anthropic esaurito — vedi src/lib/assistantCore.ts
// per il dettaglio). `googleSearch` è l'equivalente Gemini del web_search di Anthropic: ricerca
// eseguita lato server, il testo di risposta arriva già "grounded" in un'unica chiamata, nessun
// ciclo manuale di tool-call necessario.
const genai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Il tier gratuito di Gemini va spesso in overload (503 "high demand") negli orari di punta —
// scoperto il 29/09/2026 dai fallimenti ripetuti del digest mattutino di plancia-raffaele, stessa
// API. Non è un errore nostro, va solo ritentato con un po' di attesa.
async function conRetry<T>(fn: () => Promise<T>, tentativi = 3, attesaMs = 3000): Promise<T> {
  for (let i = 0; i < tentativi; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const riprovabile = /503|UNAVAILABLE|overloaded|high demand/i.test(msg);
      if (!riprovabile || i === tentativi - 1) throw err;
      await new Promise((r) => setTimeout(r, attesaMs * 2 ** i));
    }
  }
  throw new Error('conRetry: mai raggiunto'); // inarrivabile, solo per TypeScript
}

type EventoTrovato = { titolo: string; dal: string; al: string; comune?: string; impatto?: string; note?: string };
function estraiJson(testo: string): EventoTrovato[] {
  const m = testo.match(/```(?:json)?\s*([\s\S]*?)```/) || testo.match(/(\[[\s\S]*\])/);
  if (!m) return [];
  try { const parsed = JSON.parse(m[1]); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
}
export async function testoEventiLocali(dryRun: boolean): Promise<string | null> {
  const giaTracciati = await leggiEventiLocaliDb();
  const elencoTracciati = giaTracciati.length > 0
    ? giaTracciati.map((e) => `- ${e.titolo} (${e.dal} → ${e.al}, ${e.comune || '?'})`).join('\n')
    : '(nessuno)';
  const oggi = new Date();
  const fraDueMesi = new Date(oggi.getTime() + 60 * 24 * 60 * 60 * 1000);
  const oggiStr = oggi.toLocaleDateString('it-IT', { day: 'numeric', month: 'long', year: 'numeric' });

  const response = await conRetry(() => genai.models.generateContent({
    model: 'gemini-3.6-flash',
    contents: `Eventi già tracciati (non ripeterli):\n${elencoTracciati}\n\nCerca eventi nuovi tra oggi (${oggiStr}) e ${fraDueMesi.toLocaleDateString('it-IT')}.`,
    config: {
      maxOutputTokens: 2000,
      tools: [{ googleSearch: {} }],
      systemInstruction: `Cerchi eventi reali (sagre, fiere, mercatini, concerti, manifestazioni, ponti festivi) entro circa 30 km da Marcianise (CE), nei prossimi 60 giorni da oggi (${oggiStr}), utili a un B&B locale per capire quando la domanda di alloggio sale. Includi Marcianise, Caserta, Aversa, San Nicola la Strada, Recale, Capua, Napoli e comuni limitrofi.

Non inventare eventi: se non trovi nulla di verificabile con la ricerca web, restituisci una lista vuota. Non includere eventi già tracciati (elenco sotto) — cerca solo novità.

Rispondi ESCLUSIVAMENTE con un blocco \`\`\`json contenente un array di oggetti con questi campi:
- titolo (stringa)
- dal (data ISO YYYY-MM-DD)
- al (data ISO YYYY-MM-DD, uguale a "dal" se un solo giorno)
- comune (stringa)
- impatto: "Alto" | "Medio" | "Basso" — stima di quanto potrebbe aumentare la domanda di alloggio nella zona
- note (breve descrizione, 1 riga, cita da dove viene l'informazione)

Se non trovi eventi validi, rispondi con \`\`\`json\n[]\n\`\`\`. Nessun testo fuori dal blocco json.`,
    },
  }));

  const testo = response.text ?? '';
  const trovati = estraiJson(testo);
  console.log(`[eventi-locali] risposta (${testo.length} caratteri): ${testo.slice(0, 500)}`);
  console.log(`[eventi-locali] trovati: ${trovati.length}`);

  const db = getDb();
  const aggiunti: EventoTrovato[] = [];
  for (const e of trovati) {
    if (!e.titolo || !e.dal) continue;
    const [esiste] = await db.select({ id: eventiLocali.id }).from(eventiLocali)
      .where(and(eq(eventiLocali.titolo, e.titolo.trim()), eq(eventiLocali.dal, e.dal)));
    if (esiste) continue;
    if (!dryRun) await creaEventoLocale({ titolo: e.titolo, dal: e.dal, al: e.al || e.dal, comune: e.comune, impatto: e.impatto, note: e.note });
    aggiunti.push(e);
  }
  if (aggiunti.length === 0) return null;
  const dataIt = (d: string) => { const [y, m, gg] = d.split('-'); return `${gg}/${m}/${y}`; };
  const righe = aggiunti.map((e) => `• *${e.titolo}* — ${e.comune || '?'}, ${dataIt(e.dal)}${e.al && e.al !== e.dal ? `→${dataIt(e.al)}` : ''} (impatto ${e.impatto || 'Medio'})${e.note ? `\n  ${e.note}` : ''}`).join('\n');
  return `🎪 *Nuovi eventi in zona*\n\n${righe}\n\nAggiunti a "Eventi in zona" — dai un'occhiata ai prezzi di quei giorni.`;
}

// ── Sync email prenotazioni (ex /api/cron/sync-email-prenotazioni) ─────────────
// Ha effetti collaterali reali (crea prenotazioni, segna email come processate): a differenza
// dei blocchi sopra ritorna un ARRAY di testi (uno per email nuova trovata, zero o più), non un
// blocco singolo — il chiamante li unisce agli altri.
const TRACKING_SHEET = 'EmailProcessate';
const TRACKING_HEADERS = ['MessageID', 'Tipo', 'Data', 'Esito'] as const;
const MESI_FULL: Record<string, string> = {
  gennaio: '01', febbraio: '02', marzo: '03', aprile: '04', maggio: '05', giugno: '06',
  luglio: '07', agosto: '08', settembre: '09', ottobre: '10', novembre: '11', dicembre: '12',
};
function getGmailClient() {
  return gmailClientBnb();
}
function decodeBody(payload: unknown): string {
  type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
  function walk(part: Part | undefined): string | null {
    if (!part) return null;
    if (part.mimeType === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
    if (part.parts) { for (const p of part.parts) { const found = walk(p); if (found) return found; } }
    return null;
  }
  const p = payload as Part;
  return walk(p) || (p?.body?.data ? Buffer.from(p.body.data, 'base64url').toString('utf8') : '');
}
type SheetsClient = ReturnType<typeof google.sheets>;
function ensureTrackingSheet(sheets: SheetsClient) { return ensureSheetWithHeaders(sheets, TRACKING_SHEET, TRACKING_HEADERS, 'sync-email-prenotazioni'); }
async function getProcessedIds(sheets: SheetsClient): Promise<Set<string>> {
  const res = await sheets.spreadsheets.values.get({ spreadsheetId: fileIdForTab('EmailProcessate'), range: `${TRACKING_SHEET}!A2:A` });
  return new Set((res.data.values ?? []).map((r) => String(r[0])));
}
async function markProcessed(sheets: SheetsClient, id: string, tipo: string, esito: string) {
  await sheets.spreadsheets.values.append({
    spreadsheetId: fileIdForTab('EmailProcessate'), range: `${TRACKING_SHEET}!A:D`,
    valueInputOption: 'USER_ENTERED', insertDataOption: 'INSERT_ROWS',
    requestBody: { values: [[id, tipo, new Date().toISOString(), esito]] },
  });
}
function parseBookingSubject(subject: string): { reservationId?: string; arrivalIt?: string } {
  const m = subject.match(/\((\d+),\s*([^)]+)\)/);
  if (!m) return {};
  const reservationId = m[1];
  const dateMatch = m[2].match(/(\d{1,2})\s+([a-zàèéìòù]+)\s+(\d{4})/i);
  let arrivalIt: string | undefined;
  if (dateMatch) { const mm = MESI_FULL[dateMatch[2].toLowerCase()]; if (mm) arrivalIt = `${dateMatch[1].padStart(2, '0')}/${mm}/${dateMatch[3]}`; }
  return { reservationId, arrivalIt };
}
export async function eseguiSyncEmailPrenotazioni(_origin: string, dryRun: boolean): Promise<string[]> {
  const testi: string[] = [];
  const oggi = new Date().toISOString().slice(0, 10);
  const gmail = await getGmailClient();
  const sheets = getSheetsClient(['https://www.googleapis.com/auth/spreadsheets']);
  await ensureTrackingSheet(sheets);
  const processed = await getProcessedIds(sheets);

  const airbnbList = await gmail.users.messages.list({ userId: 'me', q: 'from:automated@airbnb.com subject:"Prenotazione confermata" newer_than:30d', maxResults: 20 });
  for (const m of airbnbList.data.messages ?? []) {
    if (!m.id || processed.has(m.id)) continue;
    // Un guasto su UNA email (rete, Google, rotta di creazione) non deve bloccare le altre né far
    // fallire tutta la sezione: l'email resta "non gestita" e si riprova al giro dopo, con un avviso.
    try {
    const full = await gmail.users.messages.get({ userId: 'me', id: m.id, format: 'full' });
    const body = decodeBody(full.data.payload);
    const headers = full.data.payload?.headers ?? [];
    const dateHeader = headers.find((h) => h.name === 'Date')?.value;
    const emailDate = dateHeader ? new Date(dateHeader) : new Date();
    const oggetto = headers.find((h) => h.name === 'Subject')?.value ?? undefined;
    const parsed = parseAirbnbEmail(body, emailDate, oggetto);
    if (parsed.complete) {
      if (!dryRun) {
        try {
          const r = await registraPrenotazioneAirbnb({
            ospite: parsed.ospite!, stanza: parsed.stanza!, checkinISO: parsed.checkinISO!,
            checkoutISO: parsed.checkoutISO!, lordo: parsed.lordo!, codice: parsed.codice,
          });
          await markProcessed(sheets, m.id, 'Airbnb', r.esito === 'creata' ? 'creata' : 'gia-presente');
          if (r.esito === 'creata') {
            testi.push(`✅ *Nuova prenotazione Airbnb aggiunta*\n👤 ${parsed.ospite} — ${parsed.stanza}\n📅 ${parsed.checkinIt} → ${parsed.checkoutIt}\n💶 ${parsed.lordo}€`);
          }
        } catch (e) {
          if (!(e instanceof ErroreSovrapposizione)) throw e;
          // Airbnb ha già confermato ma le date risultano occupate da noi: possibile overbooking, da
          // risolvere a mano. L'email NON si segna come gestita: appena le date si liberano (es. si annulla
          // l'altra prenotazione) la registra da sola al giro dopo. L'avviso parte una volta al giorno.
          const chiave = `avviso:${m.id}:${oggi}`;
          if (!processed.has(chiave)) {
            await markProcessed(sheets, chiave, 'Airbnb', 'avviso-sovrapposizione');
            processed.add(chiave);
            testi.push(`🚨 *Possibile doppia prenotazione!*\nAirbnb ha confermato ${parsed.ospite} — ${parsed.stanza}, ${parsed.checkinIt} → ${parsed.checkoutIt} (${parsed.lordo}€), ma ${e.message}\n👉 Non l'ho registrata. Controlla il calendario e decidi quale tenere: appena le date si liberano la registro da sola.`);
          }
        }
      }
    } else if (!dryRun) {
      // L'estratto del testo grezzo resta nel foglio: così si vede com'è fatta davvero l'email che non si è letta.
      await markProcessed(sheets, m.id, 'Airbnb', `alert-dati-incompleti (${parsed.missing.join('; ')}) | ${estrattoDiagnostico(body)}`);
      testi.push(`📩 *Email Airbnb trovata, ma non tutti i dati sono leggibili con sicurezza*\nCapito finora: ${parsed.ospite ?? '?'} — ${parsed.stanza ?? '?'} — ${parsed.checkinIt ?? '?'} → ${parsed.checkoutIt ?? '?'} — ${parsed.lordo != null ? parsed.lordo + '€' : '?'}\nMancano: ${parsed.missing.join(', ')}\nAggiungila a mano su Motore Rafilu.`);
    }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[sync-email] email Airbnb ${m.id} non elaborata:`, msg);
      // Si riprova a ogni giro, ma l'avviso parte una volta al giorno (con la lettura frequente sarebbe spam).
      const chiave = `errore:${m.id}:${oggi}`;
      if (!dryRun && !processed.has(chiave)) {
        processed.add(chiave);
        await markProcessed(sheets, chiave, 'Airbnb', 'avviso-errore').catch(() => {});
        testi.push(`⚠️ *Email Airbnb non elaborata* (${msg.slice(0, 150)})\nRiprovo al prossimo controllo. Se una prenotazione manca, aggiungila a mano.`);
      }
    }
  }

  const bookingList = await gmail.users.messages.list({ userId: 'me', q: 'from:noreply@booking.com subject:"Hai una nuova prenotazione" newer_than:30d', maxResults: 20 });
  for (const m of bookingList.data.messages ?? []) {
    if (!m.id || processed.has(m.id)) continue;
    const full = await gmail.users.messages.get({ userId: 'me', id: m.id, format: 'metadata', metadataHeaders: ['Subject'] });
    const subject = full.data.payload?.headers?.find((h) => h.name === 'Subject')?.value ?? '';
    const parsed = parseBookingSubject(subject);
    if (!dryRun) {
      await markProcessed(sheets, m.id, 'Booking', 'alert-inviato');
      testi.push(`📩 *Nuova prenotazione Booking.com*\nID: ${parsed.reservationId ?? '?'}\nArrivo: ${parsed.arrivalIt ?? "(non riconosciuto, controlla l'oggetto dell'email)"}\n👉 La mail di Booking non contiene ospite/prezzo — apri l'Extranet per i dettagli e aggiungila su Motore Rafilu.`);
    }
  }
  return testi;
}
