'use strict'
// La máquina → Gasto: lo que gasta la IA y el control para frenarlo. El saldo del mes y si alcanza; pausar todo menos
// el chat (1 hora, hasta mañana o sin fecha); cada categoría con su modo (pausa, normal, potente); las últimas 24 horas
// y los días del mes; lo que más gasta; el registro de cada llamada; y el saldo del mes y la autopausa.
// Se refresca sola cada 30 s mientras está abierta.

let gastoReloj = null
let gastoFiltro = ''
let gastoCuantas = 30
const GASTO_MODOS = [['pausa', 'Pausa'], ['normal', 'Normal'], ['potente', 'Potente']]

function gastoNum(n) {
  const x = Number(n ?? 0)
  return x.toLocaleString('es-AR', { maximumFractionDigits: x >= 100 ? 0 : x >= 1 ? 1 : 2 })
}
function gastoTokens(n) {
  const x = Number(n ?? 0)
  return x >= 1e6 ? `${(x / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M` : x >= 1000 ? `${(x / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} mil` : String(Math.round(x))
}
function gastoManana() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 8).getTime() }
function gastoHasta(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const hm = d.toTimeString().slice(0, 5)
  return d.toDateString() === new Date().toDateString() ? `hasta ${hm}` : `hasta mañana ${hm}`
}

async function montarGasto() {
  $('#principal').innerHTML = `<div class="titulo"><h1>Gasto</h1><span class="tenue chico" id="gs-mirado"></span></div><div id="gasto"><p class="tenue">Mirando…</p></div>`
  await pintarGasto()
  clearInterval(gastoReloj)
  gastoReloj = setInterval(() => { if (vista !== 'gasto') return clearInterval(gastoReloj); if (!document.hidden && !document.activeElement?.closest?.('#gs-ajustes')) pintarGasto() }, 30_000)
}

