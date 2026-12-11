import { NextRequest, NextResponse } from 'next/server';
import { apriLinkMamma, paginaTesto, paginaErrore } from '@/lib/waMammaServizio';

// Pacchetto A (11/12/2026): apre il link WhatsApp per la mamma.
// Verifica la firma (WA_TOKEN_SECRET) e la scadenza (21:00 Europe/Rome del giorno della situazione).
// Destinatario fisso: MAMMA_TELEFONO, solo lato server; qualsiasi altro parametro viene ignorato.
// ?testo=1 mostra solo il testo da copiare. Scaduto o WhatsApp non configurato: pagina col testo.

export const dynamic = 'force-dynamic';
const HTML = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const esito = apriLinkMamma(q.get('t'), { soloTesto: q.get('testo') === '1' }, {
    segretoToken: process.env.WA_TOKEN_SECRET, telefono: process.env.MAMMA_TELEFONO,
  });
  if (esito.tipo === 'redirect') {
    return new NextResponse(null, { status: 302, headers: { Location: esito.url, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  }
  if (esito.tipo === 'testo') return new NextResponse(paginaTesto(esito.testo, esito.motivo), { status: 200, headers: HTML });
  return new NextResponse(paginaErrore(), { status: esito.status, headers: HTML });
}
