/**
 * Motore di regole per promemoria e messaggi (nucleo puro, senza database: si prova con i test).
 *
 * Modello preso da Guesty/Hospitable: una regola dice "quando succede EVENTO, dopo/prima di N
 * giorni, a una certa ORA, se la prenotazione rispetta i FILTRI, prepara questa AZIONE con questo
 * MODELLO di testo". Per ogni soggiorno e ogni regola esiste al massimo una attività pianificata
 * (identificata da regola + alloggio + data di check-in, che è unica tra le prenotazioni attive
 * grazie al vincolo anti-sovrapposizione).
 *
 * Comportamento voluto (come nei PMS professionali):
 *  - se una prenotazione cambia date, le attività non ancora fatte si RIPROGRAMMANO da sole;
 *  - se si cancella, quelle non ancora fatte si ANNULLANO; se si riattiva, tornano;
 *  - un'attività già fatta o saltata non viene mai riaperta;
 *  - se una regola nasce (o una prenotazione arriva) quando l'ora è già passata: se il momento
 *    "prima dell'evento" è ancora utile (es. messaggio di benvenuto e l'arrivo è oggi o dopo) diventa
 *    da fare subito, altrimenti viene SALTATA (niente messaggi fuori tempo massimo).
 *
 * Pacchetto B (11/12/2026) — regole con una FASE (promemoria, istruzioni, durante, ringraziamento,
 * recensione): testi del modulo unico (src/lib/messaggiOspite.ts) con righe facoltative, attività
 * legata alla PRENOTAZIONE (se cambiano le date si sposta, e una fase già inviata non si rimanda mai),
 * tempistiche intelligenti (promemoria saltato senza recupero se la conferma arriva dopo il suo
 * momento, istruzioni subito se la conferma arriva dopo −1 giorno, "durante" solo da 2 notti in su).
 * Le regole senza fase funzionano esattamente come prima.
 *
 * Nessun messaggio parte da solo verso gli ospiti: l'azione produce un promemoria con il testo
 * già pronto (e il link WhatsApp precompilato); lo invia Raffaele con un tocco.
 */

import { aggiungiGiorni, dataRoma, fineGiornoRoma, istanteRoma, nottiTra } from './tempoRoma';
import { canaleConIncasso } from './canali';
import {
  ORA_CHECKIN, ORA_CHECKOUT, dataConGiorno, dataLunga, eFaseRegola, euro, ospitiTesto, riempiModelloFase, statoInvioAttivita, varianteIstruzioni,
  type DatiAlloggioMessaggi, type FaseRegola, type StatoInvio,
} from './messaggiOspite';

// Date e fuso orario (Europe/Rome): stanno in src/lib/tempoRoma.ts, riesportate qui con gli stessi nomi.
export { aggiungiGiorni, dataRoma, fineGiornoRoma, istanteRoma, nottiTra };

export const EVENTI = ['Conferma prenotazione', 'Check-in', 'Check-out'] as const;
export type EventoRegola = (typeof EVENTI)[number];

export const AZIONI = ['Messaggio ospite', 'Promemoria per me'] as const;
export type AzioneRegola = (typeof AZIONI)[number];

/** Punto 11 (23/11/2026): una regola può valere solo se una condizione è vera per quella prenotazione.
 *  Pacchetto B: variante del check-in (self o con referente) e "solo prenotazioni dirette". */
export const CONDIZIONI = [
  'documenti-mancanti', 'caparra-da-incassare', 'saldo-da-incassare',
  'self-checkin', 'consegna-chiavi', 'solo-prenotazioni-dirette',
] as const;
export type CondizioneRegola = (typeof CONDIZIONI)[number];
export const ETICHETTE_CONDIZIONE: Record<CondizioneRegola, string> = {
  'documenti-mancanti': 'solo se mancano i documenti',
  'caparra-da-incassare': 'solo se la caparra non è stata incassata',
  'saldo-da-incassare': 'solo se resta un saldo da incassare',
  'self-checkin': 'solo alloggi con self check-in',
  'consegna-chiavi': 'solo alloggi con consegna delle chiavi',
  'solo-prenotazioni-dirette': 'solo prenotazioni dirette (non Airbnb/Booking)',
};
/**
 * Pacchetto B: caparra e saldo valgono solo dove il pagamento lo gestisce Raffaele. La regola è UNA, quella di
 * src/lib/canali.ts (Diretto e "No Tax" sì, Airbnb/Booking no): prima qui "No Tax" era trattato come senza incasso,
 * in contrasto con il resto del gestionale (documenti, dashboard pagamenti).
 */
