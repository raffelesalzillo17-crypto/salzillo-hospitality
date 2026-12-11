/**
 * Schema del database Salzillo Hospitality (Postgres, via Drizzle).
 *
 * Sostituisce Google Sheets come base dati — vedi
 * data/wiki/sintesi/piano-migrazione-database-modello-proprietario.md e
 * data/wiki/sintesi/discovery-nuovo-sistema-salzillo-hospitality.md.
 *
 * REGOLE DI STILE (volute da Raffaele — "tutto leggibile da un umano"):
 *  - Nomi di tabella e colonna in italiano, minuscolo, con underscore.
 *  - Gli enum contengono le etichette come si leggono ("Airbnb", "Da inviare"), non codici.
 *  - Ogni riga ha un `id` interno (uuid) che NON si mostra mai nell'interfaccia: si vedono i nomi.
 *  - I codici ufficiali (Alloggiati Web) stanno solo nelle colonne che servono per trasmettere,
 *    mai in primo piano.
 *  - Gli importi delle prenotazioni si SALVANO al momento (commissione, cedolare, pulizia, fee):
 *    se il regime fiscale di un alloggio cambia, le prenotazioni vecchie non si toccano.
 */

import {
  pgTable, pgEnum, uuid, text, boolean, integer, numeric, date, timestamp, jsonb, unique, index,
} from 'drizzle-orm/pg-core';

// ─────────────────────────────────────────────────────────────────────────────
// Enum (etichette leggibili, non codici)
// ─────────────────────────────────────────────────────────────────────────────

export const tipoProprietario = pgEnum('tipo_proprietario', ['Persona fisica', 'Società']);
export const regimeFiscale = pgEnum('regime_fiscale', ['Con cedolare', 'No tax']);
// WhatsApp, Telefono e Altro aggiunti con drizzle/manuali/0011_canali_diretti.sql (punto 3, 23/11/2026)
export const canale = pgEnum('canale', ['Airbnb', 'Booking', 'Diretto', 'No Tax', 'WhatsApp', 'Telefono', 'Altro']);
export const statoPrenotazione = pgEnum('stato_prenotazione', [
  'Attiva', 'In attesa di conferma', 'Cancellata', 'Cancellata con penale', 'No-show',
]);
export const tipoPagamento = pgEnum('tipo_pagamento', ['Caparra', 'Saldo', 'Rimborso']);
export const metodoPagamento = pgEnum('metodo_pagamento', ['Bonifico', 'Contanti', 'Carta', 'Piattaforma']);
// "In invio" — stato transitorio: la schedina viene "prenotata" qui atomicamente PRIMA di
// chiamare Alloggiati Web, così due click ravvicinati (doppia tab, retry di rete) non possono
// superare entrambi il controllo ed effettuare un doppio invio reale alla Polizia. Se l'invio
// va a buon fine ma il successivo aggiornamento a "Inviata" fallisce (es. timeout del DB),
// la schedina RESTA qui invece di essere segnata "Errore" per sbaglio — evita che Raffaele la
// rimandi a mano credendo che non sia mai partita. Va sempre risolta a mano (mai automatico,
// vedi src/lib/alloggiatiInvio.ts) con "Segna come già inviata" o "Segna da rifare".
export const statoSchedina = pgEnum('stato_schedina', ['Da inviare', 'In invio', 'Inviata', 'Errore']);
export const statoPreventivo = pgEnum('stato_preventivo', ['Bozza', 'Inviato', 'Accettato', 'Scaduto', 'Rifiutato']);
export const tipoDocumento = pgEnum('tipo_documento', [
  'Documento identità', 'Contratto ospite', 'Ricevuta', 'Preventivo', 'Conferma prenotazione',
  'Contratto gestione', 'Rendiconto', 'Ricevuta Alloggiati', 'Altro',
]);
export const ruoloUtente = pgEnum('ruolo_utente', ['Titolare', 'Collaboratore', 'Proprietario', 'Pulizie']);
export const ricorrenza = pgEnum('ricorrenza', ['Una tantum', 'Mensile', 'Semestrale', 'Annuale']);
export const valutazioneOspite = pgEnum('valutazione_ospite', ['Buono', 'Neutro', 'Problematico']);
export const tipoNotifica = pgEnum('tipo_notifica', [
  'Schedina da inviare', 'Pulizia da fare', 'Documento mancante', 'Scadenza vicina', 'Pagamento in sospeso',
]);
export const sesso = pgEnum('sesso', ['M', 'F']);

// Da dove nasce un record: 'Foglio' = importato/sincronizzato da Google Sheets (verrà
// riscritto ad ogni sync finché il foglio è la fonte viva); 'Database' = creato direttamente
// nel nuovo sistema, il sync NON lo tocca. Dopo il "flip" (fase 6) tutto diventa 'Database'.
export const origineRecord = pgEnum('origine_record', ['Foglio', 'Database']);

// Colonne comuni a (quasi) tutte le tabelle.
const base = {
  id: uuid('id').defaultRandom().primaryKey(),
  creato_il: timestamp('creato_il', { withTimezone: true }).defaultNow().notNull(),
  aggiornato_il: timestamp('aggiornato_il', { withTimezone: true }).defaultNow().notNull(),
};

// ─────────────────────────────────────────────────────────────────────────────
// Anagrafiche
// ─────────────────────────────────────────────────────────────────────────────

