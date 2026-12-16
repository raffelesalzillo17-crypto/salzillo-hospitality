/**
 * Scritture sul database (Neon). Contraltare di queries.ts.
 * Ogni record creato qui ha origine='Database' → il sync da Google Sheets NON lo tocca.
 *
 * Vedi data/wiki/sintesi/piano-migrazione-database-modello-proprietario.md.
 */

import { and, eq, isNull, isNotNull, lte, gte, or, sql } from 'drizzle-orm';
import { regimeValido } from '../regimePrenotazione';
import { getDb } from './index';
import {
  proprietari, immobili, alloggi, ospiti, prenotazioni, pagamenti, spese, scadenze, categorieSpesa,
  pulizie, contrattiGestione, preventivi, eventiLocali, prezziPeriodo, utenti, blocchiCalendario,
  permessiImmobile, richiestePubbliche, ospitiPrenotazione, schedine, documenti,
  calendariIcal, versamentiSoggiorno, inviiRegione, linkUtili, notifiche, conflittiCalendario,
} from './schema';
import { nonAttiva } from '../statiPrenotazione';
import { nuovaChiaveAccesso, LUNGHEZZA_MINIMA_CHIAVE } from './auth';
import { validaTelefono, validaEmail, validaCodiceFiscale } from '../ospitiQualita';
import { oggiRoma, oraValida, puoSegnarsiFatta } from '../pulizieRegole';
import { differenzePreventivoPrenotazione, MSG_BLOCCATO, preventivoBloccato } from '../preventiviRegole';
import { creaEventoPrenotazione, eliminaEventoPrenotazione } from './calendario';
import { mettiNelCestino } from './registro';
import { randomUUID } from 'node:crypto';
import { calcolaImportiPuri } from '../importi';
import { erroreCampiAlloggio } from '../messaggiOspite';
import {
  ErroreSovrapposizione, validaPeriodo, verificaPeriodoLibero, statoBlocca,
  eErroreVincoloSovrapposizione,
} from './disponibilita';
import {
  scriviNuovaPrenotazioneSuFoglio, aggiornaPrenotazioneSuFoglio,
  scriviSpesaSuFoglio, scriviScadenzaSuFoglio, aggiornaScadenzaSuFoglio,
  scriviOspiteSuFoglio, aggiornaOspiteSuFoglio, confermaPuliziaSuFoglio, annullaConfermaPuliziaSuFoglio,
  scriviPreventivoSuFoglio, aggiornaPreventivoSuFoglio,
  scriviEventoLocaleSuFoglio, aggiornaEventoLocaleSuFoglio, eliminaEventoLocaleSuFoglio,
  scriviProprietarioSuFoglio, scriviImmobileSuFoglio, scriviAlloggioSuFoglio,
  scriviContrattoGestioneSuFoglio, aggiornaContrattoGestioneSuFoglio,
  scriviPrezzoPeriodoSuFoglio, eliminaPrezzoPeriodoSuFoglio, scriviPagamentoSuFoglio,
} from './syncFoglio';

const s = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const oggiISO = () => new Date().toISOString().slice(0, 10);
const nottiTra = (ci: string, co: string) => Math.max(1, Math.round((Date.parse(co) - Date.parse(ci)) / 864e5));

/** Calcola gli importi di una prenotazione dal listino attuale dell'alloggio + il contratto
 *  di gestione attivo del suo proprietario. Le prenotazioni SALVANO questi valori: se il
 *  regime dell'alloggio cambia domani, le prenotazioni di oggi restano com'erano. */
export async function calcolaImportiPrenotazione(opts: {
  alloggioId: string; canale: string; lordo: number; regimePrenotazione?: string;
}): Promise<{ commissione: number; cedolare: number; costoPulizia: number; feeGestione: number; utile: number; nettoProprietario: number }> {
  const db = getDb();
  const [a] = await db.select({
    regime: alloggi.regime_fiscale, costoPulizia: alloggi.costo_pulizia, immobileId: alloggi.immobile_id,
  }).from(alloggi).where(eq(alloggi.id, opts.alloggioId));
  if (!a) throw new Error('Alloggio non trovato');

  const [im] = await db.select({ proprietarioId: immobili.proprietario_id }).from(immobili).where(eq(immobili.id, a.immobileId));
  const contratti = im ? await db.select().from(contrattiGestione).where(and(
    eq(contrattiGestione.proprietario_id, im.proprietarioId),
    lte(contrattiGestione.dal, oggiISO()),
    or(isNull(contrattiGestione.al), gte(contrattiGestione.al, oggiISO())),
  )) : [];
  const percFee = contratti.length ? Number(contratti[0].percentuale_fee) : 0;

  return calcolaImportiPuri({
    canale: opts.canale, lordo: opts.lordo, regimePrenotazione: opts.regimePrenotazione, regimeFiscale: a.regime, costoPulizia: Number(a.costoPulizia), percentualeFee: percFee,
  });
}

// ── Anagrafica ───────────────────────────────────────────────────────────────

function rigaProprietarioDa(p: typeof proprietari.$inferSelect) {
  return { nome: p.nome, tipo: p.tipo, codiceFiscalePiva: p.codice_fiscale_piva, email: p.email, telefono: p.telefono, iban: p.iban, note: p.note };
}

export async function creaProprietario(d: { nome: string; tipo?: string; codiceFiscalePiva?: string; email?: string; telefono?: string; iban?: string; note?: string }) {
  const db = getDb();
  const [r] = await db.insert(proprietari).values({
    nome: d.nome.trim(), tipo: (d.tipo as 'Persona fisica') || 'Persona fisica',
    codice_fiscale_piva: d.codiceFiscalePiva || null, email: d.email || null,
    telefono: d.telefono || null, iban: d.iban || null, note: d.note || null,
  }).returning();
  await scriviProprietarioSuFoglio(rigaProprietarioDa(r));
  return r;
}
export async function aggiornaProprietario(id: string, d: Record<string, unknown>) {
  const db = getDb();
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries({ nome: d.nome, tipo: d.tipo, codice_fiscale_piva: d.codiceFiscalePiva, email: d.email, telefono: d.telefono, iban: d.iban, note: d.note })) if (v !== undefined) set[k] = v || null;
  const [r] = await db.update(proprietari).set(set).where(eq(proprietari.id, id)).returning();
  await scriviProprietarioSuFoglio(rigaProprietarioDa(r));
  return r;
}

// Stesso principio di eliminaOspite: pensata per un proprietario creato per prova (es. "Giuseppe
// Salzillo" inserito per errore, mai collegato a nulla di vero) — rifiuta se ha già immobili,
// utenti (accesso Proprietario) o contratti di gestione agganciati, per non perdere dati veri.
export async function eliminaProprietario(id: string) {
  const db = getDb();
  const [imm] = await db.select({ n: sql<number>`count(*)` }).from(immobili).where(eq(immobili.proprietario_id, id));
  const [ut] = await db.select({ n: sql<number>`count(*)` }).from(utenti).where(eq(utenti.proprietario_id, id));
  const [ctr] = await db.select({ n: sql<number>`count(*)` }).from(contrattiGestione).where(eq(contrattiGestione.proprietario_id, id));
  const totale = Number(imm.n) + Number(ut.n) + Number(ctr.n);
  if (totale > 0) throw new Error(`Questo proprietario ha ${totale} immobile/utente/contratto agganciati — non si può eliminare.`);
  await db.delete(proprietari).where(eq(proprietari.id, id));
  return { ok: true };
}

async function proprietarioNomePerFoglio(id: string): Promise<string> {
  const [p] = await getDb().select({ nome: proprietari.nome }).from(proprietari).where(eq(proprietari.id, id));
  return p?.nome ?? '';
}
async function scriviImmobileSuFoglioDa(r: typeof immobili.$inferSelect) {
  const proprietarioNome = await proprietarioNomePerFoglio(r.proprietario_id);
  await scriviImmobileSuFoglio({ nome: r.nome, proprietarioNome, indirizzo: r.indirizzo, comune: r.comune, provincia: r.provincia, cin: r.cin, cir: r.cir, note: r.note });
}

export async function creaImmobile(d: { proprietarioId: string; nome: string; indirizzo: string; comune: string; provincia: string; cin?: string; cir?: string; note?: string }) {
  const db = getDb();
  const [r] = await db.insert(immobili).values({
    proprietario_id: d.proprietarioId, nome: d.nome.trim(), indirizzo: d.indirizzo.trim(),
    comune: d.comune.trim(), provincia: d.provincia.trim().toUpperCase(),
    cin: d.cin || null, cir: d.cir || null, note: d.note || null,
  }).returning();
  await scriviImmobileSuFoglioDa(r);
  return r;
}
export async function aggiornaImmobile(id: string, d: Record<string, unknown>) {
  const db = getDb();
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries({ nome: d.nome, indirizzo: d.indirizzo, comune: d.comune, provincia: d.provincia, cin: d.cin, cir: d.cir, note: d.note, proprietario_id: d.proprietarioId })) if (v !== undefined) set[k] = v || null;
  const [r] = await db.update(immobili).set(set).where(eq(immobili.id, id)).returning();
  await scriviImmobileSuFoglioDa(r);
  return r;
}

// Pensata per un immobile creato per prova (es. quello di un proprietario di test) — rifiuta se
// ha ancora alloggi (vanno eliminati prima, uno per uno: eliminaAlloggio sotto) o spese/scadenze/
// versamenti/invii regione agganciati. I permessi collaboratore su questo immobile, invece, non
// hanno valore storico da preservare: vengono ripuliti in automatico.
export async function eliminaImmobile(id: string) {
  const db = getDb();
  const [al] = await db.select({ n: sql<number>`count(*)` }).from(alloggi).where(eq(alloggi.immobile_id, id));
  if (Number(al.n) > 0) throw new Error(`Questo immobile ha ${al.n} alloggio/i collegati — eliminali prima.`);
  const [spe] = await db.select({ n: sql<number>`count(*)` }).from(spese).where(eq(spese.immobile_id, id));
  const [sca] = await db.select({ n: sql<number>`count(*)` }).from(scadenze).where(eq(scadenze.immobile_id, id));
  const [ver] = await db.select({ n: sql<number>`count(*)` }).from(versamentiSoggiorno).where(eq(versamentiSoggiorno.immobile_id, id));
  const [inv] = await db.select({ n: sql<number>`count(*)` }).from(inviiRegione).where(eq(inviiRegione.immobile_id, id));
  const totale = Number(spe.n) + Number(sca.n) + Number(ver.n) + Number(inv.n);
  if (totale > 0) throw new Error(`Questo immobile ha ${totale} spesa/scadenza/versamento agganciato — non si può eliminare.`);
  await db.delete(permessiImmobile).where(eq(permessiImmobile.immobile_id, id));
  await db.delete(immobili).where(eq(immobili.id, id));
  return { ok: true };
}

