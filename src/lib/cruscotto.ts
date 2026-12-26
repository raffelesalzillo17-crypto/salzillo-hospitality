/**
 * Cruscotto del gestore 2027 (Fase 1, 21/12/2026) — nucleo PURO, senza database (si prova con i test).
 *
 * Non sostituisce nulla: legge le stesse prenotazioni del Resoconto annuale e usa le stesse definizioni
 * (prenotazioni ATTIVE; un soggiorno a cavallo di due periodi divide lordo e netto in proporzione alle notti e porta
 * la pulizia nel periodo del check-out, vedi competenza.ts, 26/12/2026; numero di prenotazioni e cancellazioni restano nel
 * periodo del check-in; delle cancellate con penale entra solo la penale, in lordo e netto, nel periodo del check-in,
 * ma non nelle notti; cancellate e no-show non portano né notti né incasso).
 *
 * Ogni indicatore ha una scheda `INDICATORI` con formula, periodo, denominatore e trattamento di
 * cancellazioni, no-show e pagamenti parziali: la mostra l'interfaccia.
 */
import { aggiungiGiorni, nottiTra } from './tempoRoma';
import { STATO_PENALE, nonAttiva } from './statiPrenotazione';
import { importiNelPeriodo, toccaIlPeriodo } from './competenza';

// ── Obiettivi e soglie (Raffaele, 21/12/2026). Per cambiarli si modifica solo questo blocco. ──────────────
export const OBIETTIVI: Record<number, { nettoBase: number; nettoStretch: number; nottiBase: number; alloggi: number }> = {
  // Scenario base 2027: 545 notti (Piano Terra 110, Primo 120, Secondo 120, Tulipano 130, Stanza Rosa 65) su 5 alloggi.
  2027: { nettoBase: 25000, nettoStretch: 35000, nottiBase: 545, alloggi: 5 },
};
export const SOGLIE = {
  /** Semaforo obiettivo: consuntivato / quota pro-rata. */
  targetVerde: 0.95, targetGiallo: 0.8,
  /** Semaforo occupazione prossimi 30 giorni: rispetto all'occupazione media dello scenario base (545 notti / disponibilità). */
  occupazioneGiallo: 0.7,
  /** Semaforo cancellazioni: quota di prenotazioni cancellate o no-show. */
  cancellazioniVerde: 0.1, cancellazioniGiallo: 0.2,
} as const;

export type RigaCruscotto = {
  checkin: string; checkout: string; alloggio: string; canale: string; stato: string;
  lordo: number; netto: number; pulizia: number;
  /** Penale incassata se `stato` è "Cancellata con penale". */
  penale: number;
  /** Giorno (ISO) in cui la prenotazione è entrata nel sistema: serve solo per il pickup. */
  creataIl: string;
};
export type BloccoCruscotto = { checkin: string; checkout: string };
export type SpesaCruscotto = { data: string; importo: number };

const r2 = (n: number) => Math.round(n * 100) / 100;
const r1 = (n: number) => Math.round(n * 10) / 10;
const attiva = (r: RigaCruscotto) => r.stato === 'Attiva';
const conPenale = (r: RigaCruscotto) => r.stato === STATO_PENALE;
const dentro = (iso: string, da: string, a: string) => iso >= da && iso < a;

/** Notti di un soggiorno che cadono in [da, a) (checkout escluso). */
export function nottiSovrapposte(checkin: string, checkout: string, da: string, a: string): number {
  const x = checkin > da ? checkin : da, y = checkout < a ? checkout : a;
  return Math.max(0, nottiTra(x, y));
}

/** Quota di una prenotazione ATTIVA che spetta al periodo [da, a): lordo e netto per notti, pulizia nel periodo del check-out. */
function quotaAttiva(r: RigaCruscotto, da: string, a: string) {
  if (!toccaIlPeriodo(r, da, a)) return { lordo: 0, netto: 0, pulizia: 0 };
  const q = importiNelPeriodo(r, { lordo: r.lordo, commissione: 0, cedolare: 0, feeGestione: 0, costoPulizia: r.pulizia, utile: r.netto, nettoProprietario: r.netto }, da, a);
  return { lordo: q.lordo, netto: q.nettoProprietario, pulizia: q.costoPulizia };
}

