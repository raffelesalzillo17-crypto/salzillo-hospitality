// Pacchetto A: regole delle situazioni, testi, scadenze, token, route di generazione e di apertura.
// Nessun database e nessuna variabile vera: le dipendenze sono finte.
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  trovaSituazione, testoMessaggio, quando, scadenzaLink, controllaFinestra, firmaToken, leggiToken,
  alAlloggio, elenco, confrontoSicuro, type PrenotazioneGiorno, type Situazione,
} from '../src/lib/waMamma';
import { generaLinkMamma, apriLinkMamma, paginaTesto, paginaErrore, autorizzatoMuse, type DipendenzeGenera } from '../src/lib/waMammaServizio';
import fs from 'node:fs';
import { chiaveSituazionePulizie } from '../src/lib/db/registro';
import path from 'node:path';

const SEGRETO = 'segreto-di-prova-lungo-almeno-32-caratteri!!';
const ALTRO_SEGRETO = 'un-altro-segreto-lungo-almeno-32-caratteri??';
const TEL = '333 000 0000';

const A = { id: 'a-tulipano', nome: 'Il Tulipano' };
const B = { id: 'b-primo', nome: 'Primo Piano' };
const C = { id: 'c-secondo', nome: 'Secondo Piano' };
const D = { id: 'd-rosa', nome: 'Stanza Rosa' };
const E = { id: 'e-terra', nome: 'Piano Terra' };
const ATTIVI = [A, B, C, D, E];

const p = (al: { id: string; nome: string }, checkin: string, checkout: string): PrenotazioneGiorno => ({ alloggioId: al.id, alloggio: al.nome, checkin, checkout });
const G = '2026-12-15'; // martedì
const ore = (iso: string) => new Date(iso);
const MATTINA = ore('2026-12-15T08:00:00Z'); // 09:00 a Roma, stesso giorno

afterEach(() => { vi.restoreAllMocks(); });

// ── Regole ──────────────────────────────────────────────────────────────────

describe('trovaSituazione: cosa si segnala', () => {
  it('un cambio nello stesso alloggio → cambio', () => {
    const s = trovaSituazione(G, [p(A, '2026-12-12', G), p(A, G, '2026-12-18')]);
    expect(s).toMatchObject({ tipo: 'cambio', alloggi: [A] });
  });
  it('due cambi → carico, con entrambi come priorità', () => {
    const s = trovaSituazione(G, [p(A, '2026-12-12', G), p(A, G, '2026-12-18'), p(B, '2026-12-13', G), p(B, G, '2026-12-17')]);
    expect(s).toMatchObject({ tipo: 'carico', alloggi: [A, B], priorita: [A, B] });
  });
  it('tre partenze senza arrivi → carico senza priorità', () => {
    const s = trovaSituazione(G, [p(A, '2026-12-12', G), p(B, '2026-12-13', G), p(C, '2026-12-10', G)]);
    expect(s).toMatchObject({ tipo: 'carico', priorita: [] });
    expect(s!.alloggi.map((a) => a.nome)).toEqual(['Il Tulipano', 'Primo Piano', 'Secondo Piano']);
  });
  it('cambio + carico nello stesso giorno → un solo messaggio, di carico', () => {
    const s = trovaSituazione(G, [p(A, '2026-12-12', G), p(A, G, '2026-12-18'), p(B, '2026-12-13', G), p(C, '2026-12-10', G)]);
    expect(s).toMatchObject({ tipo: 'carico', priorita: [A] });
    expect(s!.alloggi).toHaveLength(3);
  });
  it.each([
    ['due partenze senza arrivi', [p(A, '2026-12-12', G), p(B, '2026-12-13', G)]],
    ['una partenza, prossimo arrivo tra giorni', [p(A, '2026-12-12', G), p(A, '2026-12-19', '2026-12-21')]],
    ['solo arrivi', [p(A, G, '2026-12-18'), p(B, G, '2026-12-17')]],
    ['soggiorno in corso', [p(A, '2026-12-12', '2026-12-18')]],
    ['partenza e arrivo in alloggi diversi', [p(A, '2026-12-12', G), p(B, G, '2026-12-18')]],
    ['nessuna prenotazione', []],
  ])('non si segnala: %s', (_n, lista) => {
    expect(trovaSituazione(G, lista as PrenotazioneGiorno[])).toBeNull();
  });
  it('partenze di altri giorni non contano', () => {
    expect(trovaSituazione(G, [p(A, '2026-12-12', '2026-12-14'), p(B, '2026-12-13', '2026-12-16'), p(C, '2026-12-10', G)])).toBeNull();
  });
});

