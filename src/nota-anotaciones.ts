/**
 * Fragua #413: lo que trae para anotar una nota de voz (WhatsApp o Telegram). Antes la transcripción quedaba en el corpus
 * y el anotar dependía de que el chat se acordara en la respuesta; ahora, apenas se transcribe, un paso aparte lee solo
 * lo que dijo él y da de alta:
 * - side quests (encargos chicos, como misiones terciarias activas: la misma dicha dos veces no se duplica);
 * - gastos e ingresos con monto (esperan su ok en Finanzas, como los del escriba);
 * - ideas de proyecto (ficha de idea: side quest que vence en 7 días, atada al proyecto si lo nombra).
 * Cada pieza se procesa una sola vez (el reintento de un audio o pedirlo de nuevo no duplica). El chat recibe lo anotado
 * para contarlo y no volver a anotarlo.
 */
import { ajuste, fijarAjuste, type Db } from './db.ts'
import { pedirJson } from './modelo.ts'
import { anotarSideQuest } from './misiones.ts'
import { sugerirMovimiento } from './finanzas.ts'
import { abrirFichaIdea } from './ideas.ts'

export type Anotado = {
  sideQuests: { id: number; titulo: string }[]
  gastos: { monto: number; moneda: string | null; descripcion: string }[]
  ideas: { mision: number; idea: string }[]
  yaEstaba?: boolean
}

const SISTEMA = `Te paso una nota de voz del operador, transcripta (puede tener errores de transcripción). Sacá SOLO lo que hay para anotar, dicho por él:
- side_quests (0 a 4): cosas concretas que tiene que hacer o conseguir y que dice de pasada («tengo que comprar…», «acordate de llamar a…», «si paso por…»). «titulo» corto, en infinitivo; «detalle» con lo que haga falta; «vence» YYYY-MM-DD solo si dice cuándo.
- gastos (0 a 4): plata que GASTÓ o que le ENTRÓ, con número concreto. «monto» negativo si salió, positivo si entró; «moneda» si la dice; «fecha» YYYY-MM-DD solo si la dice; «dicho»: la frase tal cual. NO: precios que mira, planes («voy a pagar»), saldos.
- ideas (0 a 2): ideas de proyecto o de negocio que tira («se me ocurrió hacer…», «estaría bueno armar…»). «idea» en una línea, «que_es» concreto, «prueba_7_dias»: lo que se puede probar en una semana con lo que tiene (verificable), «proyecto» si la ata a uno que nombra.
Si no hay nada de algo, lista vacía. No inventes: ante la duda, no lo anotes.
Forma: {"side_quests": [{"titulo": string, "detalle": string | null, "vence": string | null}], "gastos": [{"monto": number, "moneda": string | null, "descripcion": string, "fecha": string | null, "dicho": string}], "ideas": [{"idea": string, "que_es": string, "prueba_7_dias": string, "proyecto": string | null}]}`

const clave = (pieza: number) => `nota_anotada:${pieza}`

/** Lo que trae para anotar una nota de voz (solo lo que dijo él). Nunca rompe el flujo del audio: si falla, nada. */
export async function anotarDeNota(db: Db, texto: string, o: { pieza?: number | null; ahora?: number } = {}): Promise<Anotado> {
  const vacio: Anotado = { sideQuests: [], gastos: [], ideas: [] }
  if (texto.trim().length < 20) return vacio
  if (o.pieza && ajuste(db, clave(o.pieza))) return { ...vacio, ...JSON.parse(ajuste(db, clave(o.pieza))!), yaEstaba: true }
  const ahora = o.ahora ?? Date.now()
  let datos: { side_quests?: any[]; gastos?: any[]; ideas?: any[] }
  try {
    ({ datos } = await pedirJson<typeof datos>({ db, clase: 'mastropiero', agenteId: 'escriba' }, SISTEMA, `Nota de voz:\n${texto.slice(0, 12_000)}`, { temperatura: 0.1, maxTokens: 1200 }))
  } catch { return vacio }
  const r: Anotado = { sideQuests: [], gastos: [], ideas: [] }
  const fecha = (s: unknown) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null)
  for (const q of (datos.side_quests ?? []).slice(0, 4)) {
    if (typeof q?.titulo !== 'string' || !q.titulo.trim()) continue
    try {
      const m = anotarSideQuest(db, { titulo: q.titulo.trim().slice(0, 160), detalle: typeof q.detalle === 'string' ? q.detalle : null, vence: fecha(q.vence), creadaPor: 'nota_de_voz' }, ahora)
      if (!r.sideQuests.some((x) => x.id === m.id)) r.sideQuests.push({ id: m.id, titulo: m.titulo })
    } catch { /* una rara no frena las otras */ }
  }
  for (const g of (datos.gastos ?? []).slice(0, 4)) {
    if (typeof g?.monto !== 'number' || !Number.isFinite(g.monto) || g.monto === 0) continue
    try {
      const s = sugerirMovimiento(db, { monto: g.monto, descripcion: String(g.descripcion ?? '').slice(0, 200), moneda: g.moneda ?? null, fecha: fecha(g.fecha), dicho: g.dicho ?? null }, ahora)
      if (s) r.gastos.push({ monto: g.monto, moneda: g.moneda ?? null, descripcion: String(g.descripcion ?? '') })
    } catch { /* idem */ }
  }
  for (const i of (datos.ideas ?? []).slice(0, 2)) {
    if (typeof i?.idea !== 'string' || !i.idea.trim() || typeof i?.prueba_7_dias !== 'string' || !i.prueba_7_dias.trim()) continue
    try {
      const f = abrirFichaIdea(db, { idea: i.idea, queEs: String(i.que_es ?? ''), codigoYPermiso: '', prueba7Dias: i.prueba_7_dias, primerCliente: '', proyecto: i.proyecto || null }, ahora)
      r.ideas.push({ mision: f.mision.id, idea: i.idea.trim() })
    } catch { /* idem */ }
  }
  if (o.pieza) fijarAjuste(db, clave(o.pieza), JSON.stringify(r))
  return r
}

/** En una línea, para el chat: lo que ya quedó anotado (y que no lo vuelva a anotar). Vacío si no hubo nada. */
export function textoAnotado(a: Anotado): string {
  const partes = [
    ...a.sideQuests.map((q) => `side quest «${q.titulo}»`),
    ...a.gastos.map((g) => `${g.monto < 0 ? 'gasto' : 'ingreso'} de ${Math.abs(g.monto)}${g.moneda ? ` ${g.moneda}` : ''} (${g.descripcion || 'sin detalle'}, espera su ok en Finanzas)`),
    ...a.ideas.map((i) => `ficha de idea «${i.idea}» (vence en 7 días)`),
  ]
  return partes.length ? `Ya anoté de esta nota: ${partes.join('; ')}. No lo vuelvas a anotar: contáselo.` : ''
}
