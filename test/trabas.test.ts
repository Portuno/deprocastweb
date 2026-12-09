import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { muestrear, textoTraba, trabasDe, type Perfil, type Traba } from '../src/trabas.ts'
import { anotarBloqueo, anotarTrabas, propuestaPorBloqueos } from '../src/autocritica.ts'

// Un perfil a mano: raíz → (idle) | entrada (src/servidor-app.ts) → reproceso (src/reproceso.ts) → all (SQLite, nativo)
const marco = (id: number, functionName: string, url: string, children: number[] = [], lineNumber = 9) => ({ id, callFrame: { functionName, url, lineNumber }, children })
const perfil = (secuencia: number[], dtMs = 10): Perfil => ({
  nodes: [
    marco(1, '(root)', '', [2, 3, 6]),
    marco(2, '(idle)', ''),
    marco(3, 'tic', 'file:///app/src/servidor-app.ts', [4], 99),
    marco(4, 'alEmpezarReproceso', 'file:///app/src/reproceso.ts', [5], 242),
    marco(5, 'all', ''),
    marco(6, '(garbage collector)', ''),
  ],
  samples: secuencia,
  timeDeltas: secuencia.map(() => dtMs * 1000),
})

test('#393: el tramo ocupado más largo dice en qué código propio estuvo (aunque la hoja sea SQLite) y desde dónde entró', () => {
  const p = perfil([2, 2, ...Array(150).fill(5), ...Array(30).fill(6), 2, ...Array(20).fill(5), 2])
  const t = trabasDe(p, 1000)
  assert.equal(t.length, 1, 'el tramo corto (200 ms) no cuenta')
  assert.equal(t[0].ms, 1800)
  assert.equal(t[0].codigo[0].donde, 'src/reproceso.ts:243 alEmpezarReproceso')
  assert.equal(t[0].codigo[0].pct, 83)
  assert.equal(t[0].codigo[1].donde, '(garbage collector)')
  assert.equal(t[0].entrada, 'src/servidor-app.ts:100 tic')
  assert.match(textoTraba(t[0]), /alEmpezarReproceso \(83 %\).*← desde src\/servidor-app\.ts:100 tic/)
})

test('#393: con el código de la traba, la propuesta nombra la función y no el paso que esperaba a la red', () => {
  const db = abrir(':memory:')
  const t = Date.parse('2026-12-09T10:00:00Z')
  for (let i = 0; i < 4; i++) anotarBloqueo(db, 3000 + i, ['reproceso', 'chat:turno'], t - i * 1000)
  const traba = (ms: number, donde: string): Traba => ({ ms, codigo: [{ donde, pct: 90 }], entrada: null })
  anotarTrabas(db, [traba(3001, 'src/linea.ts:50 cronicaDelMes'), traba(3003, 'src/linea.ts:50 cronicaDelMes'), traba(3002, 'src/linea.ts:50 cronicaDelMes'), traba(2999, 'src/bucles.ts:8 juntar')], t)
  const r = propuestaPorBloqueos(db, t + 1000)!
  const p = db.prepare('SELECT titulo, detalle, clave FROM propuestas WHERE id = ?').get(r.id) as any
  assert.match(p.titulo, /cronicaDelMes/)
  assert.equal(p.clave, 'bloqueo:src/linea.ts:50 cronicaDelMes')
  assert.match(p.detalle, /Código que corría: src\/linea\.ts:50 cronicaDelMes ×3.*src\/bucles\.ts:8 juntar ×1/)
  assert.match(p.detalle, /Pasos en marcha: reproceso ×4/)
})

test('#393: el muestreo de verdad ve una traba síncrona y la atribuye a su función', async () => {
  let vistas: Traba[] = []
  const apagar = await muestrear((t) => { vistas = t }, { ventanaMs: 600, intervaloUs: 1000, minMs: 150 })
  const { huboBloqueo } = await import('../src/trabas.ts')
  function trabarAPropósito() { const fin = performance.now() + 300; let x = 0; while (performance.now() < fin) x += Math.sqrt(x + 1); return x }
  await new Promise((ok) => setTimeout(ok, 50))
  trabarAPropósito()
  huboBloqueo()
  await new Promise((ok) => setTimeout(ok, 900))
  apagar()
  assert.ok(vistas.length >= 1, 'vio la traba')
  // El proceso de las pruebas tiene sus propias trabas (el reporter): la nuestra tiene que estar entre las vistas.
  const nuestra = vistas.find((t) => t.codigo.some((c) => /trabarAPropósito/.test(c.donde)))
  assert.ok(nuestra, JSON.stringify(vistas))
  assert.ok(nuestra.ms >= 150)
})
