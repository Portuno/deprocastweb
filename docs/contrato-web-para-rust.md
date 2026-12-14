# Contrato de la web para el port a Rust

Respuestas a las doce preguntas, en orden, sacadas del código del repositorio web (`Portuno/deprocast`, rama `main`).
Se pidió `e49c512`; el `main` actual (`b055602`) son cuatro commits más que solo sacan la app móvil a su propio repo
(`apps/movil` y sus pruebas): `src/` y `web/` son los mismos. Cada respuesta cita archivo y función. Donde algo que la
pregunta da por hecho **no está en el código**, se dice.

---

## 1. Bandeja («Para validar»)

**Dónde:** `src/sombra.ts` → `bandeja(db)` arma los grupos; `resolverBandeja(db, tipo, id, accion)` resuelve uno;
`resolverLote` varios; `tandaParaValidar` la tanda del teléfono. Rutas: `GET /api/bandeja`,
`POST /api/bandeja/:tipo/:id` con `{accion}`. Herramienta del chat: `validar` (`src/chat/herramientas.ts`).

**Forma de un grupo** (`type Grupo`):

```json
{ "tipo": "monto", "nombre": "Montos que contaste", "n": 2, "peso": 3,
  "items": [{ "id": 14, "texto": "Super: -40 EUR", "sub": "2026-11-23" }],
  "acciones": [["aceptar", "✓ Anotar"], ["descartar", "✕"]], "ir": null }
```

`GET /api/bandeja` → `{ grupos: Grupo[], total, hechoSolo, ofertas }`. Los grupos se ordenan por `peso × min(n, 10)`.
`total` (el número del chip) suma solo los grupos con `peso ≥ 0,5`: los quántomos proto no cuentan.

**El rastro** es la tabla `decisiones` (`src/decisiones.ts` → `anotarDecision` / `anotar`): `{tipo, ref, accion,
cambios, deshacer, confianza, en}` con `accion ∈ aceptada | editada | rechazada | deshecha | auto`. De ahí sale cuánto
acierta cada tipo (cota de Wilson ≥ 0,95 sobre las últimas 100, mínimo 30) y la oferta de pasarlo a «auto», que nunca
se aplica sin su ok (`responderOferta`). Lo que hizo solo se deshace con `deshacerDecision`.

| tipo | qué se guarda (pendiente) | aceptar | rechazar | rastro |
|---|---|---|---|---|
| `monto` | `movimientos_sugeridos` (estado `pendiente`) | `finanzas.ts → resolverSugerido`: crea el movimiento (`registrarMovimiento`, origen `charla`) y marca `aceptado` | marca `descartado` | `decisiones` (`aceptada`, `editada` si cambió monto o texto, `rechazada`) |
| `primaria` | `misiones` nivel `primaria`/`principal`, estado `sugerida` | `actualizarMision → activa` | `→ descartada` | historial de la misión; no anota en `decisiones` desde acá |
| `directo` | `directo_sesiones.resumen.propuestas[]` (id `sesión:propuesta`) | `directo.ts → resolverPropuestas(…'aceptar')` → `aplicarPropuesta` | `'rechazar'` | `decisiones` con tipo `directo:<tipo>` |
| `mano_puente` / `mano_contradiccion` / `mano_combo` | `mano_eventos` (estado `pendiente` o `sin_hipotesis`) | la acción es la respuesta: `real`, `casualidad`, `actualizo`, `sostengo`, `pruebo` (`mano.ts → responderSorpresa`) | — | el evento queda respondido, con `porque` |
| `aprender` | `aprendizajes` estado `sugerido` | `academia.ts → aceptarSugerencia` | `descartarSugerencia` | `decisiones` tipo `aprender` |
| `publicacion` | `publicaciones` estado `borrador` | `cuentas.ts → resolverPublicacion(aprobar)` | `descartar` | `decisiones` tipo `publicacion` |
| `agente_borrador` | borradores de pistas (`agentes/embudo.ts → borradoresEsperando`) | `pistas.ts → resolverBorrador(…'enviar')` | `'descartar'` | en la pista |
| `agente_cliente` | ingresos que pueden ser de una pista | `pistas.ts → confirmarIngreso(…, true)` | `false` | en la pista |
| `inventario` | `inventario` estado `sugerido` | `editarItem → vigente` | `→ archivado` | — |
| `recuerdo` | `memoria` `vigente`, `revisada = 0`, `creada_por ∈ escriba, directo, takeout, preguntas` | `memoria.ts → revisar` (`revisada = 1`) | `archivar` (`estado = archivada`) | `decisiones` tipo `recuerdo` |
| `delegar` | `encargos_sugeridos` pendiente | `delegar.ts → resolverEncargoSugerido` (lo programa) | lo descarta | — |
| `obra` | `obras_propuestas` pendiente | `obras-menciones.ts → resolverPropuestaObra` (a la Librería) | descarta | — |
| `tesoro` (**repartos**) | `tesoro_asientos` estado `propuesto` | `tesoro.ts → firmar(…, true)`: `estado = firmado`, `firmado_por = operador` | `rechazado` | el asiento queda con quién y cuándo |
| `oficio` | `oficios_propuestos` pendiente | `oficios.ts → resolverOficio(aceptar)`: abre la celda del arquetipo | descarta | — |
| `sueno` (**puentes**, podas, fusiones del Soñador) | `suenos_noche` pendiente | `sonador.ts → resolverSueno`: poda → `descartarLote`; fusión → quántomo nuevo y los proto `superado`; puente → quántomo proto nuevo con su procedencia | `estado = descartada` | la fila con `resuelta_en` |
| `propuesta` (Fragua) | `propuestas` abiertas sin decisión | `chat/index.ts → resolverPropuesta(aceptada)`: queda **abierta con prioridad alta** para construirla | `estado = descartada` | `decisiones` tipo `propuesta` |
| `nombre` | `takeout_nombres` estado `propuesta` | sin acciones acá: `ir = 'takeout'` | — | — |
| `quantomo` | `quantomos` etapa `proto` | sin acciones acá: `ir = 'quantomos'` (se pesan en su pantalla) | — | `decisiones` al sellar o descartar |

