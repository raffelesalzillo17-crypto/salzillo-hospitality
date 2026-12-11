/**
 * Strato database del motore di regole (promemoria e messaggi). La logica di calcolo sta in
 * src/lib/regole.ts (pura e testata); qui si leggono regole/prenotazioni, si applicano le
 * operazioni e si preparano i dati per il digest e per il gestionale.
 */

import { and, asc, desc, eq, gte, inArray, isNull, lte, notInArray, sql } from 'drizzle-orm';
import { getDb } from './index';
import { alloggi, attivitaPianificate, documenti, immobili, ospiti, pagamenti, prenotazioni, regoleAutomazione, schedine } from './schema';
import { STATI_NON_BLOCCANTI } from './disponibilita';
import { strutturaPerAlloggio } from '../strutture';
import { toWaNumber } from '../pulizie';
import {
  AZIONI, CONDIZIONI, EVENTI, STATI_APERTI, aggiungiGiorni, conflittoFase, regoleDoppione, dataRoma, faseDa, faseEffettiva, fineGiornoRoma, pianifica, riepilogoSoggiorno,
  type AttivitaEsistente, type CondizioneRegola, type ExtraSoggiorno, type RigaRiepilogo, type AzioneRegola, type EventoRegola, type Regola, type Soggiorno, type StatoAttivita,
} from '../regole';
import { MODELLI_FASE, MODELLO_ISTRUZIONI, statoInvioAttivita, type DatiAlloggioMessaggi, type FaseRegola, type StatoInvio } from '../messaggiOspite';
import { registra } from './registro';
import { oraRoma } from '../tempoRoma';

type RigaRegola = typeof regoleAutomazione.$inferSelect;
const comeRegola = (r: RigaRegola): Regola => ({
  id: r.id, nome: r.nome, attiva: r.attiva,
  evento: (EVENTI as readonly string[]).includes(r.evento) ? (r.evento as EventoRegola) : 'Check-in',
  offsetGiorni: r.offset_giorni, ora: r.ora,
  azione: (AZIONI as readonly string[]).includes(r.azione) ? (r.azione as AzioneRegola) : 'Promemoria per me',
  modello: r.modello, alloggioId: r.alloggio_id, canale: r.canale, minNotti: r.min_notti,
  condizione: (CONDIZIONI as readonly string[]).includes(r.condizione ?? '') ? (r.condizione as CondizioneRegola) : null,
  fase: faseDa(r.fase),
});

export async function leggiRegole(): Promise<Regola[]> {
  const righe = await getDb().select().from(regoleAutomazione).orderBy(asc(regoleAutomazione.creato_il), asc(regoleAutomazione.nome));
  return righe.map(comeRegola);
}

/**
 * Pacchetto B: fasi che il motore delle regole gestisce DAVVERO adesso (regola con fase, attiva). Finché una
 * fase non è qui, restano le vecchie funzioni che la coprivano (digest, pulsante recensione, pulsante
 * "Messaggio" in dashboard): si tolgono da sole solo quando la fase nuova è attiva. Una vecchia regola
 * classica attiva ("Link ospite") NON conta: è ancora il sistema di prima.
 */
export function fasiDelMotore(regole: Regola[]): FaseRegola[] {
  const doppione = regoleDoppione(regole);
  return [...new Set(regole.filter((r) => r.attiva && r.fase && !doppione.has(r.id)).map((r) => r.fase!))];
}
export async function fasiGestiteDalMotore(): Promise<FaseRegola[]> {
  try { return fasiDelMotore(await leggiRegole()); }
  catch (e) { console.error('[regole] fasi del motore non lette (restano le funzioni di prima):', e instanceof Error ? e.message : e); return []; }
}

