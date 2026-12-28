/**
 * Los fallos, estructurados (Fragua #191): para que la máquina corrija sin que nadie tenga que interpretar prosa.
 * Cada fallo tiene un código cerrado y estable (el catálogo de abajo), dónde pasó, la entrada y la salida crudas (lo
 * justo), la causa probable, una acción sugerida, si se puede reintentar, si se recuperó solo, si es de un sitio ajeno
 * (un 409 de otra página no pesa como un error de Deprocast) y una huella (origen + código + dónde) que agrupa los
 * iguales: «esto falló 14 veces por la misma causa» en una línea.
 *
 * El texto para el humano es otro campo (el de siempre). registrarError() sigue andando: clasifica el texto y le pone
 * código y huella. Lo lento (rutas, pasos, bloqueos) mantiene su agrupado por texto, con sus milisegundos.
 */
import crypto from 'node:crypto'
import type { Db } from './db.ts'

export const CODIGOS = {
  tiempo_agotado: { que: 'Una llamada no contestó a tiempo.', accion: 'Reintentar; si se repite, ver si el servicio está caído o si el pedido es demasiado grande.', reintentable: true },
  sin_red: { que: 'No hubo conexión (DNS, reset, red caída).', accion: 'Esperar y reintentar; si sigue, revisar la salida a internet del servidor.', reintentable: true },
  limite: { que: 'El servicio pidió frenar (429, cupo, rate limit).', accion: 'Esperar lo que pide el servicio (retry-after) y bajar el ritmo.', reintentable: true },
  servidor_ajeno: { que: 'El otro servicio falló (5xx, bad gateway).', accion: 'Reintentar más tarde; no es un error de Deprocast.', reintentable: true },
  nombre_ocupado: { que: 'El nombre o la identidad ya existe en el servicio (409).', accion: 'Reusar la identidad guardada o probar con un sufijo aleatorio; no insistir con nombres parecidos.', reintentable: false },
  conflicto: { que: 'El servicio rechazó el pedido por un conflicto (409).', accion: 'Leer el estado actual antes de repetir el pedido.', reintentable: false },
  sin_permiso: { que: 'Falta permiso o la credencial no vale (401/403).', accion: 'Revisar la clave o el token en las variables del servicio.', reintentable: false },
  no_encontrado: { que: 'Lo pedido no existe (404, id que no está).', accion: 'Revisar el link o el id; no reintentar igual.', reintentable: false },
  entrada_mala: { que: 'El pedido vino mal armado (400, argumentos inválidos).', accion: 'Corregir los argumentos según el error y volver a pedir.', reintentable: false },
  rechazo_riesgo: { que: 'El proveedor del modelo rechazó el pedido por su contenido (riesgo alto).', accion: 'Recortar o partir la entrada y reintentar; si sigue, dejar esa parte.', reintentable: true },
  json_invalido: { que: 'El modelo (o un servicio) no devolvió el JSON pedido.', accion: 'Pedir de nuevo con el motivo; partir la entrada si es muy larga.', reintentable: true },
  bloqueado: { que: 'El sitio bloqueó la lectura (antibot, login, captcha).', accion: 'Probar otra vía (otro lector o buscador); sin cuenta no hay más.', reintentable: false },
  base_de_datos: { que: 'Falló una consulta a la base (SQLite: restricción, tabla, columna).', accion: 'Es un bug: mirar la consulta y la restricción que saltó.', reintentable: false },
  codigo: { que: 'Error de programación (undefined, no es una función, tipo).', accion: 'Es un bug: ir a la línea que lo tira.', reintentable: false },
  tope: { que: 'Se llegó al tope de tokens o de cupo propio.', accion: 'Esperar al día siguiente o subir el tope si hace falta.', reintentable: false },
  desconocido: { que: 'No se pudo clasificar.', accion: 'Leer el mensaje y sumar un código al catálogo si se repite.', reintentable: false },
} as const
export type CodigoFallo = keyof typeof CODIGOS

export type Fallo = {
  origen: string // herramienta:leer_pagina, modelo, explorar:reddit, takeout, telegram…
  mensaje: string // para el humano
  codigo?: CodigoFallo
  donde?: string | null // URL (sin query), archivo, tabla, pieza, modelo
  entrada?: string | null
  salida?: string | null
  causa?: string | null
  accion?: string | null
  reintentable?: boolean
  recuperado?: boolean
  ajeno?: boolean
}

