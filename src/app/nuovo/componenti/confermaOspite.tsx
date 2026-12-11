'use client';

import { useEffect, useState } from 'react';
import { api } from '../utilita';

/**
 * Pacchetto B (11/12/2026): conferma all'ospite con stato reale dell'invio.
 * Il testo arriva dal modulo unico (server, dati dal database, regola delle 48 ore). La conferma si
 * prepara da sola quando la prenotazione diventa Attiva; qui si vede subito il suo stato. Il gestionale
 * NON invia nulla: apre WhatsApp col testo pronto (stato "WhatsApp aperto", che non vuol dire inviato)
 * e registra "Inviato" solo quando Raffaele lo conferma esplicitamente.
 */
type Preparata = {
  stato: string; testo: string | null; linkWhatsapp: string | null; cancellazione: 'gratuita' | 'last-minute' | null;
  motivo?: string; preparataIl: string | null; waApertoIl: string | null; inviataIl: string | null;
  inviataVersionePrecedente: boolean; altriDaInviareOggi: string[];
};

export const COLORI_STATO: Record<string, string> = {
  'Da preparare': '#8C8C93', Preparato: '#C97A16', 'WhatsApp aperto': '#2F7DE1', Inviato: '#1FAA6E', Saltato: '#8C8C93', Annullato: '#8C8C93',
};
export const quando = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '');

/** Copia il testo negli appunti: per mandarlo a mano se manca il telefono o se WhatsApp mostra caratteri strani. */
export function CopiaTesto({ testo }: { testo: string }) {
  const [ok, setOk] = useState(false);
  return <button className="mini" onClick={async () => {
    try { await navigator.clipboard.writeText(testo); setOk(true); setTimeout(() => setOk(false), 1500); } catch { /* appunti non disponibili */ }
  }}>{ok ? '✓ copiato' : '📋 Copia testo'}</button>;
}

