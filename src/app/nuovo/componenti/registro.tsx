'use client';

import { useState } from 'react';
import type { Dati } from '../tipi';
import { api, notti, nottiTesto } from '../utilita';

// ── Registro delle azioni, cestino e controllo Drive (solo Titolare) ─────────────────────
// Punto 5 delle richieste, 23/11/2026. Il registro dice chi ha fatto cosa e quando, senza mai
// riportare dati degli ospiti. Il cestino tiene per 30 giorni gli ospiti e i preventivi eliminati.

const NOMI_AZIONE: Record<string, string> = {
  'crea-prenotazione': 'Prenotazione creata', 'aggiorna-prenotazione': 'Prenotazione modificata', 'cancella-prenotazione': 'Prenotazione cancellata', 'elimina-prenotazione': 'Prenotazione eliminata (nel cestino)',
  'crea-ospite': 'Ospite creato', 'aggiorna-ospite': 'Ospite modificato', 'elimina-ospite': 'Ospite eliminato (nel cestino)',
  'aggiungi-pagamento': 'Pagamento registrato', 'crea-proprietario': 'Proprietario creato', 'aggiorna-proprietario': 'Proprietario modificato',
  'elimina-proprietario': 'Proprietario eliminato', 'crea-immobile': 'Immobile creato', 'aggiorna-immobile': 'Immobile modificato',
  'elimina-immobile': 'Immobile eliminato', 'crea-alloggio': 'Alloggio creato', 'aggiorna-alloggio': 'Alloggio modificato',
  'elimina-alloggio': 'Alloggio eliminato', 'crea-spesa': 'Spesa creata', 'crea-scadenza': 'Scadenza creata', 'completa-scadenza': 'Scadenza completata',
  'crea-preventivo': 'Preventivo creato', 'stato-preventivo': 'Stato preventivo cambiato', 'accetta-preventivo': 'Preventivo accettato',
  'elimina-preventivo': 'Preventivo eliminato (nel cestino)', 'conferma-pulizia': 'Pulizia confermata', 'crea-pulizia': 'Pulizia creata',
  'elimina-pulizia': 'Pulizia eliminata', 'invita-collaboratore': 'Accesso creato', 'link-accesso': 'Link personale mostrato o rigenerato',
  'attiva-utente': 'Accesso attivato/disattivato', 'imposta-permesso': 'Permesso cambiato', 'elimina-operatore-pulizie': 'Operatore eliminato', 'elimina-persona': 'Persona eliminata',
  'mostra-password-wifi': 'Password WiFi mostrata', 'mostra-numero-documento': 'Numero documento mostrato', 'rivela-negato': 'Tentativo non permesso di vedere un dato',
  'ripristina-dal-cestino': 'Ripristinato dal cestino', 'crea-prezzo': 'Prezzo impostato', 'cancella-prezzo': 'Prezzo rimosso',
  'crea-evento': 'Evento creato', 'cancella-evento': 'Evento rimosso', 'controlla-drive': 'Controllo condivisione Drive', 'applica-conservazione': 'Copie dei documenti cancellate dopo la ricevuta',
};
const nomeAzione = (a: string) => NOMI_AZIONE[a] ?? a.replace(/-/g, ' ');
const quando = (iso: string) => new Date(iso).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

type EsitoDrive = {
  elementiControllati: number; cartelle: number; condivisionePubblica: number; tipiPubblici: Record<string, number>;
  condivisiConPersone: number; radiceCondivisaPubblicamente: boolean; ultimoBackup: string | null;
};

type Proposta = {
  prenotazioneId: string; alloggio: string; checkin: string; checkout: string; ospite: string;
  copieDocumento: number; schedineConNumero: number; ultimoInvio: string;
};