const senzaIncasso = (canale: string) => !canaleConIncasso(canale);
/** Piattaforme con un proprio sistema (recensioni, cancellazioni). */
const PIATTAFORME = ['Airbnb', 'Booking'];

export type StatoAttivita = 'Da fare' | 'Notificata' | 'WhatsApp aperto' | 'Fatta' | 'Saltata' | 'Annullata';
/** "WhatsApp aperto" resta aperta: aprire WhatsApp non vuol dire aver inviato. */
export const STATI_APERTI: readonly StatoAttivita[] = ['Da fare', 'Notificata', 'WhatsApp aperto'];

export type Regola = {
  id: string;
  nome: string;
  attiva: boolean;
  evento: EventoRegola;
  /** Giorni rispetto all'evento: negativo = prima, 0 = lo stesso giorno, positivo = dopo. */
  offsetGiorni: number;
  /** Ora locale (Europe/Rome) in formato HH:MM. */
  ora: string;
  azione: AzioneRegola;
  /** Testo con segnaposto tra graffe: vedi `SEGNAPOSTO` (e `SEGNAPOSTO_FASE` per le regole con fase). */
  modello: string;
  alloggioId: string | null;
  canale: string | null;
  minNotti: number | null;
  /** Solo se la condizione è vera la regola produce l'attività (vedi `condizioneVera`). */
  condizione?: CondizioneRegola | null;
  /** Pacchetto B: fase del messaggio ospite. Assente/null = regola classica, comportamento di sempre. */
  fase?: FaseRegola | null;
};

export type Soggiorno = {
  prenotazioneId: string;
  alloggioId: string;
  alloggioNome: string;
  checkin: string;   // AAAA-MM-GG
  checkout: string;
  canale: string;
  ospiteNome: string;
  ospiteCognome: string;
  telefono: string | null;
  creatoIl: Date;
  /** Email dell'ospite: alternativa al telefono per i messaggi. */
  email?: string | null;
  /** Per le condizioni: documenti d'identità o schedine presenti; caparra incassata; saldo ancora da incassare (in euro). */
  documentiCaricati?: boolean;
  caparraIncassata?: boolean;
  saldoResiduo?: number;
  /** Pacchetto B: stato della prenotazione ('Attiva' | 'In attesa di conferma'), momento di conferma, ospiti, variante check-in. */
  stato?: string;
  confermataIl?: Date;
  numeroOspiti?: number;
  haSelfCheckin?: boolean;
};

export type AttivitaEsistente = {
  id: string;
  regolaId: string;
  alloggioId: string;
  checkin: string;
  scadenza: Date;
  stato: StatoAttivita;
  testo: string;
  /** Pacchetto B: le attività delle regole con fase si ritrovano per prenotazione. */
  prenotazioneId?: string | null;
};

export type Operazione =
  | {
    tipo: 'scrivi';
    /** Se presente aggiorna la riga esistente (anche per riaprirla o spostarla), altrimenti la crea. */
    id?: string;
    regolaId: string; alloggioId: string; checkin: string; checkout: string;
    prenotazioneId: string; ospiteNome: string; telefono: string | null;
    scadenza: Date;
    /** Assente = lascia lo stato com'è (es. cambia solo il testo di un'attività già notificata). */
    stato?: 'Da fare' | 'Saltata'; testo: string; azione: AzioneRegola;
  }
  | { tipo: 'annulla'; id: string };

