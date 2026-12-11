// Pacchetto B (11/12/2026): messaggi agli ospiti centralizzati. Test puri (nessun database, nessun invio).
// Dati finti: nessun nome, telefono, password o link reale.
import { describe, it, expect } from 'vitest';
import {
  pianifica, riepilogoSoggiorno, type AttivitaEsistente, type EventoRegola, type Operazione, type Regola, type Soggiorno,
} from '../src/lib/regole';
import { MODELLI_PREDEFINITI, transizioneAttivitaAmmessa } from '../src/lib/db/regole';
import {
  MODELLI_FASE, RIGA_CANCELLAZIONE_GRATUITA, RIGA_LAST_MINUTE, condizioneCancellazione, erroreCampiAlloggio, istanteArrivo,
  pulisciTesto, riempiModelloFase, rigaCancellazionePreventivo, statoInvioAttivita, statoInvioConferma, statoInvioPreventivo, testoConferma, testoPreventivo,
  type DatiAlloggioMessaggi,
} from '../src/lib/messaggiOspite';
import { formattaBloccoConferme, momentoIstruzioni } from '../src/lib/db/messaggiOspite';

// ── Dati finti ───────────────────────────────────────────────────────────────

const ALLOGGIO_SELF: DatiAlloggioMessaggi = {
  nome: 'Il Tulipano', indirizzo: 'Via Prova 1, Città Finta', haSelfCheckin: true, emoji: '🌷', messaggioGuida: null,
  checkinGuideUrl: 'https://esempio.test/checkin', infoGuideUrl: 'https://esempio.test/info', linkRecensione: 'https://esempio.test/recensione',
  istruzioniAccesso: 'Cassetta a destra del portone (codice finto)', parcheggio: null, referenteCheckin: null,
  wifiSsid: 'ReteFinta', wifiPassword: 'password-finta',
};
const ALLOGGIO_REFERENTE: DatiAlloggioMessaggi = {
  ...ALLOGGIO_SELF, nome: 'Primo Piano', haSelfCheckin: false, istruzioniAccesso: null, wifiSsid: null, wifiPassword: null,
  referenteCheckin: 'Persona Finta, che consegna le chiavi di persona', linkRecensione: null, parcheggio: 'Parcheggio libero in strada',
};

const REGOLE: Regola[] = MODELLI_PREDEFINITI.filter((m) => m.fase).map((m) => ({
  id: `R-${m.fase}-${m.condizione ?? 'tutti'}`, nome: m.nome, attiva: true, evento: m.evento as EventoRegola, offsetGiorni: m.offsetGiorni,
  ora: m.ora, azione: 'Messaggio ospite', modello: m.modello, alloggioId: null, canale: null, minNotti: null,
  condizione: m.condizione ?? null, fase: m.fase,
}));

const CONFERMATA_PRESTO = new Date('2026-12-01T09:00:00Z');
const soggiorno = (o: Partial<Soggiorno> = {}): Soggiorno => ({
  prenotazioneId: 'P1', alloggioId: 'A1', alloggioNome: 'Il Tulipano', checkin: '2026-12-20', checkout: '2026-12-22',
  canale: 'Diretto', ospiteNome: 'Ospite', ospiteCognome: 'Finto', telefono: '+39 300 0000000', creatoIl: CONFERMATA_PRESTO,
  confermataIl: CONFERMATA_PRESTO, stato: 'Attiva', numeroOspiti: 2, haSelfCheckin: true,
  documentiCaricati: true, caparraIncassata: true, saldoResiduo: 130, ...o,
});
const extraPer = (a: DatiAlloggioMessaggi) => () => ({ alloggio: a });

/** Applica le operazioni come farebbe il database (per provare idempotenza e modifiche successive). */
let contatore = 0;
function applica(esistenti: AttivitaEsistente[], ops: Operazione[]): AttivitaEsistente[] {
  const out = esistenti.map((e) => ({ ...e }));
  for (const o of ops) {
    if (o.tipo === 'annulla') { out.find((e) => e.id === o.id)!.stato = 'Annullata'; continue; }
    const e = o.id ? out.find((x) => x.id === o.id) : undefined;
    const campi = { regolaId: o.regolaId, alloggioId: o.alloggioId, checkin: o.checkin, scadenza: o.scadenza, testo: o.testo, prenotazioneId: o.prenotazioneId };
    if (e) Object.assign(e, campi, o.stato ? { stato: o.stato } : {});
    else out.push({ id: `T${++contatore}`, ...campi, stato: o.stato ?? 'Da fare' });
  }
  return out;
}
function giro(s: Soggiorno[], adesso: Date, esistenti: AttivitaEsistente[] = [], a = ALLOGGIO_SELF, regole = REGOLE) {
  const ops = pianifica({ regole, soggiorni: s, esistenti, adesso, extra: extraPer(a) });
  return { ops, dopo: applica(esistenti, ops) };
}
const fase = (es: AttivitaEsistente[], f: string) => es.filter((e) => e.regolaId.startsWith(`R-${f}-`));
const roma = (d: Date) => d.toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

