// Stati di una prenotazione che non occupa le date e non porta incassi. Modulo puro: lo usano server e interfaccia.
export const STATI_NON_BLOCCANTI = ['Cancellata', 'Cancellata con penale', 'No-show'] as const;
export const nonAttiva = (stato: string) => (STATI_NON_BLOCCANTI as readonly string[]).includes(stato);
