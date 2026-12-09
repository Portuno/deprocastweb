/**
 * La ficha de Mastropiero (2/12/2026): todo lo que conviene saber del cerebro de Deprocast, leído de donde vive de
 * verdad (el prompt que se arma en cada turno, la voz, la personalidad del documento, las herramientas, las cadenas de
 * modelos, la memoria, el registro de turnos y su sección de La Fragua). Nada se copia a mano: si cambia el código o el
 * documento, cambia la página.
 */
import { superficies } from './superficies.ts'
import type { Db } from './db.ts'
import { BLOQUES_POR_TEMA, MASTROPIERO, partesMastropiero, RECORTE_YA_LEIDO, tokensDelTurno, VOZ_USTED } from './chat/index.ts'
import { GRUPOS, HERRAMIENTAS, NUCLEO } from './chat/herramientas.ts'
import { DOSIS, personalidad } from './personalidad.ts'
import { cadena, cadenaPara, M } from './nan.ts'
import { modoDe, panelDeGasto } from './gasto.ts'
import { registroTurnos } from './registro-turnos.ts'
import { destinoDeFila, porQueNoSeForjaDestino } from './fragua-destinos.ts'
import { largosParaPagina } from './largo-canal.ts'
import { listarServidores } from './mcp-clientes.ts'

const DIA = 86_400_000
/** Los tokens, a ojo: unos cuatro caracteres por token en castellano. */
const tokensAprox = (s: string) => Math.round(s.length / 4)

/** Las viñetas («- …») de un bloque de texto. */
const vinetas = (s: string) => s.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim())

/** El documento de personalidad en secciones: un título (línea corta, sin punto final) y lo que sigue hasta el próximo. */
export function seccionesDe(texto: string): { titulo: string; parrafos: string[]; vinetas: string[] }[] {
  const out: { titulo: string; parrafos: string[]; vinetas: string[] }[] = []
  let actual: (typeof out)[number] | null = null
  for (const crudo of texto.split('\n')) {
    const l = crudo.trimEnd()
    if (!l.trim()) continue
    const esTitulo = !/^\s*-/.test(l) && l.length <= 70 && !/[.:;»,]$/.test(l)
    if (esTitulo) { actual = { titulo: l.trim(), parrafos: [], vinetas: [] }; out.push(actual); continue }
    if (!actual) { actual = { titulo: '', parrafos: [], vinetas: [] }; out.push(actual) }
    if (/^\s*-\s/.test(l)) {
      // Las sub-viñetas (dos espacios y guion) se pegan a la anterior.
      if (/^\s{2,}-/.test(l) && actual.vinetas.length) actual.vinetas[actual.vinetas.length - 1] += ` · ${l.replace(/^\s*-\s*/, '')}`
      else actual.vinetas.push(l.replace(/^\s*-\s*/, ''))
    } else actual.parrafos.push(l.trim())
  }
  return out.filter((s) => s.titulo || s.parrafos.length || s.vinetas.length)
}

/** El ejemplo de tono de su voz (pregunta, mal y bien). */
function ejemploDeTono(voz: string) {
  const sacar = (r: RegExp) => r.exec(voz)?.[1]?.trim() ?? null
  return { pregunta: sacar(/Pregunta: «([^»]*)»/), mal: sacar(/Mal: «([^»]*)»/), bien: sacar(/Bien: «([\s\S]*?)»\s*$/) }
}

/** Cómo trabaja: las reglas del prompt, marcando las que viajan solo cuando el turno es de su tema. */
function reglas(fijoTodo: string, fijoBase: string) {
  const deTrabajo = (s: string) => vinetas(s.split('Cómo trabajás')[1] ?? '')
  const base = new Set(deTrabajo(fijoBase).map((l) => l.slice(0, 60)))
  return deTrabajo(fijoTodo).map((texto) => ({ texto, siempre: base.has(texto.slice(0, 60)) }))
}