/** El código de un error a partir de su texto (y de un estado HTTP, si lo hay). */
export function clasificar(texto: string, estado?: number | null): { codigo: CodigoFallo; ajeno: boolean } {
  const t = texto.toLowerCase()
  const s = estado ?? Number(/\b(?:http|estado|status|estadohttp)\D{0,3}([1-5]\d\d)\b/i.exec(texto)?.[1] ?? /\b(4\d\d|5\d\d)\b/.exec(texto)?.[1] ?? 0)
  if (/nombre_ocupado|ya existe|already exists|name (is )?taken/.test(t)) return { codigo: 'nombre_ocupado', ajeno: true }
  if (/timeout|tiempo agotado|aborted due to timeout|timed out|tardó demasiado/.test(t)) return { codigo: 'tiempo_agotado', ajeno: false }
  if (/fetch failed|econnreset|enotfound|econnrefused|sin conexi[oó]n|socket hang up|eai_again/.test(t)) return { codigo: 'sin_red', ajeno: false }
  if (s === 429 || /too many requests|rate limit|retry after|cupo|quota/.test(t)) return { codigo: 'limite', ajeno: true }
  if (/considered high risk|rechaz\S* (?:el pedido )?por riesgo alto/.test(t)) return { codigo: 'rechazo_riesgo', ajeno: true }
  if (/json v[aá]lido|json mal formado|no devolvi[oó] (el )?json|unexpected token|unexpected non-whitespace|not valid json/.test(t)) return { codigo: 'json_invalido', ajeno: false }
  if (/sqlite|unique constraint|no such (table|column)|foreign key/.test(t)) return { codigo: 'base_de_datos', ajeno: false }
  if (/cannot read|is not a function|is not defined|undefined|typeerror|referenceerror/.test(t)) return { codigo: 'codigo', ajeno: false }
  if (/tope (diario|de tokens)|tope alcanzado/.test(t)) return { codigo: 'tope', ajeno: false }
  if (/captcha|antibot|confirm[aá] que no sos un bot|not a bot|login required|inicia sesi[oó]n/.test(t)) return { codigo: 'bloqueado', ajeno: true }
  if (s === 409 || /\bconflict\b/.test(t)) return { codigo: 'conflicto', ajeno: true }
  if (s === 401 || s === 403 || /unauthorized|forbidden|sin permiso|no tiene acceso|invalid (api )?key/.test(t)) return { codigo: 'sin_permiso', ajeno: true }
  if (s === 404 || /not found|no existe|no encontr[eé]/.test(t)) return { codigo: 'no_encontrado', ajeno: s === 404 }
  if (s === 400 || /argumentos|bad request|inv[aá]lid|inappropriate value|structure was opened but not closed|group open at position|unclosed group/.test(t)) return { codigo: 'entrada_mala', ajeno: s === 400 || /inappropriate value|structure was opened|group open|unclosed group/.test(t) }
  if (s >= 500 || /bad gateway|service unavailable|internal server error/.test(t)) return { codigo: 'servidor_ajeno', ajeno: true }
  return { codigo: 'desconocido', ajeno: false }
}

/**
 * Fragua #440: un 403 (o 401) dice qué hacer según quién lo dio, no «revisar la clave» a secas. Se reconoce el
 * proveedor por el origen, el dónde y el texto; cada uno trae su paso concreto. Un sitio ajeno que no deja leer no es
 * una credencial nuestra: se dice que pruebe otra vía. Null si no se reconoce (queda la acción genérica).
 */