**Lo que la pregunta da por hecho y no es así:**
- Las **forjas** no esperan en la bandeja: la propuesta sí (grupo `propuesta`), pero la forja lista para aplicar vive
  en la pantalla de La Fragua.
- «Gastos» en la bandeja son los **montos que contó de pasada** (`monto`). Un gasto por foto o texto no espera: se
  registra solo (captura) y se deshace con ↩.

---

## 2. Herramientas del chat

**Dónde:** `src/chat/herramientas.ts` → `HERRAMIENTAS` (296), `NUCLEO` (35 siempre activas), `GRUPOS` (el resto, por
tema), `ejecutarHerramienta`. Familias: `lectura` (118), `accion` (168), `destructiva` (10).

Con `*`, las que reciben `confirmado`:

- **destructiva:** recorrido_rango*, borrar_registro_salud*, fusionar_entidades*, borrar_evento_calendario*,
  fijar_principal*, retirar_pieza*, olvidar*, cambiar_estado_agente*, retirar_agente*, deshacer_carga*.
- **accion con `confirmado`:** borrar_de_drive*, asentar_en_monedero*, correr_ticks* (más de 3), validar* (todo de
  una), crear_evento_calendario*.
- El catálogo completo (nombre y familia) se saca con `HERRAMIENTAS.map(h => [h.nombre, h.familia])`; también lo
  expone `ver_taxonomia` y la sección «Taxonomía» de `leer_lineamientos`.

**Contrato de la confirmación** (`exigirConfirmacion`):

```json
{ "requiere_confirmacion": true,
  "mensaje": "Esto <qué>. Pedile confirmación explícita al operador y, si dice que sí, volvé a llamar con confirmado=true." }
```

**No está en el código:** que el **último mensaje del operador afirme**. `ejecutarHerramienta` no lee el historial;
la única guarda es `confirmado === true`, y lo pone el modelo. Lo que sí hay: `agentes/motor.ts` saca la familia
`destructiva` a los agentes de la liga, y el prompt de Mastropiero dice «solo con un sí explícito llamás con
confirmado=true». Si el port quiere la regla del último mensaje, es nueva.

**Frases exactas:**
- **Fragua** (`forjar_mejora`): «No toca lo que está andando; aplicarlo es decisión suya, desde La Fragua.» No hay
  herramienta del chat que aplique una forja.
- **Gmail:** `borrador_mail`: «Deja un BORRADOR en su Gmail (nunca lo envía: lo manda él).» `ordenar_mails`: «Nunca
  borra ni envía.» Sin el permiso nuevo (`gmail-orden.ts`): «Para archivar, etiquetar o marcar leído en tu Gmail hace
  falta volver a conectar Google (Ajustes → Google) y aceptar el permiso de organizar el correo. Nada se borra:
  archivar solo lo saca de la bandeja de entrada.» No existe una herramienta que envíe.
- **Monedero** (`asentar_en_monedero`): «Es un asiento del libro: la plata real no se mueve. Lo que sale de las arcas
  de un agente o arquetipo queda propuesto hasta su firma. Confirmá antes con él (monto, desde, hacia).» Al firmar
  con el freno de mano puesto (`tesoro.ts → firmar`): «La cuenta de destino tiene el freno de mano puesto.»
- **Drive** (`borrar_de_drive`): «Falta su ok: decile qué archivo es (nombre y link) y preguntale si lo mandás a la
  papelera. Con su sí, llamá de nuevo con confirmado=true.»
- **Calendario** (`crear_evento_calendario`): «Antes de agendar, confirmá con él: <resumen>. Si dice que sí (o corrige
  algo), volvé a llamar con confirmado=true.»

Un resultado con la clave `error` se registra como fallo (`fallos.ts → registrarFallo`) y viaja con su bloque `fallo`.

---

## 3. Escriba y guardia de horas

**Escriba** (`src/memoria.ts → escribaDeMemoria`, prompt `ESCRIBA`):
- Se salta textos de menos de 12 caracteres. Le pasa al modelo lo que ya sabe (`memoriaParaPrompt(db, 40)`) para no
  repetir.
- Devuelve `{recuerdos[0..3], inventario[0..2], side_quests[0..2], montos[0..3]}`. El código corta en 3, 2, 2 y 3.
- Cada recuerdo: una oración en tercera persona. `tipo ∈ hecho | meta | preferencia | sueño | vision | correccion`;
  `horizonte ∈ castillo | campamento | trinchera`, solo para metas, visión y sueños.
