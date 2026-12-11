// Pacchetto B (11/12/2026): motore regole a fasi, stati d'invio e conferma sul DATABASE (scritture vere).
// Gira SOLO su un database di prova (branch Neon), mai su quello di .env.local:
//   RUN_DB_TESTS=1 npx vitest run tests/pacchetto-b.db.test.ts
// Richiede la migrazione 0015 applicata sul branch. Usa date del 2099, dati finti, e alla fine cancella le proprie righe.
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

describe.skipIf(!richiesto || !motivoBlocco)('pacchetto B (database): isolamento', () => {
  it('bloccato prima di toccare qualsiasi database', () => { throw new Error(motivoBlocco); });
});

describe.skipIf(!richiesto || !!motivoBlocco)('pacchetto B (database di prova)', { timeout: 30_000 }, () => {
  const sql = neon(urlProva || 'postgresql://utente:finta@host.invalid/prova');
  type R = typeof import('../src/lib/db/regole');
  type M = typeof import('../src/lib/db/messaggiOspite');
  let regole: R; let msg: M;
  const id: Record<string, string> = {};
  const modelliCreati: string[] = [];
  const ADESSO = new Date('2099-03-01T09:00:00Z');
  const DOPO_ISTRUZIONI = new Date('2099-03-19T12:00:00Z'); // istruzioni pronte il 19/03 alle 10:00 (Roma)

  const attivita = async () => (await sql.query(
    `select a.id, r.fase, a.stato, a.checkin::text as checkin, a.scadenza, a.whatsapp_aperto_il, a.preparata_il, a.testo
       from attivita_pianificate a join regole_automazione r on r.id = a.regola_id
      where a.prenotazione_id = $1 order by r.fase`, [id.pren])) as Array<{ id: string; fase: string; stato: string; checkin: string; scadenza: Date; whatsapp_aperto_il: Date | null; preparata_il: Date | null; testo: string }>;
  const perFase = async (f: string) => (await attivita()).filter((a) => a.fase === f);

  beforeAll(async () => {
    // il codice del gestionale legge DATABASE_URL: in questo processo punta al branch di prova
    process.env.DATABASE_URL = urlProva;
    regole = await import('../src/lib/db/regole');
    msg = await import('../src/lib/db/messaggiOspite');
    const [col] = await sql.query(`select count(*)::int as n from information_schema.columns where table_name = 'regole_automazione' and column_name = 'fase'`);
    if (col.n !== 1) throw new Error('Migrazione 0015 non applicata sul branch di prova');
    const [pr] = await sql.query(`insert into proprietari (nome) values ('Proprietario Prova PB') returning id`);
    const [im] = await sql.query(`insert into immobili (proprietario_id, nome, indirizzo, comune, provincia) values ($1, 'Immobile Prova PB', 'Via Prova 1', 'Città Finta', 'XX') returning id`, [pr.id]);
    const [al] = await sql.query(
      `insert into alloggi (immobile_id, nome, ha_self_checkin, istruzioni_accesso, link_recensione, wifi_ssid, wifi_password)
       values ($1, 'Alloggio Prova PB', true, 'Cassetta di prova (codice finto)', 'https://esempio.test/recensione', 'ReteFinta', 'password-finta') returning id`, [im.id]);
    const [os] = await sql.query(`insert into ospiti (nome, cognome, telefono, di_prova) values ('Ospite', 'ProvaPB', '+39 300 0000000', true) returning id`);
    const [pn] = await sql.query(
      `insert into prenotazioni (alloggio_id, ospite_id, checkin, checkout, canale, lordo, numero_ospiti, stato, confermata_il)
       values ($1, $2, '2099-03-20', '2099-03-23', 'Diretto', 300, 2, 'Attiva', '2099-02-01T10:00:00Z') returning id`, [al.id, os.id]);
    Object.assign(id, { pr: pr.id, im: im.id, al: al.id, os: os.id, pren: pn.id });
    // modelli predefiniti installati DISATTIVATI; nel branch si attivano solo quelli con fase
    modelliCreati.push(...(await regole.installaModelliPredefiniti()).create); // solo questi si cancellano alla fine
    const att = await sql.query(`select count(*)::int as n from regole_automazione where fase is not null and attiva`);
    expect(att[0].n).toBe(0);
    await sql.query(`update regole_automazione set attiva = true where fase is not null`);
  });

  afterAll(async () => {
    if (!id.pren) return;
    await sql.query(`delete from attivita_pianificate where prenotazione_id = $1`, [id.pren]);
    await sql.query(`delete from regole_automazione where fase is not null or nome = any($1)`, [modelliCreati]);
    if (id.prev) await sql.query(`delete from preventivi where id = $1`, [id.prev]);
    await sql.query(`delete from prenotazioni where id = $1`, [id.pren]);
    await sql.query(`delete from ospiti where id = $1`, [id.os]);
    await sql.query(`delete from alloggi where id = $1`, [id.al]);
    await sql.query(`delete from immobili where id = $1`, [id.im]);
    await sql.query(`delete from proprietari where id = $1`, [id.pr]);
  });

  it('riconcilia crea una attività per fase (self check-in, 3 notti) ed è idempotente', async () => {
    await regole.riconcilia(ADESSO);
    const a = await attivita();
    expect(a.map((x) => x.fase)).toEqual(['durante', 'istruzioni', 'promemoria', 'recensione', 'ringraziamento']);
    expect(a.every((x) => x.stato === 'Da fare')).toBe(true);
    expect(a.every((x) => x.preparata_il === null)).toBe(true); // nessuna è ancora al suo momento: "Da preparare"
    expect((await perFase('istruzioni'))[0].testo).toContain('Cassetta di prova (codice finto)');
    const r2 = await regole.riconcilia(ADESSO);
    expect(r2).toEqual({ scritte: 0, annullate: 0 });
    expect(await attivita()).toHaveLength(5);
  });

  it('WhatsApp aperto non è inviato; la riconciliazione non lo tocca; poi conferma esplicita', async () => {
    const [ist] = await perFase('istruzioni');
    // controllo lato server: prima del momento previsto il messaggio non è pronto
    await expect(regole.segnaAttivita(ist.id, 'WhatsApp aperto', ADESSO)).rejects.toThrow(/non è ancora pronto/);
    // al momento previsto la riconciliazione lo segna preparato (ora di preparazione = scadenza)
    await regole.riconcilia(DOPO_ISTRUZIONI);
    expect((await perFase('istruzioni'))[0].preparata_il).not.toBeNull();
    await regole.segnaAttivita(ist.id, 'WhatsApp aperto', DOPO_ISTRUZIONI);
    let [dopo] = await perFase('istruzioni');
    expect(dopo.stato).toBe('WhatsApp aperto');
    expect(dopo.whatsapp_aperto_il).not.toBeNull();
    await regole.riconcilia(ADESSO);
    [dopo] = await perFase('istruzioni');
    expect(dopo.stato).toBe('WhatsApp aperto');
    await regole.segnaAttivita(ist.id, 'Fatta');
    [dopo] = await perFase('istruzioni');
    expect(dopo.stato).toBe('Fatta');
    // già inviato: aprire di nuovo WhatsApp non si registra
    await expect(regole.segnaAttivita(ist.id, 'WhatsApp aperto', DOPO_ISTRUZIONI)).rejects.toThrow(/già segnato come inviato/);
  });

  it('cambio date: le fasi aperte si spostano, quella inviata resta e non si rimanda', async () => {
    await sql.query(`update prenotazioni set checkin = '2099-03-25', checkout = '2099-03-26' where id = $1`, [id.pren]);
    await regole.riconcilia(ADESSO);
    const a = await attivita();
    const ist = a.filter((x) => x.fase === 'istruzioni');
    expect(ist).toHaveLength(1);
    expect(ist[0]).toMatchObject({ stato: 'Fatta', checkin: '2099-03-20' });
    expect(a.find((x) => x.fase === 'promemoria')).toMatchObject({ stato: 'Da fare', checkin: '2099-03-25' });
    expect(a.find((x) => x.fase === 'durante')!.stato).toBe('Annullata'); // ora è 1 notte
  });

  it('conferma: testo dal modulo unico, WhatsApp aperto ≠ inviato, poi inviato su conferma', async () => {
    // inserita a mano senza preparazione: la sola lettura non scrive e la mostra "Da preparare"
    const letta = await msg.preparaConferma(id.pren, 'https://gestionale.test', ADESSO, true);
    expect(letta.stato).toBe('Da preparare');
    await expect(msg.segnaConferma(id.pren, 'whatsapp-aperto')).rejects.toThrow();
    // preparata "nel passato" rispetto all'orologio vero, con cui si registrano apertura e invio
    const p = await msg.preparaConferma(id.pren, 'https://gestionale.test', new Date('2026-01-01T09:00:00Z'));
    expect(p.stato).toBe('Preparato');
    expect(p.preparataIl).not.toBeNull();
    expect((await msg.confermeDaInviare(ADESSO)).map((c) => c.prenotazioneId)).toContain(id.pren);
    expect(p.cancellazione).toBe('gratuita');
    expect(p.testo).toContain('La tua prenotazione a Alloggio Prova PB è confermata');
    expect(p.linkWhatsapp).toMatch(/^https:\/\/wa\.me\//);
    await msg.segnaConferma(id.pren, 'whatsapp-aperto');
    expect((await msg.preparaConferma(id.pren, 'https://gestionale.test', ADESSO)).stato).toBe('WhatsApp aperto');
    await msg.segnaConferma(id.pren, 'inviato');
    expect((await msg.preparaConferma(id.pren, 'https://gestionale.test', ADESSO)).stato).toBe('Inviato');
    await expect(msg.segnaConferma(id.pren, 'inviato')).rejects.toThrow(); // niente doppio invio
    expect((await msg.confermeDaInviare(ADESSO)).map((c) => c.prenotazioneId)).not.toContain(id.pren);
  });

  it('preventivo: testo unico, ora di preparazione, WhatsApp aperto ≠ inviato', async () => {
    const [pv] = await sql.query(
      `insert into preventivi (codice, ospite_id, alloggio_id, checkin, checkout, numero_ospiti, totale_pieno, sconto, totale, valido_ore)
       values ('PR-PROVA-PB', $1, $2, '2099-04-10', '2099-04-12', 2, 220, 20, 200, 24) returning id`, [id.os, id.al]);
    id.prev = pv.id;
    const p = await msg.preparaPreventivo(pv.id, 'https://gestionale.test', ADESSO);
    expect(p.stato).toBe('Preparato');
    expect(p.preparatoIl).not.toBeNull();
    expect(p.testo).toContain('*Alloggio Prova PB*');
    expect(p.testo).toContain('(sconto −20,00');
    expect(p.testo).toContain(`https://gestionale.test/p/${pv.id}`);
    expect(p.linkWhatsapp).toMatch(/^https:\/\/wa\.me\//);
    const prima = p.preparatoIl;
    expect((await msg.preparaPreventivo(pv.id, 'https://gestionale.test', new Date('2099-03-02T09:00:00Z'))).preparatoIl).toBe(prima); // non si riscrive
    await msg.segnaPreventivoWhatsappAperto(pv.id);
    expect((await msg.preparaPreventivo(pv.id, 'https://gestionale.test', ADESSO)).stato).toBe('WhatsApp aperto');
  });

  it('cancellazione: le attività aperte si annullano, quelle inviate restano', async () => {
    await sql.query(`update prenotazioni set stato = 'Cancellata' where id = $1`, [id.pren]);
    await regole.riconcilia(ADESSO);
    const a = await attivita();
    expect(a.filter((x) => x.stato !== 'Annullata').map((x) => `${x.fase} ${x.stato}`)).toEqual(['istruzioni Fatta']);
    expect((await msg.preparaConferma(id.pren, 'https://gestionale.test', ADESSO)).testo).toBeNull();
  });
});
