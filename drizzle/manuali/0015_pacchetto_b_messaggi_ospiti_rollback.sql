-- Rollback del Pacchetto B: toglie SOLO le colonne aggiunte da 0015 (i dati scritti in quelle colonne si perdono:
-- link recensione, istruzioni accesso, parcheggio, referente, stati di invio). Nessun'altra colonna è toccata.
-- Prima di lanciarlo: rimettere in produzione il codice precedente al Pacchetto B.
ALTER TABLE attivita_pianificate DROP COLUMN IF EXISTS whatsapp_aperto_il;
ALTER TABLE attivita_pianificate DROP COLUMN IF EXISTS preparata_il;
ALTER TABLE regole_automazione DROP COLUMN IF EXISTS fase;
ALTER TABLE preventivi DROP COLUMN IF EXISTS wa_aperto_il;
ALTER TABLE preventivi DROP COLUMN IF EXISTS preparato_il;
ALTER TABLE prenotazioni DROP COLUMN IF EXISTS conferma_inviata_il;
ALTER TABLE prenotazioni DROP COLUMN IF EXISTS conferma_wa_aperto_il;
ALTER TABLE prenotazioni DROP COLUMN IF EXISTS conferma_preparata_il;
ALTER TABLE prenotazioni DROP COLUMN IF EXISTS confermata_il;
ALTER TABLE alloggi DROP COLUMN IF EXISTS referente_checkin;
ALTER TABLE alloggi DROP COLUMN IF EXISTS parcheggio;
ALTER TABLE alloggi DROP COLUMN IF EXISTS istruzioni_accesso;
ALTER TABLE alloggi DROP COLUMN IF EXISTS info_guide_url;
ALTER TABLE alloggi DROP COLUMN IF EXISTS link_recensione;