// ── Regola delle 48 ore ──────────────────────────────────────────────────────

describe('regola delle 48 ore (dal momento della conferma all\'arrivo alle 15:00)', () => {
  const arrivo = istanteArrivo('2026-12-20'); // 20/12 15:00 ora italiana
  it('l\'arrivo è il giorno di check-in alle 15:00 ora italiana', () => {
    expect(roma(arrivo)).toBe('20/12, 15:00');
  });
  it('confermata oltre 48 ore prima: cancellazione gratuita', () => {
    expect(condizioneCancellazione(new Date(arrivo.getTime() - 49 * 3600_000), '2026-12-20')).toBe('gratuita');
  });
  it('confermata esattamente 48 ore prima: last minute', () => {
    expect(condizioneCancellazione(new Date(arrivo.getTime() - 48 * 3600_000), '2026-12-20')).toBe('last-minute');
  });
  it('confermata 47 ore prima: last minute', () => {
    expect(condizioneCancellazione(new Date(arrivo.getTime() - 47 * 3600_000), '2026-12-20')).toBe('last-minute');
  });
  it('preventivo creato prima delle 48 ore e confermato entro le 48 ore: decide la conferma', () => {
    const creatoPreventivo = new Date(arrivo.getTime() - 5 * 24 * 3600_000);
    const confermata = new Date(arrivo.getTime() - 47 * 3600_000);
    // nel preventivo: solo la regola generale, senza promettere la condizione definitiva
    const rigaPrev = rigaCancellazionePreventivo('2026-12-20', creatoPreventivo);
    expect(rigaPrev).toContain('fino a 48 ore prima dell\'arrivo');
    expect(rigaPrev).toContain('la condizione definitiva è indicata nella conferma');
    // nella conferma: last minute, perché conta il momento della conferma
    const { testo } = testoConferma(datiConferma({ confermataIl: confermata }), momentoIstruzioni('2026-12-20'));
    expect(testo).toContain(RIGA_LAST_MINUTE);
    expect(testo).not.toContain(RIGA_CANCELLAZIONE_GRATUITA);
  });
  it('preventivo fatto quando mancano già meno di 48 ore: dice subito che è last minute', () => {
    expect(rigaCancellazionePreventivo('2026-12-20', new Date(arrivo.getTime() - 10 * 3600_000))).toBe('Prenotazione last minute: non è prevista la cancellazione gratuita.');
  });
});

// ── Conferma ─────────────────────────────────────────────────────────────────

function datiConferma(o: Partial<Parameters<typeof testoConferma>[0]> = {}): Parameters<typeof testoConferma>[0] {
  return {
    ospiteNome: 'Ospite', alloggio: ALLOGGIO_SELF, checkin: '2026-12-20', checkout: '2026-12-22', numeroOspiti: 2, canale: 'Diretto',
    lordo: 180, caparraRicevuta: 50, versato: 50, confermataIl: CONFERMATA_PRESTO, linkConferma: 'https://gestionale.test/conferma', ...o,
  };
}

describe('conferma prenotazione (testo approvato §6.2)', () => {
  it('diretta, oltre 48 ore: date lunghe, orari standard, totale, caparra e saldo, cancellazione gratuita', () => {
    const { testo, mancanti } = testoConferma(datiConferma(), momentoIstruzioni('2026-12-20'));
    expect(mancanti).toEqual([]);
    expect(testo).toBe([
      'Ciao Ospite 👋',
      'La tua prenotazione a Il Tulipano è confermata 🏡',
      '📅 Arrivo: 20 dicembre 2026 dalle 15:00',
      '📅 Partenza: 22 dicembre 2026 entro le 10:00',
      '👥 2 ospiti',
      '💶 Totale: 180 €',
      '💳 Caparra ricevuta: 50 € · Saldo all\'arrivo: 130 €',
      RIGA_CANCELLAZIONE_GRATUITA,
      '📄 Conferma: https://gestionale.test/conferma',
      'Il giorno prima dell\'arrivo ti mando le istruzioni per il check-in. A presto!',
    ].join('\n'));
  });
  it('No Tax: Raffaele incassa direttamente, quindi totale, caparra e riga delle 48 ore restano', () => {
    const { testo } = testoConferma(datiConferma({ canale: 'No Tax' }), momentoIstruzioni('2026-12-20'));
    expect(testo).toContain('💶 Totale: 180 €');
    expect(testo).toContain('Caparra ricevuta');
    expect(testo).toContain(RIGA_CANCELLAZIONE_GRATUITA);
  });
  it('Booking: niente righe di pagamento diretto', () => {
    const { testo } = testoConferma(datiConferma({ canale: 'Booking' }), momentoIstruzioni('2026-12-20'));
    expect(testo).not.toMatch(/Totale|Caparra|Saldo/);
  });
  it('canale senza incasso diretto (Airbnb): niente totale, caparra né riga delle 48 ore (vale la piattaforma)', () => {
    const { testo } = testoConferma(datiConferma({ canale: 'Airbnb' }), momentoIstruzioni('2026-12-20'));
    expect(testo).not.toContain('Totale');
    expect(testo).not.toContain('Caparra');
    expect(testo).not.toContain('Cancellazione');
    expect(testo).not.toContain('last minute');
  });
  it('senza caparra ricevuta: la riga caparra/saldo si omette, nessun segnaposto visibile', () => {
    const { testo } = testoConferma(datiConferma({ caparraRicevuta: 0, versato: 0 }), momentoIstruzioni('2026-12-20'));
    expect(testo).not.toContain('Caparra');
    expect(testo).not.toMatch(/[{}[\]]/);
  });
  it('confermata il giorno stesso: last minute e niente "il giorno prima ti mando le istruzioni"', () => {
    const { testo } = testoConferma(datiConferma({ confermataIl: new Date('2026-12-20T08:00:00Z') }), momentoIstruzioni('2026-12-20'));
    expect(testo).toContain(RIGA_LAST_MINUTE);
    expect(testo).not.toContain('Il giorno prima');
  });
});

