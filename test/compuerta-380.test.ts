import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarModelo } from '../src/modelo.ts'

const T = Date.UTC(2026, 11, 21, 12)
const bueno = (i: number) => `Sobre la justicia, el juicio y el tribunal interior número ${i}: juzgar despacio, sentencia propia, equidad y criterio.`
const malo = (i: number) => `Resumen del partido ${i}: gol, tribuna, delantero, arquero, campeonato y fixture de la fecha.`

async function conEvidencia() {
  const db = abrir(':memory:')
  const { ingerir } = await import('../src/mastropiero.ts')
  ;(await import('../src/corpus.ts')).asegurarFuente(db, { id: 'feed', nombre: 'Feed', nivel: 'investigacion' })
  for (let i = 1; i <= 6; i++) {
    db.prepare('UPDATE corpus SET peso = 9 WHERE id = ?').run(ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: `Justicia ${i}`, contenido: bueno(i) }, T).corpusId)
    db.prepare('UPDATE corpus SET peso = 1 WHERE id = ?').run(ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: `Partido ${i}`, contenido: malo(i) }, T).corpusId)
  }
  return { db, ingerir }
}

test('#380: la Criba del 72 y los arquetipos son ejes de la matriz, con los polos que él votó', async () => {
  const { db, ingerir } = await conEvidencia()
  const c = await import('../src/compuerta.ts')
  // Una criba votada: el par «calma ↔ apuro» partido (6 contra 1); los otros ítems sin votar no dicen nada.
  const items = Array.from({ length: 72 }, (_, i) => `ítem ${i + 1}`)
  items[0] = 'Prefiero esperar con calma y paciencia antes de decidir'
  items[1] = 'Me lanzo con urgencia y apuro sin mirar'
  db.prepare(`INSERT INTO cribas72 (titulo, consigna, a1, a6, ejes, pares, items, creada) VALUES ('Prueba', 'Votá', 'nada', 'todo', '["Tiempo"]', ?, ?, 0)`)
    .run(JSON.stringify([[0, 'Ritmo', 1, 2]]), JSON.stringify(items))
  db.prepare(`INSERT INTO criba72_sesiones (criba_id, estado, votos, creada) VALUES (1, 'cerrada', '{"1":6,"2":1}', 0)`).run()
  ;(await import('../src/arquetipos.ts')).fijarFicha(db, 7, { oficio: 'Juez', maneja: 'juicios, sentencias y tribunales' })
  c.invalidarMatriz(db)
  const m = c.matriz(db, T)
  const eje = (id: string) => m.ejes.find((e) => e.id === id)!
  assert.ok(eje('criba').peso >= 0.15, 'su voto pesa aunque la evidencia no lo separe')
  assert.ok(eje('arquetipo').peso > 0, 'del Juez sella, y eso separa')

  const calma = ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: 'Nota', contenido: 'Conviene esperar con paciencia y calma antes de decidir cualquier cosa grande.' }, T + 1)
  const apuro = ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: 'Nota', contenido: 'Lanzate con urgencia, el apuro es la clave: sin mirar atrás.' }, T + 2)
  const pc = c.decidir(db, calma.corpusId, T + 3).posiciones.find((p) => p.eje === 'criba')!
  const pa = c.decidir(db, apuro.corpusId, T + 3).posiciones.find((p) => p.eje === 'criba')!
  assert.ok(pc.posicion > 0 && pa.posicion < 0, `${pc.posicion} / ${pa.posicion}`)
  assert.match(pc.polo, /Ritmo: como «Prefiero esperar con calma/)
  const juicio = ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: 'Juicio', contenido: 'La sentencia del tribunal tras el juicio.' }, T + 4)
  assert.match(c.decidir(db, juicio.corpusId, T + 5).posiciones.find((p) => p.eje === 'arquetipo')!.polo, /\(Juez\)/)
})

