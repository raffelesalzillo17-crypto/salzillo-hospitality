// Prova il tetto dei link WhatsApp per le pulizie (Pacchetto A, punto D) con richieste CONTEMPORANEE.
// Le righe vanno confermate davvero (altrimenti la concorrenza non si prova), quindi il test gira
// SOLO su un database di prova (branch Neon), mai su quello di .env.local:
//   RUN_DB_TESTS=1 npx vitest run tests/limite-link-pulizie.db.test.ts
// Usa giorni fittizi del 2099 e alla fine cancella le proprie righe.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { neon } from '@neondatabase/serverless';
import fs from 'node:fs';
import path from 'node:path';
import type * as Registro from '../src/lib/db/registro';
import { generaLinkMamma, type DipendenzeGenera } from '../src/lib/waMammaServizio';
import type { PrenotazioneGiorno } from '../src/lib/waMamma';
import { leggiEnv, endpointProduzione, scegliUrlProva } from './aiuti/dbProva';

// Isolamento (tests/aiuti/dbProva.ts): solo DATABASE_URL_PROVA (variabile o .env.prova, ignorato da git),
// solo host Neon, mai l'endpoint di produzione letto da .env.local; se la produzione non è identificabile
// con certezza il test si blocca. Gli errori non contengono mai URL o password.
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

const GIORNI = ['2099-01-01', '2099-01-02', '2099-01-03', '2099-01-04', '2099-01-05', '2099-01-06', '2099-01-07', '2099-01-08', '2099-01-09', '2099-01-10', '2099-01-11', '2099-01-12'];

describe.skipIf(!richiesto || !motivoBlocco)('tetto link pulizie: isolamento', () => {
  it('bloccato prima di toccare qualsiasi database', () => { throw new Error(motivoBlocco); });
});

