'use client';

import { useEffect, useRef, useState } from 'react';
import { CANALI_SCELTA, canaleConIncasso } from '@/lib/canali';
import { REGIMI_PRENOTAZIONE } from '@/lib/regimePrenotazione';
import type { Alloggio, DatiSch, Ospite, Prenotazione, TabelleAll } from '../tipi';
import { MQ_TELEFONO, SCH_VUOTA, api, dataIt, eur, leggiImporto as leggiImportoTesto, neg, normAll, notti, nottiTesto, preparaFile, ridimensiona, rispostaCaricamento } from '../utilita';
import { nonAttiva } from '@/lib/statiPrenotazione';
import { CercaOspite } from './cercaOspite';
import { ConfermaOspite } from './confermaOspite';

/** "120,50" e "120.50" sono lo stesso importo: la tastiera italiana mette la virgola. */
// Importi scritti o incollati ("120,50", "1.471,00 €", "€ 1,471.00"): stessa lettura dei preventivi (utilita.ts). Vuoto o illeggibile = NaN.
function leggiImporto(testo: string): number {
  const v = leggiImportoTesto(testo);
  return v === '' ? NaN : Number(v);
}

const TIPI_OSPITE = [['16', 'Ospite singolo'], ['17', 'Capofamiglia'], ['18', 'Capogruppo'], ['19', 'Familiare'], ['20', 'Membro gruppo']] as const;
const codiceTipo = (rapporto: string) => TIPI_OSPITE.find(([, nome]) => rapporto.startsWith(nome))?.[0] ?? '';

/** I ruoli delle schedine di UNA prenotazione devono stare insieme: un solo ospite = "singolo";
 *  più ospiti = un capofamiglia con i familiari, oppure un capogruppo con i membri del gruppo.
 *  Ritorna la frase da mostrare se non tornano, '' se è tutto a posto. */
export function avvisoRuoli(schedine: Prenotazione['schedine']): string {
  const c = schedine.map((s) => codiceTipo(s.rapporto));
  const quanti = (k: string) => c.filter((x) => x === k).length;
  if (c.length < 2) return c[0] && c[0] !== '16' ? 'C’è un solo ospite: il tipo giusto è "Ospite singolo" (oppure manca la schedina degli altri).' : '';
  if (quanti('16')) return 'Con più ospiti nessuno può essere "Ospite singolo": serve un capofamiglia (o capogruppo) e gli altri familiari (o membri).';
  if (quanti('17') + quanti('18') !== 1) return 'Serve una sola persona di riferimento: un capofamiglia oppure un capogruppo.';
  if (quanti('17') && quanti('20')) return 'Con un capofamiglia gli altri devono essere "Familiare", non "Membro gruppo".';
  if (quanti('18') && quanti('19')) return 'Con un capogruppo gli altri devono essere "Membro gruppo", non "Familiare" (oppure il primo va messo come "Capofamiglia").';
  return '';
}