async function immobileNomePerFoglio(id: string): Promise<string> {
  const [i] = await getDb().select({ nome: immobili.nome }).from(immobili).where(eq(immobili.id, id));
  return i?.nome ?? '';
}
async function scriviAlloggioSuFoglioDa(r: typeof alloggi.$inferSelect) {
  const immobileNome = await immobileNomePerFoglio(r.immobile_id);
  await scriviAlloggioSuFoglio({
    nome: r.nome, immobileNome, regimeFiscale: r.regime_fiscale, costoPulizia: Number(r.costo_pulizia), attivo: r.attivo,
    wifiSsid: r.wifi_ssid, trasmetteAlloggiati: r.trasmette_alloggiati, impostaSoggiornoComune: r.imposta_soggiorno_comune,
    impostaSoggiornoImporto: Number(r.imposta_soggiorno_importo),
  });
}

export async function creaAlloggio(d: { immobileId: string; nome: string; regimeFiscale?: string; costoPulizia?: number; emoji?: string; wifiSsid?: string; wifiPassword?: string; haSelfCheckin?: boolean; trasmetteAlloggiati?: boolean; trasmetteRegione?: boolean; impostaSoggiornoComune?: string; impostaSoggiornoImporto?: number }) {
  const errore = erroreCampiAlloggio(d as Record<string, unknown>);
  if (errore) throw new Error(errore);
  const db = getDb();
  const [r] = await db.insert(alloggi).values({
    immobile_id: d.immobileId, nome: d.nome.trim(),
    regime_fiscale: (d.regimeFiscale as 'No tax') || 'No tax',
    costo_pulizia: s(d.costoPulizia ?? 20), emoji: d.emoji || null,
    wifi_ssid: d.wifiSsid || null, wifi_password: d.wifiPassword || null,
    ha_self_checkin: d.haSelfCheckin ?? false, trasmette_alloggiati: d.trasmetteAlloggiati ?? false,
    trasmette_regione: d.trasmetteRegione ?? false,
    imposta_soggiorno_comune: d.impostaSoggiornoComune || null,
    imposta_soggiorno_importo: s(d.impostaSoggiornoImporto ?? 0),
  }).returning();
  await scriviAlloggioSuFoglioDa(r);
  return r;
}
export async function aggiornaAlloggio(id: string, d: Record<string, unknown>) {
  // Pacchetto B: link solo https, referente senza numeri di telefono, lunghezze massime.
  const errore = erroreCampiAlloggio(d);
  if (errore) throw new Error(errore);
  const db = getDb();
  const map: Record<string, unknown> = {
    nome: d.nome, regime_fiscale: d.regimeFiscale, costo_pulizia: d.costoPulizia != null ? s(Number(d.costoPulizia)) : undefined,
    emoji: d.emoji, wifi_ssid: d.wifiSsid,
    // La password WiFi non arriva più al browser (punto 5, 23/11/2026): il campo del form parte vuoto e vuoto = "non cambiarla".
    wifi_password: d.wifiPassword === '' ? undefined : d.wifiPassword, attivo: d.attivo,
    ha_self_checkin: d.haSelfCheckin, trasmette_alloggiati: d.trasmetteAlloggiati, trasmette_regione: d.trasmetteRegione,
    imposta_soggiorno_comune: d.impostaSoggiornoComune,
    imposta_soggiorno_importo: d.impostaSoggiornoImporto != null ? s(Number(d.impostaSoggiornoImporto)) : undefined,
    messaggio_guida: d.messaggioGuida, promemoria_pulizia: d.promemoriaPulizia,
    checklist_pulizie: d.checklistPulizie,
    // Pacchetto B (schermata Immobili): campi per i messaggi agli ospiti. '' = svuota il campo.
    checkin_guide_url: typeof d.checkinGuideUrl === 'string' ? d.checkinGuideUrl.trim() : undefined,
    info_guide_url: typeof d.infoGuideUrl === 'string' ? d.infoGuideUrl.trim() : undefined,
    link_recensione: typeof d.linkRecensione === 'string' ? d.linkRecensione.trim() : undefined,
    istruzioni_accesso: d.istruzioniAccesso, parcheggio: d.parcheggio, referente_checkin: d.referenteCheckin,
    imposta_soggiorno_max_notti: d.impostaSoggiornoMaxNotti === '' ? '' : d.impostaSoggiornoMaxNotti != null ? Number(d.impostaSoggiornoMaxNotti) : undefined,
  };
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries(map)) if (v !== undefined) set[k] = v === '' ? null : v;
  const [r] = await db.update(alloggi).set(set).where(eq(alloggi.id, id)).returning();
  await scriviAlloggioSuFoglioDa(r);
  return r;
}

// Pensato per un alloggio creato per prova, mai realmente usato — rifiuta se ha già
// prenotazioni/pulizie/preventivi/richieste dal sito agganciati (record veri, mai da perdere
// silenziosamente). Calendari iCal/blocchi/prezzi collegati sono invece semplice configurazione
// senza valore storico: vengono ripuliti in automatico prima di eliminare l'alloggio.
export async function eliminaAlloggio(id: string) {
  const db = getDb();
  const [pren] = await db.select({ n: sql<number>`count(*)` }).from(prenotazioni).where(eq(prenotazioni.alloggio_id, id));
  const [pul] = await db.select({ n: sql<number>`count(*)` }).from(pulizie).where(eq(pulizie.alloggio_id, id));
  const [prev] = await db.select({ n: sql<number>`count(*)` }).from(preventivi).where(eq(preventivi.alloggio_id, id));
  const [rich] = await db.select({ n: sql<number>`count(*)` }).from(richiestePubbliche).where(eq(richiestePubbliche.alloggio_id, id));
  const totale = Number(pren.n) + Number(pul.n) + Number(prev.n) + Number(rich.n);
  if (totale > 0) throw new Error(`Questo alloggio ha ${totale} prenotazione/pulizia/preventivo/richiesta agganciati — non si può eliminare.`);
  await db.delete(calendariIcal).where(eq(calendariIcal.alloggio_id, id));
  await db.delete(blocchiCalendario).where(eq(blocchiCalendario.alloggio_id, id));
  await db.delete(prezziPeriodo).where(eq(prezziPeriodo.alloggio_id, id));
  await db.delete(alloggi).where(eq(alloggi.id, id));
  return { ok: true };
}

// ── Ospiti ───────────────────────────────────────────────────────────────────

// Validazione dei dati dell'ospite (punto 4, 23/11/2026): telefono in formato internazionale (+39 di default),
// email valida, codice fiscale col carattere finale giusto. Un dato sbagliato si rifiuta con un messaggio chiaro.
function telefonoValido(grezzo: string | null | undefined): string | null {
  const r = validaTelefono(grezzo);
  if (!r.ok) throw new Error(r.errore);
  return r.valore;
}
function validaDatiOspite(d: { telefono?: unknown; email?: unknown; codiceFiscale?: unknown }) {
  const out: { telefono?: string | null; email?: string | null; codiceFiscale?: string | null } = {};
  if (d.telefono !== undefined) { const r = validaTelefono(String(d.telefono ?? '')); if (!r.ok) throw new Error(r.errore); out.telefono = r.valore; }
  if (d.email !== undefined) { const r = validaEmail(String(d.email ?? '')); if (!r.ok) throw new Error(r.errore); out.email = r.valore; }
  if (d.codiceFiscale !== undefined) { const r = validaCodiceFiscale(String(d.codiceFiscale ?? '')); if (!r.ok) throw new Error(r.errore); out.codiceFiscale = r.valore; }
  return out;
}

export async function creaOspite(d: { nome: string; cognome: string; telefono?: string; email?: string; codiceFiscale?: string; valutazione?: string; note?: string }) {
  const v = validaDatiOspite(d); // prima di ogni accesso al database: un dato sbagliato si rifiuta subito
  const db = getDb();
  const [r] = await db.insert(ospiti).values({
    nome: d.nome.trim(), cognome: d.cognome.trim(), telefono: v.telefono ?? null, email: v.email ?? null,
    codice_fiscale: v.codiceFiscale ?? null, valutazione: (d.valutazione as 'Neutro') || 'Neutro', note: d.note || null,
  }).returning();
  await scriviOspiteSuFoglio({ id: r.id, nomeCompleto: `${r.nome} ${r.cognome}`.trim(), telefono: r.telefono, codiceFiscale: r.codice_fiscale, note: r.note });
  return r;
}
export async function aggiornaOspite(id: string, d: Record<string, unknown>) {
  const v = validaDatiOspite(d); // prima di ogni accesso al database
  const db = getDb();
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, val] of Object.entries({ nome: d.nome, cognome: d.cognome, telefono: v.telefono, email: v.email, codice_fiscale: v.codiceFiscale, valutazione: d.valutazione, note: d.note })) if (val !== undefined) set[k] = val || null;
  const [r] = await db.update(ospiti).set(set).where(eq(ospiti.id, id)).returning();
  await aggiornaOspiteSuFoglio({ id: r.id, nomeCompleto: `${r.nome} ${r.cognome}`.trim(), telefono: r.telefono, codiceFiscale: r.codice_fiscale, note: r.note });
  return r;
}
/** Elimina un ospite SOLO se non è agganciato a niente di reale (prenotazione, preventivo,
 *  documento, schedina) — pensato per ripulire i doppioni creati da un sync o dei test,
 *  mai per un ospite con dati veri dietro. Non tocca la riga sul foglio Google (resta lì
 *  come storico secondario, stesso trattamento di eliminaPreventivo). */
export async function eliminaOspite(id: string, eliminatoDa?: string) {
  const db = getDb();
  const [pren] = await db.select({ n: sql<number>`count(*)` }).from(prenotazioni).where(eq(prenotazioni.ospite_id, id));
  const [op] = await db.select({ n: sql<number>`count(*)` }).from(ospitiPrenotazione).where(eq(ospitiPrenotazione.ospite_id, id));
  const [prev] = await db.select({ n: sql<number>`count(*)` }).from(preventivi).where(eq(preventivi.ospite_id, id));
  const [doc] = await db.select({ n: sql<number>`count(*)` }).from(documenti).where(eq(documenti.ospite_id, id));
  const [sch] = await db.select({ n: sql<number>`count(*)` }).from(schedine).where(eq(schedine.ospite_id, id));
  const totale = Number(pren.n) + Number(op.n) + Number(prev.n) + Number(doc.n) + Number(sch.n);
  if (totale > 0) throw new Error(`Questo ospite ha ${totale} prenotazione/documento agganciati — non si può eliminare.`);
  // Cestino: si fotografa la riga PRIMA di eliminarla (30 giorni per ripensarci). Se la fotografia fallisce, non si elimina.
  const [riga] = await db.select().from(ospiti).where(eq(ospiti.id, id));
  if (!riga) throw new Error('Ospite non trovato');
  await mettiNelCestino('ospite', riga, `${riga.cognome} ${riga.nome}`.trim(), eliminatoDa);
  await db.delete(ospiti).where(eq(ospiti.id, id));
  return { ok: true };
}