describe.skipIf(!richiesto || !!motivoBlocco)('tetto link pulizie (database di prova)', () => {
  const sql = neon(urlProva || 'postgresql://x:x@localhost/x');
  let reg: typeof Registro;

  const pulisci = () => sql.query(`DELETE FROM registro_azioni WHERE azione = 'wa_link_pulizie' AND entita_id LIKE '2099-%'`);
  const righe = async (giorno: string) =>
    Number((await sql.query(`SELECT count(*)::int AS n FROM registro_azioni WHERE azione = 'wa_link_pulizie' AND entita_id LIKE $1`, [`${giorno}|%`]))[0].n);
  const alloggio = (i: number) => ({ id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, nome: `Alloggio ${i}` });

  beforeAll(async () => {
    process.env.DATABASE_URL = urlProva; // getDb() legge questa al primo uso
    reg = await import('../src/lib/db/registro');
    await pulisci();
  });
  afterAll(async () => { await pulisci(); });

  it('30 situazioni diverse insieme: ne passano esattamente 20', async () => {
    const esiti = await Promise.all(Array.from({ length: 30 }, (_, i) => reg.prenotaLinkPulizie(GIORNI[0], 'cambio', [alloggio(i)])));
    expect(esiti.filter((e) => e === 'nuova')).toHaveLength(20);
    expect(esiti.filter((e) => e === 'tetto_raggiunto')).toHaveLength(10);
    expect(await righe(GIORNI[0])).toBe(20);
  }, 60_000);

  it('la stessa situazione 10 volte insieme: una sola riga, nessun consumo in più', async () => {
    const esiti = await Promise.all(Array.from({ length: 10 }, () => reg.prenotaLinkPulizie(GIORNI[1], 'cambio', [alloggio(1)])));
    expect(esiti.filter((e) => e === 'nuova')).toHaveLength(1);
    expect(esiti.filter((e) => e === 'gia_registrata')).toHaveLength(9);
    expect(await righe(GIORNI[1])).toBe(1);
  }, 60_000);

  it('a tetto pieno: la 21ª è rifiutata, una delle 20 si rigenera', async () => {
    for (let i = 0; i < 20; i++) expect(await reg.prenotaLinkPulizie(GIORNI[2], 'cambio', [alloggio(i)])).toBe('nuova');
    expect(await reg.prenotaLinkPulizie(GIORNI[2], 'cambio', [alloggio(99)])).toBe('tetto_raggiunto');
    expect(await reg.prenotaLinkPulizie(GIORNI[2], 'cambio', [alloggio(5)])).toBe('gia_registrata');
    expect(await righe(GIORNI[2])).toBe(20);
  }, 60_000);

  it('misto: 25 diverse + doppioni insieme, il tetto regge e i giorni sono separati', async () => {
    const richieste = [
      ...Array.from({ length: 25 }, (_, i) => reg.prenotaLinkPulizie(GIORNI[3], 'cambio', [alloggio(i)])),
      ...Array.from({ length: 15 }, (_, i) => reg.prenotaLinkPulizie(GIORNI[3], 'cambio', [alloggio(i % 3)])),
    ];
    await Promise.all(richieste);
    expect(await righe(GIORNI[3])).toBe(20);
    expect(await righe(GIORNI[0])).toBe(20); // il giorno 1 non è stato toccato
  }, 60_000);
  it('cambio dell\'alloggio prioritario o del nome: nuova riga, un posto in più; ripetizione: nessuno', async () => {
    const [x, y, z] = [alloggio(1), alloggio(2), alloggio(3)];
    expect(await reg.prenotaLinkPulizie(GIORNI[4], 'carico', [x, y, z], [y])).toBe('nuova');
    expect(await reg.prenotaLinkPulizie(GIORNI[4], 'carico', [z, x, y], [y])).toBe('gia_registrata'); // stessi dati, altro ordine
    expect(await reg.prenotaLinkPulizie(GIORNI[4], 'carico', [x, y, z], [z])).toBe('nuova'); // altra priorità
    expect(await reg.prenotaLinkPulizie(GIORNI[4], 'carico', [x, y, { ...z, nome: 'Rinominato' }], [{ ...z, nome: 'Rinominato' }])).toBe('nuova'); // altro nome
    expect(await righe(GIORNI[4])).toBe(3);
  }, 60_000);


  // ── Dalla richiesta al link, col registro VERO sul branch (prenotazioni finte, niente dati reali) ──
  const SEGRETO = 'segreto-di-prova-lungo-almeno-32-caratteri!!';
  const ADESSO = new Date('2099-01-06T07:00:00Z'); // 08:00 a Roma: i giorni 06-12 sono nella finestra
  const pren = (al: { id: string; nome: string }, ci: string, co: string): PrenotazioneGiorno => ({ alloggioId: al.id, alloggio: al.nome, checkin: ci, checkout: co });
  const silenzio = () => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; return () => { console.log = l; console.error = e; }; };
  function deps(prenotazioni: PrenotazioneGiorno[], attivi: { id: string; nome: string }[], prenotaLink?: DipendenzeGenera['prenotaLink']): DipendenzeGenera {
    return {
      prenotazioniDelGiorno: async () => prenotazioni,
      alloggiAttivi: async () => attivi,
      prenotaLink: prenotaLink ?? ((g, t, a, p) => reg.prenotaLinkPulizie(g, t, a, p)),
      segretoToken: SEGRETO, baseUrl: 'https://esempio.test', adesso: ADESSO,
    };
  }
  const cambio = (g: string, al: { id: string; nome: string }) => [pren(al, '2099-01-01', g), pren(al, g, '2099-01-20')];
  const carico = (g: string, part: { id: string; nome: string }[], arrivo?: { id: string; nome: string }) =>
    [...part.map((a) => pren(a, '2099-01-01', g)), ...(arrivo ? [pren(arrivo, g, '2099-01-20')] : [])];

  it('B. stessa situazione 10 volte insieme: una riga, un posto, lo stesso link per tutte', async () => {
    const g = GIORNI[5]; const x = alloggio(1); const ripristina = silenzio();
    const r = await Promise.all(Array.from({ length: 10 }, () => generaLinkMamma({ data: g, tipo: 'cambio', alloggi: [x.nome] }, deps(cambio(g, x), [x]))));
    ripristina();
    expect(r.every((v) => v.status === 200 && typeof v.body.link === 'string')).toBe(true);
    expect(new Set(r.map((v) => v.body.link)).size).toBe(1);
    expect(r.filter((v) => v.body.registrazione === 'nuova')).toHaveLength(1);
    expect(r.filter((v) => v.body.registrazione === 'gia_registrata')).toHaveLength(9);
    expect(await righe(g)).toBe(1);
  }, 60_000);

  it('C. a tetto pieno: la situazione già registrata riavrà lo stesso link, senza consumare posti', async () => {
    const g = GIORNI[6]; const x = alloggio(1); const ripristina = silenzio();
    const prima = await generaLinkMamma({ data: g, tipo: 'cambio', alloggi: [x.nome] }, deps(cambio(g, x), [x]));
    for (let i = 2; i <= 20; i++) expect(await reg.prenotaLinkPulizie(g, 'cambio', [alloggio(i)])).toBe('nuova');
    const nuova = alloggio(50);
    const respinta = await generaLinkMamma({ data: g, tipo: 'cambio', alloggi: [nuova.nome] }, deps(cambio(g, nuova), [nuova]));
    const dopo = await generaLinkMamma({ data: g, tipo: 'cambio', alloggi: [x.nome] }, deps(cambio(g, x), [x]));
    ripristina();
    expect(prima.body.registrazione).toBe('nuova');
    expect(respinta.body).toMatchObject({ link: null, motivo: 'tetto_giornaliero_raggiunto' });
    expect(String(respinta.body.testo)).toContain('Ciao mamma');
    expect(dopo.body).toMatchObject({ link: prima.body.link, registrazione: 'gia_registrata' });
    expect(await righe(g)).toBe(20);
  }, 60_000);

  it('D. priorità diversa e nome diverso: chiave e link nuovi; stessi dati riordinati: stessi', async () => {
    const g = GIORNI[7]; const [x, y, z] = [alloggio(1), alloggio(2), alloggio(3)]; const ripristina = silenzio();
    const nomi = [x.nome, y.nome, z.nome];
    const base = await generaLinkMamma({ data: g, tipo: 'carico', alloggi: nomi }, deps(carico(g, [x, y, z], y), [x, y, z]));
    const riordinata = await generaLinkMamma({ data: g, tipo: 'carico', alloggi: [...nomi].reverse() }, deps([...carico(g, [x, y, z], y)].reverse(), [z, y, x]));
    const altraPriorita = await generaLinkMamma({ data: g, tipo: 'carico', alloggi: nomi }, deps(carico(g, [x, y, z], z), [x, y, z]));
    const z2 = { ...z, nome: 'Alloggio 3 rinominato' };
    const altroNome = await generaLinkMamma({ data: g, tipo: 'carico', alloggi: [x.nome, y.nome, z2.nome] }, deps(carico(g, [x, y, z2], y), [x, y, z2]));
    ripristina();
    expect(riordinata.body.link).toBe(base.body.link);
    expect(riordinata.body.registrazione).toBe('gia_registrata');
    expect(altraPriorita.body.link).not.toBe(base.body.link);
    expect(altraPriorita.body.registrazione).toBe('nuova');
    expect(altroNome.body.link).not.toBe(base.body.link);
    expect(altroNome.body.link).not.toBe(altraPriorita.body.link);
    expect(altroNome.body.registrazione).toBe('nuova');
    expect(await righe(g)).toBe(3);
  }, 60_000);

  it('E. il tetto vale per giorno: 25 + 25 insieme su due giorni → 20 + 20', async () => {
    const [g1, g2] = [GIORNI[8], GIORNI[9]];
    await Promise.all([
      ...Array.from({ length: 25 }, (_, i) => reg.prenotaLinkPulizie(g1, 'cambio', [alloggio(i)])),
      ...Array.from({ length: 25 }, (_, i) => reg.prenotaLinkPulizie(g2, 'cambio', [alloggio(i)])),
    ]);
    expect(await righe(g1)).toBe(20);
    expect(await righe(g2)).toBe(20);
  }, 60_000);

  it('F. errore vero del database nel registro: nessun link, testo completo, nessuna riga', async () => {
    const g = GIORNI[10]; const x = alloggio(1); const ripristina = silenzio();
    const guasto: DipendenzeGenera['prenotaLink'] = async () => { await sql.query('SELECT * FROM tabella_che_non_esiste'); return 'nuova'; };
    const r = await generaLinkMamma({ data: g, tipo: 'cambio', alloggi: [x.nome] }, deps(cambio(g, x), [x], guasto));
    ripristina();
    expect(r.body).toMatchObject({ ok: true, link: null, motivo: 'link_non_disponibile' });
    expect(String(r.body.testo)).toContain('Ciao mamma');
    expect(await righe(g)).toBe(0);
  }, 60_000);

  it('A ripetuto: 3 giri da 30 richieste diverse insieme, sempre esattamente 20', async () => {
    for (let giro = 0; giro < 3; giro++) {
      const g = GIORNI[11];
      await sql.query(`DELETE FROM registro_azioni WHERE azione = 'wa_link_pulizie' AND entita_id LIKE $1`, [`${g}|%`]);
      const esiti = await Promise.all(Array.from({ length: 30 }, (_, i) => reg.prenotaLinkPulizie(g, 'carico', [alloggio(i), alloggio(i + 100)], [alloggio(i)])));
      expect(esiti.filter((e) => e === 'nuova')).toHaveLength(20);
      expect(await righe(g)).toBe(20);
      expect(await reg.prenotaLinkPulizie(g, 'cambio', [alloggio(999)])).toBe('tetto_raggiunto');
      expect(await righe(g)).toBe(20);
    }
  }, 120_000);
});

