import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, fijarAjuste } from '../src/db.ts'
import { _probarModelo } from '../src/modelo.ts'
import { _probarCalendario } from '../src/calendario.ts'
import { _probarEscriba } from '../src/chat/index.ts'
import { HERRAMIENTAS, ejecutarHerramienta } from '../src/chat/herramientas.ts'
import { arrancarRun, leerRun, prepararRun, RunSinBandas } from '../src/misiones.ts'

process.env.GCAL_ICS_URLS = 'https://calendario.falso/ics'
_probarEscriba(async () => {})
_probarCalendario(async () => 'BEGIN:VCALENDAR\r\n\r\nEND:VCALENDAR')

/** El modelo de la run contesta lo que se le pase (una función por vuelta); el resto, nada. */
function modeloRun(vueltas: unknown[]) {
  let n = 0
  const vistos: string[] = []
  _probarModelo(async (_l, o) => {
    const sistema = String(o.mensajes[0].content)
    const usuario = String(o.mensajes.at(-1)!.content)
    let datos: unknown = null
    if (sistema.includes('armás una run')) { vistos.push(usuario); datos = vueltas[Math.min(n++, vueltas.length - 1)] }
    return { texto: datos ? JSON.stringify(datos) : '{}', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  return vistos
}
const bandas = (k: number) => ({ resumen: 'ok', misiones: Array.from({ length: k }, (_, i) => ({ titulo: `Tarea ${i + 1}`, detalle: 'paso', minutos: 12, categoria: 'escritura' })) })
const a = (h: number) => new Date(2026, 9, 7, h, 0).getTime()
const fallos = (db: ReturnType<typeof abrir>) => (db.prepare(`SELECT COUNT(*) AS n FROM errores`).get() as { n: number }).n

test('Fragua #399: sin bandas se reintenta acotado; si igual no hay, no es un error y la propuesta anterior queda', async () => {
  const db = abrir(':memory:')
  fijarAjuste(db, 'ciclo_bandas', '0')
  modeloRun([bandas(5)])
  const vieja = await prepararRun(db, {}, { ahora: a(9) })
  assert.equal(vieja.run.estado, 'propuesta')

  // Primera vuelta vacía, la segunda (acotada) trae bandas: la run sale.
  const vistos = modeloRun([{ misiones: [] }, bandas(3)])
  const segunda = await prepararRun(db, {}, { ahora: a(9) })
  assert.equal(segunda.misiones.length, 3)
  assert.match(vistos[1], /no dejó ninguna banda/)
  assert.equal(leerRun(db, vieja.run.id)!.estado, 'descartada', 'la nueva reemplaza a la anterior')

  // Las dos vueltas vacías: error tipado, y la propuesta que había sigue en pie.
  modeloRun([{ misiones: [] }])
  await assert.rejects(prepararRun(db, {}, { ahora: a(9) }), (e: unknown) => e instanceof RunSinBandas && /no propuso ninguna banda/.test(e.motivo))
  assert.equal(leerRun(db, segunda.run.id)!.estado, 'propuesta', 'la propuesta anterior no se pierde')

  // Desde el chat: no suma un fallo y devuelve un estado legible.
  const antes = fallos(db)
  const h = await ejecutarHerramienta(HERRAMIENTAS, 'preparar_run', JSON.stringify({ texto: 'una run' }), { db, conversacionId: null })
  assert.equal(h.ok, true)
  assert.equal((h.resultado as { sin_bandas: boolean }).sin_bandas, true)
  assert.ok((h.resultado as { motivo: string }).motivo)
  assert.equal(fallos(db), antes, 'no se registra como fallo')
})

test('Fragua #398: descartar una propuesta con una run en curso no cierra la run', async () => {
  const db = abrir(':memory:')
  fijarAjuste(db, 'ciclo_bandas', '0')
  modeloRun([bandas(4)])
  const { run } = await prepararRun(db, {}, { ahora: Date.now() })
  arrancarRun(db, run.id, Date.now(), { correr: false })
  // Otra propuesta (para mañana) mientras la de hoy corre.
  const otraId = Number(db.prepare(`INSERT INTO runs (fecha, inicio, fin, estado, pedido, fijos, agentes, resumen, modelo, creada_en)
    SELECT date(fecha, '+1 day'), inicio, fin, 'propuesta', pedido, fijos, agentes, resumen, modelo, creada_en FROM runs WHERE id = ?`).run(run.id).lastInsertRowid)
  const otra = { run: leerRun(db, otraId)! }
  assert.equal(leerRun(db, run.id)!.estado, 'en_curso')

  const ctx = { db, conversacionId: null }
  const r = await ejecutarHerramienta(HERRAMIENTAS, 'cerrar_run', JSON.stringify({ descartar: true }), ctx)
  assert.equal(r.ok, true)
  assert.equal((r.resultado as { descartada: number }).descartada, otra.run.id)
  assert.equal(leerRun(db, otra.run.id)!.estado, 'descartada')
  assert.equal(leerRun(db, run.id)!.estado, 'en_curso', 'la run en curso sigue')

  // Descartar con el id de la run en curso: no la toca ni tira error.
  const r2 = await ejecutarHerramienta(HERRAMIENTAS, 'cerrar_run', JSON.stringify({ descartar: true, id: run.id }), ctx)
  assert.equal(r2.ok, true)
  assert.match(String((r2.resultado as { aviso: string }).aviso), /no es una propuesta/)
  assert.equal(leerRun(db, run.id)!.estado, 'en_curso')
  // Sin más propuestas: lo dice, sin tocar nada.
  const r3 = await ejecutarHerramienta(HERRAMIENTAS, 'cerrar_run', JSON.stringify({ descartar: true }), ctx)
  assert.match(String((r3.resultado as { aviso: string }).aviso), /No hay ninguna propuesta/)
  assert.equal(leerRun(db, run.id)!.estado, 'en_curso')
})
