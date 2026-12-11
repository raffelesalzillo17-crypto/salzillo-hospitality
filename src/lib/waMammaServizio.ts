/**
 * Pacchetto A: le due operazioni delle route, con le dipendenze passate dall'esterno
 * (database, segreti, ora) così si provano senza database e senza variabili vere.
 *
 *  - generaLinkMamma(): verifica la situazione sulle prenotazioni reali, compone il testo approvato,
 *    applica il tetto giornaliero e firma il token. Se il link non si può fare (segreto mancante,
 *    tetto pieno, errore nel registro) restituisce COMUNQUE il testo completo da copiare.
 *  - apriLinkMamma(): verifica la firma; se valido e non scaduto reindirizza a WhatsApp col numero
 *    fisso del server, altrimenti mostra il testo copiabile. Token manomesso: errore generico.
 *
 * Mai nei log: numero, testo del messaggio, token o link completo. Solo esiti.
 */
import {
  confrontoSicuro, controllaFinestra, firmaToken, leggiToken, testoMessaggio, trovaSituazione, scadenzaLink,
  LUNGHEZZA_MINIMA_SEGRETO, type PrenotazioneGiorno, type Situazione, type TipoSituazione,
} from './waMamma';
import { linkWhatsapp } from './db/regole';
import { toWaNumber } from './pulizie';

export type EsitoPrenotazione = 'nuova' | 'gia_registrata' | 'tetto_raggiunto';

/**
 * MUSE_WA_LINK_KEY si accetta SOLO nell'header `x-muse-key`: mai dall'URL (finirebbe nei log di
 * accesso e nella cronologia). Parametri come ?k= vengono ignorati del tutto.
 */
export function autorizzatoMuse(req: Pick<Request, 'headers'>, chiaveAttesa: string | undefined): boolean {
  return confrontoSicuro(req.headers.get('x-muse-key') ?? '', chiaveAttesa ?? '');
}

export type DipendenzeGenera = {
  prenotazioniDelGiorno: (giorno: string) => Promise<PrenotazioneGiorno[]>;
  alloggiAttivi: () => Promise<{ id: string; nome: string }[]>;
  /** Registra la situazione nel tetto: riceve gli stessi dati che finiscono nel token (alloggi e priorità, con i nomi). */
  prenotaLink: (giorno: string, tipo: string, alloggi: { id: string; nome: string }[], priorita: { id: string; nome: string }[]) => Promise<EsitoPrenotazione>;
  segretoToken: string | undefined;
  baseUrl: string;
  adesso?: Date;
};

export type RichiestaGenera = { data?: unknown; tipo?: unknown; alloggi?: unknown };

export type Risposta = { status: number; body: Record<string, unknown> };

const TIPI: TipoSituazione[] = ['cambio', 'carico'];

function normalizzaAlloggi(v: unknown): string[] | null {
  const lista = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : null;
  if (!lista) return null;
  const pulita = lista.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
  if (pulita.length === 0 || pulita.length > 10 || pulita.length !== lista.length) return null;
  return pulita;
}

