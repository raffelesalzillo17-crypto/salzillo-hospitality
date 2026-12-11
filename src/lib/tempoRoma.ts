/**
 * Date e fuso orario (Europe/Rome) condivisi dal motore delle regole (src/lib/regole.ts) e dal modulo
 * dei messaggi agli ospiti (src/lib/messaggiOspite.ts). Spostate qui dal motore il 11/12/2026
 * (Pacchetto B) senza cambiarle di una virgola, solo per evitare un import circolare:
 * src/lib/regole.ts le riesporta con gli stessi nomi.
 */

export function aggiungiGiorni(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function nottiTra(checkin: string, checkout: string): number {
  return Math.round((Date.parse(`${checkout}T00:00:00Z`) - Date.parse(`${checkin}T00:00:00Z`)) / 864e5);
}

const FORMATTA_ROMA = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Rome', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
});

function offsetRomaMinuti(istante: Date): number {
  const p = FORMATTA_ROMA.formatToParts(istante);
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  const comeUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return Math.round((comeUtc - Math.floor(istante.getTime() / 1000) * 1000) / 60000);
}

/** L'istante (UTC) in cui in Italia sono le `hhmm` del giorno `iso`. */
export function istanteRoma(iso: string, hhmm: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const ipotesi = Date.UTC(y, m - 1, d, h, mi);
  let off = offsetRomaMinuti(new Date(ipotesi));
  off = offsetRomaMinuti(new Date(ipotesi - off * 60000)); // seconda passata: cambio ora legale
  return new Date(ipotesi - off * 60000);
}

/** Data (AAAA-MM-GG) che in Italia corrisponde a quell'istante. */
export function dataRoma(istante: Date): string {
  const p = FORMATTA_ROMA.formatToParts(istante);
  const g = (t: string) => p.find((x) => x.type === t)!.value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}

/** Ultimo istante del giorno `iso` in Italia. */
export function fineGiornoRoma(iso: string): Date {
  return new Date(istanteRoma(aggiungiGiorni(iso, 1), '00:00').getTime() - 1);
}

/** Ora (HH:MM) che in Italia corrisponde a quell'istante. */
export function oraRoma(istante: Date): string {
  return istante.toLocaleTimeString('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}
