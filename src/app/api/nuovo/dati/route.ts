import { NextRequest, NextResponse } from 'next/server';
import {
  leggiPrenotazioniDb, leggiOspitiDb, leggiAnagraficaDb, leggiAlloggiDb,
  leggiSpeseDb, leggiScadenzeDb, riepilogoMeseDb, cosaMancaDb, leggiCategorieSpesaDb,
  leggiPreventiviDb, leggiEventiLocaliDb, leggiPrezziPeriodoDb, leggiPulizieDb, leggiDocumentiDb,
  richiesteNuoveDb, leggiTuttiIBlocchiDb, leggiLinkUtiliDb,
} from '@/lib/db/queries';
import { leggiUtentiDb, leggiPermessiDb } from '@/lib/db/mutations';
import { richiediSessione, alloggiVisibili, creaToken, COOKIE, OPZIONI_COOKIE } from '@/lib/db/auth';
import { strutturaPerAlloggio } from '@/lib/strutture';
import { toWaNumber } from '@/lib/pulizie';
import { schedineDaInviareAlloggiati, schedineDaVerificare, inviiFattiAlloggiati } from '@/lib/alloggiatiInvio';
import { attivitaAperte, attivitaChiuse, fasiGestiteDalMotore, leggiRegole, riconcilia, riepilogoPerPrenotazione } from '@/lib/db/regole';
import { confermeDaInviare } from '@/lib/db/messaggiOspite';
import { leggiRegistro, leggiCestino, svuotaCestinoScaduto } from '@/lib/db/registro';
import { leggiOspitiDiProva } from '@/lib/db/ospitiGestione';
import { avvisiAdempimenti } from '@/lib/adempimenti';
import { generaSpeseRicorrenti, leggiSpeseRicorrenti } from '@/lib/db/speseGestione';
import { conflittiAperti } from '@/lib/db/dashboard';

/** Messaggio/numero già pronti per il pulsante "invia su WhatsApp" della dashboard — stesso
 *  testo esatto del promemoria automatico di check-in (cron/checkin-reminder), per non avere
 *  due copie diverse in giro. */
function datiWhatsappCheckin(alloggioNome: string, telefono: string) {
  const s = strutturaPerAlloggio(alloggioNome);
  const numero = telefono ? toWaNumber(telefono) : null;
  if (!s?.infoGuideUrl || !s.guideMessageText || !numero) return { waCheckinNumero: null, waCheckinMessaggio: null };
  return { waCheckinNumero: numero, waCheckinMessaggio: `${s.guideMessageText}\n${s.emoji ?? ''} ${s.infoGuideUrl}` };
}

/** Pacchetto B: le istruzioni di check-in contengono Wi-Fi e accesso (cassetta chiavi): come la password
 *  WiFi, le vede solo il Titolare. Per gli altri il testo è nascosto e niente link WhatsApp/email. */
const TESTO_RISERVATO = '(Istruzioni di check-in con i dati di accesso: le vede e le invia solo il titolare.)';
type ConFase = { fase?: string | null; testo?: string; linkWhatsapp?: string | null };
function oscuraIstruzioni<T extends ConFase>(x: T): T {
  return x.fase === 'istruzioni' ? { ...x, testo: TESTO_RISERVATO, linkWhatsapp: null, ...('linkEmail' in x ? { linkEmail: null } : {}) } : x;
}

