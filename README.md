# KOSMOS

Giacenze di magazzino dal telefono: inquadri l'etichetta, KOSMOS distingue **modello** e **numero di serie** e registra ogni pezzo nella sua posizione.

- **Scansiona**: entrata, uscita, spostamento o ricerca con lettura continua dalla fotocamera. La prima volta indichi quale codice è il modello e quale il seriale, poi le etichette dello stesso modello vengono riconosciute. Gli altri codici sono ignorati.
- **Bolle**: fotografi la bolla, KOSMOS legge materiali, quantità e seriali, tu controlli e poi spunti le scatole scansionandole. La lettura avviene sul telefono, la foto non viene salvata né inviata.
- **Giacenze**: quantità per modello, seriali, posizioni, scorta minima, esportazione per Excel.
- **Mappa**: pianta del magazzino con scaffali, campate, ripiani, aree, muri e porte. `A-2-3` = scaffale A, campata 2, ripiano 3.
- **Movimenti**: chi ha spostato cosa e quando.
- Funziona anche senza rete: invia tutto quando la connessione torna.

## Installazione

Lo schema è lo stesso di Spesa di Casa: un repository pubblico per l'app e uno privato per i dati.

1. **App**: crea il repository pubblico `kosmos`, carica questi file, poi *Settings → Pages → Deploy from a branch → main, / (root)*. L'indirizzo sarà `https://TUONOME.github.io/kosmos/`.
2. **Dati**: crea il repository **privato** `kosmos-dati` con un README, così non è vuoto.
3. **Token**: *GitHub → Settings → Developer settings → Fine-grained tokens*. Repository: solo `kosmos-dati`. Permesso: *Contents, Read and write*.
4. **Telefono**: apri l'indirizzo e installa l'app (iPhone: Safari → Condividi → Aggiungi a Home; Android: Chrome → ⋮ → Installa app). Nelle impostazioni inserisci `TUONOME/kosmos-dati` e il token.
5. **Altri dispositivi**: Impostazioni → *Collega un altro dispositivo*, poi inquadra il QR dalla sezione Scansiona dell'altro telefono. Su iPhone fallo dall'app già installata: Safari e l'app sulla Home hanno dati separati.

Il QR contiene il token: chi lo inquadra può leggere e modificare i dati. Per togliere l'accesso revoca il token e ricollega chi deve restare.

## Per chi modifica il codice

`bolla.js` lettura delle bolle, `logic.js` riconoscimento dei codici e unione dei dati, `app.js` interfaccia, fotocamera e sincronizzazione, `worker.js` lettura dei codici, `sw.js` uso senza rete (cambia `CACHE` a ogni versione). Prova locale: `python3 -m http.server` e `http://localhost:8000`.
