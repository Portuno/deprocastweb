import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { abrir } from '../src/db.ts'
import { asegurarFuente, buscar, corregirPieza, insertar, leerPieza, listarPiezas, retirarPieza } from '../src/corpus.ts'
import { asegurarEntidad } from '../src/entidades.ts'
import { _probarHistoria, historiaDe } from '../src/takeout/nube.ts'

describe('una historia por proyecto y piezas que se retiran o corrigen (plan v34, #48)', () => {
  it('retirar: deja de aparecer, con su rastro; corregir: mismo id, el texto nuevo y la versión anterior guardada', () => {
    const db = abrir(':memory:')
    asegurarFuente(db, { id: 'pruebas', nombre: 'Pruebas', nivel: 'propia' })
    const a = insertar(db, { fuente: 'pruebas', titulo: 'El nombre del juego', contenido: 'El nombre con el que quiere salir es Huerta Club.' })!
    const b = insertar(db, { fuente: 'pruebas', titulo: 'Otra cosa', contenido: 'Algo sobre el juego y su nombre.' })!
    assert.equal(buscar(db, 'nombre juego', 10).length, 2)
    retirarPieza(db, a, 'Contradice su corrección: el nombre es Huerta Norte', 'operador')
    assert.deepEqual(buscar(db, 'nombre juego', 10).map((p) => p.id), [b], 'lo retirado no sale en la búsqueda')
    assert.ok(!listarPiezas(db, { q: 'nombre' }).piezas.some((p) => p.id === a), 'ni en el listado')
    assert.equal(listarPiezas(db, { estado: 'retirada' }).piezas[0].id, a, 'salvo que se pidan las retiradas')
    const meta = leerPieza(db, a)!.meta as any
    assert.equal(meta.retirada.motivo, 'Contradice su corrección: el nombre es Huerta Norte')

    const c = corregirPieza(db, b, 'Algo sobre el juego: se llama Huerta Norte.', 'el nombre correcto')
    assert.equal(c.id, b)
    assert.match(c.contenido, /Huerta Norte/)
    assert.equal((c.meta as any).versiones[0].antes, 'Algo sobre el juego y su nombre.')
  })

  it('la historia de un proyecto es una sola: se actualiza la que había y se retiran las de otros lotes o nombres viejos', async () => {
    const db = abrir(':memory:')
    const ent = asegurarEntidad(db, { tipo: 'proyecto', nombre: 'Huerta Norte', alias: ['Huerta Club'] })
    asegurarFuente(db, { id: 'takeout-historia', nombre: 'Historia de proyectos', nivel: 'investigacion' })
    const vieja1 = insertar(db, { fuente: 'takeout-historia', titulo: 'Historia de Huerta Norte', contenido: 'v1', origenId: `takeout:historia:lote-a:${ent}` })!
    const vieja2 = insertar(db, { fuente: 'takeout-historia', titulo: 'Historia de Huerta Club', contenido: 'con el nombre viejo', origenId: 'takeout:historia:lote-a:huerta-club' })!
    const prompts: string[] = []
    _probarHistoria(async (_db, sistema, usuario) => {
      prompts.push(sistema + usuario)
      return { eras: [{ desde: '2025-01', hasta: '2025-06', nombre: 'Arranque', como_era: 'Un juego de mesa.' }], hoy: 'Sale como Huerta Norte.', cambios: null, ideas_para_revisar: [], pregunta: '¿Cuándo lo probás?' }
    })
    const x = { nombre: 'Huerta Norte', entidad: ent, menciones: [{ fecha: '2025-02-01', titulo: 'charla', estado: 'idea', ideas: [], decisiones: [], pieza: vieja1 }] }
    await historiaDe(db, 'lote-b', x, false, Date.now())
    const vivas = db.prepare(`SELECT id, origen_id, contenido FROM corpus WHERE fuente = 'takeout-historia' AND estado != 'retirada'`).all() as { id: number; origen_id: string; contenido: string }[]
    assert.equal(vivas.length, 1, 'una sola historia viva')
    assert.equal(vivas[0].id, vieja1, 'se actualizó la que había (mismo id)')
    assert.equal(vivas[0].origen_id, `historia:e:${ent}`)
    assert.match(vivas[0].contenido, /Sale como Huerta Norte/)
    assert.equal(leerPieza(db, vieja2)!.estado, 'retirada', 'la del nombre viejo se retiró')
    assert.match(prompts[0], /correcciones y lo que te dijo hace poco MANDAN/)
    await historiaDe(db, 'lote-c', x, false, Date.now())
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus WHERE fuente = 'takeout-historia' AND estado != 'retirada'`).get() as { n: number }).n, 1, 'otro lote: sigue siendo una')

    // Fragua #174: si la historia se retiró, rehacerla no choca con su clave (la retirada la conserva).
    retirarPieza(db, vieja1, 'Mal generada', 'operador')
    await historiaDe(db, 'lote-d', x, false, Date.now())
    const nueva = db.prepare(`SELECT id, origen_id FROM corpus WHERE fuente = 'takeout-historia' AND estado != 'retirada'`).all() as { id: number; origen_id: string }[]
    assert.equal(nueva.length, 1)
    assert.equal(nueva[0].origen_id, `historia:e:${ent}`)
    assert.notEqual(nueva[0].id, vieja1, 'una pieza nueva; la retirada queda como estaba')
    await historiaDe(db, 'lote-e', x, false, Date.now())
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus WHERE fuente = 'takeout-historia' AND estado != 'retirada'`).get() as { n: number }).n, 1, 'reprocesar dos veces: una sola')
  })
})

