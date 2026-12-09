# Fragua #395 — Solo su voz en las notas de voz (tareas para Cursor)

Para la versión desktop / Mastropiero nativo. Escrito el 9/12/2026 desde la web, con lo que hay hoy en este repo.

## El problema

En las notas de voz de WhatsApp y Telegram se cuela lo que no es de él: charla de otra persona, un video o la TV de fondo.
Ese texto termina en el corpus como si fuera suyo, y no reconoce bien ni siquiera las voces conocidas.

## Lo que hay hoy (y por qué no alcanza)

- **Notas por chat** (`src/telegram.ts`, cerca de la línea 1140): solo las largas (90 s o más, o 900 caracteres o más)
  pasan por `vocesDeNota` (`src/tandas.ts`). Esa función separa voces **leyendo el texto** con el modelo: adivina quién
  dijo cada frase por el contenido. **No escucha el audio.** Las notas cortas no se separan nunca.
- **Huella acústica** (`src/conciencia/huella.ts` + `src/hablantes.ts`): calcula MFCC (media y desvío, 24 números),
  compara por coseno y usa un umbral fijo de 0,93. Solo la usa la escucha del teléfono, que manda WAV. Las notas de chat
  llegan en OGG/Opus y nunca pasan por ahí. Además, el MFCC es débil con ruido o con tramos cortos.
- **Transcripción** (`src/nan.ts`, `nanTranscribirDetallado`): Whisper devuelve segmentos con `inicio`, `fin`,
  `confianza` y `sinVoz`. Ya hay tiempos por segmento para cortar el audio.

## Tareas

1. **Decodificar OGG/Opus a PCM mono de 16 kHz** en la desktop (ffmpeg o el decodificador de Opus de Rust). Sin eso no
   hay análisis acústico de las notas de chat.
2. **Inscribir su voz.** Una pantalla con «Grabá 30–60 s hablando normal», o tomar 5–10 notas suyas que él confirme. Se
   guarda la huella del jugador, vinculada a su entidad en `voz_hablantes`. Se puede rehacer.
3. **Un embedding de hablante de verdad** en lugar del MFCC: ECAPA-TDNN o WeSpeaker en ONNX, corriendo local, que da
   vectores de 192/256 dimensiones. Calibrar el umbral con sus notas, en vez de dejarlo fijo en 0,93.
4. **Diarización por segmentos de Whisper.** Para cada segmento: embedding, parecido con su huella y agrupamiento de los
   demás (Hablante N, o una persona conocida si ya se vinculó). Marcar **fondo** cuando hay voz lejana, música o mucha
   reverberación: energía baja y estable, o un `sinVoz` alto con texto igual.
5. **Todas las notas, no solo las largas.** Con lo acústico no hace falta el corte de 90 s.
6. **Qué se guarda.** En el corpus va solo lo suyo. Lo de los demás va marcado `[Voz N]` / `[de fondo]` en la versión
   completa, que se puede ver, pero no cuenta como su voz: el escriba, la memoria y `anotarDeNota` leen solo lo suyo. Si no
   se sabe de quién es un tramo, `[¿?]`, y no se toma como suyo.
7. **El contrato con el servidor** (para que web, desktop y teléfono hablen igual). La desktop manda:

   ```json
   { "audio": "<id o hash>", "segmentos": [ { "inicio": 0.0, "fin": 4.2, "texto": "…", "hablante": "operador | voz:3 | fondo | ?", "parecido": 0.81 } ] }
   ```

   El servidor arma `contenido` (todo marcado) y `suyo` (solo lo del operador) igual que hoy `vocesDeNota`, y guarda con
   `guardarNotaDeVoz(db, contenido, duracion, id, suyo)`. Proponer la ruta en `docs/api-dispositivo.json` antes de
   tocarla.
8. **Reprocesar lo viejo.** Las notas ya guardadas que tienen audio en Drive (`src/transcripciones.ts`, `audioDe` /
   `retranscribir`) se vuelven a pasar y se corrige la pieza. Caso concreto: la pieza #40893 y la del ticket
   `2-2-5-3-0-2-6-6-H…`.
9. **Test.** Un audio sintético con dos voces (una suya inscripta y otra cualquiera) más un tramo de «TV». En el corpus
   tiene que quedar solo lo suyo, y lo demás marcado. También un audio suyo solo, que debe quedar entero y sin marcas.

## Hecho cuando

- Una nota con otra persona o con un video de fondo queda en el corpus solo con lo que dijo él, y el resto marcado
  aparte.
- Reconoce su voz en notas cortas.
- Las huellas viven solo en su base y se borran con el hablante (como hoy).
