# Decisioni di progetto

Scelte non definite dalle specifiche: si è presa l'opzione più semplice e portabile in C++.

## Architettura
- **Moduli DSP**: classi in `src/dsp/` senza riferimenti a Web Audio o DOM. Interfaccia: `prepare(sampleRate, maxBlockSize)`, `setParam(id, value)`, `process(inL, inR, outL, outR, n)`. In più c'è `setSmoothingMs(id, ms)`: i tempi di smoothing vengono dal registro e il modulo li applica internamente. Tutti i buffer vengono allocati in `prepare()`. `process()` supporta l'elaborazione in-place.
- **Id dei parametri** in ogni modulo come oggetti congelati (`TAPE_PARAM`, `SVF_PARAM`, ...), che in C++ diventano `enum`. Il registro (`src/params.js`) espone le tabelle `ROUTE_TRACK`, `ROUTE_MODULE` e `ROUTE_ID`, copiabili come array statici.
- **Valori "plain"** (nelle unità del parametro) ovunque: UI, worklet, salvataggio. Lo spazio normalizzato 0..1, che dipende dalla curva, serve solo per encoder, modulatori e MIDI.
- **Numero di tracce**: 4. Layout degli indici: `globali + traccia * stride + locale`.
- **Un buffer per traccia** (`SampleBuffer`), condiviso da Nastro, Poly e Slice. Registrare o caricare un file sostituisce il campione per tutte e tre le modalità. È anche il modello più semplice da portare in C++: un solo blocco di memoria per traccia.
- **Blocco massimo**: 128 campioni. Se il browser fornisce quanti di rendering più grandi, il worklet li divide in pezzi da 128.

## Comunicazione UI ↔ worklet
- **Con `crossOriginIsolated`**: valori dei parametri e telemetria in due `SharedArrayBuffer` (Float32). Il worklet confronta i valori a ogni blocco (`PARAM_COUNT` confronti, trascurabile). Le scritture float32 allineate sono atomiche nella pratica, quindi non servono `Atomics`.
- **Senza isolamento**: le modifiche vengono raccolte e inviate una volta per frame in un solo messaggio `{type:'params', data: Float32Array[idx, val, ...]}`. La telemetria arriva a ~30 Hz.
- **Comandi di trasporto** (rec/play/stop/clear): sempre via messaggio. Sono eventi, non stato.
- **Panoramica della forma d'onda**: il worklet tiene il picco per bin di 256 campioni, aggiornato in modo incrementale durante la scrittura. La UI la richiede solo quando cambia la versione, al massimo 5 volte al secondo.
- **COOP/COEP**: nel dev server e nella preview li imposta `vite.config.js`. In produzione li imposta `public/_headers` (formato Cloudflare Pages). GitHub Pages non permette header personalizzati, quindi lì l'app usa i messaggi, verificati funzionanti.
- **Build con `base: './'`**: percorsi relativi, così la stessa build funziona sia alla radice di un dominio sia in una sottocartella.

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

## Sorgente: modalità e ingressi
- **Modalità** (parametro `source.mode`): NASTRO, POLY o SLICE. In Poly e Slice il nastro continua a registrare (REC), ma non riproduce. REC da fermo sostituisce il campione con una nuova registrazione, che a fine REC resta ferma e pronta per le note.
- **Ingresso** (parametro `source.input`): IN (microfono o linea) oppure MASTER. Il ricampionamento legge l'uscita master post-limiter **del blocco precedente**: 128 campioni di ritardo, nessun anello istantaneo. Una traccia che ricampiona il master con il proprio monitor attivo crea un anello di feedback voluto; il limiter lo contiene.

## Poly
- 8 voci. La nota 60 (C4) suona all'altezza originale. Voce rubata: prima una libera, poi la più vecchia in rilascio, poi la più vecchia in assoluto.
- **Regione START..END**: se END < START la regione viene letta al contrario. La voce suona fino alla fine della regione, senza loop (aggiungibile più avanti). Alla fine della regione c'è una dissolvenza minima di 2 ms.
- **ADSR** a segmenti lineari, tempi minimi di 1 ms.
- **Note on/off nello stesso blocco** (tocco brevissimo, MIDI veloce): il rilascio viene rimandato alla fine dell'attacco, così la nota non è mai muta.
- **Glide**: costante di tempo in ms, nel dominio dei semitoni. La nuova voce parte dall'altezza dell'ultima nota suonata. 1 ms = spento.