export function fichaDeMastropiero(db: Db, ahora = Date.now()) {
  // El prompt entero (con todos los temas) y el mínimo (sin ninguno): de la diferencia salen las reglas por tema.
  let todo = { fijo: '', momento: '' }
  let base = { fijo: '', momento: '' }
  try { todo = partesMastropiero(db) } catch { /* sin base todavía */ }
  try { base = partesMastropiero(db, '', null, null, undefined, new Set()) } catch { /* idem */ }
  const retrato = todo.fijo.split('\n')[0] ?? ''

  const voz = VOZ_USTED
  const p = personalidad()

  // Las herramientas: el núcleo (siempre a mano) y los grupos que se piden por tema.
  const por = new Map(HERRAMIENTAS.map((h) => [h.nombre, h]))
  const mostrar = (n: string) => { const h = por.get(n); return h ? { nombre: h.nombre, familia: h.familia, descripcion: h.descripcion.split(/(?<=\.)\s/)[0].slice(0, 220) } : null }
  const nucleo = NUCLEO.map(mostrar).filter(Boolean)
  const grupos = Object.entries(GRUPOS).map(([id, ns]) => ({ id, herramientas: ns.map(mostrar).filter(Boolean) })).sort((a, b) => b.herramientas.length - a.herramientas.length)
  // Las que más usó en 30 días (sus manos de verdad).
  const usadas = db.prepare(`SELECT herramienta AS nombre, COUNT(*) AS n FROM mensajes WHERE rol = 'herramienta' AND herramienta IS NOT NULL AND en >= ? GROUP BY herramienta ORDER BY n DESC LIMIT 12`).all(ahora - 30 * DIA) as { nombre: string; n: number }[]

  // Los modelos: la cadena del chat (con el modo del panel de Gasto), y las de lo que hace solo.
  let gastoChat = { creditosMes: 0, creditosHoy: 0, llamadasHoy: 0 }
  try { const g = panelDeGasto(db, { ahora, n: 1 }).categorias.find((c) => c.id === 'chat'); if (g) gastoChat = { creditosMes: g.creditosMes, creditosHoy: g.creditosHoy, llamadasHoy: g.llamadasHoy } } catch { /* sin llamadas */ }
  const modelos = {
    modo: modoDe(db, 'chat', ahora),
    cadenas: [
      { uso: 'El chat', que: 'lo que usted le pide', modelos: cadenaPara({ clase: 'mastropiero', db }) },
      { uso: 'Un saludo o un gracias', que: 'turno breve, sin herramientas', modelos: [M.mimo, M.deepseek] },
      { uso: 'Lo que hace solo', que: 'el escriba, rutinas, reproceso', modelos: cadena('fondo') },
      { uso: 'Lo profundo', que: 'autocrítica, runs, reportes', modelos: cadena('profundo') },
      { uso: 'La Fragua', que: 'cuando se escribe su propio código', modelos: cadena('codigo') },
    ],
    gasto: gastoChat,
  }

  // La memoria: cuánto sabe y lo último que aprendió.
  const memoria = {
    porTipo: db.prepare(`SELECT tipo, COUNT(*) AS n FROM memoria WHERE estado = 'vigente' GROUP BY tipo ORDER BY n DESC`).all() as { tipo: string; n: number }[],
    ultimas: db.prepare(`SELECT texto, tipo, fecha, creada_por AS por FROM memoria WHERE estado = 'vigente' ORDER BY creada_en DESC LIMIT 6`).all() as { texto: string; tipo: string; fecha: string; por: string }[],
  }
  const correcciones = db.prepare('SELECT texto, en FROM correcciones ORDER BY id DESC LIMIT 5').all() as { texto: string; en: number }[]

  // Cómo viene: los turnos de dos semanas (cuántos, tasa de acierto, tiempo y tokens).
  let rendimiento: ReturnType<typeof registroTurnos> | null = null
  try { rendimiento = registroTurnos(db, 14, ahora) } catch { /* sin la tabla */ }

  // Su sección de La Fragua: lo que se propone cambiar de él.
  const filas = db.prepare(`SELECT id, titulo, detalle, area, destino, prioridad, estado, resuelta_en FROM propuestas WHERE estado = 'abierta' OR resuelta_en >= ? ORDER BY id DESC`).all(ahora - 30 * DIA) as any[]
  const suyas = filas.filter((f) => destinoDeFila(f) === 'mastropiero')

  const mensajes = db.prepare(`SELECT COUNT(*) AS n FROM mensajes m JOIN conversaciones c ON c.id = m.conversacion_id WHERE c.con = ? AND m.rol = 'asistente' AND m.en >= ?`)
  return {
    nombre: 'Mastropiero',
    retrato,
    trato: 'usted',
    voz: { reglas: vinetas(voz.split('Ejemplo de tono')[0]), ejemplo: ejemploDeTono(voz), largos: largosParaPagina(db) },
    personalidad: { secciones: seccionesDe(p), dosis: Object.entries(DOSIS).map(([superficie, dosis]) => ({ superficie, dosis })), documento: 'docs/personalidad/mastropiero.md' },
    reglas: reglas(todo.fijo, base.fijo),
    contexto: {
      porTema: BLOQUES_POR_TEMA,
      turnos: [
        { tipo: 'breve', que: 'Un saludo, un gracias, la hora: una o dos frases, sin herramientas ni archivo.' },
        { tipo: 'confirmacion', que: '«Dale», «el primero»: hace lo propuesto, sin buscar en el archivo.' },
        { tipo: 'completo', que: 'Todo lo demás: herramientas, su archivo y el contexto del tema.' },
      ],
      tokensTurno: tokensDelTurno(db),
      recorte: RECORTE_YA_LEIDO,
      fijo: { caracteres: todo.fijo.length, tokens: tokensAprox(todo.fijo) },
      momento: { caracteres: todo.momento.length, tokens: tokensAprox(todo.momento) },
    },
    herramientas: { total: HERRAMIENTAS.length, nucleo, grupos, usadas },
    modelos,
    memoria,
    correcciones,
    rendimiento: rendimiento ? {
      turnos: rendimiento.total, tasa: rendimiento.tasa, porTipo: rendimiento.porTipo,
      dias: rendimiento.porDia.map((d) => ({ fecha: d.fecha, turnos: d.turnos, tasa: d.tasa, ms: d.msMediana, tokens: d.tokensMediana })),
      causas: rendimiento.causas.slice(0, 5),
      tokensPorResultado: rendimiento.tokensPorResultado,
    } : null,
    actividad: { hoy: (mensajes.get(MASTROPIERO, ahora - DIA) as { n: number }).n, semana: (mensajes.get(MASTROPIERO, ahora - 7 * DIA) as { n: number }).n },
    fragua: {
      abiertas: suyas.filter((f) => f.estado === 'abierta').map((f) => ({ id: f.id, titulo: f.titulo, prioridad: f.prioridad })),
      cerradas: suyas.filter((f) => f.estado !== 'abierta').length,
      seForja: !porQueNoSeForjaDestino('mastropiero'),
    },
    mcp: listarServidores(db, ahora),
    // Fragua #416: dónde puede actuar, superficie por superficie, con su estado de hoy.
    superficies: superficies(db),
    prompt: { fijo: todo.fijo, momento: todo.momento },
  }
}
