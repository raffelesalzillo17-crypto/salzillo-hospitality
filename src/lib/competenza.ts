/**
 * Competenza per periodo (26/12/2026, richiesta di Raffaele): come un soggiorno a cavallo di due mesi (o due anni)
 * entra negli incassi di ciascun periodo.
 *
 *  - lordo, commissioni, cedolare, fee di gestione: divisi in proporzione alle NOTTI che cadono nel periodo;
 *  - costo di pulizia: tutto nel periodo in cui cade il CHECK-OUT (la pulizia si fa quando l'ospite parte);
 *  - utile e netto: derivati dai due punti sopra (netto = quota di ciò che precede la pulizia, meno la pulizia se il check-out è nel periodo);
 *  - la penale di una cancellata e la tassa di soggiorno NON sono divise: restano nel periodo del check-in.
 *
 * Funzioni PURE (niente database), pensate per essere provate con dati finti.
 * La divisione usa i centesimi e un arrotondamento cumulativo, così la somma dei periodi consecutivi dà sempre
 * esattamente il totale della prenotazione, senza centesimi persi o creati.
 */
import { aggiungiGiorni, nottiTra } from './tempoRoma';

export type Soggiorno = { checkin: string; checkout: string };

/** Primo giorno del mese e primo giorno del mese dopo (escluso): il periodo è [da, a). */
export function periodoMese(anno: number, mese: number): [string, string] {
  const da = `${anno}-${String(mese).padStart(2, '0')}-01`;
  const a = mese === 12 ? `${anno + 1}-01-01` : `${anno}-${String(mese + 1).padStart(2, '0')}-01`;
  return [da, a];
}

/** Checkout "efficace": una prenotazione con 0 notti conta come 1 notte, nel mese del check-in. */
const coEff = (s: Soggiorno) => (s.checkout > s.checkin ? s.checkout : aggiungiGiorni(s.checkin, 1));

/** Notti totali del soggiorno (almeno 1). */
export function nottiTotali(s: Soggiorno): number {
  return nottiTra(s.checkin, coEff(s));
}

/** Notti del soggiorno che cadono nel periodo [da, a). */
export function nottiNelPeriodo(s: Soggiorno, da: string, a: string): number {
  const x = s.checkin > da ? s.checkin : da;
  const co = coEff(s);
  const y = co < a ? co : a;
  return Math.max(0, nottiTra(x, y));
}

/** Notti del soggiorno prima del giorno `d` (cumulative). */
function nottiFinoA(s: Soggiorno, d: string): number {
  const co = coEff(s);
  const x = d < s.checkin ? s.checkin : d > co ? co : d;
  return nottiTra(s.checkin, x);
}

/** La parte di `totale` che spetta al periodo [da, a), in proporzione alle notti; somma dei periodi consecutivi = totale. */
export function quotaProporzionale(totale: number, s: Soggiorno, da: string, a: string): number {
  const cent = Math.round(totale * 100);
  const N = nottiTotali(s);
  const fino = (d: string) => Math.round((cent * nottiFinoA(s, d)) / N);
  return (fino(a) - fino(da)) / 100;
}

/** La pulizia pesa tutta nel periodo che contiene il check-out. */
export function pulizieNelPeriodo(pulizia: number, s: Soggiorno, da: string, a: string): number {
  return s.checkout >= da && s.checkout < a ? pulizia : 0;
}

export type ImportiPrenotazione = {
  lordo: number; commissione: number; cedolare: number; feeGestione: number; costoPulizia: number; utile: number; nettoProprietario: number;
};

/** Gli importi di una prenotazione che spettano al periodo [da, a). */
export function importiNelPeriodo(s: Soggiorno, i: ImportiPrenotazione, da: string, a: string): ImportiPrenotazione {
  const q = (n: number) => quotaProporzionale(n, s, da, a);
  const pul = pulizieNelPeriodo(i.costoPulizia, s, da, a);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    lordo: q(i.lordo), commissione: q(i.commissione), cedolare: q(i.cedolare), feeGestione: q(i.feeGestione),
    costoPulizia: pul,
    utile: r2(q(i.utile + i.costoPulizia) - pul),
    nettoProprietario: r2(q(i.nettoProprietario + i.costoPulizia) - pul),
  };
}

/** True se il soggiorno ha qualcosa da dare al periodo: almeno una notte dentro, oppure il check-out dentro. */
export function toccaIlPeriodo(s: Soggiorno, da: string, a: string): boolean {
  return nottiNelPeriodo(s, da, a) > 0 || (s.checkout >= da && s.checkout < a);
}