export const proprietari = pgTable('proprietari', {
  ...base,
  nome: text('nome').notNull(),
  tipo: tipoProprietario('tipo').notNull().default('Persona fisica'),
  codice_fiscale_piva: text('codice_fiscale_piva'),
  email: text('email'),
  telefono: text('telefono'),
  iban: text('iban'), // per i bonifici di rendicontazione
  note: text('note'),
});

export const contrattiGestione = pgTable('contratti_gestione', {
  ...base,
  proprietario_id: uuid('proprietario_id').notNull().references(() => proprietari.id),
  dal: date('dal').notNull(),
  al: date('al'), // null = ancora attivo
  percentuale_fee: numeric('percentuale_fee', { precision: 5, scale: 2 }).notNull().default('0'), // % sul lordo
  // Chi incassa dall'OTA per le prenotazioni di questo immobile (idea dai PMS professionali):
  direzione_incasso: text('direzione_incasso').notNull().default('Gestore'), // 'Gestore' | 'Proprietario'
  condizioni: text('condizioni'),
  documento_id: uuid('documento_id'), // FK a documenti, aggiunta dopo per evitare ciclo
});

export const immobili = pgTable('immobili', {
  ...base,
  proprietario_id: uuid('proprietario_id').notNull().references(() => proprietari.id),
  nome: text('nome').notNull(), // es. "Via Clanio 60"
  indirizzo: text('indirizzo').notNull(),
  comune: text('comune').notNull(),
  provincia: text('provincia').notNull(),
  cin: text('cin'),
  cir: text('cir'),
  calendar_id: text('calendar_id'), // un calendario Google per immobile (idea di Raffaele)
  note: text('note'),
});

export const alloggi = pgTable('alloggi', {
  ...base,
  immobile_id: uuid('immobile_id').notNull().references(() => immobili.id),
  nome: text('nome').notNull(), // es. "Il Tulipano"
  attivo: boolean('attivo').notNull().default(true),
  regime_fiscale: regimeFiscale('regime_fiscale').notNull().default('No tax'),
  costo_pulizia: numeric('costo_pulizia', { precision: 8, scale: 2 }).notNull().default('20'),
  ha_self_checkin: boolean('ha_self_checkin').notNull().default(false),
  checkin_guide_url: text('checkin_guide_url'),
  emoji: text('emoji'),
  wifi_ssid: text('wifi_ssid'),
  wifi_password: text('wifi_password'),
  messaggio_guida: text('messaggio_guida'),
  promemoria_pulizia: text('promemoria_pulizia'), // "cose da ricordare", non una checklist
  trasmette_alloggiati: boolean('trasmette_alloggiati').notNull().default(false),
  trasmette_regione: boolean('trasmette_regione').notNull().default(false), // Sinfonia (Campania) / ROSS1000
  // Imposta di soggiorno: comune che la richiede (null = non dovuta — es. Marcianise oggi),
  // importo per persona per notte, e tetto di notti tassabili (0/null = nessun tetto).
  imposta_soggiorno_comune: text('imposta_soggiorno_comune'),
  imposta_soggiorno_importo: numeric('imposta_soggiorno_importo', { precision: 6, scale: 2 }).notNull().default('0'),
  imposta_soggiorno_max_notti: integer('imposta_soggiorno_max_notti'),
  checklist_pulizie: text('checklist_pulizie'), // una voce per riga; vuoto = voci predefinite (punto 9)
  ical_token: text('ical_token'), // segreto del link di export iCal; null = link vecchio (solo id), ancora valido (punto 2, 23/11/2026)
  // Pacchetto B (11/12/2026, migrazione 0015): dati per i messaggi agli ospiti, tutti facoltativi (riga omessa se vuoti).
  link_recensione: text('link_recensione'),       // link recensione proprio dell'alloggio; vuoto = nessuna richiesta di recensione
  info_guide_url: text('info_guide_url'),         // guida completa dell'alloggio
  istruzioni_accesso: text('istruzioni_accesso'), // accesso in self check-in
  parcheggio: text('parcheggio'),
  referente_checkin: text('referente_checkin'),   // solo nome e modalità di consegna delle chiavi, mai numeri di telefono
});

export const ospiti = pgTable('ospiti', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  nome: text('nome').notNull(),
  cognome: text('cognome').notNull(),
  telefono: text('telefono'),
  email: text('email'),
  codice_fiscale: text('codice_fiscale'),
  valutazione: valutazioneOspite('valutazione').notNull().default('Neutro'),
  note: text('note'),
  note_import: text('note_import'), // per la migrazione: il "Nome" originale unico da Google Sheets
  di_prova: boolean('di_prova').notNull().default(false), // record di prova: nascosto da elenchi e ricerche (punto 4, 23/11/2026)
});

