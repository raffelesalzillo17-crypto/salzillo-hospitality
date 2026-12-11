/**
 * Pacchetto B (11/12/2026) — conferma prenotazione e preventivo: preparazione del testo e stato
 * reale dell'invio, salvato sulla prenotazione/sul preventivo (le altre fasi stanno nel motore
 * delle regole, src/lib/db/regole.ts).
 *
 * Nessun invio: si prepara il testo e il link WhatsApp; "WhatsApp aperto" si registra quando
 * Raffaele apre il link, "Inviato" SOLO quando lui conferma di aver mandato il messaggio.
 */

import { and, asc, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import { getDb } from './index';
import { alloggi, attivitaPianificate, ospiti, pagamenti, prenotazioni, preventivi, regoleAutomazione } from './schema';
import { leggiDatiAlloggi, linkApriWhatsapp, linkWhatsapp, URL_GESTIONALE } from './regole';
import { STATI_APERTI } from '../regole';
import {
  condizioneCancellazione, statoInvioConferma, statoInvioPreventivo, testoConferma, testoPreventivo,
  type CondizioneCancellazione, type StatoInvio,
} from '../messaggiOspite';
import { aggiungiGiorni, dataRoma, fineGiornoRoma, istanteRoma } from '../tempoRoma';

export type ConfermaPreparata = {
  prenotazioneId: string;
  stato: StatoInvio;
  testo: string | null;
  linkWhatsapp: string | null;
  /** Condizione di cancellazione calcolata dal momento di conferma (null se non si applica). */
  cancellazione: CondizioneCancellazione | null;
  /** Perché il testo non è pronto (prenotazione non attiva, dati mancanti...). */
  motivo?: string;
  preparataIl: string | null;
  waApertoIl: string | null;
  inviataIl: string | null;
  /** Inviata una versione precedente (prima dell'ultima modifica della prenotazione). */
  inviataVersionePrecedente: boolean;
  /** Altri messaggi all'ospite della stessa prenotazione da controllare e inviare oggi (es. istruzioni nei last minute). */
  altriDaInviareOggi: string[];
};

/** Momento standard delle istruzioni: il giorno prima dell'arrivo alle 10:00 (ora italiana). */
export const momentoIstruzioni = (checkin: string) => istanteRoma(aggiungiGiorni(checkin, -1), '10:00');

/**
 * Prepara il testo della conferma per una prenotazione (non scrive nulla). `origine` = indirizzo del
 * gestionale, per il link al PDF della conferma (lo stesso usato finora dal pulsante).
 */
export async function preparaConferma(prenotazioneId: string, origine: string, adesso: Date = new Date(), soloLettura = false): Promise<ConfermaPreparata> {
  const db = getDb();
  const [p] = await db.select({
    id: prenotazioni.id, stato: prenotazioni.stato, alloggioId: prenotazioni.alloggio_id, checkin: prenotazioni.checkin,
    checkout: prenotazioni.checkout, numeroOspiti: prenotazioni.numero_ospiti, canale: prenotazioni.canale, lordo: prenotazioni.lordo,
    creatoIl: prenotazioni.creato_il, confermataIl: prenotazioni.confermata_il, preparataIl: prenotazioni.conferma_preparata_il,
    waApertoIl: prenotazioni.conferma_wa_aperto_il, inviataIl: prenotazioni.conferma_inviata_il,
    nome: ospiti.nome, telefono: ospiti.telefono,
  }).from(prenotazioni).innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id)).where(eq(prenotazioni.id, prenotazioneId));
  if (!p) throw new Error('Prenotazione non trovata');

  // Prenotazione attiva da prima del Pacchetto B (mai preparata e mai inviata): preparare a mano = preparazione.
  if (!soloLettura && p.stato === 'Attiva' && !p.preparataIl && !p.inviataIl) {
    p.preparataIl = adesso;
    await db.update(prenotazioni).set({ conferma_preparata_il: adesso })
      .where(and(eq(prenotazioni.id, p.id), isNull(prenotazioni.conferma_preparata_il)));
  }
  const stato = statoInvioConferma({ stato: p.stato, preparataIl: p.preparataIl, waApertoIl: p.waApertoIl, inviataIl: p.inviataIl });
  const base = {
    prenotazioneId: p.id, stato, preparataIl: p.preparataIl?.toISOString() ?? null,
    waApertoIl: p.waApertoIl?.toISOString() ?? null, inviataIl: p.inviataIl?.toISOString() ?? null,
    inviataVersionePrecedente: stato !== 'Inviato' && !!p.inviataIl,
  };
  if (p.stato !== 'Attiva') {
    return { ...base, testo: null, linkWhatsapp: null, cancellazione: null, altriDaInviareOggi: [],
      motivo: p.stato === 'In attesa di conferma' ? 'La prenotazione è in attesa di conferma: la conferma si prepara quando diventa Attiva.' : `Prenotazione ${p.stato.toLowerCase()}: nessuna conferma da mandare.` };
  }

  const [pag, datiAlloggi] = await Promise.all([
    db.select({ tipo: pagamenti.tipo, importo: pagamenti.importo }).from(pagamenti).where(eq(pagamenti.prenotazione_id, p.id)),
    leggiDatiAlloggi(),
  ]);
  let caparra = 0, versato = 0;
  for (const x of pag) {
    const imp = Number(x.importo);
    if (x.tipo === 'Caparra') caparra += imp;
    versato += x.tipo === 'Rimborso' ? -imp : imp;
  }
  const alloggio = datiAlloggi.get(p.alloggioId);
  if (!alloggio) throw new Error('Alloggio non trovato');
  const confermataIl = p.confermataIl ?? p.creatoIl;
  const { testo, mancanti } = testoConferma({
    ospiteNome: p.nome, alloggio, checkin: p.checkin, checkout: p.checkout, numeroOspiti: p.numeroOspiti,
    canale: p.canale, lordo: Number(p.lordo), caparraRicevuta: caparra, versato, confermataIl,
    linkConferma: `${origine}/api/nuovo/documento?tipo=conferma&prenotazione=${p.id}`,
  }, momentoIstruzioni(p.checkin));

  // Last minute (stesso giorno o dopo −1 giorno alle 10): le istruzioni vanno insieme alla conferma, come messaggio separato.
  const fineOggi = fineGiornoRoma(dataRoma(adesso));
  const altri = await db.select({ regola: regoleAutomazione.nome }).from(attivitaPianificate)
    .innerJoin(regoleAutomazione, eq(regoleAutomazione.id, attivitaPianificate.regola_id))
    .where(and(eq(attivitaPianificate.prenotazione_id, p.id), eq(attivitaPianificate.azione, 'Messaggio ospite'),
      inArray(attivitaPianificate.stato, [...STATI_APERTI]), lte(attivitaPianificate.scadenza, fineOggi)));

  return {
    ...base,
    testo: mancanti.length ? null : testo,
    linkWhatsapp: mancanti.length ? null : linkWhatsapp(p.telefono, testo),
    cancellazione: condizioneCancellazione(confermataIl, p.checkin),
    altriDaInviareOggi: altri.map((a) => a.regola),
    ...(mancanti.length ? { motivo: `Mancano dati: ${mancanti.join(', ')}` } : {}),
  };
}

