/**
 * Pacchetto B (11/12/2026) — modulo unico dei messaggi agli ospiti.
 *
 * Puro (niente database, niente invii): testi approvati, regola delle 48 ore, formati di date e
 * importi, righe facoltative e stati reali dell'invio. Lo usano il motore delle regole
 * (src/lib/regole.ts), lo strato database (src/lib/db/messaggiOspite.ts) e le schermate.
 *
 * Principi (specifica Pacchetto B, revisione finale 11/12/2026):
 *  - nessun invio automatico: qui si PREPARA il testo; lo manda Raffaele a mano da WhatsApp;
 *  - "WhatsApp aperto" non vuol dire inviato: "Inviato" solo dopo una sua conferma esplicita;
 *  - un dato mancante non si inventa: la riga che lo contiene si omette;
 *  - orari standard per tutti gli alloggi: check-in dalle 15:00, check-out entro le 10:00.
 */

import { istanteRoma, nottiTra, oraRoma } from './tempoRoma';
import { canaleConIncasso } from './canali';

export const ORA_CHECKIN = '15:00';
export const ORA_CHECKOUT = '10:00';
/** Soglia della regola last minute, in ore prima dell'arrivo (data di check-in alle 15:00). */
export const ORE_LAST_MINUTE = 48;

// ── Fasi ─────────────────────────────────────────────────────────────────────

/** Le sette fasi. Preventivo e conferma sono azioni manuali con stato proprio; le altre cinque passano dal motore delle regole. */
export const FASI = ['preventivo', 'conferma', 'promemoria', 'istruzioni', 'durante', 'ringraziamento', 'recensione'] as const;
export type Fase = (typeof FASI)[number];
/** Fasi a tempo, gestite dal motore delle regole (colonna regole_automazione.fase). */
export const FASI_REGOLA = ['promemoria', 'istruzioni', 'durante', 'ringraziamento', 'recensione'] as const;
export type FaseRegola = (typeof FASI_REGOLA)[number];
export const eFaseRegola = (x: unknown): x is FaseRegola => (FASI_REGOLA as readonly unknown[]).includes(x);

// ── Stati reali dell'invio ───────────────────────────────────────────────────

export const STATI_INVIO = ['Da preparare', 'Preparato', 'WhatsApp aperto', 'Inviato', 'Saltato', 'Annullato'] as const;
export type StatoInvio = (typeof STATI_INVIO)[number];

/**
 * Stato reale di un'attività del motore delle regole. Gli stati salvati nel database restano quelli
 * di sempre (nessun dato da migrare) più "WhatsApp aperto":
 *   Da fare (momento non ancora arrivato) → Da preparare
 *   Da fare (momento arrivato) / Notificata → Preparato
 *   WhatsApp aperto → WhatsApp aperto        (NON inviato)
 *   Fatta → Inviato                          (solo su conferma esplicita)
 *   Saltata → Saltato · Annullata → Annullato
 */
export function statoInvioAttivita(stato: string, scadenza: Date, adesso: Date): StatoInvio {
  switch (stato) {
    case 'Da fare': return scadenza.getTime() > adesso.getTime() ? 'Da preparare' : 'Preparato';
    case 'Notificata': return 'Preparato';
    case 'WhatsApp aperto': return 'WhatsApp aperto';
    case 'Fatta': return 'Inviato';
    case 'Saltata': return 'Saltato';
    default: return 'Annullato';
  }
}

const STATI_PRENOTAZIONE_ANNULLATA = ['Cancellata', 'Cancellata con penale', 'No-show'];

/**
 * Stato reale della conferma all'ospite (salvato sulla prenotazione). `preparataIl` è l'ultima versione
 * preparata: all'attivazione, oppure dopo una modifica di date/alloggio/ospiti/importo. Un invio o
 * un'apertura di WhatsApp PRECEDENTI all'ultima preparazione riguardano la versione vecchia: la nuova
 * torna "Preparato" (si rimanda solo con un'azione esplicita di Raffaele, mai da sola).
 */