- Destino: los recuerdos van a `recordar(… creadaPor: 'escriba')` y entran sin revisar, salvo que el tipo esté en
  «auto». El inventario entra como `sugerido`. Las side quests quedan activas. Los montos van a
  `sugerirMovimiento`, que espera en la bandeja.

Ejemplo de salida del modelo:

```json
{ "recuerdos": [{ "texto": "Quiere cerrar el piloto del barrio antes de fin de mes.", "tipo": "meta", "horizonte": "campamento" }],
  "inventario": [], "side_quests": [{ "titulo": "Comprarle pilas a Ana", "detalle": "", "disparador": { "lugar": null, "zona": null, "actividad": "salir a caminar", "cuando": null } }],
  "montos": [{ "monto": -40, "descripcion": "súper", "moneda": "EUR", "fecha": null, "dicho": "gasté 40 en el súper" }] }
```

**Qué cuenta como su voz:**
- Los mensajes `rol = 'operador'` de conversaciones con Mastropiero. En `fuentesParaAprender`, además, más de 40
  caracteres.
- Las piezas de nivel `propia` y tipo `materia` de más de 200 caracteres.
- En un chat o una grabación con voces marcadas, solo sus líneas (`soloSuVoz`, por `nombresDelOperador`: su nombre de
  jugador, el de su entidad y sus alias).
- Una transcripción sin marcas va con el aviso `GRABACION`: ante la duda, lista vacía; sin side quests ni montos.
- En las notas de voz con otras voces, al escriba llega solo `voces.suyo` (`telegram.ts → guardarNotaDeVoz`,
  `paraEscriba`).

**Guardia de horas** (`src/chat/guardia-horas.ts`). **Lo que la pregunta da por hecho y no es así:** la guardia no
niega anotar nada. Revisa **la respuesta de Mastropiero** después de cada turno (`chat/index.ts`, al final de
`enviar`). Si encuentra algo, deja un aviso en la charla (`registrarEvento`) y un fallo `chat:guardia-horas`.
- **Palabras** (`REUNION`): reunión(es), cita, llamada, videollamada, meet/meeting, entrevista, turno con, turno del,
  turno médico, evento, charla con, call.
- **Formas de hora** (`HORA`): «a/de/desde/hasta/para las 15», «a las 15:30» o «15.30»; «15:30» suelto; «15 h» y
  «15 hs». Descarta hora > 23 o minuto > 59.
- **Formas de fecha** (`FECHA`): «9/11»; «lunes 9» (también lun, mar, mié, jue, vie, sáb, dom); «9 de noviembre».
- **`verificarHoras`** (hora sin fecha): si hoy no hay un evento o un bloque fijo que empiece a esa hora, avisa
  «Ojo con la hora: hoy, <día>, no hay ninguna reunión a esa hora…». Si la encuentra en la semana de antes o la de
  después, dice cuál y de qué día.
- **`verificarHorasConFecha`** (hora con fecha): si el calendario de ese día no la tiene, avisa «Ojo con la hora: el
  <día> no hay nada a las HH:MM en tu calendario… no lo tomes como una cita.»

La única regla que sí cambia lo anotado es `misiones.ts → sinHoraEnTitulo`: saca la hora del título de una misión y
la deja en el detalle como «Hora mencionada: HH:MM (no es una cita…)».

---

## 4. Quántomos y herencia del voto

**Dónde:** `src/quantomos.ts`. Etapas: `proto | sellado | propuesta | superado | descartado`.

| paso | función | qué hace |
|---|---|---|
| proto → sellado | `sellar(id, peso)` | peso 1–12 (`validarPeso`). Desde proto anota `decisiones(quantomo, aceptada)`. Un sellado se puede re-pesar. |
| proto → descartado | `descartar(id)` | desde proto anota `rechazada` |
| → propuesta | `pedirMejora(id, instruccion)` publica una tarea `mejora-quantomo` a un generativo; `registrarPropuesta` crea el hijo | No se mejora un `superado` ni un `descartado`. |
| propuesta → sellado | `aceptarPropuesta(id, peso?)` (también vía `sellar` sobre una propuesta) | el hijo queda `sellado` y el padre `superado` |

**Lo que copia el hijo** (`registrarPropuesta`):
- Del padre: `titulo`, `piezaId` y `universo`.
- Nuevos: `version = padre.version + 1`, `padreId = padre.id`, `procedencia = "mejora de <agente>"`, `tareaId` y
  `etapa = propuesta`.
- Lo que **no se pisa**: el padre no se edita. Solo cambia su etapa a `superado` (con `actualizado_en`) y su texto
  queda. `linaje(id)` recorre la cadena por `padre_id`, hasta 50.

**Herencia del voto, en dos lugares:**
1. **Quántomo:** si al aceptar la propuesta no se da peso, el hijo toma `padre.peso` (`aceptarPropuesta`:
   `const p = peso ?? padre?.peso`).
2. **Criba del corpus** (`src/criba.ts → cribar`): votar una pieza de nivel `investigacion` le pasa el mismo peso a
   sus hermanas sin peso (misma `fuente` y mismo `titulo`, lo que el sistema regenera). `ELEGIBLE_CRIBA` no vuelve a
   preguntar por una familia ya votada, y `pesoDeFamilia` da el peso de la última votada. La escala es 1–12 y 0 es
   descartar. Cada voto queda en la tabla `criba`, y `deshacerUltima` lo revierte.

---

## 5. Misiones y runs