const ORA = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Modifica una regola (attiva/disattiva, testo, orario, giorni). Valida prima di scrivere. */
export async function aggiornaRegola(id: string, d: Record<string, unknown>) {
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  if (d.attiva !== undefined) set.attiva = !!d.attiva;
  if (d.nome !== undefined) { const n = String(d.nome).trim(); if (!n) throw new Error('Il nome non può essere vuoto'); set.nome = n; }
  if (d.modello !== undefined) { const m = String(d.modello).trim(); if (!m) throw new Error('Il testo non può essere vuoto'); set.modello = m; }
  if (d.ora !== undefined) { if (!ORA.test(String(d.ora))) throw new Error('Ora non valida (usa HH:MM, per esempio 10:00)'); set.ora = String(d.ora); }
  if (d.offsetGiorni !== undefined) {
    const n = Number(d.offsetGiorni);
    if (!Number.isInteger(n) || n < -30 || n > 30) throw new Error('I giorni devono essere un numero intero tra -30 e 30');
    set.offset_giorni = n;
  }
  if (d.evento !== undefined) { if (!(EVENTI as readonly string[]).includes(String(d.evento))) throw new Error('Evento non valido'); set.evento = String(d.evento); }
  if (d.azione !== undefined) { if (!(AZIONI as readonly string[]).includes(String(d.azione))) throw new Error('Azione non valida'); set.azione = String(d.azione); }
  if (d.alloggioId !== undefined) set.alloggio_id = d.alloggioId ? String(d.alloggioId) : null;
  if (d.canale !== undefined) set.canale = d.canale ? String(d.canale) : null;
  if (d.minNotti !== undefined) set.min_notti = d.minNotti ? Number(d.minNotti) : null;
  if (d.condizione !== undefined) {
    if (d.condizione && !(CONDIZIONI as readonly string[]).includes(String(d.condizione))) throw new Error('Condizione non valida');
    set.condizione = d.condizione || null;
  }
  // Pacchetto B: due regole attive non possono preparare lo stesso messaggio (es. vecchia "Link ospite" e istruzioni).
  const tutte = await leggiRegole();
  const attuale = tutte.find((x) => x.id === id);
  if (!attuale) throw new Error('Regola non trovata');
  const dopo: Regola = {
    ...attuale,
    attiva: set.attiva !== undefined ? !!set.attiva : attuale.attiva,
    nome: (set.nome as string) ?? attuale.nome, modello: (set.modello as string) ?? attuale.modello,
    evento: (set.evento as EventoRegola) ?? attuale.evento, azione: (set.azione as AzioneRegola) ?? attuale.azione,
    offsetGiorni: set.offset_giorni !== undefined ? (set.offset_giorni as number) : attuale.offsetGiorni,
  };
  const conflitto = conflittoFase(tutte, dopo);
  if (conflitto) throw new Error(`Prepara già lo stesso messaggio la regola attiva "${conflitto}": disattivala prima, così l'ospite non riceve due messaggi.`);
  const [r] = await getDb().update(regoleAutomazione).set(set).where(eq(regoleAutomazione.id, id)).returning();
  if (!r) throw new Error('Regola non trovata');
  // le attività aperte seguono subito la regola cambiata
  await riconcilia();
  return comeRegola(r);
}

export async function creaRegola(d: {
  nome: string; evento: string; offsetGiorni?: number; ora?: string; azione: string; modello: string;
  alloggioId?: string; canale?: string; minNotti?: number; condizione?: string;
}) {
  if (d.condizione && !(CONDIZIONI as readonly string[]).includes(d.condizione)) throw new Error('Condizione non valida');
  if (!d.nome?.trim() || !d.modello?.trim()) throw new Error('Servono almeno nome e testo');
  if (!(EVENTI as readonly string[]).includes(d.evento)) throw new Error('Evento non valido');
  if (!(AZIONI as readonly string[]).includes(d.azione)) throw new Error('Azione non valida');
  if (d.ora && !ORA.test(d.ora)) throw new Error('Ora non valida (usa HH:MM)');
  const candidata: Regola = {
    id: '', nome: d.nome.trim(), attiva: true, evento: d.evento as EventoRegola, offsetGiorni: d.offsetGiorni ?? 0, ora: d.ora ?? '10:00',
    azione: d.azione as AzioneRegola, modello: d.modello.trim(), alloggioId: null, canale: null, minNotti: null, fase: null,
  };
  const conflitto = conflittoFase(await leggiRegole(), candidata);
  if (conflitto) throw new Error(`Prepara già lo stesso messaggio la regola attiva "${conflitto}": modifica quella invece di crearne un'altra.`);
  const [r] = await getDb().insert(regoleAutomazione).values({
    nome: d.nome.trim(), evento: d.evento, offset_giorni: d.offsetGiorni ?? 0, ora: d.ora ?? '10:00',
    azione: d.azione, modello: d.modello.trim(), alloggio_id: d.alloggioId || null, canale: d.canale || null,
    min_notti: d.minNotti || null, attiva: true, condizione: d.condizione || null,
  }).returning();
  await riconcilia();
  return comeRegola(r);
}

export async function eliminaRegola(id: string) {
  await getDb().delete(regoleAutomazione).where(eq(regoleAutomazione.id, id)); // le attività seguono (cascade)
  return { ok: true };
}

// ── Riconciliazione: regole + prenotazioni → attività ────────────────────────

