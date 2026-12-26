/**
 * Resoconto annuale (punto 14, 23/11/2026) — nucleo PURO, senza database (si prova con i test).
 *
 * Stesse definizioni della Dashboard e dei Rendiconti, così i totali coincidono:
 *  - contano le prenotazioni ATTIVE; un soggiorno a cavallo di due mesi (o due anni) divide lordo, commissioni, cedolare e gestione
 *    in proporzione alle notti di ciascun mese, e la pulizia sta tutta nel mese del check-out (26/12/2026, vedi competenza.ts);
 *    il numero di prenotazioni, la tassa di soggiorno e la penale delle cancellate restano nel mese del check-in;
 *  - la tassa di soggiorno di una prenotazione = notti (almeno 1, con il massimo dell'alloggio) × ospiti × importo a persona a notte;
 *  - le notti occupate di un mese sono le notti della prenotazione che cadono in quel mese (anche se il check-in è nel mese prima);
 *  - occupazione = notti occupate / (alloggi attivi × giorni del periodo).
 */

export type RigaResoconto = {
  checkin: string; checkout: string; canale: string; alloggio: string; ospiti: number; lordo: number;
  /** Netto del proprietario (lordo meno commissioni, cedolare, pulizia e gestione), come in Dashboard e Rendiconti. Le spese non sono tolte. */
  netto?: number;
  commissione?: number; cedolare?: number; pulizia?: number; gestione?: number; immobile?: string;
  /** Cancellata con penale: `lordo` e `netto` sono la penale; non conta come soggiorno. */
  penale?: boolean;
  impostaImporto: number; impostaMaxNotti: number | null;
  /** Regime della prenotazione (punto 3): 'No Tax' = esente da ogni imposta, tassa di soggiorno compresa. */
  regime?: string;
};

export type MeseResoconto = { mese: number; prenotazioni: number; lordo: number; netto: number; tassa: number; nottiOccupate: number; occupazione: number };
export type Resoconto = {
  anno: number; alloggiAttivi: number;
  /** Immobili con almeno una riga nell'anno, e quanto è stato tolto dal lordo per arrivare al netto. */
  immobili: string[];
  trattenute: { commissione: number; cedolare: number; pulizia: number; gestione: number };
  mesi: MeseResoconto[];
  totali: { prenotazioni: number; lordo: number; netto: number; tassa: number; nottiOccupate: number; occupazione: number };
  perCanale: { canale: string; prenotazioni: number; lordo: number; netto: number }[];
  /** Per regime fiscale (Ordinario, Esente da tassa di soggiorno, No Tax): separato dal canale. */
  perRegime: { regime: string; prenotazioni: number; lordo: number; netto: number; tassa: number }[];
  /** Tassa di soggiorno per alloggio, dodici valori (gennaio → dicembre). */
  tassaPerAlloggio: { alloggio: string; mesi: number[]; totale: number }[];
};

import { importiNelPeriodo, periodoMese, toccaIlPeriodo } from './competenza';

const r2 = (n: number) => Math.round(n * 100) / 100;
const giorniDelMese = (anno: number, mese: number) => new Date(Date.UTC(anno, mese, 0)).getUTCDate();
const giorni = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const iso = (anno: number, mese: number, g: number) => `${anno}-${String(mese).padStart(2, '0')}-${String(g).padStart(2, '0')}`;

export function tassaPrenotazione(r: Pick<RigaResoconto, 'checkin' | 'checkout' | 'ospiti' | 'impostaImporto' | 'impostaMaxNotti'> & { regime?: string }): number {
  if (!r.impostaImporto || r.regime === 'No Tax') return 0;
  let notti = Math.max(1, giorni(r.checkin, r.checkout));
  if (r.impostaMaxNotti) notti = Math.min(notti, r.impostaMaxNotti);
  return r2(notti * r.ospiti * r.impostaImporto);
}

