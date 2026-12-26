/**
 * Query di lettura sul database (Neon). Un posto solo per tutte le letture "di dominio",
 * come `src/lib/sheets.ts` lo è per Google Sheets. La logica applicativa (route, cron, bot,
 * UI) chiama queste funzioni e non sa se sotto c'è Postgres o il foglio.
 *
 * Fase 2 del piano — vedi data/wiki/sintesi/piano-migrazione-database-modello-proprietario.md.
 * In Fase 4 i lib esistenti (prenotazioni.ts, ospiti.ts, ...) sceglieranno la fonte in base
 * a una variabile d'ambiente.
 */

import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { getDb } from './index';
import { mascheraDocumento } from '../mascheratura';
import { checklistDi } from '../pulizieRegole';
import { differenzePreventivoPrenotazione } from '../preventiviRegole';
import { soggiorniPerOspite } from './ospitiGestione';
import {
  prenotazioni, ospiti, alloggi, immobili, proprietari, spese, categorieSpesa,
  scadenze, pulizie, schedine, pagamenti, preventivi, eventiLocali, prezziPeriodo, utenti, documenti,
  richiestePubbliche, blocchiCalendario, linkUtili,
} from './schema';
import { STATO_PENALE, importiPenale } from '../statiPrenotazione';
import { importiNelPeriodo, nottiNelPeriodo, nottiTotali, periodoMese, toccaIlPeriodo } from '../competenza';

