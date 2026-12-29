/**
 * Un rollo como se guarda y como se lee (rollos.ts lo arma): la tabla, las voces, los turnos y el documento de metadata en
 * Markdown. Los tiempos van en segundos desde que empieza el rollo, que son los segundos de su audio.
 */
import { json, type Db } from './db.ts'
import { comoSono, type Sonido } from './rollos-oido.ts'
import { reloj, type Conversacion } from './rollos-lectura.ts'
import type { Pista } from './rollos-sonido.ts'
import { neutro, promediarEmociones, type Emocion } from './rueda-emociones.ts'

export type Fuente = 'llamada' | 'escucha' | 'directo' | 'charla'
/** Una frase: desde, hasta, el texto, su pista, de qué voz es (null: no se sabe), y cómo sonó. */
export type Frase = { d: number; h: number; t: string; p: Pista; v: string | null; db: number; tono: number | null }
export type Voz = { id: string; nombre: string | null; seguro: boolean; porque: string; huella?: number[] | null }
/** Las frases seguidas de una misma voz. claves: con qué se guardan sus emociones. */
export type Turno = { d: number; h: number; v: string | null; t: string; e: Emocion[]; como: string }
export type Emociones = Record<string, Emocion[]>
export type Fila = {
  id: number; origen: string; desde: number; hasta: number; estado: 'transcribir' | 'oir' | 'leer' | 'listo'; intentos: number; proximo: number; error: string | null; cambio: number
  audio: string | null; documento: string | null; frases: string | null; sonidos: string | null; voces: string | null; emociones: string | null; conversaciones: string | null; falta: string | null; creado: number
}

const listas = new WeakSet<Db>()
export function esquema(db: Db) {
  if (listas.has(db)) return
  db.exec(`CREATE TABLE IF NOT EXISTS rollos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, origen TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL,
    estado TEXT NOT NULL DEFAULT 'transcribir', intentos INTEGER NOT NULL DEFAULT 0, proximo INTEGER NOT NULL DEFAULT 0, error TEXT,
    cambio INTEGER NOT NULL DEFAULT 0, -- sube cuando él borra o corrige algo: lo que se estaba calculando ya no vale
    audio TEXT, documento TEXT, frases TEXT, sonidos TEXT, voces TEXT, emociones TEXT, conversaciones TEXT, falta TEXT, creado INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS rollos_origen ON rollos(origen, desde);
  CREATE TABLE IF NOT EXISTS rollo_trozos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, origen TEXT NOT NULL, pista TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL,
    archivo TEXT NOT NULL, segmentos TEXT, rollo_id INTEGER, creado INTEGER NOT NULL, UNIQUE(origen, pista, desde));
  CREATE TABLE IF NOT EXISTS rollo_mudos (id INTEGER PRIMARY KEY AUTOINCREMENT, origen TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER);
  -- Lo que ya se guardó y se borró de acá: un reintento del teléfono no lo suma dos veces.
  CREATE TABLE IF NOT EXISTS rollo_vistos (origen TEXT NOT NULL, pista TEXT NOT NULL, desde INTEGER NOT NULL, en INTEGER NOT NULL, PRIMARY KEY (origen, pista, desde)) WITHOUT ROWID;`)
  listas.add(db)
}
export const filaDe = (db: Db, id: number) => { esquema(db); return db.prepare('SELECT * FROM rollos WHERE id = ?').get(id) as Fila | undefined }
export const fuenteDe = (origen: string) => origen.split(':')[0] as Fuente
export const refDe = (origen: string) => Number(origen.split(':')[1])

export function agenteDe(db: Db, origen: string): string {
  try {
    const a = (db.prepare('SELECT agente FROM llamadas_vivo WHERE id = ?').get(refDe(origen)) as { agente: string } | undefined)?.agente
    return !a || a === 'mastropiero' ? 'Mastropiero' : a
  } catch { return 'Mastropiero' }
}
export function rotulo(db: Db, origen: string): string {
  const f = fuenteDe(origen)
  return f === 'llamada' ? `Llamada con ${agenteDe(db, origen)}` : { escucha: 'Escucha del teléfono', directo: 'Directo', charla: 'Charla en vivo' }[f] ?? 'Grabación'
}
export const cuando = (ms: number) => new Date(ms).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Cómo se muestra una voz. Un nombre que propuso el modelo va entre signos de pregunta hasta que él lo confirma. */
export const nombreDeVoz = (v: Voz | undefined) => (!v ? 'Alguien' : v.nombre ? (v.seguro ? v.nombre : `¿${v.nombre}?`) : `Voz ${v.id.slice(1)}`)