describe('chiave della situazione', () => {
  const A = { id: 'a-1', nome: 'Il Tulipano' };
  const B = { id: 'b-2', nome: 'Primo Piano' };
  const C = { id: 'c-3', nome: 'Secondo Piano' };
  const k = async () => (await import('../src/lib/db/registro')).chiaveSituazionePulizie;

  it('formato «AAAA-MM-GG|tipo|impronta»: il conteggio giornaliero col prefisso del giorno funziona', async () => {
    const chiave = (await k())('2099-01-01', 'carico', [A, B, C], [B]);
    expect(chiave).toMatch(/^2099-01-01\|carico\|[0-9a-f]{64}$/);
    expect(chiave.startsWith('2099-01-01|')).toBe(true);
    // il LIKE del conteggio ('2099-01-01|%') non può prendere chiavi di altri giorni
    expect((await k())('2099-01-10', 'carico', [A, B, C], [B]).startsWith('2099-01-01|')).toBe(false);
    expect((await k())('2099-11-01', 'cambio', [A]).startsWith('2099-01-01|')).toBe(false);
  });
  it('stessa situazione ripetuta → stessa chiave', async () => {
    const f = await k();
    expect(f('2099-01-01', 'carico', [A, B, C], [B])).toBe(f('2099-01-01', 'carico', [A, B, C], [B]));
    expect(f('2099-01-01', 'carico', [A, B, C], [B])).toBe(f('2099-01-01', 'carico', [{ ...A }, { ...B }, { ...C }], [{ ...B }]));
  });
  it('ordine diverso degli stessi dati → stessa chiave', async () => {
    const f = await k();
    expect(f('2099-01-01', 'carico', [C, A, B], [C, B])).toBe(f('2099-01-01', 'carico', [A, B, C], [B, C]));
  });
  it('alloggio prioritario diverso → chiave diversa', async () => {
    const f = await k();
    expect(f('2099-01-01', 'carico', [A, B, C], [B])).not.toBe(f('2099-01-01', 'carico', [A, B, C], [C]));
    expect(f('2099-01-01', 'carico', [A, B, C], [B])).not.toBe(f('2099-01-01', 'carico', [A, B, C], []));
    expect(f('2099-01-01', 'carico', [A, B, C], [B])).not.toBe(f('2099-01-01', 'carico', [A, B, C], [B, C]));
  });
  it('nome dell\'alloggio diverso (stesso id) → chiave diversa, anche per una sola lettera o uno spazio', async () => {
    const f = await k();
    const base = f('2099-01-01', 'cambio', [A]);
    expect(f('2099-01-01', 'cambio', [{ ...A, nome: 'Il Tulipano ' }])).not.toBe(base);
    expect(f('2099-01-01', 'cambio', [{ ...A, nome: 'il Tulipano' }])).not.toBe(base);
    expect(f('2099-01-01', 'carico', [A, B, C], [{ ...B, nome: 'Primo piano' }])).not.toBe(f('2099-01-01', 'carico', [A, B, C], [B]));
  });
  it('nessuna collisione tra posizioni: un alloggio tra le partenze non vale come priorità', async () => {
    const f = await k();
    expect(f('2099-01-01', 'carico', [A, B], [])).not.toBe(f('2099-01-01', 'carico', [A], [B]));
    // nomi con separatori non si confondono con altri dati
    expect(f('2099-01-01', 'carico', [{ id: 'a', nome: 'x","y' }])).not.toBe(f('2099-01-01', 'carico', [{ id: 'a', nome: 'x' }, { id: 'y', nome: 'y' }]));
  });
  it('tipo e giorno contano', async () => {
    const f = await k();
    expect(f('2099-01-01', 'cambio', [A])).not.toBe(f('2099-01-01', 'carico', [A]));
    expect(f('2099-01-01', 'cambio', [A])).not.toBe(f('2099-01-02', 'cambio', [A]));
  });
  it('formati non validi rifiutati', async () => {
    const f = await k();
    expect(() => f('01/01/2099', 'cambio', [A])).toThrow();
    expect(() => f('2099-01-01', 'cambio', [{ id: 'a|b', nome: 'x' }])).toThrow();
    expect(() => f('2099-01-01', 'cambio', [{ id: 'a', nome: '  ' }])).toThrow();
    expect(() => f('2099-01-01', 'altro', [A])).toThrow();
    expect(() => f('2099-01-01', 'cambio', [])).toThrow();
    expect(() => f('2099-01-01', 'cambio', [A], [{ id: 'b b', nome: 'x' }])).toThrow();
  });
});
