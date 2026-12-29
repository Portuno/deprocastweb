/**
 * La rueda de las emociones: 6 primarias (el centro), sus emociones (el anillo del medio) y los matices de cada una (el
 * de afuera). Es el vocabulario con el que se estiman los sentimientos en lo grabado (rollos.ts): el modelo solo puede
 * usar palabras de la rueda, y lo que no llega a 100 es neutro.
 */
export const RUEDA: Record<string, Record<string, [string, string]>> = {
  ira: { herido: ['apenado', 'devastado'], amenazado: ['atacado', 'celoso'], 'lleno de odio': ['resentido', 'ultrajado'], loco: ['furioso', 'rabioso'], agresivo: ['provocador', 'hostil'], frustrado: ['enfurecido', 'irritado'], distante: ['introvertido', 'desconfiado'], crítico: ['escéptico', 'sarcástico'] },
  asco: { disconforme: ['moralista', 'reacio'], decepcionado: ['repugnante', 'revoltoso'], horrible: ['asco', 'odioso'], abstinencia: ['aversión', 'vacilante'] },
  tristeza: { culpable: ['arrepentido', 'avergonzado'], abandonado: ['ignorado', 'victimizado'], desesperado: ['desvalido', 'vulnerable'], deprimido: ['melancólico', 'vacío'], solo: ['desamparado', 'aislado'], aburrido: ['apático', 'indiferente'] },
  felicidad: { optimista: ['inspirado', 'abierto'], íntimo: ['bromista', 'sensible'], pacífico: ['esperanzado', 'cariñoso'], poderoso: ['provocativo', 'valiente'], aceptado: ['satisfecho', 'respetado'], orgulloso: ['seguro', 'importante'], interesado: ['curioso', 'entretenido'], alegre: ['eufórico', 'liberado'] },
  sorpresa: { entusiasmado: ['enérgico', 'entusiasta'], asombrado: ['impresionado', 'estupefacto'], confundido: ['perplejo', 'desilusionado'], sorprendido: ['abatido', 'conmocionado'] },
  miedo: { asustado: ['aterrado', 'espantado'], ansioso: ['agobiado', 'preocupado'], inseguro: ['insuficiente', 'inferior'], sumiso: ['inútil', 'insignificante'], rechazado: ['marginado', 'alienado'], humillado: ['irrespetado', 'ridiculizado'] },
}
export const PRIMARIAS = Object.keys(RUEDA)

/** Una emoción estimada: la palabra de la rueda, de qué primaria cuelga y cuánto (1 a 100). */
export type Emocion = { emocion: string; primaria: string; pct: number }

const llave = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z ]+/g, ' ').replace(/\s+/g, ' ').trim()
/** «frustrada», «frustrados» y «Frustrado» son la misma: se compara sin género ni número. */
const raiz = (s: string) => llave(s).replace(/s$/, '').replace(/[oa]$/, '')

const INDICE = new Map<string, { emocion: string; primaria: string }>()
// De afuera hacia adentro: si una palabra está en dos anillos («asco»), gana la del centro.
for (const [primaria, medias] of Object.entries(RUEDA)) for (const matices of Object.values(medias)) for (const m of matices) INDICE.set(raiz(m), { emocion: m, primaria })
for (const [primaria, medias] of Object.entries(RUEDA)) for (const m of Object.keys(medias)) INDICE.set(raiz(m), { emocion: m, primaria })
for (const p of PRIMARIAS) INDICE.set(raiz(p), { emocion: p, primaria: p })

export const enLaRueda = (palabra: string) => INDICE.get(raiz(palabra)) ?? null

/** Lo que devolvió el modelo, pasado por la rueda: lo que no está se cae, y la suma nunca pasa de 100. */
export function limpiarEmociones(x: unknown, max = 4): Emocion[] {
  const pares: [string, unknown][] = Array.isArray(x)
    ? x.map((e: any) => [String(e?.emocion ?? e?.e ?? ''), e?.pct ?? e?.p ?? e?.porcentaje])
    : x && typeof x === 'object' ? Object.entries(x) : []
  const suma = new Map<string, Emocion>()
  for (const [palabra, valor] of pares) {
    const e = enLaRueda(palabra), pct = Number(valor)
    if (!e || !Number.isFinite(pct) || pct <= 0) continue
    const ya = suma.get(e.emocion)
    suma.set(e.emocion, { ...e, pct: Math.min(100, (ya?.pct ?? 0) + pct) })
  }
  let xs = [...suma.values()].sort((a, b) => b.pct - a.pct).slice(0, max)
  const total = xs.reduce((s, e) => s + e.pct, 0)
  if (total > 100) xs = xs.map((e) => ({ ...e, pct: (e.pct * 100) / total }))
  return xs.map((e) => ({ ...e, pct: Math.floor(e.pct) })).filter((e) => e.pct >= 5)
}

/** El promedio de varios momentos, cada uno con su peso (los segundos que duró). Lo que falta para 100 es neutro. */
export function promediarEmociones(xs: { emociones: Emocion[]; peso: number }[], max = 6): Emocion[] {
  const total = xs.reduce((s, x) => s + x.peso, 0)
  if (!total) return []
  const suma = new Map<string, Emocion>()
  for (const x of xs) for (const e of x.emociones) suma.set(e.emocion, { ...e, pct: (suma.get(e.emocion)?.pct ?? 0) + (e.pct * x.peso) / total })
  return [...suma.values()].map((e) => ({ ...e, pct: Math.round(e.pct) })).filter((e) => e.pct >= 1).sort((a, b) => b.pct - a.pct).slice(0, max)
}
export const neutro = (xs: Emocion[]) => Math.max(0, 100 - xs.reduce((s, e) => s + e.pct, 0))

/** La rueda en una línea por primaria, para el modelo. */
export const ruedaParaModelo = () => PRIMARIAS.map((p) => `${p}: ${Object.entries(RUEDA[p]).map(([m, xs]) => `${m} (${xs.join(', ')})`).join('; ')}`).join('\n')
