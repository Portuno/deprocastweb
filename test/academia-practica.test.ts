import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.TZ = 'Europe/Madrid'

const { abrir } = await import('../src/db.ts')
const ac = await import('../src/edificios/academia.ts')
const A = await import('../src/academia-practica.ts')

const T = new Date(2026, 11, 18, 10).getTime()
const nivel = (dom: string, n: number) => ({ nivel: n, examen: `Examen ${n}`, temas: [{ id: `${dom}.${n}.1`, texto: `tema ${n}` }] })
const preg = (dom: string, n: number, i: number) => ({ id: `${dom}.${n}.p${i}`, nivel: n, enunciado: `¿Pregunta ${i} de ${dom} ${n}?`, opciones: ['a', 'b', 'c', 'd'], correcta: i % 4, explicacion: `Porque ${i}` })
const CORPUS = {
  formato: 'gnosis', version: '0.3.0', escala: [1, 2, 3, 4, 5, 6].map((n) => ({ nivel: n, nombre: `N${n}` })),
  casas: [{ id: 'tierra', nombre: 'Tierra', dominios: ['huerta', 'electro'] }],
  dominios: [
    { id: 'huerta', nombre: 'Huerta de balcón: macetas', casa: 'tierra', panorama: { que: 'Cultivar' }, niveles: [1, 2, 3, 4, 5, 6].map((n) => nivel('huerta', n)), profundidad: { quantomos: [], preguntas: Array.from({ length: 10 }, (_, i) => preg('huerta', 1, i)) } },
    { id: 'electro', nombre: 'Electrónica', casa: 'tierra', panorama: { que: 'Circuitos' }, niveles: [1, 2, 3, 4, 5, 6].map((n) => nivel('electro', n)), profundidad: { quantomos: [], preguntas: [] } },
  ],
}

function preparar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academia-px-'))
  ac._probarDirAcademia(dir)
  fs.writeFileSync(path.join(dir, 'corpus.json'), JSON.stringify(CORPUS))
  ac._probarAvisoAcademia(async () => {})
  return abrir(':memory:')
}

test('Mobile · Academia: la tanda sale del mismo banco que la web (corpus, distractores mejorados y generadas)', () => {
  const db = preparar()
  ac.escribirDoc(db, 'curaduria/dist-huerta', { dist: { 'huerta.1.p0': { op: ['w', 'x', 'y', 'z'], c: 2 } } }, T)
  ac.escribirDoc(db, 'curaduria/banco-huerta', { preguntas: [
    { id: 'gen-1', dominio: 'huerta', nivel: 1, tipo: 'mc', q: '¿Generada uno?', op: ['1', '2', '3', '4'], c: 1, ex: 'e', mezclada: true },
    { id: 'gen-2', dominio: 'huerta', nivel: 1, tipo: 'mc', q: '¿Generada dos?', op: ['1', '2', '3', '4'], c: 3, ex: 'e', mezclada: true },
    { id: 'gen-vf', dominio: 'huerta', nivel: 1, tipo: 'vf', q: 'Verdadero o falso', v: true },
    { id: 'gen-3', dominio: 'huerta', nivel: 2, tipo: 'mc', q: '¿De otro nivel?', op: ['1', '2', '3', '4'], c: 0 },
  ] }, T)
  const b = A.banco(db, 'huerta', 1)
  assert.equal(b.length, 12)
  assert.deepEqual(b.find((x) => x.id === 'huerta.1.p0'), { id: 'huerta.1.p0', q: '¿Pregunta 0 de huerta 1?', ops: ['w', 'x', 'y', 'z'], c: 2, ex: 'Porque 0' })
  assert.ok(!b.some((x) => x.id === 'gen-vf' || x.id === 'gen-3'))
  const t = A.tanda(db)
  assert.equal(t.tema.dom, 'huerta')
  assert.equal(t.tema.nombre, 'Huerta de balcón')
  assert.equal(t.tema.n, 1)
  assert.equal(t.preguntas.length, 12)
  assert.equal(t.aprueba, 8)
  // Un nivel sin preguntas: no hay tanda (y en la nube se preparan de fondo).
  const vacio = A.tanda(db, { dom: 'electro', n: 1 })
  assert.equal(vacio.preguntas.length, 0)
  assert.equal(A.temas(db)[0].dominios.length, 2)
})

