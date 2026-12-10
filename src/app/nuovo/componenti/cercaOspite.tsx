'use client';

import { useState } from 'react';
import type { Ospite } from '../tipi';

/** "Nome Cognome": lo stesso ordine della scheda prenotazione, ovunque nell'interfaccia. */
export const nomeCompleto = (o: { nome?: string | null; cognome?: string | null }) => `${o.nome ?? ''} ${o.cognome ?? ''}`.trim();

/** Segnaposto creati dall'import dei calendari ("Ospite" + "Airbnb (da completare)"): non sono persone da scegliere. */
const eSegnaposto = (o: Ospite) => o.nome.trim() === 'Ospite' && /^\S+ \(da completare\)$/.test(o.cognome.trim());

/** Al posto del <select> con tutta l'anagrafica (inusabile sul telefono): un campo che filtra mentre scrivi.
 *  Non unisce, non cancella e non corregge l'anagrafica: sceglie e basta. */
export function CercaOspite({ ospiti, valore, onScegli }: {
  ospiti: Ospite[]; valore: string; onScegli: (id: string) => void;
}) {
  const [q, setQ] = useState('');
  const scelto = ospiti.find((o) => o.id === valore);
  if (scelto) {
    return (
      <div className="cerca-ospite scelto">
        <b>{nomeCompleto(scelto)}</b>{scelto.telefono ? <small> · {scelto.telefono}</small> : null}
        <button type="button" className="mini" onClick={() => { onScegli(''); setQ(''); }}>Cambia</button>
      </div>
    );
  }
  const ql = q.trim().toLowerCase();
  const trovati = ql.length < 2 ? [] : ospiti
    .filter((o) => !eSegnaposto(o))
    .filter((o) => `${nomeCompleto(o)} ${o.cognome} ${o.nome} ${o.telefono ?? ''}`.toLowerCase().includes(ql))
    .slice(0, 8);
  return (
    <div className="cerca-ospite">
      <input type="search" placeholder="Cerca un ospite già registrato (nome, cognome, telefono)…" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      {ql.length >= 2 && (
        <div className="cerca-ospite-lista" role="listbox">
          {trovati.map((o) => (
            <button type="button" role="option" aria-selected="false" key={o.id} onClick={() => { onScegli(o.id); setQ(''); }}>
              {nomeCompleto(o)}{o.telefono ? <small> · {o.telefono}</small> : null}
            </button>
          ))}
          {trovati.length === 0 && <small className="empty">Nessun ospite trovato: se è nuovo, compila i campi sotto.</small>}
        </div>
      )}
      {ql.length < 2 && <small className="empty">Se è un ospite nuovo, lascia vuoto e compila i campi sotto.</small>}
    </div>
  );
}