/** Notti di una prenotazione che cadono nel mese (checkout escluso). */
export function nottiNelMese(r: Pick<RigaResoconto, 'checkin' | 'checkout'>, anno: number, mese: number): number {
  const da = iso(anno, mese, 1);
  const finePiuUno = mese === 12 ? iso(anno + 1, 1, 1) : iso(anno, mese + 1, 1);
  const a = r.checkin > da ? r.checkin : da, b = r.checkout < finePiuUno ? r.checkout : finePiuUno;
  return Math.max(0, giorni(a, b));
}

const soggiorni = (righe: RigaResoconto[]) => righe.filter((r) => !r.penale);

/** `righe` = prenotazioni attive che toccano l'anno (check-in nell'anno o soggiorno a cavallo). */
export function costruisciResoconto(anno: number, righe: RigaResoconto[], alloggiAttivi: number): Resoconto {
  const mesi: MeseResoconto[] = [];
  const perCanale = new Map<string, { prenotazioni: number; lordo: number; netto: number }>();
  const tassaAll = new Map<string, number[]>();
  const perRegime = new Map<string, { prenotazioni: number; lordo: number; netto: number; tassa: number }>();
  const trattenute = { commissione: 0, cedolare: 0, pulizia: 0, gestione: 0 };
  const immobiliAnno = new Set<string>();
  for (let m = 1; m <= 12; m++) {
    const [pDa, pA] = periodoMese(anno, m);
    const delMese = righe.filter((r) => r.checkin >= pDa && r.checkin < pA);
    const notti = soggiorni(righe).reduce((s, r) => s + nottiNelMese(r, anno, m), 0);
    const tassa = r2(soggiorni(delMese).reduce((s, r) => s + tassaPrenotazione(r), 0));
    let lordo = 0, netto = 0;
    for (const r of righe) {
      // quota del mese: la penale sta nel mese del check-in, un soggiorno porta la parte delle sue notti (e la pulizia se parte in quel mese)
      let q = { lordo: 0, netto: 0, commissione: 0, cedolare: 0, pulizia: 0, gestione: 0 };
      if (r.penale) {
        if (!(r.checkin >= pDa && r.checkin < pA)) continue;
        q = { lordo: r.lordo, netto: r.netto ?? 0, commissione: 0, cedolare: 0, pulizia: 0, gestione: 0 };
      } else {
        if (!toccaIlPeriodo(r, pDa, pA)) continue;
        const i = importiNelPeriodo(r, { lordo: r.lordo, commissione: r.commissione ?? 0, cedolare: r.cedolare ?? 0, feeGestione: r.gestione ?? 0, costoPulizia: r.pulizia ?? 0, utile: 0, nettoProprietario: r.netto ?? 0 }, pDa, pA);
        q = { lordo: i.lordo, netto: i.nettoProprietario, commissione: i.commissione, cedolare: i.cedolare, pulizia: i.costoPulizia, gestione: i.feeGestione };
      }
      lordo += q.lordo; netto += q.netto;
      trattenute.commissione += q.commissione; trattenute.cedolare += q.cedolare; trattenute.pulizia += q.pulizia; trattenute.gestione += q.gestione;
      if (r.immobile) immobiliAnno.add(r.immobile);
      const c = perCanale.get(r.canale) ?? { prenotazioni: 0, lordo: 0, netto: 0 };
      c.lordo = r2(c.lordo + q.lordo); c.netto = r2(c.netto + q.netto); perCanale.set(r.canale, c);
      const reg = perRegime.get(r.regime ?? 'Ordinario') ?? { prenotazioni: 0, lordo: 0, netto: 0, tassa: 0 };
      reg.lordo = r2(reg.lordo + q.lordo); reg.netto = r2(reg.netto + q.netto); perRegime.set(r.regime ?? 'Ordinario', reg);
    }
    lordo = r2(lordo); netto = r2(netto);
    mesi.push({
      mese: m, prenotazioni: soggiorni(delMese).length, lordo, netto, tassa, nottiOccupate: notti,
      occupazione: alloggiAttivi ? Math.round((notti / (alloggiAttivi * giorniDelMese(anno, m))) * 1000) / 10 : 0,
    });
    for (const r of delMese) {
      const c = perCanale.get(r.canale) ?? { prenotazioni: 0, lordo: 0, netto: 0 };
      if (!r.penale) c.prenotazioni++; perCanale.set(r.canale, c);
      const reg = perRegime.get(r.regime ?? 'Ordinario') ?? { prenotazioni: 0, lordo: 0, netto: 0, tassa: 0 };
      if (!r.penale) reg.prenotazioni++; reg.tassa = r2(reg.tassa + (r.penale ? 0 : tassaPrenotazione(r))); perRegime.set(r.regime ?? 'Ordinario', reg);
      const t = r.penale ? 0 : tassaPrenotazione(r);
      if (t) {
        const v = tassaAll.get(r.alloggio) ?? Array(12).fill(0);
        v[m - 1] = r2(v[m - 1] + t); tassaAll.set(r.alloggio, v);
      }
    }
  }
  const nottiTot = mesi.reduce((s, x) => s + x.nottiOccupate, 0);
  const giorniAnno = mesi.reduce((s, x, i) => s + giorniDelMese(anno, i + 1), 0);
  return {
    anno, alloggiAttivi, mesi,
    immobili: [...immobiliAnno].sort(),
    trattenute: { commissione: r2(trattenute.commissione), cedolare: r2(trattenute.cedolare), pulizia: r2(trattenute.pulizia), gestione: r2(trattenute.gestione) },
    totali: {
      prenotazioni: mesi.reduce((s, x) => s + x.prenotazioni, 0), lordo: r2(mesi.reduce((s, x) => s + x.lordo, 0)), netto: r2(mesi.reduce((s, x) => s + x.netto, 0)), tassa: r2(mesi.reduce((s, x) => s + x.tassa, 0)),
      nottiOccupate: nottiTot, occupazione: alloggiAttivi ? Math.round((nottiTot / (alloggiAttivi * giorniAnno)) * 1000) / 10 : 0,
    },
    perRegime: [...perRegime.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([regime, x]) => ({ regime, ...x })),
    perCanale: [...perCanale.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([canale, x]) => ({ canale, ...x })),
    tassaPerAlloggio: [...tassaAll.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([alloggio, mesi12]) => ({ alloggio, mesi: mesi12, totale: r2(mesi12.reduce((s, x) => s + x, 0)) })),
  };
}