export function DocumentiPrenotazione({ prenotazioneId, puoModificare, schedine, onCambiato }: {
  prenotazioneId: string; puoModificare: boolean; schedine: Prenotazione['schedine']; onCambiato: () => Promise<void>;
}) {
  type Doc = { id: string; nome: string; driveUrl: string | null; mime: string | null; caricatoIl: string };
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [sch, setSch] = useState<DatiSch | null>(null);
  const [tab, setTab] = useState<TabelleAll | null>(null);

  async function carica() {
    try {
      const r = await fetch(`/api/nuovo/documenti-prenotazione?prenotazione=${prenotazioneId}`);
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Errore');
      setDocs(d.documenti);
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); setDocs([]); }
  }
  useEffect(() => {
    fetch(`/api/nuovo/documenti-prenotazione?prenotazione=${prenotazioneId}`)
      .then((x) => x.json())
      .then((d) => { if (d.ok) setDocs(d.documenti); else { setErr(d.error || 'Errore'); setDocs([]); } })
      .catch((e) => { setErr(String(e instanceof Error ? e.message : e)); setDocs([]); });
  }, [prenotazioneId]);

  async function invia(lista: FileList | null) {
    if (!lista || !lista.length) return;
    setBusy(true); setErr(''); setOk('');
    try {
      const fd = new FormData();
      fd.append('prenotazione', prenotazioneId);
      for (const f of Array.from(lista)) fd.append('file', await preparaFile(f));
      const d = await rispostaCaricamento(await fetch('/api/nuovo/documenti-prenotazione', { method: 'POST', body: fd }));
      if (!d.ok) throw new Error(d.error || 'Errore');
      await carica();
      setOk(`✅ ${d.caricati} file caricat${d.caricati === 1 ? 'o' : 'i'} su questa prenotazione.`);
      await onCambiato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  async function elimina(id: string) {
    if (!confirm('Togliere questo documento? Il file va nel cestino di Drive.')) return;
    setBusy(true); setErr(''); setOk('');
    try {
      const r = await fetch(`/api/nuovo/documenti-prenotazione?id=${id}`, { method: 'DELETE' });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Errore');
      await carica();
      await onCambiato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  async function leggi(docId: string) {
    setBusy(true); setErr(''); setOk('');
    try {
      const r = await fetch('/api/nuovo/schedina-da-documento', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentoId: docId }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Errore');
      if (!tab) setTab(await fetch('/checkin/tabelle.json').then((x) => x.json()));
      // Il tipo di ospite proposto dipende da chi c'è già su questa prenotazione: il primo è
      // "singolo", dal secondo in poi "familiare" (o "membro gruppo" se il primo è un capogruppo).
      const giaCapogruppo = schedine.some((x) => codiceTipo(x.rapporto) === '18');
      const proposto = schedine.length === 0 ? '16' : giaCapogruppo ? '20' : '19';
      setSch({ ...SCH_VUOTA, ...d.dati, tipoAlloggiatoCodice: proposto, comuneNascitaCodice: '' });
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  async function creaSchedina() {
    if (!sch) return;
    setBusy(true); setErr('');
    try {
      const r = await fetch('/api/nuovo/schedina', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prenotazioneId, ospite: sch }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Errore');
      setOk(`✅ Schedina creata per ${sch.nome} ${sch.cognome}: la vedi qui sotto, tra le schedine di questa prenotazione, e in Alloggiati Web.`);
      setSch(null);
      await onCambiato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  const set = (k: keyof DatiSch, v: string) => setSch((s) => (s ? { ...s, [k]: v } : s));
  const nataInItalia = !!sch && normAll(sch.statoNascita) === 'ITALIA';
  const candidati = sch && tab && nataInItalia ? tab.comuni.filter((c) => normAll(c.nome) === normAll(sch.luogoNascita)) : [];
  const campo = (label: string, k: keyof DatiSch, extra: { list?: string; placeholder?: string } = {}) => (
    <label style={{ display: 'block', margin: '5px 0' }}>
      <span className="sub">{label}</span>
      <input value={sch ? sch[k] : ''} onChange={(e) => set(k, e.target.value)} list={extra.list} placeholder={extra.placeholder}
        style={{ display: 'block', width: '100%', boxSizing: 'border-box' }} />
    </label>
  );

  return (
    <div style={{ marginTop: 14 }}>
      <b>📎 Documenti degli ospiti</b>
      {docs === null && <p className="sub">Carico…</p>}
      {docs && docs.length === 0 && <p className="sub">Nessun documento ancora.</p>}
      {docs && docs.map((d) => (
        <div key={d.id} style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0', flexWrap: 'wrap' }}>
          {d.mime?.startsWith('image/') && d.mime !== 'image/heic' && d.mime !== 'image/heif' && (
            <a href={`/api/nuovo/documenti-prenotazione?file=${d.id}`} target="_blank" rel="noopener" title="Apri la foto">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/nuovo/documenti-prenotazione?file=${d.id}`} alt={d.nome} loading="lazy"
                style={{ width: 72, height: 54, objectFit: 'cover', borderRadius: 6, border: '1px solid var(--line)', display: 'block' }} />
            </a>
          )}
          <a href={`/api/nuovo/documenti-prenotazione?file=${d.id}`} target="_blank" rel="noopener">{d.nome}</a>
          {d.driveUrl && <a className="sub" href={d.driveUrl} target="_blank" rel="noopener">Drive</a>}
          <span className="sub" style={{ marginLeft: 'auto' }}>{new Date(d.caricatoIl).toLocaleDateString('it-IT')}</span>
          {puoModificare && d.mime?.startsWith('image/') && (
            <button className="mini" disabled={busy} onClick={() => leggi(d.id)} title="Leggi il documento e precompila la schedina Alloggiati">🔍 Leggi</button>
          )}
          {puoModificare && <button className="mini" disabled={busy} onClick={() => elimina(d.id)} title="Togli il documento">✕</button>}
        </div>
      ))}
      {puoModificare && (
        <label className="sync" style={{ display: 'inline-block', marginTop: 6, cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.6 : 1 }}>
          {busy ? 'Un attimo…' : '＋ Aggiungi documenti (foto o PDF)'}
          <input type="file" accept="image/*,application/pdf" multiple disabled={busy} style={{ display: 'none' }}
            onChange={(e) => { invia(e.target.files); e.target.value = ''; }} />
        </label>
      )}

      {sch && tab && (
        <div style={{ marginTop: 10, padding: 10, border: '1px solid var(--line)', borderRadius: 8 }}>
          <b>Schedina Alloggiati — controlla i dati letti</b>
          <p className="sub">Compilati dalla lettura automatica: correggi se serve prima di creare la schedina.</p>
          {campo('Cognome', 'cognome')}
          {campo('Nome', 'nome')}
          <label style={{ display: 'block', margin: '5px 0' }}>
            <span className="sub">Sesso</span>
            <select value={sch.sesso} onChange={(e) => set('sesso', e.target.value)} style={{ display: 'block' }}>
              <option value="">—</option><option value="M">M</option><option value="F">F</option>
            </select>
          </label>
          {campo('Data di nascita', 'dataNascita', { placeholder: 'GG/MM/AAAA' })}
          {campo('Stato di nascita', 'statoNascita', { list: 'dl-stati-sch' })}
          {campo('Comune / città di nascita', 'luogoNascita')}
          {nataInItalia && candidati.length > 1 && (
            <label style={{ display: 'block', margin: '5px 0' }}>
              <span className="sub">Più comuni con questo nome: scegli la provincia</span>
              <select value={sch.comuneNascitaCodice} onChange={(e) => set('comuneNascitaCodice', e.target.value)} style={{ display: 'block' }}>
                <option value="">— scegli —</option>
                {candidati.map((c) => <option key={c.codice} value={c.codice}>{c.nome} ({c.provincia})</option>)}
              </select>
            </label>
          )}
          {nataInItalia && candidati.length === 0 && sch.luogoNascita && <p className="sub" style={{ color: '#d33' }}>Comune non trovato nelle tabelle ufficiali: controlla il nome.</p>}
          {campo('Cittadinanza', 'cittadinanza', { list: 'dl-stati-sch' })}
          <label style={{ display: 'block', margin: '5px 0' }}>
            <span className="sub">Tipo di documento</span>
            <select value={sch.tipoDocumento} onChange={(e) => set('tipoDocumento', e.target.value)} style={{ display: 'block' }}>
              <option value="">—</option><option value="Carta d'identità">Carta d&apos;identità</option>
              <option value="Passaporto">Passaporto</option><option value="Patente">Patente</option>
            </select>
          </label>
          {campo('Numero documento', 'numeroDocumento')}
          {campo('Luogo di rilascio (facoltativo)', 'luogoRilascioDocumento')}
          <label style={{ display: 'block', margin: '5px 0' }}>
            <span className="sub">Tipo di ospite{schedine.length > 0 ? ` — su questa prenotazione c’è già ${schedine.map((x) => `${x.nome} (${x.rapporto || '—'})`).join(', ')}` : ''}</span>
            <select value={sch.tipoAlloggiatoCodice} onChange={(e) => set('tipoAlloggiatoCodice', e.target.value)} style={{ display: 'block' }}>
              <option value="16">Ospite singolo</option><option value="17">Capofamiglia</option><option value="18">Capogruppo</option>
              <option value="19">Familiare</option><option value="20">Membro gruppo</option>
            </select>
          </label>
          <datalist id="dl-stati-sch">{tab.stati.map((s) => <option key={s.codice} value={s.nome} />)}</datalist>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button className="sync" disabled={busy} onClick={creaSchedina}>{busy ? 'Un attimo…' : 'Crea schedina'}</button>
            <button className="mini" disabled={busy} onClick={() => setSch(null)}>Annulla</button>
          </div>
        </div>
      )}
      {ok && <p style={{ color: '#1FAA6E' }}>{ok}</p>}
      {err && <p style={{ color: '#d33' }}>{err}</p>}
    </div>
  );
}

export function DettaglioPrenotazione({ p, alloggi, puoModificare, titolare, puoVedereDocumenti, apriPagamentoSubito, recensioneDalMotore = false, onClose, onSalvato, onCambiato }: {
  p: Prenotazione; alloggi: Alloggio[]; puoModificare: boolean; titolare?: boolean; puoVedereDocumenti?: boolean; apriPagamentoSubito?: boolean; onClose: () => void; onSalvato: () => void;
  /** Pacchetto B: true quando la richiesta di recensione è gestita dal motore delle regole (fase attiva): il vecchio pulsante sparisce. */
  recensioneDalMotore?: boolean;
  /** Ricarica i dati senza chiudere la scheda (documenti e schedine appena aggiunti). */
  onCambiato: () => Promise<void>;
}) {
  const [errTipo, setErrTipo] = useState('');
  // Numeri di documento: mascherati di default; solo il Titolare può mostrarli (viene registrato).
  const [visti, setVisti] = useState<Record<string, string>>({});
  async function mostraDocumento(id: string) {
    if (visti[id] !== undefined) { setVisti(({ [id]: _tolto, ...resto }) => resto); return; }
    try {
      const r = await (await fetch('/api/nuovo/rivela', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo: 'documento', id }) })).json();
      if (!r.ok) throw new Error(r.error || 'Errore');
      setVisti((v) => ({ ...v, [id]: r.valore }));
    } catch (e) { setErrTipo(e instanceof Error ? e.message : String(e)); }
  }
  async function cambiaTipo(id: string, tipoAlloggiatoCodice: string) {
    setErrTipo('');
    try {
      const r = await fetch('/api/nuovo/schedina', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, tipoAlloggiatoCodice }),
      });
      const d = await r.json();
      if (!d.ok) throw new Error(d.error || 'Errore');
      await onCambiato();
    } catch (e) { setErrTipo(String(e instanceof Error ? e.message : e)); }
  }
  const [modifica, setModifica] = useState(false);
  const [f, setF] = useState({ checkin: p.checkin, checkout: p.checkout, canale: p.canale, lordo: String(p.lordo), numeroOspiti: String(p.numeroOspiti || 1), stato: p.stato, note: p.note, alloggioId: alloggi.find((a) => a.nome === p.alloggio)?.id ?? '', regime: p.regimePrenotazione ?? 'Ordinario', regimeMotivo: p.regimeMotivo ?? '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [menuAzioni, setMenuAzioni] = useState(false);
  const [confermaCanc, setConfermaCanc] = useState<null | { conPenale: boolean; penale: string }>(null);
  // La conferma si porta al centro del foglio appena compare: niente sotto il piede.
  const confRef = useRef<HTMLDivElement>(null);
  const inConferma = !!confermaCanc;
  useEffect(() => { if (inConferma) confRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); }, [inConferma]);
  const residuo = Math.max(0, Math.round((p.lordo - p.pagamenti.reduce((s, pg) => s + pg.importo, 0)) * 100) / 100);
  const [pag, setPag] = useState<null | { tipo: string; importo: string; metodo: string }>(
    apriPagamentoSubito && p.origine !== 'Foglio' ? { tipo: 'Saldo', importo: residuo ? String(residuo) : '', metodo: 'Contanti' } : null,
  );

  async function salvaPagamento() {
    if (!pag) return;
    if (!Number.isFinite(leggiImporto(pag.importo))) { setErr('Importo non valido: scrivi per esempio 120 o 120,50.'); return; }
    setBusy(true); setErr('');
    try {
      await api('aggiungi-pagamento', { dati: { prenotazioneId: p.id, tipo: pag.tipo, importo: leggiImporto(pag.importo), metodo: pag.metodo } });
      setPag(null); onSalvato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  async function salva() {
    setBusy(true); setErr('');
    try {
      await api('aggiorna-prenotazione', { id: p.id, dati: { checkin: f.checkin, checkout: f.checkout, canale: f.canale, lordo: leggiImporto(f.lordo), numeroOspiti: Number(f.numeroOspiti) || 1, stato: f.stato, note: f.note, alloggioId: f.alloggioId, regimePrenotazione: f.regime, regimeMotivo: f.regimeMotivo } });
      onSalvato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }
  async function cancella() {
    if (!confermaCanc) return;
    const conPenale = confermaCanc.conPenale;
    const imp = conPenale ? leggiImporto(confermaCanc.penale) : undefined;
    if (conPenale && !Number.isFinite(imp)) { setErr('Indica l\'importo della penale.'); return; }
    setBusy(true); setErr('');
    try {
      await api('cancella-prenotazione', { id: p.id, dati: { conPenale, importoPenale: imp } });
      onSalvato();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  async function elimina() {
    if (!confirm(`Eliminare la prenotazione di ${p.ospite} (${dataIt(p.checkin)} → ${dataIt(p.checkout)})? Sparisce dalla lista${p.stato === 'Cancellata con penale' ? ' e la penale non conta più negli incassi' : ''}. Resta 30 giorni nel cestino.`)) return;
    setBusy(true); setErr('');
    try {
      await api('elimina-prenotazione', { id: p.id });
      await onCambiato(); onClose();
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  return (
    <div className="overlay" onClick={onClose}>
      <div className="card modal" onClick={(e) => e.stopPropagation()}>
        <button className="x" onClick={onClose}>✕</button>
        <span className="eyebrow">{p.alloggio} · {p.immobile}</span>
        <h2>{p.ospite}</h2>

        {!modifica ? (
          <>
            <p className="sub">{dataIt(p.checkin)} → {dataIt(p.checkout)} · {nottiTesto(notti(p.checkin, p.checkout))} · {p.canale} · {p.stato}</p>
            {p.telefono && <p>📞 {p.telefono}</p>}
            <table className="tbl"><tbody>
              <tr><td>Lordo</td><td className="num">{eur(p.lordo)}</td></tr>
              {p.commissione > 0 && <tr><td>Commissione</td><td className="num">{neg(p.commissione)}</td></tr>}
              {p.cedolare > 0 && <tr><td>Cedolare</td><td className="num">{neg(p.cedolare)}</td></tr>}
              <tr><td>Pulizia</td><td className="num">{neg(p.costoPulizia)}</td></tr>
              {p.feeGestione > 0 && <tr><td>Commissione di gestione</td><td className="num">{neg(p.feeGestione)}</td></tr>}
              <tr className="tot"><td>Utile</td><td className="num strong">{eur(p.utile)}</td></tr>
              <tr><td>Netto proprietario</td><td className="num">{eur(p.nettoProprietario)}</td></tr>
            </tbody></table>
            {p.penaleImporto != null && <p>Penale: {eur(p.penaleImporto)}</p>}
            {p.note && <p className="sub">{p.note}</p>}
            <DocumentiPrenotazione prenotazioneId={p.id} puoModificare={puoModificare} schedine={p.schedine} onCambiato={onCambiato} />

            {p.pagamenti.length > 0 && (
              <table className="tbl" style={{ marginTop: 10 }}><tbody>
                <tr><td colSpan={2}><b style={{ fontSize: 13 }}>Pagamenti registrati</b></td></tr>
                {p.pagamenti.map((pg) => (
                  <tr key={pg.id}><td>{pg.tipo} · {dataIt(pg.data)}{pg.metodo ? ` · ${pg.metodo}` : ''}</td><td className="num">{eur(pg.importo)}</td></tr>
                ))}
                <tr className="tot"><td>Totale incassato</td><td className="num strong">{eur(p.pagamenti.reduce((s, pg) => s + pg.importo, 0))}</td></tr>
              </tbody></table>
            )}

            {p.schedine.length > 0 && (
              <table className="tbl" style={{ marginTop: 10 }}><tbody>
                <tr><td colSpan={2}><b style={{ fontSize: 13 }}>Schedine degli ospiti di questa prenotazione ({p.schedine.length})</b></td></tr>
                {p.schedine.map((s) => (
                  <tr key={s.id}>
                    <td>{s.cognome} {s.nome}{' '}
                      {puoModificare && s.stato === 'Da inviare' ? (
                        <select value={codiceTipo(s.rapporto)} onChange={(e) => cambiaTipo(s.id, e.target.value)} title="Tipo di ospite">
                          {!codiceTipo(s.rapporto) && <option value="">{s.rapporto || '—'}</option>}
                          {TIPI_OSPITE.map(([cod, nome]) => <option key={cod} value={cod}>{nome}</option>)}
                        </select>
                      ) : <small className="sub">({s.rapporto || '—'})</small>}
                    </td>
                    <td className="num"><small>{s.tipoDocumento || '—'} {visti[s.id] ?? s.numeroDocumento} · {s.stato}</small>{puoVedereDocumenti && s.numeroDocumento && <button className="mini" style={{ marginLeft: 6 }} onClick={() => mostraDocumento(s.id)}>{visti[s.id] !== undefined ? 'nascondi' : 'mostra'}</button>}</td>
                  </tr>
                ))}
                {avvisoRuoli(p.schedine) && <tr><td colSpan={2}><small style={{ color: '#d33' }}>⚠️ {avvisoRuoli(p.schedine)}</small></td></tr>}
                {errTipo && <tr><td colSpan={2}><small style={{ color: '#d33' }}>{errTipo}</small></td></tr>}
              </tbody></table>
            )}

            {puoModificare && (pag ? (
              <div className="form" style={{ marginTop: 10, padding: 12, background: 'var(--coral-soft)', borderRadius: 10 }}>
                <b style={{ fontSize: 13 }}>Registra un pagamento</b>
                <label>Tipo<select value={pag.tipo} onChange={(e) => setPag({ ...pag, tipo: e.target.value })}>{['Caparra', 'Saldo', 'Rimborso'].map((t) => <option key={t}>{t}</option>)}</select></label>
                <label>Importo €<input type="text" inputMode="decimal" autoComplete="off" placeholder="0,00" value={pag.importo} onChange={(e) => setPag({ ...pag, importo: e.target.value })} autoFocus /></label>
                <label>Metodo<select value={pag.metodo} onChange={(e) => setPag({ ...pag, metodo: e.target.value })}>{['Bonifico', 'Contanti', 'Carta', 'Piattaforma'].map((m) => <option key={m}>{m}</option>)}</select></label>
                <div className="modalactions">
                  <button className="add" onClick={salvaPagamento} disabled={busy || !pag.importo}>{busy ? 'salvo…' : 'Salva pagamento'}</button>
                  <button onClick={() => setPag(null)}>Annulla</button>
                </div>
              </div>
            ) : (
              <p style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <a className="sync" href={`/api/nuovo/documento?tipo=conferma&prenotazione=${p.id}&download=1`} target="_blank" rel="noopener" style={{ textDecoration: 'none' }}>📄 Conferma per l&apos;ospite</a>
                {/* Pacchetto B (11/12/2026): la conferma su WhatsApp ora si prepara dal modulo unico, con stato
                    reale dell'invio (riquadro qui sotto). Il pulsante "Chiedi recensione" RESTA finché la fase
                    recensione non è attiva nel motore delle regole; da quel momento sparisce da solo e la
                    richiesta passa solo dal motore, con il link di ogni alloggio. */}
                {/* Solo Il Tulipano (unica struttura con link recensioni Google confermato, vedi
                    reviewMessage in src/lib/telegramDigest.ts) e solo da check-out avvenuto —
                    prima non ha senso chiedere una recensione. Riportata in dashboard il
                    22/09/2026 su richiesta di Raffaele: prima esisteva solo come promemoria
                    Telegram automatico (digest serale), non come azione manuale da qui. */}
                {!recensioneDalMotore && p.telefono && p.alloggio === 'Il Tulipano' && p.checkout <= new Date().toISOString().slice(0, 10) && (() => {
                  const t = p.telefono.replace(/[^\d]/g, '');
                  const num = t.length === 10 ? '39' + t : t;
                  const link = 'https://g.page/r/CVxuMMgN8XDNEAE/review';
                  const msg = `Grazie per aver soggiornato al B&B Il Tulipano! 🌷\n\nSperiamo che tutto sia andato per il meglio e che vi siate trovati bene con noi.\n\nSe vi va, una recensione su Google ci aiuterebbe moltissimo — bastano due minuti:\n⭐ ${link}\n\nGrazie di cuore, per noi è un piccolo gesto che conta davvero.\n\nA presto! 🌷\nSalzillo Hospitality — B&B Il Tulipano`;
                  return <a className="sync" href={`https://wa.me/${num}?text=${encodeURIComponent(msg)}`} target="_blank" rel="noopener" style={{ textDecoration: 'none' }}>⭐ Chiedi recensione</a>;
                })()}
                {p.origine !== 'Foglio' && <button className="sync" onClick={() => setPag({ tipo: 'Caparra', importo: '', metodo: 'Bonifico' })}>💰 Registra pagamento</button>}
              </p>
            ))}
            {puoModificare && !pag && <ConfermaOspite prenotazioneId={p.id} />}

            {puoModificare && !confermaCanc && (
              <div className="modalactions piede-pren">
                <button className="add" onClick={() => { setMenuAzioni(false); setModifica(true); }}>Modifica</button>
                {p.stato === 'Attiva' && (
                  <button type="button" className="btn-cancella" onClick={() => { setMenuAzioni(false); setConfermaCanc({ conPenale: false, penale: '' }); }}>Cancella</button>
                )}
                {titolare && nonAttiva(p.stato) && (
                  <button type="button" className="btn-cancella" onClick={elimina} disabled={busy}>{busy ? 'elimino…' : '🗑 Elimina'}</button>
                )}
              </div>
            )}
            {confermaCanc && (
              <div className="conferma-canc riquadro-conferma" role="dialog" aria-labelledby="titolo-cancella" ref={confRef}>
                <b id="titolo-cancella">{confermaCanc.conPenale ? 'Cancellare con penale?' : 'Cancellare la prenotazione?'}</b>
                <p>{p.ospite}</p>
                <p>{dataIt(p.checkin)} → {dataIt(p.checkout)} · {nottiTesto(notti(p.checkin, p.checkout))} · {p.alloggio}</p>
                <p>Importo {eur(p.lordo)}</p>
                <p className="sub">{confermaCanc.conPenale ? 'Le date tornano libere e la penale conta come incasso.' : 'Resta nella lista come cancellata e le date tornano libere.'}</p>
                <label className="riga-check"><input type="checkbox" checked={confermaCanc.conPenale} onChange={(e) => setConfermaCanc({ ...confermaCanc, conPenale: e.target.checked })} /> Con penale (l&apos;ospite paga comunque una parte)</label>
                {confermaCanc.conPenale && (
                  <label>Importo penale €
                    <input inputMode="decimal" autoComplete="off" value={confermaCanc.penale} onChange={(e) => setConfermaCanc({ ...confermaCanc, penale: e.target.value })} />
                  </label>
                )}
                <div className="bottoni">
                  <button type="button" className="pericolo" onClick={cancella} disabled={busy}>{busy ? 'cancello…' : 'Conferma cancellazione'}</button>
                  <button type="button" onClick={() => setConfermaCanc(null)} disabled={busy}>Annulla</button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="form">
            <label>Alloggio<select value={f.alloggioId} onChange={(e) => setF({ ...f, alloggioId: e.target.value })}>{alloggi.map((a) => <option key={a.id} value={a.id}>{a.nome}</option>)}</select></label>
            <label>Check-in<input type="date" value={f.checkin} onChange={(e) => setF({ ...f, checkin: e.target.value })} /></label>
            <label>Check-out<input type="date" value={f.checkout} onChange={(e) => setF({ ...f, checkout: e.target.value })} /></label>
            {notti(f.checkin, f.checkout) > 0 && <p className="sub">= {nottiTesto(notti(f.checkin, f.checkout))}</p>}
            <label>Ospiti<input type="number" min="1" value={f.numeroOspiti} onChange={(e) => setF({ ...f, numeroOspiti: e.target.value })} /></label>
            <label>Canale<select value={f.canale} onChange={(e) => setF({ ...f, canale: e.target.value })}>{(f.canale === 'No Tax' ? [...CANALI_SCELTA, 'No Tax'] : CANALI_SCELTA).map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Regime fiscale<select value={f.regime} onChange={(e) => setF({ ...f, regime: e.target.value })}>{REGIMI_PRENOTAZIONE.map((r) => <option key={r}>{r}</option>)}</select></label>
            {f.regime === 'Esente da tassa di soggiorno' && <label>Motivo dell'esenzione<input value={f.regimeMotivo} onChange={(e) => setF({ ...f, regimeMotivo: e.target.value })} /></label>}
            <label>Lordo €<input type="text" inputMode="decimal" autoComplete="off" value={f.lordo} onChange={(e) => setF({ ...f, lordo: e.target.value })} /></label>
            <label>Stato<select value={f.stato} onChange={(e) => setF({ ...f, stato: e.target.value })}>{['Attiva', 'In attesa di conferma', 'Cancellata', 'Cancellata con penale', 'No-show'].map((s) => <option key={s}>{s}</option>)}</select></label>
            <label>Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <div className="modalactions">
              <button className="add" onClick={salva} disabled={busy}>{busy ? 'salvo…' : 'Salva'}</button>
              <button onClick={() => setModifica(false)}>Annulla</button>
            </div>
          </div>
        )}
        {err && <p className="err">{err}</p>}
      </div>
    </div>
  );
}

export function FormPrenotazione({ alloggi, ospiti, onClose, onSalvato }: {
  alloggi: Alloggio[]; ospiti: Ospite[]; onClose: () => void; onSalvato: (idCreata?: string) => void;
}) {
  const [f, setF] = useState({
    alloggioId: alloggi[0]?.id ?? '', ospiteId: '', ospiteNome: '', ospiteCognome: '', ospiteTelefono: '',
    checkin: '', checkout: '', numeroOspiti: '1', canale: 'Diretto', lordo: '', codiceConfermaCanale: '', note: '', regime: 'Ordinario', regimeMotivo: '',
  });
  const [anteprima, setAnteprima] = useState<{ utile: number; nettoProprietario: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const nuovoOspite = f.ospiteId === '';
  // Su telefono il modulo si compila in due passaggi (ospite e date, poi prezzo e dettagli); su computer resta una pagina sola.
  const [passo, setPasso] = useState(1);
  const [compatto, setCompatto] = useState(false);
  useEffect(() => {
    const q = window.matchMedia(MQ_TELEFONO);
    const aggiorna = () => setCompatto(q.matches);
    aggiorna();
    q.addEventListener('change', aggiorna);
    return () => q.removeEventListener('change', aggiorna);
  }, []);

  useEffect(() => {
    const lordo = leggiImporto(f.lordo);
    if (!f.alloggioId || !f.lordo.trim() || !Number.isFinite(lordo)) { setAnteprima(null); return; }
    api('anteprima-importi', { dati: { alloggioId: f.alloggioId, canale: f.canale, lordo } })
      .then((r) => setAnteprima(r as { utile: number; nettoProprietario: number })).catch(() => setAnteprima(null));
  }, [f.alloggioId, f.canale, f.lordo]);

  // Mai pulsanti spenti senza spiegazione: se manca qualcosa lo dice (prima "Crea" restava grigio e non si capiva perché).
  function mancanti(): string[] {
    return [!f.checkin && 'check-in', !f.checkout && 'check-out', nuovoOspite && !f.ospiteNome && 'nome', nuovoOspite && !f.ospiteCognome && 'cognome', !f.lordo && 'importo lordo'].filter(Boolean) as string[];
  }
  function avanti() {
    const m = mancanti().filter((x) => x !== 'importo lordo');
    if (m.length) { setErr('Mancano: ' + m.join(', ') + '.'); return; }
    setErr(''); setPasso(2);
  }

  function compilato() {
    return !!(f.ospiteId || f.ospiteNome.trim() || f.ospiteCognome.trim() || f.ospiteTelefono.trim() || f.checkin || f.checkout || f.lordo.trim() || f.note.trim() || f.codiceConfermaCanale.trim() || f.numeroOspiti !== '1' || f.canale !== 'Diretto' || f.regime !== 'Ordinario' || f.regimeMotivo.trim() || f.alloggioId !== (alloggi[0]?.id ?? ''));
  }
  function chiudi() {
    if (compilato() && !confirm('Uscire senza salvare?')) return;
    onClose();
  }

  async function salva() {
    const m = mancanti();
    if (m.length) {
      setErr('Mancano: ' + m.join(', ') + '.');
      if (compatto) setPasso(m.every((x) => x === 'importo lordo') ? 2 : 1);
      return;
    }
    const lordo = leggiImporto(f.lordo);
    if (!Number.isFinite(lordo)) { setErr('L\'importo lordo non è un numero. Puoi usare la virgola.'); return; }
    setBusy(true); setErr('');
    try {
      const creata = await api('crea-prenotazione', {
        dati: {
          alloggioId: f.alloggioId,
          ...(nuovoOspite ? { ospiteNome: f.ospiteNome, ospiteCognome: f.ospiteCognome, ospiteTelefono: f.ospiteTelefono } : { ospiteId: f.ospiteId }),
          checkin: f.checkin, checkout: f.checkout, numeroOspiti: Number(f.numeroOspiti),
          canale: f.canale, lordo, codiceConfermaCanale: f.codiceConfermaCanale, note: f.note,
          regimePrenotazione: f.regime, regimeMotivo: f.regimeMotivo,
        },
      }) as { id?: string } | undefined;
      onSalvato(creata?.id);
    } catch (e) { setErr(String(e instanceof Error ? e.message : e)); } finally { setBusy(false); }
  }

  return (
    <div className="overlay" onClick={chiudi}>
      <div className="card modal foglio-stabile" onClick={(e) => e.stopPropagation()}>
        <button className="x" onClick={chiudi} aria-label="Chiudi">✕</button>
        <h2>Nuova prenotazione</h2>
        <div className="form">
          {compatto && <p className="sub" style={{ margin: 0 }}><b>Passo {passo} di 2</b> · {passo === 1 ? 'ospite e date' : 'prezzo e dettagli'}</p>}
          {(!compatto || passo === 1) && <>
          <label>Alloggio<select value={f.alloggioId} onChange={(e) => setF({ ...f, alloggioId: e.target.value })}>{alloggi.map((a) => <option key={a.id} value={a.id}>{a.nome}</option>)}</select></label>
          <div className="campo"><span className="campo-tit">Ospite</span><CercaOspite ospiti={ospiti} valore={f.ospiteId} onScegli={(id) => setF({ ...f, ospiteId: id })} /></div>
          {nuovoOspite && <>
            <label>Nome<input value={f.ospiteNome} autoComplete="given-name" autoCapitalize="words" onChange={(e) => setF({ ...f, ospiteNome: e.target.value })} /></label>
            <label>Cognome<input value={f.ospiteCognome} autoComplete="family-name" autoCapitalize="words" onChange={(e) => setF({ ...f, ospiteCognome: e.target.value })} /></label>
            <label>Telefono<input type="tel" inputMode="tel" autoComplete="tel" value={f.ospiteTelefono} onChange={(e) => setF({ ...f, ospiteTelefono: e.target.value })} /></label>
          </>}
          <label>Check-in<input type="date" value={f.checkin} onChange={(e) => setF({ ...f, checkin: e.target.value })} /></label>
          <label>Check-out<input type="date" value={f.checkout} onChange={(e) => setF({ ...f, checkout: e.target.value })} /></label>
          {notti(f.checkin, f.checkout) > 0 && <p className="sub">= {nottiTesto(notti(f.checkin, f.checkout))}</p>}
          <label>Persone<input type="number" min="1" value={f.numeroOspiti} onChange={(e) => setF({ ...f, numeroOspiti: e.target.value })} /></label>
          </>}
          {(!compatto || passo === 2) && <>
          <label>Canale<select value={f.canale} onChange={(e) => setF({ ...f, canale: e.target.value })}>{(CANALI_SCELTA).map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Regime fiscale<select value={f.regime} onChange={(e) => setF({ ...f, regime: e.target.value })}>{REGIMI_PRENOTAZIONE.map((r) => <option key={r}>{r}</option>)}</select></label>
            {f.regime === 'Esente da tassa di soggiorno' && <label>Motivo dell'esenzione<input value={f.regimeMotivo} onChange={(e) => setF({ ...f, regimeMotivo: e.target.value })} /></label>}
          <label>Lordo €<input type="text" inputMode="decimal" autoComplete="off" value={f.lordo} onChange={(e) => setF({ ...f, lordo: e.target.value })} placeholder="0,00" /></label>
          <label>Codice conferma (Airbnb/Booking)<input value={f.codiceConfermaCanale} onChange={(e) => setF({ ...f, codiceConfermaCanale: e.target.value })} /></label>
          <label>Note<input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
          </>}
        </div>
        {anteprima && <p className="sub">Utile stimato: <b>{eur(anteprima.utile)}</b> · netto proprietario: {eur(anteprima.nettoProprietario)}</p>}
        <div className="modalactions">
          {compatto && passo === 1
            ? <button className="add" onClick={avanti}>Avanti →</button>
            : <button className="add" onClick={salva} disabled={busy}>{busy ? 'salvo…' : 'Salva prenotazione'}</button>}
          {compatto && passo === 2 ? <button onClick={() => setPasso(1)}>← Indietro</button> : <button onClick={chiudi}>Annulla</button>}
        </div>
        {err && <p className="err">{err}</p>}
        <p className="empty nota-modulo" style={{ marginTop: 8 }}>Crea anche l&apos;evento su Google Calendar (se l&apos;alloggio ne ha uno collegato) e una copia di sicurezza sul foglio. La fonte dei dati è il database.</p>
      </div>
    </div>
  );
}
