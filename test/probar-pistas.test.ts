import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { argumentos, juzgar, leer, medir, parecido } from '../scripts/probar-pistas.ts'

const SR = 8000
/** Algo con el ritmo del habla: sílabas dentro de los turnos [desde, hasta], sobre un soplido de fondo. */
function habla(seg: number, turnos: [number, number][], semilla: number, fondo = 0.0005): Float32Array {
  let s = semilla
  const azar = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const silabas = Array.from({ length: seg * 5 }, () => (azar() < 0.25 ? 0 : 0.05 + azar() * 0.25))
  return Float32Array.from({ length: seg * SR }, (_, i) => {
    const t = i / SR, enTurno = turnos.some(([a, b]) => t >= a && t < b)
    return (azar() - 0.5) * fondo + (enTurno ? silabas[Math.floor(t * 5)] * Math.sin(2 * Math.PI * 180 * t) : 0)
  })
}
const EL: [number, number][] = [[1, 7], [15, 21]], IA: [number, number][] = [[8, 14], [22, 29]]
const suma = (a: Float32Array, b: Float32Array, k: number, retraso: number) => a.map((v, i) => v + k * (b[i - Math.round(retraso * SR)] ?? 0))

test('dos voces por turnos, cada una en su pista: funciona', () => {
  const r = juzgar(habla(30, EL, 7), habla(30, IA, 99))
  assert.deepEqual(r.problemas, [])
  assert.ok(r.ok && r.mic.voz > 5 && r.sis.voz > 5)
})

test('una pista muda, sin datos o con un zumbido parejo no pasa', () => {
  const el = habla(30, EL, 7)
  assert.match(juzgar(el, new Float32Array(30 * SR)).problemas.join(), /Sistema: grabó, pero es silencio/)
  assert.match(juzgar(el, new Float32Array()).problemas.join(), /Sistema: no llegó ningún dato/)
  assert.match(juzgar(new Float32Array(30 * SR), habla(30, IA, 99)).problemas.join(), /Micrófono: grabó, pero es silencio/)
  assert.equal(medir(Float32Array.from({ length: 30 * SR }, (_, i) => 0.1 * Math.sin(i / 10))).voz, 0)
  assert.equal(medir(habla(30, [], 5, 0.05)).voz, 0)
})

test('con parlantes, el micrófono oye a la IA y se avisa', () => {
  const ia = habla(30, IA, 99)
  assert.match(juzgar(suma(habla(30, EL, 7), ia, 0.6, 0.06), ia).problemas.join(), /auriculares/)
  assert.match(juzgar(suma(habla(30, [], 7), ia, 0.2, 0.06), ia).problemas.join(), /auriculares/)
})

test('el desfase entre pistas se mide', () => {
  const ia = habla(12, [[1, 11]], 99)
  const p = parecido(suma(habla(12, [], 7), ia, 0.4, 0.085), ia, -1, 1, SR / 200)
  assert.ok(p.r > 0.8 && Math.abs(p.desfase - 0.085) <= 0.01, JSON.stringify(p))
})

const hayFfmpeg = !spawnSync('ffmpeg', ['-version']).error
test('ffmpeg deja dos archivos alineados aunque el sistema arranque después', { skip: !hayFfmpeg }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pistas-'))
  try {
    // El mismo tono de 0,5 s; el del sistema viene con el reloj corrido 0,7 s, como si hubiera arrancado más tarde.
    const tono = (corrido: number) => ['-f', 'lavfi', '-i', `aevalsrc='0.3*sin(2*PI*440*t)*between(t,1,1.5)':s=48000:d=4,asetpts=PTS+${10 + corrido}/TB`]
    const isync = /-isync/.test(spawnSync('ffmpeg', ['-hide_banner', '-h', 'long'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout)
    if (!isync) return
    const r = spawnSync('ffmpeg', argumentos(tono(0), tono(0.7), dir, 3, true), { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const p = parecido(leer(path.join(dir, 'microfono.wav')), leer(path.join(dir, 'sistema.wav')), -1, 1, SR / 200)
    assert.ok(Math.abs(p.desfase + 0.7) <= 0.02, JSON.stringify(p))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('que él hable encima de la IA no se confunde con parlantes', () => {
  const r = juzgar(habla(30, [[1, 12], [20, 26]], 7), habla(30, IA, 99))
  assert.ok(r.ok, JSON.stringify(r))
})
