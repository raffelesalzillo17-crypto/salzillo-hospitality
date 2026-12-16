// Prova «Elimina» di una prenotazione cancellata e il ripristino dal cestino, sul database VERO con dati FINTI (2099).
// Foglio Google sostituito da funzioni vuote. Toglie solo le righe sue.
// Si esegue solo con:  RUN_DB_TESTS=1 npx vitest run tests/elimina-prenotazione.db.test.ts
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';

vi.mock('../src/lib/db/syncFoglio', async (importOriginal) => {
  const m = await importOriginal<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'function' ? async () => undefined : v]));
});

function urlDb(): string | null {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const t = fs.readFileSync(path.resolve(__dirname, '../.env.local'), 'utf8');
    return t.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='))?.slice(13).replace(/^"|"$/g, '') ?? null;
  } catch { return null; }
}
const url = urlDb();
const attivo = process.env.RUN_DB_TESTS === '1' && !!url;
if (url) process.env.DATABASE_URL = url;

describe.skipIf(!attivo)('elimina prenotazione (database reale, dati finti)', () => {
  it('rifiuta l\'attiva e quella con pagamenti; elimina la cancellata e la ripristina', async () => {
    const { getDb } = await import('../src/lib/db');
    const { alloggi, cestino, documenti, immobili, ospiti, pagamenti, prenotazioni } = await import('../src/lib/db/schema');
    const { eliminaPrenotazione } = await import('../src/lib/db/mutations');
    const { ripristinaDalCestino } = await import('../src/lib/db/registro');
    const db = getDb();
    let alId = ''; let ospId = ''; let prenId = ''; let docId = '';
    const leggi = () => db.select().from(prenotazioni).where(eq(prenotazioni.id, prenId));
    try {
      const [imm] = await db.select({ id: immobili.id }).from(immobili).limit(1);
      const [al] = await db.insert(alloggi).values({ immobile_id: imm.id, nome: 'FintoAlloggioElimina' }).returning(); alId = al.id;
      const [o] = await db.insert(ospiti).values({ nome: 'Prova', cognome: 'FintoElimina' }).returning(); ospId = o.id;
      const [b] = await db.insert(prenotazioni).values({ alloggio_id: alId, ospite_id: ospId, checkin: '2099-07-10', checkout: '2099-07-12', canale: 'Diretto', lordo: '300', numero_ospiti: 2 }).returning(); prenId = b.id;

      await expect(eliminaPrenotazione(prenId)).rejects.toThrow('cancellata');
      await db.update(prenotazioni).set({ stato: 'Cancellata' }).where(eq(prenotazioni.id, prenId));
      const [pag] = await db.insert(pagamenti).values({ prenotazione_id: prenId, tipo: 'Caparra', importo: '50', metodo: 'Contanti', data: '2099-07-01' }).returning();
      await expect(eliminaPrenotazione(prenId)).rejects.toThrow('pagamenti');
      await db.delete(pagamenti).where(eq(pagamenti.id, pag.id));

      // un PDF generato dal gestionale non blocca: si scollega
      const [conf] = await db.insert(documenti).values({ tipo: 'Conferma prenotazione', nome: 'FintoConfermaElimina', prenotazione_id: prenId }).returning(); docId = conf.id;
      await eliminaPrenotazione(prenId);
      expect((await db.select().from(documenti).where(eq(documenti.id, docId)))[0].prenotazione_id).toBeNull();
      expect((await leggi()).length).toBe(0);
      const [voce] = await db.select().from(cestino).where(eq(cestino.entita_id, prenId));
      expect(voce.tipo).toBe('prenotazione');
      await ripristinaDalCestino(voce.id);
      expect((await leggi())[0]).toMatchObject({ stato: 'Cancellata', checkin: '2099-07-10', lordo: '300.00' });
    } finally {
      if (docId) await db.delete(documenti).where(eq(documenti.id, docId));
      if (prenId) {
        await db.delete(pagamenti).where(eq(pagamenti.prenotazione_id, prenId));
        await db.delete(prenotazioni).where(eq(prenotazioni.id, prenId));
        await db.delete(cestino).where(eq(cestino.entita_id, prenId));
      }
      if (ospId) await db.delete(ospiti).where(eq(ospiti.id, ospId));
      if (alId) await db.delete(alloggi).where(eq(alloggi.id, alId));
    }
  }, 60000);
});