export function SezioneRegistro({ dati, onCambiato }: { dati: Dati; onCambiato: () => Promise<void> }) {
  const [busy, setBusy] = useState('');
  const [drive, setDrive] = useState<EsitoDrive | null>(null);
  const [errDrive, setErrDrive] = useState('');
  const [proposte, setProposte] = useState<Proposta[] | null>(null);
  const [errProposte, setErrProposte] = useState('');
  const [esitoCons, setEsitoCons] = useState('');
  const registro = dati.registro ?? [];

  async function cercaProposte() {
    setBusy('proposte'); setErrProposte(''); setEsitoCons('');
    try { setProposte(await api('proposte-conservazione') as Proposta[]); }
    catch (e) { setErrProposte(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  }

  async function applicaConservazione(p: Proposta) {
    if (!confirm(`Cancellare per sempre le copie dei documenti di "${p.ospite}" (${p.alloggio}, arrivo ${p.checkin.split('-').reverse().join('/')})?\n\n` +
      `• ${p.copieDocumento} file da Drive (NON si recuperano)\n• il numero del documento da ${p.schedineConNumero} schedine\n\nLa ricevuta di Alloggiati resta salvata. Questa azione non si può annullare.`)) return;
    setBusy(p.prenotazioneId); setErrProposte(''); setEsitoCons('');
    try {
      const r = await api('applica-conservazione', { id: p.prenotazioneId }) as { copieEliminate: number; schedineAnonimizzate: number; avvisi: string[] };
      setEsitoCons(`Fatto: ${r.copieEliminate} copie cancellate, ${r.schedineAnonimizzate} schedine senza numero di documento.${r.avvisi.length ? ' Attenzione: ' + r.avvisi.join('; ') : ''}`);
      setProposte((cur) => (cur ?? []).filter((x) => x.prenotazioneId !== p.prenotazioneId || r.avvisi.length > 0));
      await onCambiato();
    } catch (e) { setErrProposte(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  }
  const cestino = dati.cestino ?? [];

  async function ripristina(id: string, etichetta: string) {
    if (!confirm(`Rimettere "${etichetta}" com'era?`)) return;
    setBusy(id);
    try { await api('ripristina-dal-cestino', { id }); await onCambiato(); }
    catch (e) { alert(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  }

  async function controllaDrive() {
    setBusy('drive'); setErrDrive(''); setDrive(null);
    try { setDrive(await api('controlla-drive') as EsitoDrive); await onCambiato(); }
    catch (e) { setErrDrive(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(''); }
  }

  return (
    <div className="grid">
      <div className="card">
        <h2>Cestino <small>({cestino.length})</small></h2>
        <p className="sub">Ospiti, preventivi, spese e scadenze eliminati restano qui 30 giorni e si possono rimettere com&apos;erano. Passato il termine spariscono per sempre.</p>
        {cestino.length === 0 ? <p className="empty">Il cestino è vuoto.</p> : (
          <table className="tbl"><tbody>
            {cestino.map((c) => (
              <tr key={c.id}>
                <td><b>{c.etichetta}</b> <small className="sub">({c.tipo})</small></td>
                <td><small>eliminato il {quando(c.eliminatoIl)}<br />si recupera fino al {quando(c.scadeIl)}</small></td>
                <td className="num"><button className="mini" disabled={busy === c.id} onClick={() => ripristina(c.id, c.etichetta)}>↩ Ripristina</button></td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>

      <div className="card">
        <h2>Copie dei documenti da cancellare</h2>
        <p className="sub">Il Garante della privacy chiede di tenere la copia del documento d&apos;identità solo finché serve per l&apos;invio ad Alloggiati Web: dopo la ricevuta va cancellata (la ricevuta si tiene 5 anni e resta qui). Compaiono solo le prenotazioni con tutte le schedine inviate e la ricevuta già salvata. Non si cancella niente da solo: confermi tu, una prenotazione alla volta.
      </p>
        <button className="add" disabled={busy === 'proposte'} onClick={cercaProposte}>{busy === 'proposte' ? 'Cerco…' : 'Cerca le copie da cancellare'}</button>
        {errProposte && <p className="empty" style={{ color: '#d33' }}>{errProposte}</p>}
        {esitoCons && <p className="empty" style={{ color: '#1FAA6E' }}>{esitoCons}</p>}
        {proposte && (proposte.length === 0 ? <p className="empty">Niente da cancellare adesso.</p> : (
          <table className="tbl" style={{ marginTop: 10 }}><tbody>
            {proposte.map((p) => (
              <tr key={p.prenotazioneId}>
                <td><b>{p.ospite}</b><br /><small className="sub">{p.alloggio} · {p.checkin.split('-').reverse().join('/')} → {p.checkout.split('-').reverse().join('/')} · {nottiTesto(notti(p.checkin, p.checkout))}</small></td>
                <td><small>{p.copieDocumento} copie su Drive<br />{p.schedineConNumero} numeri di documento</small></td>
                <td className="num"><button className="mini coral" disabled={busy === p.prenotazioneId} onClick={() => applicaConservazione(p)}>🗑 Cancella copie</button></td>
              </tr>
            ))}
          </tbody></table>
        ))}
      </div>

      <div className="card">
        <h2>Controllo cartelle Drive</h2>
        <p className="sub">Controlla se le cartelle con i documenti degli ospiti sono condivise con &ldquo;chiunque abbia il link&rdquo;. Non cambia nessuna impostazione e non mostra i nomi.
      </p>
        <button className="add" disabled={busy === 'drive'} onClick={controllaDrive}>{busy === 'drive' ? 'Controllo in corso…' : 'Controlla ora'}</button>
        {errDrive && <p className="empty" style={{ color: '#d33' }}>{errDrive}</p>}
        {drive && (
          <div style={{ marginTop: 10 }}>
            <p style={{ color: drive.condivisionePubblica === 0 && !drive.radiceCondivisaPubblicamente ? '#1FAA6E' : '#d33', fontWeight: 700 }}>
              {drive.condivisionePubblica === 0 && !drive.radiceCondivisaPubblicamente
                ? '✓ Nessuna cartella o file è condiviso pubblicamente.'
                : `⚠️ ${drive.condivisionePubblica} elementi sono condivisi pubblicamente${drive.radiceCondivisaPubblicamente ? ' (compresa la cartella principale)' : ''}. Vanno resi privati da Google Drive.`}
            </p>
            <p className="sub">Controllati {drive.elementiControllati} elementi ({drive.cartelle} cartelle, un livello di sottocartelle). Condivisi con persone specifiche: {drive.condivisiConPersone}.
              {Object.keys(drive.tipiPubblici).length > 0 && <> Tipi: {Object.entries(drive.tipiPubblici).map(([k, n]) => `${k} ×${n}`).join(', ')}.</>}
              {drive.ultimoBackup && <> Ultimo backup cifrato: {quando(drive.ultimoBackup)}.</>}</p>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Registro delle azioni <small>(ultime {registro.length})</small></h2>
        <p className="sub">Chi ha fatto cosa e quando. Non contiene dati degli ospiti, solo il tipo di azione.</p>
        {registro.length === 0 ? <p className="empty">Ancora nessuna azione registrata.</p> : (
          <table className="tbl">
            <thead><tr><th>Quando</th><th>Chi</th><th>Cosa</th></tr></thead>
            <tbody>
              {registro.map((r) => (
                <tr key={r.id}>
                  <td><small>{quando(r.quando)}</small></td>
                  <td><small>{r.utente_nome ?? '—'}{r.ruolo ? ` (${r.ruolo})` : ''}</small></td>
                  <td>{nomeAzione(r.azione)}{r.dettaglio ? <small className="sub"> · {r.dettaglio}</small> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
