-- Pacchetto B — POPOLAMENTO dei campi alloggi dai valori oggi scritti nel codice (src/lib/strutture.ts e il
-- link recensione di Il Tulipano usato finora da digest e scheda prenotazione).
-- DA ESEGUIRE SOLO DOPO 0015 e SOLO con l'autorizzazione di Raffaele, dopo aver controllato i valori alloggio per alloggio.
--
-- Cosa fa: per ogni alloggio, riempie emoji, checkin_guide_url, info_guide_url (e link_recensione del solo Il Tulipano)
-- SOLO se il campo è NULL, vuoto o fatto di soli spazi. Un valore già scritto non viene mai sovrascritto.
-- Rieseguibile: al secondo giro non cambia nulla (nessuna riga duplicata: sono solo UPDATE).
-- Cosa NON tocca: Wi-Fi, messaggio_guida, istruzioni_accesso, parcheggio, referente_checkin, ha_self_checkin,
-- link recensione degli altri alloggi (mancano). La tabella alloggi non ha una colonna aggiornato_il: non si scrive.
-- Sicurezza: se uno dei cinque alloggi non esiste con quel nome esatto (o esiste due volte), lo script si ferma
-- con un errore PRIMA di cambiare qualsiasi cosa, e la transazione si annulla.
-- Annullare: i campi riempiti qui si possono svuotare dalla schermata Immobili.
BEGIN;
DO $$
DECLARE n integer; nome_atteso text;
BEGIN
  FOREACH nome_atteso IN ARRAY ARRAY['Il Tulipano', 'Stanza Rosa', 'Piano Terra', 'Primo Piano', 'Secondo Piano'] LOOP
    SELECT count(*) INTO n FROM alloggi WHERE nome = nome_atteso;
    IF n <> 1 THEN RAISE EXCEPTION 'Alloggio "%": trovato % volte (atteso 1). Nessuna modifica.', nome_atteso, n; END IF;
  END LOOP;
END $$;
UPDATE alloggi SET
    emoji = CASE WHEN NULLIF(btrim(emoji), '') IS NULL THEN '🌷' ELSE emoji END,
    checkin_guide_url = CASE WHEN NULLIF(btrim(checkin_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/tulipano.html' ELSE checkin_guide_url END,
    info_guide_url = CASE WHEN NULLIF(btrim(info_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/tulipano-info.html' ELSE info_guide_url END,
    link_recensione = CASE WHEN NULLIF(btrim(link_recensione), '') IS NULL THEN 'https://g.page/r/CVxuMMgN8XDNEAE/review' ELSE link_recensione END
  WHERE nome = 'Il Tulipano';
UPDATE alloggi SET
    emoji = CASE WHEN NULLIF(btrim(emoji), '') IS NULL THEN '🌸' ELSE emoji END,
    checkin_guide_url = CASE WHEN NULLIF(btrim(checkin_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/rosa.html' ELSE checkin_guide_url END,
    info_guide_url = CASE WHEN NULLIF(btrim(info_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/rosa-info.html' ELSE info_guide_url END
  WHERE nome = 'Stanza Rosa';
UPDATE alloggi SET
    emoji = CASE WHEN NULLIF(btrim(emoji), '') IS NULL THEN '🏠' ELSE emoji END,
    checkin_guide_url = CASE WHEN NULLIF(btrim(checkin_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/piano-terra.html' ELSE checkin_guide_url END,
    info_guide_url = CASE WHEN NULLIF(btrim(info_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/piano-terra-info.html' ELSE info_guide_url END
  WHERE nome = 'Piano Terra';
UPDATE alloggi SET
    emoji = CASE WHEN NULLIF(btrim(emoji), '') IS NULL THEN '🏠' ELSE emoji END,
    checkin_guide_url = CASE WHEN NULLIF(btrim(checkin_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/primo-piano.html' ELSE checkin_guide_url END,
    info_guide_url = CASE WHEN NULLIF(btrim(info_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/primo-piano-info.html' ELSE info_guide_url END
  WHERE nome = 'Primo Piano';
UPDATE alloggi SET
    emoji = CASE WHEN NULLIF(btrim(emoji), '') IS NULL THEN '🏠' ELSE emoji END,
    checkin_guide_url = CASE WHEN NULLIF(btrim(checkin_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/secondo-piano.html' ELSE checkin_guide_url END,
    info_guide_url = CASE WHEN NULLIF(btrim(info_guide_url), '') IS NULL THEN 'https://salzillo-hospitality.vercel.app/checkin/secondo-piano-info.html' ELSE info_guide_url END
  WHERE nome = 'Secondo Piano';
-- Riepilogo (nessun valore, solo se il campo è compilato):
SELECT nome, emoji IS NOT NULL AS emoji, checkin_guide_url IS NOT NULL AS guida_checkin, info_guide_url IS NOT NULL AS guida_info,
       link_recensione IS NOT NULL AS link_recensione
  FROM alloggi WHERE nome IN ('Il Tulipano', 'Stanza Rosa', 'Piano Terra', 'Primo Piano', 'Secondo Piano') ORDER BY nome;
COMMIT;
