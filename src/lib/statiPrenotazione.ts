// Stati di una prenotazione che non occupa le date e non porta incassi. Modulo puro: lo usano server e interfaccia.
export const STATI_NON_BLOCCANTI = ['Cancellata', 'Cancellata con penale', 'No-show'] as const;
export const nonAttiva = (stato: string) => (STATI_NON_BLOCCANTI as readonly string[]).includes(stato);

/** La cancellata con penale non è un soggiorno (niente notti, tassa, conteggio), ma la penale è un incasso. */
export const STATO_PENALE = 'Cancellata con penale';
/** Importi di una riga con penale: tutta incasso, senza commissioni, cedolare, pulizia o gestione (come nell'export per il commercialista). */
export function importiPenale(penale: number | string | null | undefined) {
  const n = Number(penale ?? 0) || 0;
  return { lordo: n, commissione: 0, cedolare: 0, costoPulizia: 0, feeGestione: 0, utile: n, nettoProprietario: n };
}
