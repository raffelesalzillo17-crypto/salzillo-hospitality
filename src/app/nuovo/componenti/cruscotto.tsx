'use client';

import { useEffect, useState } from 'react';
import { eur } from '../utilita';
import { NOMI_MESI } from '@/lib/resocontoAnnuale';
import { aggiungiGiorni } from '@/lib/tempoRoma';
import { nonAttiva } from '@/lib/statiPrenotazione';
import type { Dati } from '../tipi';
import type { Colore, Cruscotto as DatiCruscotto, KpiPeriodo } from '@/lib/cruscotto';

// Cruscotto del gestore (Fase 1, 21/12/2026): sola lettura, legge le stesse prenotazioni del Resoconto annuale.
// Telefono per primo: numeri grandi, una frase per ogni semaforo. Colori morbidi (nessun verde o nero pesante).
type Scheda = { nome: string; formula: string; periodo: string; denominatore: string; eccezioni: string };

const COLORI: Record<Colore, { c: string; testo: string }> = {
  verde: { c: '#1FAA6E', testo: 'In linea' },
  giallo: { c: '#FFB238', testo: 'Da guardare' },
  rosso: { c: '#E5484D', testo: 'Serve attenzione' },
  grigio: { c: '#8E8E93', testo: 'In attesa' },
};

const num = (x: number) => x.toLocaleString('it-IT');
const pct = (x: number) => `${num(x)}%`;

function Cifra({ etichetta, valore, nota, colore }: { etichetta: string; valore: string; nota?: string; colore?: string }) {
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '8px 10px', minWidth: 130, flex: '1 1 130px' }}>
      <small className="sub" style={{ display: 'block', fontWeight: 700 }}>{etichetta}</small>
      <div style={{ fontSize: 20, fontWeight: 800, color: colore }}>{valore}</div>
      {nota && <small className="sub" style={{ fontSize: 11, lineHeight: 1.2, display: 'block' }}>{nota}</small>}
    </div>
  );
}

const Fila = ({ children }: { children: React.ReactNode }) => <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '6px 0 10px' }}>{children}</div>;

function BloccoKpi({ k, titolo }: { k: KpiPeriodo; titolo: string }) {
  return (
    <div className="card">
      <h2><i className="ic ic-mese">📈</i>{titolo}</h2>
      <Fila>
        <Cifra etichetta="Incasso lordo" valore={eur(k.lordo)} nota={`${k.prenotazioni} soggiorni`} />
        <Cifra etichetta="Netto" valore={eur(k.netto)} colore="#1FAA6E" nota={`${eur(k.nettoPerNottDisponibile)} per notte disponibile`} />
        <Cifra etichetta="Occupazione" valore={pct(k.occupazione)} nota={`${k.nottiVendute} notti su ${k.nottiDisponibili}`} />
        <Cifra etichetta="Prezzo medio" valore={eur(k.prezzoMedio)} nota="a notte" />
        <Cifra etichetta="RevPAR" valore={eur(k.revpar)} nota="lordo per notte disponibile" />
        <Cifra etichetta="Soggiorno medio" valore={`${num(k.soggiornoMedio)} notti`} />
        <Cifra etichetta="Costo pulizie" valore={eur(k.costoPulizie)} />
        <Cifra etichetta="Cancellazioni" valore={`${k.cancellazioni}`} nota={`${pct(k.tassoCancellazioni)} del totale`} />
      </Fila>
      {k.perCanale.length > 0 && (
        <p className="sub" style={{ marginTop: 10 }}>
          Da dove arrivano gli incassi: {k.perCanale.map((c) => `${c.canale} ${pct(c.quota)}`).join(' · ')}
        </p>
      )}
    </div>
  );
}

function OggiEDomani({ dati, oggi, onVai }: { dati: Dati; oggi: string; onVai: () => void }) {
  const domani = aggiungiGiorni(oggi, 1);
  const vive = dati.prenotazioni.filter((p) => !nonAttiva(p.stato));
  const conta = (campo: 'checkin' | 'checkout', g: string) => vive.filter((p) => p[campo] === g).length;
  const cm = dati.cosaManca;
  const saldi = cm.pagamentiInSospeso.reduce((t, x) => t + Number(x.lordo || 0), 0);
  return (
    <div className="card">
      <div className="cardhead"><h2><i className="ic ic-arrivi">🗓️</i>Oggi e domani</h2><button className="mini" onClick={onVai}>Apri la Dashboard</button></div>
      <Fila>
        <Cifra etichetta="Arrivi" valore={`${conta('checkin', oggi)} · ${conta('checkin', domani)}`} nota="oggi · domani" />
        <Cifra etichetta="Partenze" valore={`${conta('checkout', oggi)} · ${conta('checkout', domani)}`} nota="oggi · domani" />
        <Cifra etichetta="Pagamenti in sospeso" valore={`${cm.pagamentiInSospeso.length}`} nota={cm.pagamentiInSospeso.length ? `prenotazioni da ${eur(saldi)} lordi` : 'tutto incassato'} />
        <Cifra etichetta="Pulizie da fare" valore={`${cm.pulizieDaFare.length}`} />
        <Cifra etichetta="Schedine da inviare" valore={`${cm.schedineDaInviare.length}`} />
        <Cifra etichetta="Scadenze vicine" valore={`${cm.scadenzeVicine.length}`} />
      </Fila>
    </div>
  );
}