const PERMISOS: { proveedor: string; es: RegExp; accion: (t: string) => string }[] = [
  {
    proveedor: 'Google', es: /googleapis|google|drive|sheets|planilla|gmail|calendar|calendario|youtube|docs\.google/i,
    accion: (t) => /scope|insufficient ?permission|alcance|drive completo|permiso completo de drive|creó deprocast|no la creó/i.test(t)
      ? 'Falta un permiso de Google: Perfil → Google. YouTube y «Drive completo» tienen su botón (se suman a lo que ya diste); lo demás, «Volver a conectar».'
      : /has not been used|is disabled|api.*(not enabled|deshabilitad)|accessnotconfigured/i.test(t)
        ? 'La API de Google de eso está apagada en el proyecto del cliente OAuth: activarla en Google Cloud Console (APIs y servicios) y reintentar.'
        : /does not have (sufficient )?permission|not shared|no est[aá] compartid|filenotfound|insufficientfilepermissions/i.test(t)
          ? 'Ese archivo no está compartido con tu cuenta de Google o no lo creó Deprocast: compartilo con tu cuenta o dale «Drive completo» (Perfil → Google).'
          : 'Google no dejó hacerlo con esta conexión: Perfil → Google → «Volver a conectar»; si es un archivo ajeno, que esté compartido con tu cuenta.',
  },
  { proveedor: 'GitHub', es: /github/i, accion: () => 'El token de GitHub (GITHUB_FRAGUA_TOKEN, en las variables del servicio) no alcanza o venció: un token fine-grained con Contents y Pull requests en «Read and write» sobre el repo.' },
  { proveedor: 'NaN', es: /nan\.builders|\bnan\b/i, accion: () => 'La clave de NaN (NAN_API_KEY) no vale o se quedó sin saldo: revisarla en NaN y en las variables del servicio.' },
  { proveedor: 'Telegram', es: /telegram/i, accion: () => 'El bot de Telegram no tiene permiso: revisar TELEGRAM_BOT_TOKEN y que el bot siga en el chat (no lo hayan bloqueado o sacado).' },
  { proveedor: 'Gemini', es: /gemini|generativelanguage/i, accion: () => 'La clave de Gemini (GEMINI_API_KEY) no vale o no tiene esa API habilitada: revisarla en Google AI Studio y en las variables del servicio.' },
  ...([['Brave', /brave/i, 'BRAVE_API_KEY'], ['Tavily', /tavily/i, 'TAVILY_API_KEY'], ['Firecrawl', /firecrawl|alexandria/i, 'FIRECRAWL_API_KEY'], ['Supadata', /supadata/i, 'SUPADATA_API_KEY'], ['ElevenLabs', /elevenlabs/i, 'la clave de ElevenLabs'], ['Suno', /\bsuno\b/i, 'la clave de Suno']] as const)
    .map(([proveedor, es, clave]) => ({ proveedor, es: es as RegExp, accion: () => `${proveedor} rechazó la credencial: ${clave} venció, no tiene permiso para eso o se acabó el cupo. Cargarla de nuevo en Afuera → Cuentas o en las variables del servicio.` })),
  { proveedor: 'Exa', es: /\bexa\b/i, accion: () => 'Exa (sin clave) no dejó: es de su lado. Ya se prueba el siguiente buscador; si sigue, esperar un rato.' },
  { proveedor: 'Redes', es: /instagram|facebook|threads|linkedin|tiktok|\bx\.com|twitter|mastodon|bluesky/i, accion: () => 'La red rechazó el token de la cuenta: cargalo de nuevo en Afuera → Cuentas (o la cuenta perdió el permiso para eso).' },
]
export function accionPorPermiso(texto: string, origen = '', donde: string | null = null): { proveedor: string; accion: string } | null {
  const todo = `${origen} ${donde ?? ''} ${texto}`
  for (const p of PERMISOS) if (p.es.test(todo)) return { proveedor: p.proveedor, accion: p.accion(todo) }
  // Un sitio cualquiera (leer una página, la Libroteca, explorar): no es una credencial de Deprocast.
  if (/^https?:\/\//i.test(donde ?? '') || /^(explorar|herramienta:leer_|lector|libroteca)/i.test(origen)) {
    let host = ''
    try { host = new URL(String(donde)).hostname } catch { /* sin link */ }
    return { proveedor: host || 'sitio ajeno', accion: `${host || 'El sitio'} no acepta lecturas automáticas (403): no es un error de Deprocast ni de una clave tuya. Probar otra vía (otro lector o buscador) o abrirlo a mano; no reintentar igual.` }
  }
  return null
}

/** Lo que identifica a un fallo para agruparlo: origen + código + dónde (sin números ni query). */
export function huellaDe(origen: string, codigo: string, donde?: string | null): string {
  const d = String(donde ?? '').replace(/\?.*$/, '').replace(/\d+/g, '#').toLowerCase()
  return crypto.createHash('sha1').update(`${origen}|${codigo}|${d}`).digest('hex').slice(0, 12)
}