// ── Testi ───────────────────────────────────────────────────────────────────

describe('testi approvati', () => {
  it('oggi / domani / giorno della settimana', () => {
    expect(quando('2026-12-15', MATTINA)).toBe('oggi 15/12');
    expect(quando('2026-12-16', MATTINA)).toBe('domani 16/12');
    expect(quando('2026-12-17', MATTINA)).toBe('giovedì 17/12');
    expect(quando('2026-12-14', MATTINA)).toBe('lunedì 14/12');
  });
  it('a cavallo della mezzanotte vale il giorno di Roma, non UTC', () => {
    expect(quando('2026-12-16', ore('2026-12-15T23:30:00Z'))).toBe('oggi 16/12'); // 00:30 a Roma
  });
  it('articoli degli alloggi', () => {
    expect(alAlloggio('Il Tulipano')).toBe('al Tulipano');
    expect(alAlloggio('Stanza Rosa')).toBe('alla Stanza Rosa');
    expect(alAlloggio('Primo Piano')).toBe('al Primo Piano');
    expect(elenco(['A', 'B', 'C'])).toBe('A, B e C');
  });
  it('cambio: testo approvato con orari standard', () => {
    expect(testoMessaggio({ giorno: G, tipo: 'cambio', alloggi: [A], priorita: [] }, MATTINA)).toBe(
      "Ciao mamma ❤️ oggi 15/12 al Tulipano c'è un cambio: partenza in mattinata, con check-out entro le 10:00, e nuovo arrivo nel pomeriggio, con check-in dalle 15:00. Quando riesci, dai priorità alla pulizia di questa stanza. Grazie!");
  });
  it('carico con arrivo: indica da dove partire', () => {
    expect(testoMessaggio({ giorno: '2026-12-16', tipo: 'carico', alloggi: [A, B, C], priorita: [B] }, MATTINA)).toBe(
      'Ciao mamma ❤️ domani 16/12 ci sono 3 partenze: Il Tulipano, Primo Piano e Secondo Piano. Check-out entro le 10:00 per tutti, è una giornata carica. Se riesci, parti da Primo Piano. Grazie!');
  });
  it('carico senza arrivi: nessun alloggio prioritario', () => {
    const t = testoMessaggio({ giorno: '2026-12-17', tipo: 'carico', alloggi: [A, B, C], priorita: [] }, MATTINA);
    expect(t).toBe('Ciao mamma ❤️ giovedì 17/12 ci sono 3 partenze: Il Tulipano, Primo Piano e Secondo Piano. Check-out entro le 10:00 per tutti, è una giornata carica. Grazie!');
    expect(t).not.toContain('parti da');
  });
  it('mai orari presentati come concordati', () => {
    const t = testoMessaggio({ giorno: G, tipo: 'cambio', alloggi: [A], priorita: [] }, MATTINA);
    expect(t).not.toMatch(/concordat|accordat/i);
  });
});

// ── Scadenza e finestra ─────────────────────────────────────────────────────

