'use client';

import { useEffect, useState } from 'react';
import type { InvioAlloggiati, SchedinaAlloggiati, SchedinaDaVerificare } from '../tipi';
import { api, dataIt, notti, nottiTesto } from '../utilita';
import { controlloOspitiSchedine } from '../../../lib/controlloOspiti';

export function CalendariBox({ alloggio, onClose }: { alloggio: { id: string; nome: string }; onClose: () => void }) {
  const [cals, setCals] = useState<{ id: string; nome: string; url: string; attivo: boolean; ultimo_controllo: string | null; ultimo_esito: string | null }[]>([]);
  const [nome, setNome] = useState('Airbnb');
  const [url, setUrl] = useState('');
  const [esiti, setEsiti] = useState<null | { alloggio: string; calendario: string; importate?: { start: string; end: string }[]; conflitti?: { start: string; end: string; tipo: string; motivo: string }[]; mancano: { start: string; end: string; summary: string }[]; inPiu: { start: string; end: string; ospite: string }[]; errore?: string }[]>(null);
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [log, setLog] = useState<{ id: string; quando: string; calendario: string; origine: string; esito: string; eventi_letti: number; importate: number; conflitti: number; da_verificare: number; errore: string | null }[]>([]);
  const [altro, setAltro] = useState('');
  const [errLink, setErrLink] = useState('');
  // Link di export: con il token (protetto) oppure, finché non lo si genera, quello vecchio senza segreto (ancora valido)
  const exportUrl = `${typeof window !== 'undefined' ? window.location.origin : ''}/api/ical/${alloggio.id}.ics${token ? `?t=${token}` : ''}`;

  const [blocchi, setBlocchi] = useState<{ id: string; checkin: string; checkout: string; nota: string | null }[]>([]);
  const [bCheckin, setBCheckin] = useState('');
  const [bCheckout, setBCheckout] = useState('');
  const [bNota, setBNota] = useState('');
  const [bBusy, setBBusy] = useState(false);

  async function caricaBlocchi() { const d = await (await fetch(`/api/nuovo/blocchi?alloggio=${alloggio.id}`)).json(); if (d.ok) setBlocchi(d.blocchi); }
  useEffect(() => { caricaBlocchi(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function aggiungiBlocco() {
    setBBusy(true);
    try {
      const d = await (await fetch('/api/nuovo/blocchi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alloggioId: alloggio.id, checkin: bCheckin, checkout: bCheckout, nota: bNota }) })).json();
      if (!d.ok) { alert(d.error || 'Errore'); return; }
      setBCheckin(''); setBCheckout(''); setBNota(''); await caricaBlocchi();
    } finally { setBBusy(false); }
  }
  async function rimuoviBlocco(id: string) { await fetch('/api/nuovo/blocchi', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rimuovi: id }) }); await caricaBlocchi(); }

  async function carica() { const d = await (await fetch(`/api/nuovo/calendari?alloggio=${alloggio.id}`)).json(); if (d.ok) { setCals(d.calendari.filter((c: { attivo: boolean }) => c.attivo)); setToken(d.token ?? null); setLog(d.log ?? []); } }
  async function rigeneraLink() {
    if (!confirm(token
      ? 'Rigenerare il link? Quello attuale smette di funzionare SUBITO: devi incollare quello nuovo su Airbnb e su Booking, altrimenti le date non si bloccano più e rischi doppie prenotazioni. Procedo?'
      : 'Passare al link protetto (con un segreto)? Il link vecchio smette di funzionare SUBITO: devi incollare quello nuovo su Airbnb e su Booking, altrimenti le date non si bloccano più e rischi doppie prenotazioni. Procedo?')) return;
    setErrLink('');
    const d = await (await fetch('/api/nuovo/calendari', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rigenera: alloggio.id }) })).json();
    if (!d.ok) { setErrLink(d.error || 'Errore'); return; }
    setToken(d.token); navigator.clipboard?.writeText(`${window.location.origin}/api/ical/${alloggio.id}.ics?t=${d.token}`);
  }
  useEffect(() => { carica(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function aggiungi() {
    setBusy(true);
    try { await fetch('/api/nuovo/calendari', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alloggioId: alloggio.id, nome: nome === 'Altro' ? altro.trim() : nome, url }) }); setUrl(''); setAltro(''); await carica(); }
    finally { setBusy(false); }
  }
  async function rimuovi(id: string) { await fetch('/api/nuovo/calendari', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rimuovi: id }) }); await carica(); }
  async function controlla() {
    setBusy(true); setEsiti(null);
    try { const d = await (await fetch(`/api/nuovo/calendari?alloggio=${alloggio.id}&controlla=1`)).json(); if (d.ok) setEsiti(d.esiti); await carica(); }
    finally { setBusy(false); }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()}>
        <button className="x" onClick={onClose}>✕</button>
        <h2>Calendari · {alloggio.nome}</h2>

        <h3 style={{ marginTop: 10 }}>Blocca queste date su Airbnb / Booking</h3>
        <p className="sub">Incolla questo link su Airbnb (Calendario → Importa calendario) e su Booking (Sincronizza calendari): così le prenotazioni dirette registrate qui bloccano le stesse date anche lì.
      </p>
        <div className="form"><label>Link da incollare {token ? <span className="chip" style={{ background: '#1FAA6E22', color: '#1FAA6E' }}>🔒 protetto</span> : <span className="chip" style={{ background: '#FFB23822', color: '#C97A16' }}>vecchio, senza segreto</span>}
          <input readOnly value={exportUrl} onClick={(e) => { (e.target as HTMLInputElement).select(); navigator.clipboard?.writeText(exportUrl); }} />
        </label></div>
        <div className="modalactions"><button className="add" onClick={rigeneraLink}>{token ? '↻ Rigenera il link' : '🔒 Passa al link protetto'}</button></div>
        {errLink && <p className="err">{errLink}</p>}

        <h3 style={{ marginTop: 16 }}>Blocca date senza prenotazione</h3>
        <p className="sub">Per uso personale, manutenzione e simili: senza ospite e senza importi. Blocca le date anche su Airbnb e Booking, come una prenotazione.
      </p>
        {blocchi.map((b) => (
          <div key={b.id} className="row">
            <b>{dataIt(b.checkin)} → {dataIt(b.checkout)}</b> <small>{nottiTesto(notti(b.checkin, b.checkout))}</small> <small style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>{b.nota}</small>
            <button className="linklike" onClick={() => rimuoviBlocco(b.id)}>rimuovi</button>
          </div>
        ))}
        <div className="form">
          <label>Check-in<input type="date" value={bCheckin} onChange={(e) => setBCheckin(e.target.value)} /></label>
          <label>Check-out<input type="date" value={bCheckout} onChange={(e) => setBCheckout(e.target.value)} /></label>
          <label>Nota (facoltativa)<input value={bNota} onChange={(e) => setBNota(e.target.value)} placeholder="es. manutenzione caldaia" /></label>
        </div>
        <div className="modalactions">
          <button className="add" onClick={aggiungiBlocco} disabled={bBusy || !bCheckin || !bCheckout}>{bBusy ? '…' : 'Blocca queste date'}</button>
        </div>

        <h3 style={{ marginTop: 16 }}>Controlla i calendari OTA (per sicurezza)</h3>
        <p className="sub">Incolla qui i link che Airbnb, Booking o altri siti ti danno (puoi metterne più di uno, ognuno con un nome). Il programma li legge e aggiunge le prenotazioni che mancano come &ldquo;da completare&rdquo;, segnala le sovrapposizioni e, se una prenotazione sparisce dal sito, la segna &ldquo;da verificare&rdquo; senza cancellarla.
      </p>
        {cals.map((c) => (
          <div key={c.id} className="row">
            <b>{c.nome}</b> <small style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 180 }}>{c.url}</small>
            <span className="chip" style={{ background: c.ultimo_esito === 'ok' ? '#1FAA6E22' : c.ultimo_esito ? '#E5484D22' : '#8882', color: c.ultimo_esito === 'ok' ? '#1FAA6E' : c.ultimo_esito ? '#E5484D' : '#888' }}>{c.ultimo_esito || 'mai controllato'}</span>
            <button className="linklike" onClick={() => rimuovi(c.id)}>rimuovi</button>
          </div>
        ))}
        <div className="form">
          <label>Piattaforma<select value={nome} onChange={(e) => setNome(e.target.value)}><option>Airbnb</option><option>Booking</option><option>Altro</option></select></label>
          {nome === 'Altro' && <label>Etichetta del canale<input value={altro} onChange={(e) => setAltro(e.target.value)} placeholder="es. Vrbo" /></label>}
          <label>Link iCal<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://..." /></label>
        </div>
        <div className="modalactions">
          <button className="add" onClick={aggiungi} disabled={busy || !/^https?:\/\//.test(url) || (nome === 'Altro' && !altro.trim())}>Aggiungi</button>
          <button className="add" onClick={controlla} disabled={busy || cals.length === 0}>{busy ? '…' : '🔄 Sincronizza ora'}</button>
        </div>
        <h3 style={{ marginTop: 16 }}>Registro delle sincronizzazioni</h3>
        {log.length === 0 ? <p className="empty">Nessuna sincronizzazione ancora registrata.</p> : (
          <div className="tablescroll"><table className="tbl" style={{ minWidth: 480 }}>
            <thead><tr><th>Quando</th><th>Calendario</th><th>Esito</th><th className="num">Eventi</th><th className="num">Importate</th><th className="num">Sovrapp.</th><th className="num">Da verificare</th></tr></thead>
            <tbody>{log.map((l) => (
              <tr key={l.id}>
                <td><small>{new Date(l.quando).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}<br />{l.origine === 'automatica' ? 'automatica' : 'a mano'}</small></td>
                <td>{l.calendario}</td>
                <td><span className="chip" style={{ background: l.esito === 'ok' ? '#1FAA6E22' : l.esito === 'errore' ? '#E5484D22' : '#FFB23822', color: l.esito === 'ok' ? '#1FAA6E' : l.esito === 'errore' ? '#E5484D' : '#C97A16' }}>{l.esito}</span>{l.errore && <><br /><small className="err">{l.errore}</small></>}</td>
                <td className="num">{l.eventi_letti}</td><td className="num">{l.importate}</td><td className="num">{l.conflitti}</td><td className="num">{l.da_verificare}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {esiti && esiti.map((e, i) => (
          <div key={i} style={{ marginTop: 8, fontSize: 13 }}>
            <b>{e.calendario}:</b> {e.errore ? <span className="err">errore — {e.errore}</span>
              : e.mancano.length === 0 && e.inPiu.length === 0 && !e.importate?.length && !e.conflitti?.length ? <span style={{ color: '#1FAA6E' }}>tutto coincide ✓</span>
              : <>
                {(e.importate ?? []).map((m, j) => <div key={'i' + j} style={{ color: '#1FAA6E' }}>✅ {dataIt(m.start)}→{dataIt(m.end)}: importata da {e.calendario} come segnaposto — completa ospite e importo</div>)}
                {(e.conflitti ?? []).map((m, j) => <div key={'c' + j} className="err">⚠️ {m.motivo}</div>)}
                {e.mancano.map((m, j) => <div key={'m' + j} className="err">📥 {dataIt(m.start)}→{dataIt(m.end)}: c&apos;è su {e.calendario}, non qui</div>)}
                {e.inPiu.map((m, j) => <div key={'p' + j} className="err">📤 {dataIt(m.start)}→{dataIt(m.end)} ({m.ospite}): sparita da {e.calendario}: segnata "da verificare" (non cancellata)</div>)}
              </>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function AlloggiatiWebBox({ schedine, daVerificare, inviate, onCambiato }: { schedine: SchedinaAlloggiati[]; daVerificare: SchedinaDaVerificare[]; inviate: InvioAlloggiati[]; onCambiato: () => Promise<void> }) {
  // L'esito dell'ultimo invio resta in cima al riquadro: la prenotazione inviata sparisce
  // dall'elenco "da inviare", quindi il messaggio non può stare lì dentro.
  const [ultimoEsito, setUltimoEsito] = useState<{ ok: boolean; messaggio: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [esiti, setEsiti] = useState<Record<string, { ok: boolean; messaggio: string }>>({});
  const [risolviBusy, setRisolviBusy] = useState<string | null>(null);

  async function risolvi(s: SchedinaDaVerificare, esito: 'Inviata' | 'Da inviare') {
    const messaggioConferma = esito === 'Inviata'
      ? `Confermi di aver verificato SUL PORTALE ALLOGGIATI WEB che la schedina di ${s.nome} ${s.cognome} risulta già inviata? Non farlo a intuito.`
      : `Confermi che la schedina di ${s.nome} ${s.cognome} NON è mai arrivata ad Alloggiati Web e va rimessa tra le "da inviare"?`;
    if (!confirm(messaggioConferma)) return;
    setRisolviBusy(s.id);
    try {
      await api('risolvi-schedina-ambigua', { id: s.id, dati: { esito } });
      await onCambiato();
    } finally {
      setRisolviBusy(null);
    }
  }
  const [dataRicevuta, setDataRicevuta] = useState(() => new Date().toISOString().slice(0, 10));
  const [ricevutaBusy, setRicevutaBusy] = useState(false);
  const [ricevutaErr, setRicevutaErr] = useState('');
  const [ricevutaEsito, setRicevutaEsito] = useState('');

  async function scaricaRicevuta(giorno?: string) {
    const dataRichiesta = giorno ?? dataRicevuta;
    if (giorno) setDataRicevuta(giorno);
    setRicevutaBusy(true); setRicevutaErr(''); setRicevutaEsito('');
    try {
      const r = await fetch('/api/nuovo/alloggiati/ricevuta', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: dataRichiesta }),
      });
      const d = await r.json();
      if (!d.ok) { setRicevutaErr(d.error || 'Errore'); return; }
      const bin = atob(d.pdfBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url; a.download = `ricevuta-alloggiati-${dataRichiesta}.pdf`; a.click();
      URL.revokeObjectURL(url);
      // Come per preventivi/contratti: salvata anche nella cartella Drive di ciascun ospite
      // coperto da questa ricevuta, e comparirà nella scheda "Preventivi" → gruppo dell'ospite.
      const salvate: string[] = d.salvateSuDrive || [];
      const nonSalvate: string[] = d.nonSalvateSuDrive || [];
      if (salvate.length > 0) setRicevutaEsito(`Salvata su Drive per: ${salvate.join(', ')} — la trovi nella scheda Preventivi, sotto ciascun ospite.`);
      if (nonSalvate.length > 0) setRicevutaErr(`Scaricata, ma NON salvata su Drive per: ${nonSalvate.join('; ')}`);
      await onCambiato();
    } catch (e) {
      setRicevutaErr(String(e instanceof Error ? e.message : e));
    } finally {
      setRicevutaBusy(false);
    }
  }

  async function invia(gruppo: SchedinaAlloggiati[]) {
    const g = gruppo[0];
    const discrepanza = controlloOspitiSchedine(g.ospitiAttesi, gruppo.length);
    if (discrepanza && !confirm(
      `⚠️ ATTENZIONE — ${discrepanza}\n\nPer non sbagliare, è meglio correggere prima la prenotazione. Vuoi davvero inviare COMUNQUE così com'è?`
    )) return;
    if (!confirm(
      `Invio VERO e DEFINITIVO alla Polizia di Stato (Alloggiati Web) — ${g.alloggioNome}, arrivo ${dataIt(g.checkin)}:\n` +
      gruppo.map((s) => `• ${s.ospiteNomeCompleto} (${s.tipoAlloggiato || 'tipo mancante'})`).join('\n') +
      '\n\nGli ospiti della prenotazione partono insieme, in un solo invio. Non è annullabile una volta accettato dal sistema. Il sistema valida di nuovo i dati prima di inviare (controllo con il portale) e invia solo se il controllo passa per tutti. Procedo?'
    )) return;
    setBusy(g.prenotazioneId);
    try {
      const r = await fetch('/api/nuovo/alloggiati/invia', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prenotazioneId: g.prenotazioneId, forza: !!discrepanza }),
      });
      const d = await r.json();
      const esito = { ok: !!d.ok, messaggio: d.messaggio || d.error || (d.ok ? 'Inviate.' : 'Errore sconosciuto.') };
      setEsiti((e) => ({ ...e, [g.prenotazioneId]: esito }));
      setUltimoEsito(esito);
      await onCambiato();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card">
      <div className="cardhead"><h2>Alloggiati Web <small>({schedine.length} da inviare)</small></h2></div>
      <p className="sub">
        Qui invii le schedine al portale della Polizia di Stato, una prenotazione per volta (con tutti i suoi ospiti insieme). Non parte mai niente da solo.
        Compaiono solo le prenotazioni de <b>Il Tulipano</b> con canale Airbnb, Booking o Diretto e regime diverso da <b>No Tax</b>: le prenotazioni No Tax e le altre strutture non si inviano mai.
        Prima di ogni invio il programma controlla i dati con il portale e invia solo se il controllo va a buon fine.
      </p>
      {ultimoEsito && (
        <div style={{ background: ultimoEsito.ok ? '#1FAA6E22' : 'var(--coral-soft)', borderRadius: 10, padding: 12, marginBottom: 12 }}>
          <b>{ultimoEsito.ok ? '✅ Invio riuscito' : '⚠️ Invio non riuscito'}</b>
          <p style={{ margin: '4px 0 0' }}>{ultimoEsito.messaggio}</p>
          {ultimoEsito.ok && <p className="sub" style={{ margin: '4px 0 0' }}>Il portale ha accettato le schedine: le trovi qui sotto in &quot;Inviate al portale&quot;, dove puoi scaricare la ricevuta della Polizia.</p>}
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 0', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)', marginBottom: 12 }}>
        <b style={{ fontSize: 13 }}>📄 Ricevuta del giorno</b>
        <input type="date" value={dataRicevuta} onChange={(e) => setDataRicevuta(e.target.value)} />
        <button className="mini" disabled={ricevutaBusy} onClick={() => scaricaRicevuta()}>{ricevutaBusy ? 'scarico…' : '⬇️ Scarica PDF'}</button>
        {ricevutaErr && <p className="err" style={{ flexBasis: '100%', margin: '4px 0 0' }}>{ricevutaErr}</p>}
        {ricevutaEsito && <p className="empty" style={{ flexBasis: '100%', margin: '4px 0 0' }}>{ricevutaEsito}</p>}
      </div>
      <p className="empty" style={{ marginTop: -6, marginBottom: 12 }}>
        Obbligo distinto dall&apos;invio: la Polizia emette una ricevuta per ogni giorno in cui è stato fatto almeno un invio vero — va conservata. Il portale la emette solo per i giorni con un invio reale già effettuato.
      </p>
      {daVerificare.length > 0 && (
        <div style={{ background: 'var(--coral-soft)', borderRadius: 10, padding: 12, marginBottom: 14 }}>
          <b style={{ fontSize: 13 }}>⚠️ Da verificare ({daVerificare.length})</b>
          <p className="empty" style={{ margin: '4px 0 10px' }}>
            Schedine con esito incerto — non risultano più &quot;da inviare&quot; ma non sono state confermate come inviate.
            Controlla sul portale Alloggiati Web prima di scegliere: non tocca mai da sola nulla in automatico.
          </p>
          {daVerificare.map((s) => (
            <div key={s.id} className="docrow">
              <b>{s.nome} {s.cognome}</b>
              <span className="empty">{s.alloggioNome} · arrivo {dataIt(s.checkin)} · stato: {s.stato}</span>
              {s.esitoInvio && <span className="empty" style={{ flexBasis: '100%' }}>{s.esitoInvio}</span>}
              <button className="mini" disabled={risolviBusy === s.id} onClick={() => risolvi(s, 'Inviata')}>✓ era già inviata</button>
              <button className="mini" disabled={risolviBusy === s.id} onClick={() => risolvi(s, 'Da inviare')}>↺ segna da rifare</button>
            </div>
          ))}
        </div>
      )}
      {schedine.length === 0 ? <p className="empty">Nessuna schedina da inviare al momento.</p> : (
        // Raggruppate per prenotazione: due ospiti della stessa prenotazione sono UNA prenotazione
        // con due schedine, non due prenotazioni (così sembrava prima, una riga per ospite).
        [...new Set(schedine.map((s) => s.prenotazioneId))].map((pid) => {
          const gruppo = schedine.filter((s) => s.prenotazioneId === pid);
          const g = gruppo[0];
          const discrepanza = controlloOspitiSchedine(g.ospitiAttesi, gruppo.length);
          return (
            <div key={pid} className="docgroup">
              <h3><span>{g.alloggioNome} · arrivo {dataIt(g.checkin)} · {g.canale}</span><span className="empty">{gruppo.length} ospit{gruppo.length === 1 ? 'e' : 'i'}</span></h3>
              {gruppo.map((s) => (
                <div key={s.id} className="docrow">
                  <b>{s.ospiteNomeCompleto}</b>
                  <span className="empty">{s.tipoAlloggiato || '—'}</span>
                  {s.esitoInvio && <p className="err" style={{ flexBasis: '100%', margin: '4px 0 0' }}>{s.esitoInvio}</p>}
                </div>
              ))}
              {discrepanza && <p className="err" style={{ margin: '6px 0 0' }}>⚠️ {discrepanza}</p>}
              <div className="docrow">
                <button className="mini coral" disabled={busy !== null} style={{ marginLeft: 'auto' }} onClick={() => invia(gruppo)}>
                  {busy === pid ? 'invio…' : discrepanza ? '⚠️ invia comunque…' : gruppo.length === 1 ? '📨 invia adesso' : `📨 invia insieme i ${gruppo.length} ospiti`}
                </button>
                {esiti[pid] && <p className={esiti[pid].ok ? 'empty' : 'err'} style={{ flexBasis: '100%', margin: '4px 0 0' }}>{esiti[pid].messaggio}</p>}
              </div>
            </div>
          );
        })
      )}

      <div className="docgroup" style={{ marginTop: 16 }}>
        <h3><span>✅ Inviate al portale</span><span className="empty">ultimi 60 giorni · {inviate.length}</span></h3>
        {inviate.length === 0 && <p className="empty">Nessun invio negli ultimi 60 giorni.</p>}
        {inviate.map((v) => (
          <div key={v.prenotazioneId} className="docrow" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <b>{v.alloggioNome} · arrivo {dataIt(v.checkin)}</b>
              <span className="pill pill-Accettato">accettata dal portale</span>
              <span className="empty">{new Date(v.inviataIl).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <span>{v.ospiti.map((o) => `${o.nome}${o.tipo ? ` (${o.tipo})` : ''}`).join(', ')}</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {v.ricevutaSalvata ? (
                <span>📄 Ricevuta della Polizia salvata ✓{v.ricevutaUrl && <> · <a href={v.ricevutaUrl} target="_blank" rel="noopener">apri</a></>}</span>
              ) : (
                <>
                  <span className="empty">📄 Ricevuta della Polizia non ancora salvata</span>
                  <button className="mini" disabled={ricevutaBusy} onClick={() => scaricaRicevuta(v.giornoInvio)}>{ricevutaBusy ? 'scarico…' : '⬇️ scarica e salva'}</button>
                </>
              )}
            </div>
          </div>
        ))}
        <p className="empty" style={{ marginTop: 6 }}>
          &quot;Accettata dal portale&quot; vuol dire che Alloggiati Web ha risposto di aver ricevuto le schedine. La prova ufficiale da conservare è la ricevuta: se il portale non la dà ancora, riprova il giorno dopo.
        </p>
      </div>
    </div>
  );
}

export function SinfoniaBox({ immobileId, oggi, onClose }: { immobileId: string; oggi: string; onClose: () => void }) {
  const now = new Date(oggi);
  const [anno, setAnno] = useState(now.getFullYear());
  const [mese, setMese] = useState(now.getMonth() + 1);
  const [r, setR] = useState<{ contenuto: string; totaleArrivi: number; totalePartenze: number; avvisi: string[]; righe: unknown[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setBusy(true);
    fetch(`/api/nuovo/sinfonia?immobile=${immobileId}&anno=${anno}&mese=${mese}`)
      .then((x) => x.json()).then((d) => setR(d.ok ? d : null)).finally(() => setBusy(false));
  }, [immobileId, anno, mese]);

  return (
    <div className="overlay" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()}>
        <button className="x" onClick={onClose}>✕</button>
        <h2>File Sinfonia (portale regionale)</h2>
        <div className="rendctl">
          <select value={mese} onChange={(e) => setMese(Number(e.target.value))}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{new Date(2000, i).toLocaleDateString('it-IT', { month: 'long' })}</option>)}</select>
          <select value={anno} onChange={(e) => setAnno(Number(e.target.value))}>{[now.getFullYear() - 1, now.getFullYear()].map((y) => <option key={y} value={y}>{y}</option>)}</select>
        </div>
        {busy ? <p className="empty">Genero…</p> : !r ? <p className="err">Errore.</p> : (
          <>
            <p className="sub">Arrivi: {r.totaleArrivi} · Partenze: {r.totalePartenze} · {r.righe.length} righe</p>
            {r.avvisi.map((a, i) => <p key={i} className="err">⚠️ {a}</p>)}
            <pre style={{ background: 'var(--bg)', padding: 10, borderRadius: 8, fontSize: 12, overflowX: 'auto', maxHeight: 200 }}>{r.contenuto || '(nessun movimento nel mese)'}</pre>
            <div className="modalactions">
              <a className="add" href={`/api/nuovo/sinfonia?immobile=${immobileId}&anno=${anno}&mese=${mese}&scarica=1`} target="_blank" rel="noopener" style={{ textDecoration: 'none' }}>⬇️ Scarica .txt</a>
            </div>
            <p className="empty" style={{ marginTop: 8 }}>Bozza: la provenienza degli ospiti è stimata dove manca la schedina. Da confrontare col portale Sinfonia reale prima dell&apos;invio.</p>
          </>
        )}
      </div>
    </div>
  );
}