describe('Fragua #402: la historia ante un rechazo por riesgo alto', () => {
  const corte = () => new Error('El modelo no devolvió un JSON válido: se cortó antes de cerrar el JSON (855 caracteres, termina en «…The request was rejected because it was considered high risk»)')
  const menciones = (n: number) => Array.from({ length: n }, (_, i) => ({ fecha: `2025-${String((i % 12) + 1).padStart(2, '0')}-01`, titulo: `charla ${i}`, estado: `estado ${'x'.repeat(300)}`, ideas: [], decisiones: [], pieza: 1 }))

  it('reintenta una vez con el motivo y la entrada recortada', async () => {
    const db = abrir(':memory:')
    const vistos: { sistema: string; usuario: string }[] = []
    _probarHistoria(async (_db, sistema, usuario) => {
      vistos.push({ sistema, usuario })
      if (vistos.length === 1) throw corte()
      return { eras: [], hoy: 'Sigue en pie.', cambios: null, ideas_para_revisar: [], pregunta: '' }
    })
    await historiaDe(db, 'lote', { nombre: 'Huerta', entidad: null, menciones: menciones(200) }, false, Date.now())
    assert.equal(vistos.length, 2)
    assert.match(vistos[1].sistema, /lo rechazó el filtro de riesgo/)
    assert.ok(vistos[1].usuario.length < vistos[0].usuario.length, 'la entrada va recortada')
    assert.match((db.prepare(`SELECT contenido FROM corpus WHERE titulo = 'Historia de Huerta'`).get() as any).contenido, /Sigue en pie/)
  })

  it('si vuelve a cortarse, la parte en tramos y junta lo que pasa; no queda como json_invalido', async () => {
    const db = abrir(':memory:')
    let n = 0
    _probarHistoria(async (_db, _s, usuario) => {
      n++
      if (!/tramo \d+ de/.test(usuario)) throw corte()
      if (/tramo 2 de/.test(usuario)) throw corte() // un tramo tampoco pasa: se saltea
      const t = Number(/tramo (\d+) de/.exec(usuario)![1])
      return { eras: [{ nombre: `Era ${t}`, desde: '2025', hasta: '2025', como_era: 'algo' }], hoy: `hoy ${t}`, cambios: null, ideas_para_revisar: [], pregunta: '' }
    })
    await historiaDe(db, 'lote', { nombre: 'Huerta', entidad: null, menciones: menciones(120) }, false, Date.now())
    assert.ok(n > 3, 'probó por tramos')
    const c = (db.prepare(`SELECT contenido FROM corpus WHERE titulo = 'Historia de Huerta'`).get() as any).contenido as string
    assert.match(c, /Era 1/)
    assert.doesNotMatch(c, /Era 2\*/)
    assert.match(c, /no pasaron el filtro de riesgo/)
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM errores WHERE codigo = 'json_invalido'`).get() as any).n, 0)
  })

  it('otro error que no es de riesgo sigue saliendo como antes', async () => {
    const db = abrir(':memory:')
    _probarHistoria(async () => { throw new Error('NaN caído') })
    await assert.rejects(historiaDe(db, 'lote', { nombre: 'Huerta', entidad: null, menciones: menciones(5) }, false, Date.now()), /NaN caído/)
  })
})
