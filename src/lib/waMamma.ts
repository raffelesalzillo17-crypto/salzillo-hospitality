/**
 * Pacchetto A (11/12/2026): coordinamento pulizie e link WhatsApp per la mamma.
 *
 * Logica pura, senza database né variabili d'ambiente, così si prova tutta con i test:
 *  - trovaSituazione(): dalle prenotazioni di un giorno ricava al massimo UNA situazione da segnalare
 *      · «cambio»  = partenza e nuovo arrivo nello stesso alloggio, lo stesso giorno (uno solo);
 *      · «carico»  = almeno 2 cambi oppure almeno 3 partenze; se coesiste con un cambio vale solo il carico;
 *      · nient'altro (pulizie ordinarie, arrivi senza partenza, soggiorni in corso) non si segnala;
 *  - testoMessaggio(): i testi approvati, con «oggi / domani / giovedì 18/12» rispetto al giorno corrente;
 *  - scadenzaLink(): 21:00 Europe/Rome del giorno della situazione (ora legale e solare);
 *  - firmaToken()/leggiToken(): token HMAC-SHA256 deterministico. Il token porta i DATI della situazione
 *    (giorno, tipo, alloggi), non il numero né il testo: il testo si ricompone quando il link si apre.
 *
 * Orari standard, mai presentati come concordati con l'ospite: check-out entro le 10:00, check-in dalle 15:00.
 */
import { createHmac, timingSafeEqual } from 'crypto';

export const ORA_CHECKOUT = '10:00';
export const ORA_CHECKIN = '15:00';
export const ORA_SCADENZA = '21:00';
export const GIORNI_AVANTI = 7;
const FUSO = 'Europe/Rome';

// ── Date in ora italiana ─────────────────────────────────────────────────────

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function dataValida(iso: string): boolean {
  if (!ISO.test(iso)) return false;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
}

export function oggiRoma(adesso: Date = new Date()): string {
  return adesso.toLocaleDateString('sv-SE', { timeZone: FUSO });
}

export function aggiungiGiorni(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Minuti di differenza tra l'ora di Roma e UTC in quell'istante (60 d'inverno, 120 d'estate). */
function scartoRomaMinuti(istante: number): number {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: FUSO, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(istante));
  const v = (t: string) => Number(p.find((x) => x.type === t)?.value);
  const comeUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'), v('second'));
  return Math.round((comeUtc - Math.floor(istante / 1000) * 1000) / 60000);
}

/** Istante UTC (ms) di «giorno alle hh:mm» ora di Roma, con ora legale/solare corretta. */
export function istanteRoma(giorno: string, ora: string): number {
  const [y, m, d] = giorno.split('-').map(Number);
  const [hh, mm] = ora.split(':').map(Number);
  const ingenuo = Date.UTC(y, m - 1, d, hh, mm);
  let t = ingenuo - scartoRomaMinuti(ingenuo) * 60000;
  t = ingenuo - scartoRomaMinuti(t) * 60000; // secondo passo: corregge i giorni del cambio d'ora
  return t;
}

/** Scadenza del link: le 21:00 del giorno della situazione, in secondi epoch. */
export function scadenzaLink(giorno: string): number {
  return Math.floor(istanteRoma(giorno, ORA_SCADENZA) / 1000);
}

export type EsitoFinestra = { ok: true } | { ok: false; motivo: 'data_non_valida' | 'data_passata' | 'oltre_sette_giorni' | 'dopo_le_21' };

/** Il link si può generare solo per oggi … oggi+7 e, per oggi, solo prima delle 21:00. */
export function controllaFinestra(giorno: string, adesso: Date = new Date()): EsitoFinestra {
  if (!dataValida(giorno)) return { ok: false, motivo: 'data_non_valida' };
  const oggi = oggiRoma(adesso);
  if (giorno < oggi) return { ok: false, motivo: 'data_passata' };
  if (giorno > aggiungiGiorni(oggi, GIORNI_AVANTI)) return { ok: false, motivo: 'oltre_sette_giorni' };
  if (adesso.getTime() >= scadenzaLink(giorno) * 1000) return { ok: false, motivo: 'dopo_le_21' };
  return { ok: true };
}