const recorte = (t: string | null | undefined, n: number) => (t == null ? null : String(t).slice(0, n))

/** Los últimos fallos de este proceso, uno por uno (la base solo guarda cuántas veces): lo que mira el centinela (#492). */
export const pulso: { huella: string; en: number; origen: string; mensaje: string; ajeno: boolean; recuperado: boolean }[] = []
const PULSO_MAX = 500

/** Anota un fallo estructurado; los iguales (misma huella, últimas 24 h) suman al contador. Devuelve el fallo completo. */
export function registrarFallo(db: Db, f: Fallo, ahora = Date.now()) {
  const c = f.codigo ? { codigo: f.codigo, ajeno: !!f.ajeno } : clasificar(`${f.mensaje} ${f.salida ?? ''}`)
  const cat = CODIGOS[c.codigo]
  const donde = f.donde ?? null
  const huella = huellaDe(f.origen, c.codigo, donde ?? f.mensaje.slice(0, 120))
  const permiso = c.codigo === 'sin_permiso' && !f.accion ? accionPorPermiso(`${f.mensaje} ${f.salida ?? ''}`, f.origen, donde) : null
  const completo = {
    ...f, codigo: c.codigo, ajeno: f.ajeno ?? c.ajeno, donde, huella, accion: f.accion ?? permiso?.accion ?? cat.accion, causa: f.causa ?? (permiso ? `${permiso.proveedor}: ${cat.que}` : cat.que),
    ...(permiso ? { proveedor: permiso.proveedor } : {}),
    reintentable: f.reintentable ?? cat.reintentable, recuperado: !!f.recuperado,
  }
  pulso.push({ huella, en: ahora, origen: f.origen, mensaje: String(f.mensaje).slice(0, 300), ajeno: !!completo.ajeno, recuperado: completo.recuperado })
  if (pulso.length > PULSO_MAX) pulso.splice(0, pulso.length - PULSO_MAX)
  try {
    const ya = db.prepare('SELECT id FROM errores WHERE huella = ? AND ultima > ?').get(huella, ahora - 86_400_000) as { id: number } | undefined
    if (ya) db.prepare('UPDATE errores SET veces = veces + 1, ultima = ?, texto = ?, salida = COALESCE(?, salida) WHERE id = ?').run(ahora, recorte(f.mensaje, 600), recorte(f.salida, 600), ya.id)
    else db.prepare(`INSERT INTO errores (origen, texto, primera, ultima, codigo, huella, donde, entrada, salida, causa, accion, reintentable, recuperado, ajeno) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(f.origen, recorte(f.mensaje, 600), ahora, ahora, c.codigo, huella, recorte(donde, 300), recorte(f.entrada, 600), recorte(f.salida, 600), completo.causa, completo.accion, completo.reintentable ? 1 : 0, completo.recuperado ? 1 : 0, completo.ajeno ? 1 : 0)
  } catch { /* anotar un fallo nunca rompe nada */ }
  return completo
}

/** El bloque aparte que acompaña a un resultado que falló (la salida útil no se contamina). */
export const bloqueFallo = (f: ReturnType<typeof registrarFallo>) => ({ codigo: f.codigo, reintentable: f.reintentable, accion: f.accion, ajeno: f.ajeno, huella: f.huella, ...(f.donde ? { donde: f.donde } : {}), ...('proveedor' in f && f.proveedor ? { proveedor: f.proveedor } : {}) })

/**
 * Una respuesta de otra página que en realidad es un error (un JSON con estadoHttp/status 4xx-5xx, o con «error» y
 * «code»), aunque haya llegado como contenido. null si no lo es.
 */
export function errorEnRespuesta(texto: string): { estado: number | null; codigo: string | null; mensaje: string } | null {
  const crudo = texto.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim()
  if (!crudo.startsWith('{') || crudo.length > 20_000) return null
  let j: any
  try { j = JSON.parse(crudo) } catch { return null }
  const estado = Number(j.estadoHttp ?? j.status ?? j.statusCode ?? j.code) || null
  // El error anidado de las APIs de Google y otras: {"error": {"code": 400, "status": "…", "message": "…"}}.
  const anidado = j.error && typeof j.error === 'object' ? j.error : null
  const codigo = typeof j.error === 'string' ? j.error : typeof j.code === 'string' ? j.code
    : typeof anidado?.code === 'string' ? anidado.code : typeof anidado?.status === 'string' ? anidado.status : null
  if ((estado && estado >= 400) || (j.error && (codigo || j.message || anidado?.message))) return { estado: estado && estado >= 400 ? estado : null, codigo, mensaje: String(j.message ?? j.error?.message ?? j.error ?? 'error').slice(0, 300) }
  return null
}

/**
 * El parámetro del link que el sitio rechaza («inappropriate value 20261216a for request parameter cb», «invalid
 * parameter: cb»), si el link lo trae, y el link sin él (Fragua #442). Si el mensaje no nombra uno que esté, null.
 */
export function parametroRechazado(mensaje: string, url: string): { parametro: string; url: string } | null {
  let u: URL
  try { u = new URL(url) } catch { return null }
  const nombres = [...mensaje.matchAll(/(?:request\s+)?param(?:eter|etro)?s?\s*(?:[:=]\s*)?[«"'`]?([\w.-]+)[»"'`]?/gi)].map((m) => m[1])
  const parametro = nombres.find((n) => u.searchParams.has(n))
  if (!parametro) return null
  u.searchParams.delete(parametro)
  return { parametro, url: u.toString() }
}

/**
 * Fragua #447: el buscador del sitio no entendió la consulta (comillas o paréntesis sin cerrar, sintaxis de Lucene/Solr
 * como la de archive.org). Devuelve qué hacer, en castellano, o null si el mensaje no es de eso.
 */
export function consultaMalArmada(mensaje: string): string | null {
  if (!/structure was opened but not closed|group open at position|unclosed group|unterminated (group|string|phrase)|unbalanced (paren|quot)|missing (closing )?\)|cannot parse '|syntax error.*(query|consulta)|query ?parser/i.test(mensaje)) return null
  return 'el buscador del sitio no entendió la consulta (comillas o paréntesis sin cerrar, o el link llegó re-codificado): armala más simple, sin comillas ni paréntesis, o buscá con buscar_en'
}

/** Los fallos de las últimas horas, agrupados por huella: los tres más repetidos con su acción, y la lista. */
/**
 * Lo que pasó, en castellano llano (Fragua #216): qué es el código, qué se intentaba hacer (la herramienta o el motor, y
 * con qué), y el detalle de los mensajes técnicos más comunes («Cannot read properties of undefined…»).
 */
export function enLlano(g: { codigo: string; origen: string; mensaje: string; donde?: string | null; entrada?: string | null }): string {
  const que = CODIGOS[g.codigo as CodigoFallo]?.que ?? CODIGOS.desconocido.que
  const quien = g.origen.startsWith('herramienta:') ? `la herramienta ${g.origen.slice(12)}` : g.origen === 'modelo' ? 'el modelo' : g.origen
  const m = g.mensaje
  const campo = /reading '([^']+)'/.exec(m)?.[1]
  const detalle =
    campo ? `esperaba un dato y llegó vacío (al usar «${campo}»): casi siempre falta un parámetro o un campo que se daba por hecho`
    : /is not a function/.test(m) ? 'llamó a algo que no es una función: una versión del código que no coincide o un dato con otra forma'
    : /UNIQUE constraint/i.test(m) ? 'la base rechazó guardar algo repetido (ya había uno igual)'
    : /NOT NULL constraint/i.test(m) ? 'la base rechazó guardar algo incompleto (faltaba un campo obligatorio)'
    : /no such (table|column)/i.test(m) ? 'falta una tabla o columna en la base: una migración que no corrió'
    : null
  const con = g.entrada ? ` Se intentaba con: ${g.entrada.slice(0, 200)}.` : g.donde ? ` Dónde: ${g.donde}.` : ''
  return `${que} Pasó en ${quien}${detalle ? `: ${detalle}` : ''}.${con}`
}