// Vecchi "nome cognome" di ospiti uniti o invertiti: la sync dal foglio li riconosce e non ricrea il doppione.
export const ospitiAlias = pgTable('ospiti_alias', {
  chiave: text('chiave').primaryKey(),
  ospite_id: uuid('ospite_id').notNull().references(() => ospiti.id, { onDelete: 'cascade' }),
  creato_il: timestamp('creato_il', { withTimezone: true }).defaultNow().notNull(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Prenotazioni e derivati
// ─────────────────────────────────────────────────────────────────────────────

export const prenotazioni = pgTable('prenotazioni', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  ospite_id: uuid('ospite_id').notNull().references(() => ospiti.id), // il capofamiglia
  checkin: date('checkin').notNull(),
  checkout: date('checkout').notNull(),
  numero_ospiti: integer('numero_ospiti').notNull().default(1),
  canale: canale('canale').notNull(),
  codice_conferma_canale: text('codice_conferma_canale'), // codice prenotazione Airbnb/Booking
  // Importi FOTOGRAFATI al momento della prenotazione (non ricalcolati):
  lordo: numeric('lordo', { precision: 10, scale: 2 }).notNull(),
  commissione: numeric('commissione', { precision: 10, scale: 2 }).notNull().default('0'),
  cedolare: numeric('cedolare', { precision: 10, scale: 2 }).notNull().default('0'),
  costo_pulizia: numeric('costo_pulizia', { precision: 10, scale: 2 }).notNull().default('0'),
  fee_gestione: numeric('fee_gestione', { precision: 10, scale: 2 }).notNull().default('0'),
  utile: numeric('utile', { precision: 10, scale: 2 }).notNull().default('0'),
  netto_proprietario: numeric('netto_proprietario', { precision: 10, scale: 2 }).notNull().default('0'),
  stato: statoPrenotazione('stato').notNull().default('Attiva'),
  penale_importo: numeric('penale_importo', { precision: 10, scale: 2 }),
  calendar_event_id: text('calendar_event_id'),
  note: text('note'),
  creata_da: uuid('creata_da').references(() => utenti.id),
  checkin_confermato_il: timestamp('checkin_confermato_il', { withTimezone: true }), // "ospite arrivato" — confermato a mano dalla dashboard
  // Punto 2 (23/11/2026): sparita dal calendario dell'OTA → si segna da verificare, mai cancellata da sola.
  da_verificare: boolean('da_verificare').notNull().default(false),
  da_verificare_motivo: text('da_verificare_motivo'),
  // Punto 3 (23/11/2026): regime fiscale della prenotazione, separato dal canale (migrazione 0012). 'Ordinario' | 'Esente da tassa di soggiorno' | 'No Tax'
  regime_prenotazione: text('regime_prenotazione').notNull().default('Ordinario'),
  regime_motivo: text('regime_motivo'),
  // Pacchetto B (migrazione 0015): momento di conferma/attivazione (null = vale creato_il) e stato reale della conferma all'ospite.
  confermata_il: timestamp('confermata_il', { withTimezone: true }),
  conferma_preparata_il: timestamp('conferma_preparata_il', { withTimezone: true }), // testo pronto (attivazione o modifica dopo l'invio)
  conferma_wa_aperto_il: timestamp('conferma_wa_aperto_il', { withTimezone: true }), // WhatsApp aperto: NON vuol dire inviato
  conferma_inviata_il: timestamp('conferma_inviata_il', { withTimezone: true }),     // solo su conferma esplicita di Raffaele
});

export const pagamenti = pgTable('pagamenti', {
  ...base,
  prenotazione_id: uuid('prenotazione_id').notNull().references(() => prenotazioni.id),
  tipo: tipoPagamento('tipo').notNull(),
  importo: numeric('importo', { precision: 10, scale: 2 }).notNull(),
  data: date('data').notNull(),
  metodo: metodoPagamento('metodo'),
  note: text('note'),
});

// Ospiti oltre al capofamiglia (raccolti col check-in online, servono per le schedine).
export const ospitiPrenotazione = pgTable('ospiti_prenotazione', {
  ...base,
  prenotazione_id: uuid('prenotazione_id').notNull().references(() => prenotazioni.id),
  ospite_id: uuid('ospite_id').notNull().references(() => ospiti.id),
}, (t) => ({
  unico: unique().on(t.prenotazione_id, t.ospite_id),
}));

export const schedine = pgTable('schedine', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  prenotazione_id: uuid('prenotazione_id').notNull().references(() => prenotazioni.id),
  ospite_id: uuid('ospite_id').notNull().references(() => ospiti.id),
  // Dati anagrafici come vanno trasmessi (l'interfaccia mostra i nomi, qui ci sono anche i codici)
  cognome: text('cognome').notNull(),
  nome: text('nome').notNull(),
  sesso: sesso('sesso'),
  data_nascita: date('data_nascita'),
  luogo_nascita: text('luogo_nascita'),
  comune_nascita_codice: text('comune_nascita_codice'),
  provincia_nascita: text('provincia_nascita'),
  stato_nascita: text('stato_nascita'),
  stato_nascita_codice: text('stato_nascita_codice'),
  cittadinanza: text('cittadinanza'),
  cittadinanza_codice: text('cittadinanza_codice'),
  tipo_documento: text('tipo_documento'),
  tipo_documento_codice: text('tipo_documento_codice'),
  numero_documento: text('numero_documento'),
  luogo_rilascio_documento: text('luogo_rilascio_documento'),
  tipo_alloggiato: text('tipo_alloggiato'), // es. "Ospite singolo", "Capofamiglia"
  tipo_alloggiato_codice: text('tipo_alloggiato_codice'),
  // Stato e scadenza
  stato: statoSchedina('stato').notNull().default('Da inviare'),
  scade_il: timestamp('scade_il', { withTimezone: true }), // check-in +6h (1 notte) / +24h (più lunghe)
  inviata_il: timestamp('inviata_il', { withTimezone: true }),
  esito_invio: text('esito_invio'),
  ricevuta_documento_id: uuid('ricevuta_documento_id'), // la ricevuta di trasmissione, conservata per sempre
});

export const documenti = pgTable('documenti', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  tipo: tipoDocumento('tipo').notNull(),
  nome: text('nome').notNull(),
  ospite_id: uuid('ospite_id').references(() => ospiti.id),
  prenotazione_id: uuid('prenotazione_id').references(() => prenotazioni.id),
  proprietario_id: uuid('proprietario_id').references(() => proprietari.id),
  drive_file_id: text('drive_file_id'),
  drive_url: text('drive_url'),
  mime: text('mime'),
  caricato_il: timestamp('caricato_il', { withTimezone: true }).defaultNow().notNull(),
});