// ── Matrice notti e tempistiche ──────────────────────────────────────────────

describe('tempistiche per numero di notti (Europe/Rome)', () => {
  const adesso = new Date('2026-12-05T10:00:00Z');
  const orari = (checkout: string) => {
    const { dopo } = giro([soggiorno({ checkout })], adesso);
    return Object.fromEntries(['promemoria', 'istruzioni', 'durante', 'ringraziamento', 'recensione']
      .map((f) => [f, fase(dopo, f).map((e) => `${e.stato} ${roma(e.scadenza)}`)]));
  };
  it('1 notte: tutto tranne "durante" (la mattina dopo è già la partenza)', () => {
    expect(orari('2026-12-21')).toEqual({
      promemoria: ['Da fare 18/12, 10:00'], istruzioni: ['Da fare 19/12, 10:00'], durante: [],
      ringraziamento: ['Da fare 22/12, 10:00'], recensione: ['Da fare 24/12, 10:00'],
    });
  });
  it('2 notti: anche "durante" la mattina dopo la prima notte', () => {
    expect(orari('2026-12-22')).toEqual({
      promemoria: ['Da fare 18/12, 10:00'], istruzioni: ['Da fare 19/12, 10:00'], durante: ['Da fare 21/12, 10:00'],
      ringraziamento: ['Da fare 23/12, 10:00'], recensione: ['Da fare 25/12, 10:00'],
    });
  });
  it('3 o più notti: tutte le fasi', () => {
    expect(orari('2026-12-25').durante).toEqual(['Da fare 21/12, 10:00']);
    expect(orari('2026-12-25').recensione).toEqual(['Da fare 28/12, 10:00']);
  });
});

describe('last minute e conferme tardive', () => {
  it('confermata a meno di 48 ore: promemoria saltato senza recupero, istruzioni programmate a −1 giorno', () => {
    const conf = new Date('2026-12-18T16:00:00Z'); // 18/12 17:00, dopo il promemoria (18/12 10:00)
    const { dopo } = giro([soggiorno({ creatoIl: conf, confermataIl: conf })], conf);
    expect(fase(dopo, 'promemoria').map((e) => e.stato)).toEqual(['Saltata']);
    expect(fase(dopo, 'istruzioni').map((e) => `${e.stato} ${roma(e.scadenza)}`)).toEqual(['Da fare 19/12, 10:00']);
  });
  it('confermata dopo −1 giorno alle 10: istruzioni subito (messaggio distinto dalla conferma)', () => {
    const conf = new Date('2026-12-19T15:00:00Z'); // 19/12 16:00
    const { dopo } = giro([soggiorno({ creatoIl: conf, confermataIl: conf })], conf);
    expect(fase(dopo, 'istruzioni')[0]).toMatchObject({ stato: 'Da fare', scadenza: conf });
    expect(fase(dopo, 'promemoria')[0].stato).toBe('Saltata');
  });
  it('confermata il giorno stesso dell\'arrivo (mattina): istruzioni subito, promemoria saltato', () => {
    const conf = new Date('2026-12-20T08:30:00Z');
    const { dopo } = giro([soggiorno({ creatoIl: conf, confermataIl: conf })], conf);
    expect(fase(dopo, 'istruzioni')[0]).toMatchObject({ stato: 'Da fare', scadenza: conf });
    expect(fase(dopo, 'promemoria')[0].stato).toBe('Saltata');
  });
  it('confermata dopo le 15:00 del giorno di arrivo: istruzioni subito e conferma last minute', () => {
    const conf = new Date('2026-12-20T17:00:00Z'); // 18:00 italiane
    const { dopo } = giro([soggiorno({ creatoIl: conf, confermataIl: conf })], conf);
    expect(fase(dopo, 'istruzioni')[0]).toMatchObject({ stato: 'Da fare', scadenza: conf });
    expect(condizioneCancellazione(conf, '2026-12-20')).toBe('last-minute');
  });
  it('riconciliazione in ritardo ma conferma precedente: il promemoria si recupera solo in giornata', () => {
    const s = soggiorno(); // confermata il 01/12
    expect(fase(giro([s], new Date('2026-12-18T12:00:00Z')).dopo, 'promemoria')[0].stato).toBe('Da fare');
    expect(fase(giro([s], new Date('2026-12-19T08:00:00Z')).dopo, 'promemoria')[0].stato).toBe('Saltata');
  });
});

