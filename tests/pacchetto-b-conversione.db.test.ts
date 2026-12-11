// Pacchetto B — conversione di "Link ospite il giorno prima dell'arrivo" sul DATABASE (scritture vere).
// Gira SOLO su un database di prova (branch Neon), mai su quello di .env.local:
//   RUN_DB_TESTS=1 npx vitest run tests/pacchetto-b-conversione.db.test.ts
// Richiede la migrazione 0015 sul branch. Date del 2099, dati finti; alla fine cancella le proprie righe.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { neon } from '@neondatabase/serverless';
import fs from 'node:fs';
import path from 'node:path';
import { leggiEnv, endpointProduzione, scegliUrlProva } from './aiuti/dbProva';

function leggiFile(nome: string): Record<string, string> {
  try { return leggiEnv(fs.readFileSync(path.resolve(__dirname, '..', nome), 'utf8')); } catch { return {}; }
}

const richiesto = process.env.RUN_DB_TESTS === '1';
let urlProva = '';
let motivoBlocco = '';
if (richiesto) {
  try {
    const epProd = endpointProduzione(leggiFile('.env.local'), process.env.DATABASE_URL);
    urlProva = scegliUrlProva(process.env.DATABASE_URL_PROVA || leggiFile('.env.prova').DATABASE_URL_PROVA || '', epProd);
  } catch (e) {
    motivoBlocco = e instanceof Error ? e.message : 'test bloccato';
  }
}

describe.skipIf(!richiesto || !motivoBlocco)('conversione Link ospite (database): isolamento', () => {
  it('bloccato prima di toccare qualsiasi database', () => { throw new Error(motivoBlocco); });
});

