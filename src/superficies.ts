/**
 * Fragua #416: dónde puede actuar Mastropiero, en un solo lugar. Por cada superficie (la web, el teléfono, la compu,
 * Telegram, WhatsApp, Google, los MCP, el Taller, la liga y los artefactos con repo propio): qué lee, qué escribe, qué
 * dispara, con qué herramientas, qué le falta y si hoy está conectada (mirado en vivo, no supuesto). El contexto no
 * depende del canal: todas leen y escriben la misma base (mismo corpus, misma memoria, misma cola de propuestas).
 * Cuando se suma una superficie o una herramienta, se suma acá; el test verifica que cada herramienta nombrada exista.
 */
import type { Db } from './db.ts'
import { estadoEncargos } from './encargos-artefactos.ts'

export type EstadoSuperficie = 'conectada' | 'sin conectar' | 'siempre'
export type Superficie = {
  id: string; nombre: string; tipo: 'canal' | 'dispositivo' | 'conexion' | 'artefacto'
  lee: string; escribe: string; dispara: string; herramientas: string[]; falta: string
  estado: (db: Db) => EstadoSuperficie; detalle?: (db: Db) => string | null
}

const hay = (x: unknown): EstadoSuperficie => (x ? 'conectada' : 'sin conectar')
const dispositivos = (db: Db, tipos: string[]) => {
  try { return (db.prepare(`SELECT nombre, ultima_vez FROM dispositivos WHERE revocado_en IS NULL AND tipo IN (${tipos.map(() => '?').join(',')})`).all(...tipos) as { nombre: string; ultima_vez: number | null }[]) } catch { return [] }
}
const ajusteDe = (db: Db, k: string) => { try { return (db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get(k) as { valor: string } | undefined)?.valor ?? null } catch { return null } }