export function CruscottoProprietario({ oggi, dati, onVaiDashboard }: { oggi: string; dati: Dati; onVaiDashboard: () => void }) {
  const annoOggi = Number(oggi.slice(0, 4));
  const [anno, setAnno] = useState(annoOggi < 2027 ? 2027 : annoOggi);
  const [mese, setMese] = useState<number | null>(null);
  const [d, setD] = useState<DatiCruscotto | null>(null);
  const [schede, setSchede] = useState<Scheda[]>([]);
  const [err, setErr] = useState('');
  const [mostraSchede, setMostraSchede] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/nuovo/cruscotto?anno=${anno}${mese ? `&mese=${mese}` : ''}`).then((r) => r.json()).then((x) => {
      if (!vivo) return;
      if (x.ok) { setErr(''); setD(x.cruscotto); setSchede(x.indicatori); } else { setD(null); setErr(x.error ?? 'Errore'); }
    }).catch((e) => { if (vivo) setErr(String(e)); });
    return () => { vivo = false; };
  }, [anno, mese]);

  const anni = [annoOggi - 1, annoOggi, annoOggi + 1, 2027].filter((a, i, v) => v.indexOf(a) === i).sort();
  const av = d?.avanzamento;

  return (
    <>
      <div className="card">
        <div className="cardhead">
          <h2><i className="ic ic-occ">🧭</i>Cruscotto <small>· vista del gestore</small></h2>
          <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <select value={anno} onChange={(e) => { setAnno(Number(e.target.value)); setMese(null); }}>{anni.map((a) => <option key={a} value={a}>{a}</option>)}</select>
          </span>
        </div>
        <p className="sub" style={{ marginTop: -4 }}>
          Sola lettura: usa le stesse prenotazioni del Resoconto annuale e non cambia nulla. Cancellate e no-show non contano; della cancellata con penale conta solo la penale.
        </p>
        {err && <p className="err">{err}</p>}
        {!d && !err && <p className="empty">Calcolo…</p>}
      </div>

      <OggiEDomani dati={dati} oggi={oggi} onVai={onVaiDashboard} />

      {d && (
        <>
          {d.semafori.length > 0 && (
            <div className="card">
              <h2><i className="ic ic-manca">🚦</i>Come stai andando</h2>
              <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' }}>
                {d.semafori.map((s) => (
                  <div key={s.id} style={{ border: '1px solid var(--line)', borderLeft: `4px solid ${COLORI[s.colore].c}`, borderRadius: 10, padding: '8px 12px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <b>{s.titolo}</b>
                      <span className="pill" style={{ background: COLORI[s.colore].c + '22', color: COLORI[s.colore].c }}>{COLORI[s.colore].testo}</span>
                    </div>
                    <p className="sub" style={{ margin: '4px 0 0', fontSize: 13 }}>{s.frase}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {av && d.obiettivo ? (
            <div className="card">
              <h2><i className="ic ic-mese">🎯</i>Obiettivo {av.anno} <small>· netto dopo le spese</small></h2>
              <p className="sub" style={{ marginTop: -6 }}>Base {eur(av.base)} · stretch {eur(av.stretch)}</p>
              <Fila>
                <Cifra etichetta="Incassato (dopo spese)" valore={eur(av.consuntivato)} nota={`${pct(av.percBase)} del base · ${pct(av.percStretch)} dello stretch`} />
                <Cifra etichetta="Già prenotato (dopo spese)" valore={eur(av.acquisito)} nota={`${pct(av.percAcquisito)} del base, anche il futuro`} />
                <Cifra etichetta="Ritmo pro-rata" valore={eur(av.proRata)} nota={av.iniziato ? `${av.giorniTrascorsi} giorni su ${av.giorniAnno}` : 'anno non ancora iniziato'} />
                <Cifra etichetta="Scostamento" valore={eur(av.scostamento)} colore={av.iniziato ? (av.scostamento >= 0 ? '#1FAA6E' : '#E5484D') : undefined} nota={av.iniziato ? (av.scostamento >= 0 ? 'avanti sul ritmo' : 'indietro sul ritmo') : undefined} />
                <Cifra etichetta="Manca al base" valore={eur(av.mancaAlBase)} nota="oltre a quanto già prenotato" />
              </Fila>
              <div aria-label="Avanzamento verso l'obiettivo" style={{ marginTop: 12, height: 14, borderRadius: 8, background: 'var(--line)', position: 'relative', overflow: 'hidden' }}>
                <div style={{ position: 'absolute', inset: 0, width: `${Math.min(100, av.percAcquisito)}%`, background: 'var(--coral-soft)' }} />
                <div style={{ position: 'absolute', inset: 0, width: `${Math.min(100, av.percBase)}%`, background: 'var(--coral)' }} />
                <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${Math.min(100, (av.proRata / av.base) * 100)}%`, width: 2, background: 'var(--ink)' }} />
              </div>
              <p className="sub" style={{ marginTop: 6 }}>Barra piena = incassato · chiara = già prenotato · linea scura = dove dovresti essere oggi. Netto del Resoconto meno le spese registrate nell&apos;anno ({eur(d.spese)}); le cifre di mese e anno qui sotto sono invece prima delle spese.</p>
            </div>
          ) : (
            <div className="card"><p className="empty">Per il {d.anno} non è impostato un obiettivo: qui sotto trovi solo gli indicatori.</p></div>
          )}

          <div className="card">
            <div className="cardhead">
              <h2><i className="ic ic-partenze">📥</i>Pickup <small>· nuove notti prenotate</small></h2>
            </div>
            <div className="tablescroll">
              <table className="tbl">
                <thead><tr><th>Ultimi</th><th className="num">Prenotazioni</th><th className="num">Notti</th><th className="num">Valore lordo</th></tr></thead>
                <tbody>{d.pickup.map((p) => <tr key={p.giorni}><td>{p.giorni} giorni</td><td className="num">{p.prenotazioni}</td><td className="num">{p.notti}</td><td className="num">{eur(p.lordo)}</td></tr>)}</tbody>
              </table>
            </div>
            <h3 style={{ marginTop: 14 }}>Già prenotato in avanti</h3>
            <div className="tablescroll">
              <table className="tbl">
                <thead><tr><th>Prossimi</th><th className="num">Notti</th><th className="num">Disponibili</th><th className="num">Occupazione</th></tr></thead>
                <tbody>{d.futuro.map((f) => <tr key={f.giorni}><td>{f.giorni} giorni</td><td className="num">{f.notti}</td><td className="num">{f.disponibili}</td><td className="num strong">{pct(f.occupazione)}</td></tr>)}</tbody>
              </table>
            </div>
            <p className="sub">Il pickup conta dalla data in cui la prenotazione è entrata nel gestionale: per quelle importate dai calendari può essere il giorno dell&apos;importazione.</p>
          </div>

          <BloccoKpi k={d.mese} titolo={`${NOMI_MESI[d.meseScelto - 1]} ${d.anno}`} />
          <div className="card" style={{ paddingTop: 10, paddingBottom: 10 }}>
            <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {NOMI_MESI.map((m, i) => <button key={m} className={'mini' + (d.meseScelto === i + 1 ? ' coral' : '')} onClick={() => setMese(i + 1)}>{m.slice(0, 3)}</button>)}
            </span>
          </div>
          <BloccoKpi k={d.anno_kpi} titolo={`Tutto il ${d.anno}`} />

          <div className="card">
            <h2><i className="ic ic-mese">📊</i>Mese per mese</h2>
            <div className="tablescroll">
              <table className="tbl">
                <thead><tr><th>Mese</th><th className="num">Lordo</th><th className="num">Netto</th><th className="num">Notti</th><th className="num">Occupazione</th><th className="num">Prezzo medio</th></tr></thead>
                <tbody>
                  {d.mesi.map((m, i) => <tr key={i}><td>{NOMI_MESI[i]}</td><td className="num">{eur(m.lordo)}</td><td className="num">{eur(m.netto)}</td><td className="num">{m.nottiVendute}</td><td className="num">{pct(m.occupazione)}</td><td className="num">{eur(m.prezzoMedio)}</td></tr>)}
                  <tr className="tot"><td>Totale</td><td className="num">{eur(d.anno_kpi.lordo)}</td><td className="num">{eur(d.anno_kpi.netto)}</td><td className="num">{d.anno_kpi.nottiVendute}</td><td className="num">{pct(d.anno_kpi.occupazione)}</td><td className="num">{eur(d.anno_kpi.prezzoMedio)}</td></tr>
                </tbody>
              </table>
            </div>
          </div>

          <div className="card">
            <div className="cardhead">
              <h2><i className="ic ic-occ">❓</i>Come si calcola ogni numero</h2>
              <button className="mini" onClick={() => setMostraSchede((v) => !v)}>{mostraSchede ? 'Nascondi' : 'Mostra'}</button>
            </div>
            {mostraSchede && schede.map((s) => (
              <div key={s.nome} style={{ marginBottom: 12 }}>
                <b>{s.nome}</b>
                <p className="sub" style={{ margin: '2px 0' }}><b>Formula:</b> {s.formula}</p>
                <p className="sub" style={{ margin: '2px 0' }}><b>Periodo:</b> {s.periodo}</p>
                <p className="sub" style={{ margin: '2px 0' }}><b>Denominatore:</b> {s.denominatore}</p>
                <p className="sub" style={{ margin: '2px 0' }}><b>Cancellazioni, no-show, pagamenti parziali:</b> {s.eccezioni}</p>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
