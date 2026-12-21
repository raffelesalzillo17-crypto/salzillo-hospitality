import { NextRequest, NextResponse } from 'next/server';
import { richiediSessione } from '@/lib/db/auth';
import { leggiCruscotto } from '@/lib/db/cruscotto';
import { INDICATORI } from '@/lib/cruscotto';
import { dataRoma } from '@/lib/tempoRoma';

// Cruscotto del gestore (Fase 1, 21/12/2026). Sola lettura.
//   GET ?anno=2027&mese=3   → obiettivo, KPI di mese e anno, pickup, occupazione futura, semafori, schede degli indicatori
// Solo il Titolare (vista da gestore: include l'obiettivo e i dati economici di tutti gli immobili).
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const check = await richiediSessione(req);
  if ('risposta' in check) return check.risposta;
  const sess = check.sessione;
  if (sess.ruolo !== 'Titolare') return NextResponse.json({ ok: false, error: 'Non disponibile per il tuo ruolo' }, { status: 403 });
  const q = req.nextUrl.searchParams;
  const oggi = dataRoma(new Date());
  const anno = Number(q.get('anno') ?? (Number(oggi.slice(0, 4)) < 2027 ? 2027 : oggi.slice(0, 4)));
  if (!Number.isInteger(anno) || anno < 2020 || anno > 2100) return NextResponse.json({ ok: false, error: 'Anno non valido' }, { status: 400 });
  const mese = q.get('mese') ? Number(q.get('mese')) : undefined;
  if (mese !== undefined && (!Number.isInteger(mese) || mese < 1 || mese > 12)) return NextResponse.json({ ok: false, error: 'Mese non valido' }, { status: 400 });
  try {
    const cruscotto = await leggiCruscotto(anno, oggi, sess.immobiliVisibili, mese);
    return NextResponse.json({ ok: true, cruscotto, indicatori: INDICATORI });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