/** Segnaposto disponibili nei modelli di testo delle regole classiche. */
export const SEGNAPOSTO = [
  'nome', 'cognome', 'alloggio', 'checkin', 'checkout', 'notti',
  'messaggio_guida', 'emoji', 'link_info', 'link_checkin',
] as const;

/** Segnaposto delle regole con fase (Pacchetto B): dati presi solo dal database. Righe tra [ ] facoltative. */
export const SEGNAPOSTO_FASE = [
  'nome', 'cognome', 'alloggio', 'emoji', 'data_checkin', 'data_checkout', 'data_arrivo_relativa', 'ora_checkin', 'ora_checkout',
  'notti', 'ospiti_testo', 'saldo', 'documenti_mancanti', 'indirizzo', 'istruzioni_accesso', 'referente_checkin', 'parcheggio',
  'wifi_ssid', 'wifi_password', 'checkin_guide_url', 'info_guide_url', 'link_recensione', 'messaggio_guida',
] as const;

// ── Regola → scadenza, filtri, testo ─────────────────────────────────────────

export function dataEvento(regola: Pick<Regola, 'evento'>, s: Pick<Soggiorno, 'checkin' | 'checkout' | 'creatoIl'>): string {
  if (regola.evento === 'Check-in') return s.checkin;
  if (regola.evento === 'Check-out') return s.checkout;
  return dataRoma(s.creatoIl);
}

export function scadenzaRegola(regola: Pick<Regola, 'evento' | 'offsetGiorni' | 'ora'>, s: Pick<Soggiorno, 'checkin' | 'checkout' | 'creatoIl'>): Date {
  return istanteRoma(aggiungiGiorni(dataEvento(regola, s), regola.offsetGiorni), regola.ora);
}

/** La condizione della regola è vera per questa prenotazione? Senza condizione: sempre. Dati non noti = condizione non vera (meglio un messaggio in meno che uno sbagliato). */
export function condizioneVera(cond: CondizioneRegola | null | undefined, s: Soggiorno): boolean {
  if (!cond) return true;
  if (cond === 'documenti-mancanti') return s.documentiCaricati === false;
  if (cond === 'self-checkin') return s.haSelfCheckin === true;
  if (cond === 'consegna-chiavi') return s.haSelfCheckin === false;
  if (cond === 'solo-prenotazioni-dirette') return !PIATTAFORME.includes(s.canale);
  if (senzaIncasso(s.canale)) return false;
  if (cond === 'caparra-da-incassare') return s.caparraIncassata === false;
  return (s.saldoResiduo ?? 0) > 0.005;
}

/** Perché una condizione NON è vera (per spiegarlo all'utente). */
export function motivoCondizioneFalsa(cond: CondizioneRegola, s: Soggiorno): string {
  if (cond === 'documenti-mancanti') return s.documentiCaricati === undefined ? 'stato dei documenti non noto' : 'documenti già caricati';
  if (cond === 'self-checkin') return 'alloggio con consegna delle chiavi';
  if (cond === 'consegna-chiavi') return 'alloggio con self check-in';
  if (cond === 'solo-prenotazioni-dirette') return `prenotazione ${s.canale}: per ora solo prenotazioni dirette`;
  if (senzaIncasso(s.canale)) return `pagamento gestito da ${s.canale}, non serve`;
  if (cond === 'caparra-da-incassare') return s.caparraIncassata === undefined ? 'stato della caparra non noto' : 'caparra già incassata';
  return 'nessun saldo da incassare';
}

export function rispettaFiltri(regola: Regola, s: Soggiorno): boolean {
  if (!regola.attiva) return false;
  if (!condizioneVera(regola.condizione, s)) return false;
  if (regola.alloggioId && regola.alloggioId !== s.alloggioId) return false;
  if (regola.canale && regola.canale !== s.canale) return false;
  if (regola.minNotti && nottiTra(s.checkin, s.checkout) < regola.minNotti) return false;
  return true;
}