// ── Prenotazioni ─────────────────────────────────────────────────────────────

export async function creaPrenotazione(d: {
  alloggioId: string; ospiteId?: string; ospiteNome?: string; ospiteCognome?: string; ospiteTelefono?: string;
  checkin: string; checkout: string; numeroOspiti?: number; canale: string; lordo: number;
  codiceConfermaCanale?: string; note?: string; creataDa?: string; stato?: string;
  regimePrenotazione?: string; regimeMotivo?: string;
}) {
  const db = getDb();
  validaPeriodo(d.checkin, d.checkout);
  if (d.ospiteTelefono) d = { ...d, ospiteTelefono: telefonoValido(d.ospiteTelefono) ?? undefined };
  const stato = (d.stato as 'Attiva') || 'Attiva';

  // 1) Niente doppie prenotazioni: controllo con messaggio chiaro (include i blocchi manuali).
  //    Il vincolo nel database (vedi disponibilita.ts) copre anche le scritture simultanee.
  if (statoBlocca(stato)) await verificaPeriodoLibero(d.alloggioId, d.checkin, d.checkout);

  const nuovoOspite = !d.ospiteId;
  if (nuovoOspite && (!d.ospiteNome || !d.ospiteCognome)) throw new Error('Serve un ospite (id, oppure nome + cognome)');
  const ospiteId = d.ospiteId ?? randomUUID();
  const regimePren = d.canale === 'No Tax' ? 'No Tax' : regimeValido(d.regimePrenotazione);
  const imp = await calcolaImportiPrenotazione({ alloggioId: d.alloggioId, canale: d.canale, lordo: d.lordo, regimePrenotazione: regimePren });

  // 2) Scrittura atomica nel database: ospite (se nuovo) + prenotazione + pulizia agganciata al
  //    check-out, in un'unica transazione. Prima erano tre scritture separate e un errore a metà
  //    lasciava un ospite o un evento Calendar senza prenotazione. Solo dopo, gli effetti esterni.
  const insOspite = nuovoOspite ? db.insert(ospiti).values({
    id: ospiteId, nome: d.ospiteNome!.trim(), cognome: d.ospiteCognome!.trim(), telefono: d.ospiteTelefono || null,
  }) : null;
  const prenotazioneId = randomUUID();
  const insPren = db.insert(prenotazioni).values({
    id: prenotazioneId,
    origine: 'Database', alloggio_id: d.alloggioId, ospite_id: ospiteId,
    checkin: d.checkin, checkout: d.checkout, numero_ospiti: d.numeroOspiti ?? 1,
    canale: d.canale as 'Airbnb', codice_conferma_canale: d.codiceConfermaCanale || null,
    lordo: s(d.lordo), commissione: s(imp.commissione), cedolare: s(imp.cedolare),
    costo_pulizia: s(imp.costoPulizia), fee_gestione: s(imp.feeGestione), utile: s(imp.utile),
    netto_proprietario: s(imp.nettoProprietario),
    stato, note: d.note || null, creata_da: d.creataDa || null,
    // Pacchetto B: creata già attiva = confermata e attivata adesso; la conferma all'ospite si prepara subito (invio sempre manuale).
    ...(stato === 'Attiva' ? { confermata_il: new Date(), conferma_preparata_il: new Date() } : {}),
    regime_prenotazione: regimePren, regime_motivo: regimePren === 'Esente da tassa di soggiorno' ? (d.regimeMotivo || null) : null,
  }).returning();
  // Dal 10/12/2026 le pulizie non si tracciano più (le camere si rifanno sempre): niente pulizia agganciata al check-out.
  // Il costo pulizia dell'alloggio resta nel calcolo dell'utile.

  let r: typeof prenotazioni.$inferSelect;
  try {
    if (insOspite) { const [, p] = await db.batch([insOspite, insPren]); r = p[0]; }
    else { const [p] = await db.batch([insPren]); r = p[0]; }
  } catch (e) {
    if (eErroreVincoloSovrapposizione(e)) {
      throw new ErroreSovrapposizione("Date non disponibili: l'alloggio è appena stato occupato da un'altra prenotazione per queste date.");
    }
    throw e;
  }

  // 3) Effetti esterni, tutti best-effort (non bloccano e non annullano la prenotazione già salvata).
  const [ctx] = await db.select({
    alloggio: alloggi.nome, calendarId: immobili.calendar_id, nome: ospiti.nome, cognome: ospiti.cognome,
    telefono: ospiti.telefono, codiceFiscale: ospiti.codice_fiscale, note: ospiti.note,
  }).from(alloggi).innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .innerJoin(ospiti, eq(ospiti.id, ospiteId)).where(eq(alloggi.id, d.alloggioId));
  const ospiteNomeCompleto = `${ctx?.nome ?? ''} ${ctx?.cognome ?? ''}`.trim();
  if (nuovoOspite) {
    await scriviOspiteSuFoglio({ id: ospiteId, nomeCompleto: ospiteNomeCompleto, telefono: ctx?.telefono ?? null, codiceFiscale: ctx?.codiceFiscale ?? null, note: ctx?.note ?? null });
  }
  // evento Google Calendar (un calendario per immobile se impostato)
  const eventId = await creaEventoPrenotazione({
    calendarId: ctx?.calendarId ?? null, alloggio: ctx?.alloggio ?? '', ospite: ospiteNomeCompleto,
    canale: d.canale, checkin: d.checkin, checkout: d.checkout, lordo: d.lordo, utile: imp.utile, telefono: ctx?.telefono,
  });
  if (eventId) {
    await db.update(prenotazioni).set({ calendar_event_id: eventId }).where(eq(prenotazioni.id, r.id));
    r = { ...r, calendar_event_id: eventId };
  }
  await scriviNuovaPrenotazioneSuFoglio({
    alloggioNome: ctx?.alloggio ?? '', checkin: d.checkin, checkout: d.checkout,
    ospiteNomeCompleto, canale: d.canale, lordo: d.lordo,
    stato: r.stato, eventId, telefono: ctx?.telefono,
  });

  return r;
}

/** Alloggio, ospite e importi di una prenotazione — serve a syncFoglio.ts per scrivere/
 *  aggiornare la riga corrispondente sul vecchio foglio dopo una modifica o cancellazione. */
async function contestoPrenotazionePerFoglio(p: typeof prenotazioni.$inferSelect) {
  const db = getDb();
  const [alloggio] = await db.select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, p.alloggio_id));
  const [ospite] = await db.select({ nome: ospiti.nome, cognome: ospiti.cognome, telefono: ospiti.telefono }).from(ospiti).where(eq(ospiti.id, p.ospite_id));
  return {
    alloggioNome: alloggio?.nome ?? '', ospiteNomeCompleto: `${ospite?.nome ?? ''} ${ospite?.cognome ?? ''}`.trim(),
    telefono: ospite?.telefono ?? null,
  };
}

export async function aggiornaPrenotazione(id: string, d: Record<string, unknown>) {
  const db = getDb();
  const [attuale] = await db.select().from(prenotazioni).where(eq(prenotazioni.id, id));
  if (!attuale) throw new Error('Prenotazione non trovata');

  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries({
    checkin: d.checkin, checkout: d.checkout, numero_ospiti: d.numeroOspiti,
    codice_conferma_canale: d.codiceConfermaCanale, note: d.note, stato: d.stato,
    penale_importo: d.penaleImporto != null ? s(Number(d.penaleImporto)) : undefined,
  })) if (v !== undefined) set[k] = v;

  // se cambiano lordo/canale/alloggio → ricalcola gli importi
  if (d.lordo !== undefined || d.canale !== undefined || d.alloggioId !== undefined || d.regimePrenotazione !== undefined) {
    const lordo = d.lordo !== undefined ? Number(d.lordo) : Number(attuale.lordo);
    const canale = (d.canale as string) ?? attuale.canale;
    const alloggioId = (d.alloggioId as string) ?? attuale.alloggio_id;
    const regimePren = d.regimePrenotazione !== undefined ? (canale === 'No Tax' ? 'No Tax' : regimeValido(d.regimePrenotazione)) : (canale === 'No Tax' ? 'No Tax' : attuale.regime_prenotazione);
    const imp = await calcolaImportiPrenotazione({ alloggioId, canale, lordo, regimePrenotazione: regimePren });
    Object.assign(set, {
      regime_prenotazione: regimePren, regime_motivo: regimePren === 'Esente da tassa di soggiorno' ? ((d.regimeMotivo as string) || attuale.regime_motivo || null) : null,
      lordo: s(lordo), canale, alloggio_id: alloggioId, commissione: s(imp.commissione), cedolare: s(imp.cedolare),
      costo_pulizia: s(imp.costoPulizia), fee_gestione: s(imp.feeGestione), utile: s(imp.utile), netto_proprietario: s(imp.nettoProprietario),
    });
  }

  // Pacchetto B: momento di conferma/attivazione, base della regola delle 48 ore (passaggio ad "Attiva",
  // es. da "In attesa di conferma"). Le prenotazioni create già attive usano la data di creazione.
  if (d.stato === 'Attiva' && attuale.stato !== 'Attiva') {
    set.confermata_il = new Date();
    set.conferma_preparata_il = new Date(); // conferma preparata all'attivazione (invio sempre manuale)
  } else if ((attuale.conferma_preparata_il || attuale.conferma_inviata_il) && (d.stato === undefined || d.stato === 'Attiva')) {
    // Conferma già preparata o inviata e cambiano i dati che contiene: se ne prepara una versione nuova.
    // Quella vecchia resta registrata come inviata; la nuova si manda solo se Raffaele lo decide.
    const cambia = (nuovo: unknown, vecchio: unknown) => nuovo !== undefined && String(nuovo) !== String(vecchio);
    if (cambia(d.checkin, attuale.checkin) || cambia(d.checkout, attuale.checkout) || cambia(d.alloggioId, attuale.alloggio_id)
      || cambia(d.numeroOspiti, attuale.numero_ospiti) || (d.lordo !== undefined && Math.abs(Number(d.lordo) - Number(attuale.lordo)) > 0.005)) {
      set.conferma_preparata_il = new Date();
    }
  }

  // Niente doppie prenotazioni anche quando si spostano le date, si cambia alloggio o si
  // riattiva una prenotazione cancellata.
  const nuovoCheckin = (d.checkin as string | undefined) ?? attuale.checkin;
  const nuovoCheckout = (d.checkout as string | undefined) ?? attuale.checkout;
  const nuovoAlloggio = (d.alloggioId as string | undefined) ?? attuale.alloggio_id;
  const nuovoStato = (d.stato as string | undefined) ?? attuale.stato;
  if (d.checkin !== undefined || d.checkout !== undefined || d.alloggioId !== undefined || d.stato !== undefined) {
    validaPeriodo(nuovoCheckin, nuovoCheckout);
    if (statoBlocca(nuovoStato)) await verificaPeriodoLibero(nuovoAlloggio, nuovoCheckin, nuovoCheckout, id);
  }

  // Aggiornamento e pulizia agganciata nella stessa transazione:
  // cambio check-out o alloggio → sposta la pulizia, se non è già stata fatta;
  // cancellazione → la pulizia agganciata non serve più.
  const upd = db.update(prenotazioni).set(set).where(eq(prenotazioni.id, id)).returning();
  const pulizieDaCancellare = !!d.stato && nuovoStato !== 'Attiva';
  const pulizieDaSpostare = !pulizieDaCancellare && (nuovoCheckout !== attuale.checkout || nuovoAlloggio !== attuale.alloggio_id);
  const nonFatte = and(eq(pulizie.prenotazione_id, id), isNull(pulizie.confermata_il));
  let r: typeof prenotazioni.$inferSelect;
  try {
    if (pulizieDaCancellare) {
      const [rr] = await db.batch([upd, db.delete(pulizie).where(nonFatte)]); r = rr[0];
    } else if (pulizieDaSpostare) {
      const [rr] = await db.batch([upd, db.update(pulizie).set({ data: nuovoCheckout, alloggio_id: nuovoAlloggio, aggiornato_il: new Date() }).where(nonFatte)]); r = rr[0];
    } else {
      [r] = await upd;
    }
  } catch (e) {
    if (eErroreVincoloSovrapposizione(e)) {
      throw new ErroreSovrapposizione("Date non disponibili: l'alloggio è appena stato occupato da un'altra prenotazione per queste date.");
    }
    throw e;
  }

  if (r.origine === 'Database') {
    const ctx = await contestoPrenotazionePerFoglio(attuale);
    await aggiornaPrenotazioneSuFoglio({
      alloggioNome: ctx.alloggioNome, checkin: attuale.checkin, checkout: r.checkout,
      ospiteNomeCompleto: ctx.ospiteNomeCompleto, canale: r.canale, lordo: Number(r.lordo),
      stato: r.stato, penale: r.penale_importo != null ? Number(r.penale_importo) : null,
      eventId: r.calendar_event_id, telefono: ctx.telefono,
    });
  }
  return r;
}

