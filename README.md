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
src/ui/         encoder, display, tastiera/pad, layout
test/           test Vitest dei moduli DSP
```

Le scelte di progetto sono in [DECISIONS.md](DECISIONS.md).

## Stato

- [x] Fase 1 — scheletro: worklet, registro parametri, traccia 1 con Nastro + Filtro, 8 encoder
- [x] Fase 2 — 4 tracce, mixer, Poly, Slice, caricamento file, ricampionamento del master
- [x] Fase 3 — Grani: buffer live di 8 s, 64 grani per traccia, freeze, banchi A/B
- [x] Fase 4 — Colore (saturazione 2x, bitcrush, compressore, tilt), Spazio (delay con pitch nel feedback, riverbero FDN con shimmer, freeze)
- [x] Fase 5 — Modulatori: 4 slot per traccia (LFO, ENV con envelope follower, SEQ a 16 passi), 4 destinazioni ciascuno, ASSEGNA, anello di modulazione
- [ ] Fase 6 — MIDI, clock, MIDI learn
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
| Esc | annulla ASSEGNA |
| A W S E D F T G Y H U J K … | note (Poly) o fette (Slice) |
| Z / X | ottava o banco giù / su |

Encoder: trascina in verticale. Shift o due dita per la regolazione fine, doppio tap per il valore di default.
File: pulsante CARICA oppure trascinamento sulla finestra (WAV, AIFF, MP3, M4A).
Sul telefono, in Poly e Slice, l'interruttore PAD/KNOB alterna pad e encoder.