describe.skipIf(!richiesto || !!motivoBlocco)('conversione Link ospite (database di prova)', { timeout: 30_000 }, () => {
  const sql = neon(urlProva || 'postgresql://utente:finta@host.invalid/prova');
  let regole: typeof import('../src/lib/db/regole');
  const id: Record<string, string> = {};
  const modelliCreati: string[] = [];
  const ADESSO = new Date('2099-04-01T12:00:00Z');

  const righe = async () => (await sql.query(
    `select a.id, a.regola_id, a.prenotazione_id, a.stato, a.testo from attivita_pianificate a where a.alloggio_id = $1 order by a.checkin`, [id.al],
  )) as Array<{ id: string; regola_id: string; prenotazione_id: string | null; stato: string; testo: string }>;

  beforeAll(async () => {
    process.env.DATABASE_URL = urlProva;
    regole = await import('../src/lib/db/regole');
    const [pr] = await sql.query(`insert into proprietari (nome) values ('Proprietario Prova CV') returning id`);
    const [im] = await sql.query(`insert into immobili (proprietario_id, nome, indirizzo, comune, provincia) values ($1, 'Immobile Prova CV', 'Via Prova 3', 'Città Finta', 'XX') returning id`, [pr.id]);
    // senza istruzioni di accesso, per provare che la conversione di una regola attiva si rifiuta
    const [al] = await sql.query(`insert into alloggi (immobile_id, nome, ha_self_checkin) values ($1, 'Alloggio Prova CV', true) returning id`, [im.id]);
    const [os] = await sql.query(`insert into ospiti (nome, cognome, telefono, di_prova) values ('Ospite', 'ProvaCV', '+39 300 0000000', true) returning id`);
    const ins = (ci: string, co: string) => sql.query(
      `insert into prenotazioni (alloggio_id, ospite_id, checkin, checkout, canale, lordo, stato, confermata_il) values ($1,$2,$3,$4,'Diretto',100,'Attiva','2099-03-01T10:00:00Z') returning id`,
      [al.id, os.id, ci, co]);
    const [p1] = await ins('2099-04-02', '2099-04-04'); // domani: il vecchio messaggio è già stato inviato
    const [p2] = await ins('2099-04-10', '2099-04-12'); // più avanti: attività ancora aperta
    // la vecchia regola, come in produzione: classica, attiva, messaggio all'ospite il giorno prima del check-in
    const [lo] = await sql.query(
      `insert into regole_automazione (nome, attiva, evento, offset_giorni, ora, azione, modello) values ('Link ospite il giorno prima dell''arrivo', true, 'Check-in', -1, '10:00', 'Messaggio ospite', 'Ciao {nome}, ecco le informazioni per {alloggio}.') returning id`);
    Object.assign(id, { pr: pr.id, im: im.id, al: al.id, os: os.id, p1: p1.id, p2: p2.id, lo: lo.id });
    await regole.riconcilia(new Date('2099-04-01T08:00:00Z'));
    const r = await righe();
    expect(r).toHaveLength(2);
    // il primo messaggio risulta inviato; simuliamo anche una riga vecchia senza prenotazione collegata
    await sql.query(`update attivita_pianificate set stato = 'Fatta', fatta_il = now(), prenotazione_id = null where prenotazione_id = $1`, [p1.id]);
  });

  afterAll(async () => {
    if (!id.al) return;
    await sql.query(`delete from attivita_pianificate where alloggio_id = $1`, [id.al]);
    await sql.query(`delete from regole_automazione where id = $1 or fase is not null or nome = any($2)`, [id.lo, modelliCreati]);
    await sql.query(`delete from prenotazioni where alloggio_id = $1`, [id.al]);
    await sql.query(`delete from ospiti where id = $1`, [id.os]);
    await sql.query(`delete from alloggi where id = $1`, [id.al]);
    await sql.query(`delete from immobili where id = $1`, [id.im]);
    await sql.query(`delete from proprietari where id = $1`, [id.pr]);
  });

  it('"Installa modelli" non crea una seconda regola istruzioni accanto a quella vecchia', async () => {
    const r = await regole.installaModelliPredefiniti();
    modelliCreati.push(...r.create);
    expect(r.create.some((n) => /istruzioni/i.test(n))).toBe(false);
    const [n] = await sql.query(`select count(*)::int as n from regole_automazione where fase = 'istruzioni'`);
    expect(n.n).toBe(0);
  });

  it('una nuova regola che rifà lo stesso messaggio non si può creare né attivare', async () => {
    await expect(regole.creaRegola({ nome: 'Doppione', evento: 'Check-in', offsetGiorni: -1, azione: 'Messaggio ospite', modello: 'Ciao {nome}' }))
      .rejects.toThrow(/Link ospite/);
    // una regola classica esistente (il sollecito caparra installato sopra) trasformata nello stesso messaggio
    const [caparra] = await sql.query(`select id from regole_automazione where fase is null and nome like 'Caparra%'`);
    await expect(regole.aggiornaRegola(caparra.id, { evento: 'Check-in', offsetGiorni: -1, attiva: true })).rejects.toThrow(/Link ospite/);
    const [c] = await sql.query(`select attiva, evento from regole_automazione where id = $1`, [caparra.id]);
    expect(c).toMatchObject({ attiva: false, evento: 'Conferma prenotazione' });
  });

  it('regola attiva e dati alloggio mancanti: la conversione si rifiuta e non cambia nulla', async () => {
    await expect(regole.convertiRegolaInFase('istruzioni')).rejects.toThrow(/Alloggio Prova CV \(istruzioni di accesso\)/);
    const [r] = await sql.query(`select fase from regole_automazione where id = $1`, [id.lo]);
    expect(r.fase).toBeNull();
  });

  it('conversione: stesso identificativo, inviata resta inviata, aperta aggiornata nella stessa riga', async () => {
    await sql.query(`update alloggi set istruzioni_accesso = 'Cassetta di prova (codice finto)' where id = $1`, [id.al]);
    const prima = await righe();
    const esito = await regole.convertiRegolaInFase('istruzioni');
    expect(esito.regola.id).toBe(id.lo);
    expect(esito.attiva).toBe(true);
    await regole.riconcilia(ADESSO);
    const dopo = await righe();
    expect(dopo.map((r) => r.id).sort()).toEqual(prima.map((r) => r.id).sort()); // nessuna riga nuova
    expect(dopo.every((r) => r.regola_id === id.lo)).toBe(true);
    const inviata = dopo.find((r) => r.stato === 'Fatta')!;
    expect(inviata.testo).toBe(prima.find((r) => r.stato === 'Fatta')!.testo); // non riscritta
    const aperta = dopo.find((r) => r.stato !== 'Fatta')!;
    expect(aperta.stato).toBe('Da fare');
    expect(aperta.testo).toContain('Ecco le istruzioni per il check-in a Alloggio Prova CV');
    expect(aperta.testo).toContain('Cassetta di prova (codice finto)');
    expect(await regole.riconcilia(ADESSO)).toEqual({ scritte: 0, annullate: 0 });
  });

  it('dopo la conversione il gestionale vede la fase istruzioni gestita dal motore; il registro conserva il testo di prima', async () => {
    expect(await regole.fasiGestiteDalMotore()).toContain('istruzioni');
    const [log] = await sql.query(`select dettaglio from registro_azioni where azione = 'converti-regola-in-fase' and entita_id = $1 order by quando desc limit 1`, [id.lo]);
    expect(JSON.parse(log.dettaglio).prima.modello).toBe('Ciao {nome}, ecco le informazioni per {alloggio}.');
    await sql.query(`delete from registro_azioni where azione = 'converti-regola-in-fase' and entita_id = $1`, [id.lo]);
    await expect(regole.convertiRegolaInFase('istruzioni')).rejects.toThrow(/già gestita/);
  });
});