export async function cancellaPrenotazione(id: string, conPenale: boolean, importoPenale?: number) {
  const db = getDb();
  const [attuale] = await db.select().from(prenotazioni).where(eq(prenotazioni.id, id));
  if (!attuale) throw new Error('Prenotazione non trovata');
  // Prima il database (prenotazione cancellata + pulizia agganciata, in una transazione), poi
  // l'evento Calendar: se il database fallisce, l'evento resta com'è invece di sparire da solo.
  const [res] = await db.batch([
    db.update(prenotazioni).set({
      stato: conPenale ? 'Cancellata con penale' : 'Cancellata',
      penale_importo: conPenale && importoPenale ? s(importoPenale) : null,
      calendar_event_id: null,
      aggiornato_il: new Date(),
    }).where(eq(prenotazioni.id, id)).returning(),
    // La pulizia agganciata al check-out non serve più se non è già stata fatta.
    db.delete(pulizie).where(and(eq(pulizie.prenotazione_id, id), isNull(pulizie.confermata_il))),
  ]);
  const r = res[0];
  if (attuale.calendar_event_id) {
    const [im] = await db.select({ calendarId: immobili.calendar_id }).from(alloggi).innerJoin(immobili, eq(immobili.id, alloggi.immobile_id)).where(eq(alloggi.id, attuale.alloggio_id));
    await eliminaEventoPrenotazione(im?.calendarId ?? null, attuale.calendar_event_id);
  }

  if (r.origine === 'Database') {
    const ctx = await contestoPrenotazionePerFoglio(attuale);
    await aggiornaPrenotazioneSuFoglio({
      alloggioNome: ctx.alloggioNome, checkin: attuale.checkin, checkout: attuale.checkout,
      ospiteNomeCompleto: ctx.ospiteNomeCompleto, canale: attuale.canale, lordo: Number(attuale.lordo),
      stato: r.stato, penale: r.penale_importo != null ? Number(r.penale_importo) : null,
      eventId: attuale.calendar_event_id, telefono: ctx.telefono,
    });
  }
  return r;
}

/** Toglie del tutto una prenotazione già cancellata (o no-show): la riga va nel cestino per 30 giorni.
 *  Si rifiuta se dietro ci sono soldi, documenti o schedine inviate, o se il calendario del portale la ricreerebbe. */
export async function eliminaPrenotazione(id: string, eliminatoDa?: string) {
  const db = getDb();
  const [r] = await db.select().from(prenotazioni).where(eq(prenotazioni.id, id));
  if (!r) throw new Error('Prenotazione non trovata');
  if (!nonAttiva(r.stato)) throw new Error('Si elimina solo una prenotazione cancellata: prima usa «Cancella».');
  const [pag] = await db.select({ n: sql<number>`count(*)` }).from(pagamenti).where(eq(pagamenti.prenotazione_id, id));
  if (Number(pag.n) > 0) throw new Error('Ha pagamenti registrati: resta in lista come cancellata (non conta nei totali).');
  // Fermano solo i documenti degli ospiti (quelli visibili nella scheda) e le ricevute della Polizia: preventivi,
  // conferme e contratti generati dal gestionale restano su Drive, si scollegano soltanto.
  const [doc] = await db.select({ n: sql<number>`count(*)` }).from(documenti)
    .where(and(eq(documenti.prenotazione_id, id), sql`${documenti.tipo} in ('Documento identità', 'Ricevuta Alloggiati')`));
  if (Number(doc.n) > 0) throw new Error('Ha documenti allegati: toglili dalla scheda, poi eliminala.');
  const sch = await db.select({ stato: schedine.stato }).from(schedine).where(eq(schedine.prenotazione_id, id));
  if (sch.some((x) => x.stato !== 'Da inviare')) throw new Error('Ha schedine già inviate: va conservata.');
  // Il controllo dei calendari non ricrea un segnaposto finché la riga cancellata esiste.
  if ((r.note ?? '').startsWith('Importata da iCal') && r.checkout >= oggiRoma()) {
    throw new Error('Viene dal calendario del portale: eliminandola ora tornerebbe da sola. Si può eliminare dopo la data di partenza.');
  }
  const [o] = await db.select({ nome: ospiti.nome, cognome: ospiti.cognome }).from(ospiti).where(eq(ospiti.id, r.ospite_id));
  await mettiNelCestino('prenotazione', r, `Prenotazione ${o?.cognome ?? ''} ${o?.nome ?? ''} ${r.checkin} → ${r.checkout}`.replace(/\s+/g, ' '), eliminatoDa);
  await db.batch([
    db.delete(pulizie).where(and(eq(pulizie.prenotazione_id, id), isNull(pulizie.confermata_il))),
    // Le pulizie già fatte restano (con il loro pagamento), solo scollegate.
    db.update(pulizie).set({ prenotazione_id: null }).where(eq(pulizie.prenotazione_id, id)),
    db.update(documenti).set({ prenotazione_id: null }).where(eq(documenti.prenotazione_id, id)),
    db.update(preventivi).set({ prenotazione_id: null }).where(eq(preventivi.prenotazione_id, id)),
    db.update(notifiche).set({ prenotazione_id: null }).where(eq(notifiche.prenotazione_id, id)),
    db.delete(conflittiCalendario).where(eq(conflittiCalendario.prenotazione_id, id)),
    db.delete(schedine).where(eq(schedine.prenotazione_id, id)),
    db.delete(ospitiPrenotazione).where(eq(ospitiPrenotazione.prenotazione_id, id)),
    db.delete(prenotazioni).where(eq(prenotazioni.id, id)),
  ]);
  if (r.calendar_event_id) {
    const [im] = await db.select({ calendarId: immobili.calendar_id }).from(alloggi).innerJoin(immobili, eq(immobili.id, alloggi.immobile_id)).where(eq(alloggi.id, r.alloggio_id));
    await eliminaEventoPrenotazione(im?.calendarId ?? null, r.calendar_event_id);
  }
  return { ok: true };
}

// ── Preventivi ───────────────────────────────────────────────────────────────

/** Calcolo economico di un preventivo: prezzo/notte o totale, meno lo sconto (€ o %). */
export function calcolaPreventivo(d: { prezzo?: number; prezzoNotte?: number; notti: number; sconto?: number; scontoTipo?: string }) {
  const prezzoNotte = d.prezzoNotte ?? (d.prezzo ? d.prezzo / d.notti : 0);
  const totalePieno = d.prezzo ?? Math.round(prezzoNotte * d.notti * 100) / 100;
  const sc = d.sconto && d.sconto > 0
    ? (d.scontoTipo === 'percento' ? Math.round(totalePieno * d.sconto) / 100 : Math.round(d.sconto * 100) / 100)
    : 0;
  return {
    prezzoNotte: Math.round(prezzoNotte * 100) / 100,
    totalePieno: Math.round(totalePieno * 100) / 100,
    sconto: sc,
    totale: Math.round((totalePieno - sc) * 100) / 100,
  };
}

async function prossimoCodicePreventivo(db: ReturnType<typeof getDb>): Promise<string> {
  const [r] = await db.select({ max: sql<string | null>`max(${preventivi.codice})`.as('max') }).from(preventivi);
  const n = r?.max ? parseInt(String(r.max).replace(/\D/g, ''), 10) + 1 : 1;
  return `PR-${String(n).padStart(4, '0')}`;
}

