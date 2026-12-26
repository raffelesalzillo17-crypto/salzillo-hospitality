import { describe, it, expect } from 'vitest';
import { avanzamento, costruisciCruscotto, kpiPeriodo, nottiSovrapposte, occupazioneFutura, pickup, semaforoCancellazioni, semaforoObiettivo, semaforoOccupazione, type RigaCruscotto } from '../src/lib/cruscotto';
import { costruisciResoconto } from '../src/lib/resocontoAnnuale';

const r = (o: Partial<RigaCruscotto> = {}): RigaCruscotto => ({
  checkin: '2027-03-10', checkout: '2027-03-13', alloggio: 'A', canale: 'Diretto', stato: 'Attiva',
  lordo: 300, netto: 240, pulizia: 20, penale: 0, creataIl: '2027-02-01', ...o,
});

describe('cruscotto: notti e periodi', () => {
  it('notti sovrapposte: checkout escluso, anche a cavallo', () => {
    expect(nottiSovrapposte('2027-03-30', '2027-04-03', '2027-03-01', '2027-04-01')).toBe(2);
    expect(nottiSovrapposte('2027-03-30', '2027-04-03', '2027-04-01', '2027-05-01')).toBe(2);
    expect(nottiSovrapposte('2027-03-30', '2027-04-03', '2027-05-01', '2027-06-01')).toBe(0);
  });
});

describe('cruscotto: KPI del periodo', () => {
  const marzo = ['2027-03-01', '2027-04-01'] as const;
  it('occupazione su disponibilità reale (meno le notti chiuse a mano)', () => {
    const righe = [r()]; // 3 notti
    const senza = kpiPeriodo(righe, ...marzo, 2);
    expect(senza.nottiDisponibili).toBe(62);
    expect(senza.occupazione).toBe(Math.round((3 / 62) * 1000) / 10);
    const con = kpiPeriodo(righe, ...marzo, 2, [{ checkin: '2027-03-20', checkout: '2027-03-22' }]);
    expect(con.nottiDisponibili).toBe(60);
  });
  it('prezzo medio, RevPAR, soggiorno medio, pulizie, netto per notte disponibile', () => {
    const k = kpiPeriodo([r(), r({ checkin: '2027-03-20', checkout: '2027-03-21', lordo: 100, netto: 80, canale: 'Airbnb' })], ...marzo, 2);
    expect(k.prenotazioni).toBe(2);
    expect(k.lordo).toBe(400);
    expect(k.netto).toBe(320);
    expect(k.prezzoMedio).toBe(100); // 400 / 4 notti
    expect(k.revpar).toBe(Math.round(100 * (4 / 62) * 100) / 100);
    expect(k.soggiornoMedio).toBe(2);
    expect(k.costoPulizie).toBe(40);
    expect(k.nettoPerNottDisponibile).toBe(Math.round((320 / 62) * 100) / 100);
    expect(k.perCanale).toEqual([{ canale: 'Diretto', lordo: 300, quota: 75 }, { canale: 'Airbnb', lordo: 100, quota: 25 }]);
  });
  it('cancellate e no-show: fuori da notti e incassi, dentro al tasso; la penale è incasso ma non notti', () => {
    const k = kpiPeriodo([
      r(), r({ stato: 'Cancellata', lordo: 500, netto: 400 }), r({ stato: 'No-show', lordo: 200, netto: 150 }),
      r({ stato: 'Cancellata con penale', lordo: 300, netto: 240, penale: 50 }),
    ], '2027-03-01', '2027-04-01', 1);
    expect(k.prenotazioni).toBe(1);
    expect(k.nottiVendute).toBe(3);
    expect(k.lordo).toBe(350); // 300 + penale 50
    expect(k.netto).toBe(290); // 240 + penale 50
    expect(k.cancellazioni).toBe(3);
    expect(k.tassoCancellazioni).toBe(75);
    expect(k.prezzoMedio).toBe(100); // le penali non entrano nel prezzo medio
  });
  it('coincide con il Resoconto annuale sugli stessi dati (lordo, netto, notti, prenotazioni)', () => {
    const dati = [r(), r({ checkin: '2027-04-01', checkout: '2027-04-04', lordo: 150, netto: 120 }), r({ checkin: '2027-12-30', checkout: '2028-01-02', lordo: 90, netto: 70 })];
    const k = kpiPeriodo(dati, '2027-01-01', '2028-01-01', 5);
    const res = costruisciResoconto(2027, dati.map((x) => ({ checkin: x.checkin, checkout: x.checkout, canale: x.canale, alloggio: x.alloggio, ospiti: 2, lordo: x.lordo, netto: x.netto, pulizia: x.pulizia, impostaImporto: 0, impostaMaxNotti: null })), 5);
    expect(k.lordo).toBe(res.totali.lordo);
    expect(k.netto).toBe(res.totali.netto);
    expect(k.prenotazioni).toBe(res.totali.prenotazioni);
    expect(k.nottiVendute).toBe(res.totali.nottiOccupate);
    expect(k.occupazione).toBe(res.totali.occupazione);
  });
  it('campione 2026: 95 prenotazioni, 261 notti, lordo 11.703,20 € → prezzo medio 44,84 €', () => {
    // Dati sintetici con gli stessi totali del campione (la formula, non i dati veri): 66×3 + 29×2 notti = 256, +5 sul primo soggiorno = 261.
    const righe: RigaCruscotto[] = [];
    let notti = 0;
    const durate = [...Array(66).fill(3), ...Array(29).fill(2)]; // 198 + 58 = 256
    durate[0] = 8; // +5 → 261
    const lordi = durate.map(() => 0);
    lordi[0] = 11703.2;
    durate.forEach((d, i) => {
      const giorno = 1 + (i % 27);
      const mese = 1 + Math.floor(i / 27) % 12;
      const ci = `2026-${String(mese).padStart(2, '0')}-${String(giorno).padStart(2, '0')}`;
      const co = new Date(Date.parse(ci) + d * 864e5).toISOString().slice(0, 10);
      notti += d;
      righe.push(r({ checkin: ci, checkout: co, lordo: lordi[i], netto: 0, alloggio: `A${i % 5}` }));
    });
    expect(righe).toHaveLength(95);
    expect(notti).toBe(261);
    const k = kpiPeriodo(righe, '2026-01-01', '2027-01-01', 5);
    expect(k.prenotazioni).toBe(95);
    expect(k.lordo).toBe(11703.2);
    expect(k.prezzoMedio).toBe(44.84);
  });
});

