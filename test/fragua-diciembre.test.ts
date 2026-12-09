import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarModelo, pedirJson, RechazoPorRiesgo } from '../src/modelo.ts'
import { clasificar } from '../src/fallos.ts'
import { historiaSinRechazo } from '../src/takeout/nube.ts'

// ─── #402: la historia que el proveedor rechaza por riesgo alto ─────────

test('#402: un JSON cortado por «high risk» es un rechazo (no se repite igual ni cuenta como JSON inválido)', async () => {
  const db = abrir(':memory:')
  let llamadas = 0
  _probarModelo(async () => { llamadas++; return { texto: '{"eras": [{"nombre": "Arranque", "como_era": "…The request was rejected because it was considered high risk', modelo: 'x', tokens: 10 } as any })
  try {
    await assert.rejects(pedirJson({ db, clase: 'mastropiero', agenteId: 'takeout' }, 'sis', 'usu'), (e) => e instanceof RechazoPorRiesgo)
    assert.equal(llamadas, 1, 'no se pide lo mismo dos veces')
    const e = new RechazoPorRiesgo('…considered high risk')
    assert.equal(clasificar(e.message).codigo, 'rechazo_riesgo')
    assert.equal(clasificar(e.message).ajeno, true)
  } finally { _probarModelo(async () => { throw new Error('sin modelo') }) }
})

test('#402: rechazada entera, se reintenta con lo reciente y sin lo crudo; si sigue, por tramos, juntando lo que sale', async () => {
  const ms = Array.from({ length: 8 }, (_, i) => ({ fecha: `2025-0${i + 1}-01`, titulo: `m${i}`, estado: i === 1 ? 'PROBLEMA' : 'ok', ideas: [], decisiones: [], pieza: i }))
  const pedidos: { n: number; hoy: string; nota?: string }[] = []
  // El proveedor rechaza todo lo que incluye la mención «PROBLEMA» (la segunda) y lo que lleva el material crudo.
  const pedir = async (xs: typeof ms, hoy: string, nota?: string) => {
    pedidos.push({ n: xs.length, hoy, nota })
    if (xs.some((m) => m.estado === 'PROBLEMA') || hoy.includes('crudo:')) throw new RechazoPorRiesgo('considered high risk')
    return { eras: [{ nombre: `de ${xs[0].fecha}` }], ideas_para_revisar: [{ idea: xs[0].titulo }], hoy: `hoy ${xs.at(-1)!.fecha}`, cambios: null, pregunta: '¿y?' }
  }
  // Con la mitad reciente alcanza: la segunda vuelta sale sin tramos.
  const d1 = await historiaSinRechazo(ms, 'crudo: algo', pedir)
  assert.equal(pedidos.length, 2)
  assert.equal(pedidos[1].n, 4)
  assert.doesNotMatch(pedidos[1].hoy, /crudo/)
  assert.equal(d1.hoy, 'hoy 2025-08-01')
  // Si la mitad reciente también trae el problema: por tramos; el tramo rechazado se saltea y se junta el resto.
  pedidos.length = 0
  const ms2 = ms.map((m, i) => ({ ...m, estado: i === 6 ? 'PROBLEMA' : 'ok' }))
  const d2 = await historiaSinRechazo(ms2, 'nada', pedir)
  assert.equal(pedidos.length, 2 + 4)
  assert.deepEqual(d2.eras.map((e: any) => e.nombre), ['de 2025-01-01', 'de 2025-03-01', 'de 2025-05-01'])
  assert.equal(d2.hoy, 'hoy 2025-06-01', 'el hoy sale del último tramo que salió')
  // Si no sale ninguno, sigue el rechazo.
  await assert.rejects(historiaSinRechazo(ms.map((m) => ({ ...m, estado: 'PROBLEMA' })), 'x', pedir), (e) => e instanceof RechazoPorRiesgo)
  // Otro error no se tapa.
  await assert.rejects(historiaSinRechazo(ms, 'x', async () => { throw new Error('402 sin saldo') }), /sin saldo/)
})