/** Prenotazioni che occupano l'alloggio e non sono concluse da troppo tempo, come "soggiorni". */
async function leggiSoggiorni(daISO: string): Promise<Soggiorno[]> {
  const righe = await getDb().select({
    id: prenotazioni.id, alloggioId: prenotazioni.alloggio_id, alloggioNome: alloggi.nome,
    checkin: prenotazioni.checkin, checkout: prenotazioni.checkout, canale: prenotazioni.canale,
    creatoIl: prenotazioni.creato_il, nome: ospiti.nome, cognome: ospiti.cognome, telefono: ospiti.telefono, email: ospiti.email,
    lordo: prenotazioni.lordo,
    // Pacchetto B: stato (per escludere "In attesa di conferma" dai messaggi), momento di conferma, ospiti, variante check-in
    stato: prenotazioni.stato, confermataIl: prenotazioni.confermata_il, numeroOspiti: prenotazioni.numero_ospiti,
    haSelfCheckin: alloggi.ha_self_checkin,
  }).from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .where(and(notInArray(prenotazioni.stato, [...STATI_NON_BLOCCANTI]), gte(prenotazioni.checkout, daISO)));
  // dati per le condizioni delle regole (documenti, caparra, saldo): una lettura sola per tutte
  const db = getDb();
  const [docs, sched, pag] = await Promise.all([
    db.select({ p: documenti.prenotazione_id }).from(documenti).where(eq(documenti.tipo, 'Documento identità')),
    db.select({ p: schedine.prenotazione_id }).from(schedine),
    db.select({ p: pagamenti.prenotazione_id, tipo: pagamenti.tipo, importo: pagamenti.importo }).from(pagamenti),
  ]);
  const conDocumenti = new Set<string>([...docs.map((d) => d.p ?? ''), ...sched.map((s) => s.p)]);
  const versato = new Map<string, number>(); const caparre = new Set<string>();
  for (const p of pag) {
    const imp = Number(p.importo) * (p.tipo === 'Rimborso' ? -1 : 1);
    versato.set(p.p, (versato.get(p.p) ?? 0) + imp);
    if (p.tipo === 'Caparra') caparre.add(p.p);
  }
  return righe.map((r) => ({
    prenotazioneId: r.id, alloggioId: r.alloggioId, alloggioNome: r.alloggioNome,
    checkin: r.checkin, checkout: r.checkout, canale: r.canale,
    ospiteNome: r.nome, ospiteCognome: r.cognome, telefono: r.telefono, email: r.email, creatoIl: r.creatoIl,
    documentiCaricati: conDocumenti.has(r.id),
    caparraIncassata: caparre.has(r.id) || (versato.get(r.id) ?? 0) > 0.005,
    saldoResiduo: Math.max(0, Number(r.lordo) - (versato.get(r.id) ?? 0)),
    stato: r.stato, confermataIl: r.confermataIl ?? r.creatoIl, numeroOspiti: r.numeroOspiti, haSelfCheckin: r.haSelfCheckin,
  }));
}

/** Pacchetto B: i dati di tutti gli alloggi per i messaggi, letti dal database (indirizzo dall'immobile). */
export async function leggiDatiAlloggi(): Promise<Map<string, DatiAlloggioMessaggi>> {
  const righe = await getDb().select({ a: alloggi, indirizzo: immobili.indirizzo })
    .from(alloggi).innerJoin(immobili, eq(immobili.id, alloggi.immobile_id));
  return new Map(righe.map(({ a, indirizzo }) => [a.id, {
    nome: a.nome, indirizzo, haSelfCheckin: a.ha_self_checkin, emoji: a.emoji, messaggioGuida: a.messaggio_guida,
    checkinGuideUrl: a.checkin_guide_url, infoGuideUrl: a.info_guide_url, linkRecensione: a.link_recensione,
    istruzioniAccesso: a.istruzioni_accesso, parcheggio: a.parcheggio, referenteCheckin: a.referente_checkin,
    wifiSsid: a.wifi_ssid, wifiPassword: a.wifi_password,
  }]));
}

/**
 * Dati extra per i modelli. Regole con fase: SOLO database (`alloggio`). Regole classiche (segnaposto
 * {messaggio_guida} {emoji} {link_info} {link_checkin}): prima il database, poi — solo dove il campo è
 * ancora vuoto — i vecchi valori di src/lib/strutture.ts, così la regola già attiva "Link ospite il
 * giorno prima dell'arrivo" non si interrompe finché i dati non sono stati copiati e verificati
 * (passo 3 del piano; il ripiego si toglie dopo, insieme ai testi scritti nel codice).
 */
export function extraDaDati(dati: Map<string, DatiAlloggioMessaggi>) {
  return (s: Soggiorno): ExtraSoggiorno => {
    const a = dati.get(s.alloggioId);
    const st = strutturaPerAlloggio(s.alloggioNome);
    const o = (x: string | null | undefined) => (x && x.trim() ? x : undefined);
    return {
      messaggioGuida: o(a?.messaggioGuida) ?? st?.guideMessageText,
      emoji: o(a?.emoji) ?? st?.emoji,
      linkInfo: o(a?.infoGuideUrl) ?? st?.infoGuideUrl,
      linkCheckin: o(a?.checkinGuideUrl) ?? st?.checkinGuideUrl,
      alloggio: a,
    };
  };
}

/**
 * Porta le attività pianificate in linea con regole e prenotazioni attuali. Idempotente: si può
 * chiamare quando si vuole (dopo ogni modifica a prenotazioni/regole e ogni mattina).
 */