export async function creaPreventivo(d: {
  alloggioId: string; checkin: string; checkout: string; numeroOspiti?: number;
  prezzo?: number; prezzoNotte?: number; sconto?: number; scontoTipo?: string; validoOre?: number;
  ospiteId?: string; ospiteNome?: string; ospiteCognome?: string; ospiteTelefono?: string;
  note?: string; creatoDa?: string;
}) {
  const db = getDb();
  if (d.ospiteTelefono) d = { ...d, ospiteTelefono: telefonoValido(d.ospiteTelefono) ?? undefined };
  let ospiteId = d.ospiteId || undefined;
  if (ospiteId) {
    // Se l'ospite scelto in una pagina rimasta aperta a lungo non esiste più (es. cancellato
    // da un "aggiorna dal foglio" nel frattempo), meglio un errore chiaro che un errore SQL
    // grezzo — vedi il fix del 14/09/2026 in importDaSheets.ts per la causa reale.
    const [esiste] = await db.select({ id: ospiti.id }).from(ospiti).where(eq(ospiti.id, ospiteId));
    if (!esiste) throw new Error('Questo ospite non esiste più — ricarica la pagina e riprova a scegliere/creare l\'ospite.');
  }
  if (!ospiteId && (d.ospiteNome || d.ospiteCognome || d.ospiteTelefono)) {
    const o = await creaOspite({
      nome: (d.ospiteNome || '').trim() || '—',
      cognome: (d.ospiteCognome || '').trim() || (d.ospiteNome ? '' : 'Da definire'),
      telefono: d.ospiteTelefono,
    });
    ospiteId = o.id;
  } else if (ospiteId && d.ospiteTelefono) {
    await db.update(ospiti).set({ telefono: d.ospiteTelefono, aggiornato_il: new Date() })
      .where(and(eq(ospiti.id, ospiteId), isNull(ospiti.telefono)));
  }
  const notti = nottiTra(d.checkin, d.checkout);
  const c = calcolaPreventivo({ prezzo: d.prezzo, prezzoNotte: d.prezzoNotte, notti, sconto: d.sconto, scontoTipo: d.scontoTipo });
  const codice = await prossimoCodicePreventivo(db);
  const [r] = await db.insert(preventivi).values({
    codice, ospite_id: ospiteId ?? null, alloggio_id: d.alloggioId,
    checkin: d.checkin, checkout: d.checkout, numero_ospiti: d.numeroOspiti ?? 1,
    prezzo_notte: s(c.prezzoNotte), totale_pieno: s(c.totalePieno), sconto: s(c.sconto),
    sconto_tipo: d.scontoTipo === 'percento' ? 'percento' : 'euro', totale: s(c.totale),
    valido_ore: d.validoOre && d.validoOre > 0 ? Math.round(d.validoOre) : 24,
    note: d.note || null, stato: 'Bozza', creato_da: d.creatoDa || null,
    preparato_il: new Date(), // Pacchetto B: il messaggio WhatsApp del preventivo è pronto dal salvataggio
  }).returning();

  // La riga nel database basta per rispondere al telefono: foglio Google e copia su Drive si fanno
  // dopo la risposta (10/12/2026: il bottone restava su "salvo…" per secondi). Fuori da una richiesta
  // (script, test) si fanno subito come prima.
  await dopoLaRisposta(async () => {
  const ctx = await contestoPreventivoPerFoglio(r);
  try { await scriviPreventivoSuFoglio(rigaPreventivoDa(r, ctx)); }
  catch (e) { console.error('[creaPreventivo] scrittura sul foglio fallita (non bloccante):', e instanceof Error ? e.message : e); }

  // Salva anche una copia vera su Drive (cartella dell'ospite), non solo il PDF al volo che si
  // rigenera ad ogni apertura — si era rotto senza che nessuno se ne accorgesse: un unico
  // preventivo di prova (Emanuel Sulis, 13/09/2026) aveva la riga in `documenti`, tutti quelli
  // dopo no. Meglio non bloccare la creazione del preventivo se Drive non risponde.
  if (r.ospite_id) {
    try {
      const { pdfPreventivoDaId } = await import('./documentiPdf');
      const { registraDocumento } = await import('../documenti');
      const pdf = await pdfPreventivoDaId(r.id);
      if (pdf) {
        await registraDocumento({
          ospiteId: r.ospite_id, nomeOspite: ctx.ospiteNomeCompleto || '(senza nome)',
          nomeFile: pdf.nome, contenuto: Buffer.from(pdf.bytes), tipo: 'Preventivo', prenotazioneId: r.prenotazione_id ?? undefined,
        });
      }
    } catch (e) {
      console.error('[creaPreventivo] salvataggio su Drive fallito (non bloccante):', e instanceof Error ? e.message : e);
    }
  }
  });
  return r;
}

/** Esegue fn dopo aver risposto (next/server `after`); se non siamo dentro una richiesta, subito. */
async function dopoLaRisposta(fn: () => Promise<void>) {
  try {
    const { after } = await import('next/server');
    after(fn);
  } catch {
    await fn();
  }
}

// ── Richieste dal sito vetrina ──────────────────────────────────────────────
// Deliberatamente NON scritte su Google Sheets e senza creare un ospite: sono solo un
// promemoria leggero finché Raffaele non decide di trasformarle in un vero preventivo.

export async function creaRichiestaPubblica(d: {
  alloggioId: string; checkin: string; checkout: string; numeroOspiti: number; nome: string; telefono: string; note?: string;
}) {
  const db = getDb();
  const [r] = await db.insert(richiestePubbliche).values({
    alloggio_id: d.alloggioId, checkin: d.checkin, checkout: d.checkout,
    numero_ospiti: d.numeroOspiti, nome: d.nome.trim(), telefono: d.telefono.trim(),
    note: d.note || null,
  }).returning();
  return r;
}

/** Crea il preventivo vero da una richiesta (Raffaele sceglie il prezzo) e la segna Gestita. */
export async function creaPreventivoDaRichiesta(richiestaId: string, d: {
  prezzo?: number; prezzoNotte?: number; sconto?: number; scontoTipo?: string; validoOre?: number; note?: string; creatoDa?: string;
}) {
  const db = getDb();
  const [ri] = await db.select().from(richiestePubbliche).where(eq(richiestePubbliche.id, richiestaId));
  if (!ri) throw new Error('Richiesta non trovata');
  const p = await creaPreventivo({
    alloggioId: ri.alloggio_id, checkin: ri.checkin, checkout: ri.checkout, numeroOspiti: ri.numero_ospiti,
    prezzo: d.prezzo, prezzoNotte: d.prezzoNotte, sconto: d.sconto, scontoTipo: d.scontoTipo, validoOre: d.validoOre,
    ospiteNome: ri.nome, ospiteTelefono: ri.telefono,
    note: d.note || ri.note || undefined, creatoDa: d.creatoDa,
  });
  await db.update(richiestePubbliche).set({ stato: 'Gestita', preventivo_id: p.id, aggiornato_il: new Date() }).where(eq(richiestePubbliche.id, richiestaId));
  return p;
}

export async function ignoraRichiestaPubblica(id: string) {
  const db = getDb();
  await db.update(richiestePubbliche).set({ stato: 'Gestita', aggiornato_il: new Date() }).where(eq(richiestePubbliche.id, id));
  return { ok: true };
}

/** Alloggio e ospite di un preventivo — serve a syncFoglio.ts per scrivere/aggiornare la
 *  riga corrispondente sul tab PREVENTIVI del vecchio foglio. */
async function contestoPreventivoPerFoglio(p: typeof preventivi.$inferSelect) {
  const db = getDb();
  const [alloggio] = await db.select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, p.alloggio_id));
  let ospiteNomeCompleto = '';
  if (p.ospite_id) {
    const [ospite] = await db.select({ nome: ospiti.nome, cognome: ospiti.cognome }).from(ospiti).where(eq(ospiti.id, p.ospite_id));
    ospiteNomeCompleto = `${ospite?.nome ?? ''} ${ospite?.cognome ?? ''}`.trim();
  }
  return { alloggioNome: alloggio?.nome ?? '', ospiteNomeCompleto };
}

function rigaPreventivoDa(p: typeof preventivi.$inferSelect, ctx: { alloggioNome: string; ospiteNomeCompleto: string }) {
  return {
    codice: p.codice, checkin: p.checkin, checkout: p.checkout,
    ospiteNomeCompleto: ctx.ospiteNomeCompleto, alloggioNome: ctx.alloggioNome,
    prezzoNotte: p.prezzo_notte != null ? Number(p.prezzo_notte) : null,
    totale: Number(p.totale), sconto: Number(p.sconto), stato: p.stato,
    validoOre: p.valido_ore, note: p.note,
  };
}

/** Elimina del tutto un preventivo (es. prove/test) — non tocca la riga sul foglio Google,
 *  che resta come storico secondario. Solo per uso interno, mai chiamata dal sito pubblico.
 *  Se il preventivo era nato da una richiesta del sito, quella richiesta torna "Nuova" (si
 *  può rifare) invece di restare agganciata a un preventivo che non esiste più. */
export async function eliminaPreventivo(id: string, eliminatoDa?: string) {
  const db = getDb();
  const [riga] = await db.select().from(preventivi).where(eq(preventivi.id, id));
  if (!riga) throw new Error('Preventivo non trovato');
  if (preventivoBloccato(riga.stato, riga.prenotazione_id)) throw new Error(MSG_BLOCCATO);
  await mettiNelCestino('preventivo', riga, `Preventivo ${riga.codice}`, eliminatoDa);
  await db.update(richiestePubbliche).set({ stato: 'Nuova', preventivo_id: null, aggiornato_il: new Date() }).where(eq(richiestePubbliche.preventivo_id, id));
  await db.delete(preventivi).where(eq(preventivi.id, id));
  return { ok: true };
}

export async function aggiornaStatoPreventivo(id: string, stato: string) {
  const db = getDb();
  const [attuale] = await db.select({ stato: preventivi.stato, prenotazione: preventivi.prenotazione_id }).from(preventivi).where(eq(preventivi.id, id));
  if (!attuale) throw new Error('Preventivo non trovato');
  if (preventivoBloccato(attuale.stato, attuale.prenotazione)) throw new Error(MSG_BLOCCATO);
  if (stato === 'Accettato') throw new Error('Per accettare un preventivo usa "Converti in prenotazione": crea la prenotazione con gli stessi dati.');
  // Pacchetto B: "Inviato" solo da una bozza (o ripetuto): un preventivo rifiutato o scaduto non torna inviato da qui.
  if (stato === 'Inviato' && attuale.stato !== 'Bozza' && attuale.stato !== 'Inviato') throw new Error(`Un preventivo ${attuale.stato.toLowerCase()} non si può segnare come inviato.`);
  const set: Record<string, unknown> = { stato: stato as 'Bozza', aggiornato_il: new Date() };
  if (stato === 'Inviato') set.inviato_il = new Date();
  const [r] = await db.update(preventivi).set(set).where(eq(preventivi.id, id)).returning();

  const ctx = await contestoPreventivoPerFoglio(r);
  await aggiornaPreventivoSuFoglio(rigaPreventivoDa(r, ctx));
  return r;
}

