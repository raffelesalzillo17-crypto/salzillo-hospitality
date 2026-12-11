// Sceglie il database per i test che scrivono davvero (concorrenza). Regole:
//  - accetta solo DATABASE_URL_PROVA (variabile o file .env.prova), mai DATABASE_URL;
//  - accetta solo host Neon veri: ep-<nome>[-pooler].<regione…>.neon.tech;
//  - deve identificare con certezza la produzione (un solo endpoint, coerente in tutte le varianti),
//    altrimenti blocca;
//  - confronta l'endpoint Neon senza il suffisso "-pooler" (stesso database, due ingressi);
//  - i messaggi di errore non contengono MAI URL, host, utenti o password.

export class ErroreDbProva extends Error {
  constructor(messaggio: string) { super(messaggio); this.name = 'ErroreDbProva'; }
}

// Primo pezzo dell'host: "ep-" + parole di lettere/cifre separate da "-", opzionale "-pooler".
const ENDPOINT = /^(ep-[a-z0-9]+(?:-[a-z0-9]+)+?)(-pooler)?$/;
// Resto dell'host: una o più etichette DNS valide, che finiscono esattamente in ".neon.tech".
const DOMINIO_NEON = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+neon\.tech$/;

/** Da un hostname Neon all'id dell'endpoint senza "-pooler"; null se non è un host Neon riconosciuto. */
export function endpointDaHost(hostRaw: string): string | null {
  if (typeof hostRaw !== 'string') return null;
  const host = hostRaw.trim().toLowerCase();
  if (!host || host.length > 253 || host.endsWith('.')) return null;
  const punto = host.indexOf('.');
  if (punto <= 0) return null;
  const primo = host.slice(0, punto);
  const resto = host.slice(punto + 1);
  if (!DOMINIO_NEON.test(resto)) return null;
  const m = primo.match(ENDPOINT);
  if (!m) return null;
  return m[1];
}

/** Da una stringa di connessione all'id dell'endpoint Neon; null se non è leggibile o non è Neon. */
export function endpointDb(url: string): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  let u: URL;
  try { u = new URL(url.trim()); } catch { return null; } // l'errore originale (che contiene la stringa) non esce
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null;
  if (u.port && u.port !== '5432') return null;
  return endpointDaHost(u.hostname);
}

/**
 * Variabili che identificano la produzione. Il codice del progetto usa solo DATABASE_URL
 * (src/lib/db/index.ts, drizzle.config.ts, script e test *.db.test.ts); le altre sono le varianti
 * che l'integrazione Neon di Vercel scrive in .env.local e che puntano allo stesso database.
 */
export const URL_PRODUZIONE = ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING', 'POSTGRES_PRISMA_URL', 'POSTGRES_URL_NO_SSL'] as const;
export const HOST_PRODUZIONE = ['PGHOST', 'PGHOST_UNPOOLED', 'POSTGRES_HOST'] as const;

/**
 * Ricava l'unico endpoint di produzione da .env.local (ed eventualmente da DATABASE_URL della shell).
 * Blocca se DATABASE_URL manca, se una variante presente non è leggibile/Neon, o se le varianti
 * indicano endpoint diversi (produzione ambigua).
 */
export function endpointProduzione(envLocale: Record<string, string>, databaseUrlShell?: string): string {
  const blocca = () => { throw new ErroreDbProva('Database di produzione non identificabile con certezza: test bloccato'); };
  if (!envLocale.DATABASE_URL) blocca();
  const trovati: (string | null)[] = [];
  for (const k of URL_PRODUZIONE) if (envLocale[k]) trovati.push(endpointDb(envLocale[k]));
  for (const k of HOST_PRODUZIONE) if (envLocale[k]) trovati.push(endpointDaHost(envLocale[k]));
  if (databaseUrlShell) trovati.push(endpointDb(databaseUrlShell));
  if (trovati.some((e) => e === null)) blocca();
  const unici = new Set(trovati as string[]);
  if (unici.size !== 1) blocca();
  return [...unici][0];
}

export function scegliUrlProva(urlProva: string, epProduzione: string): string {
  if (!urlProva || !urlProva.trim()) throw new ErroreDbProva('DATABASE_URL_PROVA mancante: test bloccato');
  if (!epProduzione || !ENDPOINT.test(epProduzione)) throw new ErroreDbProva('Database di produzione non identificabile con certezza: test bloccato');
  const ep = endpointDb(urlProva);
  if (!ep) throw new ErroreDbProva('DATABASE_URL_PROVA non è una stringa di connessione Neon valida: test bloccato');
  if (ep === epProduzione) throw new ErroreDbProva('DATABASE_URL_PROVA punta alla produzione: test bloccato');
  return urlProva.trim();
}

/** Legge le righe KEY=valore di un file .env senza mai stamparle. */
export function leggiEnv(testo: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const riga of testo.split(/\r?\n/)) {
    const m = riga.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return out;
}