**La única principal** (`src/misiones.ts → fijarPrincipal`, `principalDe`):
- Hay una vigente por personaje (`nivel = principal`, `estado = activa`, la de id más alto).
- La del **jugador** solo la fija el operador. Si la propone otro (`por ≠ operador`) entra como `sugerida`. Fijar una
  nueva descarta la vigente con `feedback = 'reemplazada'`.
- La de un **agente** se fija al nacer y no cambia: «La misión principal de un agente es la razón por la que nació: no
  cambia».
- `asegurarPrincipal` le da una a Mastropiero y a cada agente si falta.

**El lunes** (rutina `semana`, lunes 08:00, `rutinas.ts → ACCIONES.semana`):
1. Si la semana ya tiene primarias activas o sugeridas, no hace nada.
2. Si no, llama a `proponerPrimarias(db, semana)`.
3. «Lo marcado» que usa son las primarias de la semana anterior no sugeridas ni descartadas, con
   `[estado, progreso %, bandas hechas]` (`conAvance`). Usa además la principal, la memoria (60), la charla de las
   últimas 72 h, los proyectos y la plata.
4. Cupo: el ajuste `primarias_semana`, 6 por defecto, menos las ya aceptadas.
5. Borra las sugeridas anteriores de esa semana y crea las nuevas como `sugerida`, con `padreId = principal`.
6. El mensaje: «Arranca la semana. Te propongo N primarias: …».

**Disparador de una side quest** (`type Disparador = {lugar, zona, actividad, cuando}`):
- `sideQuestsRelevantes(db, contexto)` compara cada valor del disparador, normalizado y con sus palabras de 5 o más
  letras, contra un texto.
- Ese texto es el **mensaje del chat** (`misionesParaPrompt`) o el **título y lugar de los eventos del día**
  (`jornada`, `parte-manana.ts`).
- **No está en el código:** compararlo contra la ubicación GPS o el recorrido.

**`acomodar` no existe en las runs.** La única función con ese nombre es el layout del grafo
(`src/grafo/layout.ts`). Lo que pone las bandas alrededor del calendario es `misiones.ts`:
- `eventosOcupados(eventos, fecha)`: un evento **con hora** ocupa `[inicio, max(inicio + 5 min, fin)]`. Un evento
  **de día entero** se descarta: no ocupa nada.
- Se suman los **bloques fijos** (`bloquesDelDia`, el horario de trabajo).
- `programar(…)` avanza un cursor y, si la banda choca con algo ocupado, salta al fin de lo ocupado
  (`saltarOcupado`).
- Un evento **repetido** se expande antes, en instancias del día: en el ICS, `calendario.ts → repiteEn` (RRULE con
  FREQ, INTERVAL, UNTIL y EXDATE); en Google Calendar, ya viene expandido. Cada instancia cuenta como un evento con
  hora.

---

## 6. Liga

**Clases** (`src/clases.ts → CLASES`, cada una con `validar(salida)`; si devuelve texto, es fallo):

| clase | salida JSON | falla si | cita obligatoria |
|---|---|---|---|
| generativo | `{"texto": string}` | falta "texto" | no |
| ejecutivo | `{"efecto": string, "ok": boolean}` | falta "efecto" u "ok" | no |
| gerente | `{"decision": string}` | falta "decision" | no |
| buscador | `{"respuesta": string, "citas": number[]}` | falta respuesta, o «sin citas: un buscador no responde sin fuente» | **sí** (lista no vacía de enteros) |
| crawler | `{"items": [{"titulo","contenido","url"}]}` | items vacíos o sin url o contenido | la url, sí |
| vectorizador | `{"embedding": number[]}` | embedding vacío | no |
| clasificador | `{"etiquetas": string[]}` | sin etiquetas | no |
| extractor | `{"datos": object, "quantomos": string[]}` | falta "datos" (objeto no vacío) | no |
| auditor | `{"veredicto": "ok" \| "alerta", "hallazgos": string[]}` | veredicto inválido | no |

**XP y niveles** (`src/xp.ts`):
- 6 niveles. Para llegar al nivel n hace falta `50·(n−1)²` XP: 0, 50, 200, 450, 800 y 1250.
- `XP_POR_EXITO = 10`; `XP_POR_ASIGNACION = 2`, para el gerente que asigna.
- El nombre se gana en el nivel 3 (`NIVEL_BAUTISMO`).
- Cada nivel abre una capa (`CAPAS`), con cuántas piezas puede leer: Tarea 3, Memoria 3, Proyecto 6, Especialidad 6,
  Corpus 12, Liga 12.

**Prueba, banca, vacante, tope y lápida** (`src/roster.ts`, `src/mastropiero.ts`):
- **Prueba:** 3 éxitos y entra (`PRUEBA_EXITOS`); 3 fallos y se retira sin haber jugado (`PRUEBA_FALLOS`).
- **Banca:** un activo con 3 fallos seguidos (`RACHA_BANCA`). Al ir a la banca suelta sus tareas.
- **Vacante:** si una tarea no tiene quién, `repartir` forja un recluta de esa clase. Excepción: «tarea N espera un
  Ejecutivo/Gerente: no se recluta solo».
- **Tope:** `nan.ts → topeAlcanzado`. Si hay `tokens_dia_max` y lo que corre solo lo pasó, la liga reparte pero no
  corre, y nadie falla ni pierde racha. Sin ese ajuste no hay tope.