test('#380: lo que habla de algo sellado espera; si el modelo dice que lo contradice, vuelve a él con lo sellado enfrente y se le avisa', async () => {
  const antes = process.env.MASTRO_REPROCESO_LOCAL
  process.env.MASTRO_REPROCESO_LOCAL = '1'
  try {
    const { db, ingerir } = await conEvidencia()
    const c = await import('../src/compuerta.ts')
    const { leerTarea, reanudarIngesta } = await import('../src/bus.ts')
    const { crearQuantomo } = await import('../src/quantomos.ts')
    const sellada = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Sobre juzgar', contenido: bueno(50) }, T).corpusId
    const q = crearQuantomo(db, { texto: 'Juzgar despacio siempre: la sentencia apurada es injusta y el tribunal interior lo sabe.', piezaId: sellada }, T)!
    db.prepare(`UPDATE quantomos SET etapa = 'sellado', peso = 9 WHERE id = ?`).run(q)
    c.olvidarSellados(db)
    c.invalidarMatriz(db)

    const choca = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Juzgar rápido', contenido: 'Juzgar rápido es mejor: la sentencia apurada del tribunal interior suele ser la justa.' }, T + 10)
    assert.equal(choca.tarea.estado, 'en_espera', 'iba a pasar, pero habla de algo sellado')
    const otra = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Justicia', contenido: 'Juzgar despacio: la sentencia del tribunal interior con calma.' }, T + 11)
    assert.equal(otra.tarea.estado, 'en_espera')
    assert.equal(reanudarIngesta(db, {}, T + 12), 0, 'el reparto no suelta lo que espera la revisión')

    _probarModelo(async (_l, o) => {
      const usuario = String((o.mensajes[1] as { content: unknown }).content)
      const relacion = usuario.includes('Juzgar rápido') ? 'contradice' : 'refuerza'
      return { texto: JSON.stringify({ relaciones: [{ id: q, relacion, por_que: relacion === 'contradice' ? 'Una dice despacio, la otra rápido.' : '' }] }), llamadas: [], razonamiento: null, modelo: 'm', tokens: 1 }
    })
    const hs = await c.revisarChoques(db, T + 86_400_000)
    assert.deepEqual(hs.map((h) => h.corpusId), [choca.corpusId])
    assert.match(c.textoChoques(hs)!, /choca con algo que sellaste[\s\S]*Una dice despacio/)
    assert.equal(leerTarea(db, otra.tarea.id)!.estado, 'pendiente', 'la que no choca sigue sola')
    assert.equal(leerTarea(db, choca.tarea.id)!.estado, 'en_espera')
    const f = c.frontera(db).find((x) => x.id === choca.corpusId)!
    assert.equal(f.disputa, 'Choca con algo sellado')
    assert.equal(f.enfrente?.id, sellada)
    assert.equal(f.enfrente?.lado, 'sellada')
    assert.equal(f.choque?.porQue, 'Una dice despacio, la otra rápido.')
    // Rehacer la decisión no pierde el choque; él decide y manda.
    assert.equal(c.decidir(db, choca.corpusId, T + 2 * 86_400_000).salida, 'vuelve')
    c.decidirPieza(db, choca.corpusId, 'pasa', T + 2 * 86_400_000)
    assert.equal(leerTarea(db, choca.tarea.id)!.estado, 'pendiente')
  } finally {
    if (antes === undefined) delete process.env.MASTRO_REPROCESO_LOCAL; else process.env.MASTRO_REPROCESO_LOCAL = antes
  }
})

test('#380: sin la nube no se retiene nada por choque', async () => {
  const antes = process.env.MASTRO_REPROCESO_LOCAL
  delete process.env.MASTRO_REPROCESO_LOCAL
  try {
    if (process.env.MASTRO_NUBE === '1') return
    const { db } = await conEvidencia()
    const c = await import('../src/compuerta.ts')
    assert.equal(c.anotarChoques(db, 1, T), false)
  } finally {
    if (antes !== undefined) process.env.MASTRO_REPROCESO_LOCAL = antes
  }
})