describe('scadenza alle 21:00 Europe/Rome', () => {
  it('ora solare (inverno): 21:00 Roma = 20:00 UTC', () => {
    expect(new Date(scadenzaLink('2026-12-15') * 1000).toISOString()).toBe('2026-12-15T20:00:00.000Z');
  });
  it('ora legale (estate): 21:00 Roma = 19:00 UTC', () => {
    expect(new Date(scadenzaLink('2026-07-15') * 1000).toISOString()).toBe('2026-07-15T19:00:00.000Z');
  });
  it('giorno del cambio di marzo (29/03/2026): già ora legale', () => {
    expect(new Date(scadenzaLink('2026-03-29') * 1000).toISOString()).toBe('2026-03-29T19:00:00.000Z');
    expect(new Date(scadenzaLink('2026-03-28') * 1000).toISOString()).toBe('2026-03-28T20:00:00.000Z');
  });
  it('giorno del cambio di ottobre (25/10/2026): già ora solare', () => {
    expect(new Date(scadenzaLink('2026-10-25') * 1000).toISOString()).toBe('2026-10-25T20:00:00.000Z');
    expect(new Date(scadenzaLink('2026-10-24') * 1000).toISOString()).toBe('2026-10-24T19:00:00.000Z');
  });
  it('prima e dopo le 21:00', () => {
    expect(controllaFinestra(G, ore('2026-12-15T19:59:59Z'))).toEqual({ ok: true });
    expect(controllaFinestra(G, ore('2026-12-15T20:00:00Z'))).toEqual({ ok: false, motivo: 'dopo_le_21' });
    expect(controllaFinestra('2026-07-15', ore('2026-07-15T18:59:00Z'))).toEqual({ ok: true });
    expect(controllaFinestra('2026-07-15', ore('2026-07-15T19:00:00Z'))).toEqual({ ok: false, motivo: 'dopo_le_21' });
  });
  it('date fuori finestra', () => {
    expect(controllaFinestra('2026-12-14', MATTINA)).toEqual({ ok: false, motivo: 'data_passata' });
    expect(controllaFinestra('2026-12-22', MATTINA)).toEqual({ ok: true }); // oggi + 7
    expect(controllaFinestra('2026-12-23', MATTINA)).toEqual({ ok: false, motivo: 'oltre_sette_giorni' });
    expect(controllaFinestra('2026-02-30', MATTINA)).toEqual({ ok: false, motivo: 'data_non_valida' });
    expect(controllaFinestra('15/12/2026', MATTINA)).toEqual({ ok: false, motivo: 'data_non_valida' });
  });
});

// ── Token ───────────────────────────────────────────────────────────────────

const SIT: Situazione = { giorno: G, tipo: 'cambio', alloggi: [A], priorita: [] };