/** Ripara i preventivi già Accettati creati prima del 20/09/2026 (quando il salvataggio su
 *  Drive si era rotto senza che nessuno se ne accorgesse, vedi creaPreventivo) — solo quelli
 *  Accettati, su richiesta esplicita di Raffaele: quelli Rifiutati/Scaduti restano come sono,
 *  non serve un PDF da consegnare per una prenotazione che non c'è. Salta chi ha già un file
 *  Drive per non duplicarlo; sicuro da rilanciare più volte. */
export async function backfillPreventiviSuDrive(): Promise<{ salvati: string[]; saltati: string[] }> {
  const db = getDb();
  const accettati = await db.select().from(preventivi).where(eq(preventivi.stato, 'Accettato'));
  const giaSalvati = new Set(
    (await db.select({ p: documenti.prenotazione_id }).from(documenti)
      .where(and(eq(documenti.tipo, 'Preventivo'), isNotNull(documenti.prenotazione_id))))
      .map((r) => r.p),
  );
  const salvati: string[] = [];
  const saltati: string[] = [];
  for (const p of accettati) {
    if (!p.ospite_id || (p.prenotazione_id && giaSalvati.has(p.prenotazione_id))) { saltati.push(p.codice); continue; }
    const { pdfPreventivoDaId } = await import('./documentiPdf');
    const { registraDocumento } = await import('../documenti');
    const [o] = await db.select({ nome: ospiti.nome, cognome: ospiti.cognome }).from(ospiti).where(eq(ospiti.id, p.ospite_id));
    const pdf = await pdfPreventivoDaId(p.id);
    if (!pdf) { saltati.push(p.codice); continue; }
    await registraDocumento({
      ospiteId: p.ospite_id, nomeOspite: `${o?.nome ?? ''} ${o?.cognome ?? ''}`.trim() || '(senza nome)',
      nomeFile: pdf.nome, contenuto: Buffer.from(pdf.bytes), tipo: 'Preventivo', prenotazioneId: p.prenotazione_id ?? undefined,
    });
    salvati.push(p.codice);
  }
  return { salvati, saltati };
}

/** "Segna accettato": crea la prenotazione vera (canale Diretto) e la lega al preventivo.
 *  La prenotazione crea l'evento su Google Calendar e finisce nel feed iCal → blocca le OTA. */
export async function accettaPreventivo(id: string, utenteId?: string, canale?: string) {
  const db = getDb();
  const [p] = await db.select().from(preventivi).where(eq(preventivi.id, id));
  if (!p) throw new Error('Preventivo non trovato');
  if (p.prenotazione_id) throw new Error('Questo preventivo è già stato accettato');
  if (!p.ospite_id) throw new Error("Aggiungi nome e cognome dell'ospite prima di accettare");
  const pren = await creaPrenotazione({
    alloggioId: p.alloggio_id, ospiteId: p.ospite_id,
    checkin: p.checkin, checkout: p.checkout, numeroOspiti: p.numero_ospiti,
    canale: canale === 'Airbnb' || canale === 'Booking' ? canale : 'Diretto', lordo: Number(p.totale), note: `Da preventivo ${p.codice}`, creataDa: utenteId,
  });
  const [r] = await db.update(preventivi).set({
    stato: 'Accettato', prenotazione_id: pren.id, accettato_il: new Date(), aggiornato_il: new Date(),
  }).where(eq(preventivi.id, id)).returning();

  const ctx = await contestoPreventivoPerFoglio(r);
  await aggiornaPreventivoSuFoglio(rigaPreventivoDa(r, ctx));
  // Confronto di controllo: la prenotazione appena creata deve avere gli stessi dati del preventivo; se qualcosa differisce si segnala.
  const [b] = await db.select().from(prenotazioni).where(eq(prenotazioni.id, pren.id));
  const differenze = differenzePreventivoPrenotazione(
    { alloggioId: r.alloggio_id, checkin: r.checkin, checkout: r.checkout, numeroOspiti: r.numero_ospiti, ospiteId: r.ospite_id, totale: Number(r.totale) },
    { alloggioId: b.alloggio_id, checkin: b.checkin, checkout: b.checkout, numeroOspiti: b.numero_ospiti, ospiteId: b.ospite_id, lordo: Number(b.lordo), stato: b.stato });
  return { preventivo: r, prenotazione: pren, differenze };
}

/** Nuova versione di un preventivo (anche accettato): una copia in Bozza con un codice nuovo, legata all'originale. L'accettato resta com'è. */
export async function nuovaVersionePreventivo(id: string, utenteId?: string) {
  const db = getDb();
  const [p] = await db.select().from(preventivi).where(eq(preventivi.id, id));
  if (!p) throw new Error('Preventivo non trovato');
  const radice = p.versione_di ?? p.id;
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(preventivi).where(sql`${preventivi.id} = ${radice} or ${preventivi.versione_di} = ${radice}`);
  const nuovo = await creaPreventivo({
    alloggioId: p.alloggio_id, checkin: p.checkin, checkout: p.checkout, numeroOspiti: p.numero_ospiti,
    prezzoNotte: p.prezzo_notte != null ? Number(p.prezzo_notte) : undefined, prezzo: p.prezzo_notte == null ? Number(p.totale_pieno) : undefined,
    // lo sconto salvato è già l'importo in euro (anche se era una percentuale): si ricopia tale e quale
    sconto: Number(p.sconto), scontoTipo: 'euro', validoOre: p.valido_ore, ospiteId: p.ospite_id ?? undefined,
    note: p.note ?? undefined, creatoDa: utenteId,
  });
  const [r] = await db.update(preventivi).set({ versione: Number(n) + 1, versione_di: radice, sconto_tipo: p.sconto_tipo, aggiornato_il: new Date() }).where(eq(preventivi.id, nuovo.id)).returning();
  return r;
}

// ── Eventi locali / Prezzi per periodo ──────────────────────────────────────

function rigaEventoLocaleDa(e: typeof eventiLocali.$inferSelect) {
  return { titolo: e.titolo, dal: e.dal, al: e.al, comune: e.comune, impatto: e.impatto, note: e.note };
}

export async function creaEventoLocale(d: { titolo: string; dal: string; al: string; comune?: string; impatto?: string; note?: string }) {
  const [r] = await getDb().insert(eventiLocali).values({
    titolo: d.titolo.trim(), dal: d.dal, al: d.al || d.dal, comune: d.comune || null,
    impatto: (d.impatto as 'Medio') || 'Medio', note: d.note || null,
  }).returning();
  await scriviEventoLocaleSuFoglio(rigaEventoLocaleDa(r));
  return r;
}
export async function aggiornaEventoLocale(id: string, d: Record<string, unknown>) {
  const db = getDb();
  const [prima] = await db.select().from(eventiLocali).where(eq(eventiLocali.id, id));
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries({ titolo: d.titolo, dal: d.dal, al: d.al, comune: d.comune, impatto: d.impatto, note: d.note })) if (v !== undefined) set[k] = v || null;
  const [r] = await db.update(eventiLocali).set(set).where(eq(eventiLocali.id, id)).returning();
  if (prima) await aggiornaEventoLocaleSuFoglio({ titolo: prima.titolo, dal: prima.dal }, rigaEventoLocaleDa(r));
  return r;
}
export async function cancellaEventoLocale(id: string) {
  const db = getDb();
  const [e] = await db.select().from(eventiLocali).where(eq(eventiLocali.id, id));
  await db.delete(eventiLocali).where(eq(eventiLocali.id, id));
  if (e) await eliminaEventoLocaleSuFoglio(e.titolo, e.dal);
  return { ok: true };
}

// ── Link utili ───────────────────────────────────────────────────────────────
// Semplice rubrica, niente Sheets (non ha un corrispettivo nel foglio Google).

export async function creaLinkUtile(d: { titolo: string; url: string; descrizione?: string; ordine?: number }) {
  const [r] = await getDb().insert(linkUtili).values({
    titolo: d.titolo.trim(), url: d.url.trim(), descrizione: d.descrizione || null, ordine: d.ordine ?? 0,
  }).returning();
  return r;
}
export async function cancellaLinkUtile(id: string) {
  await getDb().delete(linkUtili).where(eq(linkUtili.id, id));
  return { ok: true };
}

export async function creaPrezzoPeriodo(d: { alloggioId?: string; dal: string; al: string; prezzoNotte: number; note?: string }) {
  const db = getDb();
  const [r] = await db.insert(prezziPeriodo).values({
    alloggio_id: d.alloggioId || null, dal: d.dal, al: d.al || d.dal,
    prezzo_notte: s(d.prezzoNotte), note: d.note || null,
  }).returning();
  const alloggioNome = r.alloggio_id ? await immobileOAlloggioNomePerFoglio(r.alloggio_id) : '';
  await scriviPrezzoPeriodoSuFoglio({ alloggioNome, dal: r.dal, al: r.al, prezzoNotte: Number(r.prezzo_notte), note: r.note });
  return r;
}
export async function cancellaPrezzoPeriodo(id: string) {
  const db = getDb();
  const [r] = await db.select().from(prezziPeriodo).where(eq(prezziPeriodo.id, id));
  await db.delete(prezziPeriodo).where(eq(prezziPeriodo.id, id));
  if (r) {
    const alloggioNome = r.alloggio_id ? await immobileOAlloggioNomePerFoglio(r.alloggio_id) : '';
    await eliminaPrezzoPeriodoSuFoglio({ alloggioNome, dal: r.dal, al: r.al, prezzoNotte: Number(r.prezzo_notte) });
  }
  return { ok: true };
}
async function immobileOAlloggioNomePerFoglio(alloggioId: string): Promise<string> {
  const [a] = await getDb().select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, alloggioId));
  return a?.nome ?? '';
}

// ── Pagamenti ────────────────────────────────────────────────────────────────