const GIORNI_SETTIMANA = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];

/** «oggi 12/12», «domani 13/12», altrimenti «giovedì 18/12» (anche per i giorni passati). */
export function quando(giorno: string, adesso: Date = new Date()): string {
  const [, m, d] = giorno.split('-');
  const ggmm = `${d}/${m}`;
  const oggi = oggiRoma(adesso);
  if (giorno === oggi) return `oggi ${ggmm}`;
  if (giorno === aggiungiGiorni(oggi, 1)) return `domani ${ggmm}`;
  const settimana = GIORNI_SETTIMANA[new Date(`${giorno}T12:00:00Z`).getUTCDay()];
  return `${settimana} ${ggmm}`;
}

// ── Situazioni ───────────────────────────────────────────────────────────────

/** Una prenotazione già filtrata: solo «Attiva», ospite non di prova, alloggio attivo. */
export type PrenotazioneGiorno = { alloggioId: string; alloggio: string; checkin: string; checkout: string };

export type TipoSituazione = 'cambio' | 'carico';

export type Situazione = {
  giorno: string;
  tipo: TipoSituazione;
  /** Alloggi coinvolti (per il carico: tutte le partenze), in ordine alfabetico. */
  alloggi: { id: string; nome: string }[];
  /** Per il carico: alloggi con un nuovo arrivo lo stesso giorno, da cui partire. */
  priorita: { id: string; nome: string }[];
};

