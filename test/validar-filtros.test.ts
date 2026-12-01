import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { sugerirMovimiento } from '../src/finanzas.ts'
import { exportarValidacion, resolverBandeja, tandaFiltrada } from '../src/sombra.ts'

const DIA = 86_400_000
function sembrar() {
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT INTO memoria (texto, tipo, fecha, estado, creada_por, creada_en, revisada) VALUES (?, 'hecho', '2026-11-20', 'vigente', 'escriba', ?, 0)`)
  // 12 recuerdos de días distintos (más que los 8 de la pantalla: el más viejo tiene que aparecer igual).
  for (let i = 0; i < 12; i++) ins.run(`Recuerdo ${i}`, 1_700_000_000_000 + i * DIA)
  sugerirMovimiento(db, { monto: -10, descripcion: 'Café' })
  return db
}

test('Mobile 2.7 · validar con filtros: los tipos que hay (con cuántos), solo los elegidos, y por fecha (también lo más viejo)', () => {
  const db = sembrar()
  const todo = tandaFiltrada(db, { n: 30 })
  assert.deepEqual(todo.tipos.map((x) => x.tipo).sort(), ['monto', 'recuerdo'])
  assert.equal(todo.tipos.find((x) => x.tipo === 'recuerdo')!.n, 12)
  const solo = tandaFiltrada(db, { n: 30, tipos: ['recuerdo'], orden: 'peso' })
  assert.ok(solo.tarjetas.every((t) => t.tipo === 'recuerdo'))
  assert.equal(solo.filtrado, 12)
  const viejo = tandaFiltrada(db, { n: 3, tipos: ['recuerdo'], orden: 'viejo' })
  assert.deepEqual(viejo.tarjetas.map((t) => t.texto), ['Recuerdo 0', 'Recuerdo 1', 'Recuerdo 2'], 'lo más viejo, aunque no esté entre los 8 de la pantalla')
  const nuevo = tandaFiltrada(db, { n: 2, tipos: ['recuerdo'], orden: 'nuevo' })
  assert.deepEqual(nuevo.tarjetas.map((t) => t.texto), ['Recuerdo 11', 'Recuerdo 10'])
  let k = 0
  const azar = tandaFiltrada(db, { n: 30, tipos: ['recuerdo'], orden: 'azar' }, Date.now(), () => (k++ % 7) / 7)
  assert.equal(azar.tarjetas.length, 12)
  assert.notDeepEqual(azar.tarjetas.map((t) => t.texto), viejo.tarjetas.map((t) => t.texto).concat())
  assert.equal(tandaFiltrada(db, { orden: 'cualquiera' }).orden, 'variado', 'un orden raro vuelve al de siempre (variado)')
})

test('Mobile 2.7 · exportar: lo cribado por un lado, lo que falta por el otro, y el resumen por tipo', async () => {
  const db = sembrar()
  const r0 = tandaFiltrada(db, { n: 1, tipos: ['recuerdo'], orden: 'viejo' }).tarjetas[0]
  await resolverBandeja(db, 'recuerdo', r0.id, 'descartar', Date.now(), { texto: r0.texto, via: 'prueba' })
  const x = exportarValidacion(db)
  assert.equal(x.pendientes.filter((p) => p.tipo === 'recuerdo').length, 11)
  assert.ok(x.pendientes.every((p) => 'en' in p))
  assert.equal(x.resumen.recuerdo.pendientes, 11)
  assert.equal(x.resumen.monto.pendientes, 1)
  assert.ok(Array.isArray(x.cribadas))
  assert.deepEqual(x.validadas.map((v: any) => [v.tipo, v.accion, v.texto, v.via]), [['recuerdo', 'descartar', 'Recuerdo 0', 'prueba']])
  assert.equal(x.resumen.recuerdo.rechazadas, 1)
})

test('Mobile 2.10 · tandas de 12, variadas: mezcla tipos, no repite lo recién visto y no junta dos casi iguales', async () => {
  const { elegirVariado, parecido, palabrasDe } = await import('../src/sombra.ts')
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT INTO memoria (texto, tipo, fecha, estado, creada_por, creada_en, revisada) VALUES (?, 'hecho', '2026-11-20', 'vigente', 'escriba', ?, 0)`)
  // 30 recuerdos casi iguales (como los de una pasada del escriba) y 10 distintos.
  for (let i = 0; i < 30; i++) ins.run(`Lautaro trabaja como desarrollador en Valencia los martes ${i}`, 1_700_000_000_000 + i)
  const temas = ['Le gusta el café de especialidad', 'Corre los domingos por el río', 'Estudia chino mandarín', 'Toca la guitarra eléctrica', 'Quiere mudarse a Lisboa', 'Lee novelas de ciencia ficción', 'Ahorra para una moto', 'Cocina pasta casera', 'Juega al ajedrez online', 'Medita antes de dormir']
  for (const [i, t] of temas.entries()) ins.run(t, 1_600_000_000_000 + i)
  for (let i = 0; i < 6; i++) sugerirMovimiento(db, { monto: -(i + 1), descripcion: `Gasto ${['súper', 'bus', 'cine', 'farmacia', 'libro', 'regalo'][i]}` })
  let k = 0
  const azar = () => ((k = (k * 9301 + 49297) % 233280) / 233280)
  const t1 = tandaFiltrada(db, { anotar: true }, Date.now(), azar)
  assert.equal(t1.orden, 'variado', 'el orden por defecto')
  assert.equal(t1.tarjetas.length, 12, 'tandas de 12')
  assert.ok(new Set(t1.tarjetas.map((t) => t.tipo)).size === 2, 'mezcla los tipos')
  const casi = t1.tarjetas.filter((t) => t.texto.startsWith('Lautaro trabaja como desarrollador'))
  assert.ok(casi.length <= 1, `no junta casi iguales: ${casi.length}`)
  const t2 = tandaFiltrada(db, { anotar: true }, Date.now() + 60_000, azar)
  const repetidas = t2.tarjetas.filter((t) => t1.tarjetas.some((x) => x.tipo === t.tipo && x.id === t.id))
  assert.ok(repetidas.length <= 2, `lo recién visto no vuelve: ${repetidas.length}`)
  assert.ok(parecido(palabrasDe('Corre los domingos por el río'), palabrasDe('corre los domingos por el rio')) === 1)
  assert.equal(elegirVariado([], 12, new Set(), Math.random).length, 0)
})