export async function aggiungiPagamento(d: { prenotazioneId: string; tipo: string; importo: number; data?: string; metodo?: string; note?: string }) {
  const db = getDb();
  const [r] = await db.insert(pagamenti).values({
    prenotazione_id: d.prenotazioneId, tipo: d.tipo as 'Caparra', importo: s(d.importo),
    data: d.data || oggiISO(), metodo: (d.metodo as 'Bonifico') || null, note: d.note || null,
  }).returning();

  const [pren] = await db.select({ checkin: prenotazioni.checkin, alloggio_id: prenotazioni.alloggio_id, ospite_id: prenotazioni.ospite_id }).from(prenotazioni).where(eq(prenotazioni.id, d.prenotazioneId));
  if (pren) {
    const [alloggio] = await db.select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, pren.alloggio_id));
    const [ospite] = await db.select({ nome: ospiti.nome, cognome: ospiti.cognome }).from(ospiti).where(eq(ospiti.id, pren.ospite_id));
    await scriviPagamentoSuFoglio({
      ospiteNomeCompleto: `${ospite?.nome ?? ''} ${ospite?.cognome ?? ''}`.trim(), checkinPrenotazione: pren.checkin,
      alloggioNome: alloggio?.nome ?? '', tipo: r.tipo, data: r.data, importo: Number(r.importo), metodo: r.metodo, note: r.note,
    });
  }
  return r;
}

// ── Spese / Scadenze / Pulizie ──────────────────────────────────────────────

export async function creaSpesa(d: { immobileId?: string; alloggioId?: string; categoriaId: string; data?: string; descrizione: string; importo: number; metodoPagamento?: string; note?: string; daRimborsareProprietario?: boolean }) {
  const db = getDb();
  if (!(Number(d.importo) > 0)) throw new Error('Importo non valido: scrivi una cifra maggiore di zero.');
  // Se la spesa riguarda un alloggio, l'immobile è quello dell'alloggio (punto 12, 23/11/2026).
  if (d.alloggioId) {
    const [al] = await db.select({ imm: alloggi.immobile_id }).from(alloggi).where(eq(alloggi.id, d.alloggioId));
    if (!al) throw new Error('Alloggio non trovato');
    d = { ...d, immobileId: al.imm };
  }
  const [r] = await db.insert(spese).values({
    origine: 'Database', immobile_id: d.immobileId || null, alloggio_id: d.alloggioId || null, categoria_id: d.categoriaId,
    data: d.data || oggiISO(), descrizione: d.descrizione.trim(), importo: s(d.importo),
    metodo_pagamento: (d.metodoPagamento as 'Bonifico') || null,
    da_rimborsare_proprietario: d.daRimborsareProprietario ?? false, note: d.note || null,
  }).returning();

  const [cat] = await db.select({ nome: categorieSpesa.nome }).from(categorieSpesa).where(eq(categorieSpesa.id, d.categoriaId));
  let struttura: string | null = null;
  if (d.immobileId) {
    const [im] = await db.select({ nome: immobili.nome }).from(immobili).where(eq(immobili.id, d.immobileId));
    struttura = im?.nome ?? null;
  }
  await scriviSpesaSuFoglio({ data: r.data, categoriaNome: cat?.nome ?? '', descrizione: r.descrizione, importo: Number(r.importo), struttura });
  return r;
}

export async function creaScadenza(d: { immobileId?: string; titolo: string; ente?: string; dataScadenza: string; ricorrenza?: string; note?: string }) {
  const db = getDb();
  const [r] = await db.insert(scadenze).values({
    origine: 'Database', immobile_id: d.immobileId || null, titolo: d.titolo.trim(), ente: d.ente || null,
    data_scadenza: d.dataScadenza, ricorrenza: (d.ricorrenza as 'Una tantum') || 'Una tantum', note: d.note || null,
  }).returning();

  await scriviScadenzaSuFoglio({ titolo: r.titolo, dataScadenza: r.data_scadenza, ricorrenza: r.ricorrenza, ente: r.ente, note: r.note });
  return r;
}

/** Scadenze fiscali/amministrative tipiche di un B&B in Campania, se non già presenti. */
export async function seedScadenzeTipiche() {
  const db = getDb();
  const esistenti = await db.select({ titolo: scadenze.titolo }).from(scadenze);
  const gia = new Set(esistenti.map((s) => s.titolo.toLowerCase()));
  const anno = new Date().getFullYear();
  const preset: { titolo: string; ente: string; dataScadenza: string; ricorrenza: string; note: string }[] = [
    { titolo: 'Cedolare secca — 1° acconto', ente: 'Agenzia delle Entrate', dataScadenza: `${anno}-06-30`, ricorrenza: 'Annuale', note: 'Acconto imposta sostitutiva sugli affitti (regime cedolare).' },
    { titolo: 'Cedolare secca — 2° acconto', ente: 'Agenzia delle Entrate', dataScadenza: `${anno}-11-30`, ricorrenza: 'Annuale', note: 'Secondo acconto.' },
    { titolo: 'Dichiarazione redditi (730/Redditi PF)', ente: 'Agenzia delle Entrate', dataScadenza: `${anno}-09-30`, ricorrenza: 'Annuale', note: 'Dichiarazione dei redditi da locazione breve.' },
    { titolo: 'Comunicazione dati locazioni brevi (portali)', ente: 'Agenzia delle Entrate', dataScadenza: `${anno}-06-30`, ricorrenza: 'Annuale', note: 'Ritenuta operata dai portali (Airbnb/Booking) su affitti brevi.' },
    { titolo: 'Rinnovo / verifica CIN', ente: 'Ministero del Turismo', dataScadenza: `${anno}-12-31`, ricorrenza: 'Annuale', note: 'Codice Identificativo Nazionale: verifica che sia attivo ed esposto negli annunci.' },
    { titolo: 'Flusso mensile portale regionale (Sinfonia)', ente: 'Regione Campania', dataScadenza: `${anno}-${String(new Date().getMonth() + 2).padStart(2, '0')}-10`, ricorrenza: 'Mensile', note: 'Invio movimenti turistici del mese precedente al portale Sinfonia.' },
    { titolo: 'Imposta di soggiorno — versamento', ente: 'Comune', dataScadenza: `${anno}-${String(new Date().getMonth() + 2).padStart(2, '0')}-16`, ricorrenza: 'Mensile', note: 'Dove dovuta. A Marcianise non è ancora in vigore — tenere monitorato.' },
  ];
  const daInserire = preset.filter((p) => !gia.has(p.titolo.toLowerCase()));
  for (const p of daInserire) {
    await db.insert(scadenze).values({
      origine: 'Database', titolo: p.titolo, ente: p.ente, data_scadenza: p.dataScadenza,
      ricorrenza: p.ricorrenza as 'Annuale', note: p.note,
    });
    await scriviScadenzaSuFoglio({ titolo: p.titolo, dataScadenza: p.dataScadenza, ricorrenza: p.ricorrenza, ente: p.ente, note: p.note });
  }
  return { aggiunte: daInserire.length };
}
export async function completaScadenza(id: string) {
  const db = getDb();
  const [sc] = await db.select().from(scadenze).where(eq(scadenze.id, id));
  if (!sc) throw new Error('Scadenza non trovata');
  const oggi = oggiISO();
  let nuova = sc.data_scadenza;
  if (sc.ricorrenza !== 'Una tantum') {
    const mesi = sc.ricorrenza === 'Mensile' ? 1 : sc.ricorrenza === 'Semestrale' ? 6 : 12;
    const d = new Date(oggi); d.setMonth(d.getMonth() + mesi);
    nuova = d.toISOString().slice(0, 10);
  }
  const [r] = await db.update(scadenze).set({ ultimo_completamento: oggi, data_scadenza: nuova, aggiornato_il: new Date() }).where(eq(scadenze.id, id)).returning();

  if (r.origine === 'Database') {
    await aggiornaScadenzaSuFoglio({ titolo: r.titolo, dataScadenza: r.data_scadenza, ricorrenza: r.ricorrenza, ente: r.ente, note: r.note, ultimoCompletamento: r.ultimo_completamento });
  }
  return r;
}

/** Segna una pulizia come fatta. Regole (punto 9, 23/11/2026): solo dal giorno del check-out in poi, mai prima; se non si indica chi
 *  ha pulito resta l'addetto già assegnato. La conferma a due passaggi e l'annullo sono dell'interfaccia; il controllo della data è qui. */
export async function confermaPulizia(id: string, addettoId?: string, opz: { checklistFatta?: string[] } = {}) {
  const db = getDb();
  const [prima] = await db.select().from(pulizie).where(eq(pulizie.id, id));
  if (!prima) throw new Error('Pulizia non trovata');
  if (prima.confermata_il) throw new Error('Questa pulizia è già segnata come fatta.');
  if (!puoSegnarsiFatta(prima.data, oggiRoma())) throw new Error(`Non si può segnare come fatta prima del giorno del check-out (${prima.data.split('-').reverse().join('/')}).`);
  const [r] = await db.update(pulizie).set({
    confermata_il: new Date(), addetto_id: addettoId || prima.addetto_id || null, aggiornato_il: new Date(),
    ...(opz.checklistFatta ? { checklist_fatta: JSON.stringify(opz.checklistFatta) } : {}),
  }).where(eq(pulizie.id, id)).returning();
  addettoId = addettoId || prima.addetto_id || undefined;

  const [alloggio] = await db.select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, r.alloggio_id));
  let operatore: string | null = null;
  if (addettoId) {
    const [u] = await db.select({ nome: utenti.nome }).from(utenti).where(eq(utenti.id, addettoId));
    operatore = u?.nome ?? null;
  }
  await confermaPuliziaSuFoglio({ data: r.data, alloggioNome: alloggio?.nome ?? '', operatore });
  return r;
}

/** Annulla il "fatta". L'addetto della sola confermata (Pulizie) può farlo entro `entroSecondi`; Titolare e operatore sempre. */
export async function annullaPulizia(id: string, entroSecondi?: number) {
  const db = getDb();
  const [prima] = await db.select().from(pulizie).where(eq(pulizie.id, id));
  if (!prima) throw new Error('Pulizia non trovata');
  if (!prima.confermata_il) throw new Error('Questa pulizia non è segnata come fatta.');
  if (entroSecondi !== undefined && Date.now() - new Date(prima.confermata_il).getTime() > entroSecondi * 1000) throw new Error('Il tempo per annullare è scaduto: chiedi al Titolare.');
  const [r] = await db.update(pulizie).set({ confermata_il: null, checklist_fatta: null, aggiornato_il: new Date() }).where(eq(pulizie.id, id)).returning();
  const [alloggio] = await db.select({ nome: alloggi.nome }).from(alloggi).where(eq(alloggi.id, r.alloggio_id));
  await annullaConfermaPuliziaSuFoglio({ data: r.data, alloggioNome: alloggio?.nome ?? '' });
  return r;
}

