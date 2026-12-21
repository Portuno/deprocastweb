import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarModelo } from '../src/modelo.ts'
import { _probarQuema, estadoQuema, informeDeLaNoche, quemar } from '../src/quema.ts'

const T = Date.UTC(2026, 11, 22, 0, 30)
const audio = (id: string, nombre: string, modificado: string, tamano = 1000) => ({ id, nombre, mime: 'audio/mp4', tamano, modificado, link: `https://drive.google.com/file/d/${id}`, carpeta: null })

test('Fragua #450: la quema de noche transcribe, criba y cruza con los arquetipos, deja lo usable para mañana y respeta el presupuesto', async () => {
  const db = abrir(':memory:')
  db.prepare(`INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('quema_minutos', '10')`).run()
  ;(await import('../src/arquetipos.ts')).fijarFicha(db, 12, { oficio: 'Tesorero', maneja: 'plata, cuentas y presupuestos' })
  // Uno ya subido por Deprocast (un audio de Telegram): ya se transcribió al llegar, no se vuelve a quemar.
  db.prepare(`INSERT INTO drive_cola (archivo, nombre, mime, carpeta, origen, creado, file_id, hecho) VALUES ('x.ogg', 'x.ogg', 'audio/ogg', 'Audios', 'telegram', 0, 'telegram1', 1)`).run()
  const textos: Record<string, string> = {
    a1: 'Hablé con el contador: hay que cerrar el presupuesto de enero antes del viernes y pagar el monotributo.',
    a2: 'Ruido de fondo y una canción.',
    a3: 'Otra nota sobre cuentas.',
    grande: '',
  }
  _probarQuema({
    listar: async () => [audio('a1', 'Nota contador.m4a', '2026-12-20'), audio('a2', 'Bolsillo.m4a', '2026-12-19'), audio('a3', 'Cuentas.m4a', '2026-11-01'), audio('telegram1', 'tg.ogg', '2026-12-21'), audio('grande', 'Concierto.m4a', '2026-10-01', 900 * 1024 * 1024)],
    bajar: async (_db, id) => Buffer.from(id),
    transcribir: async (_db, datos) => ({ texto: textos[datos.toString()], segundos: 6 * 60 }),
  })
  const vistos: string[] = []
  _probarModelo(async (_l, o) => {
    const u = String((o.mensajes[1] as { content: unknown }).content)
    vistos.push(String((o.mensajes[0] as { content: unknown }).content))
    const d = u.includes('contador')
      ? { titulo: 'Cierre de enero con el contador', resumen: 'Presupuesto y monotributo.', valor: 10, arquetipos: [12, 99], para_manana: 'Cerrar el presupuesto de enero con el contador' }
      : { titulo: 'Ruido', resumen: 'Nada.', valor: 2, arquetipos: [], para_manana: null }
    return { texto: JSON.stringify(d), llamadas: [], razonamiento: null, modelo: 'm', tokens: 1 }
  })
  try {
    const r = await quemar(db, '2026-12-22', T)
    assert.ok(r)
    // Presupuesto de 10 min, audios de 6: entran dos (el primero ya dejó algo usable, así que no se estira).
    assert.equal(r.audios, 2)
    assert.equal(r.usables, 1)
    assert.match(vistos[0], /12: Tesorero — plata, cuentas y presupuestos/, 'la criba conoce sus arquetipos')
    const p = db.prepare(`SELECT titulo, fuente, peso, meta FROM corpus WHERE origen_id = 'drive-audio:a1'`).get() as { titulo: string; fuente: string; peso: number | null; meta: string }
    assert.equal(p.titulo, 'Cierre de enero con el contador')
    assert.equal(p.peso, null, 'el valor de la máquina no se hace pasar por su voto')
    assert.deepEqual(JSON.parse(p.meta).quema.arquetipos, [12], 'solo arquetipos que existen')
    assert.equal(JSON.parse(p.meta).quema.valor, 10)
    const tarea = db.prepare(`SELECT titulo, prioridad FROM propuestas WHERE destino = 'humanas'`).get() as { titulo: string; prioridad: string }
    assert.deepEqual({ ...tarea }, { titulo: 'Cerrar el presupuesto de enero con el contador', prioridad: 'alta' })
    const e = estadoQuema(db)
    assert.equal(e.hechos, 2)
    assert.equal(e.grandes, 0, 'el grande todavía no se tocó')
    assert.ok(!db.prepare(`SELECT 1 FROM quema_audios WHERE file_id = 'telegram1'`).get(), 'lo de Telegram no se anota')
    // La misma noche no se quema dos veces; el informe sale una vez, a la mañana.
    assert.equal(await quemar(db, '2026-12-22', T + 1000), null)
    const inf = informeDeLaNoche(db)!
    assert.match(inf, /La quema de anoche\*\*: 2 audios \(12 min\)/)
    assert.match(inf, /Para hoy:\n• Cerrar el presupuesto de enero con el contador \[#\d+\]/)
    assert.match(inf, /Lo mejor: «Nota contador\.m4a» \(10, Tesorero\)/)
    assert.equal(informeDeLaNoche(db), null)

    // Otra noche sin nada usable: estira hasta el doble y lo dice sin rellenar; el grande queda marcado.
    const r2 = await quemar(db, '2026-12-23', T + 86_400_000)
    assert.equal(r2!.usables, 0)
    assert.match(r2!.informe, /no dejó nada usable/)
    assert.equal(estadoQuema(db).grandes, 1)
  } finally {
    _probarQuema(null)
  }
})
