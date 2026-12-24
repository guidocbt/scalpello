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

## Colore
- **Ordine**: saturazione → bitcrush → compressore → tilt, come elencato nella specifica. Ogni sotto-stadio a riposo viene saltato (drive 0, 24 bit senza downsample, ratio 1 e makeup 0, tilt 0).
- **Oversampling 2x**: FIR a mezza banda a fase lineare, 31 tappi (Kaiser β 8), usando solo i coefficienti non nulli. Errore di andata e ritorno −85 dB fino a 10 kHz, reiezione delle immagini −85 dB. La banda di transizione è larga (piatto fino a ~16 kHz a 48 kHz). Armoniche appena sopra Nyquist (es. 25 kHz → 23 kHz) restano poco attenuate, ma cadono sopra i 20 kHz; quelle che cadrebbero in banda udibile sono sotto −40 dB (aliasing a 13 kHz: 0,13 senza oversampling, < 0,01 con).
- **Latenza fissa di 15 campioni** (0,3 ms) per traccia, anche a saturazione spenta: il segnale dry passa per una linea di ritardo uguale. Così accendere il DRIVE non sposta il suono nel tempo e la dissolvenza on/off (15 ms) non crea comb filter.
- **Saturazione**: `(tanh(g·x + b) − tanh b) / (tanh(g + b) − tanh b)`. Normalizzata al picco, quindi un ingresso a fondo scala resta vicino a 1. L'asimmetria b (0..0,8) genera armoniche pari e una componente continua, tolta da un passa-alto a 8 Hz.
- **Bitcrush**: quantizzazione `floor(x·q + 0,5)/q` con q = 2^(bit−1); BIT è continuo (1..24) e livellato. Il downsample è un sample-and-hold con fattore continuo (1..64), senza filtro anti-aliasing: l'aliasing è il suono voluto.
- **Compressore**: feed-forward, stereo collegato (picco del massimo tra L e R), ginocchio morbido di 6 dB, calcolo in dB per campione. Attacco e rilascio sono costanti di tempo a un polo. La riduzione di guadagno è mostrata sul display della pagina COLORE.
- **Tilt**: un passa-basso a un polo a 650 Hz separa basse e alte, pesate ±tilt/2 dB. A +12 dB: alte +6, basse −6.

## Spazio
- **Ordine**: delay e poi riverbero, in serie, ciascuno con il proprio MIX (crossfade dry/wet). Con MIX a 0 (assestato) l'effetto viene saltato e le sue linee vengono svuotate a pezzi (8192 campioni o una linea per blocco), così riaprendo il MIX non riappare una coda vecchia e non c'è un picco di CPU.
- **Delay**: fino a 6,1 s (1/1 a 40 BPM). Lettura Hermite. Il tempo cambia con una costante di 120 ms, quindi girando TEMPO il delay scivola di pitch come un nastro invece di fare click. SYNC sceglie tra tempo libero (10 ms – 2 s) e 16 divisioni (da 1/32 a 1/1, puntate e terzine); l'encoder TEMPO mostra l'una o l'altra.
- **Loop di feedback**: pitch shifter (±12 st, a semitoni) → tono → soft clip (tanh razionale, ±1). Grazie al soft clip FEEDBACK al 100 % resta stabile (verificato: picco < 2,2 con rumore a 0,9).
- **TONO** bipolare: a sinistra un passa-basso da 20 kHz a 400 Hz (ripetizioni sempre più scure), a destra un passa-alto da 20 Hz a 2 kHz (sempre più sottili).
- **Ping-pong**: ingresso sommato in mono sul canale sinistro, i canali si scambiano a ogni ripetizione.
- **Pitch shifter**: due testine con finestre sin² sfasate di mezzo periodo, finestra di 60 ms. Economico e a bassa latenza, con il tipico "tremolio" a pitch grandi: dentro il feedback è parte del carattere.
- **Riverbero FDN**: 8 linee (31,7–76,1 ms × SIZE 0,3..2,2), matrice di Hadamard normalizzata, smorzamento a un polo per linea, modulazione triangolare lenta (0,31–0,83 Hz, fino a 1,2 ms), 4 allpass di diffusione per canale in ingresso. DECAY è un RT60 (0,2–30 s) convertito in guadagno per linea, ricalcolato a ogni blocco.
- **SIZE** è livellato in 150 ms: cambiarlo dà un breve glissato invece di click.
- **Shimmer**: l'uscita del riverbero passa per un pitch shifter +12 e rientra nell'ingresso. Il guadagno di reiniezione è scalato di (1 − g²) (g = guadagno medio delle linee), perché un riverbero più lungo accumula più energia. Senza questa correzione il loop andava in auto-oscillazione (livello ×35 con DECAY lunghi). Con la correzione la coda shimmer si spegne sempre, più lentamente con DECAY lunghi (verificato da 1 a 30 s).
- **FREEZE**: ingresso a zero, feedback del delay a 1, linee del riverbero senza perdite né smorzamento. Dissolvenza di 20 ms. Il MIX resta attivo: con MIX a 0 il freeze non si sente.
- **Livelli**: con DECAY 30 s e rumore continuo il riverbero accumula fino a ~3× di picco; il limiter master protegge l'uscita.

