/** Letture per il resoconto annuale (punto 14): una sola query per anno; il calcolo sta in src/lib/resocontoAnnuale.ts (puro, testato). */
import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { getDb } from './index';
import { alloggi, immobili, prenotazioni } from './schema';
import { STATO_PENALE, importiPenale } from '../statiPrenotazione';
import { costruisciResoconto, type Resoconto, type RigaResoconto } from '../resocontoAnnuale';

export async function leggiResoconto(anno: number, immobiliAmmessi: string[] | 'tutti'): Promise<Resoconto> {
  const db = getDb();
  const ammessi = immobiliAmmessi === 'tutti' ? undefined : inArray(alloggi.immobile_id, immobiliAmmessi.length ? immobiliAmmessi : ['00000000-0000-0000-0000-000000000000']);
  const righe = await db.select({
    checkin: prenotazioni.checkin, checkout: prenotazioni.checkout, canale: prenotazioni.canale, alloggio: alloggi.nome,
    ospiti: prenotazioni.numero_ospiti, regime: prenotazioni.regime_prenotazione, stato: prenotazioni.stato, penaleImporto: prenotazioni.penale_importo, lordo: prenotazioni.lordo, netto: prenotazioni.netto_proprietario,
    commissione: prenotazioni.commissione, cedolare: prenotazioni.cedolare, pulizia: prenotazioni.costo_pulizia, gestione: prenotazioni.fee_gestione, immobile: immobili.nome, imposta: alloggi.imposta_soggiorno_importo, impostaMax: alloggi.imposta_soggiorno_max_notti,
  }).from(prenotazioni).innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .innerJoin(immobili, eq(immobili.id, alloggi.immobile_id))
    .where(and(inArray(prenotazioni.stato, ['Attiva', STATO_PENALE]), lte(prenotazioni.checkin, `${anno}-12-31`), gte(prenotazioni.checkout, `${anno}-01-01`), ammessi));
  const attivi = await db.select({ id: alloggi.id }).from(alloggi).where(and(eq(alloggi.attivo, true), ammessi));
  const rr: RigaResoconto[] = righe.map((r) => ({
    checkin: r.checkin, checkout: r.checkout, canale: r.canale, alloggio: r.alloggio, ospiti: r.ospiti, regime: r.regime, immobile: r.immobile, ...(r.stato === STATO_PENALE
      ? { penale: true, lordo: importiPenale(r.penaleImporto).lordo, netto: importiPenale(r.penaleImporto).nettoProprietario }
      : { lordo: Number(r.lordo), netto: Number(r.netto), commissione: Number(r.commissione), cedolare: Number(r.cedolare), pulizia: Number(r.pulizia), gestione: Number(r.gestione) }),
    impostaImporto: Number(r.imposta ?? 0), impostaMaxNotti: r.impostaMax ?? null,
  }));
  return costruisciResoconto(anno, rr, attivi.length);
}