## Slice
- 4–64 fette. La nota 36 + k suona la fetta k. I pad mostrano banchi da 16 (righe dal basso verso l'alto, come sui controller a pad).
- **One-shot** di default: il rilascio del pad viene ignorato e la fetta suona fino alla fine, con dissolvenza finale pari al RILASCIO. In modalità gate il rilascio del pad avvia il rilascio della voce. Ridare la stessa fetta interrompe quella in corso (3 ms).
- **Transienti**: energia per frame di 256 campioni. Il confronto avviene con la media dei 4 frame che precedono il frame i−1: un attacco a metà frame "sporca" il frame precedente, e confrontarlo con quello divide il salto in due gradini sotto soglia. Questo difetto è stato trovato in prova e coperto da un test di regressione. Soglia da 14 dB (sensibilità 0) a 2 dB (sensibilità 1); distanza minima 8 frame; si tengono i (N−1) più forti.
- L'analisi gira nel worklet a pezzi di 65 536 campioni per blocco, quindi non serve copiare l'audio verso la UI. Si avvia quando cambia il campione (loop chiuso, file caricato) o cambiano numero, modo o sensibilità.

## Caricamento file
- Decodifica nel thread principale con `decodeAudioData` (WAV, MP3, M4A; AIFF solo su Safari), che ricampiona già al sample rate del contesto.
- **AIFF/AIFF-C** negli altri browser: parser interno (`src/io/aiff.js`; PCM 8/16/24/32 bit, `sowt`, `fl32`/`fl64`), poi ricampionamento con un `OfflineAudioContext`.
- I canali vengono **trasferiti** al worklet senza copia. Il worklet li copia nel buffer della traccia a pezzi di 32 768 campioni per blocco, calcolando nel frattempo la panoramica. Un file mono va su entrambi i canali; oltre 60 s viene troncato.
- **Memoria**: 4 tracce × 60 s stereo Float32 ≈ 92 MB a 48 kHz, più il file decodificato durante il caricamento. È il punto da tenere d'occhio su iPhone. Se Safari ricarica la pagina per mancanza di memoria, la prima misura è ridurre la durata massima sui dispositivi mobili.

## Mixer
- Pan come **bilanciamento** a potenza costante: al centro entrambi i canali hanno guadagno 1 (le sorgenti sono stereo); verso un lato si attenua solo il canale opposto.
- Mute e solo con dissolvenza di 8 ms. Se almeno una traccia è in solo, le altre tacciono.
- La pagina MIX mostra volume (encoder 1–4) e pan (5–8) di tutte le tracce, più i pulsanti M/S.

## Filtro
- **SVF TPT** (Zavalishin). Coefficienti ricalcolati a ogni campione (`tan`): il costo è trascurabile e non c'è zipper con il cutoff modulato. Cutoff limitato a 0,45·fs.
- **Morph**: 0..3 con interpolazione lineare tra uscite adiacenti, LP → BP → HP → NOTCH (notch = LP + HP).
- **Passa-banda**: guadagno di picco 1 finché k ≥ 1, poi la risonanza fa salire il picco. Così il morph LP↔BP non ha un buco di −6 dB a risonanza bassa.
- **Auto-oscillazione controllata**: lo smorzamento k va da 2 a −0,04. Lo stato del passa-banda passa per un soft clip lineare fino a ±1 e asintotico a ±2, quindi l'oscillazione si stabilizza invece di divergere.
- **Drive**: `x + d·(tanh(g·x) − x)` con `g = 1 + 15·d`. A drive 0 è un bypass esatto. Senza oversampling: l'oversampling 2x è previsto nello stadio COLORE.
- **Denormali**: gli stati vengono azzerati sotto 1e-15 una volta per blocco.

## Grani
- **Sorgente dei grani**: un **buffer circolare live di 8 s** per traccia, scritto con l'uscita della SORGENTE (anche a grani spenti, così riaccendendoli c'è già materiale). Funziona uguale con Nastro, Poly, Slice e ingresso dal vivo. Alternativa scartata: leggere direttamente il campione della traccia, che non funziona con Poly suonato né con il ricampionamento.
- **FREEZE** ferma la scrittura: i grani continuano sul materiale congelato.
- **POSIZIONE e SPRAY** sono frazioni degli 8 s (10 % = 0,8 s indietro), non del materiale già scritto: la manopola indica sempre lo stesso tempo. Nei primi 8 s dopo l'avvio la distanza viene limitata a quanto è stato scritto.
- **Sicurezza della testina**: alla nascita di ogni grano posizione e durata vengono vincolate perché per tutta la sua vita non raggiunga la testina di scrittura né il materiale che sta per essere sovrascritto (pitch alto, pitch basso, reverse). Se un grano non ci sta, viene accorciato o non nasce.
- **Cambio di FREEZE con grani in corso**: cambia la velocità della testina, quindi i grani pianificati con l'altra velocità potrebbero violare il vincolo. Quelli a rischio chiudono con una dissolvenza di 5 ms invece di essere troncati. Durante questi 5 ms possono toccare la giunzione: è un compromesso accettato.
- **Prestazioni**: 64 grani per traccia, array tipizzati paralleli, inviluppi da tabella (1025 punti × Hann/trapezio/percussivo) e interpolazione lineare in lettura. Misura in Node: 4 tracce × 64 grani attivi ≈ **10 % di un core**. Interpolazione Hermite scartata: costa ~2× e sui grani non si sente.
- **Casualità**: xorshift32 con seme diverso per traccia. Il risultato è deterministico e identico in C++.
- **Normalizzazione**: wet × 1/√sovrapposizione. La sovrapposizione è il massimo tra quella attesa (densità × durata) e il numero di grani attivi, aggiornato una volta per blocco e livellato in 50 ms. Il conteggio reale serve nelle transizioni: senza, accorciando DIMENSIONE con grani lunghi ancora in corso il livello saliva di ~10×. Effetto collaterale: blocchi di dimensione diversa danno risultati diversi di < 1 % (verificato nei test).
- **Pan per grano**: casuale entro ±SPREAD, legge di potenza costante ×√2, quindi al centro il guadagno è 1.
- **MIX** è un crossfade dry/wet, livellato in 20 ms. Con GRANI spento, a dissolvenza finita e nessun grano attivo, lo stadio è un bypass esatto.

