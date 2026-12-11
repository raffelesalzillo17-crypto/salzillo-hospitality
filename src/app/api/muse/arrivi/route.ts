import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db';
import { alloggi, ospiti, prenotazioni, pulizie } from '@/lib/db/schema';
import { attivitaAperte, riconcilia, riepilogoPerPrenotazione } from '@/lib/db/regole';
import { confermeDaInviare } from '@/lib/db/messaggiOspite';
import { fineGiornoRoma } from '@/lib/tempoRoma';

// Lettura riservata a Falco (agente Muse di Meta), decisa da Raffaele il 09/12/2026.
// Accesso dedicato, in sola lettura e revocabile: serve la chiave MUSE_LETTURA_KEY nel parametro `k`
// (per revocarlo basta cambiarla o toglierla dalle variabili d'ambiente di Vercel).
// Restituisce, per i prossimi 7 giorni (da oggi, ora italiana), SOLO:
//  - arrivi: data, alloggio, nome dell'ospite, totale pagato dall'ospite (lordo);
//  - partenze: data e alloggio, senza nome;
//  - pulizie ancora da fare: data e alloggio.
// Niente telefono, email, documenti, codice fiscale, canale, commissioni, utile, note.
// Pacchetto B (11/12/2026): in più, i messaggi agli ospiti letti dallo STATO REALE del motore delle regole
// (solo alloggio, fase, stato e giorno/ora consigliati: niente nomi, telefoni né testi), così il brief non
// propone mai un messaggio già segnato come inviato; e gli avvisi interni (es. link recensione mancante).
// Prima di leggere si riallineano le attività del motore alle prenotazioni (le stesse operazioni idempotenti
// che fa il gestionale a ogni apertura), così il brief vede anche le prenotazioni appena sincronizzate da
// iCal/email. Non scrive nient'altro e non invia nulla. Se il riallineamento fallisce, si legge com'è.
// Non tocca il sito `/`, la rotta /api/duet/prenotazioni né gli accessi dei collaboratori.

export const dynamic = 'force-dynamic';

function chiaveValida(req: NextRequest): boolean {
  const attesa = process.env.MUSE_LETTURA_KEY || '';
  const data = req.nextUrl.searchParams.get('k') || '';
  if (attesa.length < 32 || data.length !== attesa.length) return false;
  return timingSafeEqual(Buffer.from(data), Buffer.from(attesa));
}

function oggiRoma(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
}

function aggiungiGiorni(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  if (!chiaveValida(req)) return NextResponse.json({ ok: false, error: 'Non autorizzato' }, { status: 401 });
  try {
    const db = getDb();
    const oggi = oggiRoma();
    const fine = aggiungiGiorni(oggi, 7);

    const arrivi = await db
      .select({ data: prenotazioni.checkin, alloggio: alloggi.nome, nome: ospiti.nome, cognome: ospiti.cognome, totale: prenotazioni.lordo })
      .from(prenotazioni)
      .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
      .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
      .where(and(eq(prenotazioni.stato, 'Attiva'), eq(ospiti.di_prova, false), gte(prenotazioni.checkin, oggi), lte(prenotazioni.checkin, fine)))
      .orderBy(prenotazioni.checkin);

    const partenze = await db
      .select({ data: prenotazioni.checkout, alloggio: alloggi.nome })
      .from(prenotazioni)
      .innerJoin(alloggi, eq(alloggi.id, prenotazioni.alloggio_id))
      .innerJoin(ospiti, eq(ospiti.id, prenotazioni.ospite_id))
      .where(and(eq(prenotazioni.stato, 'Attiva'), eq(ospiti.di_prova, false), gte(prenotazioni.checkout, oggi), lte(prenotazioni.checkout, fine)))
      .orderBy(prenotazioni.checkout);

    const pulizieDaFare = await db
      .select({ data: pulizie.data, alloggio: alloggi.nome })
      .from(pulizie)
      .innerJoin(alloggi, eq(alloggi.id, pulizie.alloggio_id))
      .where(and(sql`${pulizie.confermata_il} IS NULL`, gte(pulizie.data, oggi), lte(pulizie.data, fine)))
      .orderBy(pulizie.data);

    try { await riconcilia(); } catch (e) { console.error('[muse/arrivi] riallineamento non riuscito:', e instanceof Error ? e.message : e); }
    // Conferme preparate all'attivazione e non ancora inviate (solo alloggio, date e stato: niente nomi né telefoni).
    const conferme = (await confermeDaInviare()).map((c) => ({ alloggio: c.alloggio, arrivo: c.checkin, stato: c.stato, preparata_il: c.preparataIl }));
    // Messaggi ospite: da inviare (Preparato o WhatsApp aperto ma non confermato) e in programma entro 7 giorni.
    const limite = fineGiornoRoma(fine).toISOString();
    const aperte = (await attivitaAperte()).filter((a) => a.azione === 'Messaggio ospite' && a.scadenza <= limite);
    const vistaMsg = (a: (typeof aperte)[number]) => ({ alloggio: a.alloggio, fase: a.fase ?? null, regola: a.regola, stato: a.statoInvio ?? a.stato, consigliato_il: a.scadenza });
    const avvisi = (await riepilogoPerPrenotazione()).filter((p) => p.checkin <= fine || p.checkout <= fine)
      .flatMap((p) => p.righe.filter((r) => r.stato === 'Bloccato' && r.azione === 'Messaggio ospite')
        .map((r) => `${p.alloggio} (${p.checkin} → ${p.checkout}): "${r.regola}" non preparato — ${r.motivo ?? 'dati mancanti'}`));

    return NextResponse.json({
      ok: true,
      oggi,
      fino_al: fine,
      conferme_da_inviare: conferme,
      messaggi_ospite_da_inviare: aperte.filter((a) => a.statoInvio === 'Preparato' || a.statoInvio === 'WhatsApp aperto').map(vistaMsg),
      messaggi_ospite_in_programma: aperte.filter((a) => a.statoInvio === 'Da preparare').map(vistaMsg),
      avvisi_messaggi: avvisi,
      arrivi: arrivi.map((a) => ({ data: a.data, alloggio: a.alloggio, ospite: `${a.nome} ${a.cognome}`.trim(), totale_pagato_dall_ospite_euro: Number(a.totale) })),
      partenze,
      pulizie_da_fare: pulizieDaFare,
    });
  } catch (err) {
    console.error('[muse/arrivi] ERRORE:', err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: 'Lettura non riuscita' }, { status: 500 });
  }
}