export const pulizie = pgTable('pulizie', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  prenotazione_id: uuid('prenotazione_id').references(() => prenotazioni.id), // creata a ogni check-out
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  data: date('data').notNull(),
  addetto_id: uuid('addetto_id').references(() => utenti.id), // chi ha pulito — utente con ruolo 'Pulizie' (o chiunque), scelto da un menu
  confermata_il: timestamp('confermata_il', { withTimezone: true }), // "pulizia terminata, stanza pronta"
  // Pulizia extra richiesta durante il soggiorno (non quella di check-out) — a pagamento.
  pagata: boolean('pagata').notNull().default(false),
  importo: numeric('importo', { precision: 8, scale: 2 }),
  note: text('note'),
  ora_prevista: text('ora_prevista'), // HH:MM, facoltativo (punto 9, 23/11/2026)
  checklist_fatta: text('checklist_fatta'), // JSON: le voci della checklist spuntate
});

// ─────────────────────────────────────────────────────────────────────────────
// Gestione
// ─────────────────────────────────────────────────────────────────────────────

export const categorieSpesa = pgTable('categorie_spesa', {
  ...base,
  nome: text('nome').notNull().unique(),
  attiva: boolean('attiva').notNull().default(true),
});

export const spese = pgTable('spese', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  immobile_id: uuid('immobile_id').references(() => immobili.id), // null = spesa generale
  categoria_id: uuid('categoria_id').notNull().references(() => categorieSpesa.id),
  data: date('data').notNull(),
  descrizione: text('descrizione').notNull(),
  importo: numeric('importo', { precision: 10, scale: 2 }).notNull(),
  metodo_pagamento: metodoPagamento('metodo_pagamento'),
  scontrino_documento_id: uuid('scontrino_documento_id').references(() => documenti.id),
  da_rimborsare_proprietario: boolean('da_rimborsare_proprietario').notNull().default(false),
  note: text('note'),
  // Punto 12 (23/11/2026): alloggio specifico, spesa ricorrente di origine, impronta di import da estratto conto.
  alloggio_id: uuid('alloggio_id').references(() => alloggi.id),
  ricorrente_id: uuid('ricorrente_id'),
  chiave_import: text('chiave_import'),
});

// Spese che si ripetono (utenze, abbonamenti, commissioni): il gestionale le registra da solo alle scadenze.
// Create con SQL manuale: drizzle/manuali/0005_spese_ricorrenti_import.sql
export const speseRicorrenti = pgTable('spese_ricorrenti', {
  ...base,
  descrizione: text('descrizione').notNull(),
  categoria_id: uuid('categoria_id').notNull().references(() => categorieSpesa.id),
  immobile_id: uuid('immobile_id').references(() => immobili.id),
  alloggio_id: uuid('alloggio_id').references(() => alloggi.id),
  importo: numeric('importo', { precision: 10, scale: 2 }).notNull(),
  metodo_pagamento: metodoPagamento('metodo_pagamento'),
  frequenza: text('frequenza').notNull(), // Mensile | Trimestrale | Semestrale | Annuale
  giorno: integer('giorno').notNull().default(1),
  prossima_data: date('prossima_data').notNull(),
  fine: date('fine'),
  attiva: boolean('attiva').notNull().default(true),
  note: text('note'),
});

export const scadenze = pgTable('scadenze', {
  ...base,
  origine: origineRecord('origine').notNull().default('Database'),
  immobile_id: uuid('immobile_id').references(() => immobili.id), // null = generale
  titolo: text('titolo').notNull(),
  ente: text('ente'), // Questura / Regione Campania / Comune / Agenzia Entrate / SIAE / ...
  data_scadenza: date('data_scadenza').notNull(),
  ricorrenza: ricorrenza('ricorrenza').notNull().default('Una tantum'),
  note: text('note'),
  ultimo_completamento: date('ultimo_completamento'),
  // Punto 13 (23/11/2026): stati e archiviazione. SQL: drizzle/manuali/0008_scadenze_stati.sql
  stato: text('stato').notNull().default('Aperta'), // Aperta | Fatta | Non più applicabile
  chiusa_il: date('chiusa_il'),
  motivo_chiusura: text('motivo_chiusura'),
});

// Ogni volta che una scadenza viene fatta: data prevista, data in cui è stata fatta ed eventuale ricevuta.
export const scadenzeStorico = pgTable('scadenze_storico', {
  id: uuid('id').defaultRandom().primaryKey(),
  creato_il: timestamp('creato_il', { withTimezone: true }).defaultNow().notNull(),
  scadenza_id: uuid('scadenza_id').notNull().references(() => scadenze.id, { onDelete: 'cascade' }),
  scadenza_prevista: date('scadenza_prevista').notNull(),
  fatta_il: date('fatta_il').notNull(),
  ricevuta_documento_id: uuid('ricevuta_documento_id').references(() => documenti.id),
  note: text('note'),
});