test('Mobile · Academia: aprobar en el teléfono queda en el perfil de la web, y la web con una pestaña vieja no lo pisa', () => {
  const db = preparar()
  // La web ya tenía algo.
  ac.escribirDoc(db, ac.RUTA_PERFIL, { formato: 'gnosis-perfil', dominios: { electro: { interes: 4 } }, practicas: [{ f: '2026-12-17', d: 'electro', n: 1, ok: 5, tot: 12 }], repaso: undefined }, T - 86_400_000)
  const vieja = JSON.parse(JSON.stringify(ac.leerDoc(db, ac.RUTA_PERFIL)))
  const items = A.banco(db, 'huerta', 1)
  const respuestas = items.map((x, i) => ({ id: x.id, ok: i < 9 }))
  assert.throws(() => A.anotarTanda(db, { dom: 'huerta', n: 1, respuestas: respuestas.map((r) => ({ ...r, ok: false })), aprobar: true }, T), /hacen falta 7/)
  const r = A.anotarTanda(db, { dom: 'huerta', n: 1, respuestas }, T)
  assert.equal(r.ok, 9)
  assert.equal(r.paso, true)
  const a = A.anotarTanda(db, { dom: 'huerta', n: 1, aprobar: true }, T + 1000)
  assert.equal(a.tema.verificado, 1)
  const p = ac.leerDoc(db, ac.RUTA_PERFIL)
  assert.deepEqual(p.examenes['huerta.1'], { fecha: '2026-12-18', ok: 9, tot: 10, modo: 'practica' })
  assert.equal(p.dominios.huerta.verificado, 1)
  assert.equal(p.dominios.electro.interes, 4, 'lo que había queda')
  assert.equal(p.resp['huerta.1.p0'].n, 1, 'un pedido rechazado no deja nada a medias')
  assert.deepEqual(p.pxUlt, { dom: 'huerta', n: 1 })
  // El evento para el resto de Deprocast.
  assert.ok((db.prepare(`SELECT COUNT(*) AS n FROM academia_eventos WHERE tipo = 'examen'`).get() as { n: number }).n >= 1)

  // La pestaña de la web abierta desde antes guarda su perfil viejo: no se pierde lo del teléfono.
  ac.escribirDoc(db, ac.RUTA_PERFIL, { ...vieja, dominios: { ...vieja.dominios, electro: { interes: 5 } } }, T + 2000)
  const q = ac.leerDoc(db, ac.RUTA_PERFIL)
  assert.equal(q.dominios.huerta.verificado, 1)
  assert.equal(q.dominios.electro.interes, 5)
  assert.equal(q.examenes['huerta.1'].ok, 9)
  assert.equal(q.practicas.length, 2)
  assert.equal(q.resp['huerta.1.p0'].n, 1)
  // Borrar el perfil en la web es a propósito.
  ac.escribirDoc(db, ac.RUTA_PERFIL, { formato: 'gnosis-perfil', dominios: {}, repaso: {} }, T + 3000)
  assert.deepEqual(ac.leerDoc(db, ac.RUTA_PERFIL).dominios, {})
})

test('Mobile · Academia: lo que falta se genera como en la web y queda en curaduria/banco-<dominio>', async () => {
  const db = preparar()
  A._probarGenerador(async (_db, pedido) => {
    assert.match(pedido, /Escribí 12 preguntas nuevas/)
    assert.match(pedido, /Dominio: Electrónica/)
    return JSON.stringify({ preguntas: Array.from({ length: 13 }, (_, i) => ({ q: `¿Electro ${i}?`, op: ['a', 'b', 'c', 'd'], c: 0, ex: 'x', tema: 'electro.1.1' })) })
  })
  assert.equal(await A.generarNivel(db, 'electro', 1, T), 13)
  const b = A.banco(db, 'electro', 1)
  assert.equal(b.length, 13)
  assert.ok(b.every((x) => x.ops[x.c] === 'a'), 'la correcta sigue siendo la correcta después de mezclar')
  assert.equal(A.tanda(db, { dom: 'electro', n: 1 }).preguntas.length, 12)
  assert.equal(await A.generarNivel(db, 'electro', 1, T), 0)
})
