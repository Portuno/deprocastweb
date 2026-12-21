import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
// Fragua #477: el timbre sobre un mp3 de verdad (como los de kokoro). Necesita ffmpeg (la nube lo tiene); si no hay, se saltea.
const { timbrarMp3 } = await import('../src/timbre-audio.ts')
let hay = true
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }) } catch { hay = false }

test('#477 un mp3 sale con el timbre, sigue siendo mp3 y dura lo mismo', { skip: !hay && 'sin ffmpeg' }, async () => {
  const mp3 = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=180:duration=1.5', '-ar', '24000', '-ac', '1', '-c:a', 'libmp3lame', '-f', 'mp3', 'pipe:1'])
  const y = await timbrarMp3(mp3, 'centinela', 1)
  assert.notDeepEqual(y, mp3)
  assert.ok(y[0] === 0xff || y.subarray(0, 3).toString() === 'ID3', 'mp3')
  const dur = (b: Buffer) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', '24000', 'pipe:1'], { input: b }).length / 48000
  assert.ok(Math.abs(dur(y) - dur(mp3)) < 0.15, `${dur(y)} vs ${dur(mp3)}`)
  assert.equal(await timbrarMp3(mp3, 'natural'), mp3)
})