// Versamenti dell'imposta di soggiorno al comune (di solito trimestrali). Il dovuto si
// calcola dalle prenotazioni; qui si tiene traccia di quanto e quando è stato versato e
// della dichiarazione. Marcianise oggi non la richiede — la tabella c'è comunque pronta.
export const versamentiSoggiorno = pgTable('versamenti_soggiorno', {
  ...base,
  immobile_id: uuid('immobile_id').notNull().references(() => immobili.id),
  anno: integer('anno').notNull(),
  trimestre: integer('trimestre').notNull(), // 1-4
  importo_dovuto: numeric('importo_dovuto', { precision: 10, scale: 2 }).notNull().default('0'),
  importo_versato: numeric('importo_versato', { precision: 10, scale: 2 }),
  versato_il: date('versato_il'),
  dichiarazione_inviata_il: date('dichiarazione_inviata_il'),
  note: text('note'),
}, (t) => ({ unico: unique().on(t.immobile_id, t.anno, t.trimestre) }));

// Invii mensili al portale regionale (Sinfonia per la Campania): un file .txt per mese/
// immobile con le righe DDMMYYYY;codiceNazione;codiceProvincia;arrivi;partenze.
export const inviiRegione = pgTable('invii_regione', {
  ...base,
  immobile_id: uuid('immobile_id').notNull().references(() => immobili.id),
  anno: integer('anno').notNull(),
  mese: integer('mese').notNull(),
  generato_il: timestamp('generato_il', { withTimezone: true }),
  inviato_il: timestamp('inviato_il', { withTimezone: true }),
  contenuto_txt: text('contenuto_txt'), // il file generato, per riferimento
  note: text('note'),
}, (t) => ({ unico: unique().on(t.immobile_id, t.anno, t.mese) }));

// Calendari iCal esterni (Airbnb, Booking...) per ogni alloggio.
//  - IMPORT: si scaricano periodicamente e si confrontano con le prenotazioni nostre → si
//    segnalano i disallineamenti (una prenotazione OTA che non abbiamo, o viceversa).
//  - EXPORT: /api/ical/<alloggio>.ics pubblica le nostre prenotazioni attive; incollando
//    quell'URL in Airbnb/Booking le date vengono bloccate anche lì (evita il doppio
//    booking quando si registra una prenotazione diretta / No Tax).
export const calendariIcal = pgTable('calendari_ical', {
  ...base,
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  nome: text('nome').notNull(), // "Airbnb", "Booking", ...
  url: text('url').notNull(),
  attivo: boolean('attivo').notNull().default(true),
  ultimo_controllo: timestamp('ultimo_controllo', { withTimezone: true }),
  ultimo_esito: text('ultimo_esito'), // "ok" oppure il testo del disallineamento
}, (t) => ({ unico: unique().on(t.alloggio_id, t.nome) }));

// Blocchi manuali di date (uso personale, manutenzione, ecc.) — non sono prenotazioni:
// nessun ospite, nessun importo, non finiscono sul foglio Google né arrivano al bot
// Telegram/dashboard. Entrano SOLO nell'export iCal (/api/ical/<alloggio>.ics), quindi
// bloccano le date anche su Airbnb/Booking come una prenotazione Diretta/No Tax.
export const blocchiCalendario = pgTable('blocchi_calendario', {
  ...base,
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  checkin: date('checkin').notNull(),
  checkout: date('checkout').notNull(),
  nota: text('nota'),
});

export const rendiconti = pgTable('rendiconti', {
  ...base,
  proprietario_id: uuid('proprietario_id').notNull().references(() => proprietari.id),
  mese: integer('mese').notNull(), // 1-12
  anno: integer('anno').notNull(),
  documento_id: uuid('documento_id').references(() => documenti.id),
  totale_incassato: numeric('totale_incassato', { precision: 12, scale: 2 }).notNull().default('0'),
  totale_spese: numeric('totale_spese', { precision: 12, scale: 2 }).notNull().default('0'),
  netto_proprietario: numeric('netto_proprietario', { precision: 12, scale: 2 }).notNull().default('0'),
  stato: text('stato').notNull().default('In revisione'), // 'In revisione' | 'Pubblicato' | 'Pagato'
  inviato_il: timestamp('inviato_il', { withTimezone: true }),
}, (t) => ({
  unico: unique().on(t.proprietario_id, t.mese, t.anno),
}));

// Preventivi: la richiesta di disponibilità → offerta all'ospite. Quando è "Accettato"
// diventa una prenotazione vera (prenotazione_id). Il PDF si rigenera al volo dai campi.
export const preventivi = pgTable('preventivi', {
  ...base,
  codice: text('codice').notNull().unique(),          // "PR-0007", leggibile
  ospite_id: uuid('ospite_id').references(() => ospiti.id),
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  checkin: date('checkin').notNull(),
  checkout: date('checkout').notNull(),
  numero_ospiti: integer('numero_ospiti').notNull().default(1),
  prezzo_notte: numeric('prezzo_notte', { precision: 12, scale: 2 }),
  totale_pieno: numeric('totale_pieno', { precision: 12, scale: 2 }).notNull().default('0'),
  sconto: numeric('sconto', { precision: 12, scale: 2 }).notNull().default('0'),
  sconto_tipo: text('sconto_tipo').notNull().default('euro'), // 'euro' | 'percento'
  totale: numeric('totale', { precision: 12, scale: 2 }).notNull().default('0'),
  valido_ore: integer('valido_ore').notNull().default(24),
  note: text('note'),
  stato: statoPreventivo('stato').notNull().default('Bozza'),
  prenotazione_id: uuid('prenotazione_id').references(() => prenotazioni.id),
  inviato_il: timestamp('inviato_il', { withTimezone: true }),
  accettato_il: timestamp('accettato_il', { withTimezone: true }),
  creato_da: uuid('creato_da').references(() => utenti.id),
  // Punto 10 (23/11/2026): un preventivo accettato è bloccato; si cambia creando una nuova versione. SQL: drizzle/manuali/0009_preventivi_versioni.sql
  versione: integer('versione').notNull().default(1),
  versione_di: uuid('versione_di'),
  preparato_il: timestamp('preparato_il', { withTimezone: true }), // Pacchetto B: messaggio preparato (salvataggio)
  wa_aperto_il: timestamp('wa_aperto_il', { withTimezone: true }), // Pacchetto B: WhatsApp aperto (l'invio resta lo stato 'Inviato')
});