export type KpiPeriodo = {
  da: string; a: string; giorni: number;
  prenotazioni: number; lordo: number; netto: number;
  nottiVendute: number; nottiDisponibili: number; occupazione: number;
  prezzoMedio: number; revpar: number; soggiornoMedio: number;
  costoPulizie: number; nettoPerNottDisponibile: number;
  cancellazioni: number; tassoCancellazioni: number;
  perCanale: { canale: string; lordo: number; quota: number }[];
};

/** Indicatori di un periodo [da, a) (a escluso). `alloggiAttivi` = alloggi in vendita; `blocchi` = notti chiuse a mano. */
export function kpiPeriodo(righe: RigaCruscotto[], da: string, a: string, alloggiAttivi: number, blocchi: BloccoCruscotto[] = []): KpiPeriodo {
  const giorni = nottiTra(da, a);
  const delPeriodo = righe.filter((r) => dentro(r.checkin, da, a));
  const soggiorni = delPeriodo.filter(attiva);
  const penali = delPeriodo.filter(conPenale);
  // Incassi: quota del periodo di ogni soggiorno attivo che lo tocca (anche con check-in prima), più le penali col check-in nel periodo.
  const quote = righe.filter(attiva).map((r) => ({ r, q: quotaAttiva(r, da, a) }));
  const lordoSogg = quote.reduce((s, x) => s + x.q.lordo, 0);
  const lordo = r2(lordoSogg + penali.reduce((s, r) => s + r.penale, 0));
  const netto = r2(quote.reduce((s, x) => s + x.q.netto, 0) + penali.reduce((s, r) => s + r.penale, 0));
  const nottiVendute = righe.filter(attiva).reduce((s, r) => s + nottiSovrapposte(r.checkin, r.checkout, da, a), 0);
  const nottiBloccate = blocchi.reduce((s, b) => s + nottiSovrapposte(b.checkin, b.checkout, da, a), 0);
  const nottiDisponibili = Math.max(0, alloggiAttivi * giorni - nottiBloccate);
  const occupazione = nottiDisponibili ? nottiVendute / nottiDisponibili : 0;
  // Prezzo medio: lordo del periodo (quota per notti) / notti vendute nel periodo (numeratore e denominatore coerenti).
  const nottiSogg = soggiorni.reduce((s, r) => s + nottiTra(r.checkin, r.checkout), 0);
  const prezzoMedio = nottiVendute ? lordoSogg / nottiVendute : 0;
  const cancellazioni = delPeriodo.filter((r) => nonAttiva(r.stato) && !conPenale(r)).length + penali.length;
  const totPren = soggiorni.length + cancellazioni;
  const costoPulizie = r2(quote.reduce((s, x) => s + x.q.pulizia, 0));
  const perCanale = new Map<string, number>();
  for (const x of quote) if (x.q.lordo) perCanale.set(x.r.canale, (perCanale.get(x.r.canale) ?? 0) + x.q.lordo);
  return {
    da, a, giorni, prenotazioni: soggiorni.length, lordo, netto, nottiVendute, nottiDisponibili,
    occupazione: r1(occupazione * 100), prezzoMedio: r2(prezzoMedio), revpar: r2(prezzoMedio * occupazione),
    soggiornoMedio: soggiorni.length ? r1(nottiSogg / soggiorni.length) : 0,
    costoPulizie, nettoPerNottDisponibile: nottiDisponibili ? r2(netto / nottiDisponibili) : 0,
    cancellazioni, tassoCancellazioni: totPren ? r1((cancellazioni / totPren) * 100) : 0,
    perCanale: [...perCanale.entries()].sort((x, y) => y[1] - x[1]).map(([canale, l]) => ({ canale, lordo: r2(l), quota: lordoSogg ? r1((l / lordoSogg) * 100) : 0 })),
  };
}

export type Pickup = { giorni: number; prenotazioni: number; notti: number; lordo: number };
/** Prenotazioni attive entrate nel sistema negli ultimi `giorni` giorni (oggi compreso) con soggiorno non ancora finito. */
export function pickup(righe: RigaCruscotto[], oggi: string, giorni: number): Pickup {
  const da = aggiungiGiorni(oggi, -(giorni - 1));
  const nuove = righe.filter((r) => attiva(r) && r.creataIl >= da && r.creataIl <= oggi && r.checkout > oggi);
  return {
    giorni, prenotazioni: nuove.length,
    notti: nuove.reduce((s, r) => s + nottiTra(r.checkin, r.checkout), 0),
    lordo: r2(nuove.reduce((s, r) => s + r.lordo, 0)),
  };
}