- **Lápida a los 7 días** (`purgar`, `DIAS_SIN_CORRER = 7`): cuentan los días **de liga**, es decir días con ticks,
  no los del calendario. El agente pasa a `lapidas` y no vuelve. Excepciones:
  - el último listo de su clase («nunca una clase sin nadie»);
  - los de una familia, Los Logos (`agente_rubros`);
  - los titulares de un arquetipo (`oficios.ts → esTitular`).

---

## 7. Captura y Puerta

**Captura** (`src/captura.ts`): una sola llamada al modelo (`clasificar`, con visión si hay foto). Devuelve:

```json
{ "tipo": "comida", "confianza": 0.9, "fecha": null, "hora": "13:30",
  "titulo": "Almuerzo: milanesa con ensalada", "descripcion": "…", "datos": { "kcal": 650, "proteina": 38 } }
```

- `tipo ∈ comida | ejercicio | sueno | medida | gasto | ingreso | aprendizaje | manuscrito | otro`. «Página» es
  `manuscrito`.
- Se registra solo si `tipo ≠ otro` y `confianza ≥ umbralCaptura(db)` (`sombra.ts`):
  - 0,7 por defecto;
  - 0,85 si viene errando (n ≥ 20 y acierto < 0,8);
  - 0,6 si acierta casi siempre (n ≥ 30 y cota ≥ 0,9);
  - en modo manual o sombra, nunca solo.
- `registrarCaptura` → `registrarCapturaSola`:
  - comida, ejercicio, sueño y medida van a `salud` (sueño necesita horas o calidad; medida, peso, grasa o cintura);
  - gasto e ingreso van a `movimientos` (el gasto con monto negativo, sin repetir mismo día, monto y descripción);
  - aprendizaje va a `practicas`;
  - cada registro anota `decisiones(captura, auto)` con su `deshacer`.
- **Deshacer:** `deshacerCaptura(tabla, id)` borra la fila de `salud`, `movimientos` o `practicas` y anota
  `deshecha`. Es el botón «↩ Deshacer» de Telegram (`x:<tabla>:<id>`).
- **«Responder corrige»** (`telegram.ts → corregirCaptura`): responder citando el registro lo borra (`editada`) y
  vuelve a clasificar con «<texto original>\nCorrección del jugador (manda sobre lo anterior): <lo que dijo>» y la
  foto, con umbral 0,4. Si no entiende: «Lo borré, pero no entendí la corrección.» **Solo en Telegram:** en WhatsApp,
  una respuesta llega como contexto de texto (`whatsapp.ts → contextoDe`), no como `reply_to_message`.

**Ruteo de la Puerta** (`src/telegram.ts → procesarActualizacion`). WhatsApp pasa cada mensaje a la forma de Telegram
(`whatsapp.ts → aTelegram`): text → text, audio → voice, image → photo, document, video, location, contacts → texto,
interactive → botón. Después va por el mismo camino, en este orden:

1. **Botón** → `boton`.
2. **Ubicación** → `recorrido.ts → guardarPuntos` y `ubicacion.ts`. La ubicación en vivo entra en silencio.
3. **Respuestas** (solo Telegram):
   - a un registro de captura: lo corrige;
   - a un ítem del feed, o un número del 1 al 6 dentro de los 10 minutos: lo puntúa;
   - a una pregunta que mandó: la contesta.
4. **Práctica de idioma abierta**: el audio o texto es la respuesta.
5. **Después de `/sueno`, o un texto que parece sueño** (`PARECE_SUENO`) → Sueños.
6. **Hojas de cuaderno**: `/cuaderno`, foto con «hoja/cuaderno/huion/apuntes», o foto `manuscrito` con confianza
   ≥ 0,6 → Tandas (`hojaDeCuaderno`).
7. **Comandos `/…`**.
8. **Video** → la cola de video.
9. **Documento** → Cargas (`subir`); un CSV que no reconoce se lee como extracto del banco.
10. **Audio**:
    1. `audios-entrantes` lo registra.
    2. Se transcribe por tramos.
    3. Si parece sueño, va a Sueños.
    4. Si es largo (90 s o más, o 900 caracteres o más), se guarda como pieza `voz` y se separan las voces.
    5. Si parece registro (`PARECE_REGISTRO`), va a la captura.
    6. Si no, va al chat.
11. **Foto**:
    1. Primero la captura.
    2. Si no es registro, se lee entera y queda como pieza (`guardarLectura`).
    3. Va a Drive y después al chat.
12. **Texto que parece registro** (sin link) → captura.
13. **Texto con link** → `guardarLinkTelegram`: queda como pieza en Markdown, y Maps como lugar. Después va al chat.
14. **Cualquier otro texto** → chat (`conversar`).

---

## 8. Criba del 72 y La Mano

**Criba del 72** (`src/criba72.ts`):
- **No hay contenido fijo.** El propio archivo lo dice: «Nada de esto está en el código: las cribas son datos suyos».
- Las cribas se importan (`importarCribas`, el formato de su artefacto «Criba Polar») o las arma Mastropiero
  (`armarCriba`, `SISTEMA_ARMAR`). Viven en la tabla `cribas72`.
- La estructura sí es fija: `N = 72` = 6 ejes × 6 pares × 2 polos, mezclados (`mezclar`). `validar` la exige.
- **Escala del voto: 1 a 6**, sin punto medio y con un ancla en cada punta (`a1`, `a6`). No es 1–12: esa es la criba
  del corpus.