// Richieste grezze arrivate dal sito vetrina (/soggiorna) — NON sono ancora un preventivo:
// l'ospite ha solo indicato date/ospiti/contatto, senza prezzo. Raffaele le vede in dashboard
// e, quando vuole, "crea il preventivo" da una richiesta (prezzo + eventuale sconto), a quel
// punto nasce un vero preventivo (tabella `preventivi`, modificabile/inviabile come sempre) e
// la richiesta si segna "Gestita" collegandola. Tenerle separate evita di intasare i Documenti
// con bozze senza prezzo che nessuno può ancora inviare.
export const statoRichiesta = pgEnum('stato_richiesta', ['Nuova', 'Gestita']);
export const richiestePubbliche = pgTable('richieste_pubbliche', {
  ...base,
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  checkin: date('checkin').notNull(),
  checkout: date('checkout').notNull(),
  numero_ospiti: integer('numero_ospiti').notNull().default(1),
  nome: text('nome').notNull(),
  telefono: text('telefono').notNull(),
  note: text('note'),
  stato: statoRichiesta('stato').notNull().default('Nuova'),
  preventivo_id: uuid('preventivo_id').references(() => preventivi.id),
});

// Eventi locali (sagre, fiere, concerti, ponti) — servono a decidere i prezzi.
export const impattoEvento = pgEnum('impatto_evento', ['Alto', 'Medio', 'Basso']);
export const eventiLocali = pgTable('eventi_locali', {
  ...base,
  titolo: text('titolo').notNull(),
  dal: date('dal').notNull(),
  al: date('al').notNull(),
  comune: text('comune'),
  impatto: impattoEvento('impatto').notNull().default('Medio'),
  note: text('note'),
});

// Raccolta di link utili del sistema (sito vetrina, pagine di check-in, ecc.) — una semplice
// rubrica che Raffaele tiene aggiornata a mano, per averli a portata di mano e poterli
// condividere, invece di doverli ricordare o ricercare ogni volta. Aggiunta il 20/09/2026.
export const linkUtili = pgTable('link_utili', {
  ...base,
  titolo: text('titolo').notNull(),
  url: text('url').notNull(),
  descrizione: text('descrizione'),
  ordine: integer('ordine').notNull().default(0),
});

// Prezzi per periodo: prezzo/notte consigliato per un intervallo di date, per un alloggio
// (o per tutti se alloggio_id è null). Non tocca le prenotazioni: è un promemoria operativo.
export const prezziPeriodo = pgTable('prezzi_periodo', {
  ...base,
  alloggio_id: uuid('alloggio_id').references(() => alloggi.id), // null = tutti gli alloggi
  dal: date('dal').notNull(),
  al: date('al').notNull(),
  prezzo_notte: numeric('prezzo_notte', { precision: 12, scale: 2 }).notNull(),
  note: text('note'),
});