/** Ordine di visualizzazione fisso: per nome (italiano), poi byte per byte, poi per id. */
export const perNome = (a: { id: string; nome: string }, b: { id: string; nome: string }) =>
  a.nome.localeCompare(b.nome, 'it') || (a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function trovaSituazione(giorno: string, prenotazioni: PrenotazioneGiorno[]): Situazione | null {
  const partenze = new Map<string, string>();
  const arrivi = new Set<string>();
  for (const p of prenotazioni) {
    if (p.checkout === giorno) partenze.set(p.alloggioId, p.alloggio);
    if (p.checkin === giorno) arrivi.add(p.alloggioId);
  }
  const conPartenza = [...partenze].map(([id, nome]) => ({ id, nome })).sort(perNome);
  const cambi = conPartenza.filter((a) => arrivi.has(a.id));
  if (cambi.length >= 2 || conPartenza.length >= 3) return { giorno, tipo: 'carico', alloggi: conPartenza, priorita: cambi };
  if (cambi.length === 1) return { giorno, tipo: 'cambio', alloggi: cambi, priorita: [] };
  return null;
}

// ── Testi approvati ──────────────────────────────────────────────────────────

/** «al Tulipano», «alla Stanza Rosa», «al Primo Piano». */
export function alAlloggio(nome: string): string {
  const n = nome.trim();
  if (/^il\s/i.test(n)) return `al ${n.slice(3)}`;
  if (/^la\s/i.test(n)) return `alla ${n.slice(3)}`;
  if (/^lo\s/i.test(n)) return `allo ${n.slice(3)}`;
  if (/^l'/i.test(n)) return `all'${n.slice(2)}`;
  if (/^(stanza|camera|casa|villa|suite)\b/i.test(n)) return `alla ${n}`;
  return `al ${n}`;
}

export function elenco(nomi: string[]): string {
  if (nomi.length <= 1) return nomi.join('');
  return `${nomi.slice(0, -1).join(', ')} e ${nomi[nomi.length - 1]}`;
}

export function testoMessaggio(s: Pick<Situazione, 'giorno' | 'tipo' | 'alloggi' | 'priorita'>, adesso: Date = new Date()): string {
  const q = quando(s.giorno, adesso);
  if (s.tipo === 'cambio') {
    return `Ciao mamma ❤️ ${q} ${alAlloggio(s.alloggi[0].nome)} c'è un cambio: partenza in mattinata, con check-out entro le ${ORA_CHECKOUT}, `
      + `e nuovo arrivo nel pomeriggio, con check-in dalle ${ORA_CHECKIN}. Quando riesci, dai priorità alla pulizia di questa stanza. Grazie!`;
  }
  const nomi = s.alloggi.map((a) => a.nome);
  const parti = s.priorita.length ? ` Se riesci, parti da ${elenco(s.priorita.map((a) => a.nome))}.` : '';
  return `Ciao mamma ❤️ ${q} ci sono ${nomi.length} partenze: ${elenco(nomi)}. Check-out entro le ${ORA_CHECKOUT} per tutti, è una giornata carica.${parti} Grazie!`;
}

// ── Token HMAC ───────────────────────────────────────────────────────────────

/** Contenuto firmato. Chiavi corte e ordine fisso: stessi dati → stesso token. */
type Carico = { v: 1; g: string; t: TipoSituazione; a: [string, string][]; p: [string, string][]; e: number };

const b64u = (b: Buffer) => b.toString('base64url');

function firma(segreto: string, corpo: string): string {
  return b64u(createHmac('sha256', segreto).update(corpo).digest());
}

export const LUNGHEZZA_MINIMA_SEGRETO = 32;

export function firmaToken(s: Situazione, segreto: string): string {
  if (!segreto || segreto.length < LUNGHEZZA_MINIMA_SEGRETO) throw new Error('Segreto dei token mancante o troppo corto');
  const carico: Carico = {
    v: 1, g: s.giorno, t: s.tipo,
    a: [...s.alloggi].sort(perNome).map((x) => [x.id, x.nome]), // ordine fisso: stessi dati → stesso token
    p: [...s.priorita].sort(perNome).map((x) => [x.id, x.nome]),
    e: scadenzaLink(s.giorno),
  };
  const corpo = b64u(Buffer.from(JSON.stringify(carico), 'utf8'));
  return `${corpo}.${firma(segreto, corpo)}`;
}

export type TokenLetto = { situazione: Situazione; scadenza: number };

/** null = token manomesso, malformato o segreto mancante: nessun contenuto va mostrato. */
export function leggiToken(token: string, segreto: string): TokenLetto | null {
  if (!segreto || segreto.length < LUNGHEZZA_MINIMA_SEGRETO) return null;
  if (typeof token !== 'string' || token.length > 4000) return null;
  const parti = token.split('.');
  if (parti.length !== 2 || !parti[0] || !parti[1]) return null;
  const [corpo, f] = parti;
  const attesa = Buffer.from(firma(segreto, corpo));
  const data = Buffer.from(f);
  if (attesa.length !== data.length || !timingSafeEqual(attesa, data)) return null;
  let c: Carico;
  try { c = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8')); } catch { return null; }
  const coppie = (x: unknown) => Array.isArray(x) && x.every((y) => Array.isArray(y) && y.length === 2 && typeof y[0] === 'string' && typeof y[1] === 'string');
  if (!c || c.v !== 1 || !dataValida(c.g) || (c.t !== 'cambio' && c.t !== 'carico') || !coppie(c.a) || !coppie(c.p) || !Number.isInteger(c.e)) return null;
  if (c.a.length === 0 || c.e !== scadenzaLink(c.g)) return null;
  const situazione: Situazione = {
    giorno: c.g, tipo: c.t,
    alloggi: c.a.map(([id, nome]) => ({ id, nome })),
    priorita: c.p.map(([id, nome]) => ({ id, nome })),
  };
  return { situazione, scadenza: c.e };
}

export function confrontoSicuro(data: string, attesa: string): boolean {
  if (!attesa || attesa.length < LUNGHEZZA_MINIMA_SEGRETO || typeof data !== 'string') return false;
  const a = Buffer.from(attesa);
  const d = Buffer.from(data);
  return a.length === d.length && timingSafeEqual(a, d);
}