// Tutti i dati per la nuova interfaccia (/nuovo), letti dal database, filtrati per quello
// che l'utente ha il diritto di vedere (titolare = tutto; collaboratore/proprietario = i
// loro immobili). Vedi src/lib/db/auth.ts.

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const check = await richiediSessione(req);
  if ('risposta' in check) return check.risposta;
  const sess = check.sessione;

  try {
    const oggi = new Date();
    const oggiISO = oggi.toISOString().slice(0, 10);
    // Spese ricorrenti arrivate a scadenza: si registrano da sole (una volta sola, vedi generaSpeseRicorrenti). Solo con il Titolare, prima di leggere le spese.
    if (sess.ruolo === 'Titolare') await generaSpeseRicorrenti(oggiISO).catch((e) => console.error('[nuovo/dati] spese ricorrenti:', e instanceof Error ? e.message : e));
    const [tuttePren, ospiti, anagrafica, alloggi, spese, scadenze, riepilogoMese, cosaManca, categorieSpesa, preventivi, pulizie, documenti, richieste, tuttiBlocchi] = await Promise.all([
      leggiPrenotazioniDb(),
      leggiOspitiDb(),
      leggiAnagraficaDb(),
      leggiAlloggiDb(),
      leggiSpeseDb(),
      leggiScadenzeDb(),
      riepilogoMeseDb(oggi.getFullYear(), oggi.getMonth() + 1),
      cosaMancaDb(oggiISO),
      leggiCategorieSpesaDb(),
      leggiPreventiviDb(),
      leggiPulizieDb(),
      leggiDocumentiDb(),
      richiesteNuoveDb(),
      leggiTuttiIBlocchiDb(),
    ]);
    const [eventi, prezzi, tuttiUtenti, linkUtili] = await Promise.all([leggiEventiLocaliDb(), leggiPrezziPeriodoDb(), leggiUtentiDb(), leggiLinkUtiliDb()]);
    // Promemoria e messaggi automatici: solo per chi gestisce (Titolare/Collaboratore). Si riconcilia
    // prima di leggere, così la lista è sempre allineata alle prenotazioni di adesso; se qualcosa va
    // storto la scheda si nasconde ma il resto del gestionale funziona.
    const vedePromemoria = sess.ruolo === 'Titolare' || sess.ruolo === 'Collaboratore';
    const promemoria = vedePromemoria
      ? await (async () => {
          try {
            await riconcilia();
            const [aperte, chiuse, regole, perPrenotazione, conferme] = await Promise.all([attivitaAperte(), attivitaChiuse(), leggiRegole(), riepilogoPerPrenotazione(), confermeDaInviare()]);
            if (sess.ruolo === 'Titolare') return { aperte, chiuse, regole, perPrenotazione, conferme };
            return {
              aperte: aperte.map(oscuraIstruzioni), chiuse: chiuse.map(oscuraIstruzioni), regole, conferme,
              perPrenotazione: perPrenotazione.map((p) => ({ ...p, righe: p.righe.map(oscuraIstruzioni) })),
            };
          } catch (e) { console.error('[nuovo/dati] promemoria non disponibili:', e instanceof Error ? e.message : e); return undefined; }
        })()
      : undefined;
    // L'addetto pulizie riceve SOLO i dati delle pulizie (punto 5, 23/11/2026): niente ospiti, prenotazioni, documenti, spese.
    const soloPulizie = sess.ruolo === 'Pulizie';
    const titolare = sess.ruolo === 'Titolare';
    if (titolare) await svuotaCestinoScaduto();
    const operatoriPulizie = tuttiUtenti.filter((u) => u.ruolo === 'Pulizie' && u.attivo).map((u) => ({ id: u.id, nome: u.nome }));

    // Filtro di visibilità
    const visibili = await alloggiVisibili(sess);
    // Pacchetto B: istruzioni di accesso (cassetta chiavi) solo al Titolare, come la password WiFi.
    const anagPerRuolo = sess.ruolo === 'Titolare' ? anagrafica : anagrafica.map((p) => ({
      ...p, immobili: p.immobili.map((im) => ({ ...im, alloggi: im.alloggi.map((a) => ({ ...a, istruzioni_accesso: null })) })),
    }));
    const anagFiltr = sess.immobiliVisibili === 'tutti'
      ? anagPerRuolo
      : anagPerRuolo.map((p) => ({ ...p, immobili: p.immobili.filter((im) => (sess.immobiliVisibili as string[]).includes(im.id)) })).filter((p) => p.immobili.length > 0);
    const prenotazioni = visibili === 'tutti' ? tuttePren : tuttePren.filter((p) => {
      const a = alloggi.find((x) => x.nome === p.alloggio);
      return a && visibili.has(a.id);
    });
    const alloggiFiltr = visibili === 'tutti' ? alloggi : alloggi.filter((a) => visibili.has(a.id));
    const pulizieFiltr = visibili === 'tutti' ? pulizie : pulizie.filter((p) => visibili.has(p.alloggioId));
    const blocchiFiltr = visibili === 'tutti' ? tuttiBlocchi : tuttiBlocchi.filter((b) => visibili.has(b.alloggioId));

    // Pacchetto B: fasi già gestite dal motore delle regole. Finché le istruzioni non lo sono, resta il
    // pulsante "💬 Messaggio" degli arrivi (vecchio testo); quando la fase istruzioni è attiva sparisce da solo.
    const fasiMotore = await fasiGestiteDalMotore();
    const istruzioniDalMotore = fasiMotore.includes('istruzioni');
    // Chi non vede il finanziario riceve i numeri azzerati
    const pren = (sess.vedeFinanziario ? prenotazioni : prenotazioni.map((p) => ({
      ...p, lordo: 0, commissione: 0, cedolare: 0, costoPulizia: 0, feeGestione: 0, utile: 0, nettoProprietario: 0,
    }))).map((p) => ({ ...p, ...(istruzioniDalMotore ? { waCheckinNumero: null, waCheckinMessaggio: null } : datiWhatsappCheckin(p.alloggio, p.telefono)) }));

    const risposta = NextResponse.json({
      ok: true,
      oggi: oggiISO,
      sessione: { nome: sess.nome, ruolo: sess.ruolo, vedeFinanziario: sess.vedeFinanziario, puoModificare: sess.immobiliModificabili === 'tutti' || sess.immobiliModificabili.length > 0 },
      prenotazioni: soloPulizie ? [] : pren,
      fasiMotore,
      ospiti: soloPulizie ? [] : ospiti,
      anagrafica: soloPulizie ? [] : anagFiltr,
      alloggi: alloggiFiltr,
      spese: sess.vedeFinanziario && !soloPulizie ? spese : [],
      scadenze: soloPulizie ? [] : scadenze,
      cosaManca: soloPulizie ? { schedineDaInviare: [], scadenzeVicine: [], pulizieDaFare: [], pagamentiInSospeso: [] } : cosaManca,
      pulizie: pulizieFiltr,
      operatoriPulizie,
      utenti: sess.ruolo === 'Titolare' ? tuttiUtenti : [],
      permessi: sess.ruolo === 'Titolare' ? await leggiPermessiDb() : [],
      schedineAlloggiati: sess.ruolo === 'Titolare' ? await schedineDaInviareAlloggiati() : [],
      schedineDaVerificare: sess.ruolo === 'Titolare' ? await schedineDaVerificare() : [],
      inviiAlloggiati: sess.ruolo === 'Titolare' ? await inviiFattiAlloggiati() : [],
      categorieSpesa: soloPulizie ? [] : categorieSpesa,
      preventivi: sess.vedeFinanziario && !soloPulizie ? preventivi : [],
      richieste: sess.vedeFinanziario && !soloPulizie ? richieste : [],
      // Documenti ospiti (punto 10, 23/11/2026): i documenti d'identità li vede solo il Titolare
      documenti: sess.vedeFinanziario && !soloPulizie ? documenti.filter((d) => titolare || d.tipo !== 'Documento identità') : [],
      eventi: soloPulizie ? [] : eventi,
      prezzi: soloPulizie || !titolare ? [] : prezzi,
      linkUtili: soloPulizie ? [] : linkUtili,
      promemoria: soloPulizie ? undefined : promemoria,
      blocchi: soloPulizie ? [] : blocchiFiltr,
      ospitiDiProva: titolare ? await leggiOspitiDiProva() : [],
      // Schedine ancora da fare, in ritardo o a meno di 24 ore dal termine (punto 6): per la Dashboard. Se il calcolo fallisce non blocca il resto.
      speseRicorrenti: titolare ? await leggiSpeseRicorrenti() : [],
      conflittiCalendario: soloPulizie || sess.ruolo === 'Proprietario' ? [] : await conflittiAperti(oggiISO, sess.immobiliVisibili).catch(() => []),
      adempimentiAvvisi: titolare ? await avvisiAdempimenti(oggiISO).catch((e) => { console.error('[nuovo/dati] avvisi adempimenti:', e instanceof Error ? e.message : e); return []; }) : [],
      registro: titolare ? await leggiRegistro(150) : [],
      cestino: titolare ? await leggiCestino() : [],
      riepilogoMese: sess.vedeFinanziario ? riepilogoMese.map((r) => ({
        immobile: r.immobile, proprietario: r.proprietario,
        prenotazioni: r.prenotazioni, lordo: Number(r.lordo),
        utile: Number(r.utile), nettoProprietario: Number(r.nettoProprietario),
      })) : [],
    });
    // Sessione rinnovata a ogni apertura: chi usa l'app con regolarità non rimette mai le credenziali.
    risposta.cookies.set(COOKIE, creaToken(sess.id), OPZIONI_COOKIE);
    return risposta;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[nuovo/dati] ERRORE:', msg);
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