/**
 * Pacchetto B: casi in cui una regola non riguarda proprio la prenotazione (niente attività, e se ce
 * n'era una aperta si annulla). Restituisce il motivo, o null.
 *  - "In attesa di conferma": nessun messaggio all'ospite finché non è confermata;
 *  - "durante il soggiorno" con una sola notte: la mattina dopo è già il giorno della partenza.
 */
export function esclusione(regola: Pick<Regola, 'azione' | 'fase'>, s: Soggiorno): string | null {
  if (regola.azione === 'Messaggio ospite' && s.stato === 'In attesa di conferma') return 'prenotazione in attesa di conferma';
  if (regola.fase === 'durante' && nottiTra(s.checkin, s.checkout) < 2) return 'soggiorno di una notte: la mattina dopo è già la partenza';
  return null;
}

export const regolaApplicabile = (regola: Regola, s: Soggiorno) => rispettaFiltri(regola, s) && !esclusione(regola, s);

/**
 * Pacchetto B: la fase che una regola copre davvero. Per le regole con fase è la loro; per due vecchie regole
 * classiche è quella che fanno già: "Link ospite il giorno prima dell'arrivo" (messaggio all'ospite il giorno
 * prima del check-in) = istruzioni; un messaggio all'ospite dopo il check-out che parla di recensione =
 * recensione. Serve a impedire che una vecchia e una nuova regola preparino lo stesso messaggio.
 */
export function faseEffettiva(r: Pick<Regola, 'fase' | 'evento' | 'offsetGiorni' | 'azione' | 'nome' | 'modello'>): FaseRegola | null {
  if (r.fase) return r.fase;
  if (r.azione !== 'Messaggio ospite') return null;
  if (r.evento === 'Check-in' && r.offsetGiorni === -1) return 'istruzioni';
  if (r.evento === 'Check-out' && /recension/i.test(`${r.nome}\n${r.modello}`)) return 'recensione';
  return null;
}

/** Regole attive che coprono una fase già coperta da una regola precedente nell'elenco (da ignorare). */
export function regoleDoppione(regole: Regola[]): Set<string> {
  const prese = new Set<FaseRegola>(); const doppione = new Set<string>();
  for (const r of regole) {
    const f = r.attiva ? faseEffettiva(r) : null;
    if (!f) continue;
    if (prese.has(f)) doppione.add(r.id); else prese.add(f);
  }
  return doppione;
}

/** Nome di un'altra regola ATTIVA che copre già la stessa fase di `candidata` (se attiva), altrimenti null. */
export function conflittoFase(regole: Regola[], candidata: Regola): string | null {
  const f = candidata.attiva ? faseEffettiva(candidata) : null;
  if (!f) return null;
  return regole.find((r) => r.id !== candidata.id && r.attiva && faseEffettiva(r) === f)?.nome ?? null;
}

export type ExtraSoggiorno = {
  messaggioGuida?: string; emoji?: string; linkInfo?: string; linkCheckin?: string;
  /** Pacchetto B: dati dell'alloggio letti dal database, per le regole con fase. */
  alloggio?: DatiAlloggioMessaggi;
};

const ggmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

export function variabiliSoggiorno(s: Soggiorno, extra: ExtraSoggiorno = {}): Record<string, string> {
  return {
    nome: s.ospiteNome.trim(),
    cognome: s.ospiteCognome.trim(),
    alloggio: s.alloggioNome,
    checkin: ggmm(s.checkin),
    checkout: ggmm(s.checkout),
    notti: String(nottiTra(s.checkin, s.checkout)),
    messaggio_guida: extra.messaggioGuida ?? '',
    emoji: extra.emoji ?? '',
    link_info: extra.linkInfo ?? '',
    link_checkin: extra.linkCheckin ?? '',
  };
}