/** Occupazione già prenotata dei prossimi `giorni` giorni (da oggi compreso), sulla disponibilità reale. */
export function occupazioneFutura(righe: RigaCruscotto[], oggi: string, giorni: number, alloggiAttivi: number, blocchi: BloccoCruscotto[] = []) {
  const k = kpiPeriodo(righe, oggi, aggiungiGiorni(oggi, giorni), alloggiAttivi, blocchi);
  return { giorni, notti: k.nottiVendute, disponibili: k.nottiDisponibili, occupazione: k.occupazione };
}

export type Colore = 'verde' | 'giallo' | 'rosso' | 'grigio';
export type Semaforo = { id: string; titolo: string; colore: Colore; frase: string };

export type Avanzamento = {
  anno: number; base: number; stretch: number;
  consuntivato: number; acquisito: number; proRata: number; scostamento: number;
  percBase: number; percStretch: number; percAcquisito: number;
  mancaAlBase: number; giorniTrascorsi: number; giorniAnno: number; iniziato: boolean;
};

/** Obiettivo annuo, netto DOPO LE SPESE (scelta di Raffaele, 21/12/2026).
 *  `consuntivato` = netto dei soggiorni con check-in già avvenuto − spese già registrate fino a oggi;
 *  `acquisito` = netto di tutte le prenotazioni dell'anno (anche future) − spese dell'anno. */
export function avanzamento(anno: number, oggi: string, righe: RigaCruscotto[], base: number, stretch: number, spese: SpesaCruscotto[] = []): Avanzamento {
  const inizio = `${anno}-01-01`, fine = `${anno + 1}-01-01`;
  const giorniAnno = nottiTra(inizio, fine);
  const giorniTrascorsi = oggi < inizio ? 0 : oggi >= fine ? giorniAnno : nottiTra(inizio, oggi) + 1;
  // Netto per competenza (26/12/2026): quota per notti di ogni soggiorno, pulizia nel mese del check-out; la penale nel giorno del check-in.
  const nettoNel = (da: string, a: string) => righe.reduce((s, r) => s + (attiva(r) ? quotaAttiva(r, da, a).netto : conPenale(r) && dentro(r.checkin, da, a) ? r.penale : 0), 0);
  const fineOggi = aggiungiGiorni(oggi, 1) < fine ? aggiungiGiorni(oggi, 1) : fine; // fino a oggi compreso
  const speseAnno = spese.filter((x) => dentro(x.data, inizio, fine));
  const acquisito = r2(nettoNel(inizio, fine) - speseAnno.reduce((s, x) => s + x.importo, 0));
  const consuntivato = r2((oggi < inizio ? 0 : nettoNel(inizio, fineOggi)) - speseAnno.filter((x) => x.data <= oggi).reduce((s, x) => s + x.importo, 0));
  const proRata = r2((base * giorniTrascorsi) / giorniAnno);
  return {
    anno, base, stretch, consuntivato, acquisito, proRata, scostamento: r2(consuntivato - proRata),
    percBase: r1((consuntivato / base) * 100), percStretch: r1((consuntivato / stretch) * 100), percAcquisito: r1((acquisito / base) * 100),
    mancaAlBase: r2(Math.max(0, base - acquisito)), giorniTrascorsi, giorniAnno, iniziato: giorniTrascorsi > 0,
  };
}

const eurT = (n: number) => `${Math.round(n).toLocaleString('it-IT')} €`;

export function semaforoObiettivo(av: Avanzamento): Semaforo {
  if (!av.iniziato) return { id: 'obiettivo', titolo: 'Obiettivo annuo', colore: 'grigio', frase: `Il ${av.anno} non è ancora iniziato: finora è già prenotato un netto dopo le spese di ${eurT(av.acquisito)} su ${eurT(av.base)}.` };
  const rapporto = av.proRata ? av.consuntivato / av.proRata : 1;
  const colore: Colore = rapporto >= SOGLIE.targetVerde ? 'verde' : rapporto >= SOGLIE.targetGiallo ? 'giallo' : 'rosso';
  const verso = av.scostamento >= 0 ? `${eurT(av.scostamento)} avanti` : `${eurT(-av.scostamento)} indietro`;
  return { id: 'obiettivo', titolo: 'Obiettivo annuo', colore, frase: `Netto dopo le spese ${eurT(av.consuntivato)}: ${verso} rispetto al ritmo per arrivare a ${eurT(av.base)}.` };
}