## Prestazioni (fase 4)
- Caso peggiore misurato in Chromium: 4 tracce × 64 grani + saturazione + bitcrush + compressore + tilt + delay con pitch + riverbero con shimmer = **28 % del tempo audio**. Per traccia, a parte i grani: saturazione 1,3 %, delay con pitch 1 %, riverbero con shimmer 1,4 %, il resto < 0,4 % (Node, un core).

## Modulazione
- **Frequenza di controllo**: i modulatori sono calcolati una volta per blocco (128 campioni, ~375 Hz a 48 kHz) e scritti nei parametri. Mentre un parametro è modulato, il suo smoothing scende a 3 ms: toglie i gradini da un blocco all'altro senza attenuare un LFO veloce. Un LFO a 40 Hz ha quindi ~9 punti per ciclo: va bene per la modulazione, non è un oscillatore audio. In C++ basta un blocco più piccolo per alzare la risoluzione.
- **Dove si applica**: ogni traccia ha una matrice con 4 slot × 4 destinazioni. Per i parametri modulabili il valore dell'encoder è la **base**. A ogni blocco il motore scrive `base + Σ profondità · uscita` nello spazio normalizzato 0..1 del parametro (curve esponenziali comprese), limitato al range e arrotondato ai passi per interruttori e interi. Quando una destinazione viene tolta, il parametro torna alla base e al suo smoothing.
- **Tabella dei target**: il motore non importa il registro. Riceve una tabella di dati puri (modulo, id, min, max, curva, passo, smoothing, default) generata da `params.js`: in C++ diventa un array statico.
- **Destinazioni**: tutti i parametri della **stessa traccia**, tranne struttura e comandi (modalità e ingresso della sorgente, mute, solo, quantizzazione) e l'analisi dei transienti (numero di fette, transienti, sensibilità: ricalcolarla a ogni blocco non ha senso). Non si modulano i parametri dei modulatori (niente cross-modulazione) né BPM e volume master. 64 destinazioni possibili.
- **Profondità** bipolare −100..+100 % della corsa intera del parametro. Più destinazioni sullo stesso parametro si sommano.
- **Uscite**: LFO e SEQ bipolari (−1..+1), ENV unipolare (0..1). Un ENV con profondità positiva apre soltanto, con profondità negativa chiude soltanto.
- **Clock**: il motore ha un clock interno in quarti, che avanza con il BPM. Gli LFO e i SEQ sincronizzati ne leggono la posizione, quindi restano allineati tra loro e tra le tracce, e un cambio di BPM non fa saltare la fase. Con il clock MIDI esterno la posizione segue i tick (vedi MIDI).
- **Retrigger**: alla nota (Poly/Slice) LFO e SEQ ripartono da fase 0 / passo 1. In NASTRO non ci sono note: lì il retrigger non fa nulla.
- **ENV**: attacco lineare, decadimento e rilascio esponenziali (−40 dB in DECAD/RILASCIO). Più note insieme: l'inviluppo resta aperto finché ne resta una (legato), una nuova nota riparte dall'attacco dal valore attuale. **Envelope follower**: picco dell'ingresso della traccia (microfono o master, secondo IN/MASTER) con rilascio di 80 ms; si apre sopra SOGLIA e si chiude 6 dB sotto (isteresi), così non sfarfalla sulla soglia.
- **SEQ**: a ogni passo, con la probabilità del passo, prende il valore del passo, altrimenti tiene il precedente. Il random walk somma uno scostamento casuale (±WALK/2 per passo), riflesso ai bordi ±1. Lo SLEW è una frazione della durata del passo. I valori di default formano una rampa, così un SEQ assegnato si sente subito.
- **Casualità** (S&H, smooth random, probabilità, walk): xorshift32 con seme diverso per traccia e slot. Deterministico e identico in C++.
- **UI**: l'anello esterno verde acqua dell'encoder mostra il valore modulato attorno alla base, calcolato dalla UI con l'uscita dei modulatori in telemetria. **ASSEGNA**: tocchi il pulsante, poi un encoder di qualunque pagina della traccia; diventa la prima destinazione libera dello slot con profondità +50 %. Le destinazioni si cambiano anche dal banco DEST, scorrendo la lista con l'encoder.
- **Registro**: 57 parametri per slot (×4 slot ×4 tracce): tipo, forma, rate, divisione, fase, ADSR, soglia, passi, walk, slew, 16 valori, 16 probabilità, 4 destinazioni e 4 profondità. Fanno parte del registro come tutti gli altri, quindi salvataggio e MIDI learn (fasi 6–7) li coprono senza casi speciali. Id nel modulo = slot · 64 + locale, quindi resta < 256.
- **Encoder condizionati**: `when` accetta più condizioni (es. RATE visibile per LFO e SEQ, solo con SYNC spento) e `slotBy` sposta un encoder in base a un altro parametro (il banco DEST è il secondo per LFO/ENV e il sesto per SEQ).