/**
 * Stato della conferma: "whatsapp-aperto" (non è un invio), "inviato" (solo su conferma esplicita
 * di Raffaele), "annulla-invio" (segnato per errore: torna da inviare).
 */
export async function segnaConferma(prenotazioneId: string, azione: 'whatsapp-aperto' | 'inviato' | 'annulla-invio') {
  const db = getDb();
  const [p] = await db.select({
    stato: prenotazioni.stato, preparataIl: prenotazioni.conferma_preparata_il,
    waApertoIl: prenotazioni.conferma_wa_aperto_il, inviataIl: prenotazioni.conferma_inviata_il,
  }).from(prenotazioni).where(eq(prenotazioni.id, prenotazioneId));
  if (!p) throw new Error('Prenotazione non trovata');
  const attuale = statoInvioConferma(p);
  // Transizioni ammesse (controllate qui, non solo nei pulsanti):
  //   Preparato → WhatsApp aperto → Inviato (solo su conferma esplicita); Preparato → Inviato (testo copiato a mano)
  //   Inviato → annulla (segnata per errore) → torna Preparato
  if (azione === 'annulla-invio') {
    if (attuale !== 'Inviato') throw new Error('La conferma non risulta inviata: non c\'è niente da annullare.');
    await db.update(prenotazioni).set({ conferma_inviata_il: null, aggiornato_il: new Date() }).where(eq(prenotazioni.id, prenotazioneId));
    return { ok: true, stato: 'Preparato' as StatoInvio };
  }
  if (p.stato !== 'Attiva') throw new Error('La conferma si gestisce solo per le prenotazioni attive');
  if (attuale === 'Da preparare') throw new Error('La conferma non è ancora stata preparata: premi prima "Prepara conferma".');
  if (attuale === 'Inviato') throw new Error('La conferma risulta già inviata.');
  const ora = new Date();
  if (azione === 'whatsapp-aperto') {
    await db.update(prenotazioni).set({ conferma_wa_aperto_il: ora }).where(eq(prenotazioni.id, prenotazioneId));
    return { ok: true, stato: 'WhatsApp aperto' as StatoInvio };
  }
  await db.update(prenotazioni).set({ conferma_inviata_il: ora, aggiornato_il: ora }).where(eq(prenotazioni.id, prenotazioneId));
  return { ok: true, stato: 'Inviato' as StatoInvio };
}

