// Pacchetto B — conversione della vecchia regola "Link ospite il giorno prima dell'arrivo" nella fase istruzioni
// (stesso identificativo), e protezione contro due regole che preparano lo stesso messaggio. Test puri, dati finti.
import { describe, it, expect } from 'vitest';
import {
  conflittoFase, faseEffettiva, pianifica, regoleDoppione, riepilogoSoggiorno,
  type AttivitaEsistente, type Operazione, type Regola, type Soggiorno,
} from '../src/lib/regole';
import { fasiDelMotore } from '../src/lib/db/regole';
import { MODELLI_FASE, MODELLO_ISTRUZIONI, SEPARATORE_VARIANTE_CONSEGNA, varianteIstruzioni, type DatiAlloggioMessaggi } from '../src/lib/messaggiOspite';

const ALLOGGIO: DatiAlloggioMessaggi = {
  nome: 'Il Tulipano', indirizzo: 'Via Prova 1, Città Finta', haSelfCheckin: true, emoji: '🌷', messaggioGuida: null,
  checkinGuideUrl: 'https://esempio.test/checkin', infoGuideUrl: null, linkRecensione: null,
  istruzioniAccesso: 'Cassetta di prova (codice finto)', parcheggio: null, referenteCheckin: 'Persona Finta, di persona',
  wifiSsid: null, wifiPassword: null,
};
const LINK_OSPITE: Regola = {
  id: 'L1', nome: 'Link ospite il giorno prima dell\'arrivo', attiva: true, evento: 'Check-in', offsetGiorni: -1, ora: '10:00',
  azione: 'Messaggio ospite', modello: '{messaggio_guida}\n{emoji} {link_info}', alloggioId: null, canale: null, minNotti: null, fase: null,
};
/** La stessa riga dopo convertiRegolaInFase: stesso id, fase istruzioni, testo nuovo. */
const CONVERTITA: Regola = { ...LINK_OSPITE, nome: 'Istruzioni check-in (giorno prima dell\'arrivo)', fase: 'istruzioni', modello: MODELLO_ISTRUZIONI, condizione: null };

const soggiorno = (o: Partial<Soggiorno> = {}): Soggiorno => ({
  prenotazioneId: 'P1', alloggioId: 'A1', alloggioNome: 'Il Tulipano', checkin: '2026-12-20', checkout: '2026-12-22',
  canale: 'Diretto', ospiteNome: 'Ospite', ospiteCognome: 'Finto', telefono: '+39 300 0000000',
  creatoIl: new Date('2026-12-01T09:00:00Z'), confermataIl: new Date('2026-12-01T09:00:00Z'), stato: 'Attiva', numeroOspiti: 2,
  haSelfCheckin: true, documentiCaricati: true, caparraIncassata: true, saldoResiduo: 0, ...o,
});
const extra = () => ({ alloggio: ALLOGGIO, messaggioGuida: 'Testo vecchio', emoji: '🌷', linkInfo: 'https://esempio.test/info' });
const riga = (o: Partial<AttivitaEsistente>): AttivitaEsistente => ({
  id: 'T1', regolaId: 'L1', alloggioId: 'A1', checkin: '2026-12-20', scadenza: new Date('2026-12-19T09:00:00Z'),
  stato: 'Da fare', testo: 'Testo vecchio\n🌷 https://esempio.test/info', prenotazioneId: 'P1', ...o,
});
const giro = (regole: Regola[], esistenti: AttivitaEsistente[], adesso: Date, s = [soggiorno()]): Operazione[] =>
  pianifica({ regole, soggiorni: s, esistenti, adesso, extra });

describe('varianti nella regola unica delle istruzioni', () => {
  it('sopra il separatore il self check-in, sotto la consegna chiavi', () => {
    expect(varianteIstruzioni(MODELLO_ISTRUZIONI, true)).toBe(MODELLI_FASE.istruzioniSelf);
    expect(varianteIstruzioni(MODELLO_ISTRUZIONI, false)).toBe(MODELLI_FASE.istruzioniReferente);
    expect(varianteIstruzioni('Testo unico', false)).toBe('Testo unico');
    expect(MODELLO_ISTRUZIONI).toContain(SEPARATORE_VARIANTE_CONSEGNA);
  });
  it('il testo per l\'ospite non contiene mai il separatore', () => {
    for (const self of [true, false]) {
      const ops = giro([CONVERTITA], [], new Date('2026-12-05T10:00:00Z'), [soggiorno({ haSelfCheckin: self })]);
      const t = ops.find((o) => o.tipo === 'scrivi');
      expect(t && t.tipo === 'scrivi' ? t.testo : '').not.toContain('-----');
      expect(t && t.tipo === 'scrivi' ? t.testo : '').toContain(self ? '🔑 Cassetta di prova' : 'ti accoglie Persona Finta');
    }
  });
});