export const SUPERFICIES: Superficie[] = [
  {
    id: 'web', nombre: 'Web (esta pantalla)', tipo: 'canal', estado: () => 'siempre',
    lee: 'todo: corpus, memoria, misiones, agenda, plata, salud, liga, Fragua', escribe: 'todo lo anterior', dispara: 'rutinas, forjas, cargas, el Directo',
    herramientas: ['que_puede_deprocast', 'ver_superficies', 'pedir_herramientas'], falta: '',
  },
  {
    id: 'telefono', nombre: 'App del teléfono', tipo: 'dispositivo',
    estado: (db) => hay(dispositivos(db, ['telefono', 'tableta', 'reloj']).length),
    detalle: (db) => dispositivos(db, ['telefono', 'tableta', 'reloj']).map((d) => d.nombre).join(', ') || null,
    lee: 'Hoy, el chat, avisos, calendario, diario, gasto', escribe: 'chat, voz, uso de apps, actividad, recorrido, cargas', dispara: 'recordatorios en el teléfono',
    herramientas: ['recordar_en_telefono', 'ver_uso_telefono', 'ver_errores_telefono'], falta: 'Mastropiero no puede abrir una pantalla del teléfono ni tocar sus ajustes: le deja avisos y recordatorios.',
  },
  {
    id: 'compu', nombre: 'Compu (Directo y app de escritorio)', tipo: 'dispositivo',
    estado: (db) => hay(dispositivos(db, ['compu']).length), detalle: (db) => dispositivos(db, ['compu']).map((d) => d.nombre).join(', ') || null,
    lee: 'la pantalla y la voz mientras trabaja (el Directo)', escribe: 'momentos e informes del Directo', dispara: 'bloques de foco',
    herramientas: ['ver_directo', 'arrancar_bloque', 'terminar_bloque'], falta: 'No maneja programas de la compu: mira y escucha; actuar ahí lo hace él.',
  },
  {
    id: 'telegram', nombre: 'Telegram', tipo: 'canal', estado: () => hay(process.env.TELEGRAM_BOT_TOKEN?.trim()),
    lee: 'texto, notas de voz, fotos, videos, links y archivos', escribe: 'respuestas, avisos, PDF', dispara: 'lo mismo que el chat',
    herramientas: ['armar_pdf', 'reenviar_generado'], falta: '',
  },
  {
    id: 'whatsapp', nombre: 'WhatsApp', tipo: 'canal', estado: (db) => hay(ajusteDe(db, 'whatsapp_token') && ajusteDe(db, 'whatsapp_numero_id')),
    lee: 'texto, notas de voz (con lo que traen para anotar), fotos y links', escribe: 'respuestas, avisos, PDF', dispara: 'lo mismo que el chat',
    herramientas: ['anotar_de_nota', 'armar_pdf'], falta: 'Solo la conversación con él: no lee ni escribe en otros chats suyos.',
  },
  {
    id: 'gmail', nombre: 'Gmail', tipo: 'conexion', estado: (db) => hay(ajusteDe(db, 'google_refresh')),
    lee: 'mails y contactos', escribe: 'borradores (no manda solo), etiquetas, reglas', dispara: 'el orden del correo',
    herramientas: ['ver_mails', 'buscar_mails', 'leer_mail', 'borrador_mail'], falta: 'No envía sin su ok.',
  },
  {
    id: 'drive', nombre: 'Google Drive y Sheets', tipo: 'conexion', estado: (db) => hay(ajusteDe(db, 'google_refresh')),
    lee: 'documentos y planillas', escribe: 'documentos, planillas y pestañas; lo que él manda va a su carpeta', dispara: '',
    herramientas: ['buscar_en_drive', 'leer_de_drive', 'guardar_en_drive', 'leer_hoja', 'escribir_hoja', 'crear_hoja', 'crear_pestana'], falta: '',
  },
  {
    id: 'calendario', nombre: 'Google Calendar', tipo: 'conexion',
    estado: (db) => hay(ajusteDe(db, 'google_refresh') || process.env.GCAL_ICS_URLS?.trim()),
    lee: 'eventos del día y la semana', escribe: 'eventos (con la cuenta de Google conectada; por ICS solo lee)', dispara: 'avisos de lo que viene',
    herramientas: ['ver_calendario', 'crear_evento_calendario', 'editar_evento_calendario', 'borrar_evento_calendario', 'agendar_en_calendario'], falta: '',
  },
  {
    id: 'mcp', nombre: 'Servidores MCP (Panteón)', tipo: 'conexion',
    estado: (db) => { try { return hay((db.prepare('SELECT COUNT(*) AS n FROM mcp_servidores WHERE activo = 1').get() as { n: number }).n) } catch { return 'sin conectar' } },
    lee: 'lo que exponga cada servidor', escribe: 'solo con alcance «todo»', dispara: 'herramientas del servidor, con tope por turno',
    herramientas: ['ver_servidores_mcp', 'usar_mcp'], falta: 'Las claves se cargan en la pantalla, nunca por el chat.',
  },
  {
    id: 'taller', nombre: 'Taller y Estudio', tipo: 'artefacto', estado: () => 'siempre',
    lee: 'sus obras y versiones', escribe: 'imágenes, voces, videos, juegos, ediciones', dispara: 'la cola del Taller',
    herramientas: ['crear_en_taller', 'iterar_en_taller', 'editar_en_estudio', 'ver_taller'], falta: '',
  },
  {
    id: 'liga', nombre: 'La liga (agentes)', tipo: 'artefacto', estado: () => 'siempre',
    lee: 'agentes, encargos, crónica', escribe: 'encargos e instrucciones', dispara: 'ticks y encargos',
    herramientas: ['hablar_con_agente', 'publicar_encargo', 'instruir_agente', 'ver_bus'], falta: '',
  },
  {
    id: 'fragua', nombre: 'La Fragua', tipo: 'artefacto', estado: () => 'siempre',
    lee: 'propuestas y forjas', escribe: 'propuestas (web, móvil, Mastropiero) y notas para evaluar (proyectos, tareas humanas, edificios)', dispara: 'forjas, solo cuando él lo pide',
    herramientas: ['proponer_mejora', 'anotar_en_fragua', 'listar_propuestas', 'forjar_mejora'], falta: 'La forja trabaja en la web y en Mastropiero; el móvil se propone pero no se forja solo.',
  },
  {
    id: 'artefactos', nombre: 'Artefactos con repo propio (Slop or Not, Chwit, Morpheon…)', tipo: 'artefacto',
    estado: (db) => (estadoEncargos(db).conectados.length ? 'conectada' : 'sin conectar'),
    detalle: (db) => { const e = estadoEncargos(db); return [e.conectados.length ? `Leen encargos: ${e.conectados.join(', ')}` : '', e.pendientes ? `${e.pendientes} encargo${e.pendientes > 1 ? 's' : ''} sin cerrar` : ''].filter(Boolean).join(' · ') || null },
    lee: 'lo que contestan a sus encargos', escribe: 'encargos (órdenes con origen y destino)', dispara: 'nada: cada app toma sus encargos por la API',
    herramientas: ['encargar_a_artefacto', 'ver_encargos_artefactos', 'proponer_mejora'],
    falta: 'Cada artefacto tiene que conectarse (Apps conectadas, permiso «encargos») y leer GET /api/apps/encargos; hasta entonces sus órdenes esperan en cola.',
  },
]

/** La tabla para el chat o la pantalla, con el estado de hoy. */
export function superficies(db: Db, id?: string | null) {
  const xs = id ? SUPERFICIES.filter((s) => s.id === id || s.nombre.toLowerCase().includes(id.toLowerCase())) : SUPERFICIES
  return {
    contexto: 'Todas las superficies leen y escriben la misma base: lo que sabe en una lo sabe en las otras (corpus, memoria, misiones, propuestas).',
    superficies: (xs.length ? xs : SUPERFICIES).map((s) => ({
      id: s.id, nombre: s.nombre, tipo: s.tipo, estado: s.estado(db), detalle: s.detalle?.(db) ?? undefined,
      lee: s.lee || undefined, escribe: s.escribe || undefined, dispara: s.dispara || undefined, herramientas: s.herramientas, falta: s.falta || undefined,
    })),
  }
}
