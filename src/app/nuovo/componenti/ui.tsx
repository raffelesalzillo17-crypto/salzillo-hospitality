'use client';

import { useEffect, useState } from 'react';
import type { Campo, Tema } from '../tipi';
import { applicaTema } from '../utilita';

export function FormModale({ titolo, campi, iniziali = {}, onInvia, onClose }: {
  titolo: string; campi: Campo[]; iniziali?: Record<string, unknown>;
  onInvia: (v: Record<string, unknown>) => Promise<void>; onClose: () => void;
}) {
  const [v, setV] = useState<Record<string, unknown>>(() => {
    const o: Record<string, unknown> = {};
    for (const c of campi) {
      if (iniziali[c.k] !== undefined) { o[c.k] = iniziali[c.k]; continue; }
      // Un <select> senza valore iniziale mostra comunque la prima opzione selezionata (comportamento
      // nativo del browser quando il value controllato non combacia con nessuna opzione) — ma lo
      // stato React restava vuoto, quindi un campo select obbligatorio risultava per sempre "mancante"
      // (bottone Salva disabilitato per sempre) anche se in UI sembrava già valorizzato. Bug scoperto
      // il 22/09/2026: "Nuova spesa" non aveva MAI salvato nulla (0 spese in tutto il sistema) perché
      // il campo Categoria, obbligatorio, non veniva mai considerato compilato finché non lo si
      // riapriva a mano. Difetto dello stesso FormModale, quindi presente in ogni form che lo usa
      // (Spese, Scadenze, Ospiti, Immobili/Alloggi...), non solo in quello dove è stato notato.
      if (c.tipo === 'select' && c.opzioni && c.opzioni.length > 0) { o[c.k] = c.opzioni[0].v; continue; }
      o[c.k] = c.tipo === 'checkbox' ? false : '';
    }
    return o;
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const mancano = campi.some((c) => c.req && !v[c.k]);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()}>
        <button className="x" onClick={onClose}>✕</button>
        <h2>{titolo}</h2>
        <div className="form">
          {campi.map((c) => (
            <label key={c.k}>{c.label}
              {c.tipo === 'select'
                ? <select value={String(v[c.k] ?? '')} onChange={(e) => setV({ ...v, [c.k]: e.target.value })}>
                    {(c.opzioni ?? []).map((o) => <option key={o.v} value={o.v}>{o.t}</option>)}
                  </select>
                : c.tipo === 'textarea'
                ? <textarea rows={6} value={String(v[c.k] ?? '')} onChange={(e) => setV({ ...v, [c.k]: e.target.value })} />
                : c.tipo === 'checkbox'
                ? <input type="checkbox" checked={!!v[c.k]} onChange={(e) => setV({ ...v, [c.k]: e.target.checked })} style={{ width: 'auto', alignSelf: 'flex-start' }} />
                : <input type={c.tipo === 'number' ? 'number' : c.tipo === 'date' ? 'date' : 'text'} step={c.tipo === 'number' ? '0.01' : undefined}
                    value={String(v[c.k] ?? '')} onChange={(e) => setV({ ...v, [c.k]: e.target.value })} />}
            </label>
          ))}
        </div>
        <div className="modalactions">
          <button className="add" disabled={busy} onClick={async () => {
            if (mancano) { setErr('Compila: ' + campi.filter((c) => c.req && !v[c.k]).map((c) => c.label.split(' (')[0]).join(', ') + '.'); return; }
            setBusy(true); setErr('');
            try {
              const out: Record<string, unknown> = {};
              for (const c of campi) {
                const raw = v[c.k];
                // svuotabile (Pacchetto B): un campo lasciato vuoto si cancella davvero invece di restare com'era
                if (c.svuotabile && raw === '') { out[c.k] = ''; continue; }
                out[c.k] = c.tipo === 'number' ? (raw === '' ? undefined : Number(raw)) : raw === '' ? undefined : raw;
              }
              await onInvia(out);
            } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
          }}>{busy ? 'salvo…' : 'Salva'}</button>
          <button onClick={onClose}>Annulla</button>
        </div>
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  );
}

export function TemaToggle() {
  const [t, setT] = useState<Tema>('auto');
  useEffect(() => {
    let v: Tema = 'auto';
    try { v = (localStorage.getItem('sh_tema') as Tema) || 'auto'; } catch { /* */ }
    setT(v); applicaTema(v);
  }, []);
  function scegli(v: Tema) {
    setT(v); applicaTema(v);
    try { localStorage.setItem('sh_tema', v); } catch { /* */ }
  }
  const next: Record<Tema, Tema> = { auto: 'light', light: 'dark', dark: 'auto' };
  const icona: Record<Tema, string> = { auto: '🌗', light: '☀️', dark: '🌙' };
  const label: Record<Tema, string> = { auto: 'automatico', light: 'chiaro', dark: 'scuro' };
  return (
    <button className="tematoggle" onClick={() => scegli(next[t])} title={`Tema: ${label[t]} — tocca per cambiare`}>
      {icona[t]} <span>{label[t]}</span>
    </button>
  );
}