export function semaforoOccupazione(occupazione30: number, nottiBase: number, alloggi: number, giorniAnno: number): Semaforo {
  const attesa = r1((nottiBase / (alloggi * giorniAnno)) * 100);
  const colore: Colore = occupazione30 >= attesa ? 'verde' : occupazione30 >= attesa * SOGLIE.occupazioneGiallo ? 'giallo' : 'rosso';
  return { id: 'occupazione', titolo: 'Prossimi 30 giorni', colore, frase: `Già prenotato il ${occupazione30.toLocaleString('it-IT')}% delle notti disponibili; la media dello scenario base è ${attesa.toLocaleString('it-IT')}%.` };
}

export function semaforoCancellazioni(tasso: number, cancellazioni: number): Semaforo {
  const colore: Colore = tasso <= SOGLIE.cancellazioniVerde * 100 ? 'verde' : tasso <= SOGLIE.cancellazioniGiallo * 100 ? 'giallo' : 'rosso';
  return { id: 'cancellazioni', titolo: 'Cancellazioni', colore, frase: cancellazioni ? `${cancellazioni} prenotazioni cancellate o no-show nell'anno: il ${tasso.toLocaleString('it-IT')}% del totale.` : 'Nessuna cancellazione né no-show nell\'anno.' };
}

export type Cruscotto = {
  anno: number; oggi: string; meseScelto: number;
  obiettivo: { base: number; stretch: number; nottiBase: number } | null;
  avanzamento: Avanzamento | null;
  anno_kpi: KpiPeriodo; mese: KpiPeriodo; mesi: KpiPeriodo[];
  pickup: Pickup[]; futuro: { giorni: number; notti: number; disponibili: number; occupazione: number }[];
  spese: number; nettoDopoSpese: number; alloggiAttivi: number;
  semafori: Semaforo[];
};

export function costruisciCruscotto(i: {
  anno: number; oggi: string; righe: RigaCruscotto[]; blocchi: BloccoCruscotto[]; alloggiAttivi: number; spese: SpesaCruscotto[]; meseScelto?: number;
}): Cruscotto {
  const { anno, oggi, righe, blocchi, alloggiAttivi } = i;
  const inizio = `${anno}-01-01`, fine = `${anno + 1}-01-01`;
  const mesePredefinito = oggi >= inizio && oggi < fine ? Number(oggi.slice(5, 7)) : 1;
  const meseScelto = i.meseScelto && i.meseScelto >= 1 && i.meseScelto <= 12 ? i.meseScelto : mesePredefinito;
  const meseIso = (m: number) => `${anno}-${String(m).padStart(2, '0')}-01`;
  const mesi = Array.from({ length: 12 }, (_, k) => kpiPeriodo(righe, meseIso(k + 1), k === 11 ? fine : meseIso(k + 2), alloggiAttivi, blocchi));
  const annoKpi = kpiPeriodo(righe, inizio, fine, alloggiAttivi, blocchi);
  const ob = OBIETTIVI[anno] ?? null;
  const av = ob ? avanzamento(anno, oggi, righe, ob.nettoBase, ob.nettoStretch, i.spese) : null;
  const speseAnno = i.spese.filter((x) => dentro(x.data, inizio, fine)).reduce((t, x) => t + x.importo, 0);
  const futuro = [30, 60, 90].map((g) => occupazioneFutura(righe, oggi, g, alloggiAttivi, blocchi));
  const semafori: Semaforo[] = [];
  if (av && ob) semafori.push(semaforoObiettivo(av));
  if (ob) semafori.push(semaforoOccupazione(futuro[0].occupazione, ob.nottiBase, ob.alloggi, av!.giorniAnno));
  semafori.push(semaforoCancellazioni(annoKpi.tassoCancellazioni, annoKpi.cancellazioni));
  return {
    anno, oggi, meseScelto, obiettivo: ob ? { base: ob.nettoBase, stretch: ob.nettoStretch, nottiBase: ob.nottiBase } : null, avanzamento: av,
    anno_kpi: annoKpi, mese: mesi[meseScelto - 1], mesi,
    pickup: [7, 30, 60, 90].map((g) => pickup(righe, oggi, g)), futuro,
    spese: r2(speseAnno), nettoDopoSpese: r2(annoKpi.netto - speseAnno), alloggiAttivi, semafori,
  };
}