/** Addetto assegnato, orario, note e voci della checklist spuntate. Si può fare anche prima del giorno della pulizia. */
export async function aggiornaPulizia(id: string, d: { addettoId?: string | null; oraPrevista?: string | null; note?: string | null; checklistFatta?: string[] }) {
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  if (d.addettoId !== undefined) set.addetto_id = d.addettoId || null;
  if (d.oraPrevista !== undefined) set.ora_prevista = oraValida(d.oraPrevista);
  if (d.note !== undefined) set.note = (d.note ?? '').trim().slice(0, 500) || null;
  if (d.checklistFatta !== undefined) set.checklist_fatta = JSON.stringify(d.checklistFatta.slice(0, 30));
  const [r] = await getDb().update(pulizie).set(set).where(eq(pulizie.id, id)).returning();
  if (!r) throw new Error('Pulizia non trovata');
  return r;
}

// ── Contratto di gestione ───────────────────────────────────────────────────

async function rigaContrattoGestioneDa(r: typeof contrattiGestione.$inferSelect) {
  const proprietarioNome = await proprietarioNomePerFoglio(r.proprietario_id);
  return { proprietarioNome, dal: r.dal, al: r.al, percentualeFee: Number(r.percentuale_fee), direzioneIncasso: r.direzione_incasso, condizioni: r.condizioni };
}

export async function creaContrattoGestione(d: { proprietarioId: string; dal: string; al?: string; percentualeFee?: number; direzioneIncasso?: string; condizioni?: string }) {
  const db = getDb();
  const [r] = await db.insert(contrattiGestione).values({
    proprietario_id: d.proprietarioId, dal: d.dal, al: d.al || null,
    percentuale_fee: s(d.percentualeFee ?? 0),
    direzione_incasso: d.direzioneIncasso === 'Proprietario' ? 'Proprietario' : 'Gestore',
    condizioni: d.condizioni || null,
  }).returning();
  await scriviContrattoGestioneSuFoglio(await rigaContrattoGestioneDa(r));
  return r;
}
export async function aggiornaContrattoGestione(id: string, d: Record<string, unknown>) {
  const db = getDb();
  const [prima] = await db.select().from(contrattiGestione).where(eq(contrattiGestione.id, id));
  const set: Record<string, unknown> = { aggiornato_il: new Date() };
  for (const [k, v] of Object.entries({
    dal: d.dal, al: d.al, condizioni: d.condizioni, direzione_incasso: d.direzioneIncasso,
    percentuale_fee: d.percentualeFee != null ? s(Number(d.percentualeFee)) : undefined,
  })) if (v !== undefined) set[k] = v === '' ? null : v;
  const [r] = await db.update(contrattiGestione).set(set).where(eq(contrattiGestione.id, id)).returning();
  if (prima) {
    const proprietarioNomePrima = await proprietarioNomePerFoglio(prima.proprietario_id);
    await aggiornaContrattoGestioneSuFoglio({ proprietarioNome: proprietarioNomePrima, dal: prima.dal }, await rigaContrattoGestioneDa(r));
  }
  return r;
}

// ── Collaboratori (utenti) — invito con link personale ──────────────────────────────────────
// Il Titolare crea nome/ruolo/permessi e il sistema genera un link solo per quella persona:
// aprendolo entra, senza username né password (11/11/2026, prima c'era un codice invito e la
// persona sceglieva le credenziali al primo accesso).

export async function invitaCollaboratore(d: { nome: string; ruolo: string; proprietarioId?: string }) {
  const db = getDb();
  const [r] = await db.insert(utenti).values({
    nome: d.nome, ruolo: d.ruolo as 'Collaboratore', proprietario_id: d.proprietarioId || null, codice_invito: nuovaChiaveAccesso(),
  }).returning();
  return r;
}

/** La chiave del link personale di un utente. Con `rigenera` ne crea una nuova (il link
 *  vecchio smette di funzionare); senza, la crea solo se manca. */
export async function chiaveAccessoUtente(utenteId: string, rigenera: boolean): Promise<string> {
  const db = getDb();
  const [u] = await db.select({ chiave: utenti.codice_invito }).from(utenti).where(eq(utenti.id, utenteId));
  if (!u) throw new Error('Persona non trovata');
  if (!rigenera && u.chiave && u.chiave.length >= LUNGHEZZA_MINIMA_CHIAVE) return u.chiave;
  const chiave = nuovaChiaveAccesso();
  await db.update(utenti).set({ codice_invito: chiave, aggiornato_il: new Date() }).where(eq(utenti.id, utenteId));
  return chiave;
}

export async function leggiUtentiDb() {
  const db = getDb();
  // La chiave del link personale non viaggia nell'elenco: si chiede una per volta con l'azione
  // 'link-accesso', quando il Titolare la vuole copiare.
  return db.select({
    id: utenti.id, nome: utenti.nome, ruolo: utenti.ruolo,
    attivo: utenti.attivo, proprietarioId: utenti.proprietario_id,
  }).from(utenti).orderBy(utenti.nome);
}

export async function impostaAttivoUtente(id: string, attivo: boolean) {
  const db = getDb();
  const [r] = await db.update(utenti).set({ attivo, aggiornato_il: new Date() }).where(eq(utenti.id, id)).returning();
  return r;
}

// Cancellazione vera (non solo disattivazione) — pensata per un operatore Pulizie creato per
// prova o inserito per errore, mai realmente usato. Stesso principio di eliminaOspite: se ha
// già storico agganciato (pulizie fatte davvero, da tenere per l'operatore che se n'è occupato),
// si rifiuta e si suggerisce "disattiva" invece — che già toglie l'operatore dalle scelte
// disponibili senza perdere chi ha pulito cosa in passato.
/** Elimina del tutto una persona (10/12/2026): la scheda, il suo link personale (la chiave sta nella scheda), i permessi
 *  e le iscrizioni alle notifiche. Da quel momento il link e le sessioni aperte non valgono più (la sessione rilegge
 *  l'utente dal database). Prenotazioni, preventivi e pulizie che aveva registrato restano, senza il suo nome;
 *  il Registro delle azioni resta intero. Il Titolare non si può eliminare. */
export async function eliminaPersona(id: string, chiamanteId: string) {
  const db = getDb();
  const [u] = await db.select({ ruolo: utenti.ruolo }).from(utenti).where(eq(utenti.id, id));
  if (!u) throw new Error('Persona non trovata');
  if (u.ruolo === 'Titolare' || id === chiamanteId) throw new Error('Il Titolare non si può eliminare.');
  await db.batch([
    db.update(prenotazioni).set({ creata_da: null }).where(eq(prenotazioni.creata_da, id)),
    db.update(preventivi).set({ creato_da: null }).where(eq(preventivi.creato_da, id)),
    db.update(pulizie).set({ addetto_id: null }).where(eq(pulizie.addetto_id, id)),
    db.delete(permessiImmobile).where(eq(permessiImmobile.utente_id, id)),
    db.delete(utenti).where(eq(utenti.id, id)),
  ]);
  return { ok: true };
}

export async function impostaPermessoImmobile(d: { utenteId: string; immobileId: string; puoVedere: boolean; puoModificare: boolean; puoVedereFinanziario: boolean }) {
  const db = getDb();
  await db.insert(permessiImmobile).values({
    utente_id: d.utenteId, immobile_id: d.immobileId,
    puo_vedere: d.puoVedere, puo_modificare: d.puoModificare, puo_vedere_finanziario: d.puoVedereFinanziario,
  }).onConflictDoUpdate({
    target: [permessiImmobile.utente_id, permessiImmobile.immobile_id],
    set: { puo_vedere: d.puoVedere, puo_modificare: d.puoModificare, puo_vedere_finanziario: d.puoVedereFinanziario, aggiornato_il: new Date() },
  });
}

export async function leggiPermessiDb() {
  const db = getDb();
  return db.select().from(permessiImmobile);
}

// ── Check-in ospite (solo dashboard, non sincronizzato col foglio) ─────────────────────────

/** Segna/toglie "ospite arrivato" per una prenotazione — un click, nessun dato aggiuntivo. */
export async function confermaCheckinPrenotazione(id: string) {
  const db = getDb();
  const [attuale] = await db.select({ checkinConfermatoIl: prenotazioni.checkin_confermato_il }).from(prenotazioni).where(eq(prenotazioni.id, id));
  if (!attuale) throw new Error('Prenotazione non trovata');
  const [r] = await db.update(prenotazioni)
    .set({ checkin_confermato_il: attuale.checkinConfermatoIl ? null : new Date(), aggiornato_il: new Date() })
    .where(eq(prenotazioni.id, id)).returning();
  return r;
}

// ── Pulizie (ad-hoc, oltre a quelle importate dal foglio) ──────────────────────────────────

export async function creaPulizia(d: { alloggioId: string; data: string; note?: string; pagata?: boolean; importo?: number }) {
  const db = getDb();
  const [r] = await db.insert(pulizie).values({
    alloggio_id: d.alloggioId, data: d.data, note: d.note || null,
    pagata: !!d.pagata, importo: d.pagata && d.importo ? s(d.importo) : null,
  }).returning();
  return r;
}

export async function eliminaPulizia(id: string) {
  const db = getDb();
  await db.delete(pulizie).where(eq(pulizie.id, id));
}

// ── Blocchi calendario (uso personale/manutenzione, niente ospite/importi) ─────────────────

export async function creaBloccoCalendario(d: { alloggioId: string; checkin: string; checkout: string; nota?: string }) {
  const db = getDb();
  const [r] = await db.insert(blocchiCalendario).values({
    alloggio_id: d.alloggioId, checkin: d.checkin, checkout: d.checkout, nota: d.nota || null,
  }).returning();
  return r;
}

export async function leggiBlocchiCalendario(alloggioId: string) {
  const db = getDb();
  return db.select().from(blocchiCalendario)
    .where(and(eq(blocchiCalendario.alloggio_id, alloggioId), gte(blocchiCalendario.checkout, oggiISO())))
    .orderBy(blocchiCalendario.checkin);
}

export async function eliminaBloccoCalendario(id: string) {
  const db = getDb();
  await db.delete(blocchiCalendario).where(eq(blocchiCalendario.id, id));
}

// ─────────────────────────────────────────────────────────────────────────────
// Vita personale (Motore Rafilu)
// ─────────────────────────────────────────────────────────────────────────────

/** Salva/aggiorna il check-in del giorno (una nota per data, sovrascrive se già presente). */
// Le mutation "Vita personale" (salvaCheckin, creaAbitudine, eliminaAbitudine, segnaAbitudine,
// creaObiettivoTrimestrale, aggiornaStatoObiettivo) sono state spostate in plancia-raffaele
// il 18/09/2026 — la feature era finita per errore in questo progetto. Le tabelle restano in
// schema.ts (stesso database condiviso), ma le mutation vivono ora solo in
// plancia-raffaele/src/lib/db/mutations.ts.

export { nottiTra };