## Banchi di encoder
- Le pagine con più di 8 parametri hanno **banchi** (A = slot 0–7, B = slot 8–15), scelti con i pulsanti nella riga della pagina o con il tasto B. I banchi possono avere un nome (SPAZIO: DELAY / RIVERBERO). GRANI: A = posizione…mix, B = reverse, forma.
- **INGRESSO e MONITOR in tutte le modalità**: valgono anche in Poly e Slice (REC registra in ogni modalità, il monitor suona sempre), ma lì gli 8 encoder del banco A sono già occupati. Stanno quindi nel banco B (SUONO / INGRESSO) di Poly e Slice e restano al loro posto (encoder 7–8) in NASTRO. Il registro lo esprime con `slotByMode`. Su telefono, con i pad visibili, la riga dei banchi è nascosta: compare passando a KNOB.
- **Encoder condizionati** (`when` nel registro): un parametro compare solo se un altro ha un certo valore. Usato per TEMPO del delay, libero o sincronizzato.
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

## UI: palette

- Base a tre grigi scelta dall'utente: `#212529` (fondo), `#CED4DA` (testo secondario, forma d'onda), `#F8F9FA` (testo, stati attivi). Pannelli e linee sono miscele di fondo + `#CED4DA` (6 %, 12 %, 25 %).
- Gli stati attivi sono invertiti (fondo chiaro, testo scuro): con soli grigi un bordo colorato non basta a distinguere acceso da spento.
- Restano tre colori funzionali: rosso per REC/mute, verde acqua per la modulazione (archi, ASSEGNA, tracce MOD), verde/giallo/rosso per i meter. Senza di essi registrazione, modulazione e clip non si distinguerebbero a colpo d'occhio.

## MIDI

- **Dove vive**: parsing, note, learn e stima del BPM stanno nel thread principale (Web MIDI esiste solo lì). Il motore riceve messaggi già decodificati: note, `clock` (tick, start, stop, continue, song position) e la sorgente del clock. In C++ gli stessi metodi del `Clock` vengono chiamati dal callback MIDI nativo.
- **Clock esterno**: `Clock` (src/dsp/clock.js) avanza al BPM stimato e a ogni tick corregge il 25 % dell'errore di fase. Non supera mai l'ultimo tick di oltre 1/24 di quarto, quindi si ferma da solo se il clock esterno si ferma, e non torna mai indietro (salvo Start e Song Position). Start porta la posizione a 0 sul tick successivo, come da specifica MIDI. I modulatori sincronizzati ripartono da 0.
- **BPM dal clock esterno**: media degli intervalli degli ultimi 48 tick (2 quarti), calcolata dai timestamp dei messaggi MIDI e non dall'arrivo al worklet, che ha il jitter di un blocco. Il BPM aggiorna il parametro del registro (visibile nel campo BPM, che diventa di sola lettura) solo con una differenza di almeno 0,15, per evitare uno sfarfallio continuo del decimale. Dopo 500 ms senza tick la stima riparte da zero.
- **Clock in uscita**: il motore pubblica nella telemetria la posizione (modulo 64 quarti) e il frame a cui si riferisce (modulo 2²², interi esatti in float32). Lo scheduler, ogni 25 ms, converte il frame in tempo di `performance.now()` con `getOutputTimestamp()` (quindi allineato a ciò che si sente) e invia i tick con 120 ms di anticipo e timestamp. Ogni tick segue il precedente di un intervallo esatto e si sposta solo del 5 % verso la nuova stima: la stima oscilla di qualche ms, il jitter dei tick resta sotto 0,2 ms. Con clock interno lo Start parte alla battuta successiva; RIAVVIA manda Stop e un nuovo Start. Con clock esterno l'uscita fa da thru (tick, Start, Stop, Continue, Song Position).
- **Anello**: con clock esterno e CLOCK OUT attivi, il clock che rientra da una porta con lo stesso nome dell'uscita (es. bus IAC) viene ignorato.
- **Clock esterno senza MIDI**: la scelta si salva nel browser. Dove il MIDI non c'è o non è ancora autorizzato, il motore resta sul clock interno: un progetto non può mai restare bloccato in attesa di un clock che non arriverà.
- **Note**: alla traccia selezionata (predefinito, adatto a una sola tastiera) o canali 1–4 → tracce 1–4 (gli altri canali alla traccia selezionata). Ogni nota attiva ricorda la propria traccia, così cambiare traccia con una nota premuta non lascia note appese. CC 120 e 123 spengono tutte le note.
- **MIDI learn**: associazione assoluta (canale, CC) → parametro del registro (es. T2 Cutoff, non "encoder 1 della pagina corrente"). Un CC controlla un parametro e un parametro risponde a un CC. Il valore segue la curva dell'encoder (Cutoff esponenziale), gli interruttori scattano a 64. Il valore salta subito a quello del controllo (niente soft takeover): è il comportamento più prevedibile con controller senza feedback. Durante LEARN il CC usato per associare non cambia il valore.
- **Salvataggio**: impostazioni e associazioni stanno in localStorage, per id di parametro (t1.filter.cutoff), quindi sopravvivono a cambi di ordine del registro. Riguardano il setup (quale controller) più che il progetto; nella fase 7 andranno anche nel file di progetto.
- **Permesso**: `requestMIDIAccess` si chiama solo dal pulsante ATTIVA MIDI; dalle aperture successive, se il permesso è già stato concesso, all'avvio della pagina.

