/**
 * Registro delle azioni e cestino (punto 5 delle richieste, 23/11/2026).
 *
 *  - registra(): una riga per ogni creazione/modifica/eliminazione/visualizzazione di un dato
 *    sensibile. NON deve mai far fallire l'operazione che registra (errori solo nel log).
 *    Mai dati degli ospiti nel dettaglio.
 *  - cestino: gli ospiti e i preventivi eliminati si conservano come fotografia della riga per
 *    30 giorni e si possono rimettere com'erano. Passato il termine restano non recuperabili
 *    e vengono tolti alla prima apertura del registro (svuotaCestinoScaduto).
 */
import { createHash } from 'crypto';
import { and, desc, eq, gt, isNull, lt, getTableColumns } from 'drizzle-orm';
import { getDb } from './index';
import { registroAzioni, cestino, ospiti, preventivi, spese, scadenze, prenotazioni } from './schema';

export const GIORNI_CESTINO = 30;

type Chi = { id: string; nome: string; ruolo: string } | null;

export async function registra(chi: Chi, azione: string, entita?: string | null, entitaId?: string | null, dettaglio?: string | null): Promise<void> {
  try {
    await getDb().insert(registroAzioni).values({
      utente_id: chi?.id ?? null, utente_nome: chi?.nome ?? null, ruolo: chi?.ruolo ?? null,
      azione, entita: entita ?? null, entita_id: entitaId ?? null, dettaglio: dettaglio ?? null,
    });
  } catch (e) {
    console.error('[registro] scrittura non riuscita (non bloccante):', e instanceof Error ? e.message : e);
  }
}

export async function leggiRegistro(limite = 200) {
  return getDb().select().from(registroAzioni).orderBy(desc(registroAzioni.quando)).limit(limite);
}

const TABELLE = { ospite: ospiti, preventivo: preventivi, spesa: spese, scadenza: scadenze, prenotazione: prenotazioni } as const;
export type TipoCestino = keyof typeof TABELLE;

/** Fotografa una riga prima di eliminarla. Se la fotografia non riesce l'eliminazione NON deve proseguire. */
export async function mettiNelCestino(tipo: TipoCestino, riga: { id: string }, etichetta: string, eliminatoDa?: string | null) {
  const scade = new Date(Date.now() + GIORNI_CESTINO * 864e5);
  await getDb().insert(cestino).values({
    tipo, entita_id: riga.id, etichetta, dati: JSON.parse(JSON.stringify(riga)), eliminato_da: eliminatoDa ?? null, scade_il: scade,
  });
}

export async function leggiCestino() {
  return getDb().select({
    id: cestino.id, tipo: cestino.tipo, etichetta: cestino.etichetta, eliminatoIl: cestino.eliminato_il, scadeIl: cestino.scade_il,
  }).from(cestino).where(and(isNull(cestino.ripristinato_il), gt(cestino.scade_il, new Date()))).orderBy(desc(cestino.eliminato_il));
}

export async function svuotaCestinoScaduto() {
  try { await getDb().delete(cestino).where(lt(cestino.scade_il, new Date())); }
  catch (e) { console.error('[cestino] pulizia scaduti non riuscita (non bloccante):', e instanceof Error ? e.message : e); }
}

/** Rimette la riga com'era (stesso id). Fallisce con un messaggio chiaro se esiste già o è scaduta. */
export async function ripristinaDalCestino(id: string) {
  const db = getDb();
  const [v] = await db.select().from(cestino).where(eq(cestino.id, id));
  if (!v) throw new Error('Elemento non trovato nel cestino');
  if (v.ripristinato_il) throw new Error('Già ripristinato');
  if (v.scade_il.getTime() < Date.now()) throw new Error('Il cestino conserva gli elementi 30 giorni: questo è scaduto');
  const tabella = TABELLE[v.tipo as TipoCestino];
  if (!tabella) throw new Error(`Tipo non ripristinabile: ${v.tipo}`);
  // JSON ha reso stringhe le date: dove la colonna è un timestamp si rifà un Date.
  const colonne = getTableColumns(tabella) as Record<string, { dataType: string }>;
  const riga: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v.dati as Record<string, unknown>)) {
    riga[k] = typeof val === 'string' && colonne[k]?.dataType === 'date' ? new Date(val) : val;
  }
  await db.insert(tabella).values(riga as never);
  await db.update(cestino).set({ ripristinato_il: new Date() }).where(eq(cestino.id, id));
  return { tipo: v.tipo, etichetta: v.etichetta };
}