// ── Modifiche, prolungamenti, accorciamenti, cancellazioni ───────────────────

describe('modifiche della prenotazione', () => {
  const adesso = new Date('2026-12-05T10:00:00Z');
  it('cambio date: le attività aperte si spostano (stessa riga), nessun duplicato', () => {
    const prima = giro([soggiorno()], adesso).dopo;
    const { ops, dopo } = giro([soggiorno({ checkin: '2026-12-27', checkout: '2026-12-29' })], adesso, prima);
    expect(ops.filter((o) => o.tipo === 'scrivi' && !o.id)).toEqual([]); // nessuna riga nuova
    expect(fase(dopo, 'istruzioni').map((e) => `${e.checkin} ${roma(e.scadenza)}`)).toEqual(['2026-12-27 26/12, 10:00']);
    expect(dopo.filter((e) => e.stato !== 'Annullata')).toHaveLength(prima.length);
  });
  it('cambio date dopo l\'invio: una fase già "Inviata" non si rimanda mai', () => {
    const prima = giro([soggiorno()], adesso).dopo.map((e) => (e.regolaId.startsWith('R-istruzioni-') ? { ...e, stato: 'Fatta' as const } : e));
    const { ops, dopo } = giro([soggiorno({ checkin: '2026-12-27', checkout: '2026-12-29' })], adesso, prima);
    expect(fase(dopo, 'istruzioni')).toHaveLength(1);
    expect(fase(dopo, 'istruzioni')[0]).toMatchObject({ stato: 'Fatta', checkin: '2026-12-20' });
    expect(ops.some((o) => o.tipo === 'scrivi' && o.regolaId.startsWith('R-istruzioni-'))).toBe(false);
  });
  it('prolungamento da 1 a 3 notti: nasce "durante"', () => {
    const prima = giro([soggiorno({ checkout: '2026-12-21' })], adesso).dopo;
    expect(fase(prima, 'durante')).toEqual([]);
    const { dopo } = giro([soggiorno({ checkout: '2026-12-23' })], adesso, prima);
    expect(fase(dopo, 'durante').map((e) => e.stato)).toEqual(['Da fare']);
    expect(fase(dopo, 'ringraziamento').map((e) => roma(e.scadenza))).toEqual(['24/12, 10:00']);
  });
  it('accorciamento a 1 notte: "durante" si annulla, ringraziamento e recensione si spostano', () => {
    const prima = giro([soggiorno({ checkout: '2026-12-23' })], adesso).dopo;
    const { dopo } = giro([soggiorno({ checkout: '2026-12-21' })], adesso, prima);
    expect(fase(dopo, 'durante').map((e) => e.stato)).toEqual(['Annullata']);
    expect(fase(dopo, 'recensione').map((e) => `${e.stato} ${roma(e.scadenza)}`)).toEqual(['Da fare 24/12, 10:00']);
  });
  it('cancellazione: tutte le attività aperte si annullano, quelle inviate restano', () => {
    const prima = giro([soggiorno()], adesso).dopo.map((e) => (e.regolaId.startsWith('R-promemoria-') ? { ...e, stato: 'Fatta' as const } : e));
    const { dopo } = giro([], adesso, prima);
    expect(fase(dopo, 'promemoria')[0].stato).toBe('Fatta');
    expect(dopo.filter((e) => !e.regolaId.startsWith('R-promemoria-')).every((e) => e.stato === 'Annullata')).toBe(true);
  });
  it('"In attesa di conferma": nessun messaggio all\'ospite; diventata Attiva, si preparano', () => {
    expect(giro([soggiorno({ stato: 'In attesa di conferma' })], adesso).dopo).toEqual([]);
    const conf = new Date('2026-12-06T10:00:00Z');
    const { dopo } = giro([soggiorno({ confermataIl: conf })], conf);
    expect(dopo.length).toBeGreaterThan(0);
  });
});

// ── Duplicati e idempotenza ──────────────────────────────────────────────────