/** Variabili delle regole con fase: SOLO dati del database (nessun ripiego sui testi scritti nel codice). */
export function variabiliFase(s: Soggiorno, a: DatiAlloggioMessaggi | undefined): Record<string, string> {
  const t = (x: string | null | undefined) => (x ?? '').trim();
  const conIncasso = !senzaIncasso(s.canale);
  return {
    nome: s.ospiteNome.trim(),
    cognome: s.ospiteCognome.trim(),
    alloggio: s.alloggioNome,
    emoji: t(a?.emoji),
    data_checkin: dataLunga(s.checkin),
    data_checkout: dataLunga(s.checkout),
    data_arrivo_relativa: dataConGiorno(s.checkin),
    ora_checkin: ORA_CHECKIN,
    ora_checkout: ORA_CHECKOUT,
    notti: String(nottiTra(s.checkin, s.checkout)),
    ospiti_testo: s.numeroOspiti ? ospitiTesto(s.numeroOspiti) : '',
    saldo: conIncasso && (s.saldoResiduo ?? 0) > 0.005 ? euro(s.saldoResiduo!) : '',
    documenti_mancanti: s.documentiCaricati === false ? 'sì' : '',
    indirizzo: t(a?.indirizzo),
    istruzioni_accesso: t(a?.istruzioniAccesso),
    referente_checkin: t(a?.referenteCheckin),
    parcheggio: t(a?.parcheggio),
    wifi_ssid: t(a?.wifiSsid),
    wifi_password: t(a?.wifiPassword),
    checkin_guide_url: t(a?.checkinGuideUrl),
    info_guide_url: t(a?.infoGuideUrl),
    link_recensione: t(a?.linkRecensione),
    messaggio_guida: t(a?.messaggioGuida),
  };
}

/** Sostituisce i segnaposto. `mancanti` elenca quelli sconosciuti o rimasti vuoti, ESCLUSO
 *  `emoji` (decorativo): un testo con segnaposto mancanti non va mai proposto così com'è. */