/** Scheda di ogni indicatore: la mostra l'interfaccia ("Come si calcola"). */
export const INDICATORI: { nome: string; formula: string; periodo: string; denominatore: string; eccezioni: string }[] = [
  { nome: 'Netto dopo le spese (obiettivo)', formula: 'Netto del proprietario (lordo − commissioni − cedolare − pulizia − gestione, come nel Resoconto annuale) meno le spese registrate nella sezione Spese. Gli indicatori di mese e anno mostrano il netto prima delle spese, come il Resoconto.',
    periodo: 'Competenza: le notti di ogni soggiorno contano nel mese in cui si dorme (netto diviso in proporzione alle notti), la pulizia nel mese del check-out. «Incassato» = fino a oggi; «già prenotato» = anche il futuro.', denominatore: 'Obiettivo base 25.000 € e stretch 35.000 €; la quota pro-rata cresce di 1/365 al giorno.',
    eccezioni: 'Cancellate e no-show: fuori. Cancellata con penale: entra solo la penale. Pagamenti parziali: contano per competenza (importo della prenotazione), non per cassa; i saldi da incassare sono nel riquadro «Cosa manca».' },
  { nome: 'Occupazione', formula: 'Notti vendute / notti disponibili.', periodo: 'Notti che cadono nel periodo (anche se il check-in è nel mese prima).',
    denominatore: 'Notti disponibili = alloggi attivi × giorni − notti chiuse a mano nel calendario. Gli alloggi attivi sono quelli di oggi, per tutto il periodo.',
    eccezioni: 'Cancellate, no-show e penali: nessuna notte.' },
  { nome: 'Prezzo medio a notte', formula: 'Lordo del periodo / notti vendute nel periodo.', periodo: 'Quota del lordo e notti che cadono nel periodo.', denominatore: 'Notti vendute (non quelle disponibili).', eccezioni: 'Le penali sono escluse dal prezzo medio.' },
  { nome: 'RevPAR', formula: 'Prezzo medio × occupazione = lordo per notte disponibile.', periodo: 'Come occupazione.', denominatore: 'Notti disponibili.', eccezioni: 'Come prezzo medio e occupazione.' },
  { nome: 'Soggiorno medio', formula: 'Notti dei soggiorni / numero di soggiorni.', periodo: 'Check-in nel periodo.', denominatore: 'Numero di soggiorni.', eccezioni: 'Esclusi cancellate, no-show e penali.' },
  { nome: 'Cancellazioni', formula: 'Prenotazioni cancellate, con penale o no-show / (soggiorni + cancellate).', periodo: 'Check-in nel periodo.', denominatore: 'Tutte le prenotazioni del periodo.', eccezioni: 'Le cancellate con penale contano come cancellazioni (e la penale come incasso).' },
  { nome: 'Costo pulizie e netto per notte disponibile', formula: 'Somma del costo pulizia dei soggiorni; netto / notti disponibili.', periodo: 'Pulizia nel periodo del check-out; netto per competenza (quota per notti).', denominatore: 'Notti disponibili.', eccezioni: 'Cancellate e no-show: nessun costo di pulizia.' },
  { nome: 'Pickup 7/30/60/90 giorni', formula: 'Prenotazioni attive entrate nel sistema negli ultimi N giorni (oggi compreso) il cui soggiorno non è ancora finito: numero, notti totali, lordo.', periodo: 'Ultimi N giorni.', denominatore: '—',
    eccezioni: 'Vale la data di inserimento nel gestionale: per prenotazioni importate dai calendari può essere il giorno dell\'importazione, non quello in cui l\'ospite ha prenotato.' },
  { nome: 'Occupazione prossimi 30/60/90 giorni', formula: 'Notti già prenotate da oggi / notti disponibili da oggi.', periodo: 'Da oggi per N giorni.', denominatore: 'Alloggi attivi × N − notti chiuse a mano.', eccezioni: 'Come occupazione.' },
];
