/**
 * Pacchetto A: letture per i link WhatsApp della mamma (sola lettura).
 * Contano solo le prenotazioni «Attiva» (escluse Cancellata, Cancellata con penale, No-show e
 * In attesa di conferma, cioè anche i segnaposto iCal), con ospite non di prova e alloggio attivo.
 */
import { and, eq, or } from 'drizzle-orm';
import { getDb } from './index';
import { alloggi, ospiti, prenotazioni } from './schema';
import type { PrenotazioneGiorno } from '../waMamma';

export async function prenotazioniDelGiorno(giorno: string): Promise<PrenotazioneGiorno[]> {
  const righe = await getDb()
    .select({ alloggioId: prenotazioni.alloggio_id, alloggio: alloggi.nome, checkin: prenotazioni.checkin, checkout: prenotazioni.checkout })
    .from(prenotazioni)
    .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
    .where(and(
      eq(prenotazioni.stato, 'Attiva'),
      eq(ospiti.di_prova, false),
      eq(alloggi.attivo, true),
      or(eq(prenotazioni.checkin, giorno), eq(prenotazioni.checkout, giorno)),
    ));
  return righe.map((r) => ({ alloggioId: r.alloggioId, alloggio: r.alloggio, checkin: String(r.checkin), checkout: String(r.checkout) }));
}

export async function alloggiAttivi(): Promise<{ id: string; nome: string }[]> {
  return getDb().select({ id: alloggi.id, nome: alloggi.nome }).from(alloggi).where(eq(alloggi.attivo, true));
}