/** Conferme preparate e non ancora inviate (soggiorni non conclusi): per Promemoria, digest e brief. */
export type ConfermaDaInviare = {
  prenotazioneId: string; ospite: string; alloggio: string; checkin: string; checkout: string; canale: string;
  stato: StatoInvio; preparataIl: string; waApertoIl: string | null; haTelefono: boolean; inviataVersionePrecedente: boolean;
};
export async function confermeDaInviare(adesso: Date = new Date()): Promise<ConfermaDaInviare[]> {
  const righe = await getDb().select({
    id: prenotazioni.id, stato: prenotazioni.stato, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout, canale: prenotazioni.canale,
    preparataIl: prenotazioni.conferma_preparata_il, waApertoIl: prenotazioni.conferma_wa_aperto_il, inviataIl: prenotazioni.conferma_inviata_il,
    nome: ospiti.nome, cognome: ospiti.cognome, telefono: ospiti.telefono, alloggio: alloggi.nome,
  }).from(prenotazioni)
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .where(and(eq(prenotazioni.stato, 'Attiva'), isNotNull(prenotazioni.conferma_preparata_il), gte(prenotazioni.checkout, dataRoma(adesso))))
    .orderBy(asc(prenotazioni.checkin));
  return righe.flatMap((r) => {
    const stato = statoInvioConferma(r);
    if (stato !== 'Preparato' && stato !== 'WhatsApp aperto') return [];
    return [{
      prenotazioneId: r.id, ospite: `${r.nome} ${r.cognome}`.trim(), alloggio: r.alloggio, checkin: r.checkin, checkout: r.checkout, canale: r.canale,
      stato, preparataIl: r.preparataIl!.toISOString(), waApertoIl: stato === 'WhatsApp aperto' ? r.waApertoIl!.toISOString() : null,
      haTelefono: !!(r.telefono && r.telefono.trim()), inviataVersionePrecedente: !!r.inviataIl,
    }];
  });
}

/** Blocco del digest: conferme preparate e non ancora inviate (puro, si prova con i test). */
export function formattaBloccoConferme(elenco: ConfermaDaInviare[], max = 8): string | null {
  if (!elenco.length) return null;
  const gm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  const ora = (iso: string) => new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const righe = elenco.slice(0, max).map((c) => {
    const stato = c.stato === 'WhatsApp aperto' ? `WhatsApp aperto il ${ora(c.waApertoIl!)}, non risulta inviata` : `Preparata il ${ora(c.preparataIl)}`;
    const cta = c.haTelefono ? `[💬 Apri WhatsApp](${linkApriWhatsapp('conferma', c.prenotazioneId)})` : '⚠️ manca il telefono: testo da copiare nel gestionale';
    return `• ✉️ *${c.ospite}* — ${c.alloggio}, arrivo ${gm(c.checkin)} · ${stato}${c.inviataVersionePrecedente ? ' (versione aggiornata)' : ''}\n  ${cta}`;
  });
  if (elenco.length > max) righe.push(`…e altre ${elenco.length - max} nel gestionale.`);
  righe.push(`_Dopo averla mandata segna "Ho inviato" nei [Promemoria](${URL_GESTIONALE}/nuovo/promemoria): aprire WhatsApp non vale come invio._`);
  return `✉️ *Conferme da inviare* (${elenco.length})\n${righe.join('\n')}`;
}
export async function testoConfermeDaInviare(): Promise<string | null> {
  return formattaBloccoConferme(await confermeDaInviare());
}