export function erroresRecientes(db: Db, horas = 24, ahora = Date.now()) {
  const filas = db.prepare(`SELECT origen, texto, veces, primera, ultima, codigo, huella, donde, entrada, causa, accion, reintentable, recuperado, ajeno FROM errores
    WHERE ultima >= ? AND origen != 'lento' ORDER BY veces DESC, ultima DESC LIMIT 200`).all(ahora - horas * 3_600_000) as any[]
  const grupos = filas.map((f) => {
    const codigo = (f.codigo ?? clasificar(f.texto).codigo) as CodigoFallo
    return {
      huella: f.huella ?? null, codigo, origen: f.origen, donde: f.donde, entrada: f.entrada ?? null, veces: f.veces, primera: f.primera as number | null, ultima: f.ultima as number, mensaje: f.texto as string,
      accion: f.accion ?? CODIGOS[codigo].accion, reintentable: !!f.reintentable, recuperado: !!f.recuperado, ajeno: !!f.ajeno,
      bug: codigo === 'codigo' || codigo === 'base_de_datos',
      llano: enLlano({ codigo, origen: f.origen, mensaje: f.texto, donde: f.donde, entrada: f.entrada }),
    }
  })
  const propios = grupos.filter((g) => !g.ajeno && !g.recuperado)
  return { horas, total: grupos.reduce((s, g) => s + g.veces, 0), top: (propios.length ? propios : grupos).slice(0, 3), grupos }
}