/** Con qué se guardan las emociones de un turno: la pista y el segundo de su primera frase. */
export const clave = (f: { d: number; p: Pista }) => `${f.p}:${f.d}`

export type TurnoArmado = Turno & { p: Pista; claves: string[] }
/** Los turnos: frases seguidas de una misma voz. Si se juntan o se parten, las emociones siguen a sus frases. */
export function turnosDe(r: Pick<Fila, 'frases' | 'emociones'>): TurnoArmado[] {
  const emo = json<Emociones>(r.emociones, {})
  const grupos: Frase[][] = []
  for (const f of json<Frase[]>(r.frases, [])) {
    const u = grupos.at(-1), x = u?.at(-1)
    if (u && x && x.v === f.v && x.p === f.p && f.d - x.h < 2 && u.reduce((s, y) => s + y.t.length, 0) + f.t.length < 420) u.push(f)
    else grupos.push([f])
  }
  const modos = grupos.map((fs) => {
    const tonos = fs.map((f) => f.tono).filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
    const dura = Math.max(0.5, fs.reduce((s, f) => s + f.h - f.d, 0))
    return { db: fs.reduce((s, f) => s + f.db, 0) / fs.length, tono: tonos.length ? tonos[Math.floor(tonos.length / 2)] : NaN, ritmo: fs.reduce((s, f) => s + f.t.split(/\s+/).length, 0) / dura }
  })
  return grupos.map((fs, i) => {
    const { v, p } = fs[0], claves = fs.map(clave)
    const sentidas = claves.filter((k) => emo[k]).map((k) => ({ emociones: emo[k], peso: 1 }))
    return {
      d: fs[0].d, h: Math.max(...fs.map((f) => f.h)), v, p, claves, t: fs.map((f) => f.t).join(' '),
      e: sentidas.length === 1 ? sentidas[0].emociones : promediarEmociones(sentidas, 3),
      como: v && p !== 'agente' ? comoSono(modos[i], modos.filter((_, k) => grupos[k][0].v === v)) : '',
    }
  })
}

export type RolloVisto = {
  id: number; origen: string; que: string; titulo: string; desde: number; hasta: number; estado: Fila['estado']; error: string | null; falta: string | null
  audio: string | null; documento: string | null; canales: string | null
  voces: { id: string; nombre: string | null; seguro: boolean; porque: string; rotulo: string; reconocible: boolean; segundos: number; emociones: Emocion[]; neutro: number }[]
  turnos: Turno[]; sonidos: Sonido[]; conversaciones: (Conversacion & { voces: string[]; emociones: Emocion[] })[]
}

function tituloDe(db: Db, r: Fila, cs: Conversacion[]): string {
  const larga = [...cs].sort((a, b) => b.hasta - b.desde - (a.hasta - a.desde))[0]
  return `${rotulo(db, r.origen)} · ${cuando(r.desde)}${larga ? ` · ${larga.titulo}${cs.length > 1 ? ` (+${cs.length - 1})` : ''}` : ''}`
}

