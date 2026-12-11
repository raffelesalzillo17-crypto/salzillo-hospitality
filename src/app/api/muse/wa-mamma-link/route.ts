import { NextRequest, NextResponse } from 'next/server';
import { autorizzatoMuse, generaLinkMamma, type RichiestaGenera } from '@/lib/waMammaServizio';
import { prenotazioniDelGiorno, alloggiAttivi } from '@/lib/db/waMammaDati';
import { prenotaLinkPulizie } from '@/lib/db/registro';

// Pacchetto A (11/12/2026): Falco/Muse chiede il link WhatsApp per una situazione di pulizie.
// Autorizzazione: MUSE_WA_LINK_KEY SOLO nell'header x-muse-key (mai nell'URL), separata da MUSE_LETTURA_KEY.
// Il destinatario NON si passa mai: è MAMMA_TELEFONO, letto solo dalla route che apre il link.
// GET ?data=AAAA-MM-GG&tipo=cambio|carico&alloggi=Il Tulipano,Primo Piano  oppure POST JSON uguale.

export const dynamic = 'force-dynamic';
const NO_STORE = { 'Cache-Control': 'no-store' };

async function rispondi(req: NextRequest, richiesta: RichiestaGenera) {
  if (!autorizzatoMuse(req, process.env.MUSE_WA_LINK_KEY)) return NextResponse.json({ ok: false, error: 'Non autorizzato' }, { status: 401, headers: NO_STORE });
  const r = await generaLinkMamma(richiesta, {
    prenotazioniDelGiorno, alloggiAttivi, prenotaLink: prenotaLinkPulizie,
    segretoToken: process.env.WA_TOKEN_SECRET, baseUrl: req.nextUrl.origin,
  });
  return NextResponse.json(r.body, { status: r.status, headers: NO_STORE });
}

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  return rispondi(req, { data: q.get('data') ?? undefined, tipo: q.get('tipo') ?? undefined, alloggi: q.get('alloggi') ?? undefined });
}

export async function POST(req: NextRequest) {
  let corpo: RichiestaGenera = {};
  try { corpo = (await req.json()) as RichiestaGenera; } catch { /* corpo non valido: lo rifiuta la validazione */ }
  return rispondi(req, { data: corpo?.data, tipo: corpo?.tipo, alloggi: corpo?.alloggi });
}