/** Los errores como Markdown, para pegar en un documento. */
export function erroresEnMarkdown(db: Db, horas = 24, ahora = Date.now()): string {
  const r = erroresRecientes(db, horas, ahora)
  const f = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
  return [`# Errores de las últimas ${horas} h`, '', `${r.grupos.length} distintos, ${r.total} en total.`, '',
    ...r.grupos.map((g) => [`## ${g.bug ? '🐞 ' : ''}${g.origen} · ${g.codigo} ×${g.veces}`, '',
      `- **Cuándo:** ${f(g.primera ?? g.ultima)} → ${f(g.ultima)}`, `- **Huella:** \`${g.huella ?? '—'}\``,
      `- **Mensaje:** ${g.mensaje}`, g.entrada ? `- **Con qué:** \`${g.entrada.slice(0, 300)}\`` : '',
      `- **En llano:** ${g.llano}`, `- **Qué hacer:** ${g.accion}`,
      `- **${g.bug ? 'Es un bug' : g.reintentable ? 'Reintentable' : 'No reintentable'}**${g.ajeno ? ' · de otro servicio' : ''}${g.recuperado ? ' · se recuperó solo' : ''}`, ''].filter((x) => x !== '').join('\n')),
  ].join('\n')
}

/** Un error de la lista, a La Fragua (con su evidencia; si ya hay una con la misma causa, se suma ahí). */
export async function errorALaFragua(db: Db, huella: string, ahora = Date.now()): Promise<{ propuestaId: number; sumada: boolean }> {
  const g = erroresRecientes(db, 24 * 30, ahora).grupos.find((x) => x.huella === huella)
  if (!g) throw new Error('No encuentro ese error')
  const titulo = `Arreglar: ${g.origen} — ${g.mensaje.slice(0, 90)}`
  const detalle = `${g.llano}\nMENSAJE: ${g.mensaje}\nHUELLA: ${g.huella} · ${g.veces} vez/veces entre ${new Date(g.primera ?? g.ultima).toISOString().slice(0, 16)} y ${new Date(g.ultima).toISOString().slice(0, 16)}\n${g.entrada ? `CON: ${g.entrada}\n` : ''}QUÉ HACER: ${g.accion}`
  const gr = await import('./fragua-grupos.ts')
  const ya = gr.abiertaParecida(db, titulo, detalle, 'liga')
  if (ya) { gr.sumarAPropuesta(db, ya.id, titulo, detalle, ahora); return { propuestaId: ya.id, sumada: true } }
  const r = db.prepare(`INSERT INTO propuestas (titulo, detalle, area, prioridad, estado, origen, creada_en) VALUES (?, ?, ?, ?, 'abierta', 'errores', ?)`).run(titulo.slice(0, 160), detalle, (await import('./fragua-areas.ts')).areaOPorOrigen(null, `${titulo}
${detalle}`, 'liga'), g.bug ? 'alta' : 'media', ahora)
  return { propuestaId: Number(r.lastInsertRowid), sumada: false }
}