describe('cruscotto: obiettivo annuo', () => {
  it('pro-rata, scostamento e percentuali', () => {
    const righe = [r({ checkin: '2027-01-10', checkout: '2027-01-12', netto: 1000 }), r({ checkin: '2027-06-10', checkout: '2027-06-12', netto: 500 })];
    const av = avanzamento(2027, '2027-04-10', righe, 25000, 35000); // 100 giorni trascorsi
    expect(av.giorniTrascorsi).toBe(100);
    expect(av.proRata).toBe(Math.round((25000 * 100) / 365 * 100) / 100);
    expect(av.consuntivato).toBe(1000);
    expect(av.acquisito).toBe(1500);
    expect(av.scostamento).toBe(Math.round((1000 - av.proRata) * 100) / 100);
    expect(av.percBase).toBe(4);
    expect(av.percStretch).toBe(2.9);
    expect(av.mancaAlBase).toBe(23500);
  });
  it('le spese si tolgono dal netto: già sostenute per l\'incassato, tutte per il già prenotato', () => {
    const righe = [r({ checkin: '2027-01-10', checkout: '2027-01-12', netto: 1000 }), r({ checkin: '2027-06-10', checkout: '2027-06-12', netto: 500 })];
    const spese = [{ data: '2027-02-01', importo: 100 }, { data: '2027-09-01', importo: 50 }, { data: '2026-12-31', importo: 999 }];
    const av = avanzamento(2027, '2027-04-10', righe, 25000, 35000, spese);
    expect(av.consuntivato).toBe(900);
    expect(av.acquisito).toBe(1350);
    expect(av.mancaAlBase).toBe(23650);
  });
  it('anno non iniziato: pro-rata zero, semaforo grigio', () => {
    const av = avanzamento(2027, '2026-12-21', [r({ netto: 400 })], 25000, 35000);
    expect(av.iniziato).toBe(false);
    expect(av.proRata).toBe(0);
    expect(av.consuntivato).toBe(0);
    expect(av.acquisito).toBe(400);
    expect(semaforoObiettivo(av).colore).toBe('grigio');
  });
  it('semafori dell\'obiettivo', () => {
    const base = (netto: number) => avanzamento(2027, '2027-07-02', [r({ checkin: '2027-02-01', checkout: '2027-02-03', netto })], 36500, 50000); // 183 giorni → pro-rata 18.300
    expect(semaforoObiettivo(base(18300)).colore).toBe('verde');
    expect(semaforoObiettivo(base(15000)).colore).toBe('giallo');
    expect(semaforoObiettivo(base(5000)).colore).toBe('rosso');
  });
});