export function riempiModello(modello: string, vars: Record<string, string>): { testo: string; mancanti: string[] } {
  const mancanti: string[] = [];
  const testo = modello.replace(/\{([a-z_]+)\}/g, (_m, nome: string) => {
    const v = vars[nome];
    if (v === undefined || (v === '' && nome !== 'emoji')) { mancanti.push(nome); return ''; }
    return v;
  });
  return { testo: testo.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').trim(), mancanti };
}

/** Testo di una regola per un soggiorno: modello classico oppure modello di fase (righe facoltative). */
export function testoRegola(regola: Regola, s: Soggiorno, extra: ExtraSoggiorno): { testo: string; mancanti: string[] } {
  if (regola.fase === 'istruzioni') return riempiModelloFase(varianteIstruzioni(regola.modello, s.haSelfCheckin), variabiliFase(s, extra.alloggio));
  return regola.fase
    ? riempiModelloFase(regola.modello, variabiliFase(s, extra.alloggio))
    : riempiModello(regola.modello, variabiliSoggiorno(s, extra));
}

/**
 * Stato e momento di un'attività che nasce adesso (o rinasce dopo uno spostamento).
 *  - Promemoria pre-arrivo: se la prenotazione è stata confermata DOPO il suo momento → saltato,
 *    senza recupero (dati e saldo sono già nella conferma, le istruzioni arrivano il giorno dopo).
 *  - Momento passato ma azione "prima/durante" ancora utile (es. istruzioni, arrivo oggi o dopo)
 *    → da fare subito; altrimenti → saltata (niente messaggi fuori tempo massimo).
 */
export function statoIniziale(regola: Regola, s: Soggiorno, scadenza: Date, adesso: Date): { stato: 'Da fare' | 'Saltata'; scadenza: Date } {
  const oggi = dataRoma(adesso);
  if (regola.fase === 'promemoria') {
    const confermata = s.confermataIl ?? s.creatoIl;
    if (confermata.getTime() >= scadenza.getTime()) return { stato: 'Saltata', scadenza };
    if (scadenza.getTime() >= adesso.getTime()) return { stato: 'Da fare', scadenza };
    // confermata prima, ma la riconciliazione arriva in ritardo: si recupera solo in giornata
    return dataRoma(scadenza) === oggi && s.checkin > oggi ? { stato: 'Da fare', scadenza: adesso } : { stato: 'Saltata', scadenza };
  }
  if (scadenza.getTime() >= adesso.getTime()) return { stato: 'Da fare', scadenza };
  if (regola.offsetGiorni <= 0 && dataEvento(regola, s) >= oggi) return { stato: 'Da fare', scadenza: adesso };
  return { stato: 'Saltata', scadenza };
}

// ── Pianificazione (cuore del motore) ────────────────────────────────────────

const chiave = (regolaId: string, alloggioId: string, checkin: string) => `${regolaId}|${alloggioId}|${checkin}`;
const chiavePren = (regolaId: string, prenotazioneId: string) => `${regolaId}#${prenotazioneId}`;
const aperta = (stato: StatoAttivita) => (STATI_APERTI as readonly string[]).includes(stato);
/** Se per la stessa regola e prenotazione ci sono più righe, vale prima quella inviata, poi quella aperta. */
const priorita = (e: AttivitaEsistente) => (e.stato === 'Fatta' ? 3 : aperta(e.stato) ? 2 : e.stato === 'Saltata' ? 1 : 0);

/**
 * Confronta ciò che le regole prescrivono oggi con le attività già pianificate e restituisce le
 * sole operazioni necessarie (idempotente: richiamata subito dopo, restituisce una lista vuota).
 *
 * `soggiorni` = prenotazioni che occupano l'alloggio (non cancellate). `regole` = tutte le regole,
 * attive e no: quelle disattivate fanno annullare le attività aperte che avevano generato.
 */
export function pianifica(opts: {
  regole: Regola[];
  soggiorni: Soggiorno[];
  esistenti: AttivitaEsistente[];
  adesso: Date;
  extra: (s: Soggiorno) => ExtraSoggiorno;
}): Operazione[] {
  const { regole, soggiorni, esistenti, adesso } = opts;
  const perChiave = new Map(esistenti.map((e) => [chiave(e.regolaId, e.alloggioId, e.checkin), e]));
  const perPren = new Map<string, AttivitaEsistente>();
  for (const e of esistenti) {
    if (!e.prenotazioneId) continue;
    const k = chiavePren(e.regolaId, e.prenotazioneId);
    const prima = perPren.get(k);
    if (!prima || priorita(e) > priorita(prima)) perPren.set(k, e);
  }
  const prenotazioniAttuali = new Set(soggiorni.map((s) => s.prenotazioneId));
  const visitate = new Set<string>(); // id delle attività ancora prescritte
  const ops: Operazione[] = [];

  /** Attività aperta, stesse date: si riprogramma solo se la nuova scadenza è futura e diversa; si aggiorna il testo se è cambiato. */
  const aggiornaAperta = (esistente: AttivitaEsistente, base: Omit<Extract<Operazione, { tipo: 'scrivi' }>, 'tipo' | 'scadenza'>, scadenza: Date) => {
    // se è già passata si lascia com'è (altrimenti ogni passaggio la riporterebbe indietro)
    const riprogramma = scadenza.getTime() >= adesso.getTime() && scadenza.getTime() !== esistente.scadenza.getTime();
    if (riprogramma || esistente.testo !== base.testo) {
      ops.push({
        tipo: 'scrivi', ...base, id: esistente.id,
        scadenza: riprogramma ? scadenza : esistente.scadenza,
        // spostata in avanti = si riavvisa; testo cambiato dopo l'apertura di WhatsApp = va ricontrollato
        ...(riprogramma || esistente.stato === 'WhatsApp aperto' ? { stato: 'Da fare' as const } : {}),
      });
    }
  };

  // Difesa in profondità: se due regole attive coprono la stessa fase (non dovrebbe succedere: il gestionale
  // lo impedisce), prepara i messaggi solo la prima (la più vecchia); le attività aperte dell'altra si annullano.
  const doppione = regoleDoppione(regole);

  for (const regola of regole) {
    if (doppione.has(regola.id)) continue;
    for (const s of soggiorni) {
      if (!regolaApplicabile(regola, s)) continue;
      const { testo, mancanti } = testoRegola(regola, s, opts.extra(s));
      if (mancanti.length) continue; // es. alloggio senza link ospite: niente messaggio a metà

      const scadenza = scadenzaRegola(regola, s);
      const k = chiave(regola.id, s.alloggioId, s.checkin);
      const base = {
        regolaId: regola.id, alloggioId: s.alloggioId, checkin: s.checkin, checkout: s.checkout,
        prenotazioneId: s.prenotazioneId, ospiteNome: `${s.ospiteNome} ${s.ospiteCognome}`.trim(),
        telefono: s.telefono, testo, azione: regola.azione,
      };

      if (!regola.fase) {
        // ── Regola classica: identica a prima del Pacchetto B ──
        const esistente = perChiave.get(k);
        if (esistente) visitate.add(esistente.id);
        if (!esistente || esistente.stato === 'Annullata') {
          ops.push({ tipo: 'scrivi', id: esistente?.id, ...base, ...statoIniziale(regola, s, scadenza, adesso) });
          continue;
        }
        if (!aperta(esistente.stato)) continue; // Fatta o Saltata: mai riaperte
        aggiornaAperta(esistente, base, scadenza);
        continue;
      }

      // ── Regola con fase: un'attività per prenotazione ──
      // Una riga senza prenotazione collegata per stesso alloggio e stessa data di arrivo è di QUESTA
      // prenotazione (due prenotazioni vive non possono sovrapporsi): succede con le attività create dalla
      // regola prima della conversione in fase. Va trattata come sua, così un messaggio già inviato non torna.
      const senzaPren = perChiave.get(k);
      const propria = perPren.get(chiavePren(regola.id, s.prenotazioneId)) ?? (senzaPren && !senzaPren.prenotazioneId ? senzaPren : undefined);
      if (propria) visitate.add(propria.id);
      if (propria?.stato === 'Fatta') continue; // già inviata: mai rimandata, anche se cambiano le date
      const spostata = !!propria && (propria.checkin !== s.checkin || propria.alloggioId !== s.alloggioId);
      if (propria && propria.stato === 'Saltata' && !spostata) continue;
      if (propria && aperta(propria.stato) && !spostata) { aggiornaAperta(propria, base, scadenza); continue; }

      // Nuova, annullata, o da spostare: si (ri)calcola come se nascesse adesso.
      let id = propria?.id;
      const alPosto = perChiave.get(k);
      if (alPosto && alPosto.id !== propria?.id) {
        // La combinazione regola+alloggio+data è unica: la occupa una riga vecchia di un'altra
        // prenotazione non più attiva (cancellata) → la si riusa; mai quella di una prenotazione viva.
        if (alPosto.prenotazioneId && alPosto.prenotazioneId !== s.prenotazioneId && prenotazioniAttuali.has(alPosto.prenotazioneId)) continue;
        if (propria && aperta(propria.stato)) ops.push({ tipo: 'annulla', id: propria.id });
        id = alPosto.id;
        visitate.add(alPosto.id);
      }
      ops.push({ tipo: 'scrivi', id, ...base, ...statoIniziale(regola, s, scadenza, adesso) });
    }
  }

  // Attività aperte che nessuna regola attiva/prenotazione attuale prescrive più.
  for (const e of esistenti) {
    if (aperta(e.stato) && !visitate.has(e.id)) ops.push({ tipo: 'annulla', id: e.id });
  }
  return ops;
}

// ── Riepilogo per prenotazione (punto 11) ────────────────────────────────────

export type StatoMessaggio = 'Pronto' | 'Inviato' | 'In programma' | 'Bloccato' | 'Non necessario' | 'Saltato';
export type RigaRiepilogo = {
  regolaId: string; regola: string; azione: AzioneRegola; stato: StatoMessaggio;
  /** Pacchetto B: stato reale dell'invio (Da preparare, Preparato, WhatsApp aperto, Inviato, Saltato, Annullato). */
  statoInvio?: StatoInvio;
  fase?: FaseRegola | null;
  /** Spiegazione per gli stati Bloccato / Non necessario / Saltato. */
  motivo?: string;
  attivitaId?: string; testo?: string; scadenza?: Date;
};

/**
 * Per UNA prenotazione, lo stato di ogni regola attiva che la riguarda (alloggio/canale/notti), così
 * si vede a colpo d'occhio cosa è pronto da mandare, cosa è già andato e cosa è bloccato e perché.
 * Funzione pura: non scrive nulla e non manda nulla.
 */
export function riepilogoSoggiorno(opts: {
  regole: Regola[]; soggiorno: Soggiorno; esistenti: AttivitaEsistente[]; adesso: Date; extra: ExtraSoggiorno;
}): RigaRiepilogo[] {
  const { regole, soggiorno: s, esistenti, adesso, extra } = opts;
  const righe: RigaRiepilogo[] = [];
  const doppione = regoleDoppione(regole);
  for (const regola of regole) {
    if (!regola.attiva || doppione.has(regola.id)) continue;
    // stessi filtri del motore, ma la condizione si spiega invece di scartare in silenzio
    if (!rispettaFiltri({ ...regola, condizione: null }, s)) continue;
    const base = { regolaId: regola.id, regola: regola.nome, azione: regola.azione, fase: regola.fase ?? null };
    const escl = esclusione(regola, s);
    if (escl) { righe.push({ ...base, stato: 'Non necessario', motivo: escl }); continue; }
    if (regola.condizione && !condizioneVera(regola.condizione, s)) {
      righe.push({ ...base, stato: 'Non necessario', motivo: motivoCondizioneFalsa(regola.condizione, s) });
      continue;
    }
    const att = regola.fase
      ? esistenti.filter((e) => e.regolaId === regola.id && (e.prenotazioneId === s.prenotazioneId
          || (!e.prenotazioneId && e.alloggioId === s.alloggioId && e.checkin === s.checkin))).sort((a, b) => priorita(b) - priorita(a))[0]
      : esistenti.find((e) => e.regolaId === regola.id && e.alloggioId === s.alloggioId && e.checkin === s.checkin);
    if (att && att.stato === 'Fatta') { righe.push({ ...base, stato: 'Inviato', statoInvio: 'Inviato', attivitaId: att.id, testo: att.testo }); continue; }
    if (att && att.stato === 'Saltata' && (!regola.fase || (att.checkin === s.checkin && att.alloggioId === s.alloggioId))) {
      righe.push({ ...base, stato: 'Saltato', statoInvio: 'Saltato', motivo: 'momento utile già passato o saltato a mano', attivitaId: att.id, testo: att.testo });
      continue;
    }
    const { testo, mancanti } = testoRegola(regola, s, extra);
    if (mancanti.length) { righe.push({ ...base, stato: 'Bloccato', motivo: `manca: ${mancanti.join(', ')}` }); continue; }
    if (att && aperta(att.stato)) {
      const statoInvio = statoInvioAttivita(att.stato, att.scadenza, adesso);
      if (regola.azione === 'Messaggio ospite' && !s.telefono && !s.email) {
        righe.push({ ...base, stato: 'Bloccato', statoInvio, motivo: 'aggiungi il telefono o l\'email dell\'ospite', attivitaId: att.id, testo: att.testo });
      } else {
        righe.push({ ...base, stato: dataRoma(att.scadenza) <= dataRoma(adesso) ? 'Pronto' : 'In programma', statoInvio, attivitaId: att.id, testo: att.testo, scadenza: att.scadenza });
      }
      continue;
    }
    const ini = statoIniziale(regola, s, scadenzaRegola(regola, s), adesso);
    if (regola.fase && ini.stato === 'Saltata') {
      righe.push({ ...base, stato: 'Saltato', statoInvio: 'Saltato', motivo: 'momento utile già passato alla conferma', testo });
      continue;
    }
    righe.push({ ...base, stato: 'In programma', statoInvio: 'Da preparare', testo, scadenza: ini.scadenza });
  }
  return righe;
}

/** Per le schermate: la fase di una regola letta dal database (testo libero) → fase valida o null. */
export const faseDa = (x: unknown): FaseRegola | null => (eFaseRegola(x) ? x : null);