- **Lectura** (`metricas`, `PROTOCOLO`):
  - `delta = A − B`; `carga = A + B` (2 a 12).
  - Clase de cada par: **partido** si `|delta| ≥ 3`; **tensión** si los dos ≥ 5; **fría** si los dos ≤ 3;
    **templado** el resto.
  - Protocolo: 1) forma (distribución, media, % en 5–6 y en 1–2); 2) extremos; 3) pares; 4) ejes; 5) hasta 3
    hipótesis, cada una citando los ítems por número; 6) una sola pregunta. «No diagnostiques.»
- `leerConMastropiero` devuelve `{lectura, aprendizajes[≤3], pregunta, siguiente: {tema, para}}`. La lectura queda en
  la sesión, lo aprendido en la memoria y la pregunta en su cola.

**La Mano** (`src/mano.ts`). El archivo `criba72.ts` dice que la Criba del 72 «reemplaza a La Mano», pero La Mano
sigue en el código.
- **Cartas:** quántomos `proto` o `sellado` (`robar`, `robarMano`), en un orden fijo por día. Gestos:
  `peso` (1–12), `descartar` o `choca`. `jugar` contesta sin modelo.
- **Puente** (`buscarPuente`): algo pesado ≥ 8, parecido ≥ el umbral (arranca en 0,80, entre 0,70 y 0,95,
  recalibrado para que salga una sorpresa cada 6 a 10 cartas), que viene de **otra fuente** y nunca apareció junto a
  la carta. Texto: «Se parecen N % y nunca aparecieron juntos: uno viene de X, el otro de Y.»
- **Choque:**
  - Si él marca `choca`, `chocaCon` muestra lo pesado ≥ 8 más cercano.
  - Si pesa una carta cerca de algo pesado ≥ 9 (parecido ≥ 0,7, o ≥ 0,6 en la ascensión «choquesLejos»), un modelo
    en la nube decide si refuerza o contradice (`revisarChoque`, `SISTEMA_CHOQUE`).
  - La contradicción se responde `actualizo` (sella la nueva y baja la vieja a peso ≤ 3), `sostengo` (descarta la
    nueva si era proto) o `pruebo` (una side quest de una semana).
- **Combo:** 3 o más cartas pesadas en las últimas 2 horas, parecidas entre sí (≥ 0,7) y de al menos 2 fuentes. La
  hipótesis se arma en la nube.
- **Qué se guarda de una partida:**
  - `mano_jugadas`: `quantomo_id, gesto, peso, porque, etapa_antes, peso_antes, pesquisa_id, prediccion, resultado,
    en`.
  - `mano_eventos`: las sorpresas.
  - Si el peso es ≥ 9, una tarjeta de repaso (mazo `mano`).
  - `deshacerJugada` revierte la última.

---

## 9. Biblioteca (explorador, búsqueda y cuadernos)

**Explorador** (`src/explorar/`):
- Cada canal tiene cadenas de backends que se prueban en orden. Si uno está bloqueado, limitado o roto, va el
  siguiente. Si lo pedido no existe o está mal armado (`CORTAN = NO_ENCONTRADO, ENTRADA_MALA, NO_SE_PUEDE`), corta.

| fuente | buscar | leer | listar |
|---|---|---|---|
| web (`canales.ts → canalWeb`) | buscadores (Brave, Tavily, Exa sin clave, Wikipedia; `web.ts → buscarWeb`) | lector propio → Firecrawl → Jina → Exa | — |
| Reddit (`reddit.ts`) | Exa → RSS de búsqueda → buscadores con `site:reddit.com` | RSS del hilo → Exa → Jina → lector | subreddit por RSS (hot, top, new) |
| YouTube (`youtube.ts`) | InnerTube → buscadores con `site:youtube.com` | título, canal, descripción y transcripción (`lector/youtube.ts`) → lector | videos del canal |
| GitHub (`github.ts`) | API pública sin token (repos; con `issues:`, issues y PRs) | repo con README, o issue/PR con comentarios → lector | repos de alguien, issues abiertos |
| X (`redes.ts`) | Exa con `site:` → buscadores | el tweet por oEmbed | — |
| LinkedIn | Exa (`category:people` y `category:company`) → buscadores | Exa o Jina | — |
| Instagram, Facebook | Exa con `site:` → buscadores | Exa y la vista previa pública | — |

- **Qué se guarda:**
  - `explorar_cache`: 30 minutos por pedido.
  - La salud de cada backend: último ok, último error y hasta cuándo no pedirle.
  - Al corpus va solo lo que se guarda: un link que él manda, `guardar_link` o `procesarLink`. Queda como pieza en
    Markdown, una por URL (`origen_id = url:<normalizada>`). `leer_pagina` primero mira si esa URL ya está guardada.

**Búsqueda híbrida** (`src/semantica.ts → buscarHibrido`):
- Une la lista por palabras (FTS5, `buscar`) con la de sentido (`cercanas`, embeddings, `sim > 0,25`, de a
  `limite × 2` cada una) por **Reciprocal Rank Fusion**: `score = Σ 1 / (60 + puesto)`.
- Lo de nivel `generada` va al final. Si lo encontró por un pasaje, trae su `fragmento`.
- Sin red, queda solo lo de palabras.