describe('token HMAC', () => {
  it('deterministico: stessa situazione → stesso token', () => {
    expect(firmaToken(SIT, SEGRETO)).toBe(firmaToken({ ...SIT, alloggi: [{ ...A }] }, SEGRETO));
  });
  it('situazione diversa → token diverso', () => {
    const t = firmaToken(SIT, SEGRETO);
    expect(firmaToken({ ...SIT, giorno: '2026-12-16' }, SEGRETO)).not.toBe(t);
    expect(firmaToken({ ...SIT, alloggi: [B] }, SEGRETO)).not.toBe(t);
    expect(firmaToken({ giorno: G, tipo: 'carico', alloggi: [A, B, C], priorita: [A] }, SEGRETO)).not.toBe(t);
  });
  it('valido: si rilegge uguale', () => {
    expect(leggiToken(firmaToken(SIT, SEGRETO), SEGRETO)).toEqual({ situazione: SIT, scadenza: scadenzaLink(G) });
  });
  it('manomesso: firma, corpo o formato → null', () => {
    const t = firmaToken(SIT, SEGRETO);
    const [corpo, f] = t.split('.');
    const altroCorpo = Buffer.from(Buffer.from(corpo, 'base64url').toString().replace('Il Tulipano', 'Primo Piano')).toString('base64url');
    expect(leggiToken(`${altroCorpo}.${f}`, SEGRETO)).toBeNull();
    expect(leggiToken(`${corpo}.${f.slice(0, -2)}AA`, SEGRETO)).toBeNull();
    expect(leggiToken(`${corpo}`, SEGRETO)).toBeNull();
    expect(leggiToken(`${corpo}.${f}.x`, SEGRETO)).toBeNull();
    expect(leggiToken('', SEGRETO)).toBeNull();
    expect(leggiToken('x'.repeat(5000), SEGRETO)).toBeNull();
  });
  it('scadenza nel token falsificata (anche firmata) → rifiutata', async () => {
    const { createHmac } = await import('crypto');
    const corpo = Buffer.from(JSON.stringify({ v: 1, g: G, t: 'cambio', a: [[A.id, A.nome]], p: [], e: scadenzaLink(G) + 86400 })).toString('base64url');
    const f = createHmac('sha256', SEGRETO).update(corpo).digest('base64url');
    expect(leggiToken(`${corpo}.${f}`, SEGRETO)).toBeNull();
  });
  it('separazione e rotazione delle chiavi: un altro segreto non verifica', () => {
    expect(leggiToken(firmaToken(SIT, SEGRETO), ALTRO_SEGRETO)).toBeNull();
  });
  it('segreto mancante o corto: niente firma, niente verifica', () => {
    expect(() => firmaToken(SIT, '')).toThrow();
    expect(() => firmaToken(SIT, 'corto')).toThrow();
    expect(leggiToken(firmaToken(SIT, SEGRETO), '')).toBeNull();
  });
  it('il token non contiene numero né testo del messaggio', () => {
    const json = Buffer.from(firmaToken(SIT, SEGRETO).split('.')[0], 'base64url').toString();
    expect(json).not.toContain('mamma');
    expect(json).not.toContain('wa.me');
    expect(Object.keys(JSON.parse(json)).sort()).toEqual(['a', 'e', 'g', 'p', 't', 'v']); // solo dati della situazione
  });
  it('confrontoSicuro: chiave giusta sì, sbagliata/vuota/corta no', () => {
    expect(confrontoSicuro(SEGRETO, SEGRETO)).toBe(true);
    expect(confrontoSicuro(ALTRO_SEGRETO, SEGRETO)).toBe(false);
    expect(confrontoSicuro('', SEGRETO)).toBe(false);
    expect(confrontoSicuro('x', 'x')).toBe(false); // chiave configurata troppo corta = mai valida
    expect(confrontoSicuro('è'.repeat(44), SEGRETO)).toBe(false); // stessi caratteri, byte diversi: nessuna eccezione
  });
});

// ── Route di generazione ────────────────────────────────────────────────────

function dip(over: Partial<DipendenzeGenera> = {}, prenotazioni: PrenotazioneGiorno[] = [p(A, '2026-12-12', G), p(A, G, '2026-12-18')]) {
  return {
    prenotazioniDelGiorno: vi.fn(async () => prenotazioni),
    alloggiAttivi: vi.fn(async () => ATTIVI),
    prenotaLink: vi.fn(async () => 'nuova' as const),
    segretoToken: SEGRETO,
    baseUrl: 'https://esempio.test',
    adesso: MATTINA,
    ...over,
  } satisfies DipendenzeGenera;
}