// Un invio al giorno del report notturno (dedup fra cron 5:30 e backup 5:20).
export const inviiReport = pgTable('invii_report', {
  giorno: date('giorno').primaryKey(),
  inviato_il: timestamp('inviato_il', { withTimezone: true }).defaultNow().notNull(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Sistema (accessi, bot, notifiche)
// ─────────────────────────────────────────────────────────────────────────────

export const utenti = pgTable('utenti', {
  ...base,
  // Nulli finché non è completato il primo accesso: il Titolare crea la scheda (nome, ruolo,
  // permessi) con un codice_invito, e la persona sceglie DA SÉ username e password la prima
  // volta che entra — Raffaele/Claude non decidono mai una password per un'altra persona.
  username: text('username').unique(),
  password_hash: text('password_hash'), // scrypt, come oggi
  codice_invito: text('codice_invito').unique(), // es. "TX7K92" — nullo una volta completato il primo accesso
  nome: text('nome').notNull(),
  email: text('email'),
  ruolo: ruoloUtente('ruolo').notNull(),
  proprietario_id: uuid('proprietario_id').references(() => proprietari.id), // se ruolo = Proprietario
  attivo: boolean('attivo').notNull().default(true),
});

export const permessiImmobile = pgTable('permessi_immobile', {
  ...base,
  utente_id: uuid('utente_id').notNull().references(() => utenti.id),
  immobile_id: uuid('immobile_id').notNull().references(() => immobili.id),
  puo_vedere: boolean('puo_vedere').notNull().default(true),
  puo_vedere_finanziario: boolean('puo_vedere_finanziario').notNull().default(false),
  puo_modificare: boolean('puo_modificare').notNull().default(false),
}, (t) => ({
  unico: unique().on(t.utente_id, t.immobile_id),
}));

export const botState = pgTable('bot_state', {
  chat_id: text('chat_id').primaryKey(),
  stato: jsonb('stato').notNull(),
  aggiornato_il: timestamp('aggiornato_il', { withTimezone: true }).defaultNow().notNull(),
});

export const telegramLog = pgTable('telegram_log', {
  ...base,
  ts: timestamp('ts', { withTimezone: true }).notNull(),
  chat_id: text('chat_id').notNull(),
  ruolo: text('ruolo').notNull(), // 'user' | 'assistant'
  testo: text('testo').notNull(),
});

export const emailProcessate = pgTable('email_processate', {
  ...base,
  message_id: text('message_id').notNull().unique(),
  tipo: text('tipo').notNull(),
  data: timestamp('data', { withTimezone: true }).notNull(),
  esito: text('esito').notNull(),
});

export const notifiche = pgTable('notifiche', {
  ...base,
  tipo: tipoNotifica('tipo').notNull(),
  titolo: text('titolo').notNull(),
  prenotazione_id: uuid('prenotazione_id').references(() => prenotazioni.id),
  scadenza_id: uuid('scadenza_id').references(() => scadenze.id),
  schedina_id: uuid('schedina_id').references(() => schedine.id),
  scade_il: timestamp('scade_il', { withTimezone: true }),
  letta_il: timestamp('letta_il', { withTimezone: true }),
});

// Le tabelle "Vita personale" e "Conti" (checkin_personale, abitudini, abitudini_log,
// obiettivi_trimestrali, conti_*, log_personale) sono passate il 01/10/2026 al database
// Neon di plancia-raffaele e tolte da qui (vedi wiki: decisione-separazione-plancia-hospitality).

// ─────────────────────────────────────────────────────────────────────────────
// Posta (dal 02/10/2026): tutte le email della casella salzillohospitality@gmail.com, lette,
// classificate e riassunte; per gli inviti si chiede a Raffaele su Telegram se partecipare.
// Stato come testo (non enum, per evitare i rischi di DROP TYPE di drizzle-kit): 'nuova',
// 'notificata', 'gestita', 'ignorata'.
// ─────────────────────────────────────────────────────────────────────────────

export const postaEmail = pgTable('posta_email', {
  ...base,
  message_id: text('message_id').notNull().unique(), // id Gmail
  thread_id: text('thread_id'),
  mittente: text('mittente'),
  oggetto: text('oggetto'),
  ricevuta_il: timestamp('ricevuta_il', { withTimezone: true }),
  categoria: text('categoria'), // invito | prenotazione | ospite | piattaforma | pagamento | adempimento | promozione | altro
  importanza: text('importanza'), // alta | media | bassa
  riassunto: text('riassunto'),
  azione_suggerita: text('azione_suggerita'),
  stato: text('stato').notNull().default('nuova'),
  dati: jsonb('dati'), // per gli inviti: {ics:{uid,summary,start,end,organizer,location,url}, risposta}
});

// Token OAuth salvati dal server (come in plancia-raffaele): niente copia a mano su Vercel.
export const oauthToken = pgTable('oauth_token', {
  servizio: text('servizio').primaryKey(), // es. 'google_calendar_bnb'
  refresh_token: text('refresh_token').notNull(),
  aggiornato_il: timestamp('aggiornato_il', { withTimezone: true }).defaultNow().notNull(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Motore di regole per promemoria e messaggi (dal 21/10/2026) — vedi src/lib/regole.ts.
// Tabelle create con drizzle/manuali/0002_regole_automazione.sql (stato/azione come testo, non enum).
// Un'attività è identificata da regola + alloggio + data di check-in (NON dall'id prenotazione:
// il sync dal foglio ricrea ogni notte le prenotazioni con id nuovi, e lo stato "Fatta" si perderebbe).
// ─────────────────────────────────────────────────────────────────────────────

export const regoleAutomazione = pgTable('regole_automazione', {
  ...base,
  nome: text('nome').notNull(),
  attiva: boolean('attiva').notNull().default(true),
  evento: text('evento').notNull(),                 // 'Conferma prenotazione' | 'Check-in' | 'Check-out'
  offset_giorni: integer('offset_giorni').notNull().default(0), // negativo = prima dell'evento
  ora: text('ora').notNull().default('10:00'),      // ora italiana HH:MM
  azione: text('azione').notNull(),                 // 'Messaggio ospite' | 'Promemoria per me'
  modello: text('modello').notNull(),               // testo con segnaposto {nome}, {alloggio}, ...
  alloggio_id: uuid('alloggio_id').references(() => alloggi.id),
  canale: text('canale'),
  min_notti: integer('min_notti'),
  condizione: text('condizione'),                   // NULL = sempre; vedi CONDIZIONI in src/lib/regole.ts (migrazione 0010)
  fase: text('fase'),                               // Pacchetto B (0015): fase del messaggio ospite; NULL = regola classica
});

export const attivitaPianificate = pgTable('attivita_pianificate', {
  ...base,
  regola_id: uuid('regola_id').notNull().references(() => regoleAutomazione.id, { onDelete: 'cascade' }),
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  checkin: date('checkin').notNull(),
  checkout: date('checkout').notNull(),
  prenotazione_id: uuid('prenotazione_id'),         // informativo, volutamente senza FK (vedi sopra)
  ospite_nome: text('ospite_nome').notNull().default(''),
  telefono: text('telefono'),
  azione: text('azione').notNull(),
  scadenza: timestamp('scadenza', { withTimezone: true }).notNull(),
  stato: text('stato').notNull().default('Da fare'), // 'Da fare' | 'Notificata' | 'Fatta' | 'Saltata' | 'Annullata'
  testo: text('testo').notNull(),
  fatta_il: timestamp('fatta_il', { withTimezone: true }),
  preparata_il: timestamp('preparata_il', { withTimezone: true }),             // Pacchetto B (0015): messaggio pronto da controllare
  whatsapp_aperto_il: timestamp('whatsapp_aperto_il', { withTimezone: true }), // Pacchetto B (0015)
}, (t) => ({
  unico: unique().on(t.regola_id, t.alloggio_id, t.checkin),
  perStato: index('attivita_pianificate_stato_scadenza_idx').on(t.stato, t.scadenza),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Registro delle azioni e cestino (punto 5 delle richieste, 23/11/2026).
// Create con SQL manuale: drizzle/manuali/0003_registro_azioni_cestino.sql
// ─────────────────────────────────────────────────────────────────────────────

export const registroAzioni = pgTable('registro_azioni', {
  id: uuid('id').defaultRandom().primaryKey(),
  quando: timestamp('quando', { withTimezone: true }).defaultNow().notNull(),
  utente_id: uuid('utente_id'),
  utente_nome: text('utente_nome'),
  ruolo: text('ruolo'),
  azione: text('azione').notNull(),
  entita: text('entita'),
  entita_id: text('entita_id'),
  dettaglio: text('dettaglio'), // mai dati degli ospiti: solo cose come "password mostrata" o un esito
});

export const cestino = pgTable('cestino', {
  id: uuid('id').defaultRandom().primaryKey(),
  tipo: text('tipo').notNull(), // 'ospite' | 'preventivo'
  entita_id: uuid('entita_id').notNull(),
  etichetta: text('etichetta').notNull(),
  dati: jsonb('dati').notNull(), // fotografia della riga eliminata, per rimetterla com'era
  eliminato_il: timestamp('eliminato_il', { withTimezone: true }).defaultNow().notNull(),
  eliminato_da: uuid('eliminato_da'),
  scade_il: timestamp('scade_il', { withTimezone: true }).notNull(),
  ripristinato_il: timestamp('ripristinato_il', { withTimezone: true }),
});

// ─────────────────────────────────────────────────────────────────────────────
// Sincronizzazione calendari iCal (punto 2, 23/11/2026) — SQL: drizzle/manuali/0006_ical_sync.sql
// ─────────────────────────────────────────────────────────────────────────────

export const syncIcalLog = pgTable('sync_ical_log', {
  id: uuid('id').defaultRandom().primaryKey(),
  quando: timestamp('quando', { withTimezone: true }).defaultNow().notNull(),
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  calendario: text('calendario').notNull(),
  origine: text('origine').notNull().default('manuale'), // 'automatica' | 'manuale'
  esito: text('esito').notNull(), // 'ok' | 'avvisi' | 'errore'
  eventi_letti: integer('eventi_letti').notNull().default(0),
  importate: integer('importate').notNull().default(0),
  conflitti: integer('conflitti').notNull().default(0),
  da_verificare: integer('da_verificare').notNull().default(0),
  errore: text('errore'),
  durata_ms: integer('durata_ms'),
});

export const conflittiCalendario = pgTable('conflitti_calendario', {
  id: uuid('id').defaultRandom().primaryKey(),
  rilevato_il: timestamp('rilevato_il', { withTimezone: true }).defaultNow().notNull(),
  risolto_il: timestamp('risolto_il', { withTimezone: true }),
  alloggio_id: uuid('alloggio_id').notNull().references(() => alloggi.id),
  calendario: text('calendario').notNull(),
  ota_dal: date('ota_dal').notNull(),
  ota_al: date('ota_al').notNull(),
  prenotazione_id: uuid('prenotazione_id').notNull().references(() => prenotazioni.id),
  tipo: text('tipo').notNull(), // 'doppia' | 'date diverse'
  motivo: text('motivo').notNull(),
}, (t) => ({ unico: unique().on(t.alloggio_id, t.calendario, t.ota_dal, t.ota_al, t.prenotazione_id) }));

// ── Notifiche push (24/11/2026, migrazione 0013) ─────────────────────────────
export const pushSottoscrizioni = pgTable('push_sottoscrizioni', {
  id: uuid('id').primaryKey().defaultRandom(),
  utente_id: uuid('utente_id').notNull().references(() => utenti.id, { onDelete: 'cascade' }),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  dispositivo: text('dispositivo'),
  creato_il: timestamp('creato_il', { withTimezone: true }).notNull().defaultNow(),
  ultimo_invio: timestamp('ultimo_invio', { withTimezone: true }),
});
export const pushAvvisi = pgTable('push_avvisi', {
  chiave: text('chiave').primaryKey(),
  creato_il: timestamp('creato_il', { withTimezone: true }).notNull().defaultNow(),
});
export const pushImpostazioni = pgTable('push_impostazioni', {
  chiave: text('chiave').primaryKey(),
  valore: text('valore').notNull(),
  creato_il: timestamp('creato_il', { withTimezone: true }).notNull().defaultNow(),
});