export async function riconcilia(adesso: Date = new Date()): Promise<{ scritte: number; annullate: number }> {
  const db = getDb();
  const oggi = dataRoma(adesso);
  const regole = (await leggiRegole());
  const [soggiorni, datiAlloggi] = await Promise.all([leggiSoggiorni(aggiungiGiorni(oggi, -3)), leggiDatiAlloggi()]);
  const righeEsistenti = await db.select().from(attivitaPianificate).where(gte(attivitaPianificate.checkin, aggiungiGiorni(oggi, -60)));
  const esistenti = righeEsistenti.map(comeEsistente);

  const ops = pianifica({ regole, soggiorni, esistenti, adesso, extra: extraDaDati(datiAlloggi) });
  let scritte = 0, annullate = 0;
  for (const o of ops) {
    if (o.tipo === 'annulla') {
      await db.update(attivitaPianificate).set({ stato: 'Annullata', aggiornato_il: new Date() }).where(eq(attivitaPianificate.id, o.id));
      annullate++;
      continue;
    }
    const campi = {
      // checkin e alloggio: le attività delle regole con fase seguono la prenotazione quando si spostano le date
      checkin: o.checkin, alloggio_id: o.alloggioId,
      checkout: o.checkout, prenotazione_id: o.prenotazioneId, ospite_nome: o.ospiteNome, telefono: o.telefono,
      azione: o.azione, scadenza: o.scadenza, testo: o.testo, aggiornato_il: new Date(),
      // stato nuovo = attività (ri)nata o testo cambiato: si azzerano preparazione, apertura e invio
      ...(o.stato ? { stato: o.stato, fatta_il: null, whatsapp_aperto_il: null, preparata_il: null } : {}),
    };
    if (o.id) {
      await db.update(attivitaPianificate).set(campi).where(eq(attivitaPianificate.id, o.id));
    } else {
      await db.insert(attivitaPianificate).values({
        regola_id: o.regolaId, stato: o.stato ?? 'Da fare', ...campi,
      }).onConflictDoUpdate({
        target: [attivitaPianificate.regola_id, attivitaPianificate.alloggio_id, attivitaPianificate.checkin],
        set: campi, // due riconciliazioni simultanee: la seconda aggiorna invece di fallire
      });
    }
    scritte++;
  }
  // Pacchetto B: messaggi arrivati al loro momento = "Preparato" (testo pronto da controllare): se ne registra l'ora.
  await db.update(attivitaPianificate).set({ preparata_il: sql`${attivitaPianificate.scadenza}` })
    .where(and(eq(attivitaPianificate.azione, 'Messaggio ospite'), inArray(attivitaPianificate.stato, ['Da fare', 'Notificata']),
      isNull(attivitaPianificate.preparata_il), lte(attivitaPianificate.scadenza, adesso)));
  return { scritte, annullate };
}

const comeEsistente = (r: typeof attivitaPianificate.$inferSelect): AttivitaEsistente => ({
  id: r.id, regolaId: r.regola_id, alloggioId: r.alloggio_id, checkin: r.checkin,
  scadenza: r.scadenza, stato: r.stato as StatoAttivita, testo: r.testo, prenotazioneId: r.prenotazione_id,
});

// ── Letture per digest e gestionale ──────────────────────────────────────────

export type AttivitaVista = {
  id: string; regolaId: string; regola: string; azione: string; alloggio: string; checkin: string; checkout: string;
  ospite: string; scadenza: string; stato: string; testo: string; linkWhatsapp: string | null; fattaIl: string | null;
  /** Pacchetto B: stato reale dell'invio, fase, quando è stato aperto WhatsApp, prenotazione. */
  statoInvio?: StatoInvio; fase?: FaseRegola | null; whatsappApertoIl?: string | null; prenotazioneId?: string | null;
  /** Quando il messaggio è diventato "Preparato" (momento raggiunto). */
  preparataIl?: string | null;
};

