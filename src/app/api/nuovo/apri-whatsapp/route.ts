import { NextRequest, NextResponse } from 'next/server';
import { leggiSessione } from '@/lib/db/auth';
import { faseAttivita, linkWhatsappAttivita, segnaAttivita } from '@/lib/db/regole';
import { preparaConferma, segnaConferma } from '@/lib/db/messaggiOspite';

// Pacchetto B (11/12/2026): i link "Apri WhatsApp" del digest Telegram passano da qui, così anche da
// Telegram si registra "WhatsApp aperto" (che NON vuol dire inviato) prima di aprire WhatsApp col testo.
// Nessun invio: si apre solo WhatsApp. Senza sessione del gestionale (o se il messaggio non è pronto,
// è già stato inviato o è stato annullato) non si registra nulla e si va ai Promemoria del gestionale,
// dove si vede lo stato vero. Le anteprime dei link di Telegram arrivano senza sessione: non registrano.

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const tipo = req.nextUrl.searchParams.get('tipo');
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const promemoria = new URL('/nuovo/promemoria', req.nextUrl.origin);
  const vai = (u: string | URL) => NextResponse.redirect(u, 302);
  if (!/^[0-9a-f-]{36}$/i.test(id) || (tipo !== 'attivita' && tipo !== 'conferma')) return vai(promemoria);

  const sess = await leggiSessione(req);
  if (!sess || (sess.ruolo !== 'Titolare' && sess.ruolo !== 'Collaboratore')) return vai(promemoria);

  try {
    if (tipo === 'attivita') {
      if (sess.ruolo !== 'Titolare' && (await faseAttivita(id)) === 'istruzioni') return vai(promemoria);
      const link = await linkWhatsappAttivita(id);
      if (!link) return vai(promemoria);
      await segnaAttivita(id, 'WhatsApp aperto'); // controlla da sé che il messaggio sia pronto e ancora aperto
      return vai(link);
    }
    const c = await preparaConferma(id, req.nextUrl.origin, new Date(), true);
    if (!c.linkWhatsapp || (c.stato !== 'Preparato' && c.stato !== 'WhatsApp aperto')) return vai(promemoria);
    await segnaConferma(id, 'whatsapp-aperto');
    return vai(c.linkWhatsapp);
  } catch (e) {
    console.error('[apri-whatsapp] non registrato:', e instanceof Error ? e.message : e);
    return vai(promemoria);
  }
}