export function ConfermaOspite({ prenotazioneId, onCambiato }: { prenotazioneId: string; onCambiato?: () => void | Promise<void> }) {
  const [d, setD] = useState<Preparata | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function carica(soloLettura: boolean) {
    setBusy(true); setErr('');
    try { setD(await api('prepara-conferma', { id: prenotazioneId, dati: { soloLettura } }) as Preparata); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  // All'apertura si legge solo lo stato (nessuna scrittura): la conferma si prepara da sola all'attivazione.
  useEffect(() => {
    let vivo = true;
    api('prepara-conferma', { id: prenotazioneId, dati: { soloLettura: true } })
      .then((r) => { if (vivo) setD(r as Preparata); })
      .catch((e) => { if (vivo) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { vivo = false; };
  }, [prenotazioneId]);
  async function segna(azione: 'whatsapp-aperto' | 'inviato' | 'annulla-invio') {
    try { await api('segna-conferma', { id: prenotazioneId, dati: { azione } }); await carica(true); await onCambiato?.(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
  }

  if (!d) return err ? <p className="err">{err}</p> : <p className="empty" style={{ marginTop: 8 }}>leggo la conferma…</p>;
  return (
    <div className="riquadro-conferma-ospite" style={{ marginTop: 10, padding: 12, borderRadius: 10, background: 'var(--coral-soft)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13 }}>Conferma all’ospite</b>
        <span className="chip" style={{ background: (COLORI_STATO[d.stato] ?? '#8C8C93') + '22', color: COLORI_STATO[d.stato] ?? '#8C8C93' }}>{d.stato}</span>
        {d.cancellazione && <small>{d.cancellazione === 'gratuita' ? 'cancellazione gratuita (>48 h)' : 'last minute (≤48 h)'}</small>}
        {d.preparataIl && d.stato !== 'Inviato' && <small>preparata il {quando(d.preparataIl)}</small>}
        {d.waApertoIl && d.stato === 'WhatsApp aperto' && <small>WhatsApp aperto il {quando(d.waApertoIl)} — non risulta inviata</small>}
        {d.inviataIl && d.stato === 'Inviato' && <small>inviata il {quando(d.inviataIl)}</small>}
      </div>
      {d.inviataVersionePrecedente && (
        <p style={{ margin: '8px 0', fontSize: 13 }}>ℹ️ Una conferma era già stata inviata il {quando(d.inviataIl)}, ma poi la prenotazione è cambiata: questa è la versione aggiornata. Mandala solo se serve.</p>
      )}
      {d.altriDaInviareOggi.length > 0 && (
        <p style={{ margin: '8px 0', fontSize: 13 }}>⚠️ Oggi per questa prenotazione ci sono <b>{d.altriDaInviareOggi.length + 1} comunicazioni distinte</b> da controllare e inviare: questa conferma e {d.altriDaInviareOggi.join(', ')} (in Promemoria).</p>
      )}
      {d.motivo && <p className="sub" style={{ margin: '8px 0' }}>{d.motivo}</p>}
      {d.testo && d.stato !== 'Da preparare' && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, margin: '8px 0', background: 'var(--card, #fff)', padding: 8, borderRadius: 8 }}>{d.testo}</pre>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {d.stato === 'Da preparare' && !d.motivo && <button className="sync" onClick={() => void carica(false)} disabled={busy}>{busy ? 'preparo…' : '💬 Prepara conferma per l’ospite'}</button>}
        {d.testo && d.linkWhatsapp && (d.stato === 'Preparato' || d.stato === 'WhatsApp aperto') && (
          <a className="sync" href={d.linkWhatsapp} target="_blank" rel="noopener" style={{ textDecoration: 'none' }}
            onClick={() => { void segna('whatsapp-aperto'); }}>💬 Apri WhatsApp</a>
        )}
        {d.testo && !d.linkWhatsapp && d.stato !== 'Da preparare' && <small>Manca il telefono dell’ospite: copia il testo e mandalo a mano.</small>}
        {d.testo && d.stato !== 'Da preparare' && <CopiaTesto testo={d.testo} />}
        {d.testo && (d.stato === 'Preparato' || d.stato === 'WhatsApp aperto') && (
          <button className="add" onClick={() => { if (confirm('Confermi di aver INVIATO la conferma all’ospite? (aprire WhatsApp non basta)')) void segna('inviato'); }}>✅ Ho inviato</button>
        )}
        {d.stato === 'Inviato' && <button className="mini" onClick={() => { if (confirm('Segnata come inviata per errore? Torna "da inviare".')) void segna('annulla-invio'); }}>annulla “inviata”</button>}
      </div>
      {err && <p className="err">{err}</p>}
    </div>
  );
}

type PreventivoPreparato = {
  stato: string; testo: string | null; linkWhatsapp: string | null; motivo?: string;
  preparatoIl: string | null; waApertoIl: string | null; inviatoIl: string | null;
};

/**
 * Pacchetto B: messaggio WhatsApp del preventivo. Testo unico dal modulo dei messaggi (server), stato reale:
 * "WhatsApp aperto" non è un invio; "Inviato" solo con "Ho inviato" (conferma esplicita).
 */
export function PreventivoOspite({ preventivoId, puoModificare, onCambiato }: { preventivoId: string; puoModificare: boolean; onCambiato?: () => void | Promise<void> }) {
  const [d, setD] = useState<PreventivoPreparato | null>(null);
  const [err, setErr] = useState('');
  const [giro, setGiro] = useState(0);
  useEffect(() => {
    let vivo = true;
    api('prepara-preventivo', { id: preventivoId })
      .then((r) => { if (vivo) setD(r as PreventivoPreparato); })
      .catch((e) => { if (vivo) setErr(e instanceof Error ? e.message : String(e)); });
    return () => { vivo = false; };
  }, [preventivoId, giro]);
  async function dopo() { setGiro((g) => g + 1); await onCambiato?.(); }

  if (!d) return err ? <p className="err">{err}</p> : <p className="empty">preparo il messaggio…</p>;
  const daInviare = d.stato === 'Preparato' || d.stato === 'WhatsApp aperto';
  return (
    <div className="riquadro-preventivo-ospite" style={{ marginTop: 8, padding: 10, borderRadius: 10, background: 'var(--coral-soft)' }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13 }}>Messaggio WhatsApp</b>
        <span className="chip" style={{ background: (COLORI_STATO[d.stato] ?? '#8C8C93') + '22', color: COLORI_STATO[d.stato] ?? '#8C8C93' }}>{d.stato}</span>
        {d.preparatoIl && <small>preparato il {quando(d.preparatoIl)}</small>}
        {d.waApertoIl && d.stato === 'WhatsApp aperto' && <small>WhatsApp aperto il {quando(d.waApertoIl)} — non risulta inviato</small>}
        {d.inviatoIl && d.stato === 'Inviato' && <small>inviato il {quando(d.inviatoIl)}</small>}
      </div>
      {d.motivo && <p className="sub" style={{ margin: '6px 0' }}>{d.motivo}</p>}
      {d.testo && <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, margin: '8px 0', background: 'var(--card, #fff)', padding: 8, borderRadius: 8 }}>{d.testo}</pre>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {d.testo && d.linkWhatsapp && <a className="add" href={d.linkWhatsapp} target="_blank" rel="noopener" style={{ textDecoration: 'none' }}
          onClick={() => { if (puoModificare) void api('segna-preventivo-whatsapp', { id: preventivoId }).then(dopo).catch(() => {}); }}>💬 Apri WhatsApp</a>}
        {d.testo && !d.linkWhatsapp && <small>Manca il telefono del cliente: copia il testo e mandalo a mano.</small>}
        {d.testo && <CopiaTesto testo={d.testo} />}
        {puoModificare && daInviare && <button className="mini" onClick={async () => {
          if (!confirm('Confermi di aver INVIATO il preventivo all’ospite? (aprire WhatsApp non basta)')) return;
          try { await api('stato-preventivo', { id: preventivoId, dati: { stato: 'Inviato' } }); await dopo(); }
          catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
        }}>✅ Ho inviato</button>}
      </div>
      {err && <p className="err">{err}</p>}
    </div>
  );
}