// ── Preventivo ───────────────────────────────────────────────────────────────

export type PreventivoPreparato = {
  preventivoId: string; stato: StatoInvio; testo: string | null; linkWhatsapp: string | null;
  preparatoIl: string | null; waApertoIl: string | null; inviatoIl: string | null; motivo?: string;
};

/**
 * Testo WhatsApp del preventivo dal modulo unico, con link e stato reale. Il primo "prepara" registra il
 * momento della preparazione. Nessun invio.
 */
export async function preparaPreventivo(id: string, origine: string, adesso: Date = new Date()): Promise<PreventivoPreparato> {
  const db = getDb();
  const [p] = await db.select({
    id: preventivi.id, stato: preventivi.stato, checkin: preventivi.checkin, checkout: preventivi.checkout, numeroOspiti: preventivi.numero_ospiti,
    totale: preventivi.totale, sconto: preventivi.sconto, scontoTipo: preventivi.sconto_tipo, totalePieno: preventivi.totale_pieno, validoOre: preventivi.valido_ore,
    preparatoIl: preventivi.preparato_il, creatoIl: preventivi.creato_il, waApertoIl: preventivi.wa_aperto_il, inviatoIl: preventivi.inviato_il,
    alloggio: alloggi.nome, nome: ospiti.nome, telefono: ospiti.telefono,
  }).from(preventivi)
    .innerJoin(alloggi, eq(alloggi.id, preventivi.alloggio_id))
    .leftJoin(ospiti, eq(ospiti.id, preventivi.ospite_id))
    .where(eq(preventivi.id, id));
  if (!p) throw new Error('Preventivo non trovato');
  if (!p.preparatoIl && (p.stato === 'Bozza' || p.stato === 'Inviato')) {
    p.preparatoIl = adesso;
    await db.update(preventivi).set({ preparato_il: adesso }).where(and(eq(preventivi.id, id), isNull(preventivi.preparato_il)));
  }
  const stato = statoInvioPreventivo({ stato: p.stato, waApertoIl: p.waApertoIl, inviatoIl: p.inviatoIl });
  const base = {
    preventivoId: p.id, stato, preparatoIl: p.preparatoIl?.toISOString() ?? null,
    waApertoIl: p.waApertoIl?.toISOString() ?? null, inviatoIl: p.inviatoIl?.toISOString() ?? null,
  };
  if (p.stato === 'Accettato' || p.stato === 'Rifiutato' || p.stato === 'Scaduto') {
    return { ...base, testo: null, linkWhatsapp: null, motivo: `Preventivo ${p.stato.toLowerCase()}: nessun messaggio da mandare.` };
  }
  const totale = Number(p.totale);
  const scontoEuro = Math.max(0, Number(p.totalePieno) - totale);
  const testo = testoPreventivo({
    ospiteNome: p.nome, alloggio: p.alloggio, checkin: p.checkin, checkout: p.checkout, numeroOspiti: p.numeroOspiti,
    totale, sconto: Number(p.sconto) > 0 ? scontoEuro : 0, validoOre: p.validoOre, link: `${origine}/p/${p.id}`,
  }, adesso);
  return { ...base, testo, linkWhatsapp: linkWhatsapp(p.telefono, testo) };
}

/**
 * Stato del preventivo: "whatsapp-aperto" (non è un invio) solo da Bozza; l'invio ("→ Inviato") resta
 * l'azione esplicita stato-preventivo.
 */
export async function segnaPreventivoWhatsappAperto(id: string) {
  const db = getDb();
  const [p] = await db.select({ stato: preventivi.stato }).from(preventivi).where(eq(preventivi.id, id));
  if (!p) throw new Error('Preventivo non trovato');
  if (p.stato !== 'Bozza') return { ok: true, stato: statoInvioPreventivo({ stato: p.stato, waApertoIl: null, inviatoIl: null }) }; // già inviato/chiuso: nulla da registrare
  await db.update(preventivi).set({ wa_aperto_il: new Date() }).where(eq(preventivi.id, id));
  return { ok: true, stato: 'WhatsApp aperto' as StatoInvio };
}
