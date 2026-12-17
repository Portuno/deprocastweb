# Un agente que maneja su información en Deprocast

Un agente de afuera (un bot, un asistente con herramientas) puede usar una cuenta de Deprocast como su memoria de largo plazo: leer lo que hay, cargar documentos y notas, y hablarle a Mastropiero para que cree misiones, entidades o recuerdos.

Lo más limpio es darle **su propia cuenta**: el dueño lo invita desde *Usuarios*, el agente (o quien lo configura) crea la cuenta, y adentro de esa cuenta se crea la app en *Apps conectadas* con los permisos que necesite. Así su base, su memoria y sus agentes quedan separados de los del dueño.

Para los agentes del propio dueño (los personajes de Ludus) hay un atajo: **cuentas de Bot** con alta automática. Ver [Cuentas de Bot](#cuentas-de-bot).

## La base

- **Cuenta del dueño:** `https://<servidor>`
- **Cuenta de un usuario:** `https://<servidor>/u/<id>` (el *Apps conectadas* de esa cuenta muestra la dirección exacta)

Todo pedido lleva `Authorization: Bearer dpc_…`. El token se ve una sola vez al crear la app; se guarda como secreto del agente y se puede revocar.

## Permisos

| Permiso | Qué deja hacer |
| --- | --- |
| `leer` | La puerta MCP (`POST <base>/mcp`): buscar en el corpus, leer piezas, entidades, el grafo, el día, el informe y explorar internet. Solo lectura. |
| `cargar` | `POST <base>/api/apps/cargar`: documentos y notas al corpus. |
| `mensaje` | `POST <base>/api/apps/mensaje`: hablarle a Mastropiero. |
| `memoria` | Por la puerta MCP (`POST <base>/mcp`): `leer_memoria` (hechos, metas, preferencias, sueños y visión del dueño de la cuenta, filtrables por tipo u horizonte) y `ver_personaje` (su ficha: historia, inventario y misiones; «jugador» por defecto). Solo lectura y sin gastar tokens. |
| `encargos` | La app es un artefacto: `GET/POST <base>/api/apps/encargos`, las órdenes que Mastropiero le deja desde el chat. Ver [encargos.md](encargos.md). |
| `cuentas` | Solo en la cuenta del dueño: `GET/POST <servidor>/api/apps/cuentas`, alta y topes de cuentas de Bot. Ver abajo. |

`leer` y `memoria` abren la misma puerta MCP, cada uno con su lista: una app ve y llama solo las herramientas de sus permisos. Con los dos, ve las dos listas.

## Cuentas de Bot

Con una app **del dueño** que tenga el permiso `cuentas`, un programa (Ludus, por ejemplo) le da a cada agente su propia cuenta, sin invitación ni contraseña:

```http
POST https://<servidor>/api/apps/cuentas
Authorization: Bearer dpc_…            (la app del dueño, con «cuentas»)
{ "ref": "joaquin_galturn", "nombre": "Joaquín", "tope_dia": 200000, "permisos": ["leer", "cargar", "mensaje", "memoria"] }
```

Vuelve `{cuenta, base, token, permisos, creada}`:

- `base` es `https://<servidor>/u/<id>` y `token` es un `dpc_…` de una app nueva **en la cuenta del Bot**. Con eso el Bot usa todo lo de arriba (`/mcp`, `cargar`, `mensaje`).
- La `ref` es única: pedirla otra vez no duplica la cuenta, le actualiza el nombre (y el tope, si viene) y **rota el token**: el anterior deja de valer.
- `permisos` es opcional (por defecto `leer`, `cargar`, `mensaje`, `memoria`; también puede ir `eventos`). Un Bot nunca recibe `cuentas`.
- El tope es de tokens por día y cuenta todo lo que gasta en NaN (Mastropiero, sus agentes, sus rutinas). Por defecto 200.000. Al llegar, los pedidos al modelo de esa cuenta se cortan hasta el día siguiente.

Además:

- `GET /api/apps/cuentas`: las cuentas de Bot, con `estado`, `tope_dia`, `base`, `prendida` y `gasto: {tokens_hoy, creditos_hoy, creditos_mes}`.
- `POST /api/apps/cuentas/<id>` con `{ "tope_dia": 90000 }` o `{ "estado": "suspendido" | "activo" }`. Solo cuentas de Bot.

Desde la cuenta del Bot, `GET <base>/api/apps/yo` devuelve también `gasto: {tokens_hoy, tope_dia, restan, creditos_hoy, creditos_mes}`.

Las cuentas de Bot aparecen en *Usuarios* marcadas como Bot: el dueño las suspende, les cambia el tope o las borra igual que a las demás. No entran por `/entrar`.

## Leer su memoria

Para un agente con su propia cuenta (un personaje de Ludus, por ejemplo), su memoria es su perfil: lo que Mastropiero fue anotando de lo que cargó y de lo que le dijo. Con el permiso `memoria` lo lee al instante:

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "leer_memoria", "arguments": { "horizonte": "campamento" } } }
```

Vuelve en `result.content[0].text`, como JSON: `[{"id": 31, "fecha": "2026-12-13", "tipo": "preferencia", "horizonte": "campamento", "texto": "…"}]`. Sin argumentos, los vigentes (hasta 120), del más nuevo al más viejo.

## Cargar

Una carga, o hasta 50 en `{"items": [...]}`:

```json
{
  "id": "investigacion-competidores-2026-11-18",
  "titulo": "Competidores de X en Valencia",
  "contenido": "El cuerpo en Markdown.",
  "resumen": "Dos o tres líneas con lo esencial.",
  "proyecto": "X",
  "tipo": "investigacion",
  "nivel": "investigacion",
  "fuentes": ["https://…"],
  "fecha": "2026-11-18",
  "etiquetas": ["mercado"]
}
```

- **Obligatorios:** `titulo` y `contenido`.
- **`nivel`:** `fuente` (material primario tal cual), `investigacion` (síntesis con fuentes) o `generado` (escrito sin fuentes). Sin nivel, `generado`.
- **`proyecto`:** el nombre de una entidad que ya existe; se reconoce aunque venga mal escrito. Si no existe, la carga entra igual, sin proyecto, y vuelve un aviso.
- **`id`:** opcional pero recomendado. La misma carga reenviada con el mismo `id` no se duplica; si cambió el texto, corrige la pieza y guarda la versión anterior. Sin `id`, el mismo texto exacto no entra dos veces.

Respuesta (`201`):

```json
{ "piezaId": 812, "estado": "nueva", "proyecto": { "id": 14, "nombre": "X" }, "avisos": [] }
```

`estado` es `nueva`, `corregida` o `igual`. En lote vuelve `{"resultados": [...]}`, cada uno con su resultado o su `error`.

Lo cargado entra crudo: la liga lo procesa (entidades, etiquetas, vectores) y queda para buscar por palabras y por significado.

## Mensaje

```json
{ "texto": "Creá una misión secundaria: llamar a Ana el viernes 21/11 por el presupuesto.", "id": "msg-0042" }
```

Mastropiero lo recibe en la charla del día, como si lo escribiera el dueño de la cuenta, y contesta corto diciendo qué hizo.

| Código | Qué pasó |
| --- | --- |
| `200` | `{"estado": "listo", "respuesta": "…", "hechas": ["creó la misión …"], "error": null, "desde": 120, "ultimo": 125}` |
| `202` | `{"estado": "pensando", "desde": 120, …}`: tardó más de 90 segundos. Pedí lo que contestó con `GET <base>/api/apps/mensaje?desde=120` hasta que `pensando` sea `false`. |
| `409` | Está contestando otro mensaje: reintentá en unos segundos. |
| `200` con `"estado": "repetido"` | Ese `id` ya se mandó en los últimos 10 minutos. |

## Errores

- `401`: falta el token, no es válido o lo revocaron.
- `403`: el token no tiene ese permiso.
- `400`: el pedido está mal (el mensaje dice qué falta).