describe('generaLinkMamma', () => {
  it('situazione vera → testo + link firmato, registrato nel tetto', async () => {
    const d = dip();
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, d);
    expect(r.status).toBe(200);
    expect(r.body.testo).toContain('al Tulipano');
    expect(String(r.body.link)).toMatch(/^https:\/\/esempio\.test\/api\/wa\/mamma\?t=[\w-]+\.[\w-]+$/);
    expect(r.body.scade_alle).toBe('2026-12-15T20:00:00.000Z');
    expect(d.prenotaLink).toHaveBeenCalledWith(G, 'cambio', [A], []);
  });
  it('stessa situazione → stesso link (anche con id al posto del nome e in ordine diverso)', async () => {
    const pren = [p(A, '2026-12-12', G), p(A, G, '2026-12-18'), p(B, '2026-12-13', G), p(B, G, '2026-12-17')];
    const r1 = await generaLinkMamma({ data: G, tipo: 'carico', alloggi: ['Il Tulipano', 'Primo Piano'] }, dip({}, pren));
    const r2 = await generaLinkMamma({ data: G, tipo: 'carico', alloggi: [B.id, 'il tulipano'] }, dip({ prenotaLink: vi.fn(async () => 'gia_registrata' as const) }, pren));
    expect(r1.body.link).toBeTruthy();
    expect(r2.body.link).toBe(r1.body.link);
    expect(r2.body.registrazione).toBe('gia_registrata');
  });
  it('prenotazione modificata → nuova situazione, nuovo link', async () => {
    const r1 = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip());
    const r2 = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Primo Piano'] }, dip({}, [p(B, '2026-12-12', G), p(B, G, '2026-12-18')]));
    expect(r2.body.link).toBeTruthy();
    expect(r2.body.link).not.toBe(r1.body.link);
  });
  it('situazione non più vera → 409 con la situazione attuale, niente link né tetto', async () => {
    const d = dip({}, [p(A, '2026-12-12', G), p(A, G, '2026-12-18'), p(B, '2026-12-13', G), p(B, G, '2026-12-17')]);
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, d);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ errore: 'situazione_diversa', attuale: { tipo: 'carico', alloggi: ['Il Tulipano', 'Primo Piano'] } });
    expect(d.prenotaLink).not.toHaveBeenCalled();
  });
  it('nessuna situazione (pulizia ordinaria) → 409', async () => {
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({}, [p(A, '2026-12-12', G)]));
    expect(r).toMatchObject({ status: 409, body: { errore: 'nessuna_situazione' } });
  });
  it('validazione: tipo, alloggi, date', async () => {
    const d = dip();
    expect((await generaLinkMamma({ data: G, tipo: 'manuale', alloggi: ['Il Tulipano'] }, d)).status).toBe(400);
    expect((await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: [] }, d)).status).toBe(400);
    expect((await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: 'Il Tulipano,' }, d)).status).toBe(400);
    expect((await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: [42] }, d)).status).toBe(400);
    expect((await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Villa Inesistente'] }, d)).body.errore).toBe('alloggio_sconosciuto_o_inattivo');
    expect((await generaLinkMamma({ data: '2026-12-14', tipo: 'cambio', alloggi: ['Il Tulipano'] }, d)).body.errore).toBe('data_passata');
    expect((await generaLinkMamma({ data: '2026-12-30', tipo: 'cambio', alloggi: ['Il Tulipano'] }, d)).body.errore).toBe('oltre_sette_giorni');
    expect((await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({ adesso: ore('2026-12-15T20:30:00Z') }))).body.errore).toBe('dopo_le_21');
    expect(d.prenotaLink).not.toHaveBeenCalled();
  });
  it('alloggio inattivo → rifiutato', async () => {
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({ alloggiAttivi: vi.fn(async () => [B, C]) }));
    expect(r.body.errore).toBe('alloggio_sconosciuto_o_inattivo');
  });
  it('un parametro «telefono» o «destinatario» nella richiesta è ignorato', async () => {
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'], telefono: '3999999999', destinatario: 'x' } as never, dip());
    expect(JSON.stringify(r.body)).not.toContain('3999999999');
    const token = new URL(String(r.body.link)).searchParams.get('t')!;
    expect(Buffer.from(token.split('.')[0], 'base64url').toString()).not.toContain('3999999999');
  });
  it('tetto raggiunto → testo completo, nessun link', async () => {
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({ prenotaLink: vi.fn(async () => 'tetto_raggiunto' as const) }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ link: null, motivo: 'tetto_giornaliero_raggiunto' });
    expect(r.body.testo).toContain('Ciao mamma');
  });
  it('errore del registro (database) → testo completo, nessun link', async () => {
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({ prenotaLink: vi.fn(async () => { throw new Error('connessione persa'); }) }));
    expect(r.body).toMatchObject({ ok: true, link: null, motivo: 'link_non_disponibile' });
    expect(r.body.testo).toContain('Ciao mamma');
  });
  it('errore del database nella verifica → 503, nessun link, niente dettagli', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip({ prenotazioniDelGiorno: vi.fn(async () => { throw new Error('postgresql://u:SEGRETO@host'); }) }));
    expect(r).toMatchObject({ status: 503, body: { ok: false, errore: 'database_non_disponibile' } });
    expect(JSON.stringify(r.body) + JSON.stringify(err.mock.calls)).not.toContain('SEGRETO');
  });
  it('WA_TOKEN_SECRET mancante → testo completo, nessun link, nessun consumo del tetto', async () => {
    const d = dip({ segretoToken: undefined });
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, d);
    expect(r.body).toMatchObject({ link: null, motivo: 'link_non_configurato' });
    expect(r.body.testo).toContain('Ciao mamma');
    expect(d.prenotaLink).not.toHaveBeenCalled();
  });
  it('i log contengono solo esiti: niente testo, token o link', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const r = await generaLinkMamma({ data: G, tipo: 'cambio', alloggi: ['Il Tulipano'] }, dip());
    const scritto = JSON.stringify(log.mock.calls);
    expect(scritto).not.toContain('mamma ❤️');
    expect(scritto).not.toContain(String(r.body.link).split('t=')[1]);
  });
});