test('Mobile 2.11 · las casi iguales viajan con la tarjeta («×N parecidas») en vez de aparecer de a una', async () => {
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT INTO memoria (texto, tipo, fecha, estado, creada_por, creada_en, revisada) VALUES (?, 'hecho', '2026-11-20', 'vigente', 'escriba', ?, 0)`)
  for (let i = 0; i < 8; i++) ins.run(`Lautaro trabaja como desarrollador en Valencia los martes ${i}`, 1_700_000_000_000 + i)
  ins.run('Le gusta el café de especialidad', 1_600_000_000_000)
  const t = tandaFiltrada(db, { tipos: ['recuerdo'] })
  const grande = t.tarjetas.find((x) => x.texto.startsWith('Lautaro trabaja'))!
  assert.equal(grande.parecidas?.length, 7, 'las otras 7 viajan con ella')
  assert.equal(t.tarjetas.length, 2, 'una tarjeta por cosa distinta')
  const { resolverLote } = await import('../src/sombra.ts')
  const r = await resolverLote(db, [grande, ...grande.parecidas!].map((x) => ({ tipo: 'recuerdo', id: x.id, accion: 'descartar' })))
  assert.equal(r.hechas, 8)
  assert.equal(tandaFiltrada(db, { tipos: ['recuerdo'] }).tarjetas.length, 1, 'quedó solo el café')
})

test('Mobile 2.11 · comentar una tarjeta: queda como pieza propia vinculada a lo que nombra (@persona, #proyecto)', async () => {
  const { comentarTarjeta } = await import('../src/sombra.ts')
  const { asegurarEntidad } = await import('../src/entidades.ts')
  const db = abrir(':memory:')
  const ana = asegurarEntidad(db, { tipo: 'persona', nombre: 'Ana' })
  const huerta = asegurarEntidad(db, { tipo: 'proyecto', nombre: 'Huerta' })
  const c = await comentarTarjeta(db, { tipo: 'recuerdo', ref: 4, texto: 'Esto lo dijo @Ana, no yo; va para #Huerta', sobre: 'Le gusta sembrar tomates' })
  assert.deepEqual(c.entidades.map((e) => e.id).sort(), [ana, huerta].sort())
  const p = db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(c.pieza) as { contenido: string }
  assert.match(p.contenido, /> Sobre: Le gusta sembrar tomates/)
  const ce = db.prepare('SELECT entidad_id FROM corpus_entidades WHERE pieza_id = ?').all(c.pieza) as { entidad_id: number }[]
  assert.equal(ce.length, 2, 'la pieza queda vinculada')
  await assert.rejects(comentarTarjeta(db, { tipo: 'recuerdo', ref: 4, texto: '  ' }))
})