export function statoInvioConferma(p: { stato: string; preparataIl?: Date | null; waApertoIl: Date | null; inviataIl: Date | null }): StatoInvio {
  const dopo = (x: Date | null) => !!x && (!p.preparataIl || x.getTime() >= p.preparataIl.getTime());
  if (dopo(p.inviataIl)) return 'Inviato';
  if (STATI_PRENOTAZIONE_ANNULLATA.includes(p.stato)) return 'Annullato';
  if (p.stato !== 'Attiva') return 'Da preparare'; // "In attesa di conferma": la conferma non si prepara
  if (!p.preparataIl && !p.inviataIl) return 'Da preparare';
  return dopo(p.waApertoIl) ? 'WhatsApp aperto' : 'Preparato';
}

/** Stato reale dell'invio di un preventivo (lo stato 'Inviato' del preventivo si mette solo a mano). */
export function statoInvioPreventivo(p: { stato: string; waApertoIl: Date | null; inviatoIl: Date | null }): StatoInvio {
  if (p.stato === 'Inviato' || p.stato === 'Accettato' || p.inviatoIl) return 'Inviato';
  if (p.stato === 'Rifiutato' || p.stato === 'Scaduto') return 'Annullato';
  return p.waApertoIl ? 'WhatsApp aperto' : 'Preparato';
}

// ── Regola delle 48 ore ──────────────────────────────────────────────────────

export type CondizioneCancellazione = 'gratuita' | 'last-minute';

/** Istante di arrivo: data di check-in alle 15:00, ora italiana. */
export const istanteArrivo = (checkin: string): Date => istanteRoma(checkin, ORA_CHECKIN);

/**
 * Condizione di cancellazione, calcolata dal momento in cui la prenotazione è stata confermata e
 * attivata (MAI dalla data del preventivo) rispetto all'arrivo: più di 48 ore → cancellazione
 * gratuita fino a 48 ore prima; 48 ore o meno (esattamente 48 incluse) → last minute.
 */
export function condizioneCancellazione(confermataIl: Date, checkin: string): CondizioneCancellazione {
  const mancano = istanteArrivo(checkin).getTime() - confermataIl.getTime();
  return mancano > ORE_LAST_MINUTE * 3600_000 ? 'gratuita' : 'last-minute';
}

export const RIGA_CANCELLAZIONE_GRATUITA = '✅ Cancellazione gratuita fino a 48 ore prima dell\'arrivo.';
export const RIGA_LAST_MINUTE = '⚠️ Prenotazione last minute: non è prevista la cancellazione gratuita.';
export const rigaCancellazione = (c: CondizioneCancellazione) => (c === 'gratuita' ? RIGA_CANCELLAZIONE_GRATUITA : RIGA_LAST_MINUTE);

/**
 * Riga sulla cancellazione per il PREVENTIVO (testo semplice, come il resto del preventivo).
 * Il preventivo non promette condizioni non ancora verificate: se all'arrivo mancano già 48 ore o
 * meno, qualunque conferma sarà last minute e lo si dice; altrimenti si indica la regola generale e
 * che la condizione definitiva si stabilisce alla conferma.
 */
export function rigaCancellazionePreventivo(checkin: string, adesso: Date): string {
  if (condizioneCancellazione(adesso, checkin) === 'last-minute') {
    return 'Prenotazione last minute: non è prevista la cancellazione gratuita.';
  }
  return 'Cancellazione gratuita fino a 48 ore prima dell\'arrivo, se la prenotazione è confermata più di 48 ore prima dell\'arrivo: la condizione definitiva è indicata nella conferma.';
}

// ── Formati ──────────────────────────────────────────────────────────────────

const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];