export const NOMI_MESI = ['Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno', 'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre'];

/** Differenza con l'anno precedente, per la tabella di confronto. */
export function confrontoAnni(corrente: Resoconto, precedente: Resoconto) {
  const delta = (a: number, b: number) => ({ corrente: a, precedente: b, differenza: r2(a - b), percentuale: b ? Math.round(((a - b) / b) * 1000) / 10 : null as number | null });
  return {
    prenotazioni: delta(corrente.totali.prenotazioni, precedente.totali.prenotazioni),
    lordo: delta(corrente.totali.lordo, precedente.totali.lordo),
    netto: delta(corrente.totali.netto, precedente.totali.netto),
    tassa: delta(corrente.totali.tassa, precedente.totali.tassa),
    nottiOccupate: delta(corrente.totali.nottiOccupate, precedente.totali.nottiOccupate),
    occupazione: delta(corrente.totali.occupazione, precedente.totali.occupazione),
  };
}

type FoglioDati = { nome: string; intestazioni: string[]; righe: (string | number | null)[][]; note?: string[] };

/** I fogli del resoconto (Excel o CSV): mesi, canali, tassa per alloggio e confronto con l'anno prima. */
export function fogliResoconto(c: Resoconto, p: Resoconto): FoglioDati[] {
  const conf = confrontoAnni(c, p);
  const nota = [`Criteri: prenotazioni attive; un soggiorno a cavallo di due mesi divide gli incassi in proporzione alle notti e porta la pulizia nel mese del check-out; numero di prenotazioni e tassa di soggiorno restano nel mese del check-in; delle cancellate con penale entra la penale in lordo e netto. Occupazione = notti occupate / (alloggi attivi × giorni). Alloggi attivi oggi: ${c.alloggiAttivi} (lo stesso numero è usato per ${p.anno}).`];
  return [
    {
      nome: 'Mesi', intestazioni: ['Mese', 'Prenotazioni', 'Incasso lordo', 'Netto', 'Tassa di soggiorno', 'Notti occupate', 'Occupazione %', `Incasso lordo ${p.anno}`, `Netto ${p.anno}`, `Occupazione % ${p.anno}`],
      righe: [
        ...c.mesi.map((m, i) => [NOMI_MESI[i], m.prenotazioni, m.lordo, m.netto, m.tassa, m.nottiOccupate, m.occupazione, p.mesi[i].lordo, p.mesi[i].netto, p.mesi[i].occupazione] as (string | number | null)[]),
        ['Totale ' + c.anno, c.totali.prenotazioni, c.totali.lordo, c.totali.netto, c.totali.tassa, c.totali.nottiOccupate, c.totali.occupazione, p.totali.lordo, p.totali.netto, p.totali.occupazione],
      ],
      note: nota,
    },
    { nome: 'Per canale', intestazioni: ['Canale', 'Prenotazioni', 'Incasso lordo', 'Netto', `Prenotazioni ${p.anno}`, `Incasso lordo ${p.anno}`, `Netto ${p.anno}`],
      righe: [...new Set([...c.perCanale.map((x) => x.canale), ...p.perCanale.map((x) => x.canale)])].sort().map((can) => {
        const a = c.perCanale.find((x) => x.canale === can), b = p.perCanale.find((x) => x.canale === can);
        return [can, a?.prenotazioni ?? 0, a?.lordo ?? 0, a?.netto ?? 0, b?.prenotazioni ?? 0, b?.lordo ?? 0, b?.netto ?? 0] as (string | number | null)[];
      }) },
    { nome: 'Per regime fiscale', intestazioni: ['Regime', 'Prenotazioni', 'Incasso lordo', 'Netto', 'Tassa di soggiorno', `Prenotazioni ${p.anno}`, `Incasso lordo ${p.anno}`, `Netto ${p.anno}`],
      righe: [...new Set([...c.perRegime.map((x) => x.regime), ...p.perRegime.map((x) => x.regime)])].sort().map((reg) => {
        const a = c.perRegime.find((x) => x.regime === reg), b = p.perRegime.find((x) => x.regime === reg);
        return [reg, a?.prenotazioni ?? 0, a?.lordo ?? 0, a?.netto ?? 0, a?.tassa ?? 0, b?.prenotazioni ?? 0, b?.lordo ?? 0, b?.netto ?? 0] as (string | number | null)[];
      }) },
    { nome: 'Tassa per alloggio', intestazioni: ['Alloggio', ...NOMI_MESI, 'Totale'],
      righe: c.tassaPerAlloggio.map((x) => [x.alloggio, ...x.mesi, x.totale] as (string | number | null)[]),
      note: c.tassaPerAlloggio.length === 0 ? ['Nessuna tassa di soggiorno riscossa: gli alloggi non hanno un importo impostato.'] : undefined },
    { nome: 'Confronto', intestazioni: ['Voce', String(c.anno), String(p.anno), 'Differenza', 'Variazione %'],
      righe: [
        ['Prenotazioni', conf.prenotazioni], ['Incasso lordo', conf.lordo], ['Netto', conf.netto], ['Tassa di soggiorno', conf.tassa], ['Notti occupate', conf.nottiOccupate], ['Occupazione %', conf.occupazione],
      ].map(([voce, d]) => { const x = d as ReturnType<typeof confrontoAnni>['lordo']; return [voce as string, x.corrente, x.precedente, x.differenza, x.percentuale]; }) },
  ];
}