const stessiId = (a: string[], b: string[]) => {
  const x = [...new Set(a)].sort();
  const y = [...new Set(b)].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

function descrivi(s: Situazione) {
  return { tipo: s.tipo, alloggi: s.alloggi.map((a) => a.nome), priorita: s.priorita.map((a) => a.nome) };
}

export async function generaLinkMamma(r: RichiestaGenera, d: DipendenzeGenera): Promise<Risposta> {
  const adesso = d.adesso ?? new Date();
  const giorno = typeof r.data === 'string' ? r.data.trim() : '';
  const tipo = typeof r.tipo === 'string' ? (r.tipo.trim() as TipoSituazione) : ('' as TipoSituazione);
  if (!TIPI.includes(tipo)) return { status: 400, body: { ok: false, errore: 'tipo_non_valido' } };
  const finestra = controllaFinestra(giorno, adesso);
  if (!finestra.ok) return { status: 422, body: { ok: false, errore: finestra.motivo } };
  const richiesti = normalizzaAlloggi(r.alloggi);
  if (!richiesti) return { status: 400, body: { ok: false, errore: 'alloggi_non_validi' } };

  let situazione: Situazione | null;
  let idRichiesti: string[];
  try {
    const attivi = await d.alloggiAttivi();
    const trova = (x: string) => attivi.find((a) => a.id === x || a.nome.toLowerCase() === x.toLowerCase());
    const trovati = richiesti.map(trova);
    if (trovati.some((a) => !a)) return { status: 400, body: { ok: false, errore: 'alloggio_sconosciuto_o_inattivo' } };
    idRichiesti = trovati.map((a) => a!.id);
    situazione = trovaSituazione(giorno, await d.prenotazioniDelGiorno(giorno));
  } catch {
    console.error('[wa-mamma-link] esito=errore_database');
    return { status: 503, body: { ok: false, errore: 'database_non_disponibile' } };
  }

  if (!situazione) return { status: 409, body: { ok: false, errore: 'nessuna_situazione', attuale: null } };
  if (situazione.tipo !== tipo || !stessiId(idRichiesti, situazione.alloggi.map((a) => a.id))) {
    return { status: 409, body: { ok: false, errore: 'situazione_diversa', attuale: descrivi(situazione) } };
  }

  const testo = testoMessaggio(situazione, adesso);
  const base = { ok: true, giorno, ...descrivi(situazione), testo };

  if (!d.segretoToken || d.segretoToken.length < LUNGHEZZA_MINIMA_SEGRETO) {
    console.error('[wa-mamma-link] esito=segreto_mancante');
    return { status: 200, body: { ...base, link: null, motivo: 'link_non_configurato' } };
  }
  let esito: EsitoPrenotazione;
  try {
    esito = await d.prenotaLink(giorno, tipo, situazione.alloggi, situazione.priorita);
  } catch {
    console.error('[wa-mamma-link] esito=errore_registro');
    return { status: 200, body: { ...base, link: null, motivo: 'link_non_disponibile' } };
  }
  if (esito === 'tetto_raggiunto') {
    console.log('[wa-mamma-link] esito=tetto_raggiunto');
    return { status: 200, body: { ...base, link: null, motivo: 'tetto_giornaliero_raggiunto' } };
  }
  const token = firmaToken(situazione, d.segretoToken);
  console.log(`[wa-mamma-link] esito=${esito} tipo=${tipo} alloggi=${situazione.alloggi.length}`);
  return {
    status: 200,
    body: { ...base, link: `${d.baseUrl}/api/wa/mamma?t=${token}`, scade_alle: new Date(scadenzaLink(giorno) * 1000).toISOString(), registrazione: esito },
  };
}

// ── Apertura ────────────────────────────────────────────────────────────────

export type DipendenzeApri = { segretoToken: string | undefined; telefono: string | undefined; adesso?: Date };

export type EsitoApertura =
  | { tipo: 'redirect'; url: string }
  | { tipo: 'testo'; testo: string; motivo: 'scaduto' | 'solo_testo' | 'whatsapp_non_configurato' }
  | { tipo: 'errore'; status: number };

export function apriLinkMamma(token: string | null, opzioni: { soloTesto?: boolean }, d: DipendenzeApri): EsitoApertura {
  const adesso = d.adesso ?? new Date();
  if (!d.segretoToken || d.segretoToken.length < LUNGHEZZA_MINIMA_SEGRETO) {
    console.error('[wa-mamma] esito=segreto_mancante');
    return { tipo: 'errore', status: 503 };
  }
  const letto = token ? leggiToken(token, d.segretoToken) : null;
  if (!letto) {
    console.log('[wa-mamma] esito=token_non_valido');
    return { tipo: 'errore', status: 400 };
  }
  const testo = testoMessaggio(letto.situazione, adesso);
  if (adesso.getTime() >= letto.scadenza * 1000) {
    console.log('[wa-mamma] esito=scaduto');
    return { tipo: 'testo', testo, motivo: 'scaduto' };
  }
  if (opzioni.soloTesto) return { tipo: 'testo', testo, motivo: 'solo_testo' };
  const url = d.telefono && toWaNumber(d.telefono) ? linkWhatsapp(d.telefono, testo) : null;
  if (!url) {
    console.error('[wa-mamma] esito=telefono_mancante');
    return { tipo: 'testo', testo, motivo: 'whatsapp_non_configurato' };
  }
  console.log('[wa-mamma] esito=redirect');
  return { tipo: 'redirect', url };
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ESC[c]);

const AVVISI = {
  scaduto: 'Il link è scaduto alle 21:00: WhatsApp non si apre più, ma il messaggio è qui sotto.',
  solo_testo: 'Ecco il messaggio da copiare.',
  whatsapp_non_configurato: 'WhatsApp non è disponibile in questo momento: copia il messaggio qui sotto.',
} as const;

export function paginaTesto(testo: string, motivo: keyof typeof AVVISI): string {
  return `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Messaggio per la mamma</title>
<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:2rem auto;padding:0 1rem;color:#222}
textarea{width:100%;min-height:9rem;font:inherit;padding:.6rem;box-sizing:border-box}button{font:inherit;padding:.6rem 1rem;margin-top:.6rem;min-height:44px}</style></head>
<body><p>${esc(AVVISI[motivo])}</p><textarea id="t" readonly>${esc(testo)}</textarea>
<button type="button" onclick="var t=document.getElementById('t');t.select();navigator.clipboard&&navigator.clipboard.writeText(t.value);this.textContent='Copiato'">Copia il messaggio</button>
</body></html>`;
}

export function paginaErrore(): string {
  return '<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>Link non valido</title></head><body><p>Link non valido.</p></body></html>';
}
