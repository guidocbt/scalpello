# Decisioni di progetto

Scelte non definite dalle specifiche: si è presa l'opzione più semplice e portabile in C++.

## Architettura
- **Moduli DSP**: classi in `src/dsp/` senza riferimenti a Web Audio o DOM. Interfaccia: `prepare(sampleRate, maxBlockSize)`, `setParam(id, value)`, `process(inL, inR, outL, outR, n)`. In più c'è `setSmoothingMs(id, ms)`: i tempi di smoothing vengono dal registro e il modulo li applica internamente. Tutti i buffer vengono allocati in `prepare()`. `process()` supporta l'elaborazione in-place.
- **Id dei parametri** in ogni modulo come oggetti congelati (`TAPE_PARAM`, `SVF_PARAM`, ...), che in C++ diventano `enum`. Il registro (`src/params.js`) espone le tabelle `ROUTE_TRACK`, `ROUTE_MODULE` e `ROUTE_ID`, copiabili come array statici.
- **Valori "plain"** (nelle unità del parametro) ovunque: UI, worklet, salvataggio. Lo spazio normalizzato 0..1, che dipende dalla curva, serve solo per encoder, modulatori e MIDI.
- **Numero di tracce**: la fase 1 attiva 1 traccia (`NUM_TRACKS = 1`). La UI mostra già il selettore 1–4. Il layout degli indici (`globali + traccia * stride + locale`) non cambia quando le tracce diventano 4.
- **Blocco massimo**: 128 campioni. Se il browser fornisce quanti di rendering più grandi, il worklet li divide in pezzi da 128.

## Comunicazione UI ↔ worklet
- **Con `crossOriginIsolated`**: valori dei parametri e telemetria in due `SharedArrayBuffer` (Float32). Il worklet confronta i valori a ogni blocco (`PARAM_COUNT` confronti, trascurabile). Le scritture float32 allineate sono atomiche nella pratica, quindi non servono `Atomics`.
- **Senza isolamento**: le modifiche vengono raccolte e inviate una volta per frame in un solo messaggio `{type:'params', data: Float32Array[idx, val, ...]}`. La telemetria arriva a ~30 Hz.
- **Comandi di trasporto** (rec/play/stop/clear): sempre via messaggio. Sono eventi, non stato.
- **Panoramica della forma d'onda**: il worklet tiene il picco per bin di 256 campioni, aggiornato in modo incrementale durante la scrittura. La UI la richiede solo quando cambia la versione, al massimo 5 volte al secondo.
- **COOP/COEP**: nel dev server e nella preview li imposta `vite.config.js`. In produzione li imposta `public/_headers` (formato Cloudflare Pages). GitHub Pages non permette header personalizzati.

## Misura della CPU
- In Chromium `performance` **non esiste** nell'AudioWorkletGlobalScope (verificato). Si usa `Date.now()` (1 ms) e si somma il tempo di calcolo su una finestra di 1 s. Poiché l'inizio dei blocchi non è sincronizzato con i tick del millisecondo, la media è una stima non distorta, ma rumorosa quando il carico è sotto l'1%. Se `performance.now()` è disponibile, si usa quello.
- Il carico misurato esclude il costo interno del motore Web Audio e include l'invio dei messaggi.

## Nastro (looper)
- **Macchina a stati**: VUOTO → REC → PLAY ⇄ OVERDUB, STOP, CANC. REC durante la riproduzione attiva l'overdub. REC da fermo riparte in overdub.
- **Velocità**: parametro in ottave (−2..+2), rapporto `2^x`, smoothing di 30 ms. Interpolazione Hermite a 4 punti (Catmull-Rom).
- **Crossfade al punto di loop**: il periodo effettivo è `len − xf`. Negli ultimi `xf` campioni la coda si dissolve nell'inizio del loop, a potenza costante (cos/sin). La lettura è continua in avanti e in reverse, e non serve materiale prima dello start. Effetto collaterale: su materiale correlato (toni sostenuti) il crossfade può salire fino a +3 dB. Si è scelta la potenza costante perché i punti di loop sono arbitrari.
- **Overdub**: scrive nella posizione arrotondata della testina principale, con `buf = buf * feedback + ingresso`. Con velocità ≠ 1 alcuni campioni vengono saltati o riscritti. Nella zona di crossfade si scrive solo sulla coda. Per un prototipo è accettabile; la soluzione precisa (scrittura interpolata) è rimandata.
- **CANC non azzera il buffer**: 60 s × 2 canali sono troppi per un blocco audio. La registrazione successiva sovrascrive, e la coda aggiunta dalla quantizzazione viene azzerata.
- **Quantizzazione**: al momento della chiusura del loop, la lunghezza viene arrotondata a un multiplo di battute 4/4 al BPM corrente (minimo 1). La coda aggiunta è silenzio.
- **Start / lunghezza**: `start` è una frazione della registrazione. `lunghezza` è una frazione di ciò che resta dopo `start`, quindi il loop non esce mai dal materiale registrato. Lunghezza minima: 5 ms. Non hanno smoothing (sono posizioni): il crossfade copre il salto.
- **Memoria**: buffer di 60 s stereo per traccia, Float32 (~23 MB a 48 kHz, ~92 MB per 4 tracce). Da verificare su iPhone nella fase 2; un'alternativa è ridurre la durata su mobile.
- **Monitor dell'ingresso**: 0 di default, per evitare il larsen con microfono e altoparlanti.

## Filtro
- **SVF TPT** (Zavalishin). Coefficienti ricalcolati a ogni campione (`tan`): il costo è trascurabile e non c'è zipper con il cutoff modulato. Cutoff limitato a 0,45·fs.
- **Morph**: 0..3 con interpolazione lineare tra uscite adiacenti, LP → BP → HP → NOTCH (notch = LP + HP).
- **Passa-banda**: guadagno di picco 1 finché k ≥ 1, poi la risonanza fa salire il picco. Così il morph LP↔BP non ha un buco di −6 dB a risonanza bassa.
- **Auto-oscillazione controllata**: lo smorzamento k va da 2 a −0,04. Lo stato del passa-banda passa per un soft clip lineare fino a ±1 e asintotico a ±2, quindi l'oscillazione si stabilizza invece di divergere.
- **Drive**: `x + d·(tanh(g·x) − x)` con `g = 1 + 15·d`. A drive 0 è un bypass esatto. Senza oversampling: l'oversampling 2x è previsto nello stadio COLORE.
- **Denormali**: gli stati vengono azzerati sotto 1e-15 una volta per blocco.

## Master
- **Limiter di sicurezza**: attacco istantaneo, rilascio di 120 ms, senza lookahead, clamp finale a −0,3 dBFS. Protegge dall'auto-oscillazione del filtro; non è pensato come limiter "musicale".

## UI
- **Encoder**: 220 px per l'intera corsa. Shift o un secondo dito = ×0,1. Doppio tap = default. Tap su un interruttore = commuta. Frecce e Backspace quando ha il fuoco.
- **Scorciatoie**: 1–4 tracce, Shift+1–7 oppure `[` `]` per le pagine, spazio play/stop, R rec, Q quantizzazione, I ingresso, Backspace cancella. Le lettere della tastiera da pianoforte (a w s e d f t g y h u j k) restano libere per la modalità Poly.
- **Livello traccia**: temporaneamente sull'encoder 8 della pagina FILTRO, finché non arriva la pagina MIX (fase 2).
- **Ingresso**: viene attivato al primo REC se non è già attivo. Su iOS `getUserMedia` restituisce di solito un segnale mono, che `channelInterpretation: 'speakers'` copia su entrambi i canali.