/** Link WhatsApp col testo già scritto (parentesi e simboli codificati: sicuro anche nei link Markdown di Telegram). */
export function linkWhatsapp(telefono: string | null, testo: string): string | null {
  const n = telefono ? toWaNumber(telefono) : null;
  if (!n) return null;
  const enc = encodeURIComponent(testo).replace(/[!'()*_]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return `https://wa.me/${n}?text=${enc}`;
}

async function viste(where: ReturnType<typeof and>, ordine: 'asc' | 'desc', limite?: number): Promise<AttivitaVista[]> {
  const q = getDb().select({
    a: attivitaPianificate, regola: regoleAutomazione.nome, fase: regoleAutomazione.fase, alloggio: alloggi.nome,
  }).from(attivitaPianificate)
    .innerJoin(regoleAutomazione, eq(regoleAutomazione.id, attivitaPianificate.regola_id))
    .innerJoin(alloggi, eq(alloggi.id, attivitaPianificate.alloggio_id))
    .where(where)
    .orderBy(ordine === 'asc' ? asc(attivitaPianificate.scadenza) : desc(attivitaPianificate.scadenza));
  const righe = limite ? await q.limit(limite) : await q;
  const adesso = new Date();
  return righe.map(({ a, regola, fase, alloggio }) => ({
    id: a.id, regolaId: a.regola_id, regola, azione: a.azione, alloggio, checkin: a.checkin, checkout: a.checkout,
    ospite: a.ospite_nome, scadenza: a.scadenza.toISOString(), stato: a.stato, testo: a.testo,
    linkWhatsapp: a.azione === 'Messaggio ospite' ? linkWhatsapp(a.telefono, a.testo) : null,
    fattaIl: a.fatta_il ? a.fatta_il.toISOString() : null,
    statoInvio: statoInvioAttivita(a.stato, a.scadenza, adesso), fase: faseDa(fase),
    whatsappApertoIl: a.whatsapp_aperto_il ? a.whatsapp_aperto_il.toISOString() : null, prenotazioneId: a.prenotazione_id,
    preparataIl: a.preparata_il ? a.preparata_il.toISOString() : null,
  }));
}

/** Attività ancora aperte (da fare o già segnalate), le più vicine per prime. */
export const attivitaAperte = () =>
  viste(and(inArray(attivitaPianificate.stato, [...STATI_APERTI])), 'asc');

/** Ultime attività chiuse (fatte o saltate), per sapere cosa è già stato gestito. */
export const attivitaChiuse = (limite = 15) =>
  viste(and(inArray(attivitaPianificate.stato, ['Fatta', 'Saltata'])), 'desc', limite);

/** Da segnalare nel digest: scadenza entro la fine di oggi e non ancora segnalate. */
export async function attivitaDaSegnalare(adesso: Date = new Date()): Promise<AttivitaVista[]> {
  const fineOggi = fineGiornoRoma(dataRoma(adesso));
  return viste(and(eq(attivitaPianificate.stato, 'Da fare'), lte(attivitaPianificate.scadenza, fineOggi)), 'asc');
}

export async function segnaNotificate(ids: string[]) {
  if (!ids.length) return;
  await getDb().update(attivitaPianificate).set({ stato: 'Notificata', aggiornato_il: new Date() })
    .where(and(inArray(attivitaPianificate.id, ids), eq(attivitaPianificate.stato, 'Da fare')));
}

/**
 * Transizioni ammesse per un'attività (Pacchetto B, controllate qui e non solo nei pulsanti):
 *   aperta (Da fare/Notificata/WhatsApp aperto) → WhatsApp aperto  solo se il momento è arrivato (messaggio "Preparato")
 *   aperta → Fatta ("Inviato", solo su conferma esplicita) · aperta → Saltata
 *   Fatta/Saltata → Da fare  (annullare un "inviato"/"saltato" segnato per errore: azione esplicita)
 * Un'attività Annullata (prenotazione cancellata o fase non più valida) non si tocca a mano.
 */
export function transizioneAttivitaAmmessa(da: string, a: string, scadenza: Date, adesso: Date): string | null {
  const aperta = (STATI_APERTI as readonly string[]).includes(da);
  if (da === 'Annullata') return 'Attività annullata (prenotazione cancellata o modificata): non si può più segnare.';
  if (a === 'WhatsApp aperto') {
    if (!aperta) return da === 'Fatta' ? 'Messaggio già segnato come inviato.' : 'Attività già chiusa.';
    if (scadenza.getTime() > adesso.getTime()) return 'Il messaggio non è ancora pronto: si prepara al momento previsto.';
    return null;
  }
  if (a === 'Fatta' || a === 'Saltata') return aperta ? null : da === a ? null : 'Attività già chiusa.';
  if (a === 'Da fare') return da === 'Fatta' || da === 'Saltata' ? null : 'L\'attività è già aperta.';
  return 'Stato non valido';
}

/** Fase della regola che ha generato un'attività (null = regola classica o attività inesistente). */
export async function faseAttivita(id: string): Promise<FaseRegola | null> {
  const [r] = await getDb().select({ fase: regoleAutomazione.fase }).from(attivitaPianificate)
    .innerJoin(regoleAutomazione, eq(regoleAutomazione.id, attivitaPianificate.regola_id)).where(eq(attivitaPianificate.id, id));
  return faseDa(r?.fase ?? null);
}

export async function segnaAttivita(id: string, stato: 'Fatta' | 'Saltata' | 'Da fare' | 'WhatsApp aperto', adesso: Date = new Date()) {
  const db = getDb();
  const [c] = await db.select({ stato: attivitaPianificate.stato, scadenza: attivitaPianificate.scadenza }).from(attivitaPianificate).where(eq(attivitaPianificate.id, id));
  if (!c) throw new Error('Attività non trovata');
  const errore = transizioneAttivitaAmmessa(c.stato, stato, c.scadenza, adesso);
  if (errore) throw new Error(errore);
  if (c.stato === stato && stato !== 'WhatsApp aperto') return { ok: true }; // ripetuto: niente da cambiare
  const ora = new Date();
  const set = stato === 'WhatsApp aperto'
    // NON è un invio: per "Inviato" serve la conferma esplicita (stato 'Fatta').
    ? { stato, whatsapp_aperto_il: ora, preparata_il: sql`coalesce(${attivitaPianificate.preparata_il}, ${attivitaPianificate.scadenza})`, aggiornato_il: ora }
    : stato === 'Da fare'
      ? { stato, fatta_il: null, whatsapp_aperto_il: null, aggiornato_il: ora }
      : { stato, fatta_il: stato === 'Fatta' ? ora : null, aggiornato_il: ora };
  // lo stato di partenza è nella condizione: due clic simultanei non fanno due transizioni
  const [r] = await db.update(attivitaPianificate).set(set)
    .where(and(eq(attivitaPianificate.id, id), eq(attivitaPianificate.stato, c.stato))).returning({ id: attivitaPianificate.id });
  if (!r) throw new Error('L\'attività è cambiata nel frattempo: ricarica e riprova.');
  return { ok: true };
}

// ── Testo per il digest ──────────────────────────────────────────────────────

const ggmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

/** Indirizzo del gestionale in produzione (link nel digest Telegram). */
export const URL_GESTIONALE = 'https://salzillo-hospitality.vercel.app';
/** Link del digest che registra "WhatsApp aperto" e poi apre WhatsApp (route api/nuovo/apri-whatsapp). */
export const linkApriWhatsapp = (tipo: 'attivita' | 'conferma', id: string) => `${URL_GESTIONALE}/api/nuovo/apri-whatsapp?tipo=${tipo}&id=${id}`;

/** Link WhatsApp di un'attività (testo e telefono salvati), null se non è un messaggio o manca il telefono. */
export async function linkWhatsappAttivita(id: string): Promise<string | null> {
  const [a] = await getDb().select({ azione: attivitaPianificate.azione, telefono: attivitaPianificate.telefono, testo: attivitaPianificate.testo })
    .from(attivitaPianificate).where(eq(attivitaPianificate.id, id));
  return a && a.azione === 'Messaggio ospite' ? linkWhatsapp(a.telefono, a.testo) : null;
}

/**
 * Testo del blocco "Promemoria da fare" del digest (puro: si prova con i test). Pacchetto B: per ogni
 * messaggio lo stato reale, il giorno e l'ora esatti in cui è pronto, e un link che registra l'apertura.
 */
export function formattaBloccoPromemoria(items: AttivitaVista[], max = 8, adesso: Date = new Date()): string | null {
  if (!items.length) return null;
  const righe = items.slice(0, max).map((a) => {
    if (a.azione === 'Messaggio ospite') {
      const cta = a.linkWhatsapp ? `[💬 Apri WhatsApp](${linkApriWhatsapp('attivita', a.id)})` : '⚠️ manca il numero di telefono';
      const t = Date.parse(a.scadenza);
      const quando = Number.isNaN(t) ? '' : ` · ${t <= adesso.getTime() ? 'Preparato' : 'si prepara'} ${ggmm(dataRoma(new Date(t)))} alle ${oraRoma(new Date(t))}`;
      return `• 📨 *${a.ospite}* — ${a.alloggio}, arrivo ${ggmm(a.checkin)} · ${a.regola}${quando}\n  ${cta}`;
    }
    return `• 🔔 ${a.testo}`;
  });
  if (items.length > max) righe.push(`…e altri ${items.length - max} nel gestionale.`);
  if (items.some((a) => a.azione === 'Messaggio ospite')) righe.push('_Aprire WhatsApp non vale come invio: dopo averlo mandato segnalo "Inviato" nel gestionale._');
  return `📋 *Promemoria da fare* (${items.length})\n${righe.join('\n')}`;
}

/**
 * Blocco del digest mattutino: riconcilia, poi elenca quello che scade oggi e non è ancora stato
 * segnalato (così non si ripete ogni mattina; resta visibile nel gestionale finché non lo si segna
 * come fatto). Con `dryRun` non segna nulla come segnalato.
 */
export async function testoPromemoriaAutomatici(dryRun = false): Promise<string | null> {
  await riconcilia();
  const items = await attivitaDaSegnalare();
  const testo = formattaBloccoPromemoria(items);
  if (testo && !dryRun) await segnaNotificate(items.map((a) => a.id));
  return testo;
}

// ── Punto 11: modelli predefiniti e riepilogo per prenotazione ───────────────

/**
 * Modelli di messaggio pronti. Si creano DISATTIVATI: li accende Raffaele uno per uno ("Attiva"),
 * così non compare nulla di inatteso. Ognuno si crea solo se non esiste già una regola con quel nome.
 *
 * Pacchetto B (11/12/2026): le fasi a tempo con i testi approvati (§6 della specifica). I vecchi
 * modelli "Documenti mancanti", "Saldo da incassare", "Istruzioni di arrivo" e "Ringraziamento dopo la
 * partenza" non si propongono più: documenti e saldo stanno nel promemoria pre-arrivo, le istruzioni e
 * il ringraziamento hanno la loro fase, e la recensione è una fase a parte. Le regole già presenti nel
 * database NON vengono toccate (né modificate né cancellate): restano come sono, con i loro stati.
 */
export const MODELLI_PREDEFINITI: { nome: string; evento: string; offsetGiorni: number; ora: string; modello: string; condizione?: CondizioneRegola; fase?: FaseRegola }[] = [
  { nome: 'Caparra da incassare — sollecito', evento: 'Conferma prenotazione', offsetGiorni: 2, ora: '10:00', condizione: 'caparra-da-incassare',
    modello: 'Ciao {nome}! Per confermare il soggiorno a {alloggio} dal {checkin} al {checkout} serve la caparra. Ti mando i dati per il pagamento: dimmi pure come preferisci. Grazie!' },
  { nome: 'Promemoria pre-arrivo (2 giorni prima)', fase: 'promemoria', evento: 'Check-in', offsetGiorni: -2, ora: '10:00', modello: MODELLI_FASE.promemoria },
  // Istruzioni: UNA regola con le due varianti (self check-in / consegna chiavi). Se esiste già la vecchia
  // "Link ospite il giorno prima dell'arrivo" non se ne crea un'altra: si converte quella (convertiRegolaInFase).
  { nome: 'Istruzioni check-in (giorno prima dell\'arrivo)', fase: 'istruzioni', evento: 'Check-in', offsetGiorni: -1, ora: '10:00', modello: MODELLO_ISTRUZIONI },
  { nome: 'Durante il soggiorno (mattina dopo la prima notte)', fase: 'durante', evento: 'Check-in', offsetGiorni: 1, ora: '10:00', modello: MODELLI_FASE.durante },
  { nome: 'Ringraziamento (giorno dopo la partenza)', fase: 'ringraziamento', evento: 'Check-out', offsetGiorni: 1, ora: '10:00', modello: MODELLI_FASE.ringraziamento },
  // Recensione: solo da qui (mai dal digest o da pulsanti). Per ora solo prenotazioni dirette: la scelta per
  // Airbnb/Booking è ancora da prendere (togliendo la condizione la si estende a tutti i canali).
  { nome: 'Richiesta recensione (3 giorni dopo la partenza)', fase: 'recensione', evento: 'Check-out', offsetGiorni: 3, ora: '10:00', condizione: 'solo-prenotazioni-dirette', modello: MODELLI_FASE.recensione },
];

export async function installaModelliPredefiniti(): Promise<{ create: string[]; giaPresenti: string[] }> {
  const db = getDb();
  const regole = await leggiRegole();
  const esistenti = new Set(regole.map((r) => r.nome));
  // Pacchetto B: una fase già coperta da una regola esistente (anche vecchia, anche spenta) non si duplica:
  // la vecchia si converte mantenendo identificativo e stati (convertiRegolaInFase).
  const fasiCoperte = new Set(regole.map((r) => faseEffettiva(r)).filter(Boolean));
  const create: string[] = []; const giaPresenti: string[] = [];
  for (const m of MODELLI_PREDEFINITI) {
    if (esistenti.has(m.nome) || (m.fase && fasiCoperte.has(m.fase))) { giaPresenti.push(m.nome); continue; }
    await db.insert(regoleAutomazione).values({
      nome: m.nome, evento: m.evento, offset_giorni: m.offsetGiorni, ora: m.ora, azione: 'Messaggio ospite',
      modello: m.modello, attiva: false, condizione: m.condizione ?? null, fase: m.fase ?? null,
    });
    create.push(m.nome);
  }
  return { create, giaPresenti };
}

/** Fasi che si convertono da una vecchia regola classica: testo, nome e tempi di arrivo (specifica §7). */
const CONVERSIONI: Record<'istruzioni' | 'recensione', {
  nome: string; evento: EventoRegola; offsetGiorni: number; ora: string; modello: string; condizione: CondizioneRegola | null;
}> = {
  istruzioni: { nome: 'Istruzioni check-in (giorno prima dell\'arrivo)', evento: 'Check-in', offsetGiorni: -1, ora: '10:00', modello: MODELLO_ISTRUZIONI, condizione: null },
  recensione: { nome: 'Richiesta recensione (3 giorni dopo la partenza)', evento: 'Check-out', offsetGiorni: 3, ora: '10:00', modello: MODELLI_FASE.recensione, condizione: 'solo-prenotazioni-dirette' },
};

/** Per le istruzioni: alloggi attivi (tra quelli della regola) a cui manca un dato obbligatorio della loro variante. */
async function alloggiSenzaDatiIstruzioni(alloggioId: string | null): Promise<string[]> {
  const dati = await leggiDatiAlloggi();
  const attivi = await getDb().select({ id: alloggi.id }).from(alloggi).where(eq(alloggi.attivo, true));
  const out: string[] = [];
  for (const { id } of attivi) {
    if (alloggioId && id !== alloggioId) continue;
    const a = dati.get(id); if (!a) continue;
    const manca = [!a.indirizzo?.trim() && 'indirizzo',
      a.haSelfCheckin ? !a.istruzioniAccesso?.trim() && 'istruzioni di accesso' : !a.referenteCheckin?.trim() && 'referente check-in'].filter(Boolean);
    if (manca.length) out.push(`${a.nome} (${manca.join(', ')})`);
  }
  return out;
}

/**
 * Pacchetto B: converte la vecchia regola classica che fa già questo messaggio (istruzioni: "Link ospite il
 * giorno prima dell'arrivo"; recensione: "Richiesta recensione dopo la partenza") nella fase nuova, SULLA STESSA
 * RIGA: stesso identificativo, stesso stato attiva/spenta, stessi filtri. Così:
 *  - le attività già inviate restano "Inviato" e non vengono riproposte (stessa regola, stessa prenotazione);
 *  - quelle aperte prendono il testo nuovo nella stessa riga (nessun duplicato);
 *  - non esiste mai una seconda regola che prepara lo stesso messaggio.
 * Per le istruzioni di una regola ATTIVA si rifiuta se un alloggio non ha i dati della sua variante: altrimenti
 * le istruzioni si fermerebbero (interruzione). Il testo precedente resta nel registro azioni.
 */
export async function convertiRegolaInFase(fase: 'istruzioni' | 'recensione', chi?: Parameters<typeof registra>[0]) {
  const regole = await leggiRegole();
  const gia = regole.find((r) => r.fase === fase);
  if (gia) throw new Error(`La fase è già gestita dalla regola "${gia.nome}": non c'è niente da convertire.`);
  const vecchie = regole.filter((r) => !r.fase && faseEffettiva(r) === fase);
  if (vecchie.length === 0) throw new Error('Non c\'è una vecchia regola da convertire: usa "Installa modelli".');
  if (vecchie.length > 1) throw new Error(`Ci sono più vecchie regole che fanno questo messaggio (${vecchie.map((r) => r.nome).join(', ')}): eliminane o modificane una prima di convertire.`);
  const v = vecchie[0];
  if (fase === 'istruzioni' && v.attiva) {
    const mancano = await alloggiSenzaDatiIstruzioni(v.alloggioId);
    if (mancano.length) throw new Error(`Prima compila in Immobili: ${mancano.join('; ')}. Senza questi dati le istruzioni di quegli alloggi si fermerebbero.`);
  }
  const c = CONVERSIONI[fase];
  const [r] = await getDb().update(regoleAutomazione).set({
    fase, nome: c.nome, evento: c.evento, offset_giorni: c.offsetGiorni, ora: c.ora, modello: c.modello, condizione: c.condizione,
    aggiornato_il: new Date(),
  }).where(and(eq(regoleAutomazione.id, v.id), isNull(regoleAutomazione.fase))).returning();
  if (!r) throw new Error('La regola è cambiata nel frattempo: ricarica e riprova.');
  await registra(chi ?? null, 'converti-regola-in-fase', 'regola', v.id, JSON.stringify({
    fase, prima: { nome: v.nome, evento: v.evento, offsetGiorni: v.offsetGiorni, ora: v.ora, condizione: v.condizione ?? null, modello: v.modello },
  }));
  const esito = await riconcilia();
  return { regola: comeRegola(r), precedente: v.nome, attiva: r.attiva, ...esito };
}

export type RigaPerPrenotazione = Omit<RigaRiepilogo, 'scadenza'> & {
  scadenza?: string; linkWhatsapp?: string | null; linkEmail?: string | null;
};
export type RiepilogoPrenotazione = {
  prenotazioneId: string; ospite: string; alloggio: string; checkin: string; checkout: string; canale: string;
  telefono: string | null; email: string | null; righe: RigaPerPrenotazione[];
};

/** Per ogni prenotazione in arrivo (prossimi 90 giorni, anche in corso): stato di ogni messaggio che le regole attive prevedono. */
export async function riepilogoPerPrenotazione(adesso: Date = new Date()): Promise<RiepilogoPrenotazione[]> {
  const oggi = dataRoma(adesso);
  const limite = aggiungiGiorni(oggi, 90);
  const regole = await leggiRegole();
  if (!regole.some((r) => r.attiva)) return [];
  const [tutti, datiAlloggi] = await Promise.all([leggiSoggiorni(oggi), leggiDatiAlloggi()]);
  const soggiorni = tutti.filter((s) => s.checkin <= limite).sort((a, b) => a.checkin.localeCompare(b.checkin));
  const righeEsistenti = await getDb().select().from(attivitaPianificate).where(gte(attivitaPianificate.checkin, aggiungiGiorni(oggi, -60)));
  const esistenti = righeEsistenti.map(comeEsistente);
  const extra = extraDaDati(datiAlloggi);
  const out: RiepilogoPrenotazione[] = [];
  for (const s of soggiorni) {
    const righe = riepilogoSoggiorno({ regole, soggiorno: s, esistenti, adesso, extra: extra(s) });
    if (!righe.length) continue;
    out.push({
      prenotazioneId: s.prenotazioneId, ospite: `${s.ospiteNome} ${s.ospiteCognome}`.trim(), alloggio: s.alloggioNome,
      checkin: s.checkin, checkout: s.checkout, canale: s.canale, telefono: s.telefono, email: s.email ?? null,
      righe: righe.map((r) => ({
        ...r, scadenza: r.scadenza?.toISOString(),
        linkWhatsapp: r.azione === 'Messaggio ospite' && r.testo && (r.stato === 'Pronto' || r.stato === 'In programma') ? linkWhatsapp(s.telefono, r.testo) : null,
        linkEmail: r.azione === 'Messaggio ospite' && r.testo && s.email && (r.stato === 'Pronto' || r.stato === 'In programma')
          ? `mailto:${s.email}?subject=${encodeURIComponent(s.alloggioNome)}&body=${encodeURIComponent(r.testo)}` : null,
      })),
    });
  }
  return out;
}