// Il Tulipano e Stanza Rosa condividono lo stabile di Via Clanio 60 — vanno viste vicine
// nel calendario invece che separate dall'ordine alfabetico (che mette Rosa per ultima).
// Qualunque alloggio non elencato qui finisce in fondo, in ordine alfabetico.
const ORDINE_ALLOGGI = ['Il Tulipano', 'Stanza Rosa', 'Piano Terra', 'Primo Piano', 'Secondo Piano'];
function ordinaAlloggi<T extends { nome: string }>(righe: T[]): T[] {
  return [...righe].sort((a, b) => {
    const ia = ORDINE_ALLOGGI.indexOf(a.nome), ib = ORDINE_ALLOGGI.indexOf(b.nome);
    if (ia === -1 && ib === -1) return a.nome.localeCompare(b.nome);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
}

/** Primo e ultimo giorno (inclusi) di un mese, in formato YYYY-MM-DD. */
function estremiMese(anno: number, mese: number): [string, string] {
  const primo = `${anno}-${String(mese).padStart(2, '0')}-01`;
  const ultGiorno = new Date(anno, mese, 0).getDate(); // giorno 0 del mese dopo = ultimo del mese
  const ultimo = `${anno}-${String(mese).padStart(2, '0')}-${String(ultGiorno).padStart(2, '0')}`;
  return [primo, ultimo];
}

// ── Prenotazioni ─────────────────────────────────────────────────────────────

export type PrenotazioneVista = {
  id: string;
  checkin: string;   // YYYY-MM-DD
  checkout: string;
  ospite: string;    // "Nome Cognome"
  ospiteId: string;
  telefono: string;
  alloggio: string;  // "Il Tulipano"
  immobile: string;  // "Via Clanio 60"
  proprietario: string;
  canale: string;
  lordo: number;
  commissione: number;
  cedolare: number;
  costoPulizia: number;
  feeGestione: number;
  utile: number;
  nettoProprietario: number;
  stato: string;
  numeroOspiti: number;
  origine: string;
  penaleImporto: number | null;
  calendarEventId: string;
  checkinConfermatoIl: string | null;
  /** Sparita dal calendario dell'OTA: da controllare a mano (punto 2, 23/11/2026). */
  daVerificare: boolean;
  daVerificareMotivo: string | null;
  note: string;
  pagamenti: { id: string; tipo: string; importo: number; data: string; metodo: string | null }[];
  schedine: {
    id: string; cognome: string; nome: string; tipoDocumento: string; numeroDocumento: string;
    rapporto: string; stato: string; creatoIl: string;
  }[];
  /** Quanti documenti d'identità (foto/PDF) sono stati caricati per questa prenotazione. */
  documentiIdentita: number;
  /** Punto 3: regime fiscale separato dal canale. */
  regimePrenotazione: string; regimeMotivo: string | null;
};

const n = (v: unknown): number => (v == null ? 0 : Number(v));

function mappaPrenotazione(
  r: Record<string, unknown>,
  pagamentiRiga: PrenotazioneVista['pagamenti'] = [],
  schedineRiga: PrenotazioneVista['schedine'] = [],
  documentiIdentita = 0,
): PrenotazioneVista {
  return {
    id: String(r.id),
    checkin: String(r.checkin),
    checkout: String(r.checkout),
    ospite: `${r.ospite_nome ?? ''} ${r.ospite_cognome ?? ''}`.trim(),
    ospiteId: String(r.ospite_id),
    telefono: String(r.telefono ?? ''),
    alloggio: String(r.alloggio ?? ''),
    immobile: String(r.immobile ?? ''),
    proprietario: String(r.proprietario ?? ''),
    canale: String(r.canale ?? ''),
    lordo: n(r.lordo),
    commissione: n(r.commissione),
    cedolare: n(r.cedolare),
    costoPulizia: n(r.costo_pulizia),
    feeGestione: n(r.fee_gestione),
    utile: n(r.utile),
    nettoProprietario: n(r.netto_proprietario),
    stato: String(r.stato ?? ''),
    numeroOspiti: n(r.numero_ospiti) || 1,
    origine: String(r.origine ?? 'Database'),
    penaleImporto: r.penale_importo == null ? null : n(r.penale_importo),
    calendarEventId: String(r.calendar_event_id ?? ''),
    checkinConfermatoIl: r.checkin_confermato_il ? new Date(r.checkin_confermato_il as string | Date).toISOString() : null,
    daVerificare: !!r.da_verificare, daVerificareMotivo: (r.da_verificare_motivo as string | null) ?? null,
    regimePrenotazione: String(r.regime_prenotazione ?? 'Ordinario'), regimeMotivo: (r.regime_motivo as string | null) ?? null,
    note: String(r.note ?? ''),
    pagamenti: pagamentiRiga,
    schedine: schedineRiga,
    documentiIdentita,
  };
}

/** Tutte le prenotazioni, con ospite/alloggio/immobile/proprietario risolti, ordinate per check-in. */
export async function leggiPrenotazioniDb(): Promise<PrenotazioneVista[]> {
  const db = getDb();
  const righe = await db
    .select({
      id: prenotazioni.id,
      checkin: prenotazioni.checkin,
      checkout: prenotazioni.checkout,
      canale: prenotazioni.canale,
      lordo: prenotazioni.lordo,
      commissione: prenotazioni.commissione,
      cedolare: prenotazioni.cedolare,
      costo_pulizia: prenotazioni.costo_pulizia,
      fee_gestione: prenotazioni.fee_gestione,
      utile: prenotazioni.utile,
      netto_proprietario: prenotazioni.netto_proprietario,
      stato: prenotazioni.stato,
      numero_ospiti: prenotazioni.numero_ospiti,
      origine: prenotazioni.origine,
      penale_importo: prenotazioni.penale_importo,
      calendar_event_id: prenotazioni.calendar_event_id,
      checkin_confermato_il: prenotazioni.checkin_confermato_il,
      da_verificare: prenotazioni.da_verificare, da_verificare_motivo: prenotazioni.da_verificare_motivo,
      regime_prenotazione: prenotazioni.regime_prenotazione, regime_motivo: prenotazioni.regime_motivo,
      note: prenotazioni.note,
      ospite_id: prenotazioni.ospite_id,
      ospite_nome: ospiti.nome,
      ospite_cognome: ospiti.cognome,
      telefono: ospiti.telefono,
      alloggio: alloggi.nome,
      immobile: immobili.nome,
      proprietario: proprietari.nome,
    })
    .from(prenotazioni)
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .innerJoin(proprietari, eq(proprietari.id, immobili.proprietario_id))
    .orderBy(prenotazioni.checkin);

  const righePag = await db.select({
    id: pagamenti.id, prenotazione_id: pagamenti.prenotazione_id, tipo: pagamenti.tipo,
    importo: pagamenti.importo, data: pagamenti.data, metodo: pagamenti.metodo,
  }).from(pagamenti);
  const pagamentiPerPren = new Map<string, PrenotazioneVista['pagamenti']>();
  for (const p of righePag) {
    const lista = pagamentiPerPren.get(p.prenotazione_id) ?? [];
    lista.push({ id: p.id, tipo: p.tipo, importo: n(p.importo), data: p.data, metodo: p.metodo });
    pagamentiPerPren.set(p.prenotazione_id, lista);
  }

  // Schedine ricevute dal check-in online — per far vedere a Raffaele cosa hanno compilato gli
  // ospiti prima di mandare il link con le info della stanza (vedi wiki/decisioni per il flusso
  // di revisione manuale deciso il 19/09/2026).
  const righeSchedine = await db.select({
    id: schedine.id, prenotazione_id: schedine.prenotazione_id, cognome: schedine.cognome,
    nome: schedine.nome, tipoDocumento: schedine.tipo_documento, numeroDocumento: schedine.numero_documento,
    rapporto: schedine.tipo_alloggiato, stato: schedine.stato, creatoIl: schedine.creato_il,
  }).from(schedine);
  const schedinePerPren = new Map<string, PrenotazioneVista['schedine']>();
  for (const s of righeSchedine) {
    const lista = schedinePerPren.get(s.prenotazione_id) ?? [];
    lista.push({
      id: s.id, cognome: s.cognome, nome: s.nome, tipoDocumento: s.tipoDocumento ?? '',
      numeroDocumento: mascheraDocumento(s.numeroDocumento), rapporto: s.rapporto ?? '', stato: s.stato,
      creatoIl: new Date(s.creatoIl).toISOString(),
    });
    schedinePerPren.set(s.prenotazione_id, lista);
  }

  const righeDoc = await db.select({ prenotazione_id: documenti.prenotazione_id }).from(documenti)
    .where(eq(documenti.tipo, 'Documento identità'));
  const docPerPren = new Map<string, number>();
  for (const d of righeDoc) if (d.prenotazione_id) docPerPren.set(d.prenotazione_id, (docPerPren.get(d.prenotazione_id) ?? 0) + 1);

  return righe.map((r) => mappaPrenotazione(
    r as Record<string, unknown>,
    pagamentiPerPren.get(String(r.id)) ?? [],
    schedinePerPren.get(String(r.id)) ?? [],
    docPerPren.get(String(r.id)) ?? 0,
  ));
}

/** Prenotazioni con check-in o check-out tra due date (incluse) — per digest e promemoria. */
export async function prenotazioniNellaFinestraDb(daISO: string, aISO: string): Promise<PrenotazioneVista[]> {
  const tutte = await leggiPrenotazioniDb();
  return tutte.filter((p) => (p.checkin >= daISO && p.checkin <= aISO) || (p.checkout >= daISO && p.checkout <= aISO));
}

// ── Ospiti ───────────────────────────────────────────────────────────────────

/** Elenco ospiti per la schermata: SENZA i record di prova (punto 4, 23/11/2026), ciascuno con lo storico dei soggiorni
 *  (date, alloggio, canale, stato) da cui la schermata ricava ultimo soggiorno e numero di soggiorni per i filtri. */
export async function leggiOspitiDb() {
  const db = getDb();
  const [elenco, storico] = await Promise.all([
    db.select().from(ospiti).where(eq(ospiti.di_prova, false)).orderBy(ospiti.cognome, ospiti.nome),
    soggiorniPerOspite(),
  ]);
  return elenco.map((o) => ({ ...o, soggiorni: storico.get(o.id) ?? [] }));
}

export async function ospiteConSoggiorniDb(ospiteId: string) {
  const db = getDb();
  const [o] = await db.select().from(ospiti).where(eq(ospiti.id, ospiteId));
  if (!o) return null;
  const soggiorni = await db
    .select({
      id: prenotazioni.id, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout,
      alloggio: alloggi.nome, canale: prenotazioni.canale, stato: prenotazioni.stato, lordo: prenotazioni.lordo,
    })
    .from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .where(eq(prenotazioni.ospite_id, ospiteId))
    .orderBy(desc(prenotazioni.checkin));
  return { ospite: o, soggiorni };
}

// ── Anagrafica (proprietari / immobili / alloggi) ────────────────────────────

export async function leggiAnagraficaDb() {
  const db = getDb();
  const props = await db.select().from(proprietari).orderBy(proprietari.nome);
  const imms = await db.select().from(immobili);
  const allo = await db.select().from(alloggi);
  return props.map((p) => ({
    ...p,
    immobili: imms.filter((i) => i.proprietario_id === p.id).map((i) => ({
      ...i,
      alloggi: allo.filter((a) => a.immobile_id === i.id).map((a) => ({ ...a, wifi_password: null, wifi_password_impostata: !!a.wifi_password })),
    })),
  }));
}

/** Elenco preventivi (per la sezione Documenti). Più recenti prima. */
export async function leggiPreventiviDb() {
  const db = getDb();
  const righe = await db
    .select({
      id: preventivi.id, codice: preventivi.codice, stato: preventivi.stato,
      checkin: preventivi.checkin, checkout: preventivi.checkout, numeroOspiti: preventivi.numero_ospiti,
      prezzoNotte: preventivi.prezzo_notte, totalePieno: preventivi.totale_pieno,
      sconto: preventivi.sconto, scontoTipo: preventivi.sconto_tipo, totale: preventivi.totale,
      validoOre: preventivi.valido_ore, note: preventivi.note,
      creatoIl: preventivi.creato_il, inviatoIl: preventivi.inviato_il, accettatoIl: preventivi.accettato_il,
      prenotazioneId: preventivi.prenotazione_id,
      alloggioId: preventivi.alloggio_id, alloggio: alloggi.nome, immobile: immobili.nome,
      ospiteId: preventivi.ospite_id, ospiteNome: ospiti.nome, ospiteCognome: ospiti.cognome, ospiteTelefono: ospiti.telefono,
      versione: preventivi.versione, versioneDi: preventivi.versione_di,
    })
    .from(preventivi)
    .innerJoin(alloggi, eq(alloggi.id, preventivi.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .leftJoin(ospiti, eq(ospiti.id, preventivi.ospite_id))
    .orderBy(desc(preventivi.creato_il));
  // Per i preventivi accettati: le differenze tra il preventivo e la prenotazione collegata (importo, date, ospiti…), sempre visibili.
  const legate = righe.filter((r) => r.prenotazioneId).map((r) => r.prenotazioneId as string);
  const pren = legate.length ? await db.select({ id: prenotazioni.id, alloggioId: prenotazioni.alloggio_id, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout, numeroOspiti: prenotazioni.numero_ospiti, ospiteId: prenotazioni.ospite_id, lordo: prenotazioni.lordo, stato: prenotazioni.stato, alloggio: alloggi.nome }).from(prenotazioni).innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id)).where(inArray(prenotazioni.id, legate)) : [];
  return righe.map((r) => {
    const b = pren.find((x) => x.id === r.prenotazioneId);
    const differenze = b ? differenzePreventivoPrenotazione(
      { alloggioId: r.alloggioId, checkin: r.checkin, checkout: r.checkout, numeroOspiti: r.numeroOspiti, ospiteId: r.ospiteId, totale: Number(r.totale) },
      { alloggioId: b.alloggioId, checkin: b.checkin, checkout: b.checkout, numeroOspiti: b.numeroOspiti, ospiteId: b.ospiteId, lordo: Number(b.lordo), stato: b.stato },
      { alloggioPreventivo: r.alloggio, alloggioPrenotazione: b.alloggio }) : [];
    return { ...r, differenze };
  });
}

/** Richieste dal sito vetrina non ancora trasformate in preventivo (stato 'Nuova'). */
export async function richiesteNuoveDb() {
  const db = getDb();
  return db
    .select({
      id: richiestePubbliche.id, checkin: richiestePubbliche.checkin, checkout: richiestePubbliche.checkout,
      numeroOspiti: richiestePubbliche.numero_ospiti, nome: richiestePubbliche.nome, telefono: richiestePubbliche.telefono,
      note: richiestePubbliche.note, creatoIl: richiestePubbliche.creato_il,
      alloggioId: richiestePubbliche.alloggio_id, alloggio: alloggi.nome,
    })
    .from(richiestePubbliche)
    .innerJoin(alloggi, eq(alloggi.id, richiestePubbliche.alloggio_id))
    .where(eq(richiestePubbliche.stato, 'Nuova'))
    .orderBy(desc(richiestePubbliche.creato_il));
}

// Le query e le tabelle "Vita personale" sono passate a plancia-raffaele (query il 18/09/2026,
// tabelle e database il 01/10/2026): qui non esistono più.

/** Documenti veri salvati su Drive (contratti, ricevute...) — per la scheda Documenti,
 *  accanto ai preventivi. Solo quelli generati dopo il 13/09/2026: vedi registraDocumento
 *  in src/lib/documenti.ts. */
export async function leggiDocumentiDb() {
  const db = getDb();
  return db
    .select({
      id: documenti.id, tipo: documenti.tipo, nome: documenti.nome,
      ospiteId: documenti.ospite_id, prenotazioneId: documenti.prenotazione_id,
      proprietarioId: documenti.proprietario_id,
      driveUrl: documenti.drive_url, caricatoIl: documenti.caricato_il,
    })
    .from(documenti)
    .orderBy(desc(documenti.caricato_il));
}

/** Un preventivo con i dati che servono al PDF. */
export async function preventivoPerPdf(id: string) {
  const db = getDb();
  const [p] = await db
    .select({
      alloggioId: preventivi.alloggio_id, checkin: preventivi.checkin, checkout: preventivi.checkout,
      numeroOspiti: preventivi.numero_ospiti, prezzoNotte: preventivi.prezzo_notte,
      sconto: preventivi.sconto, scontoTipo: preventivi.sconto_tipo, validoOre: preventivi.valido_ore,
      note: preventivi.note, codice: preventivi.codice,
      ospiteNome: ospiti.nome, ospiteCognome: ospiti.cognome, ospiteTelefono: ospiti.telefono,
    })
    .from(preventivi)
    .leftJoin(ospiti, eq(ospiti.id, preventivi.ospite_id))
    .where(eq(preventivi.id, id));
  return p ?? null;
}

/** Solo i campi che un ospite può vedere di un suo preventivo (link pubblico /p/[id],
 *  condiviso su WhatsApp) — niente creato_da, note interne o altri dati di gestione. */
export async function preventivoPubblico(id: string) {
  const db = getDb();
  const [p] = await db
    .select({
      codice: preventivi.codice, stato: preventivi.stato,
      checkin: preventivi.checkin, checkout: preventivi.checkout, numeroOspiti: preventivi.numero_ospiti,
      totale: preventivi.totale, sconto: preventivi.sconto, validoOre: preventivi.valido_ore,
      alloggio: alloggi.nome, immobile: immobili.nome, comune: immobili.comune,
      ospiteNome: ospiti.nome,
    })
    .from(preventivi)
    .innerJoin(alloggi, eq(alloggi.id, preventivi.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .leftJoin(ospiti, eq(ospiti.id, preventivi.ospite_id))
    .where(eq(preventivi.id, id));
  return p ?? null;
}

/** Eventi locali futuri o in corso (sagre, fiere...) per decidere i prezzi. */
export async function leggiEventiLocaliDb() {
  const oggi = new Date().toISOString().slice(0, 10);
  return getDb().select().from(eventiLocali).where(gte(eventiLocali.al, oggi)).orderBy(eventiLocali.dal);
}

/** Link utili del sistema (sito vetrina, check-in, ecc.), rubrica tenuta a mano da Raffaele. */
export async function leggiLinkUtiliDb() {
  return getDb().select().from(linkUtili).orderBy(linkUtili.ordine, linkUtili.creato_il);
}

/** Prezzi consigliati per periodo (con nome alloggio; null = tutti). */
export async function leggiPrezziPeriodoDb() {
  const oggi = new Date().toISOString().slice(0, 10);
  return getDb()
    .select({
      id: prezziPeriodo.id, dal: prezziPeriodo.dal, al: prezziPeriodo.al,
      prezzoNotte: prezziPeriodo.prezzo_notte, note: prezziPeriodo.note,
      alloggioId: prezziPeriodo.alloggio_id, alloggio: alloggi.nome,
    })
    .from(prezziPeriodo)
    .leftJoin(alloggi, eq(alloggi.id, prezziPeriodo.alloggio_id))
    .where(gte(prezziPeriodo.al, oggi))
    .orderBy(prezziPeriodo.dal);
}

/** Elenco alloggi con nome immobile — sostituisce la lista hardcoded di src/lib/strutture.ts. */
export async function leggiAlloggiDb() {
  const db = getDb();
  const righe = await db
    .select({
      id: alloggi.id, nome: alloggi.nome, attivo: alloggi.attivo, regimeFiscale: alloggi.regime_fiscale,
      costoPulizia: alloggi.costo_pulizia, haSelfCheckin: alloggi.ha_self_checkin,
      // La password WiFi non esce mai da qui (punto 5, 23/11/2026): solo se è impostata. Il valore si legge da /api/nuovo/rivela.
      emoji: alloggi.emoji, wifiSsid: alloggi.wifi_ssid, wifiPasswordImpostata: sql<boolean>`${alloggi.wifi_password} is not null and ${alloggi.wifi_password} <> ''`,
      checkinGuideUrl: alloggi.checkin_guide_url, trasmetteAlloggiati: alloggi.trasmette_alloggiati,
      impostaSoggiornoComune: alloggi.imposta_soggiorno_comune,
      immobile: immobili.nome, indirizzo: immobili.indirizzo,
    })
    .from(alloggi)
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id));
  return ordinaAlloggi(righe);
}

/** Blocchi manuali di TUTTI gli alloggi (futuri/in corso) — per mostrarli nel calendario
 *  generale insieme alle prenotazioni, senza dover aprire la scheda di un singolo alloggio. */
export async function leggiTuttiIBlocchiDb() {
  const oggi = new Date().toISOString().slice(0, 10);
  return getDb()
    .select({
      id: blocchiCalendario.id, alloggioId: blocchiCalendario.alloggio_id, alloggio: alloggi.nome,
      checkin: blocchiCalendario.checkin, checkout: blocchiCalendario.checkout, nota: blocchiCalendario.nota,
    })
    .from(blocchiCalendario)
    .innerJoin(alloggi, eq(alloggi.id, blocchiCalendario.alloggio_id))
    .where(gte(blocchiCalendario.checkout, oggi))
    .orderBy(blocchiCalendario.checkin);
}

// ── Gestione (spese, scadenze, pulizie) ─────────────────────────────────────

export async function leggiSpeseDb() {
  const db = getDb();
  return db
    .select({
      id: spese.id, data: spese.data, descrizione: spese.descrizione, importo: spese.importo,
      categoria: categorieSpesa.nome, categoriaId: spese.categoria_id, immobile: immobili.nome, alloggio: alloggi.nome, metodo: spese.metodo_pagamento,
      note: spese.note, haRicevuta: sql<boolean>`${spese.scontrino_documento_id} is not null`, ricorrente: sql<boolean>`${spese.ricorrente_id} is not null`,
    })
    .from(spese)
    .innerJoin(categorieSpesa, eq(categorieSpesa.id, spese.categoria_id))
    .leftJoin(immobili, eq(immobili.id, spese.immobile_id))
    .leftJoin(alloggi, eq(alloggi.id, spese.alloggio_id))
    .orderBy(desc(spese.data));
}

export async function leggiCategorieSpesaDb() {
  const db = getDb();
  return db.select({ id: categorieSpesa.id, nome: categorieSpesa.nome }).from(categorieSpesa).where(eq(categorieSpesa.attiva, true)).orderBy(categorieSpesa.nome);
}

export async function leggiScadenzeDb() {
  const db = getDb();
  return db
    .select({
      id: scadenze.id, titolo: scadenze.titolo, ente: scadenze.ente, dataScadenza: scadenze.data_scadenza,
      ricorrenza: scadenze.ricorrenza, note: scadenze.note,
      ultimoCompletamento: scadenze.ultimo_completamento, immobile: immobili.nome,
      stato: scadenze.stato, chiusaIl: scadenze.chiusa_il, motivoChiusura: scadenze.motivo_chiusura,
      ultimaRicevuta: sql<boolean>`exists (select 1 from scadenze_storico h where h.scadenza_id = ${scadenze.id} and h.ricevuta_documento_id is not null and h.fatta_il = (select max(h2.fatta_il) from scadenze_storico h2 where h2.scadenza_id = ${scadenze.id}))`,
      volteFatta: sql<number>`(select count(*)::int from scadenze_storico h where h.scadenza_id = ${scadenze.id})`,
    })
    .from(scadenze)
    .leftJoin(immobili, eq(immobili.id, scadenze.immobile_id))
    .orderBy(scadenze.data_scadenza);
}

/** Pulizie con addetto, orario, note e checklist (voci dell'alloggio e voci spuntate), e il prossimo check-in dello stesso alloggio:
 *  se è lo stesso giorno della pulizia, la pulizia è urgente (punto 9, 23/11/2026). */
export async function leggiPulizieDb() {
  const db = getDb();
  const righe = await db
    .select({
      id: pulizie.id, data: pulizie.data, alloggioId: pulizie.alloggio_id, alloggio: alloggi.nome,
      confermataIl: pulizie.confermata_il, note: pulizie.note, origine: pulizie.origine,
      addettoId: pulizie.addetto_id, addettoNome: utenti.nome, prenotazioneId: pulizie.prenotazione_id,
      pagata: pulizie.pagata, importo: pulizie.importo,
      oraPrevista: pulizie.ora_prevista, checklistFatta: pulizie.checklist_fatta, checklistAlloggio: alloggi.checklist_pulizie,
    })
    .from(pulizie)
    .innerJoin(alloggi, eq(alloggi.id, pulizie.alloggio_id))
    .leftJoin(utenti, eq(utenti.id, pulizie.addetto_id))
    .orderBy(desc(pulizie.data));
  const arrivi = await db.select({ alloggioId: prenotazioni.alloggio_id, checkin: prenotazioni.checkin, id: prenotazioni.id })
    .from(prenotazioni).where(sql`${prenotazioni.stato} in ('Attiva', 'In attesa di conferma')`);
  return righe.map((r) => {
    const prossimi = arrivi.filter((a) => a.alloggioId === r.alloggioId && a.checkin >= r.data && a.id !== r.prenotazioneId).map((a) => a.checkin).sort();
    let fatte: string[] = [];
    try { const j = r.checklistFatta ? JSON.parse(r.checklistFatta) : []; if (Array.isArray(j)) fatte = j.map(String); } catch { /* checklist illeggibile: si riparte vuota */ }
    const { checklistAlloggio, checklistFatta: _c, ...resto } = r;
    void _c;
    return { ...resto, prossimoCheckin: prossimi[0] ?? null, checklist: checklistDi(checklistAlloggio), checklistFatta: fatte };
  });
}

// ── Riepiloghi (dashboard / rendiconti) ────────────────────────────────────

/** Sintesi sintetica di un mese (n° prenotazioni, lordo, netto proprietario) — per i confronti.
 *  Stesse regole del rendiconto: i soggiorni a cavallo di due mesi si dividono in proporzione alle notti,
 *  la pulizia sta nel mese del check-out, la penale nel mese del check-in (26/12/2026). */
async function sintesiRendiconto(
  db: ReturnType<typeof getDb>, proprietarioId: string | null, anno: number, mese: number,
  ambito: { immobileId?: string; alloggioId?: string } | undefined, stati: string[],
) {
  const [daISO, aISO] = estremiMese(anno, mese);
  const [pDa, pA] = periodoMese(anno, mese);
  const conds = [
    lte(prenotazioni.checkin, aISO), gte(prenotazioni.checkout, daISO),
    inArray(prenotazioni.stato, [...stati, STATO_PENALE] as never[]),
  ];
  if (proprietarioId) conds.push(eq(immobili.proprietario_id, proprietarioId));
  if (ambito?.immobileId) conds.push(eq(immobili.id, ambito.immobileId));
  if (ambito?.alloggioId) conds.push(eq(alloggi.id, ambito.alloggioId));
  const rows = await db
    .select({
      stato: prenotazioni.stato, penale: prenotazioni.penale_importo, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout,
      lordo: prenotazioni.lordo, commissione: prenotazioni.commissione, cedolare: prenotazioni.cedolare, pulizia: prenotazioni.costo_pulizia,
      fee: prenotazioni.fee_gestione, utile: prenotazioni.utile, netto: prenotazioni.netto_proprietario,
    })
    .from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .where(and(...conds));
  let n = 0, lordo = 0, netto = 0;
  for (const r of rows) {
    const checkinNelMese = r.checkin >= pDa && r.checkin < pA;
    if (r.stato === STATO_PENALE) {
      if (checkinNelMese) { const v = Number(r.penale ?? 0); lordo += v; netto += v; }
      continue;
    }
    if (!toccaIlPeriodo(r, pDa, pA)) continue;
    if (checkinNelMese) n++;
    const q = importiNelPeriodo(r, {
      lordo: Number(r.lordo), commissione: Number(r.commissione), cedolare: Number(r.cedolare), feeGestione: Number(r.fee),
      costoPulizia: Number(r.pulizia), utile: Number(r.utile), nettoProprietario: Number(r.netto),
    }, pDa, pA);
    lordo += q.lordo; netto += q.nettoProprietario;
  }
  return {
    prenotazioni: n,
    lordo: Math.round(lordo * 100) / 100,
    nettoProprietario: Math.round(netto * 100) / 100,
  };
}

/** Rendiconto di un proprietario per un mese: i soggiorni che toccano quel mese (quota per notti, pulizia nel mese del check-out, dal 26/12/2026),
 *  la cascata economica per ciascuna, i totali, i confronti (mese scorso, stesso mese anno
 *  scorso) e la previsione per il mese successivo. Base per il PDF e la pagina proprietario.
 *  `ambito` opzionale: limita a un singolo immobile o a un singolo alloggio del proprietario.
 *  `proprietarioId` può essere `null` per il quadro generale su TUTTI i proprietari insieme
 *  (aggiunto 20/09/2026, richiesto da Raffaele per avere sempre una vista d'insieme) — in quel
 *  caso `ambito` non ha senso e va ignorato dal chiamante. */
export async function rendicontoProprietarioDb(
  proprietarioId: string | null, anno: number, mese: number,
  ambito?: { immobileId?: string; alloggioId?: string },
) {
  const db = getDb();
  const [daISO, aISO] = estremiMese(anno, mese);
  const [pDa, pA] = periodoMese(anno, mese);
  let nomeProprietario = 'Tutti i proprietari';
  if (proprietarioId) {
    const [prop] = await db.select().from(proprietari).where(eq(proprietari.id, proprietarioId));
    if (!prop) return null;
    nomeProprietario = prop.nome;
  }

  // etichetta dell'ambito + immobile di riferimento per filtrare le spese
  let ambitoEtichetta = 'Tutti gli immobili';
  let speseImmobileId: string | undefined;
  if (ambito?.alloggioId) {
    const [al] = await db.select({ nome: alloggi.nome, immNome: immobili.nome, immId: immobili.id })
      .from(alloggi).innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
      .where(eq(alloggi.id, ambito.alloggioId));
    if (al) { ambitoEtichetta = `${al.nome} — ${al.immNome}`; speseImmobileId = al.immId; }
  } else if (ambito?.immobileId) {
    const [im] = await db.select({ nome: immobili.nome }).from(immobili).where(eq(immobili.id, ambito.immobileId));
    if (im) { ambitoEtichetta = im.nome; speseImmobileId = ambito.immobileId; }
  }

  // Soggiorni che toccano il mese (notti dentro, o check-out dentro per la pulizia); le penali solo col check-in nel mese.
  const righeConds = [
    lte(prenotazioni.checkin, aISO), gte(prenotazioni.checkout, daISO),
    inArray(prenotazioni.stato, ['Attiva', STATO_PENALE]),
  ];
  if (proprietarioId) righeConds.push(eq(immobili.proprietario_id, proprietarioId));
  if (ambito?.immobileId) righeConds.push(eq(immobili.id, ambito.immobileId));
  if (ambito?.alloggioId) righeConds.push(eq(alloggi.id, ambito.alloggioId));

  const trovate = await db
    .select({
      stato: prenotazioni.stato, penaleImporto: prenotazioni.penale_importo,
      id: prenotazioni.id, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout,
      alloggio: alloggi.nome, immobile: immobili.nome, canale: prenotazioni.canale,
      numeroOspiti: prenotazioni.numero_ospiti,
      lordo: prenotazioni.lordo, commissione: prenotazioni.commissione, cedolare: prenotazioni.cedolare,
      costoPulizia: prenotazioni.costo_pulizia, feeGestione: prenotazioni.fee_gestione,
      utile: prenotazioni.utile, nettoProprietario: prenotazioni.netto_proprietario,
      ospiteNome: ospiti.nome, ospiteCognome: ospiti.cognome,
      regime: prenotazioni.regime_prenotazione,
      impostaSoggiornoImporto: alloggi.imposta_soggiorno_importo, impostaSoggiornoMaxNotti: alloggi.imposta_soggiorno_max_notti,
    })
    .from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .where(and(...righeConds))
    .orderBy(prenotazioni.checkin);
  // La riga con penale porta solo la penale (nel mese del check-in); una penale senza importo non compare.
  // Un soggiorno a cavallo di due mesi porta la quota del mese in proporzione alle notti; la pulizia sta nel mese del check-out (26/12/2026).
  const righe = trovate.flatMap((r) => {
    const checkinNelMese = r.checkin >= pDa && r.checkin < pA;
    if (r.stato === STATO_PENALE) {
      if (!checkinNelMese || !(Number(r.penaleImporto) > 0)) return [];
      const i = importiPenale(r.penaleImporto);
      return [{
        ...r, penale: true, checkinNelMese, nottiMese: 0, nottiTotali: 0,
        lordo: String(i.lordo), commissione: '0', cedolare: '0', costoPulizia: '0', feeGestione: '0', utile: String(i.utile), nettoProprietario: String(i.nettoProprietario),
      }];
    }
    if (!toccaIlPeriodo(r, pDa, pA)) return [];
    const q = importiNelPeriodo(r, {
      lordo: Number(r.lordo), commissione: Number(r.commissione), cedolare: Number(r.cedolare), feeGestione: Number(r.feeGestione),
      costoPulizia: Number(r.costoPulizia), utile: Number(r.utile), nettoProprietario: Number(r.nettoProprietario),
    }, pDa, pA);
    return [{
      ...r, penale: false, checkinNelMese, nottiMese: nottiNelPeriodo(r, pDa, pA), nottiTotali: nottiTotali(r),
      lordo: String(q.lordo), commissione: String(q.commissione), cedolare: String(q.cedolare), costoPulizia: String(q.costoPulizia),
      feeGestione: String(q.feeGestione), utile: String(q.utile), nettoProprietario: String(q.nettoProprietario),
    }];
  });

  const speseConds = [gte(spese.data, daISO), lte(spese.data, aISO)];
  if (proprietarioId) speseConds.push(eq(immobili.proprietario_id, proprietarioId));
  if (speseImmobileId) speseConds.push(eq(immobili.id, speseImmobileId));
  const speseRighe = await db
    .select({ id: spese.id, data: spese.data, descrizione: spese.descrizione, importo: spese.importo, categoria: categorieSpesa.nome, immobile: immobili.nome })
    .from(spese)
    .innerJoin(categorieSpesa, eq(categorieSpesa.id, spese.categoria_id))
    .innerJoin(immobili, eq(immobili.id, spese.immobile_id))
    .where(and(...speseConds));

  // imposta di soggiorno per prenotazione: notti (cap max) × persone × importo/persona/notte
  const nottiDi = (ci: string, co: string) => Math.max(1, Math.round((Date.parse(co) - Date.parse(ci)) / 864e5));
  const impostaDi = (r: typeof righe[number]) => {
    if (r.penale) return 0;
    if (!r.checkinNelMese) return 0; // la tassa di soggiorno resta nel mese del check-in (26/12/2026)
    if (r.regime === 'No Tax') return 0; // regime No Tax: esente da ogni imposta, tassa di soggiorno compresa (23/11/2026)
    const imp = Number(r.impostaSoggiornoImporto);
    if (!imp) return 0;
    let notti = nottiDi(r.checkin, r.checkout);
    if (r.impostaSoggiornoMaxNotti) notti = Math.min(notti, r.impostaSoggiornoMaxNotti);
    return Math.round(notti * r.numeroOspiti * imp * 100) / 100;
  };

  const t = righe.reduce((s, r) => ({
    lordo: s.lordo + Number(r.lordo), commissione: s.commissione + Number(r.commissione),
    cedolare: s.cedolare + Number(r.cedolare), costoPulizia: s.costoPulizia + Number(r.costoPulizia),
    feeGestione: s.feeGestione + Number(r.feeGestione), utile: s.utile + Number(r.utile),
    nettoProprietario: s.nettoProprietario + Number(r.nettoProprietario),
    impostaSoggiorno: s.impostaSoggiorno + impostaDi(r),
  }), { lordo: 0, commissione: 0, cedolare: 0, costoPulizia: 0, feeGestione: 0, utile: 0, nettoProprietario: 0, impostaSoggiorno: 0 });
  const totSpese = speseRighe.reduce((s, r) => s + Number(r.importo), 0);

  // ── Confronti e previsione ──────────────────────────────────────────────
  const [mesePrec, annoMesePrec] = mese === 1 ? [12, anno - 1] : [mese - 1, anno];
  const [mesePros, annoMesePros] = mese === 12 ? [1, anno + 1] : [mese + 1, anno];
  const ATTIVE = ['Attiva'];
  const ACQUISITE = ['Attiva', 'In attesa di conferma'];

  const [meseScorso, annoScorso, previstoAcquisito, previstoStorico] = await Promise.all([
    sintesiRendiconto(db, proprietarioId, annoMesePrec, mesePrec, ambito, ATTIVE),
    sintesiRendiconto(db, proprietarioId, anno - 1, mese, ambito, ATTIVE),
    sintesiRendiconto(db, proprietarioId, annoMesePros, mesePros, ambito, ACQUISITE),
    sintesiRendiconto(db, proprietarioId, annoMesePros - 1, mesePros, ambito, ATTIVE),
  ]);

  const nettoFinale = Math.round((t.nettoProprietario - totSpese) * 100) / 100;

  return {
    proprietario: nomeProprietario, anno, mese,
    ambito: {
      etichetta: ambitoEtichetta,
      tipo: ambito?.alloggioId ? 'alloggio' : ambito?.immobileId ? 'immobile' : 'tutto',
      immobileId: ambito?.immobileId ?? null, alloggioId: ambito?.alloggioId ?? null,
    },
    righe: righe.map((r) => ({ ...r, ospite: `${r.ospiteNome} ${r.ospiteCognome}`.trim() + (r.penale ? ' (penale)' : r.nottiMese < r.nottiTotali ? (r.nottiMese === 0 ? ' (solo pulizia)' : ` (${r.nottiMese} di ${r.nottiTotali} notti)`) : ''), impostaSoggiorno: impostaDi(r) })),
    spese: speseRighe,
    totali: { ...t, totSpese, nettoFinale, numPrenotazioni: righe.filter((r) => !r.penale && r.checkinNelMese).length },
    confronti: {
      meseScorso: { anno: annoMesePrec, mese: mesePrec, ...meseScorso },
      annoScorso: { anno: anno - 1, mese, ...annoScorso },
      previsione: {
        anno: annoMesePros, mese: mesePros,
        acquisito: previstoAcquisito,
        annoScorso: previstoStorico,
      },
    },
  };
}

/** Cose da fare / che mancano — alimenta la sezione "cosa manca" della dashboard. */
export async function cosaMancaDb(oggiISO: string) {
  const db = getDb();
  const fra14 = new Date(Date.parse(oggiISO) + 14 * 864e5).toISOString().slice(0, 10);

  // Stesso filtro di sicurezza della scheda Alloggiati Web (src/lib/alloggiatiInvio.ts,
  // schedineDaInviareAlloggiati): senza, le schedine "No Tax" — che non vanno MAI inviate,
  // per scelta esplicita di Raffaele — restavano segnate "da inviare" per sempre, anche se
  // i dati erano già stati inseriti, comparendo qui come falso "manca ancora qualcosa".
  // Scoperto il 22/09/2026 con la schedina di Marcello Vaghi (Il Tulipano, No Tax).
  const schedineDaInviare = await db
    .select({ id: schedine.id, cognome: schedine.cognome, nome: schedine.nome, scadeIl: schedine.scade_il, alloggio: alloggi.nome })
    .from(schedine)
    .innerJoin(prenotazioni, eq(prenotazioni.id, schedine.prenotazione_id))
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .where(and(
      eq(schedine.stato, 'Da inviare'),
      eq(alloggi.trasmette_alloggiati, true),
      sql`${prenotazioni.canale} <> 'No Tax' AND ${prenotazioni.regime_prenotazione} <> 'No Tax'`,
      eq(prenotazioni.stato, 'Attiva'),
    ));

  const scadenzeVicine = await db
    .select({ id: scadenze.id, titolo: scadenze.titolo, dataScadenza: scadenze.data_scadenza, immobile: immobili.nome })
    .from(scadenze)
    .leftJoin(immobili, eq(immobili.id, scadenze.immobile_id))
    .where(and(gte(scadenze.data_scadenza, oggiISO), lte(scadenze.data_scadenza, fra14)))
    .orderBy(scadenze.data_scadenza);

  const pulizieDaFare = await db
    .select({ id: pulizie.id, data: pulizie.data, alloggio: alloggi.nome })
    .from(pulizie)
    .innerJoin(alloggi, eq(alloggi.id, pulizie.alloggio_id))
    .where(and(sql`${pulizie.confermata_il} IS NULL`, lte(pulizie.data, fra14)));

  // pagamenti: prenotazioni Diretto/No Tax attive senza saldo completo (semplificato: nessun pagamento registrato)
  const senzaPagamento = await db
    .select({ id: prenotazioni.id, ospite: sql<string>`${ospiti.nome} || ' ' || ${ospiti.cognome}`.as('ospite'), checkin: prenotazioni.checkin, lordo: prenotazioni.lordo, alloggio: alloggi.nome })
    .from(prenotazioni)
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .leftJoin(pagamenti, eq(pagamenti.prenotazione_id, prenotazioni.id))
    .where(and(
      eq(prenotazioni.stato, 'Attiva'),
      sql`${prenotazioni.canale} IN ('Diretto', 'No Tax')`,
      gte(prenotazioni.checkin, oggiISO),
      sql`${pagamenti.id} IS NULL`,
    ));

  return { schedineDaInviare, scadenzeVicine, pulizieDaFare, pagamentiInSospeso: senzaPagamento };
}

/** Totali economici del mese (1-12) per immobile — base per la dashboard e i rendiconti.
 *  Stesse regole del rendiconto (26/12/2026): quota delle notti del mese, pulizia nel mese del check-out, penale nel mese del check-in. */
export async function riepilogoMeseDb(anno: number, mese: number) {
  const db = getDb();
  const [daISO, aISO] = estremiMese(anno, mese);
  const [pDa, pA] = periodoMese(anno, mese);
  const rows = await db
    .select({
      immobile: immobili.nome, proprietario: proprietari.nome, stato: prenotazioni.stato, penale: prenotazioni.penale_importo,
      checkin: prenotazioni.checkin, checkout: prenotazioni.checkout,
      lordo: prenotazioni.lordo, commissione: prenotazioni.commissione, cedolare: prenotazioni.cedolare, pulizia: prenotazioni.costo_pulizia,
      fee: prenotazioni.fee_gestione, utile: prenotazioni.utile, netto: prenotazioni.netto_proprietario,
    })
    .from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .innerJoin(proprietari, eq(proprietari.id, immobili.proprietario_id))
    .where(and(lte(prenotazioni.checkin, aISO), gte(prenotazioni.checkout, daISO), inArray(prenotazioni.stato, ['Attiva', STATO_PENALE])));
  const per = new Map<string, { immobile: string; proprietario: string; prenotazioni: number; lordo: number; utile: number; nettoProprietario: number }>();
  for (const r of rows) {
    const chiave = r.proprietario + '|' + r.immobile;
    const x = per.get(chiave) ?? { immobile: r.immobile, proprietario: r.proprietario, prenotazioni: 0, lordo: 0, utile: 0, nettoProprietario: 0 };
    const checkinNelMese = r.checkin >= pDa && r.checkin < pA;
    if (r.stato === STATO_PENALE) {
      if (checkinNelMese) { const v = Number(r.penale ?? 0); x.lordo += v; x.utile += v; x.nettoProprietario += v; per.set(chiave, x); }
      continue;
    }
    if (!toccaIlPeriodo(r, pDa, pA)) continue;
    if (checkinNelMese) x.prenotazioni++;
    const q = importiNelPeriodo(r, {
      lordo: Number(r.lordo), commissione: Number(r.commissione), cedolare: Number(r.cedolare), feeGestione: Number(r.fee),
      costoPulizia: Number(r.pulizia), utile: Number(r.utile), nettoProprietario: Number(r.netto),
    }, pDa, pA);
    x.lordo += q.lordo; x.utile += q.utile; x.nettoProprietario += q.nettoProprietario;
    per.set(chiave, x);
  }
  const r2 = (n: number) => String(Math.round(n * 100) / 100);
  return [...per.values()].map((x) => ({ immobile: x.immobile, proprietario: x.proprietario, prenotazioni: x.prenotazioni, lordo: r2(x.lordo), utile: r2(x.utile), nettoProprietario: r2(x.nettoProprietario) }));
}