/** Stile grafico: "vetro" (vetro liquido, quello di default) oppure "classico" (quello di prima). Si ricorda su questo dispositivo; ?stile=glass lo prova da un link. */
export function StileToggle() {
  const [glass, setGlass] = useState(true);
  useEffect(() => {
    let v = false;
    try {
      const q = new URLSearchParams(window.location.search).get('stile');
      if (q === 'glass' || q === 'classico') localStorage.setItem('sh_stile', q);
      v = localStorage.getItem('sh_stile') !== 'classico'; // vetro liquido di default; "classico" solo se scelto
    } catch { /* */ }
    setGlass(v);
    if (v) document.documentElement.setAttribute('data-stile', 'glass'); else document.documentElement.removeAttribute('data-stile');
  }, []);
  function cambia() {
    const n = !glass;
    setGlass(n);
    if (n) document.documentElement.setAttribute('data-stile', 'glass'); else document.documentElement.removeAttribute('data-stile');
    try { localStorage.setItem('sh_stile', n ? 'glass' : 'classico'); } catch { /* */ }
  }
  return <button className="stiletoggle" onClick={cambia} title="Cambia lo stile grafico: classico o vetro liquido">{glass ? '💧 vetro' : '▫️ classico'}</button>;
}

function chiaveInBytes(b64: string): Uint8Array {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** Notifiche push (24/11/2026): "🔔" attive su questo dispositivo, "🔕" spente. Su iPhone funzionano solo con l'app aggiunta alla schermata Home. */
export function PushToggle() {
  const [stato, setStato] = useState<'caricamento' | 'nascosto' | 'spente' | 'attive' | 'occupato'>('caricamento');
  const [chiave, setChiave] = useState('');
  useEffect(() => {
    fetch('/api/nuovo/push').then((r) => (r.ok ? r.json() : null)).then(async (d) => {
      if (!d?.ok || !d.chiave) { setStato('nascosto'); return; }
      setChiave(d.chiave);
      // "attive" solo se QUESTO dispositivo è davvero iscritto (l'utente può averne altri)
      let qui = false;
      try { const reg = await navigator.serviceWorker?.getRegistration('/sw.js'); qui = !!(await reg?.pushManager.getSubscription()); } catch { /* */ }
      setStato(d.attivo && qui ? 'attive' : 'spente');
    }).catch(() => setStato('nascosto'));
  }, []);
  if (stato === 'caricamento' || stato === 'nascosto') return null;

  async function attiva() {
    const supportato = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    if (!supportato) {
      alert('Questo dispositivo non permette le notifiche da qui. Su iPhone aggiungi prima questa app alla schermata Home (Condividi → Aggiungi a Home) e riaprila da lì.');
      return;
    }
    setStato('occupato');
    try {
      const permesso = await Notification.requestPermission();
      if (permesso !== 'granted') { alert('Le notifiche sono bloccate per questo sito. Puoi permetterle dalle impostazioni del browser o del telefono.'); setStato('spente'); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: chiaveInBytes(chiave) as BufferSource });
      const r = await fetch('/api/nuovo/push', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sottoscrizione: sub.toJSON(), dispositivo: navigator.userAgent.slice(0, 80) }),
      });
      if (!r.ok) throw new Error('Iscrizione non riuscita');
      await fetch('/api/nuovo/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prova: true }) });
      setStato('attive');
    } catch (e) { alert(e instanceof Error ? e.message : 'Non sono riuscito ad attivare le notifiche.'); setStato('spente'); }
  }
  async function spegni() {
    setStato('occupato');
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = await reg?.pushManager.getSubscription();
      if (sub) { await fetch('/api/nuovo/push', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) }); await sub.unsubscribe(); }
    } catch { /* */ }
    setStato('spente');
  }
  return (
    <button className="stiletoggle" disabled={stato === 'occupato'} onClick={stato === 'attive' ? spegni : attiva}
      title={stato === 'attive' ? 'Notifiche attive su questo dispositivo: tocca per spegnerle' : 'Attiva le notifiche su questo dispositivo'}>
      {stato === 'attive' ? '🔔 notifiche' : '🔕 notifiche'}
    </button>
  );
}