// ─────────────────────────────────────────────────────────────────────────────
// Tetto dei link WhatsApp per le pulizie (Pacchetto A, punto D, 11/12/2026).
// Massimo TETTO_LINK_PULIZIE situazioni distinte per giorno DELLA SITUAZIONE (non del giorno in cui
// si genera il link). Una situazione già registrata si può rigenerare senza consumare il tetto.
//
// neon-http non ha transazioni interattive (db.transaction lancia un errore): si usa una
// transazione non interattiva del client Neon, cioè più istruzioni in un'unica richiesta.
//  1. lock consultivo sul giorno: le richieste contemporanee dello stesso giorno si mettono in fila;
//  2. inserimento solo se la chiave non c'è e le righe del giorno sono meno del tetto. È
//     un'istruzione separata dal lock: in READ COMMITTED vede ciò che le richieste precedenti
//     hanno già confermato (nella stessa istruzione del lock leggerebbe la situazione di prima);
//  3. controllo se la chiave esiste, per distinguere «già registrata» da «tetto raggiunto».
// Tutte le scritture con questa azione DEVONO passare di qui: la tabella non ha vincoli di unicità.
// ─────────────────────────────────────────────────────────────────────────────

export const TETTO_LINK_PULIZIE = 20;
export const AZIONE_LINK_PULIZIE = 'wa_link_pulizie';

export type EsitoLinkPulizie = 'nuova' | 'gia_registrata' | 'tetto_raggiunto';

export const TIPI_SITUAZIONE_PULIZIE = ['cambio', 'carico', 'manuale'] as const;
export type TipoSituazionePulizie = (typeof TIPI_SITUAZIONE_PULIZIE)[number];

export type AlloggioSituazione = { id: string; nome: string };

/** Ordine fisso per la chiave: per id, poi per nome (byte per byte, senza dipendere dalla lingua). */
const ordinaPerId = (x: AlloggioSituazione[]) =>
  [...x].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.nome < b.nome ? -1 : a.nome > b.nome ? 1 : 0));

function validaAlloggi(x: AlloggioSituazione[], ammessaVuota: boolean): void {
  if (!Array.isArray(x) || (!ammessaVuota && x.length === 0)) throw new Error('Nessun alloggio');
  for (const a of x) {
    if (!a || typeof a.id !== 'string' || !/^[0-9a-zA-Z-]+$/.test(a.id)) throw new Error('Alloggio non valido');
    if (typeof a.nome !== 'string' || !a.nome.trim() || a.nome.length > 200) throw new Error('Nome alloggio non valido');
  }
}

/**
 * Chiave «AAAA-MM-GG|tipo|impronta»: l'impronta (SHA-256) copre TUTTI i dati che finiscono nel token
 * e nel messaggio — alloggi coinvolti e alloggi prioritari, ciascuno con id e nome esatto — in ordine
 * fisso. Così: stessa situazione → stessa chiave → stesso link; cambia un alloggio prioritario o un
 * nome → chiave nuova, link nuovo, un posto in più nel tetto. Il prefisso del giorno resta quello
 * usato dal conteggio giornaliero e dal lock.
 */
export function chiaveSituazionePulizie(giorno: string, tipo: string, alloggi: AlloggioSituazione[], priorita: AlloggioSituazione[] = []): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(giorno)) throw new Error(`Giorno non valido: ${giorno}`);
  if (!(TIPI_SITUAZIONE_PULIZIE as readonly string[]).includes(tipo)) throw new Error(`Tipo di situazione non valido: ${tipo}`);
  validaAlloggi(alloggi, false);
  validaAlloggi(priorita, true);
  const canonico = JSON.stringify({
    a: ordinaPerId(alloggi).map((x) => [x.id, x.nome]),
    p: ordinaPerId(priorita).map((x) => [x.id, x.nome]),
  });
  return `${giorno}|${tipo}|${createHash('sha256').update(canonico, 'utf8').digest('hex')}`;
}

/** Registra la situazione se c'è posto. Non inghiotte gli errori: se fallisce, il link non va generato. */
export async function prenotaLinkPulizie(giorno: string, tipo: string, alloggi: AlloggioSituazione[], priorita: AlloggioSituazione[] = [], tetto = TETTO_LINK_PULIZIE): Promise<EsitoLinkPulizie> {
  const chiave = chiaveSituazionePulizie(giorno, tipo, alloggi, priorita);
  const prefisso = `${giorno}|%`;
  const sql = getDb().$client;
  const [, inserite, esiste] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext(${AZIONE_LINK_PULIZIE}), hashtext(${giorno}))`,
    sql`INSERT INTO registro_azioni (azione, entita, entita_id)
        SELECT ${AZIONE_LINK_PULIZIE}, 'situazione', ${chiave}
        WHERE NOT EXISTS (SELECT 1 FROM registro_azioni WHERE azione = ${AZIONE_LINK_PULIZIE} AND entita_id = ${chiave})
          AND (SELECT count(*) FROM registro_azioni WHERE azione = ${AZIONE_LINK_PULIZIE} AND entita_id LIKE ${prefisso}) < ${tetto}
        RETURNING id`,
    sql`SELECT EXISTS (SELECT 1 FROM registro_azioni WHERE azione = ${AZIONE_LINK_PULIZIE} AND entita_id = ${chiave}) AS c`,
  ]) as unknown as [unknown, Array<{ id: string }>, Array<{ c: boolean }>];
  if (inserite.length > 0) return 'nuova';
  return esiste[0]?.c ? 'gia_registrata' : 'tetto_raggiunto';
}
