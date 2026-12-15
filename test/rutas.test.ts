import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Cada llamada de la pantalla a /api tiene que tener su ruta en el servidor. (Ya pasó: botones que respondían
 * «Ruta desconocida» porque la ruta nunca se escribió.) Se lee el código, no se levanta el servidor.
 */
test('rutas: todo lo que la pantalla pide a /api existe en el servidor', () => {
  const srv = fs.readFileSync('src/servidor-app.ts', 'utf8')
  const rutas = [...srv.matchAll(/\['(GET|POST)', (\/\^\\\/api.*?\$\/),/g)].map((m) => new Function(`return ${m[2]}`)() as RegExp)
  const crudas = [...srv.matchAll(/url\.pathname === '(\/api\/[^']+)'/g)].map((m) => m[1])
  const crudasRe = [...srv.matchAll(/\/\^\\\/api\\\/[^ ]*?\$\/\.exec\(url\.pathname\)/g)].map((m) => new Function(`return ${m[0].replace('.exec(url.pathname)', '')}`)() as RegExp)
  const faltan: string[] = []
  // Toda la carpeta web: la pantalla y los edificios con página propia (Fragua #428: la Academia, en web/academia/).
  const archivos: string[] = []
  const recorrer = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) recorrer(p); else if (p.endsWith('.js')) archivos.push(p) } }
  recorrer('web')
  assert.ok(archivos.some((a) => /academia[\\/]puente\.js$/.test(a)), 'mira también el puente de la Academia')
  for (const f of archivos) {
    const js = fs.readFileSync(f, 'utf8')
    for (const m of js.matchAll(/(?:\bapi\(|fetch\(|\.href = )\s*([`'])(\/[^`'\n]*?)\1/g)) {
      const crudo = m[2].split('?')[0]
      if (m[0].includes('.href') && !crudo.startsWith('/api')) continue // ir a una página (la portada), no un pedido
      if (/\$\{[^}]*$/.test(crudo)) continue // plantilla anidada: no se puede leer sin ejecutarla
      // Un ${…} puede ser un número, una clave («reporte_semanal») o una acción fija («aceptar», «sellar»):
      // alcanza con que alguna forma tenga ruta.
      const huecos = (crudo.match(/\$\{[^}]+\}/g) ?? []).length
      let combos: string[][] = [[]]
      for (let h = 0; h < huecos; h++) combos = combos.flatMap((c) => ['1', 'abc', 'aceptar', 'sellar'].map((x) => [...c, x]))
      const formas = combos.map((c) => {
        let k = 0
        const p = crudo.replace(/\$\{[^}]+\}/g, () => c[k++])
        return p.startsWith('/api') ? p : `/api${p}`
      })
      if (formas.every((p) => !p.startsWith('/api/') && p !== '/api')) continue
      const ok = formas.some((p) => rutas.some((r) => r.test(p)) || crudas.includes(p) || crudasRe.some((r) => r.test(p)) || p === '/api')
      if (!ok) faltan.push(`${formas[0]} (${f})`)
    }
  }
  assert.deepEqual(faltan, [])
})
