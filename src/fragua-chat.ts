/**
 * La Fragua desde el chat (Fragua #351): que sugerir una mejora y aplicarla sea el camino natural desde donde habla.
 * - Si él sugiere un cambio a la plataforma («esto debería…», «estaría bueno que la app…»), el turno lo sabe
 *   (pareceSugerencia) y Mastropiero lo registra en ese mismo turno, sin que él tenga que pedirlo;
 * - si es concreto y se puede probar, proponer_mejora lo forja en el acto (forjar=true);
 * - cuando la forja termina, el aviso llega al mismo chat (WhatsApp o Telegram) con lo que cambió y dos botones,
 *   ✓ Aplicar y ✕ Descartar. Sin botones (la pantalla, o si escribe «aplicá la forja 34»), con aplicar_forja y
 *   descartar_forja. Nada se aplica sin su ok explícito.
 */
import type { Db } from './db.ts'
import { aprobarForja, descartarForja, forjarMejora, leerForja, porQueNoSePuedeForjar, reabrirPullRequest, type Forja } from './fragua.ts'

export type Botones = { texto: string; dato: string }[][]

/** Un cambio a la plataforma dicho como sugerencia (no un dato de su vida: «cambiá la reunión» no cuenta). */
const SUGIERE = /\b(deber[ií]a(n)?|estar[ií]a (bueno|bien|mejor)|ser[ií]a (mejor|bueno|ideal)|quiero que|me gustar[ií]a que|habr[ií]a que|falta(r[ií]a)? que|tendr[ií]a(s|n)? que|cambi[aá]|mejor[aá]|arregl[aá]|que (no )?(se|me) (muestre|vea|avise|mande|guarde|abra))\b/i
const PLATAFORMA = /\b(deprocast|mastropiero|la app|el chat|la pantalla|el bot[oó]n|botones|el men[uú]|la fragua|el m[oó]dulo|la web|el panel|la vista|el hud|whatsapp|telegram|las respuestas|tus respuestas|contest[aá]s|respond[eé]s|la notificaci[oó]n|los avisos|el diario|la l[ií]nea|la criba|el grafo|la liga)\b/i
export const pareceSugerencia = (texto: string) => texto.length < 1500 && SUGIERE.test(texto) && PLATAFORMA.test(texto)

/** Lo que se suma al turno cuando su mensaje parece una sugerencia de mejora. */
export const AVISO_SUGERENCIA = 'Su mensaje parece una sugerencia de cambio a la plataforma: si lo es, registrala en este turno con proponer_mejora (sin pedirle permiso), con su destino (web, movil o mastropiero); si es concreta y se puede probar (un cambio chico con un comportamiento claro), con forjar=true. Decile el número en una línea y seguí con lo que pidió.'

/** Las primeras líneas del diff: cuántas líneas suma y saca cada archivo. */
function cambios(diff: string | null): string {
  if (!diff) return ''
  const por = new Map<string, { mas: number; menos: number }>()
  let actual = ''
  for (const l of diff.split('\n')) {
    const m = /^\+\+\+ b\/(.+)$/.exec(l)
    if (m) { actual = m[1]; por.set(actual, { mas: 0, menos: 0 }); continue }
    if (!actual || l.startsWith('---')) continue
    if (l.startsWith('+')) por.get(actual)!.mas++
    else if (l.startsWith('-')) por.get(actual)!.menos++
  }
  return [...por].slice(0, 6).map(([a, x]) => `${a} (+${x.mas} −${x.menos})`).join(', ')
}

