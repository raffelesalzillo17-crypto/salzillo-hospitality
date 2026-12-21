/** Letture per il cruscotto del proprietario (Fase 1): solo SELECT, il calcolo sta in src/lib/cruscotto.ts (puro, testato). */
import { and, eq, gte, inArray, lt } from 'drizzle-orm';
import { getDb } from './index';
import { alloggi, blocchiCalendario, prenotazioni, spese } from './schema';
import { costruisciCruscotto, type BloccoCruscotto, type Cruscotto, type RigaCruscotto, type SpesaCruscotto } from '../cruscotto';
import { dataRoma } from '../tempoRoma';

export async function leggiCruscotto(anno: number, oggi: string, immobiliAmmessi: string[] | 'tutti', meseScelto?: number): Promise<Cruscotto> {
  const db = getDb();
  const nessuno = ['00000000-0000-0000-0000-000000000000'];
  const ammessi = immobiliAmmessi === 'tutti' ? undefined : inArray(alloggi.immobile_id, immobiliAmmessi.length ? immobiliAmmessi : nessuno);
  const da = `${anno}-01-01`;

  const righeDb = await db.select({
    checkin: prenotazioni.checkin, checkout: prenotazioni.checkout, alloggio: alloggi.nome, canale: prenotazioni.canale, stato: prenotazioni.stato,
    lordo: prenotazioni.lordo, netto: prenotazioni.netto_proprietario, pulizia: prenotazioni.costo_pulizia, penale: prenotazioni.penale_importo,
    confermataIl: prenotazioni.confermata_il, creatoIl: prenotazioni.creato_il,
  }).from(prenotazioni).innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
    .where(and(gte(prenotazioni.checkout, da), ammessi));
  const righe: RigaCruscotto[] = righeDb.map((r) => ({
    checkin: r.checkin, checkout: r.checkout, alloggio: r.alloggio, canale: r.canale, stato: r.stato,
    lordo: Number(r.lordo), netto: Number(r.netto), pulizia: Number(r.pulizia), penale: Number(r.penale ?? 0),
    creataIl: dataRoma(r.confermataIl ?? r.creatoIl),
  }));

  const blocchiDb = await db.select({ checkin: blocchiCalendario.checkin, checkout: blocchiCalendario.checkout })
    .from(blocchiCalendario).innerJoin(alloggi, eq(alloggi.id, blocchiCalendario.alloggio_id))
    .where(and(eq(alloggi.attivo, true), gte(blocchiCalendario.checkout, da), ammessi));
  const blocchi: BloccoCruscotto[] = blocchiDb;

  const attivi = await db.select({ id: alloggi.id }).from(alloggi).where(and(eq(alloggi.attivo, true), ammessi));

  // Spese dell'anno: tutte (titolare) oppure solo quelle degli immobili ammessi.
  const speseDb = await db.select({ data: spese.data, importo: spese.importo }).from(spese)
    .where(and(gte(spese.data, da), lt(spese.data, `${anno + 1}-01-01`),
      immobiliAmmessi === 'tutti' ? undefined : inArray(spese.immobile_id, immobiliAmmessi.length ? immobiliAmmessi : nessuno)));
  const speseRighe: SpesaCruscotto[] = speseDb.map((x) => ({ data: x.data, importo: Number(x.importo) }));

  return costruisciCruscotto({ anno, oggi, righe, blocchi, alloggiAttivi: attivi.length, spese: speseRighe, meseScelto });
}
