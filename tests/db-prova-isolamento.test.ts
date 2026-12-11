// Dimostra che il test di concorrenza non può toccare la produzione. Stringhe finte, nessuna rete.
import { describe, it, expect } from 'vitest';
import { scegliUrlProva, endpointDb, endpointDaHost, endpointProduzione, leggiEnv, ErroreDbProva } from './aiuti/dbProva';

const H_PROD = 'ep-plain-mountain-x1-pooler.c-11.us-east-1.aws.neon.tech';
const H_PROD_DIR = 'ep-plain-mountain-x1.c-11.us-east-1.aws.neon.tech';
const url = (host: string, extra = '') => `postgresql://u:SEGRETO@${host}${extra}/db?sslmode=require`;
const PROD_POOLED = url(H_PROD);
const PROD_DIRETTO = url(H_PROD_DIR);
const BRANCH = url('ep-quiet-river-y2-pooler.c-11.us-east-1.aws.neon.tech');
const EP_PROD = 'ep-plain-mountain-x1';

const ENV_COMPLETO: Record<string, string> = {
  DATABASE_URL: PROD_POOLED, DATABASE_URL_UNPOOLED: PROD_DIRETTO,
  POSTGRES_URL: PROD_POOLED, POSTGRES_URL_NON_POOLING: PROD_DIRETTO, POSTGRES_PRISMA_URL: PROD_POOLED + '&pgbouncer=true',
  POSTGRES_URL_NO_SSL: PROD_POOLED.replace('?sslmode=require', ''),
  PGHOST: H_PROD, PGHOST_UNPOOLED: H_PROD_DIR, POSTGRES_HOST: H_PROD,
  PGPASSWORD: 'SEGRETO', POSTGRES_PASSWORD: 'SEGRETO',
};

function errore(f: () => unknown): Error {
  try { f(); } catch (e) { return e as Error; }
  throw new Error('nessun errore lanciato');
}
function senzaSegreti(e: Error, ...vietati: string[]) {
  const tutto = `${e.message}\n${e.stack}\n${JSON.stringify(e)}\n${String((e as { cause?: unknown }).cause ?? '')}`;
  for (const v of ['SEGRETO', 'u:', ...vietati]) expect(tutto).not.toContain(v);
}

describe('endpointDaHost / endpointDb: solo host Neon veri', () => {
  it('stesso endpoint con e senza -pooler', () => {
    expect(endpointDb(PROD_POOLED)).toBe(EP_PROD);
    expect(endpointDb(PROD_DIRETTO)).toBe(EP_PROD);
    expect(endpointDaHost(H_PROD)).toBe(EP_PROD);
  });
  it('accetta varianti reali: regione senza c-NN, azure, maiuscole, postgres://', () => {
    expect(endpointDaHost('ep-cool-darkness-123456.us-east-2.aws.neon.tech')).toBe('ep-cool-darkness-123456');
    expect(endpointDaHost('ep-a-b-pooler.eastus2.azure.neon.tech')).toBe('ep-a-b');
    expect(endpointDb(PROD_DIRETTO.replace('ep-plain', 'EP-PLAIN'))).toBe(EP_PROD);
    expect(endpointDb(PROD_POOLED.replace('postgresql:', 'postgres:'))).toBe(EP_PROD);
  });
  it.each([
    ['localhost', 'localhost'],
    ['IP', '127.0.0.1'],
    ['dominio estraneo', 'db.example.com'],
    ['neon.tech in mezzo', 'ep-a-b.neon.tech.evil.com'],
    ['finisce in neon.tech ma non è il dominio', 'ep-a-b.us-east-1.evilneon.tech'],
    ['dominio simile', 'ep-a-b.us-east-1.neon-tech.com'],
    ['neon.tech nudo', 'neon.tech'],
    ['senza ep-', 'plain-mountain-x1.c-11.us-east-1.aws.neon.tech'],
    ['solo ep-pooler', 'ep-pooler.c-11.aws.neon.tech'],
    ['ep- con una sola parola', 'ep-x.c-11.aws.neon.tech'],
    ['caratteri strani', 'ep-a_b-c.c-11.aws.neon.tech'],
    ['etichetta vuota', 'ep-a-b..aws.neon.tech'],
    ['punto finale', 'ep-a-b.aws.neon.tech.'],
    ['trattino iniziale in etichetta', 'ep-a-b.-x.aws.neon.tech'],
  ])('host rifiutato: %s', (_n, host) => {
    expect(endpointDaHost(host)).toBeNull();
    expect(endpointDb(url(host))).toBeNull();
  });
  it.each([
    ['vuota', ''],
    ['solo spazi', '   '],
    ['non è un URL', 'non-un-url'],
    ['spazio nell\'host', 'postgresql://u:SEGRETO@ ep rotto/db'],
    ['protocollo sbagliato', PROD_POOLED.replace('postgresql:', 'https:')],
    ['mysql', PROD_POOLED.replace('postgresql:', 'mysql:')],
    ['porta insolita', url(H_PROD, ':6543')],
    ['trucco userinfo: host vero estraneo', 'postgresql://ep-a-b.aws.neon.tech:x@evil.com/db'],
  ])('URL rifiutato: %s', (_n, u) => {
    expect(endpointDb(u)).toBeNull();
  });
  it('porta 5432 esplicita accettata', () => {
    expect(endpointDb(url(H_PROD, ':5432'))).toBe(EP_PROD);
  });
});