/** Una línea de por qué (Fragua #369): la primera línea con algo de la salida, sin rutas largas. */
export function motivoDe(salida: string | null): string {
  const l = (salida ?? '').split('\n').map((x) => x.trim()).find((x) => x && !/^[-=─]+$/.test(x)) ?? ''
  return l.replace(/[A-Za-z]:\\\S*\\|\/\S*\//g, '').slice(0, 160)
}

/** El aviso de una forja terminada: qué pasó, qué cambió y, si está lista, los botones para decidir ahí mismo. */
export function avisoDeForja(f: Forja): { texto: string; botones?: Botones } {
  const titulo = f.pedido.split('\n')[0].slice(0, 120)
  if (f.estado === 'permisos') {
    return {
      texto: `⚒ La forja #${f.id} («${titulo}») pasó el typecheck y los tests, pero GitHub no dejó abrir el pull request: ${motivoDe((f.salida ?? '').split('Pasó todo, pero GitHub no dejó abrir el pull request: ')[1] ?? null) || 'falta permiso al token'}. El cambio quedó guardado: cuando le des el permiso, el pull request se abre solo.`,
      botones: [[{ texto: '↻ Abrir el pull request', dato: `fr:a:${f.id}` }, { texto: '✕ Descartar', dato: `fr:x:${f.id}` }]],
    }
  }
  if (f.estado === 'interrumpida') return { texto: `⚒ La forja #${f.id} («${titulo}») se cortó porque el servidor se reinició${f.paso ? ` (iba por: ${f.paso})` : ''}. No cuenta como intento: la volvés a forjar desde La Fragua o pidiéndomelo.` }
  if (f.estado !== 'lista') {
    const que = f.estado === 'rota' ? `quedó hecha pero no pasa los tests${motivoDe(f.salida) ? `: ${motivoDe(f.salida)}` : ''}` : `no salió: ${motivoDe(f.salida) || 'sin motivo anotado'}`
    return { texto: `⚒ La forja #${f.id} («${titulo}») ${que}. Está en La Fragua.` }
  }
  const resumen = (f.resumen ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 3).join(' ').slice(0, 400)
  const toca = cambios(f.diff) || f.archivos.join(', ')
  return {
    texto: `⚒ La forja #${f.id} («${titulo}») pasó el typecheck y los tests.${resumen ? `\n${resumen}` : ''}${toca ? `\nToca: ${toca}` : ''}${f.prUrl ? `\nDiff: ${f.prUrl}` : ''}\n¿La aplico?`,
    botones: [[{ texto: '✓ Aplicar', dato: `fr:a:${f.id}` }, { texto: '✕ Descartar', dato: `fr:x:${f.id}` }]],
  }
}

// ─── el turno de la fragua (Fragua #419) ─────────────────────────────
// Antes, pedir una forja con otra en curso tiraba «Ya hay algo en la fragua» (y ensuciaba el registro). Ahora espera su
// turno: de a una y en el orden en que se pidieron; si la que está en curso la empezó otro camino (la noche, otra
// pestaña), se espera a que se libere. Si una quedó colgada más de 3 horas, la espera se rinde y lo dice.
let forjar = forjarMejora
let pausa = 5000
export function _probarTurnoFragua(o: { forjar?: typeof forjarMejora; pausaMs?: number }) {
  if (o.forjar) forjar = o.forjar
  if (o.pausaMs != null) pausa = o.pausaMs
}
let turno: Promise<unknown> = Promise.resolve()
let esperando = 0
const ocupada = (db: Db) => !!db.prepare(`SELECT 1 FROM fragua WHERE estado = 'haciendo'`).get()
async function hastaQueSeLibere(db: Db) {
  const tope = Date.now() + 3 * 3_600_000
  while (ocupada(db)) {
    if (Date.now() > tope) throw new Error('La forja en curso lleva más de 3 horas: esta quedó sin arrancar (pedila de nuevo cuando se libere).')
    await new Promise((ok) => setTimeout(ok, pausa))
  }
}

/** Cuántas forjas hay delante (la que corre y las que esperan turno). */
export const forjasDelante = (db: Db) => esperando + (ocupada(db) ? 1 : 0)

/**
 * Forja y avisa en el chat (y en sus canales, con botones) cuando termina. No espera: devuelve en el acto, diciendo si
 * arrancó o si quedó en cola detrás de otra (y cuántas tiene delante). Nunca tira «ya hay algo en la fragua».
 */
export function forjarYAvisar(db: Db, p: { propuestaId?: number | null; pedido?: string | null; cubre?: number[] }): { enCola: boolean; delante: number } {
  const delante = forjasDelante(db)
  esperando++
  const corre = turno.then(() => hastaQueSeLibere(db)).finally(() => { esperando-- }).then(() => forjar(db, p))
  turno = corre.catch(() => {})
  void corre.then(async (f) => {
    const { mensajeDeMastropiero, conversacionHoy } = await import('./chat/index.ts')
    // Fragua #387: la misma propuesta que vuelve a fallar no se avisa otra vez (queda en La Fragua con su motivo).
    if (f.estado !== 'lista' && f.propuestaId && db.prepare(`SELECT 1 FROM fragua WHERE propuesta_id = ? AND id != ? AND estado IN ('fallo', 'rota')`).get(f.propuestaId, f.id)) return
    const a = avisoDeForja(f)
    mensajeDeMastropiero(db, conversacionHoy(db).id, a.texto, { botones: a.botones, clave: `forja:${f.id}:${f.estado}` })
  }, async (e) => {
    // Fragua #422: lo que no llega ni a arrancar (el token sin permiso, otra que se quedó colgada) también se le dice.
    const { mensajeDeMastropiero, conversacionHoy } = await import('./chat/index.ts')
    const que = p.propuestaId ? `la propuesta #${p.propuestaId}` : `«${String(p.pedido ?? '').split('\n')[0].slice(0, 80)}»`
    mensajeDeMastropiero(db, conversacionHoy(db).id, `⚒ No forjé ${que}: ${e instanceof Error ? e.message : String(e)}`)
  }).catch((e) => console.error('  fragua:', e instanceof Error ? e.message : e))
  return { enCola: delante > 0, delante }
}

/** Lo que se le dice cuando la forja quedó en cola. */
export const avisoDeCola = (r: { enCola: boolean; delante: number }) =>
  r.enCola ? `Hay ${r.delante === 1 ? 'otra forja' : `${r.delante} forjas`} delante: esta quedó en cola y arranca sola cuando le toque; el aviso llega igual con ✓ Aplicar / ✕ Descartar.` : null

/**
 * Si la propuesta vive en otro repo (el móvil, el desktop, un artefacto): por qué no se forja acá y a quién va, o null.
 * No es un error (Fragua #465): queda abierta y se cierra sola con el commit de ese repo que diga «Fragua #N».
 */
export async function deOtroRepo(db: Db, propuestaId: number | null): Promise<string | null> {
  const { noSeForjaPropuesta } = await import('./fragua-destinos.ts')
  return noSeForjaPropuesta(db, propuestaId) ?? (await import('./fragua-modulos.ts')).noSeForjaPorModulo(db, propuestaId)
}

/** Por qué no se puede forjar ahora mismo desde el chat (sin git ni token, o es del móvil), o null. */
export async function porQueNoDesdeElChat(db: Db, propuestaId: number | null): Promise<string | null> {
  const otroRepo = await deOtroRepo(db, propuestaId)
  if (otroRepo) return otroRepo
  const motivo = porQueNoSePuedeForjar()
  if (motivo) return motivo
  const { estadoToken } = await import('./fragua-token.ts')
  const tk = estadoToken(db)
  return tk.vencido ? tk.aviso ?? 'El token de La Fragua venció.' : null
}

/** Aplicar o descartar desde el chat (un botón o su pedido). Devuelve qué pasó, en una línea. */
export async function decidirForja(db: Db, accion: 'aplicar' | 'descartar', id: number): Promise<string> {
  const f = leerForja(db, id)
  if (!f) return `No encuentro la forja #${id}.`
  if (f.estado === 'aplicada') return `La forja #${id} ya estaba aplicada.`
  if (f.estado === 'descartada') return `La forja #${id} ya estaba descartada.`
  if (accion === 'descartar') { descartarForja(db, id); return `✕ Descartada la forja #${id}.` }
  // Fragua #422: «aplicar» una que se quedó sin permiso es abrir su pull request con lo guardado (no se mergea todavía).
  if (f.estado === 'permisos') { const r = await reabrirPullRequest(db, id); return `↻ Abrí el pull request de la forja #${id}${r.prUrl ? ` (${r.prUrl})` : ''}. Cuando lo mires, aplicala desde La Fragua o pedímelo.` }
  if (f.estado !== 'lista') return `La forja #${id} no pasa los tests: no se aplica. Está en La Fragua.`
  const r = await aprobarForja(db, id)
  return r.modo === 'pr' ? `✓ Aprobada la forja #${id}: se mergea y la nube se actualiza sola en unos minutos.` : `✓ Aplicada la forja #${id}. Hay que reiniciar el servidor para que corra.`
}