describe('duplicati e riconciliazione', () => {
  it('idempotente: il secondo giro non produce operazioni', () => {
    const adesso = new Date('2026-12-05T10:00:00Z');
    const { dopo } = giro([soggiorno()], adesso);
    expect(giro([soggiorno()], adesso, dopo).ops).toEqual([]);
  });
  it('una sola attività per fase e prenotazione (una sola regola istruzioni con due varianti)', () => {
    const { dopo } = giro([soggiorno()], new Date('2026-12-05T10:00:00Z'));
    expect(fase(dopo, 'istruzioni')).toHaveLength(1);
    expect(fase(dopo, 'istruzioni')[0].regolaId).toBe('R-istruzioni-tutti');
    const keys = dopo.map((e) => `${e.regolaId}|${e.prenotazioneId}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it('stesse date di una prenotazione cancellata: si riusa la sua riga invece di violare l\'unicità', () => {
    const adesso = new Date('2026-12-05T10:00:00Z');
    const vecchia = giro([soggiorno({ prenotazioneId: 'P-vecchia' })], adesso).dopo;
    const dopoCanc = giro([], adesso, vecchia).dopo;
    const { ops, dopo } = giro([soggiorno({ prenotazioneId: 'P-nuova' })], adesso, dopoCanc);
    expect(ops.filter((o) => o.tipo === 'scrivi' && !o.id)).toEqual([]);
    expect(dopo.filter((e) => e.stato === 'Da fare').every((e) => e.prenotazioneId === 'P-nuova')).toBe(true);
  });
});

// ── Testi delle fasi ─────────────────────────────────────────────────────────

describe('testi delle fasi (dati solo dal database, righe mancanti omesse)', () => {
  const adesso = new Date('2026-12-05T10:00:00Z');
  const testo = (f: string, a = ALLOGGIO_SELF, s = soggiorno()) => fase(giro([s], adesso, [], a).dopo, f)[0]?.testo;
  it('istruzioni self check-in: indirizzo, orari, accesso, Wi-Fi e guida; parcheggio omesso perché vuoto', () => {
    expect(testo('istruzioni')).toBe([
      'Ciao Ospite 👋', 'Ecco le istruzioni per il check-in a Il Tulipano 🏡', '📍 Via Prova 1, Città Finta',
      '🕒 Arrivo dalle 15:00, partenza entro le 10:00', '🔑 Cassetta a destra del portone (codice finto)',
      '📶 Wi-Fi: ReteFinta · Password: password-finta', '📖 Guida completa: https://esempio.test/checkin', 'Buon soggiorno!',
    ].join('\n'));
  });
  it('istruzioni con referente: consegna chiavi, niente Wi-Fi se non c\'è, parcheggio presente', () => {
    const t = testo('istruzioni', ALLOGGIO_REFERENTE, soggiorno({ alloggioNome: 'Primo Piano', haSelfCheckin: false }))!;
    expect(t).toContain('🔑 Al tuo arrivo ti accoglie Persona Finta, che consegna le chiavi di persona per la consegna delle chiavi');
    expect(t).not.toContain('Wi-Fi');
    expect(t).toContain('🚗 Parcheggio libero in strada');
  });
  it('istruzioni self senza istruzioni di accesso: non si genera (mai un messaggio a metà) e il riepilogo lo spiega', () => {
    const a = { ...ALLOGGIO_SELF, istruzioniAccesso: null };
    expect(testo('istruzioni', a)).toBeUndefined();
    const righe = riepilogoSoggiorno({ regole: REGOLE, soggiorno: soggiorno(), esistenti: [], adesso, extra: { alloggio: a } });
    expect(righe.find((r) => r.fase === 'istruzioni' && r.stato === 'Bloccato')?.motivo).toBe('manca: istruzioni_accesso');
  });
  it('durante: con messaggio_guida lo inserisce, senza resta breve (solo nome e alloggio)', () => {
    expect(testo('durante', { ...ALLOGGIO_SELF, messaggioGuida: 'La colazione è nel mobile della cucina.' })).toBe(
      'Ciao Ospite 👋\nCome va il soggiorno a Il Tulipano? 🏡\nLa colazione è nel mobile della cucina.\nSe ti serve qualcosa, scrivici pure qui. Buona permanenza!');
    expect(testo('durante')).toBe('Ciao Ospite 👋\nCome va il soggiorno a Il Tulipano? 🏡\nSe ti serve qualcosa, scrivici pure qui. Buona permanenza!');
  });
  it('promemoria: saldo solo per canali con incasso diretto, documenti solo se mancano', () => {
    expect(testo('promemoria')).toContain('💳 Saldo da versare all\'arrivo: 130 €');
    expect(testo('promemoria')).not.toContain('documenti');
    expect(testo('promemoria', ALLOGGIO_SELF, soggiorno({ documentiCaricati: false }))).toContain('🪪 Per il check-in ci servono i documenti');
    expect(testo('promemoria', ALLOGGIO_SELF, soggiorno({ canale: 'Booking' }))).not.toContain('Saldo');
    expect(testo('promemoria')).toContain('Ti aspettiamo domenica 20 dicembre a Il Tulipano 🏡');
  });
  it('recensione: link dell\'alloggio; senza link non si genera e c\'è il segnale interno', () => {
    expect(testo('recensione')).toContain('👉 https://esempio.test/recensione');
    const s = soggiorno({ alloggioNome: 'Primo Piano', haSelfCheckin: false });
    expect(testo('recensione', ALLOGGIO_REFERENTE, s)).toBeUndefined();
    const righe = riepilogoSoggiorno({ regole: REGOLE, soggiorno: s, esistenti: [], adesso, extra: { alloggio: ALLOGGIO_REFERENTE } });
    expect(righe.find((r) => r.fase === 'recensione')).toMatchObject({ stato: 'Bloccato', motivo: 'manca: link_recensione' });
  });
  it('recensione: per ora solo prenotazioni dirette (Airbnb/Booking esclusi, decisione aperta)', () => {
    expect(testo('recensione', ALLOGGIO_SELF, soggiorno({ canale: 'Airbnb' }))).toBeUndefined();
  });
  it('ringraziamento: testo approvato', () => {
    expect(testo('ringraziamento')).toBe('Ciao Ospite 👋\nGrazie per aver soggiornato a Il Tulipano 🏡\nSperiamo tu ti sia trovato bene. A presto!');
  });
  it('nessun segnaposto o parentesi quadra visibile all\'ospite in nessuna fase', () => {
    for (const f of ['promemoria', 'istruzioni', 'durante', 'ringraziamento', 'recensione']) expect(testo(f)).not.toMatch(/[{}[\]]/);
  });
});

describe('modelli con righe facoltative', () => {
  it('riga [ ] con dato vuoto sparisce; obbligatoria vuota = mancante; sconosciuto = mancante', () => {
    expect(riempiModelloFase('A {x}\n[B {y}]\nC', { x: '1', y: '' })).toEqual({ testo: 'A 1\nC', mancanti: [] });
    expect(riempiModelloFase('A {x}', { x: '' }).mancanti).toEqual(['x']);
    expect(riempiModelloFase('[A {sconosciuto}]', {}).mancanti).toEqual(['sconosciuto']);
    expect(riempiModelloFase('[{?flag}Riga]', { flag: 'sì' }).testo).toBe('Riga');
    expect(riempiModelloFase('[{?flag}Riga]', { flag: '' }).testo).toBe('');
  });
  it('i modelli installati sono i testi approvati', () => {
    expect(REGOLE.find((r) => r.fase === 'durante')!.modello).toBe(MODELLI_FASE.durante);
    expect(REGOLE.every((r) => r.offsetGiorni !== undefined && r.ora === '10:00')).toBe(true);
    expect(REGOLE.map((r) => `${r.fase} ${r.evento} ${r.offsetGiorni}`)).toEqual([
      'promemoria Check-in -2', 'istruzioni Check-in -1', 'durante Check-in 1',
      'ringraziamento Check-out 1', 'recensione Check-out 3',
    ]);
  });
});

// ── Stati reali dell'invio ───────────────────────────────────────────────────

describe('stati reali dell\'invio', () => {
  const adesso = new Date('2026-12-05T10:00:00Z');
  it('attività: Da preparare → Preparato → WhatsApp aperto → Inviato; saltata e annullata', () => {
    expect(statoInvioAttivita('Da fare', new Date('2026-12-06T09:00:00Z'), adesso)).toBe('Da preparare');
    expect(statoInvioAttivita('Da fare', new Date('2026-12-05T09:00:00Z'), adesso)).toBe('Preparato');
    expect(statoInvioAttivita('Notificata', adesso, adesso)).toBe('Preparato');
    expect(statoInvioAttivita('WhatsApp aperto', adesso, adesso)).toBe('WhatsApp aperto');
    expect(statoInvioAttivita('Fatta', adesso, adesso)).toBe('Inviato');
    expect(statoInvioAttivita('Saltata', adesso, adesso)).toBe('Saltato');
    expect(statoInvioAttivita('Annullata', adesso, adesso)).toBe('Annullato');
  });
  it('apertura di WhatsApp senza conferma: NON risulta inviato, resta aperta e non si duplica', () => {
    const prima = giro([soggiorno()], adesso).dopo.map((e) => (e.regolaId.startsWith('R-istruzioni-') ? { ...e, stato: 'WhatsApp aperto' as const } : e));
    const { ops } = giro([soggiorno()], adesso, prima);
    expect(ops).toEqual([]);
    const righe = riepilogoSoggiorno({ regole: REGOLE, soggiorno: soggiorno(), esistenti: prima, adesso, extra: { alloggio: ALLOGGIO_SELF } });
    expect(righe.find((r) => r.fase === 'istruzioni')).toMatchObject({ statoInvio: 'WhatsApp aperto' });
    expect(righe.find((r) => r.fase === 'istruzioni')!.stato).not.toBe('Inviato');
  });
  it('testo cambiato dopo l\'apertura di WhatsApp: torna da ricontrollare', () => {
    const prima = giro([soggiorno()], adesso).dopo.map((e) => (e.regolaId.startsWith('R-istruzioni-') ? { ...e, stato: 'WhatsApp aperto' as const } : e));
    const { ops } = giro([soggiorno()], adesso, prima, { ...ALLOGGIO_SELF, parcheggio: 'Nuovo parcheggio' });
    const op = ops.find((o) => o.tipo === 'scrivi' && o.regolaId.startsWith('R-istruzioni-'));
    expect(op).toMatchObject({ stato: 'Da fare' });
  });
  it('conferma esplicita dell\'invio: Inviato, e mai più riproposto', () => {
    const prima = giro([soggiorno()], adesso).dopo.map((e) => (e.regolaId.startsWith('R-istruzioni-') ? { ...e, stato: 'Fatta' as const } : e));
    const righe = riepilogoSoggiorno({ regole: REGOLE, soggiorno: soggiorno(), esistenti: prima, adesso, extra: { alloggio: ALLOGGIO_SELF } });
    expect(righe.find((r) => r.fase === 'istruzioni')).toMatchObject({ stato: 'Inviato', statoInvio: 'Inviato' });
  });
  it('conferma prenotazione e preventivo: WhatsApp aperto ≠ inviato', () => {
    const ora = new Date();
    const prima = new Date(ora.getTime() - 60_000);
    expect(statoInvioConferma({ stato: 'Attiva', waApertoIl: null, inviataIl: null })).toBe('Da preparare');
    expect(statoInvioConferma({ stato: 'Attiva', preparataIl: ora, waApertoIl: null, inviataIl: null })).toBe('Preparato');
    expect(statoInvioConferma({ stato: 'Attiva', preparataIl: prima, waApertoIl: ora, inviataIl: null })).toBe('WhatsApp aperto');
    expect(statoInvioConferma({ stato: 'Attiva', preparataIl: prima, waApertoIl: ora, inviataIl: ora })).toBe('Inviato');
    // Prenotazione modificata dopo l'invio: la nuova versione torna "Preparato" (l'invio vecchio non vale per lei).
    expect(statoInvioConferma({ stato: 'Attiva', preparataIl: ora, waApertoIl: prima, inviataIl: prima })).toBe('Preparato');
    expect(statoInvioConferma({ stato: 'In attesa di conferma', waApertoIl: null, inviataIl: null })).toBe('Da preparare');
    expect(statoInvioConferma({ stato: 'Cancellata', waApertoIl: ora, inviataIl: null })).toBe('Annullato');
    expect(statoInvioPreventivo({ stato: 'Bozza', waApertoIl: ora, inviatoIl: null })).toBe('WhatsApp aperto');
    expect(statoInvioPreventivo({ stato: 'Inviato', waApertoIl: ora, inviatoIl: ora })).toBe('Inviato');
  });
});

describe('transizioni delle attività (controllo lato server)', () => {
  const ieri = new Date('2026-12-10T09:00:00Z'), oggi = new Date('2026-12-11T09:00:00Z'), domani = new Date('2026-12-12T09:00:00Z');
  it('WhatsApp aperto solo se il messaggio è pronto e ancora aperto', () => {
    expect(transizioneAttivitaAmmessa('Da fare', 'WhatsApp aperto', ieri, oggi)).toBeNull();
    expect(transizioneAttivitaAmmessa('Da fare', 'WhatsApp aperto', domani, oggi)).toMatch(/non è ancora pronto/);
    expect(transizioneAttivitaAmmessa('Fatta', 'WhatsApp aperto', ieri, oggi)).toMatch(/già segnato come inviato/);
  });
  it('Inviato/Saltato solo da stati aperti; annullate intoccabili; riapertura solo da chiuse', () => {
    expect(transizioneAttivitaAmmessa('WhatsApp aperto', 'Fatta', ieri, oggi)).toBeNull();
    expect(transizioneAttivitaAmmessa('Saltata', 'Fatta', ieri, oggi)).toMatch(/già chiusa/);
    expect(transizioneAttivitaAmmessa('Annullata', 'Fatta', ieri, oggi)).toMatch(/annullata/);
    expect(transizioneAttivitaAmmessa('Annullata', 'Da fare', ieri, oggi)).toMatch(/annullata/);
    expect(transizioneAttivitaAmmessa('Fatta', 'Da fare', ieri, oggi)).toBeNull();
    expect(transizioneAttivitaAmmessa('Da fare', 'Da fare', ieri, oggi)).toMatch(/già aperta/);
    expect(transizioneAttivitaAmmessa('Da fare', 'Inventato', ieri, oggi)).toMatch(/non valido/);
  });
});

describe('preventivo: testo unico', () => {
  const dati = { ospiteNome: 'Ospite Finto', alloggio: 'Il Tulipano', checkin: '2026-12-20', checkout: '2026-12-23', numeroOspiti: 2, totale: 1471.5, sconto: 30, validoOre: 24, link: 'https://gestionale.test/p/abc' };
  it('saluto da ora di Roma, nome di battesimo, notti, totale con sconto, 48 ore e link', () => {
    const t = testoPreventivo(dati, new Date('2026-12-11T08:00:00Z')); // 09:00 a Roma
    expect(t.startsWith('Buongiorno Ospite! Sono Raffaele di *Salzillo Hospitality*.')).toBe(true);
    expect(t).toContain('20/12/2026 → 23/12/2026 (3 notti, 2 ospiti)');
    expect(t).toContain('Totale: *1.471,50\u00a0€* (sconto −30,00\u00a0€)');
    expect(t).toContain('prossime 24 ore');
    expect(t).toContain(rigaCancellazionePreventivo('2026-12-20', new Date('2026-12-11T08:00:00Z')));
    expect(t.endsWith('Tutti i dettagli qui: https://gestionale.test/p/abc')).toBe(true);
    expect(testoPreventivo(dati, new Date('2026-12-11T14:00:00Z')).startsWith('Buonasera')).toBe(true); // 15:00 a Roma
  });
  it('senza nome e senza sconto: nessun segnaposto', () => {
    const t = testoPreventivo({ ...dati, ospiteNome: null, sconto: 0 }, new Date('2026-12-11T08:00:00Z'));
    expect(t.startsWith('Buongiorno! Sono Raffaele')).toBe(true);
    expect(t).not.toContain('sconto');
    expect(t).not.toMatch(/[{}]|undefined|null/);
  });
});

describe('codifica dei testi', () => {
  it('toglie i mezzi caratteri rimasti soli e lascia intatte le emoji intere', () => {
    expect(pulisciTesto('Ciao 👋 a presto')).toBe('Ciao 👋 a presto');
    expect(pulisciTesto('rotto \uD83D fine')).toBe('rotto  fine');
    expect(pulisciTesto('e\u0301')).toBe('é'); // forma composta
  });
});

describe('digest: conferme da inviare', () => {
  const c = { prenotazioneId: '00000000-0000-4000-8000-000000000001', ospite: 'Ospite Finto', alloggio: 'Il Tulipano', checkin: '2026-12-20', checkout: '2026-12-22', canale: 'Diretto',
    stato: 'Preparato' as const, preparataIl: '2026-12-11T09:30:00.000Z', waApertoIl: null as string | null, haTelefono: true, inviataVersionePrecedente: false };
  it('stato reale con giorno e ora, link che registra l\'apertura, mai "inviato"', () => {
    const t = formattaBloccoConferme([c])!;
    expect(t).toContain('✉️ *Conferme da inviare* (1)');
    expect(t).toContain('Preparata il 11/12, 10:30');
    expect(t).toContain('/api/nuovo/apri-whatsapp?tipo=conferma&id=00000000-0000-4000-8000-000000000001');
    expect(t).toContain('aprire WhatsApp non vale come invio');
    expect(formattaBloccoConferme([])).toBeNull();
  });
  it('WhatsApp aperto: lo dice, e senza telefono niente link', () => {
    const t = formattaBloccoConferme([{ ...c, stato: 'WhatsApp aperto' as const, waApertoIl: '2026-12-11T10:00:00.000Z', haTelefono: false }])!;
    expect(t).toContain('WhatsApp aperto il 11/12, 11:00, non risulta inviata');
    expect(t).toContain('manca il telefono');
    expect(t).not.toContain('apri-whatsapp');
  });
});

// ── Validazioni della schermata Immobili ─────────────────────────────────────

describe('validazione campi alloggio', () => {
  it('link solo https, referente senza numeri di telefono, tetto notti intero', () => {
    expect(erroreCampiAlloggio({ linkRecensione: 'https://esempio.test/r' })).toBeNull();
    expect(erroreCampiAlloggio({ linkRecensione: 'http://esempio.test/r' })).toMatch(/https/);
    expect(erroreCampiAlloggio({ infoGuideUrl: 'non è un link' })).toMatch(/https/);
    expect(erroreCampiAlloggio({ referenteCheckin: 'Persona Finta, di persona' })).toBeNull();
    expect(erroreCampiAlloggio({ referenteCheckin: 'Persona Finta 300 000 0000' })).toMatch(/senza numeri di telefono/);
    expect(erroreCampiAlloggio({ impostaSoggiornoMaxNotti: 2.5 })).toMatch(/intero/);
    expect(erroreCampiAlloggio({ linkRecensione: '' })).toBeNull(); // svuotare è sempre permesso
  });
});
