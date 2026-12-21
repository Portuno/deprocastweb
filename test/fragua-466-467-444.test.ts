import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.MASTRO_CARGAS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-467-'))
process.env.MASTRO_SIN_FIRECRAWL = '1'
process.env.GCAL_ICS_URLS = 'https://calendario.falso/ics'

const { abrir } = await import('../src/db.ts')
const { _probarModelo } = await import('../src/modelo.ts')
const { _probarCalendario } = await import('../src/calendario.ts')
const { _probarLector } = await import('../src/lector/index.ts')
const chat = await import('../src/chat/index.ts')
const tg = await import('../src/telegram.ts')
const { gruposDelMensaje, HERRAMIENTAS, ejecutarHerramienta } = await import('../src/chat/herramientas.ts')

_probarCalendario(async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
chat._probarEscriba(async () => {})

function bot() {
  const enviados: any[] = []
  let n = 100
  tg._probarTelegram({
    esperar: async () => {},
    pedir: async (metodo, cuerpo) => { const id = ++n; if (/^(sendMessage|editMessageText)$/.test(metodo)) enviados.push({ metodo, id, ...cuerpo }); return { ok: true, result: { message_id: id } } },
    mandarArchivo: async () => ({ ok: true }),
    hablar: async (t) => Buffer.from(`voz:${t}`),
    separarNota: async () => null,
  })
  process.env.TELEGRAM_BOT_TOKEN = 'falso'
  process.env.TELEGRAM_CHAT_ID = '42'
  const yo = (text: string) => ({ message: { chat: { id: 42 }, message_id: 1, text } })
  return { enviados, yo }
}

test('Fragua #467: un link con un pedido llega al modelo como pedido, con el texto de la página, y se contesta', async () => {
  const db = abrir(':memory:')
  const { enviados, yo } = bot()
  _probarLector(async () => new Response('<html><head><title>A100</title></head><body><main><h1>A100</h1><p>Una comunidad que arma proyectos de cien días con talleres, mentorías y retos semanales para emprender.</p></main></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }))
  const vistos: string[] = []
  _probarModelo(async (_l, o) => { vistos.push(String((o.mensajes.at(-1) as any).content)); return { texto: '1. Un taller de cien días.\n2. Un reto semanal.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 } })

  await tg.procesarActualizacion(db, yo('https://a100.es tirame 6 ideas para hacer'))
  const turno = vistos.find((v) => /me pidió/.test(v))
  assert.ok(turno, 'el turno lleva el pedido')
  assert.match(turno!, /me pidió: «tirame 6 ideas para hacer»/)
  assert.match(turno!, /no alcanza con avisar que se guardó/)
  assert.match(turno!, /proyectos de cien días/, 'el texto de la página viaja en el turno')
  assert.ok(enviados.some((e) => /Un taller de cien días/.test(e.text)), 'la respuesta sale por el canal')

  // Un link solo (o con una etiqueta) sigue siendo «te comparto esto».
  assert.equal(tg.pideAlgo(''), false)
  assert.equal(tg.pideAlgo('A100'), false)
  assert.equal(tg.pideAlgo('tirame 6 ideas'), true)
  assert.equal(tg.pideAlgo('¿sirve?'), true)
  assert.equal(tg.pideAlgo('resumime'), true)
  assert.equal(tg.pideAlgo('para leer después tranquilo'), true)
})

test('Fragua #467: un mensaje que entra a un turno empezado por otra superficie (la app, un encargo) igual se contesta por el canal', async () => {
  const db = abrir(':memory:')
  const { enviados, yo } = bot()
  let soltar: () => void = () => {}
  const compuerta = new Promise<void>((ok) => { soltar = ok })
  let llamadas = 0
  _probarModelo(async () => {
    llamadas++
    if (llamadas === 1) await compuerta
    return { texto: llamadas === 1 ? 'Lo de la app, hecho.' : 'Y lo tuyo de Telegram también: acá van las ideas.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  const cid = chat.conversacionHoy(db).id
  const deLaApp = chat.enviar(db, cid, 'Ordename la semana, desde la app')
  await new Promise((ok) => setTimeout(ok, 20))
  assert.equal(chat.estaPensando(cid), true)

  // Llega por Telegram mientras la app espera su respuesta: el canal no se queda esperando (sigue escuchando).
  await tg.procesarActualizacion(db, yo('¿Y qué pasó con lo otro que te pedí ayer a la tarde?'))
  assert.equal(enviados.length, 0, 'todavía no hay respuesta')

  soltar()
  await deLaApp
  await chat.esperarFinDeTurno(cid)
  await new Promise((ok) => setTimeout(ok, 20))
  const salio = enviados.map((e) => e.text).join('\n')
  assert.match(salio, /lo tuyo de Telegram también/, 'la respuesta del turno ajeno sale por Telegram')
  assert.equal(enviados.filter((e) => /lo tuyo de Telegram/.test(e.text)).length, 1, 'una sola vez')
})

test('Fragua #466: un envío que no sale ni con los reintentos no frena el turno; sale con un aviso cuando Telegram vuelve', async () => {
  const enviados: any[] = []
  let caido = true
  let intentos = 0
  tg._probarTelegram({
    esperar: async () => {},
    pedir: async (metodo, cuerpo) => {
      if (metodo !== 'sendMessage') return { ok: true, result: [] }
      intentos++
      if (caido) throw new Error('The operation was aborted due to timeout')
      enviados.push(cuerpo)
      return { ok: true, result: { message_id: enviados.length } }
    },
  })
  process.env.TELEGRAM_BOT_TOKEN = 'falso'
  process.env.TELEGRAM_CHAT_ID = '42'
  const errores: string[] = []
  const antes = console.error
  console.error = (...xs: unknown[]) => { errores.push(xs.join(' ')) }
  try {
    const id = await tg.decir('Un mensaje largo que tenía que llegar justo cuando Telegram se cayó por un rato.')
    assert.equal(id, null, 'no tira: el turno sigue')
    assert.equal(intentos, 1 + tg.ESPERAS_REINTENTO.length, 'tres reintentos con espera creciente')
    assert.deepEqual(tg.ESPERAS_REINTENTO, [1500, 4000, 10_000])
    assert.match(errores.join('\n'), /sendMessage no salió tras 4 intentos: The operation was aborted due to timeout/)
    assert.equal(tg.pendientesTelegram(), 1)

    caido = false
    assert.equal(await tg.entregarPendientes(), 1)
    assert.match(enviados[0].text, /Esto no te llegó por un corte de Telegram/)
    assert.match(enviados[1].text, /tenía que llegar justo cuando Telegram se cayó/)
    assert.equal(tg.pendientesTelegram(), 0)
  } finally {
    console.error = antes
  }

  // El long polling pide 25 s y espera 40; un envío espera 20 (antes, 65 todo).
  assert.equal(tg.plazoTelegram('getUpdates', { timeout: 25 }), 40_000)
  assert.equal(tg.plazoTelegram('sendMessage', {}), 20_000)
})

test('Fragua #444: «las telemetrías» trae las herramientas del cuerpo y del teléfono, y ver_telemetria lee todo junto sin inventar ceros', async () => {
  for (const m of ['¿cómo vengo con las telemetrías?', 'mirá mis métricas de hoy', 'cuánto usé el celu', '¿cómo vengo hoy?']) assert.ok(gruposDelMensaje(m).includes('salud'), m)
  const db = abrir(':memory:')
  const r: any = (await ejecutarHerramienta(HERRAMIENTAS, 'ver_telemetria', '{}', { db, conversacionId: null } as any)).resultado
  assert.match(r.telefono, /nunca mandó telemetría/)
  assert.match(r.uso.sinDatos, /no mandó uso/)
  assert.match(r.actividad.sinDatos, /Sin pasos/)
  assert.ok(r.salud && !r.salud.error, JSON.stringify(r.salud))

  const { ultimoEnvioTelefono } = await import('../src/telemetria.ts')
  const { usoDelDia } = await import('../src/uso-telefono.ts')
  usoDelDia(db) // crea la tabla
  db.prepare(`INSERT INTO uso_telefono (fecha, fuente, pantalla_min, desbloqueos, apps, actualizado) VALUES (?, 'movil', 95, 40, '[]', ?)`).run(new Date().toISOString().slice(0, 10), Date.now() - 3 * 3_600_000)
  assert.equal(ultimoEnvioTelefono(db)?.hace, 'hace 3 h')
})