/** "2026-12-20" → "20 dicembre 2026" */
export function dataLunga(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MESI[m - 1]} ${y}`;
}
/** "2026-12-20" → "domenica 20 dicembre" */
export function dataConGiorno(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return `${GIORNI[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MESI[m - 1]}`;
}
/** 180 → "180"; 180.5 → "180,50" (il simbolo € lo mette il testo). */
export function euro(n: number): string {
  const intero = Math.abs(n - Math.round(n)) < 0.005;
  return n.toLocaleString('it-IT', { minimumFractionDigits: intero ? 0 : 2, maximumFractionDigits: intero ? 0 : 2 });
}
export const ospitiTesto = (n: number) => `${n} ${n === 1 ? 'ospite' : 'ospiti'}`;

// ── Modelli con righe facoltative ────────────────────────────────────────────

/**
 * Riempie un modello di messaggio. Regole:
 *  - `{nome}`: segnaposto; se è sconosciuto o vuoto il testo non è valido (`mancanti`), tranne `emoji`;
 *  - una riga tutta tra parentesi quadre `[ ... ]` è FACOLTATIVA: resta solo se ogni segnaposto al
 *    suo interno ha un valore, altrimenti sparisce (mai segnaposto visibili all'ospite);
 *  - `{?nome}` dentro una riga facoltativa è una condizione: non scrive nulla, ma la riga resta solo
 *    se il valore c'è.
 */
export function riempiModelloFase(modello: string, vars: Record<string, string>): { testo: string; mancanti: string[] } {
  const mancanti: string[] = [];
  const out: string[] = [];
  for (const riga of modello.replace(/\r\n/g, '\n').split('\n')) {
    const t = riga.trim();
    const facoltativa = t.length >= 2 && t.startsWith('[') && t.endsWith(']');
    const corpo = facoltativa ? t.slice(1, -1) : riga;
    let vuoto = false;
    const testo = corpo.replace(/\{(\??)([a-z_]+)\}/g, (_m, cond: string, nome: string) => {
      const v = vars[nome];
      if (v === undefined) { mancanti.push(nome); return ''; } // segnaposto sconosciuto: sempre un errore
      if (v.trim() === '') {
        if (facoltativa) vuoto = true;
        else if (nome !== 'emoji') mancanti.push(nome);
        return '';
      }
      return cond ? '' : v;
    });
    if (facoltativa && vuoto) continue;
    out.push(testo);
  }
  return { testo: pulisciTesto(out.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()), mancanti };
}

// ── Dati dell'alloggio (solo database) ───────────────────────────────────────

export type DatiAlloggioMessaggi = {
  nome: string;
  indirizzo: string | null;         // immobili.indirizzo
  haSelfCheckin: boolean;
  emoji: string | null;
  messaggioGuida: string | null;
  checkinGuideUrl: string | null;
  infoGuideUrl: string | null;
  linkRecensione: string | null;
  istruzioniAccesso: string | null;
  parcheggio: string | null;
  referenteCheckin: string | null;
  wifiSsid: string | null;
  wifiPassword: string | null;
};

const v = (x: string | null | undefined) => (x ?? '').trim();

// ── Testi approvati (specifica §6, con la correzione finale §2 per "durante") ──

/** Testi delle cinque fasi a tempo: diventano il modello delle regole installate (modificabile dal gestionale). */
export const MODELLI_FASE = {
  promemoria: [
    'Ciao {nome} 👋',
    'Ti aspettiamo {data_arrivo_relativa} a {alloggio} 🏡',
    '🕒 Check-in dalle {ora_checkin}',
    '[💳 Saldo da versare all\'arrivo: {saldo} €]',
    '[{?documenti_mancanti}🪪 Per il check-in ci servono i documenti di tutti gli ospiti: puoi inviarceli qui in chat.]',
    'A presto!',
  ].join('\n'),
  istruzioniSelf: [
    'Ciao {nome} 👋',
    'Ecco le istruzioni per il check-in a {alloggio} 🏡',
    '📍 {indirizzo}',
    '🕒 Arrivo dalle {ora_checkin}, partenza entro le {ora_checkout}',
    '🔑 {istruzioni_accesso}',
    '[📶 Wi-Fi: {wifi_ssid} · Password: {wifi_password}]',
    '[🚗 {parcheggio}]',
    '[📖 Guida completa: {checkin_guide_url}]',
    'Buon soggiorno!',
  ].join('\n'),
  istruzioniReferente: [
    'Ciao {nome} 👋',
    'Ecco le istruzioni per il check-in a {alloggio} 🏡',
    '📍 {indirizzo}',
    '🕒 Arrivo dalle {ora_checkin}, partenza entro le {ora_checkout}',
    '🔑 Al tuo arrivo ti accoglie {referente_checkin} per la consegna delle chiavi: scrivici qui quando sei in zona, così ci organizziamo.',
    '[🚗 {parcheggio}]',
    '[📖 Guida completa: {checkin_guide_url}]',
    'Buon soggiorno!',
  ].join('\n'),
  durante: [
    'Ciao {nome} 👋',
    'Come va il soggiorno a {alloggio}? 🏡',
    '[{messaggio_guida}]',
    'Se ti serve qualcosa, scrivici pure qui. Buona permanenza!',
  ].join('\n'),
  ringraziamento: [
    'Ciao {nome} 👋',
    'Grazie per aver soggiornato a {alloggio} 🏡',
    'Speriamo tu ti sia trovato bene. A presto!',
  ].join('\n'),
  recensione: [
    'Ciao {nome} 👋',
    'Se il soggiorno a {alloggio} ti è piaciuto, ci aiuteresti molto con una recensione ⭐',
    '👉 {link_recensione}',
    'Grazie mille!',
  ].join('\n'),
} as const;

/**
 * Istruzioni di check-in: UNA sola regola (la vecchia "Link ospite il giorno prima dell'arrivo", convertita
 * mantenendo il suo identificativo) con le due varianti nello stesso testo, separate da questa riga.
 * Sopra: self check-in; sotto: consegna delle chiavi. La variante si sceglie dall'alloggio (ha_self_checkin).
 * Così non possono esistere due regole che preparano le istruzioni per la stessa prenotazione.
 */
export const SEPARATORE_VARIANTE_CONSEGNA = '----- variante consegna chiavi (alloggi senza self check-in) -----';
export const MODELLO_ISTRUZIONI = [MODELLI_FASE.istruzioniSelf, SEPARATORE_VARIANTE_CONSEGNA, MODELLI_FASE.istruzioniReferente].join('\n');

/** Parte del modello istruzioni da usare per l'alloggio. Senza separatore: lo stesso testo per tutti. */
export function varianteIstruzioni(modello: string, haSelfCheckin: boolean | undefined): string {
  const i = modello.indexOf(SEPARATORE_VARIANTE_CONSEGNA);
  if (i < 0) return modello;
  return (haSelfCheckin ? modello.slice(0, i) : modello.slice(i + SEPARATORE_VARIANTE_CONSEGNA.length)).trim();
}

/** Testo della conferma (§6.2). Totale, caparra e cancellazione si omettono dove non pertinenti. */
export const MODELLO_CONFERMA = [
  'Ciao {nome} 👋',
  'La tua prenotazione a {alloggio} è confermata 🏡',
  '📅 Arrivo: {data_checkin} dalle {ora_checkin}',
  '📅 Partenza: {data_checkout} entro le {ora_checkout}',
  '👥 {ospiti_testo}',
  '[💶 Totale: {totale} €]',
  '[💳 Caparra ricevuta: {caparra} € · Saldo all\'arrivo: {saldo} €]',
  '[{cancellazione}]',
  '[📄 Conferma: {link_conferma}]',
  '{chiusura}',
].join('\n');

/**
 * Righe di incasso diretto (totale, caparra, saldo) solo dove il pagamento lo gestisce Raffaele: regola unica
 * di src/lib/canali.ts (Diretto e "No Tax" sì; Airbnb/Booking no, incassano loro).
 */
export const conIncassoDiretto = (canale: string) => canaleConIncasso(canale);
/** Canali con proprie regole di cancellazione: la riga delle 48 ore non si mette (vale la politica della piattaforma). */
export const CANALI_CON_POLITICA_PROPRIA = ['Airbnb', 'Booking'];

export type DatiConferma = {
  ospiteNome: string;
  alloggio: DatiAlloggioMessaggi;
  checkin: string;
  checkout: string;
  numeroOspiti: number;
  canale: string;
  lordo: number;
  /** Somma dei pagamenti di tipo Caparra (al netto dei rimborsi non si tocca: è "ricevuta"). */
  caparraRicevuta: number;
  /** Totale versato finora (caparre + saldi − rimborsi). */
  versato: number;
  confermataIl: Date;
  linkConferma: string | null;
};

/** Le istruzioni arrivano "il giorno prima" solo se la conferma precede quel momento (−1 giorno alle 10:00). */
export function istruzioniImmediate(confermataIl: Date, momentoIstruzioni: Date): boolean {
  return confermataIl.getTime() >= momentoIstruzioni.getTime();
}

export function variabiliConferma(d: DatiConferma, momentoIstruzioni: Date): Record<string, string> {
  const conIncasso = conIncassoDiretto(d.canale);
  const saldo = Math.max(0, d.lordo - d.versato);
  return {
    nome: v(d.ospiteNome).split(/\s+/)[0] ?? '',
    alloggio: d.alloggio.nome,
    data_checkin: dataLunga(d.checkin),
    data_checkout: dataLunga(d.checkout),
    ora_checkin: ORA_CHECKIN,
    ora_checkout: ORA_CHECKOUT,
    ospiti_testo: ospitiTesto(d.numeroOspiti),
    totale: conIncasso && d.lordo > 0 ? euro(d.lordo) : '',
    caparra: conIncasso && d.caparraRicevuta > 0.005 ? euro(d.caparraRicevuta) : '',
    saldo: conIncasso && d.caparraRicevuta > 0.005 ? euro(saldo) : '',
    cancellazione: CANALI_CON_POLITICA_PROPRIA.includes(d.canale) ? '' : rigaCancellazione(condizioneCancellazione(d.confermataIl, d.checkin)),
    link_conferma: v(d.linkConferma),
    // Se le istruzioni partono subito (conferma dopo −1 giorno 10:00 o il giorno stesso) la frase "il giorno prima" sarebbe falsa: si omette.
    chiusura: istruzioniImmediate(d.confermataIl, momentoIstruzioni) ? 'A presto!' : 'Il giorno prima dell\'arrivo ti mando le istruzioni per il check-in. A presto!',
  };
}

export function testoConferma(d: DatiConferma, momentoIstruzioni: Date): { testo: string; mancanti: string[] } {
  return riempiModelloFase(MODELLO_CONFERMA, variabiliConferma(d, momentoIstruzioni));
}

// ── Preventivo (testo attuale; corretta solo la riga sulla cancellazione) ───

export type DatiPreventivo = {
  ospiteNome: string | null;
  alloggio: string;
  checkin: string;
  checkout: string;
  numeroOspiti: number;
  totale: number;
  sconto: number;
  validoOre: number;
  /** Pagina del preventivo per l'ospite (/p/{id}). */
  link: string;
};

/** "1471.5" → "1.471,50 €" (stesso formato degli importi del gestionale). */
const euroPreventivo = (n: number) => {
  const [i, d] = Math.abs(n).toFixed(2).split('.');
  return `${n < -0.004 ? '-' : ''}${i.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${d}\u00a0€`;
};
const dataBreve = (iso: string) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };

/**
 * Testo WhatsApp del preventivo: UNO solo, usato dal salvataggio e dall'elenco Preventivi (prima erano due
 * testi diversi scritti nelle schermate). Resta il testo attuale, senza emoji "astrali" (in passato sono
 * arrivate rotte), con la riga delle 48 ore del Pacchetto B. Il saluto segue l'ora italiana.
 */
export function testoPreventivo(d: DatiPreventivo, adesso: Date): string {
  const saluto = Number(oraRoma(adesso).slice(0, 2)) < 14 ? 'Buongiorno' : 'Buonasera';
  const primo = v(d.ospiteNome).split(/\s+/)[0] ?? '';
  const n = nottiTra(d.checkin, d.checkout);
  return pulisciTesto([
    `${saluto}${primo ? ' ' + primo : ''}! Sono Raffaele di *Salzillo Hospitality*.`,
    ``,
    `Ecco il tuo preventivo per *${d.alloggio}*:`,
    `${dataBreve(d.checkin)} → ${dataBreve(d.checkout)} (${n} nott${n === 1 ? 'e' : 'i'}, ${ospitiTesto(d.numeroOspiti)})`,
    `Totale: *${euroPreventivo(d.totale)}*${d.sconto > 0 ? ` (sconto −${euroPreventivo(d.sconto)})` : ''}`,
    ``,
    `Le date restano riservate per te per le prossime ${d.validoOre} or${d.validoOre === 1 ? 'a' : 'e'}. ${rigaCancellazionePreventivo(d.checkin, adesso)}`,
    ``,
    `Tutti i dettagli qui: ${d.link}`,
  ].join('\n'));
}

/**
 * Codifica: toglie i mezzi caratteri rimasti soli (metà di un'emoji tagliata), che WhatsApp mostra come "�".
 * Le emoji intere restano intatte.
 */
export function pulisciTesto(s: string): string {
  return s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '').normalize('NFC');
}

// ── Validazione dei campi dell'alloggio (schermata Immobili) ─────────────────

const LIMITI: Record<string, number> = {
  linkRecensione: 500, infoGuideUrl: 500, checkinGuideUrl: 500,
  istruzioniAccesso: 2000, parcheggio: 500, referenteCheckin: 200, messaggioGuida: 1000, emoji: 16,
};
const CAMPI_URL = ['linkRecensione', 'infoGuideUrl', 'checkinGuideUrl'];

/** Un numero di telefono: 6 o più cifre di fila, anche separate da spazi, punti, trattini o col +. */
export const contieneTelefono = (s: string) => /(?:\+?\d[\s.\-/]?){6,}/.test(s);

/**
 * Controlla i campi dei messaggi inviati dalla schermata Immobili. Restituisce un messaggio d'errore
 * leggibile oppure null. Campi assenti (undefined) o svuotati ('') sono sempre validi.
 */
export function erroreCampiAlloggio(d: Record<string, unknown>): string | null {
  for (const [k, max] of Object.entries(LIMITI)) {
    const x = d[k];
    if (x === undefined || x === null || x === '') continue;
    if (typeof x !== 'string') return `Valore non valido per ${k}`;
    if (x.length > max) return `Testo troppo lungo (${k}: massimo ${max} caratteri)`;
    if (CAMPI_URL.includes(k)) {
      let u: URL;
      try { u = new URL(x.trim()); } catch { return `Link non valido: deve iniziare con https:// (${k})`; }
      if (u.protocol !== 'https:') return `Il link deve iniziare con https:// (${k})`;
    }
  }
  if (typeof d.referenteCheckin === 'string' && contieneTelefono(d.referenteCheckin)) {
    return 'Nel referente check-in metti solo il nome e come avviene la consegna delle chiavi, senza numeri di telefono.';
  }
  const mn = d.impostaSoggiornoMaxNotti;
  if (mn !== undefined && mn !== null && mn !== '') {
    const n = Number(mn);
    if (!Number.isInteger(n) || n < 0 || n > 365) return 'Tetto notti della tassa di soggiorno: un numero intero tra 0 e 365 (0 = nessun tetto).';
  }
  return null;
}