/** Todo lo de un rollo, para la pantalla y para el documento. Nunca salen las huellas de las voces. */
export function verRollo(db: Db, id: number): RolloVisto {
  const r = filaDe(db, id)
  if (!r) throw new Error('Esa grabación no existe')
  const turnos = turnosDe(r)
  const animo = (xs: Turno[]) => promediarEmociones(xs.map((t) => ({ emociones: t.e, peso: Math.max(0.5, t.h - t.d) })))
  const conversaciones = json<Conversacion[]>(r.conversaciones, []).map((c) => {
    const suyos = turnos.filter((t) => t.d >= c.desde && t.d < c.hasta)
    return { ...c, voces: [...new Set(suyos.map((t) => t.v).filter((v): v is string => !!v))], emociones: animo(suyos.filter((t) => t.p !== 'agente')) }
  })
  const pistas = new Set(turnos.map((t) => t.p))
  return {
    id, origen: r.origen, que: rotulo(db, r.origen), titulo: tituloDe(db, r, conversaciones), desde: r.desde, hasta: r.hasta, estado: r.estado, error: r.error, falta: r.falta,
    audio: r.audio ? `/adjuntos/${r.audio}` : null, documento: r.documento ? `/adjuntos/${r.documento}` : null,
    canales: pistas.has('el') && pistas.size > 1 ? `izquierda, el micrófono; derecha, ${pistas.has('agente') ? 'el agente' : 'la pantalla'}` : null,
    voces: json<Voz[]>(r.voces, []).map((v) => {
      const suyos = turnos.filter((t) => t.v === v.id), emociones = animo(suyos)
      return { id: v.id, nombre: v.nombre, seguro: v.seguro, porque: v.porque, rotulo: nombreDeVoz(v), reconocible: !!v.huella, segundos: Math.round(suyos.reduce((s, t) => s + t.h - t.d, 0)), emociones, neutro: neutro(emociones) }
    }).filter((v) => v.segundos > 0),
    turnos: turnos.map(({ p, claves, ...t }) => t), sonidos: json<Sonido[]>(r.sonidos, []), conversaciones,
  }
}

const enPalabras = (xs: Emocion[]) => [...xs.map((e) => `${e.emocion} ${e.pct} %`), ...(xs.length && neutro(xs) ? [`neutro ${neutro(xs)} %`] : [])].join(', ')
const plano = (s: string) => s.replace(/\s+/g, ' ').replace(/([\\`*_[\]<>#|])/g, '\\$1').trim()

/** El documento de metadata, en Markdown. */
export function documentoDe(v: RolloVisto): string {
  const dura = (v.hasta - v.desde) / 1000
  const quien = (id: string | null) => plano(v.voces.find((x) => x.id === id)?.rotulo ?? 'Alguien')
  const marca = (s: number) => `\`[${reloj(s)} · ${Math.round(s)}s]\``
  const out = [`# ${plano(v.titulo)}`, '', `- Empieza: ${new Date(v.desde).toLocaleString('es-AR', { dateStyle: 'full', timeStyle: 'medium' })}`, `- Dura: ${reloj(dura)} (${Math.round(dura)} s)`]
  if (v.canales) out.push(`- Canales: ${v.canales}`)
  if (v.falta) out.push(`- Falta: ${v.falta}`)
  out.push('- Las voces, las emociones y los sonidos son estimaciones. Cada marca es el minuto y el segundo del audio.', '')
  if (v.voces.length) {
    out.push('## Voces', '')
    for (const x of v.voces) out.push(`- **${plano(x.rotulo)}**${x.porque ? ` (${plano(x.porque)})` : ''}: habla ${reloj(x.segundos)}${x.emociones.length ? `. ${enPalabras(x.emociones)}` : ''}`)
    out.push('')
  }
  if (v.conversaciones.length) {
    out.push('## Conversaciones', '')
    v.conversaciones.forEach((c, i) => {
      out.push(`### ${i + 1}. ${plano(c.titulo)}`, '', `${marca(c.desde)} a ${marca(c.hasta)}${c.voces.length ? ` · ${c.voces.map(quien).join(', ')}` : ''}`, '')
      if (c.resumen) out.push(plano(c.resumen), '')
      if (c.emociones.length) out.push(`Clima: ${enPalabras(c.emociones)}`, '')
      if (c.indice.length) out.push(...c.indice.map((x) => `- ${marca(x.s)} ${plano(x.titulo)}`), '')
    })
  }
  if (v.sonidos.length) out.push('## Lo que se oyó además', '', ...v.sonidos.map((s) => `- ${marca(s.desde)} ${s.que}${s.detalle ? ` (${s.detalle})` : ''}, ${Math.max(1, Math.round(s.hasta - s.desde))} s`), '')
  out.push('## Transcripción', '')
  if (!v.turnos.length) out.push('No se entendió nada dicho.')
  for (const t of v.turnos) out.push(`${marca(t.d)} **${quien(t.v)}**: ${plano(t.t)}${t.e.length || t.como ? ` _(${[enPalabras(t.e), t.como].filter(Boolean).join('; ')})_` : ''}`, '')
  return `${out.join('\n').trimEnd()}\n`
}
