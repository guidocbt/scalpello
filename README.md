# SCALPELLO

Sampler "scultoreo" sperimentale a 4 tracce stereo. Prototipo web (Web Audio + AudioWorklet); il motore DSP è scritto per essere portato in C++ (WebAssembly, iOS, Android).

## Avvio

```bash
npm ci
npm run dev      # http://localhost:5173 (con COOP/COEP → SharedArrayBuffer)
npm test         # test unitari del DSP (Vitest)
npm run build    # produzione in dist/
```

Microfono, AudioWorklet e service worker richiedono HTTPS, oppure `localhost`. Per provare su iPhone usa l'anteprima pubblicata (Cloudflare Pages), non l'IP del Mac.

## Struttura

```
src/dsp/        moduli DSP puri (portabili in C++)
src/worklet/    unico AudioWorkletProcessor che ospita il motore
src/params.js   registro centrale dei parametri
src/telemetry.js layout della telemetria worklet → UI
src/io/         decodifica dei file, parser AIFF
src/midi/       Web MIDI: parsing, stima del BPM, clock in uscita, MIDI learn
src/ui/         encoder, display, tastiera/pad, layout
test/           test Vitest dei moduli DSP e MIDI
```

Le scelte di progetto sono in [DECISIONS.md](DECISIONS.md).

## Stato

- [x] Fase 1 — scheletro: worklet, registro parametri, traccia 1 con Nastro + Filtro, 8 encoder
- [x] Fase 2 — 4 tracce, mixer, Poly, Slice, caricamento file, ricampionamento del master
- [x] Fase 3 — Grani: buffer live di 8 s, 64 grani per traccia, freeze, banchi A/B
- [x] Fase 4 — Colore (saturazione 2x, bitcrush, compressore, tilt), Spazio (delay con pitch nel feedback, riverbero FDN con shimmer, freeze)
- [x] Fase 5 — Modulatori: 4 slot per traccia (LFO, ENV con envelope follower, SEQ a 16 passi), 4 destinazioni ciascuno, ASSEGNA, anello di modulazione
- [x] Fase 6 — MIDI: note, clock in/out (24 ppqn, Start/Stop/Continue/Song Position), MIDI learn dei CC su qualunque parametro
- [ ] Fase 7 — Progetti, export WAV, PWA

## Scorciatoie

| Tasto | Azione |
|---|---|
| 1–4 | traccia |
| Shift+1–7, `[` `]` | pagina |
| Spazio | play / stop |
| R | rec → play → overdub → play |
| Q | quantizza alla battuta |
| I | microfono on/off |
| L | carica un file (in NASTRO) |
| Backspace | cancella il campione |
| B | banco di encoder successivo (pagine con più di 8 parametri) |
| M | pannello MIDI |
| Esc | chiude il pannello MIDI, esce da LEARN o annulla ASSEGNA |
| A W S E D F T G Y H U J K … | note (Poly) o fette (Slice) |
| Z / X | ottava o banco giù / su |

Encoder: trascina in verticale. Shift o due dita per la regolazione fine, doppio tap per il valore di default.
File: pulsante CARICA oppure trascinamento sulla finestra (WAV, AIFF, MP3, M4A).
Sul telefono, in Poly e Slice, l'interruttore PAD/KNOB alterna pad e encoder.

## MIDI

Web MIDI esiste in Chrome, Edge, Opera e Firefox su computer e in Chrome su Android. Non esiste in Safari (macOS e iOS) né in alcun browser su iPhone/iPad: lì il pannello MIDI lo dice e il resto funziona.

- **Note**: alla traccia selezionata, oppure (CANALI 1–4) canale N → traccia N. Il note off va sempre alla traccia del note on.
- **Clock**: INTERNO o ESTERNO (segue il clock MIDI dell'ingresso; il BPM diventa di sola lettura). CLOCK OUT invia il clock sull'uscita scelta, con Start alla battuta successiva.
- **LEARN**: tocca LEARN, poi un encoder o un pulsante (anche di altre pagine o tracce), poi muovi un controllo MIDI. L'encoder mostra il CC associato. Le associazioni stanno nel pannello e restano salvate nel browser.

## Progetti, esportazione, installazione

Pulsante **FILE** (o tasto P in NASTRO).

- **SALVA / APRI**: parametri, associazioni CC e audio delle 4 tracce, nel browser (IndexedDB). Aprendo un progetto le tracce restano ferme. Una traccia che sta registrando o facendo overdub va fermata prima di salvare.
- **ESPORTA / IMPORTA .ZIP**: `project.json` più un WAV float 32 bit per traccia.
- **REGISTRA WAV**: registra il master in tempo reale (24 bit stereo, massimo 10 minuti). Si ferma dallo stesso pannello; il pulsante FILE mostra il tempo.
- **Installazione**: iPhone/iPad da Safari, Condividi → Aggiungi alla schermata Home; Chrome/Edge, icona di installazione nella barra degli indirizzi. Dopo la prima apertura funziona offline.
- Il browser può cancellare i progetti salvati (Safari: dopo 7 giorni senza visite se l'app non è nella schermata Home). La copia sicura è lo .zip.