describe('conversione di "Link ospite" sulla stessa riga', () => {
  const adesso = new Date('2026-12-19T12:00:00Z'); // dopo le 10:00 del giorno prima: istruzioni "subito" se nuove
  it('già inviata dalla vecchia regola: dopo la conversione NON viene riproposta', () => {
    expect(giro([CONVERTITA], [riga({ stato: 'Fatta' })], adesso)).toEqual([]);
  });
  it('già inviata, riga vecchia SENZA prenotazione collegata: non viene sovrascritta né riproposta', () => {
    expect(giro([CONVERTITA], [riga({ stato: 'Fatta', prenotazioneId: null })], adesso)).toEqual([]);
    const righe = riepilogoSoggiorno({ regole: [CONVERTITA], soggiorno: soggiorno(), esistenti: [riga({ stato: 'Fatta', prenotazioneId: null })], adesso, extra: extra() });
    expect(righe[0]).toMatchObject({ stato: 'Inviato', statoInvio: 'Inviato' });
  });
  it('saltata a mano: resta saltata', () => {
    expect(giro([CONVERTITA], [riga({ stato: 'Saltata' })], adesso)).toEqual([]);
  });
  it('aperta: stessa riga, testo nuovo, nessuna riga in più', () => {
    const ops = giro([CONVERTITA], [riga({ stato: 'Da fare' })], adesso);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ tipo: 'scrivi', id: 'T1' });
    expect(ops[0].tipo === 'scrivi' && ops[0].testo).toContain('Ecco le istruzioni per il check-in a Il Tulipano');
  });
  it('WhatsApp già aperto col testo vecchio: torna "da fare" per un nuovo controllo (testo cambiato)', () => {
    const ops = giro([CONVERTITA], [riga({ stato: 'WhatsApp aperto' })], adesso);
    expect(ops[0]).toMatchObject({ tipo: 'scrivi', id: 'T1', stato: 'Da fare' });
  });
  it('dopo la conversione la riconciliazione è stabile (secondo giro: nessuna operazione)', () => {
    const ops = giro([CONVERTITA], [riga({ stato: 'Da fare' })], adesso);
    const op = ops[0] as Extract<Operazione, { tipo: 'scrivi' }>;
    const dopo = [riga({ stato: 'Da fare', testo: op.testo, scadenza: op.scadenza })];
    expect(giro([CONVERTITA], dopo, adesso)).toEqual([]);
  });
});

describe('mai due regole per lo stesso messaggio', () => {
  const NUOVA: Regola = { ...CONVERTITA, id: 'N1' };
  it('la vecchia "Link ospite" e una regola istruzioni coprono la stessa fase', () => {
    expect(faseEffettiva(LINK_OSPITE)).toBe('istruzioni');
    expect(faseEffettiva(NUOVA)).toBe('istruzioni');
    expect(faseEffettiva({ ...LINK_OSPITE, evento: 'Check-out', offsetGiorni: 1, nome: 'Richiesta recensione dopo la partenza' })).toBe('recensione');
    expect(faseEffettiva({ ...LINK_OSPITE, azione: 'Promemoria per me' })).toBeNull();
  });
  it('attivare la seconda è rifiutato (conflitto col nome della prima)', () => {
    expect(conflittoFase([LINK_OSPITE, { ...NUOVA, attiva: false }], { ...NUOVA, attiva: true })).toBe(LINK_OSPITE.nome);
    expect(conflittoFase([{ ...LINK_OSPITE, attiva: false }, NUOVA], NUOVA)).toBeNull();
  });
  it('se nel database fossero attive entrambe, prepara solo la prima e annulla le attività aperte della seconda', () => {
    expect([...regoleDoppione([LINK_OSPITE, NUOVA])]).toEqual(['N1']);
    const ops = giro([LINK_OSPITE, NUOVA], [riga({ id: 'T9', regolaId: 'N1', stato: 'Da fare' })], new Date('2026-12-05T10:00:00Z'));
    expect(ops.filter((o) => o.tipo === 'scrivi').every((o) => o.tipo === 'scrivi' && o.regolaId === 'L1')).toBe(true);
    expect(ops).toContainEqual({ tipo: 'annulla', id: 'T9' });
    const righe = riepilogoSoggiorno({ regole: [LINK_OSPITE, NUOVA], soggiorno: soggiorno(), esistenti: [], adesso: new Date('2026-12-05T10:00:00Z'), extra: extra() });
    expect(righe.map((r) => r.regolaId)).toEqual(['L1']);
  });
});

describe('le vecchie funzioni restano finché la fase nuova non è attiva', () => {
  it('la vecchia "Link ospite" attiva non conta come fase gestita dal motore', () => {
    expect(fasiDelMotore([LINK_OSPITE])).toEqual([]);
  });
  it('convertita e attiva: istruzioni gestite dal motore; spenta: no', () => {
    expect(fasiDelMotore([CONVERTITA])).toEqual(['istruzioni']);
    expect(fasiDelMotore([{ ...CONVERTITA, attiva: false }])).toEqual([]);
  });
});