## Guasti del dispositivo audio
- Chrome segnala con l'evento `error` dell'`AudioContext` un guasto del dispositivo di uscita (tipico con cuffie Bluetooth come le AirPods quando cambiano profilo). Da quel momento il contesto non elabora più nulla e il worklet perde il suo stato: prima di questa gestione un file caricato "spariva" senza messaggi.
- **Riavvio automatico**: dopo 600 ms si ricreano contesto e worklet, si rispediscono i parametri e si ricaricano i file (l'ultimo `File` per traccia resta in memoria come riferimento, senza copia dei dati). Le registrazioni fatte con REC vivono solo nel worklet e vanno perse; il microfono resta spento.
- Al massimo 3 riavvii automatici in 30 s, poi un overlay chiede un tocco: un errore a raffica indica un problema che il riavvio non risolve.
- Dopo un guasto il contesto nuovo usa `latencyHint: 'playback'` (buffer più grande): con il Bluetooth la latenza è già alta e un buffer piccolo è un sospettato. Non verificato su AirPods reali.
- Anche `processorerror` del worklet (eccezione nel DSP) passa dallo stesso percorso.

## Progetti ed esportazione
- **Contenuto**: parametri per id (solo quelli diversi dal default), associazioni CC, audio di ogni traccia. Non si salvano lo stato play/stop, la traccia selezionata, la pagina, le code di delay e riverbero. Aprendo un progetto le tracce restano ferme: nessun suono a sorpresa.
- **MIDI nel progetto**: le associazioni del progetto sostituiscono quelle correnti solo se ne ha; dispositivi e clock restano quelli del computer.
- **Chiave**: il nome. Salvare sopra un progetto diverso da quello aperto chiede conferma.
- **Audio**: Float32 senza perdite in IndexedDB; nello zip un WAV float 32 per traccia. All'apertura passa dal normale caricamento di un file, che ricampiona se il sample rate è diverso.
- **Lettura dal worklet**: a pezzi di 65536 campioni, uno per messaggio, per non fermare l'audio.
- **Zip**: scritto e letto con codice interno (nessuna dipendenza), senza compressione; in lettura accetta anche deflate.
- **WAV del master**: registrazione in tempo reale dell'uscita dopo il limiter, a blocchi di 8192 campioni (`MasterRecorder`, portabile). 24 bit senza dither. Limite di 10 minuti (~170 MB in memoria).
- **Salvataggio del file**: un pulsante esplicito; su touch usa il foglio di condivisione, altrove il download.
- **PWA**: service worker generato a ogni build da `sw.template.js`. Pagine prima dalla rete (timeout 3 s), il resto prima dalla cache. Su GitHub Pages mancano COOP/COEP, quindi lì i parametri viaggiano a messaggi: non si è aggiunto un service worker che li inietti.