async function pintarGasto() {
  let g
  try { g = await api(`/gasto?n=${gastoCuantas}${gastoFiltro ? `&categoria=${gastoFiltro}` : ''}`) } catch (e) { return error(e) }
  if (vista !== 'gasto' || !$('#gasto')) return
  const s = g.saldo
  const nombre = (id) => g.categorias.find((c) => c.id === id)?.nombre ?? id
  const pausadas = g.categorias.filter((c) => c.id !== 'chat' && c.modo === 'pausa')
  const linea = s.limite == null ? ['Fijá el saldo del mes', 'tenue']
    : s.queda != null && s.queda <= 0 ? ['Saldo agotado', 'mal']
      : s.alcanza === false && s.seAcaba ? [`Se acaba el ${s.seAcaba.slice(8, 10)}/${s.seAcaba.slice(5, 7)}`, 'mal'] : ['Alcanza hasta fin de mes', 'ok']
  const maxH = Math.max(0.01, ...g.horas.map((h) => h.creditos))
  const maxD = Math.max(0.01, ...g.dias.map((d) => d.creditos))
  const cachePct = (l) => (l.cache != null && l.entrada ? `${Math.round((l.cache / l.entrada) * 100)} %` : '—')
  $('#gs-mirado').textContent = `${new Date(g.en).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })} · se actualiza sola`
  $('#gasto').innerHTML = `
    <div class="gs-grilla">
      <section class="gs-caja gs-saldo">
        <div class="gs-grande">${gastoNum(s.gastado)}${s.limite != null ? `<small> / ${gastoNum(s.limite)}</small>` : ''}</div>
        <div class="tenue chico">créditos este mes · hoy ${gastoNum(g.hoy.creditos)}${g.hoy.cachePct != null ? ` · caché ${g.hoy.cachePct} %` : ''}</div>
        ${s.limite != null ? `<div class="gs-pista"><i class="${linea[1] === 'mal' ? 'mal' : ''}" data-ancho="${Math.min(100, s.pct ?? 0)}"></i></div>` : ''}
        <div class="gs-linea gs-${linea[1]}">${esc(linea[0])}${s.ritmoDia > 0 ? ` <span class="tenue chico">· ${gastoNum(s.ritmoDia)} por día</span>` : ''}</div>
        <div class="gs-pausar">${pausadas.length
          ? `<button class="btn btn-primario" data-gs-todo="normal">▶ Reanudar${pausadas.length === g.categorias.length - 1 ? ' todo' : ` (${pausadas.length} en pausa)`}</button>`
          : `<span class="chico">Pausar todo menos el chat</span><div class="tl-seg"><button data-gs-todo="pausa" data-gs-hasta="${Date.now() + 3_600_000}">1 hora</button><button data-gs-todo="pausa" data-gs-hasta="${gastoManana()}">Hasta mañana</button><button data-gs-todo="pausa">Sin fecha</button></div>`}</div>
      </section>
      <section class="gs-caja gs-control">
        <table class="rev-tabla gs-cats"><thead><tr><th></th><th class="n">Hoy</th><th class="n">Mes</th><th></th></tr></thead><tbody>
          ${g.categorias.map((c) => `<tr><td><b>${esc(c.nombre)}</b>${c.modo === 'pausa' ? `<div class="gs-mal chico">En pausa${c.auto ? ' (auto)' : ''} ${esc(gastoHasta(c.hasta))}</div>` : c.modo === 'potente' ? '<div class="chico tenue">Modelo más capaz</div>' : ''}</td>
            <td class="n">${gastoNum(c.creditosHoy)}</td><td class="n">${gastoNum(c.creditosMes)}</td>
            <td><div class="tl-seg gs-seg">${GASTO_MODOS.map(([m, k]) => `<button class="${c.modo === m ? `on gs-${m}` : ''}" data-gs-cat="${c.id}" data-gs-modo="${m}" aria-pressed="${c.modo === m}">${k}</button>`).join('')}</div></td></tr>`).join('')}
        </tbody></table>
      </section>
      <section class="gs-caja gs-horas">
        <div class="gs-cab"><b>Últimas 24 horas</b><span class="tenue chico">la hora más alta: ${gastoNum(maxH)}</span></div>
        <div class="gs-barras">${g.horas.map((h) => `<i data-alto="${Math.max(2, (h.creditos / maxH) * 100)}" class="${h.creditos ? '' : 'vacia'}" title="${h.hora} h · ${gastoNum(h.creditos)} créditos · ${h.llamadas} llamadas"></i>`).join('')}</div>
        <div class="gs-eje tenue chico"><span>${g.horas[0]?.hora ?? ''} h</span><span>ahora</span></div>
        ${g.dias.length ? `<div class="gs-cab gs-sep"><b>Este mes, por día</b></div>
        <div class="gs-barras gs-dias">${g.dias.map((d) => `<i data-alto="${Math.max(2, (d.creditos / maxD) * 100)}" class="${d.creditos ? '' : 'vacia'}" title="${d.fecha.slice(8, 10)}/${d.fecha.slice(5, 7)} · ${gastoNum(d.creditos)} créditos"></i>`).join('')}</div>` : ''}
      </section>
      <section class="gs-caja gs-usos">
        <div class="gs-cab"><b>Lo que más gasta</b><span class="tenue chico">este mes</span></div>
        <table class="rev-tabla"><tbody>${g.usos.map((u) => `<tr><td>${esc(u.uso)}</td><td class="tenue chico">${esc(nombre(u.categoria))}</td><td class="n">${u.llamadas.toLocaleString('es-AR')}</td><td class="n"><b>${gastoNum(u.creditos)}</b></td></tr>`).join('') || '<tr><td class="tenue">Nada todavía.</td></tr>'}</tbody></table>
        ${g.modelos.length ? `<div class="gs-cab gs-sep"><b>Por modelo</b></div><table class="rev-tabla"><tbody>${g.modelos.map((m) => `<tr><td>${esc(m.modelo)}${m.motor !== 'nan' ? ` <span class="tenue chico">${esc(m.motor)}</span>` : ''}</td><td class="n">${gastoTokens(m.tokens)}</td><td class="n"><b>${gastoNum(m.creditos)}</b></td></tr>`).join('')}</tbody></table>` : ''}
        ${g.otros.length ? `<p class="tenue chico">${g.otros.map((o) => `${esc(o.proveedor)} ${o.usos.toLocaleString('es-AR')}`).join(' · ')}</p>` : ''}
      </section>
    </div>
    <section class="gs-caja" id="gs-compuerta">${$('#gs-compuerta')?.innerHTML ?? ''}</section>
    <section class="gs-caja">
      <div class="gs-cab"><b>Registro</b><div class="tl-seg">${[['', 'Todo'], ...g.categorias.map((c) => [c.id, c.nombre])].map(([id, k]) => `<button class="${gastoFiltro === id ? 'on' : ''}" data-gs-filtro="${id}">${esc(k)}</button>`).join('')}</div></div>
      <div class="gf-tabla"><table class="rev-tabla gs-registro"><thead><tr><th>Hora</th><th>Uso</th><th>Categoría</th><th>Modelo</th><th class="n">Entrada</th><th class="n">Caché</th><th class="n">Salida</th><th class="n">Créditos</th><th class="n">Tiempo</th></tr></thead><tbody>
        ${g.ultimas.map((l) => `<tr class="${l.ok ? '' : 'gs-fallo'}"><td>${new Date(l.en).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td><td>${esc(l.uso)}</td><td class="tenue">${esc(nombre(l.categoria))}</td><td>${esc(l.modelo)}</td>
          <td class="n">${l.entrada != null ? gastoTokens(l.entrada) : '—'}</td><td class="n">${cachePct(l)}</td><td class="n">${l.salida != null ? gastoTokens(l.salida) : '—'}</td><td class="n"><b>${l.creditos != null ? gastoNum(l.creditos) : '—'}</b></td><td class="n">${l.ms ? `${(l.ms / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} s` : '—'}</td></tr>`).join('') || '<tr><td colspan="9" class="tenue">Nada todavía.</td></tr>'}
      </tbody></table></div>
      ${g.ultimas.length >= gastoCuantas && gastoCuantas < 200 ? '<button class="btn btn-chico" id="gs-mas">Ver más</button>' : ''}
    </section>
    <section class="gs-caja gs-ajustes" id="gs-ajustes">
      <label class="fila g-1">Saldo del mes <input type="number" min="1" step="100" id="gs-limite" class="campo-suelto" value="${s.limite ?? ''}" placeholder="7000"> créditos <button class="btn btn-chico" id="gs-guardar">Guardar</button></label>
      <div class="fila g-1">Autopausa <div class="tl-seg">${[['', 'No'], ['80', '80 %'], ['90', '90 %'], ['95', '95 %']].map(([v, k]) => `<button class="${String(g.autopausa ?? '') === v ? 'on' : ''}" data-gs-auto="${v}">${k}</button>`).join('')}</div></div>
    </section>`

  // Las medidas de las barras van por atributo y se aplican acá (la pantalla no escribe estilos en línea a mano).
  $$('#gasto [data-alto]').forEach((e) => (e.style.height = `${e.dataset.alto}%`))
  $$('#gasto [data-ancho]').forEach((e) => (e.style.width = `${e.dataset.ancho}%`))
  const modo = async (categoria, m, hasta = null) => {
    try { await api('/gasto/modo', { categoria, modo: m, hasta }); toast(m === 'pausa' ? 'En pausa' : m === 'potente' ? 'Potente' : 'Reanudado', 'suave'); pintarGasto() } catch (e) { error(e) }
  }
  $$('[data-gs-cat]').forEach((b) => (b.onclick = () => modo(b.dataset.gsCat, b.dataset.gsModo)))
  $$('[data-gs-todo]').forEach((b) => (b.onclick = () => modo('todo', b.dataset.gsTodo, b.dataset.gsHasta ? Number(b.dataset.gsHasta) : null)))
  $$('[data-gs-filtro]').forEach((b) => (b.onclick = () => { gastoFiltro = b.dataset.gsFiltro; gastoCuantas = 30; pintarGasto() }))
  if ($('#gs-mas')) $('#gs-mas').onclick = () => { gastoCuantas = 200; pintarGasto() }
  const ajustes = async (b) => { try { await api('/gasto/ajustes', b); toast('Guardado', 'suave'); pintarGasto() } catch (e) { error(e) } }
  $('#gs-guardar').onclick = () => { const v = $('#gs-limite').value.trim(); ajustes({ limite: v ? Number(v) : null }) }
  $$('[data-gs-auto]').forEach((b) => (b.onclick = () => ajustes({ autopausa: b.dataset.gsAuto ? Number(b.dataset.gsAuto) : null })))
  pintarCompuerta()
}

// La compuerta antes del gasto (Fragua #379 y #380): tokens de la semana contra lo citado, lo que espera su decisión y
// qué hace cada fuente (criba, solo guardar, destilar siempre).
const COMPUERTA_POLITICAS = [['criba', 'Criba'], ['guardar', 'Guardar'], ['siempre', 'Siempre']]
async function pintarCompuerta() {
  let c
  try { c = await api('/compuerta') } catch { return }
  const caja = $('#gs-compuerta')
  if (vista !== 'gasto' || !caja || caja.contains(document.activeElement)) return
  const pct = Math.round((c.porcionSinUso ?? 0) * 100)
  caja.innerHTML = `
    <div class="gs-cab"><b>Compuerta</b><span class="tenue chico">${c.matriz.activa ? `matriz v${c.matriz.version} · ${c.matriz.si} arriba, ${c.matriz.no} abajo` : 'sin evidencia'} · hoy ${c.liberadasHoy}/${c.tope}</span></div>
    <div class="gs-cp-cifras">
      <div><b>${c.destiladas}</b><span class="tenue chico">destiladas</span></div>
      <div><b>${c.citadas}</b><span class="tenue chico">citadas</span></div>
      <div><b class="${pct >= 50 ? 'gs-mal' : ''}">${pct} %</b><span class="tenue chico">sin uso</span></div>
      <div><b>${gastoTokens(c.tokens)}</b><span class="tenue chico">tokens · 7 días</span></div>
      <div><b>${c.compuerta.pasa}</b><span class="tenue chico">pasaron</span></div>
      <div><b>${c.compuerta.no_pasa}</b><span class="tenue chico">guardadas</span></div>
    </div>
    ${c.matriz.activa ? `<div class="gs-cp-ejes">${c.matriz.ejes.map((e) => `<span class="chip" title="${esc(e.polos[0])} ↔ ${esc(e.polos[1])}">${esc(e.nombre)} <b>${e.peso}</b></span>`).join('')}</div>` : ''}
    ${c.frontera.length ? `<div class="gs-cab gs-sep"><b>Tu decisión</b><span class="tenue chico">${c.frontera.length}</span></div>
    <table class="rev-tabla gs-cp-frontera"><tbody>${c.frontera.map((f) => `<tr><td><b>${esc(f.titulo)}</b> <span class="tenue chico">#${f.id} · ${esc(f.fuente)}</span>
      <div class="chico tenue">${f.disputa ? `En disputa: ${esc(f.disputa)}` : ''}${f.enfrente ? ` · enfrente: «${esc(f.enfrente.titulo ?? '')}» (${f.enfrente.lado})` : ''}</div>
      ${f.choque ? `<div class="chico gs-mal">Choca con «${esc(f.choque.texto)}»${f.choque.porQue ? `: ${esc(f.choque.porQue)}` : ''}</div>` : ''}</td>
      <td class="gs-cp-botones"><button class="btn btn-chico" data-cp-pieza="${f.id}" data-cp-salida="pasa">Pasa</button><button class="btn btn-chico" data-cp-pieza="${f.id}" data-cp-salida="no_pasa">No pasa</button></td></tr>`).join('')}</tbody></table>` : ''}
    ${c.fuentes.length ? `<div class="gs-cab gs-sep"><b>Fuentes</b></div>
    <table class="rev-tabla gs-cp-fuentes"><tbody>${c.fuentes.map((f) => `<tr><td>${esc(f.nombre)} <span class="tenue chico">${f.piezas.toLocaleString('es-AR')}</span></td>
      <td><div class="tl-seg gs-seg">${COMPUERTA_POLITICAS.map(([p, k]) => `<button class="${f.politica === p ? 'on' : ''}" data-cp-fuente="${esc(f.id)}" data-cp-politica="${p}" aria-pressed="${f.politica === p}">${k}</button>`).join('')}</div></td></tr>`).join('')}</tbody></table>` : ''}`
  $$('[data-cp-pieza]', caja).forEach((b) => (b.onclick = async () => {
    try { await api('/compuerta/decidir', { corpusId: Number(b.dataset.cpPieza), salida: b.dataset.cpSalida }); toast(b.dataset.cpSalida === 'pasa' ? 'Pasa' : 'Guardada', 'suave'); pintarCompuerta() } catch (e) { error(e) }
  }))
  $$('[data-cp-fuente]', caja).forEach((b) => (b.onclick = async () => {
    try { await api('/compuerta/fuente', { fuente: b.dataset.cpFuente, politica: b.dataset.cpPolitica }); toast('Listo', 'suave'); pintarCompuerta() } catch (e) { error(e) }
  }))
}