describe('endpointProduzione: identificazione certa o blocco', () => {
  it('tutte le varianti di .env.local coerenti → un solo endpoint', () => {
    expect(endpointProduzione(ENV_COMPLETO)).toBe(EP_PROD);
  });
  it('basta DATABASE_URL (l\'unica usata dal codice)', () => {
    expect(endpointProduzione({ DATABASE_URL: PROD_POOLED })).toBe(EP_PROD);
  });
  it('.env.local vuoto o senza DATABASE_URL → bloccato', () => {
    expect(() => endpointProduzione({})).toThrow(/non identificabile/);
    expect(() => endpointProduzione({ DATABASE_URL_UNPOOLED: PROD_DIRETTO })).toThrow(/non identificabile/);
  });
  it('una variante illeggibile o non Neon → bloccato', () => {
    expect(() => endpointProduzione({ ...ENV_COMPLETO, POSTGRES_URL: 'rotto' })).toThrow(/non identificabile/);
    expect(() => endpointProduzione({ ...ENV_COMPLETO, PGHOST: 'localhost' })).toThrow(/non identificabile/);
  });
  it('varianti che indicano endpoint diversi → bloccato (produzione ambigua)', () => {
    expect(() => endpointProduzione({ ...ENV_COMPLETO, DATABASE_URL_UNPOOLED: BRANCH })).toThrow(/non identificabile/);
  });
  it('DATABASE_URL della shell diverso da .env.local → bloccato', () => {
    expect(() => endpointProduzione(ENV_COMPLETO, BRANCH)).toThrow(/non identificabile/);
    expect(endpointProduzione(ENV_COMPLETO, PROD_DIRETTO)).toBe(EP_PROD);
  });
  it('gli errori non contengono URL, host né password', () => {
    senzaSegreti(errore(() => endpointProduzione({ ...ENV_COMPLETO, DATABASE_URL_UNPOOLED: BRANCH })), 'neon.tech', 'ep-');
  });
});

describe('scegliUrlProva', () => {
  it('il branch è accettato', () => {
    expect(scegliUrlProva(BRANCH, EP_PROD)).toBe(BRANCH);
  });
  it.each([
    ['produzione con -pooler', PROD_POOLED],
    ['produzione senza -pooler', PROD_DIRETTO],
    ['produzione in maiuscolo', PROD_DIRETTO.replace('ep-plain', 'EP-PLAIN')],
    ['produzione con postgres://', PROD_POOLED.replace('postgresql:', 'postgres:')],
    ['produzione con porta 5432', url(H_PROD, ':5432')],
  ])('bloccata: %s', (_n, u) => {
    expect(() => scegliUrlProva(u, EP_PROD)).toThrow(/punta alla produzione/);
  });
  it.each([
    ['localhost', url('localhost')],
    ['host estraneo', url('db.example.com')],
    ['host simile a Neon', url('ep-quiet-river-y2.us-east-1.neon.tech.evil.com')],
    ['malformata', 'postgresql://u:SEGRETO@ ep rotto/db'],
  ])('rifiutata: %s', (_n, u) => {
    const e = errore(() => scegliUrlProva(u, EP_PROD));
    expect(e).toBeInstanceOf(ErroreDbProva);
    expect(e.message).toMatch(/non è una stringa di connessione Neon valida/);
    senzaSegreti(e, u);
  });
  it('mancante → bloccato', () => {
    expect(() => scegliUrlProva('', EP_PROD)).toThrow(/mancante/);
  });
  it('endpoint di produzione vuoto o non valido → bloccato', () => {
    expect(() => scegliUrlProva(BRANCH, '')).toThrow(/non identificabile/);
    expect(() => scegliUrlProva(BRANCH, 'localhost')).toThrow(/non identificabile/);
  });
  it('nessun messaggio di blocco contiene URL o password', () => {
    for (const f of [() => scegliUrlProva(PROD_DIRETTO, EP_PROD), () => scegliUrlProva(BRANCH, '')]) senzaSegreti(errore(f), 'neon.tech');
  });
});

describe('leggiEnv', () => {
  it('legge le varianti con virgolette e ignora i commenti', () => {
    expect(leggiEnv('A="x"\nB=\'y\'\nDATABASE_URL_UNPOOLED=z  \n# c')).toEqual({ A: 'x', B: 'y', DATABASE_URL_UNPOOLED: 'z' });
  });
});