## Banchi di encoder
- Le pagine con più di 8 parametri hanno **banchi** (A = slot 0–7, B = slot 8–15), scelti con i pulsanti nella riga della pagina o con il tasto B. GRANI: A = posizione…mix, B = reverse, forma.
- I parametri on/off di una pagina (GRANI ON, FREEZE) sono **pulsanti** nella riga della pagina, non encoder: si suonano al volo.

## Master
- **Limiter di sicurezza**: attacco istantaneo, rilascio di 120 ms, senza lookahead, clamp finale a −0,3 dBFS. Protegge dall'auto-oscillazione del filtro; non è pensato come limiter "musicale".

## UI
- **Encoder**: 220 px per l'intera corsa. Shift o un secondo dito = ×0,1. Doppio tap = default. Tap su un interruttore = commuta. Frecce e Backspace quando ha il fuoco.
- **Scorciatoie**: 1–4 tracce, Shift+1–7 oppure `[` `]` per le pagine, spazio play/stop, R rec, Q quantizzazione, I ingresso, Backspace cancella. Le lettere della tastiera da pianoforte (a w s e d f t g y h u j k) restano libere per la modalità Poly.
- **Ingresso**: il microfono viene attivato al primo REC, se non è già attivo e la traccia non ricampiona il master. Su iOS `getUserMedia` restituisce di solito un segnale mono, che `channelInterpretation: 'speakers'` copia su entrambi i canali.
- **Tastiera del computer** in Poly e Slice: A W S E D F T G Y H U J K O L P ; suonano (layout da pianoforte); Z e X cambiano ottava o banco. In queste modalità L suona una nota: per caricare un file usa il pulsante CARICA. In NASTRO, L apre il caricamento.
- **Telefono** (larghezza ≤ 520 px): sulla pagina SORGENTE, in Poly e Slice, il pannello di esecuzione **sostituisce** gli encoder (interruttore PAD/KNOB). Altrimenti finirebbe sotto lo schermo. Si attiva da solo quando scegli Poly o Slice. I pad hanno un'altezza calcolata perché le 4 righe stiano nello schermo, verificato su iPhone 15 e iPhone SE in emulazione.
- **Toast** trasparente al tocco: copriva la tastiera dopo ogni caricamento (bug trovato in prova).