// ── Route di apertura ───────────────────────────────────────────────────────

describe('apriLinkMamma', () => {
  const token = firmaToken(SIT, SEGRETO);
  const dA = (over = {}) => ({ segretoToken: SEGRETO, telefono: TEL, adesso: MATTINA, ...over });

  it('valido → redirect a wa.me col numero fisso e il testo', () => {
    const e = apriLinkMamma(token, {}, dA());
    expect(e.tipo).toBe('redirect');
    const u = new URL((e as { url: string }).url);
    expect(u.host).toBe('wa.me');
    expect(u.pathname).toBe('/393330000000');
    expect(u.searchParams.get('text')).toContain('al Tulipano');
  });
  it('scaduto (dopo le 21:00) → testo originale, nessun redirect', () => {
    const e = apriLinkMamma(token, {}, dA({ adesso: ore('2026-12-15T20:00:00Z') }));
    expect(e).toMatchObject({ tipo: 'testo', motivo: 'scaduto' });
    expect((e as { testo: string }).testo).toContain('al Tulipano');
  });
  it('scaduto da giorni → testo con giorno e data, non «oggi»', () => {
    const e = apriLinkMamma(token, {}, dA({ adesso: ore('2026-12-18T09:00:00Z') }));
    expect((e as { testo: string }).testo).toContain('martedì 15/12');
  });
  it('manomesso → errore generico, nessun contenuto', () => {
    const e = apriLinkMamma(token.slice(0, -3) + 'abc', {}, dA());
    expect(e).toEqual({ tipo: 'errore', status: 400 });
    expect(paginaErrore()).not.toContain('Tulipano');
  });
  it('token mancante → errore generico', () => {
    expect(apriLinkMamma(null, {}, dA())).toEqual({ tipo: 'errore', status: 400 });
  });
  it('MAMMA_TELEFONO mancante o non valido → pagina col testo', () => {
    expect(apriLinkMamma(token, {}, dA({ telefono: undefined }))).toMatchObject({ tipo: 'testo', motivo: 'whatsapp_non_configurato' });
    expect(apriLinkMamma(token, {}, dA({ telefono: 'abc' }))).toMatchObject({ tipo: 'testo', motivo: 'whatsapp_non_configurato' });
  });
  it('WA_TOKEN_SECRET mancante → errore, nessun contenuto', () => {
    expect(apriLinkMamma(token, {}, dA({ segretoToken: undefined }))).toEqual({ tipo: 'errore', status: 503 });
  });
  it('rotazione di WA_TOKEN_SECRET: i link vecchi non si aprono più', () => {
    expect(apriLinkMamma(token, {}, dA({ segretoToken: ALTRO_SEGRETO }))).toEqual({ tipo: 'errore', status: 400 });
  });
  it('?testo=1 → solo il testo da copiare', () => {
    expect(apriLinkMamma(token, { soloTesto: true }, dA())).toMatchObject({ tipo: 'testo', motivo: 'solo_testo' });
  });
  it('la pagina col testo è copiabile ed esce con caratteri sicuri', () => {
    const html = paginaTesto('Ciao <b>"mamma"</b> & co', 'scaduto');
    expect(html).toContain('<textarea id="t" readonly>Ciao &lt;b&gt;&quot;mamma&quot;&lt;/b&gt; &amp; co</textarea>');
    expect(html).toContain('Copia il messaggio');
    expect(html).not.toContain('<b>');
  });
});

