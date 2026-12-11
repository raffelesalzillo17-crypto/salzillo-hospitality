-- Pacchetto B (11/12/2026): messaggi agli ospiti centralizzati. SOLO colonne nuove, tutte facoltative
-- (NULL ammesso, nessun valore predefinito che cambi dati esistenti). Nessuna tabella nuova, nessun dato
-- cancellato o riscritto. Idempotente: si può rilanciare.
-- Rollback: 0015_pacchetto_b_messaggi_ospiti_rollback.sql

-- 1) Cinque campi approvati sugli alloggi (sezione 4.2 della specifica)
ALTER TABLE alloggi ADD COLUMN IF NOT EXISTS link_recensione text;     -- link recensione proprio dell'alloggio (https)
ALTER TABLE alloggi ADD COLUMN IF NOT EXISTS info_guide_url text;      -- guida completa dell'alloggio (https)
ALTER TABLE alloggi ADD COLUMN IF NOT EXISTS istruzioni_accesso text;  -- accesso self check-in (cassetta chiavi ecc.)
ALTER TABLE alloggi ADD COLUMN IF NOT EXISTS parcheggio text;          -- indicazioni parcheggio
ALTER TABLE alloggi ADD COLUMN IF NOT EXISTS referente_checkin text;   -- solo nome e modalità di consegna chiavi, MAI numeri di telefono

-- 2) Regola delle 48 ore e stato reale della conferma (stato invio "sulla prenotazione", sezione 5.2)
ALTER TABLE prenotazioni ADD COLUMN IF NOT EXISTS confermata_il timestamptz;          -- momento di conferma/attivazione (NULL = vale creato_il)
ALTER TABLE prenotazioni ADD COLUMN IF NOT EXISTS conferma_preparata_il timestamptz;  -- testo della conferma preparato (all'attivazione o dopo una modifica)
ALTER TABLE prenotazioni ADD COLUMN IF NOT EXISTS conferma_wa_aperto_il timestamptz;  -- WhatsApp aperto (NON vuol dire inviato)
ALTER TABLE prenotazioni ADD COLUMN IF NOT EXISTS conferma_inviata_il timestamptz;    -- inviata: solo su conferma esplicita di Raffaele

-- 3) Stato reale del preventivo: WhatsApp aperto (l'invio resta lo stato 'Inviato' già esistente, con inviato_il)
ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS preparato_il timestamptz;  -- testo del messaggio preparato (salvataggio)
ALTER TABLE preventivi ADD COLUMN IF NOT EXISTS wa_aperto_il timestamptz;

-- 4) Motore delle regole: fase del messaggio (NULL = regola "classica", comportamento invariato)
--    e momento in cui è stato aperto WhatsApp per un'attività.
ALTER TABLE regole_automazione ADD COLUMN IF NOT EXISTS fase text;
ALTER TABLE attivita_pianificate ADD COLUMN IF NOT EXISTS preparata_il timestamptz;       -- messaggio pronto da controllare (momento raggiunto)
ALTER TABLE attivita_pianificate ADD COLUMN IF NOT EXISTS whatsapp_aperto_il timestamptz;