**Cuaderno** (`src/cuadernos.ts → preguntar`, `SISTEMA_PREGUNTA`):
- No hay una frase fija. La regla del prompt es literal: «Si los fragmentos no alcanzan para responder, decilo claro y
  decí qué faltaría; no completes con lo que sabés vos.»
- Cada afirmación va con su cita: `[2]` o `[1][4]`.
- La virtud «Si no está en las fuentes, lo dice» está escrita en `esqueleto.ts`.

---

## 10. Páginas y taxonomía

**`construir`** (`src/paginas.ts → construirPagina`, `SISTEMA`):
- Escribe `{descripcion, secciones[3..10]: {id, titulo, cuerpo, origen}}` con los datos reales de la celda:
  - **arquetipo:** sus órganos, sus agentes y su monedero;
  - **dominio:** su nivel en la Academia, el material, las clases y las piezas.
- **Prohibido:** inventar datos, cifras, nombres o hechos (lo que falta va marcado «(pendiente)») y **ponerle nombre
  al mundo**.
- Las secciones con `origen = operador` las escribió él: se copian igual. Si el modelo se olvida de una, vuelve sola.
- Mantiene los `id` de las secciones que siguen.

**`nombrar`** (`nombrarPagina`):
- Cambia solo `nombre`.
- Rechaza un nombre ya usado por otro arquetipo y un nombre que es el oficio de una celda (Fragua #260).
- **Un segundo `construir` conserva el nombre**: la página se rearma con `...p`, el prompt dice «Su nombre (lo puso
  él): X» y la salida del modelo no tiene campo de nombre.

**Taxonomía** (`src/taxonomia.ts`): un solo registro, `taxonomia()`, con 69 tipos en 7 familias (archivo, mundo,
actores, trabajo, vida, salidas, criterios).
- **Qué obliga a registrar** (`test/taxonomia.test.ts`, «ninguna enumeración de tipos queda afuera del registro»):
  toda `export const` de `src/` cuyo nombre empiece con TIPOS, ESTADOS, NIVELES, CLASES, ROLES, ELEMENTOS, VINCULOS,
  ETAPAS, CATEGORIAS, CAPAS, FINALES, HORIZONTES, CALIDADES, FUENTES, MODOS, PLATAFORMAS, METRICAS, CANALES, DESTINOS
  o ESCALAS, y cuyo valor sea una lista o un objeto.
- Esas constantes tienen que estar importadas en `taxonomia.ts` o figurar en `NO_SON_TAXONOMIA` con su motivo.
- La auditoría (`auditar`) marca valores usados no declarados, números fuera de rango, columnas faltantes, listas
  distintas para lo mismo, tipos sin herramientas y herramientas inexistentes.

**La máquina** (espacio `maquina` en `web/js/90-arranque.js`): Estado (`vigia`), Matriz 72 (`matriz`), Arquetipos
(`arquetipos`; cada arquetipo con las pestañas Página y Run), La Fragua (`fragua`), Revisión (`revision`) y Taxonomía
(`taxonomia`).
- La vista Taxonomía lista familia → tipos → valores, con buscador, el estado de cada tipo y el botón «Auditar la
  base».

---

## 11. Fragua, gemelo, soñador y autocrítico

**Fragua** (`src/fragua.ts`):
- **Motores:** la cadena `codigo` de `nan.ts`, que se prueba en orden si uno falla: `deepseek-v4-flash` →
  `mimo-v2.6-flash` → `deepseek-v4-pro` → `qwen3.8-flash`. El motor que contestó cada paso queda en el resumen de la
  forja.
- Los pasos son: elegir archivos (`SISTEMA_ARCHIVOS`, `{"archivos": [string]}`, hasta 6), el plan, el parche y hasta
  dos vueltas de corrección (`SISTEMA_CORRECCION`).
- **Plan** (`SISTEMA_PLAN`):

  ```json
  { "archivos": ["src/x.ts", "test/x.test.ts"], "cambio": "una oración", "verificacion": "typecheck y el test «…»" }
  ```

- **Parche** (`SISTEMA_CAMBIOS`):

  ```json
  { "resumen": "2-4 oraciones",
    "cambios": [{ "archivo": "src/x.ts", "buscar": "tramo EXACTO y ÚNICO, 2 a 15 líneas", "reemplazar": "…" }] }
  ```

  - `buscar` vacío crea el archivo.
  - Si toca `src/`, tiene que traer su test: «sin test no se acepta».
- Se aplica en una copia aparte: en la compu, un worktree en `fragua/<n>`; en la nube, una copia y un pull request. Se
  mergea **solo con su ok desde la pantalla**.
- **Qué texto del commit cierra la propuesta** (`src/fragua-commits.ts`):
  - Regex `LISTA`: «Fragua #N», «fragua-N», «Fragua:N», listas como «Fragua #190, #202 y #201», o un título que
    empieza con «#N».
  - **Ojo:** también matchea «Fragua N» sin `#`.
  - No cierra «Fragua #N aplicada»: es el merge de una forja, y N es la forja.

**Gemelo** (`src/gemelo.ts`): no se arma de un corpus. Cada mañana predice el día con probabilidades usando:
- la agenda y el horario fijo;
- las runs de hoy, las primarias y las side quests;
- ayer, su cierre y la racha de runs;
- cómo rinde según sus runs y lo que vio el Directo;
- lo que compartió de su bitácora;
- su puntería anterior;
- la memoria (`memoriaParaPrompt(db, 60)`).

A la noche se califica: lo verificable se califica solo, lo demás lo juzga el modelo, y lo dudoso lo marca él. La
métrica es Brier («Te conozco X %»). Lo que falla vuelve a la memoria.

**Soñador** (`src/sonador.ts`):
- **Sin un sí no hace nada que quede**: nunca sella, nunca borra y nunca escribe en el corpus. Todo lo que produce es
  una propuesta en la bandeja (tipo `sueno`).
- Sus propuestas: podar proto sin pieza viva, juntar proto repetidos y tender puentes entre zonas.
- Un puente sin dos citas reales, una de cada lado, se descarta solo y no llega a la bandeja. No vuelve a tender un
  puente entre zonas que él descartó.

**Autocrítico** (`src/autocritica.ts`):
- Mira errores del servidor, rutas inexistentes, rutinas y forjas que fallaron, tandas sin procesar y sus quejas.
- Propone hasta 3 arreglos como propuestas de La Fragua. No toca código.
- **Prueba:** a **todas** les pide «concreto y chico… con su test». La exigencia dura está en La Fragua, que no acepta
  un cambio en `src/` sin test. **No hay** un tipo de propuesta que exija prueba y otro que no.
- `esErrorDeCodigo` filtra qué errores valen: TypeError, ReferenceError, RangeError, SyntaxError, «cannot read», «is
  not a function», SQLITE, «no such table/column», «ruta desconocida».

---

## 12. El mismo dato en Hoy

**`GET /api/hoy`** (`src/servidor-app.ts`). Campos que Hoy usa de cada cosa:

- **run:** `{id, fecha, inicio, fin, estado: propuesta|en_curso|cerrada|descartada, fijos[{inicio,fin,titulo}],
  resumen, reporte, comentario, modelo, misiones: Mision[]}` (`type Run` en `misiones.ts`, más `misionesDeRun`).
  `actual` es el id de la banda en curso.
- **primarias:** `Mision & { avance: { progreso, bandas: {hechas, parciales, no, total}, minutos, auto, deQue } }`
  (`conAvance`). Son las de la semana con estado activa, hecha, parcial o sugerida.
- **principal:** `Mision` o null.
- **terciarias** (side quests): `Mision[]` abiertas. Lo que importa: `titulo, detalle, disparador, vence, estado`.
- **seguimientos** («lo que deben»): misiones asignadas por el jugador a otro personaje, activas y vencidas, más
  `quien` (el nombre).
- **reporte:** el último, `{id, tipo: hora|run|semana|informe, personaje, desde, hasta, runId, texto, metricas,
  piezaId, creadoEn}`.
- **plata del mes:** no viene en `/api/hoy`. Viene en `GET /api/hoy/hud` → `plata: { resumen: resumenMes(),
  ritmo: ritmoMeta() }`:
  - `resumen = {mes, ingresos, gastos, neto, porCategoria, meta, avanceMeta, movimientos}`;
  - `ritmo = {meta, entro, falta, diasQuedan, porDia}`, o null sin meta.

`Mision`, entera:

```json
{ "id": 812, "personaje": "jugador", "asignadaPor": "mastropiero", "nivel": "primaria", "padreId": 3,
  "titulo": "Cerrar el piloto del barrio", "detalle": "…", "categoria": "trabajo", "entidadId": 55,
  "estado": "activa", "progreso": 40, "feedback": null, "armado": null, "semana": "2026-W48",
  "runId": null, "inicio": null, "fin": null, "minutos": null, "fijada": false, "con": null, "gasto": null,
  "disparador": null, "vence": null, "orden": 0, "creadaPor": "mastropiero", "creadaEn": 1795400000000, "cerradaEn": null,
  "avance": { "progreso": 40, "bandas": { "hechas": 2, "parciales": 1, "no": 0, "total": 3 }, "minutos": 75, "auto": true, "deQue": "2 bandas hechas" } }
```

**JSON mínimo de una fila de la bandeja.** La pantalla lo resuelve con `POST /api/bandeja/:tipo/:id {accion}`:

```json
{ "tipo": "recuerdo", "id": 431, "texto": "Quiere cerrar el piloto antes de fin de mes.", "sub": "2026-11-23",
  "acciones": [["aceptar", "✓ Es así"], ["descartar", "✕ No"]] }
```

`tipo` y `acciones` vienen del grupo; `id`, `texto` y `sub`, del ítem. El id del Directo es un string
`"<sesión>:<propuesta>"` y el de los demás, un número.

**Con esto se puede afirmar que la pantalla Rust abre el mismo dato** si:
1. Lee `/api/hoy` (run, primarias, principal, terciarias, seguimientos, reporte) y `/api/hoy/hud` (plata, salud,
   agenda), o las mismas funciones sobre la misma base.
2. Para la bandeja respeta tres reglas de `bandeja()`: el orden `peso × min(n, 10)`, que `total` cuente solo
   `peso ≥ 0,5` y que el id del Directo sea compuesto.
3. Arma la semana con `semanaDe()` (ISO, `AAAA-Www`, por ejemplo `2026-W48`) y el día con `fechaLocal()` en la zona
   del operador (`src/zona.ts`: `MASTRO_ZONA`, si no el ajuste `zona`, y si no Europe/Madrid).