// ── Chiave Muse: solo header x-muse-key ─────────────────────────────────────

describe('autorizzatoMuse: MUSE_WA_LINK_KEY solo nell\'header', () => {
  const CHIAVE = 'chiave-muse-di-prova-lunga-almeno-32-caratteri';
  const URL_BASE = 'https://esempio.test/api/muse/wa-mamma-link?data=2026-12-15&tipo=cambio&alloggi=Il%20Tulipano';
  const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

  it('header giusto → autorizzato', () => {
    expect(autorizzatoMuse(req(URL_BASE, { 'x-muse-key': CHIAVE }), CHIAVE)).toBe(true);
  });
  it('chiave giusta nel parametro ?k= → NON accettata', () => {
    expect(autorizzatoMuse(req(`${URL_BASE}&k=${CHIAVE}`), CHIAVE)).toBe(false);
  });
  it.each(['k', 'key', 'chiave', 'x-muse-key', 'muse_key'])('chiave giusta nel parametro ?%s= → NON accettata', (nome) => {
    expect(autorizzatoMuse(req(`${URL_BASE}&${nome}=${encodeURIComponent(CHIAVE)}`), CHIAVE)).toBe(false);
  });
  it('header mancante, sbagliato, vuoto o in un altro header → rifiutato', () => {
    expect(autorizzatoMuse(req(URL_BASE), CHIAVE)).toBe(false);
    expect(autorizzatoMuse(req(URL_BASE, { 'x-muse-key': CHIAVE + 'x' }), CHIAVE)).toBe(false);
    expect(autorizzatoMuse(req(URL_BASE, { 'x-muse-key': '' }), CHIAVE)).toBe(false);
    expect(autorizzatoMuse(req(URL_BASE, { authorization: `Bearer ${CHIAVE}` }), CHIAVE)).toBe(false);
  });
  it('MUSE_WA_LINK_KEY non configurata o corta → nessuno è autorizzato', () => {
    expect(autorizzatoMuse(req(URL_BASE, { 'x-muse-key': '' }), undefined)).toBe(false);
    expect(autorizzatoMuse(req(URL_BASE, { 'x-muse-key': 'corta' }), 'corta')).toBe(false);
  });
  it('non scrive nulla nei log', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    autorizzatoMuse(req(`${URL_BASE}&k=${CHIAVE}`, { 'x-muse-key': 'sbagliata' }), CHIAVE);
    autorizzatoMuse(req(URL_BASE, { 'x-muse-key': CHIAVE }), CHIAVE);
    expect(log).not.toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
  it('la route legge la chiave solo con autorizzatoMuse e risponde 401 senza dettagli', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/app/api/muse/wa-mamma-link/route.ts'), 'utf8');
    const codice = src.replace(/^\s*\/\/.*$/gm, '');
    expect(codice).not.toMatch(/searchParams\.get\(\s*['"]k['"]\s*\)/);
    expect(codice).toContain('autorizzatoMuse(req, process.env.MUSE_WA_LINK_KEY)');
    expect(codice).toContain("{ ok: false, error: 'Non autorizzato' }, { status: 401");
    expect(codice).not.toMatch(/console\.(log|error|warn)\([^)]*MUSE_WA_LINK_KEY/);
  });
});

// ── Deduplicazione: chiave del registro e link coincidono 1:1 ───────────────

describe('deduplicazione: stessa chiave ⇔ stesso link', () => {
  const G2 = '2026-12-16';
  const tre = [p(A, '2026-12-12', G2), p(B, '2026-12-13', G2), p(C, '2026-12-10', G2)];
  const conArrivo = (al: { id: string; nome: string }, base = tre) => [...base, p(al, G2, '2026-12-20')];
  const rinomina = (lista: PrenotazioneGiorno[], id: string, nome: string) => lista.map((x) => (x.alloggioId === id ? { ...x, alloggio: nome } : x));

  async function genera(pren: PrenotazioneGiorno[], alloggi: string[], attivi = ATTIVI) {
    const d = dip({ alloggiAttivi: vi.fn(async () => attivi) }, pren);
    const r = await generaLinkMamma({ data: G2, tipo: 'carico', alloggi }, d);
    const [, tipo, all, pri] = ((d.prenotaLink as unknown as { mock: { calls: unknown[][] } }).mock.calls[0] ?? []) as unknown as [string, string, { id: string; nome: string }[], { id: string; nome: string }[]];
    return { link: r.body.link as string, testo: r.body.testo as string, chiave: chiaveSituazionePulizie(G2, tipo, all, pri) };
  }
  const NOMI = ['Il Tulipano', 'Primo Piano', 'Secondo Piano'];

  it('stessa situazione ripetuta → stessa chiave e stesso link', async () => {
    const x = await genera(conArrivo(B), NOMI);
    const y = await genera(conArrivo(B), NOMI);
    expect(y.chiave).toBe(x.chiave);
    expect(y.link).toBe(x.link);
  });
  it('ordine diverso degli stessi dati (prenotazioni e alloggi richiesti) → stessa chiave e stesso link', async () => {
    const x = await genera(conArrivo(B), NOMI);
    const y = await genera([...conArrivo(B)].reverse(), [...NOMI].reverse());
    expect(y.chiave).toBe(x.chiave);
    expect(y.link).toBe(x.link);
  });
  it('alloggio prioritario diverso → chiave nuova, link nuovo, testo nuovo', async () => {
    const x = await genera(conArrivo(B), NOMI);
    const y = await genera(conArrivo(C), NOMI);
    expect(y.chiave).not.toBe(x.chiave);
    expect(y.link).not.toBe(x.link);
    expect(x.testo).toContain('parti da Primo Piano');
    expect(y.testo).toContain('parti da Secondo Piano');
  });
  it('nome dell\'alloggio cambiato → chiave nuova e link nuovo (nessuna collisione)', async () => {
    const x = await genera(conArrivo(B), NOMI);
    const nuovi = ATTIVI.map((a) => (a.id === C.id ? { ...a, nome: 'Secondo Piano Deluxe' } : a));
    const y = await genera(rinomina(conArrivo(B), C.id, 'Secondo Piano Deluxe'), ['Il Tulipano', 'Primo Piano', 'Secondo Piano Deluxe'], nuovi);
    expect(y.chiave).not.toBe(x.chiave);
    expect(y.link).not.toBe(x.link);
    expect(y.testo).toContain('Secondo Piano Deluxe');
  });
  it('su molte varianti, due chiavi sono uguali se e solo se i link sono uguali', async () => {
    const varianti = [
      await genera(conArrivo(B), NOMI), await genera(conArrivo(B), NOMI), await genera(conArrivo(C), NOMI),
      await genera(conArrivo(A), NOMI), await genera([...conArrivo(B), p(C, G2, '2026-12-21')], NOMI), await genera(tre, NOMI),
      await genera([...tre].reverse(), [...NOMI].reverse()),
      await genera(rinomina(tre, A.id, 'Tulipano'), ['Tulipano', 'Primo Piano', 'Secondo Piano'], ATTIVI.map((a) => (a.id === A.id ? { ...a, nome: 'Tulipano' } : a))),
    ];
    for (const v of varianti) for (const w of varianti) expect(v.chiave === w.chiave).toBe(v.link === w.link);
    expect(new Set(varianti.map((v) => v.chiave)).size).toBe(6);
  });
  it('il token ha un ordine fisso anche se i dati arrivano in ordine diverso', () => {
    const s1: Situazione = { giorno: G2, tipo: 'carico', alloggi: [A, B, C], priorita: [B, C] };
    const s2: Situazione = { giorno: G2, tipo: 'carico', alloggi: [C, A, B], priorita: [C, B] };
    expect(firmaToken(s2, SEGRETO)).toBe(firmaToken(s1, SEGRETO));
  });
});