describe('cruscotto: pickup e occupazione futura', () => {
  const righe = [
    r({ checkin: '2027-05-01', checkout: '2027-05-04', creataIl: '2027-04-08', lordo: 300 }),
    r({ checkin: '2027-05-10', checkout: '2027-05-12', creataIl: '2027-03-20', lordo: 100 }),
    r({ checkin: '2027-05-15', checkout: '2027-05-16', creataIl: '2027-04-09', stato: 'Cancellata', lordo: 999 }),
    r({ checkin: '2027-04-01', checkout: '2027-04-03', creataIl: '2027-04-09', lordo: 50 }), // soggiorno già finito
  ];
  it('pickup: solo attive, create nella finestra, non ancora finite', () => {
    expect(pickup(righe, '2027-04-10', 7)).toEqual({ giorni: 7, prenotazioni: 1, notti: 3, lordo: 300 });
    expect(pickup(righe, '2027-04-10', 30)).toEqual({ giorni: 30, prenotazioni: 2, notti: 5, lordo: 400 });
    expect(pickup(righe, '2027-04-10', 90).prenotazioni).toBe(2);
  });
  it('occupazione futura sulla disponibilità', () => {
    const f = occupazioneFutura(righe, '2027-04-10', 30, 2); // 10/04 → 10/05: 3 notti (1-4 maggio)
    expect(f.notti).toBe(3);
    expect(f.disponibili).toBe(60);
    expect(f.occupazione).toBe(5);
  });
});

describe('cruscotto: semafori e assemblaggio', () => {
  it('occupazione 30 giorni rispetto allo scenario base (545 notti su 5 alloggi)', () => {
    expect(semaforoOccupazione(35, 545, 5, 365).colore).toBe('verde');
    expect(semaforoOccupazione(25, 545, 5, 365).colore).toBe('giallo');
    expect(semaforoOccupazione(10, 545, 5, 365).colore).toBe('rosso');
  });
  it('cancellazioni', () => {
    expect(semaforoCancellazioni(5, 1).colore).toBe('verde');
    expect(semaforoCancellazioni(15, 3).colore).toBe('giallo');
    expect(semaforoCancellazioni(40, 8).colore).toBe('rosso');
    expect(semaforoCancellazioni(0, 0).frase).toContain('Nessuna');
  });
  it('costruisciCruscotto: 2027 con obiettivo, 2026 senza', () => {
    const righe = [r(), r({ checkin: '2027-12-30', checkout: '2028-01-02' })];
    const c = costruisciCruscotto({ anno: 2027, oggi: '2027-03-15', righe, blocchi: [], alloggiAttivi: 5, spese: [{ data: '2027-02-01', importo: 100 }] });
    expect(c.mesi).toHaveLength(12);
    expect(c.meseScelto).toBe(3);
    expect(c.mese.prenotazioni).toBe(1);
    expect(c.avanzamento?.base).toBe(25000);
    expect(c.semafori.map((s) => s.id)).toEqual(['obiettivo', 'occupazione', 'cancellazioni']);
    expect(c.nettoDopoSpese).toBe(Math.round((c.anno_kpi.netto - 100) * 100) / 100);
    expect(c.pickup.map((p) => p.giorni)).toEqual([7, 30, 60, 90]);
    const senza = costruisciCruscotto({ anno: 2026, oggi: '2027-03-15', righe, blocchi: [], alloggiAttivi: 5, spese: [] });
    expect(senza.avanzamento).toBeNull();
    expect(senza.semafori.map((s) => s.id)).toEqual(['cancellazioni']);
  });
  it('anno futuro: il mese predefinito è gennaio', () => {
    expect(costruisciCruscotto({ anno: 2027, oggi: '2026-12-21', righe: [], blocchi: [], alloggiAttivi: 5, spese: [] }).meseScelto).toBe(1);
  });
});

describe('cruscotto: soggiorni a cavallo di due mesi (26/12/2026)', () => {
  // 29/03 → 03/04: 5 notti, 3 a marzo e 2 ad aprile; lordo 500, netto 380 (pulizia 20 già tolta)
  const cav = r({ checkin: '2027-03-29', checkout: '2027-04-03', lordo: 500, netto: 380, pulizia: 20 });
  it('lordo e netto si dividono per notti, la pulizia va nel mese del check-out', () => {
    const mar = kpiPeriodo([cav], '2027-03-01', '2027-04-01', 1), apr = kpiPeriodo([cav], '2027-04-01', '2027-05-01', 1);
    expect(mar).toMatchObject({ lordo: 300, netto: 240, costoPulizie: 0, nottiVendute: 3, prenotazioni: 1 });
    expect(apr).toMatchObject({ lordo: 200, netto: 140, costoPulizie: 20, nottiVendute: 2, prenotazioni: 0 });
    expect(mar.lordo + apr.lordo).toBe(500);
    expect(mar.netto + apr.netto).toBe(380);
  });
  it('prezzo medio = lordo del mese / notti del mese', () => {
    expect(kpiPeriodo([cav], '2027-04-01', '2027-05-01', 1).prezzoMedio).toBe(100);
  });
  it('obiettivo: il netto incassato arriva fino a oggi, la pulizia solo dopo il check-out', () => {
    const a = avanzamento(2027, '2027-03-31', [cav], 25000, 35000);
    expect(a.consuntivato).toBe(240); // 3 notti su 5 di (380 + 20), meno nulla: pulizia ancora da fare
    expect(a.acquisito).toBe(380);
    expect(avanzamento(2027, '2027-04-10', [cav], 25000, 35000).consuntivato).toBe(380);
  });
});
