import { test } from 'node:test'
import assert from 'node:assert/strict'
// Fragua #477: los timbres de las voces (robóticos, sci-fi) suenan igual en la nube y en el teléfono.
const T = await import('../src/timbres.ts')
const sr = 24000

/** Una «voz» de prueba: 140 Hz con armónicos y sílabas. */
function voz(seg = 1): Int16Array {
  const n = sr * seg, x = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const env = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t)
    let v = 0
    for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * 140 * (1 + 0.05 * Math.sin(3 * t)) * h * t) / h
    x[i] = Math.round(env * v * 6000)
  }
  return x
}
const rms = (x: Int16Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / Math.max(1, x.length))

test('#477 natural no toca el audio; un timbre desconocido es natural', () => {
  const x = voz(0.2)
  assert.equal(T.aplicarTimbrePcm(x, sr, 'natural'), x)
  assert.equal(T.timbreDe('no-existe').id, 'natural')
  assert.equal(T.crearProcesador('automata', sr, 0).neutro, true)
})

test('#477 cada timbre cambia la voz, conserva la duración y no se satura ni se apaga', () => {
  const x = voz(1)
  for (const t of T.TIMBRES.filter((t) => t.id !== 'natural')) {
    const y = T.aplicarTimbrePcm(x, sr, t.id)
    assert.ok(Math.abs(y.length - x.length) <= 2048, `${t.id}: largo ${y.length}`)
    const r = rms(y)
    assert.ok(r > rms(x) * 0.2 && r < 32767 * 0.9, `${t.id}: nivel ${r}`)
    let dif = 0
    for (let i = 0; i < Math.min(x.length, y.length); i++) dif += Math.abs(x[i] - y[i])
    assert.ok(dif / x.length > 200, `${t.id}: casi no cambió`)
    assert.ok(t.actitud, `${t.id}: sin actitud para la llamada`)
  }
})

test('#477 en streaming (pedazos de la llamada) sale lo mismo que de una vez', () => {
  const x = voz(0.5)
  const entero = T.aplicarTimbrePcm(x, sr, 'enjambre')
  const p = T.crearProcesador('enjambre', sr)
  const partes: number[] = []
  for (let i = 0; i < x.length; i += 977) partes.push(...p.procesar(x.subarray(i, i + 977)))
  partes.push(...p.terminar())
  assert.deepEqual(Int16Array.from(partes), entero)
})

test('#477 el autómata deja la voz en una sola nota (el zumbido parejo del robot)', () => {
  // La voz sube y baja (vibrato de 140 Hz ± 5 %); el robot la deja en un periodo fijo: la autocorrelación lo muestra.
  const y = T.aplicarTimbrePcm(voz(1), sr, 'automata')
  const tramo = y.subarray(6000, 18000)
  let mejor = 0, lag = 0
  for (let l = 100; l < 600; l++) {
    let s = 0
    for (let i = 0; i + l < tramo.length; i++) s += tramo[i] * tramo[i + l]
    if (s > mejor) { mejor = s; lag = l }
  }
  assert.ok(Math.abs(lag - 256) <= 3 || Math.abs(lag - 512) <= 3, `periodo ${lag}`)
})

test('#477 base64 ida y vuelta (el teléfono recibe la voz así)', () => {
  const x = Int16Array.from([0, 1, -1, 32767, -32768, 1234, -4321])
  const b = T.pcmABase64(x)
  assert.equal(b, Buffer.from(x.buffer).toString('base64'))
  assert.deepEqual(T.pcmDeBase64(b), x)
  assert.deepEqual(T.pcmDeBase64(Buffer.from(Int16Array.from([5, -6]).buffer).toString('base64')), Int16Array.from([5, -6]))
})
