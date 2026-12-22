'use strict'
// La Fragua: propuestas de mejora → cambio en su propia rama, con tests → él lo lee y decide si se aplica.

const ESTADO_FORJA = {
  haciendo: ['forjando', 'vivo'], lista: ['pasa los tests', 'ok'], rota: ['no pasa los tests', 'mal'], fallo: ['no salió', 'mal'],
  aplicada: ['aplicada', 'ok'], descartada: ['descartada', ''], revertida: ['revertida', 'mal'],
  permisos: ['falta permiso', 'mal'], interrumpida: ['se cortó', ''],
}
let fraguaEspera = null
/** La categoría que se está mirando (Fragua #258): null = todas las de la sección. */
let frArea = null
/** La sección (2/12/2026): web (este código), movil (la app del teléfono, otro repo), desktop (la de escritorio, otro repo, la arma Cursor) o mastropiero (el cerebro). */
const FR_OTRO_REPO = ['movil', 'desktop']
let frDestino = 'web'
/** Los tableros (18/12/2026): Proyectos, Tareas humanas y Edificios. Notas para evaluar, no código; se filtran por «sobre». */
const FR_TABLEROS = ['proyectos', 'humanas', 'edificios']
let frSobre = null
/** Fragua #370: dos pestañas. La Fragua (las sugerencias) y La Forja (donde se hacen los cambios), cada una con sus estados. */
let frVista = 'fragua'
let frEtapa = 'todas'
let frForjaFiltro = 'todas'
const ETAPAS_FR = [['abierta', 'Abiertas'], ['aceptada', 'Aceptadas'], ['en cola', 'En cola'], ['en la forja', 'En la forja'], ['descartada', 'Descartadas']]
const FILTROS_FORJA = [['curso', 'En curso', ['haciendo']], ['fallo', 'Falló', ['rota', 'fallo', 'interrumpida']], ['listo', 'Diff listo', ['lista', 'permisos']], ['aplicada', 'Aplicada', ['aplicada']]]

function montarFragua(seccion) {
  if (['web', ...FR_OTRO_REPO, 'mastropiero', ...FR_TABLEROS].includes(seccion)) { frDestino = seccion; frArea = null; frSobre = null }
  $('#principal').innerHTML = `
    <div class="titulo"><h1>La Fragua</h1><p>Donde Mastropiero mejora su propio código sin tocar lo que está andando. Cada mejora se escribe en una copia aparte, se compila y se prueba entera (todo lo que toca del servidor trae su test); vos leés el cambio y decidís. Nada entra solo.</p></div>
    <div class="pestanas-espacio fr-vistas" role="tablist" id="fr-vistas"></div>
    <nav class="fr-destinos" id="fr-destinos"></nav>
    <div class="pasos"><span><b>1</b>Propuesta o pedido</span><span><b>2</b>Elige archivos y arma un plan</span><span><b>3</b>Escribe en una rama aparte</span><span><b>4</b>Typecheck y tests (si falla, se corrige hasta 2 veces)</span><span><b>5</b>Vos lo aplicás y reiniciás el servidor</span></div>
    <form class="seccion" id="fr-pedir">
      <h3 id="fr-pedir-tit">Pedir una mejora</h3>
      <textarea name="pedido" rows="2" placeholder="Qué querés que cambie, con el detalle que tengas («que en la Criba la tecla d también descarte»). O forjá una de las propuestas de abajo." class="w-full"></textarea>
      <div class="fila mt-2"><span class="tenue" id="fr-pedir-pista" style="flex:1;font-size:12.5px">Mejor si es algo concreto y chico: un cambio por forja.</span><button class="btn btn-chico" id="fr-noche" type="button" title="Forjar sola de noche (y la cola cuando vuelve el token)">De noche: …</button><button class="btn btn-primario" id="fr-pedir-btn">⚒ Forjar</button></div>
    </form>
    <div id="fr-cuerpo"></div>
    <div id="fr-errores"></div>`
  $('#fr-pedir').onsubmit = async (e) => {
    e.preventDefault()
    const p = e.target.pedido.value.trim()
    if (!p) return
    try {
      if (frDestino === 'web') { await api('/fragua', { pedido: p }); toast('A la fragua<small>Tarda unos minutos; te aviso en Hoy.</small>') }
      else if (FR_TABLEROS.includes(frDestino)) {
        // Un tablero: queda anotada, con el proyecto o edificio que se está mirando (o el que nombre el texto).
        const [titulo, ...resto] = p.split(/\n+/)
        const r = await api('/propuestas', { titulo: titulo.slice(0, 160), detalle: resto.join('\n'), destino: frDestino, sobre: frSobre && frSobre !== '—' ? frSobre : null })
        toast(r.sumada ? `Sumada a #${r.id}` : `#${r.id} anotada${r.sobre ? `<small>${esc(r.sobre)}</small>` : ''}`, 'suave')
      } else {
        // Móvil y Desktop: queda anotada (se hace en su repo, con Claude Code o Cursor). Mastropiero: anotada en su sección y a forjar.
        const [titulo, ...resto] = p.split(/\n+/)
        const r = await api('/propuestas', { titulo: titulo.slice(0, 160), detalle: resto.join('\n') || p, destino: frDestino })
        if (frDestino === 'mastropiero') { await api('/fragua', { propuestaId: r.id }); toast(`#${r.id} a la fragua<small>Te aviso en Hoy.</small>`) }
        else toast(`#${r.id} anotada<small>Copiala para ${frDestino === 'desktop' ? 'Cursor' : 'Claude Code'}.</small>`, 'suave')
      }
      e.target.reset(); refrescarFragua()
    } catch (err) { error(err) }
  }
  refrescarFragua()
  pintarErrores()
}

// Los errores, legibles (Fragua #216): uno por huella, con cuántas veces, qué se intentaba, qué pasó en llano y qué hacer.
let erroresHoras = 24
async function pintarErrores() {
  const cont = $('#fr-errores')
  if (!cont) return
  let r
  try { r = await api(`/errores?horas=${erroresHoras}`) } catch (e) { return error(e) }
  const fecha = (ms) => new Date(ms).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  cont.innerHTML = `<section class="seccion">
    <div class="seccion-cab"><h3>Errores · ${r.grupos.length}</h3><span class="tenue">Uno por huella (el mismo fallo repetido va una vez, con su cuenta). Los 🐞 son bugs de Deprocast; los demás, cortes o de otros servicios.</span>
      <span class="espacio"></span>
      <select class="campo-suelto" id="fr-err-horas">${[[24, '24 h'], [168, '7 días'], [720, '30 días']].map(([h, t]) => `<option value="${h}" ${h === erroresHoras ? 'selected' : ''}>${t}</option>`).join('')}</select>
      <button class="btn btn-chico" id="fr-err-md" title="Copia todo como Markdown y lo baja como archivo">Exportar a Markdown</button></div>
    ${r.grupos.length ? `<div class="fr-errores">${r.grupos.map((g) => `<details class="fr-error ${g.bug ? 'bug' : ''}" data-huella="${esc(g.huella ?? '')}">
      <summary><span class="chip">${g.bug ? '🐞 bug' : esc(g.codigo)}</span> <b>${esc(g.origen)}</b> <span class="tenue">×${g.veces} · ${fecha(g.ultima)}</span><br><span class="chico">${esc(g.mensaje.slice(0, 160))}</span></summary>
      <p class="chico"><b>En llano:</b> ${esc(g.llano)}</p>
      <p class="chico"><b>Qué hacer:</b> ${esc(g.accion)}</p>
      <p class="chico tenue">Huella <code>${esc(g.huella ?? '—')}</code> · ${g.bug ? 'bug, no reintentable' : g.reintentable ? 'reintentable' : 'no reintentable'}${g.ajeno ? ' · de otro servicio' : ''}${g.recuperado ? ' · se recuperó solo' : ''}${g.primera ? ` · desde ${fecha(g.primera)}` : ''}</p>
      ${g.entrada ? `<pre class="fr-diff">${esc(g.entrada)}</pre>` : ''}
      ${g.huella && !g.ajeno ? '<div class="fila"><button class="btn btn-chico" data-err-fragua>⚒ A La Fragua</button></div>' : ''}
    </details>`).join('')}</div>` : '<p class="vacio">Sin errores en este período.</p>'}
  </section>`
  $('#fr-err-horas').onchange = (e) => { erroresHoras = Number(e.target.value); pintarErrores() }
  $('#fr-err-md').onclick = async () => {
    try {
      const { markdown } = await api(`/errores/md?horas=${erroresHoras}`)
      try { await navigator.clipboard.writeText(markdown) } catch { /* sin portapapeles: igual se baja */ }
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown' }))
      a.download = `errores-${new Date().toISOString().slice(0, 10)}.md`
      a.click()
      toast('Errores exportados<small>Copiados y bajados como .md</small>', 'suave')
    } catch (e) { error(e) }
  }
  $$('[data-err-fragua]', cont).forEach((b) => (b.onclick = async () => {
    const h = b.closest('[data-huella]').dataset.huella
    try { const x = await api(`/errores/${h}/fragua`, {}); toast(x.sumada ? `Sumado a la #${x.propuestaId}<small>Ya había una con la misma causa.</small>` : `Propuesta #${x.propuestaId}`, 'suave'); refrescarFragua() } catch (e) { error(e) }
  }))
}

async function refrescarFragua() {
  const cont = $('#fr-cuerpo')
  if (!cont) return
  let d
  try { d = await api('/fragua') } catch (e) { return error(e) }
  // Fragua #361: forja sola de noche, prendida o apagada (apagada: solo cuando usted la pide).
  const noche = $('#fr-noche')
  if (noche) {
    noche.textContent = d.porNoche > 0 ? 'De noche: sí' : 'De noche: no'
    noche.classList.toggle('on', d.porNoche > 0)
    noche.onclick = async () => {
      try { await api('/ajustes', { fragua_por_noche: d.porNoche > 0 ? '0' : '3' }); refrescarFragua() } catch (e) { error(e) }
    }
  }
  const haciendo = d.forjas.some((f) => f.estado === 'haciendo')
  const fecha = (ms) => new Date(ms).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const tk = d.token ?? {}
  const vencido = !!tk.vencido
  // Las tres secciones: cada una con lo suyo (propuestas, grupos, forjas y cerradas).
  const destino = frDestino
  const esTablero = FR_TABLEROS.includes(destino)
  const esMovil = FR_OTRO_REPO.includes(destino) || esTablero
  const dst = (d.destinos ?? []).find((x) => x.id === destino) ?? { nombre: destino, cubre: '', url: null, repo: '' }
  const enDestino = (x) => (x?.destino ?? 'web') === destino
  const sobreOk = (p) => !esTablero || !frSobre || (frSobre === '—' ? !p.sobre : p.sobre === frSobre)
  const todasDelDestino = d.propuestas.filter(enDestino)
  const props = todasDelDestino.filter(sobreOk)
  pintarDestinos(d.destinos ?? [], dst)
  // Las agrupadas por causa (Fragua #208) se muestran dentro de su grupo, no sueltas.
  const porId = new Map(d.propuestas.map((p) => [p.id, p]))
  const grupos = esTablero ? [] : (d.grupos ?? []).filter((g) => enDestino(porId.get(g.principal)))
  const enGrupo = new Set(grupos.flatMap((g) => g.ids))
  // Las categorías, contadas dentro de la sección (las vacías no se muestran).
  const areas = (d.areas ?? []).map((a) => { const xs = props.filter((p) => p.area === a.id); return { ...a, abiertas: xs.length, altas: xs.filter((p) => p.prioridad === 'alta').length } }).filter((a) => a.abiertas || a.id === frArea)
  const area = frArea && areas.some((a) => a.id === frArea) ? frArea : 'todas'
  const etapa = ETAPAS_FR.some(([k]) => k === frEtapa) ? frEtapa : 'todas'
  const sueltas = props.filter((p) => !enGrupo.has(p.id) && (area === 'todas' || p.area === area) && (etapa === 'todas' || p.etapa === etapa))
  // En los tableros, en vez de las categorías, por proyecto o edificio (y las que no dicen de cuál).
  const sinSobre = todasDelDestino.filter((p) => !p.sobre).length
  const chipsSobre = esTablero && ((dst.porSobre ?? []).length + (sinSobre ? 1 : 0)) > 1 ? `<div class="chips fr-areas">${(dst.porSobre ?? []).map((x) => `<button class="chip ${x.nombre === frSobre ? 'on' : ''}" data-fr-sobre="${esc(x.nombre)}">${esc(x.nombre)} <small>${x.n}</small></button>`).join('')}${sinSobre ? `<button class="chip ${frSobre === '—' ? 'on' : ''}" data-fr-sobre="—">${destino === 'humanas' ? 'Sueltas' : 'Sin nombre'} <small>${sinSobre}</small></button>` : ''}<button class="chip ${frSobre ? '' : 'on'}" data-fr-sobre="">Todas <small>${todasDelDestino.length}</small></button></div>` : ''
  const chipsArea = esTablero ? chipsSobre : areas.length > 1 ? `<div class="chips fr-areas">${areas.map((a) => `<button class="chip ${a.id === area ? 'on' : ''}" data-fr-area="${a.id}" title="${esc(a.cubre)}">${esc(a.nombre)} <small>${a.abiertas}${a.altas ? ` · ${a.altas} alta${a.altas === 1 ? '' : 's'}` : ''}</small></button>`).join('')}<button class="chip ${area === 'todas' ? 'on' : ''}" data-fr-area="todas">Todas <small>${props.length}</small></button></div>` : ''
  const forjas = esMovil ? [] : d.forjas.filter(enDestino)
  const cerradas = (d.cerradas ?? []).filter(enDestino)
  const noSePuede = esMovil ? null : d.noSePuede
  const descartadas = cerradas.filter((c) => c.estado === 'descartada')
  const cuentaEtapa = (k) => (k === 'descartada' ? descartadas.length : props.filter((p) => p.etapa === k).length)
  const chipsEtapa = `<div class="chips fr-etapas">${ETAPAS_FR.filter(([k]) => !esTablero || k === 'abierta' || k === 'descartada').map(([k, n]) => `<button class="chip ${k === etapa ? 'on' : ''}" data-fr-etapa="${k}">${n} <small>${cuentaEtapa(k)}</small></button>`).join('')}<button class="chip ${etapa === 'todas' ? 'on' : ''}" data-fr-etapa="todas">Todas</button></div>`
  const modulos = d.modulos ?? []
  const modDe = (id) => modulos.find((m) => m.id === id) ?? { id, nombre: id, aqui: true }
  const vistaForja = frVista === 'forja'
  const enCurso = d.forjas.filter((f) => ['haciendo', 'lista'].includes(f.estado)).length
  const vistas = $('#fr-vistas')
  if (vistas) {
    vistas.innerHTML = [['fragua', 'Fragua', props.length], ['forja', 'Forja', enCurso]].map(([k, n, c]) => `<button role="tab" data-fr-vista="${k}" aria-selected="${frVista === k}">${n}${c ? ` <small class="tenue">${c}</small>` : ''}</button>`).join('')
    $$('[data-fr-vista]', vistas).forEach((b) => (b.onclick = () => { frVista = b.dataset.frVista; refrescarFragua() }))
  }
  for (const [sel, ver] of [['#fr-pedir', !vistaForja], ['#fr-destinos', !vistaForja], ['.pasos', vistaForja]]) { const el = $(sel); if (el) el.hidden = !ver }
  // Dónde está lo forjado de cada una (Fragua #209): en rama, aplicada en la nube, descartada… y si lleva una semana esperando.
  const lineaForja = (f) => f ? `<p class="tenue chico fr-estado">⚒ Forja #${f.id}: ${esc(f.texto)}${f.archivos ? ` · ${f.archivos} archivos` : ''}${f.viejo ? ` · <b class="fr-viejo">hace ${f.dias} días sin aplicar</b>` : ''} <button class="btn btn-chico" data-ver="${f.id}">Ver</button>${f.enlace ? ` <a href="${esc(f.enlace)}" target="_blank" rel="noopener">diff ↗</a>` : ''}</p>` : ''
  // La nota de un tablero: de qué proyecto o edificio, cuándo salió y qué hacer con ella (no se forja).
  const notaTablero = (p) => `
        <article class="tarjeta" data-prop="${p.id}">
          <div class="tarjeta-cab">#${p.id}${p.sobre ? `<span class="chip">${esc(p.sobre)}</span>` : ''}${p.prioridad === 'alta' ? '<span class="estado-chip vivo">alta</span>' : ''}${p.origen === 'chat' ? '<span class="chip" title="Salió de hablar con Mastropiero">chat</span>' : ''}<span class="espacio"></span>${p.creada_en ? `<small class="tenue">${fecha(p.creada_en)}</small>` : ''}</div>
          <h4>${esc(p.titulo)}</h4>
          ${p.detalle ? `<p class="recorte" title="Tocá para ver todo">${esc(p.detalle)}</p>` : ''}
          <div class="tarjeta-pie"><button class="btn btn-chico btn-primario" data-hecha>✓ Hecha</button><span class="espacio"></span><button class="btn btn-chico" data-fr-seccion title="Pasar a otra sección">⇄</button><button class="btn btn-chico" data-mover title="Pasala a un encargo, una idea o un proyecto">Mover a…</button><button class="btn btn-chico" data-descartar>Descartar</button></div>
        </article>`
  const tarjeta = (p) => esTablero ? notaTablero(p) : `
        <article class="tarjeta" data-prop="${p.id}">
          <div class="tarjeta-cab">#${p.id}<button class="chip" data-fr-cambiar-area title="Cambiar de categoría (queda registro de la anterior)">${esc((d.areas ?? []).find((a) => a.id === p.area)?.nombre ?? p.area ?? 'sin categoría')}</button>${p.prioridad ? `<span class="estado-chip ${p.prioridad === 'alta' ? 'vivo' : ''}">${esc(p.prioridad)}</span>` : ''}${p.origen === 'bloqueos' ? '<span class="chip" title="La armó sola el vigía de bloqueos">vigía</span>' : ''}${p.etapa && p.etapa !== 'abierta' ? `<span class="estado-chip ${p.etapa === 'aceptada' ? 'ok' : ''}">${esc(p.etapa)}</span>` : ''}<button class="chip" data-fr-modulo title="Módulo (en qué repo va el cambio)">${esc(modDe(p.modulo).nombre)}</button></div>
          <h4>${esc(p.titulo)}</h4>
          ${lineaForja(p.forja)}
          ${p.nota ? `<p class="tenue chico">◐ ${esc(p.nota)}</p>` : ''}
          ${p.enCola ? `<p class="tenue chico">⏳ En cola desde ${fecha(p.enCola)}: ${d.porNoche > 0 ? 'se forja sola cuando vuelva el token' : 'en pausa: se forja cuando usted la mande'}. <button class="btn btn-chico" data-sacar-cola>Sacar de la cola</button></p>` : ''}
          ${p.detalle ? `<p class="recorte" title="Tocá para ver todo">${esc(p.detalle)}</p>` : ''}
          <div class="tarjeta-pie">${noSePuede || esMovil || !modDe(p.modulo).aqui ? '<button class="btn btn-chico btn-primario" data-copiar title="Copia la propuesta como pedido, para pegarla en Claude Code">Copiar para Claude Code</button>' : `<button class="btn btn-chico btn-primario" data-forjar ${haciendo && !vencido ? 'disabled title="Hay una forja en curso"' : tk.aviso ? `title="${esc(tk.aviso)}"` : ''}>${vencido ? '⏳ A la cola' : '⚒ A la Forja'}</button>`}<span class="espacio"></span><button class="btn btn-chico" data-fr-seccion title="Pasar a otra sección (Web, Móvil, Mastropiero)">⇄</button><button class="btn btn-chico" data-mover title="No es de Deprocast: pasala a un encargo, una idea o un proyecto">Mover a…</button><button class="btn btn-chico" data-hecha title="Ya se resolvió por otro lado: queda como forjada">✓ Ya está</button><button class="btn btn-chico" data-descartar title="Descartar la propuesta">Descartar</button></div>
        </article>`
  const cierre = (c) => c.cerradaPor === 'commit' && c.cierre
    ? `<span class="chip" title="Cerrada sola porque el commit la nombra">por commit</span> ${c.cierre.url ? `<a href="${esc(c.cierre.url)}" target="_blank" rel="noopener"><code>${esc(c.cierre.sha.slice(0, 7))}</code> ↗</a>` : `<code>${esc(c.cierre.sha.slice(0, 7))}</code>`} <small class="tenue">${esc(c.cierre.autor)} · ${esc(String(c.cierre.fecha).slice(0, 10))}</small>`
    : c.cerradaPor === 'grupo' ? `<span class="chip">cubierta por #${c.cubiertaPor}</span>`
    : c.cerradaPor === 'forja' ? '<span class="chip">por su forja</span>' : '<span class="chip">a mano</span>'
  const htmlFragua = `${noSePuede ? `<p class="aviso">${esc(noSePuede)}</p>` : ''}
    ${tk.aviso && !esMovil ? `<div class="aviso"><b>⚠ ${esc(tk.aviso)}</b>${tk.enCola ? ` · ${tk.enCola} en cola` : ''}${tk.pasos ? `<details><summary class="tenue">Cómo renovarlo</summary><p class="chico">${esc(tk.pasos)}</p></details>` : ''}</div>` : ''}
    ${grupos.length ? `<section class="seccion">
      <div class="seccion-cab"><h3>Misma causa · ${grupos.length} ${grupos.length === 1 ? 'grupo' : 'grupos'}</h3><span class="tenue">Propuestas que son el mismo problema con otro nombre: se arreglan una vez. Forjar el grupo escribe el arreglo común; al aplicarse, las otras quedan cubiertas.</span></div>
      ${grupos.map((g) => `<div class="fr-grupo" data-grupo="${g.ids.join(',')}" data-principal="${g.principal}">
        <div class="fila"><b>${esc(g.nombre)}</b><span class="tenue chico">${g.ids.map((x) => `#${x}`).join(' · ')}</span><span class="espacio"></span>${noSePuede || esMovil ? '' : `<button class="btn btn-chico btn-primario" data-forjar-grupo ${haciendo && !vencido ? 'disabled' : ''}>⚒ Forjar el grupo</button>`}<button class="btn btn-chico" data-cubrir title="El arreglo común ya está: cierra las otras como cubiertas por #${g.principal}">Cubrir con #${g.principal}</button></div>
        <div class="tarjetas">${g.ids.map((x) => porId.get(x)).filter(Boolean).map(tarjeta).join('')}</div>
      </div>`).join('')}
    </section>` : ''}
    <section class="seccion">
      ${chipsEtapa}${chipsArea}
      <div class="seccion-cab"><h3>${esTablero ? 'Abiertas' : 'Propuestas abiertas'} · ${area === 'todas' ? props.length : `${sueltas.length} de ${props.length}`}</h3>${props.length ? `<button class="btn btn-chico btn-primario" data-fr-copiar-todo title="Copia todas las propuestas abiertas, de todas las categorías (título, categoría, prioridad y detalle), para pegarlas en el chat o en Claude Code">📋 Copiar todo</button>` : ''}${esTablero ? '' : '<span class="tenue">Las deja Mastropiero cuando ve algo para mejorar (o se las pedís en el chat). Forjar una la convierte en un cambio para revisar. Un commit que dice «Fragua #N» la cierra sola.</span>'}</div>
      ${etapa === 'descartada' ? (descartadas.map((c) => `<div class="forja-fila" data-cerrada="${c.id}"><span class="num">#${c.id}</span><span class="que"><b title="${esc(c.titulo)}">${esc(c.titulo)}</b><small>${fecha(c.resueltaEn)}</small></span><span></span><span></span></div>`).join('') || '<p class="tenue">Nada.</p>')
        : sueltas.length ? `<div class="tarjetas">${sueltas.map(tarjeta).join('')}</div>` : props.length ? '<p class="tenue">Nada en este filtro.</p>' : esTablero ? '<p class="vacio">Vacío.</p>' : '<p class="vacio">No hay propuestas abiertas. Pedí una mejora arriba o contale al chat qué cambiarías.</p>'}
    </section>
    ${cerradas.length ? `<section class="seccion"><details>
      <summary><h3 class="en-linea">Cerradas en las últimas dos semanas · ${cerradas.length}</h3> <span class="tenue">las que cerró un commit se pueden reabrir</span></summary>
      ${cerradas.map((c) => `<div class="forja-fila" data-cerrada="${c.id}">
        <span class="num">#${c.id}</span>
        <span class="que"><b title="${esc(c.titulo)}">${esc(c.titulo)}</b><small>${c.estado === 'descartada' ? 'descartada · ' : ''}${fecha(c.resueltaEn)}</small></span>
        <span>${cierre(c)}</span>
        ${c.cerradaPor === 'commit' || c.cerradaPor === 'grupo' ? '<button class="btn btn-chico" data-reabrir title="No era el commit que correspondía: vuelve a abierta">Reabrir</button>' : '<span></span>'}
      </div>`).join('')}
    </details></section>` : ''}`
  // La Forja (Fragua #370 y #366): cada forja con su número, su módulo, su rama, el resultado y, si falló, por qué; juntas por módulo.
  const filtroF = FILTROS_FORJA.find(([k]) => k === frForjaFiltro)
  const todasF = d.forjas
  const cuentaF = (estados) => todasF.filter((f) => estados.includes(f.estado)).length
  const visibles = filtroF ? todasF.filter((f) => filtroF[2].includes(f.estado)) : todasF
  const porModulo = [...modulos.map((m) => m.id), ...new Set(visibles.map((f) => f.modulo))].filter((m, i, xs) => xs.indexOf(m) === i).map((m) => ({ m: modDe(m), xs: visibles.filter((f) => (f.modulo ?? 'deprocastweb') === m) })).filter((g) => g.xs.length)
  const filaForja = (f) => {
    const [txt, clase] = ESTADO_FORJA[f.estado] ?? [f.estado, '']
    const titulo = (f.pedido || '').split('\n')[0]
    return `<div class="forja-fila">
          <span class="num">#${f.id}</span>
          <span class="que"><b title="${esc(titulo)}">${esc(titulo)}</b><small>${f.propuestaId ? `propuesta #${f.propuestaId} · ` : ''}${fecha(f.creadaEn)}${f.rama && !f.real?.texto?.includes(f.rama) ? ` · <code>${esc(f.rama)}</code>` : ''}${f.real ? ` · ${esc(f.real.texto)}${f.real.viejo ? ` · <b>hace ${f.real.dias} días sin aplicar</b>` : ''}` : ''}${f.archivos?.length ? ` · ${f.archivos.length} archivo${f.archivos.length === 1 ? '' : 's'}` : ''}${f.paso ? ` · <span class="pensando">${esc(f.paso)}…</span>` : ''}</small>${f.motivo ? `<small class="fr-motivo">✕ ${esc(f.motivo)}</small>` : ''}</span>
          <span class="estado-chip ${clase}">${txt}</span>
          ${['lista', 'rota', 'fallo', 'permisos', 'interrumpida', 'aplicada', 'revertida'].includes(f.estado) ? `<button class="btn btn-chico" data-ver="${f.id}">Ver</button>` : '<span></span>'}
        </div>`
  }
  const htmlForja = `${noSePuede ? `<p class="aviso">${esc(noSePuede)}</p>` : ''}
    <section class="seccion">
      <div class="chips fr-etapas">${FILTROS_FORJA.map(([k, n, est]) => `<button class="chip ${frForjaFiltro === k ? 'on' : ''}" data-fr-forja="${k}">${n} <small>${cuentaF(est)}</small></button>`).join('')}<button class="chip ${filtroF ? '' : 'on'}" data-fr-forja="todas">Todas <small>${todasF.length}</small></button></div>
      ${d.rama ? `<p class="tenue chico">Se aplican sobre <code>${esc(d.rama)}</code>.</p>` : ''}
      ${porModulo.map((g) => `<div class="fr-modulo"><h3>${esc(g.m.nombre)} <small class="tenue">${g.xs.length}</small>${g.m.url ? ` <a class="chico" href="${esc(g.m.url)}" target="_blank" rel="noopener">${esc(g.m.repo)} ↗</a>` : ''}</h3>${g.xs.map(filaForja).join('')}</div>`).join('') || '<p class="vacio">Nada en este filtro.</p>'}
    </section>`
  cont.innerHTML = vistaForja ? htmlForja : htmlFragua
  $$('[data-fr-area]', cont).forEach((b) => (b.onclick = () => { frArea = b.dataset.frArea; refrescarFragua() }))
  $$('[data-fr-sobre]', cont).forEach((b) => (b.onclick = () => { frSobre = b.dataset.frSobre || null; refrescarFragua() }))
  $$('[data-fr-etapa]', cont).forEach((b) => (b.onclick = () => { frEtapa = b.dataset.frEtapa; refrescarFragua() }))
  $$('[data-fr-forja]', cont).forEach((b) => (b.onclick = () => { frForjaFiltro = b.dataset.frForja; refrescarFragua() }))
  const errores = $('#fr-errores')
  if (errores) errores.hidden = esMovil || vistaForja
  // Copiar todo: todas las abiertas (de todas las categorías, aunque haya una elegida), como texto para pegar en el chat o en Claude Code.
  const copiarTodo = $('[data-fr-copiar-todo]', cont)
  if (copiarTodo) copiarTodo.onclick = async () => {
    const nombreArea = (id) => (d.areas ?? []).find((a) => a.id === id)?.nombre ?? id ?? 'sin categoría'
    const deQue = (p) => (esTablero ? p.sobre ?? 'sin nombre' : nombreArea(p.area))
    const lista = props
    const texto = [
      `La Fragua de Deprocast · ${dst.nombre}${dst.repo ? ` (${dst.repo})` : ''} · Propuestas abiertas · ${lista.length} (${new Date().toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' })})`,
      ...lista.map((p) => [
        `#${p.id} · ${deQue(p)}${p.prioridad ? ` · ${p.prioridad}` : ''} — ${p.titulo}`,
        p.forja ? `⚒ Forja #${p.forja.id}: ${p.forja.texto}` : '',
        p.nota ? `◐ ${p.nota}` : '',
        p.detalle ?? '',
      ].filter(Boolean).join('\n')),
    ].join('\n\n---\n\n')
    try { await navigator.clipboard.writeText(texto); toast(`${lista.length} propuestas copiadas<small>Pegalas donde quieras.</small>`, 'suave') }
    catch { abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>Propuestas abiertas</h2><p class="tenue">No pude copiar solo: seleccioná el texto y copialo.</p><pre class="fr-copia">${esc(texto)}</pre>`) }
  }
  $$('[data-prop]', cont).forEach((el) => {
    const id = Number(el.dataset.prop)
    const copiar = $('[data-copiar]', el)
    if (copiar) copiar.onclick = async () => {
      const p = d.propuestas.find((x) => x.id === id)
      try { await navigator.clipboard.writeText(`Propuesta #${p.id} de La Fragua de Deprocast (${dst.nombre}${dst.repo ? `, repo ${dst.repo}` : ''}${p.area ? ` · ${p.area}` : ''}): ${p.titulo}

${p.detalle ?? ''}

Revisá si sigue vigente en el código, implementala con tests y poné «Fragua #${p.id}» en el mensaje del commit: así se cierra sola.`); toast(`#${id} copiada<small>Pegala en Claude Code.</small>`, 'suave') } catch (e) { error(e) }
    }
    const forjar = $('[data-forjar]', el)
    if (forjar) forjar.onclick = async () => {
      try {
        const r = await api('/fragua', { propuestaId: id })
        toast(r.encolada ? `#${id} en cola<small>Se forja sola cuando vuelva el token.</small>` : r.enCola ? `#${id} en cola<small>${r.delante === 1 ? 'Hay otra forja delante' : `Hay ${r.delante} delante`}: arranca sola.</small>` : 'A la fragua<small>Te aviso en Hoy cuando termine.</small>')
        refrescarFragua()
      } catch (e) { error(e) }
    }
    const cambiar = $('[data-fr-cambiar-area]', el)
    if (cambiar) cambiar.onclick = () => {
      abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>#${id} · ¿En qué categoría va?</h2><p class="tenue">Queda registro de la anterior.</p><div class="fr-areas-elegir">${(d.areas ?? []).map((a) => `<button class="btn" data-a="${a.id}"><b>${esc(a.nombre)}</b><small class="tenue">${esc(a.cubre)}</small></button>`).join('')}</div>`)
      $$('#modal [data-a]').forEach((b) => (b.onclick = async () => { try { await api(`/propuestas/${id}/area`, { area: b.dataset.a }); cerrarModal(); refrescarFragua() } catch (e) { error(e) } }))
    }
    const seccion = $('[data-fr-seccion]', el)
    if (seccion) seccion.onclick = () => {
      abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>#${id} · ¿De qué sección es?</h2><div class="fr-areas-elegir">${(d.destinos ?? []).map((x) => `<button class="btn ${x.id === destino ? 'on' : ''}" data-s="${x.id}"><b>${esc(x.nombre)}</b><small class="tenue">${esc(x.cubre)}</small></button>`).join('')}</div>`)
      $$('#modal [data-s]').forEach((b) => (b.onclick = async () => { try { await api(`/propuestas/${id}/destino`, { destino: b.dataset.s }); cerrarModal(); toast(`#${id} → ${esc(b.querySelector('b').textContent)}`, 'suave'); refrescarFragua() } catch (e) { error(e) } }))
    }
    const mod = $('[data-fr-modulo]', el)
    if (mod) mod.onclick = () => {
      const actual = d.propuestas.find((x) => x.id === id)?.modulo
      abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>#${id} · ¿A qué módulo va?</h2><div class="fr-areas-elegir">${modulos.map((m) => `<button class="btn ${m.id === actual ? 'on' : ''}" data-m="${m.id}"><b>${esc(m.nombre)}</b><small class="tenue">${m.aqui ? 'se forja acá' : esc(m.repo || 'su repo')}</small></button>`).join('')}</div>`)
      $$('#modal [data-m]').forEach((b) => (b.onclick = async () => { try { await api(`/propuestas/${id}/modulo`, { modulo: b.dataset.m }); cerrarModal(); refrescarFragua() } catch (e) { error(e) } }))
    }
    const sacar = $('[data-sacar-cola]', el)
    if (sacar) sacar.onclick = async () => { try { await api(`/propuestas/${id}/cola`, {}); refrescarFragua() } catch (e) { error(e) } }
    $('[data-descartar]', el).onclick = async () => { try { await api(`/propuestas/${id}`, { estado: 'descartada' }); refrescarFragua() } catch (e) { error(e) } }
    $('[data-mover]', el).onclick = async () => {
      // No es de Deprocast (plan v38): a un encargo (Para delegar), una idea o una nota de un proyecto.
      const a = await preguntar('¿A dónde va? Escribí «encargo», «idea» o el nombre de un proyecto', 'encargo', { ok: 'Mover' })
      if (a == null || !a.trim()) return
      const v = a.trim().toLowerCase()
      const cuerpo = v === 'encargo' || v === 'idea' ? { a: v } : { a: 'proyecto', proyecto: a.trim() }
      try { const r = await api(`/propuestas/${id}/mover`, cuerpo); toast(`#${id} movida<small>${esc(r.destino)}</small>`, 'suave'); refrescarFragua() } catch (e) { error(e) }
    }
    $('[data-hecha]', el).onclick = async () => { try { await api(`/propuestas/${id}`, { estado: 'hecha' }); toast(`#${id} ${esTablero ? 'hecha' : 'forjada'}`, 'suave'); refrescarFragua() } catch (e) { error(e) } }
    const det = $('.recorte', el)
    if (det) det.onclick = () => det.classList.toggle('abierto')
  })
  $$('[data-ver]', cont).forEach((b) => (b.onclick = () => verForja(Number(b.dataset.ver), d.rama)))
  $$('[data-grupo]', cont).forEach((g) => {
    const ids = g.dataset.grupo.split(',').map(Number)
    const principal = Number(g.dataset.principal)
    const forjarG = $('[data-forjar-grupo]', g)
    if (forjarG) forjarG.onclick = async () => {
      try { const r = await api('/fragua', { propuestaId: principal, grupo: ids }); toast(r.encolada ? 'En cola<small>Se forja sola cuando vuelva el token.</small>' : r.enCola ? 'En cola<small>Arranca sola cuando termine la que está.</small>' : `El grupo a la fragua<small>Un arreglo para ${ids.length} propuestas.</small>`); refrescarFragua() } catch (e) { error(e) }
    }
    $('[data-cubrir]', g).onclick = async () => {
      if (!(await confirmar(`¿Cerrar ${ids.length - 1} como cubiertas por #${principal}?`, { detalle: 'Queda el rastro de cuál las absorbió; se pueden reabrir.', si: 'Cubrir' }))) return
      try { await api('/propuestas/cubrir', { principal, ids }); toast(`Cubiertas por #${principal}`, 'suave'); refrescarFragua() } catch (e) { error(e) }
    }
  })
  $$('[data-cerrada]', cont).forEach((fila) => {
    const b = $('[data-reabrir]', fila)
    if (b) b.onclick = async () => { try { await api(`/propuestas/${fila.dataset.cerrada}/reabrir`, {}); toast(`#${fila.dataset.cerrada} reabierta`, 'suave'); refrescarFragua() } catch (e) { error(e) } }
  })
  clearTimeout(fraguaEspera)
  if (haciendo) fraguaEspera = setTimeout(() => cuandoSeVea(() => { if (vista === 'fragua') refrescarFragua() }), 5000)
}

/** Las secciones arriba (las tres de código y los tres tableros): cuántas abiertas tiene cada una, su repo y (Mastropiero) el link a su página. */
function pintarDestinos(destinos, dst) {
  const nav = $('#fr-destinos')
  if (!nav) return
  const ICONO = { web: '◧', movil: '▯', desktop: '▭', mastropiero: '♪', proyectos: '◇', humanas: '✋', edificios: '⌂' }
  nav.innerHTML = `<div class="fr-destinos-fila">${destinos.map((x) => `<button class="fr-destino ${x.id === frDestino ? 'on' : ''}" data-fr-destino="${x.id}" title="${esc(x.cubre)}">
      <span class="fr-destino-ico">${ICONO[x.id] ?? '•'}</span><b>${esc(x.nombre)}</b><small>${x.abiertas}${x.altas ? ` · ${x.altas} alta${x.altas === 1 ? '' : 's'}` : ''}</small></button>`).join('')}</div>
    <div class="fr-destino-pie tenue chico">${esc((dst.cubre ?? '').replace(/^./, (x) => x.toUpperCase()))}${dst.url ? ` · <a href="${esc(dst.url)}" target="_blank" rel="noopener">${esc(dst.repo)} ↗</a>` : ''}${frDestino === 'movil' ? ' · se hace con Claude Code' : frDestino === 'desktop' ? ' · se hace con Cursor' : ''}${frDestino === 'mastropiero' ? ' · <button class="btn btn-chico" data-fr-ver-mastro>Ver a Mastropiero →</button>' : ''}</div>`
  $$('[data-fr-destino]', nav).forEach((b) => (b.onclick = () => { if (frDestino === b.dataset.frDestino) return; frDestino = b.dataset.frDestino; frArea = null; frSobre = null; refrescarFragua() }))
  const ver = $('[data-fr-ver-mastro]', nav)
  if (ver) ver.onclick = () => irA('mastropiero')
  const pasos = $('#principal .pasos')
  const tablero = FR_TABLEROS.includes(frDestino)
  if (pasos) pasos.style.display = FR_OTRO_REPO.includes(frDestino) || tablero ? 'none' : ''
  const tit = $('#fr-pedir-tit')
  if (tit) tit.textContent = tablero ? 'Anotar' : 'Pedir una mejora'
  const pista = $('#fr-pedir-pista')
  if (pista) pista.textContent = tablero ? '' : 'Mejor si es algo concreto y chico: un cambio por forja.'
  const noche = $('#fr-noche')
  if (noche) noche.style.display = tablero || FR_OTRO_REPO.includes(frDestino) ? 'none' : ''
  const pedido = $('#fr-pedir textarea')
  const QUE = { proyectos: 'Una idea o un pendiente de un proyecto (con su nombre).', humanas: 'Algo que te toca hacer: revisar, mandar un correo, decidir.', edificios: 'Una idea para la Academia, La Fragua, el Panteón, Ludus…' }
  if (pedido) pedido.placeholder = tablero ? QUE[frDestino] : frDestino === 'movil' ? 'Qué cambiar en la app del teléfono. Queda anotada para Claude Code.' : frDestino === 'desktop' ? 'Qué cambiar en Deprocast Desktop. Queda anotada para Cursor.' : frDestino === 'mastropiero' ? 'Qué cambiar en cómo piensa, habla o decide Mastropiero.' : 'Qué querés que cambie, con el detalle que tengas («que en la Criba la tecla d también descarte»). O forjá una de las propuestas de abajo.'
  const btn = $('#fr-pedir-btn')
  if (btn) btn.textContent = FR_OTRO_REPO.includes(frDestino) || tablero ? '＋ Anotar' : '⚒ Forjar'
}

function pintarDiff(diff) {
  return esc(diff ?? '').split('\n').map((l) => l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') ? `<span class="arch">${l}</span>` : l.startsWith('+') ? `<span class="mas">${l}</span>` : l.startsWith('-') ? `<span class="menos">${l}</span>` : l).join('\n')
}

async function verForja(id, rama) {
  let f
  try { f = await api(`/fragua/${id}`) } catch (e) { return error(e) }
  const [txt, clase] = ESTADO_FORJA[f.estado] ?? [f.estado, '']
  abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>Forja #${f.id} <span class="estado-chip ${clase}">${txt}</span></h2>
    <p class="tenue">${esc(f.pedido.split('\n')[0])}</p>
    ${f.resumen ? `<div class="seccion"><h3>Plan y resumen</h3><div class="md">${esc(f.resumen).replace(/\n/g, '<br>')}</div></div>` : ''}
    ${f.archivos.length ? `<p class="tenue">Toca: ${f.archivos.map((a) => `<code>${esc(a)}</code>`).join(' ')} · ${f.modo === 'pr' ? 'copia en la nube' : `rama <code>${esc(f.rama)}</code>`}</p>` : ''}
    ${f.prUrl ? `<p><a href="${esc(f.prUrl)}" target="_blank" rel="noopener">Pull request #${f.prNumero} en GitHub ↗</a></p>` : ''}
    ${f.diff ? `<div class="fr-diff">${pintarDiff(f.diff)}</div>` : ''}
    ${f.salida ? `<details ${f.estado !== 'lista' ? 'open' : ''}><summary class="tenue">Salida de la verificación</summary><pre class="fr-diff">${esc(f.salida)}</pre></details>` : ''}
    <div class="fila mt-3">${f.estado === 'lista' ? `<button class="btn btn-primario" id="fr-aplicar">${f.modo === 'pr' ? 'Aprobar (mergea el pull request)' : `Aplicar a ${esc(rama ?? 'la rama actual')}`}</button>` : ''}${f.estado === 'permisos' ? '<button class="btn btn-primario" id="fr-reintentar">Abrir el pull request</button>' : ['interrumpida', 'fallo'].includes(f.estado) ? '<button class="btn" id="fr-reintentar">Volver a forjar</button>' : ''}${['lista', 'rota', 'fallo', 'permisos', 'interrumpida'].includes(f.estado) ? '<button class="btn" id="fr-descartar">Descartar</button>' : ''}${f.estado === 'aplicada' && f.mergeSha ? '<button class="btn btn-peligro" id="fr-revertir">Revertir</button>' : ''}</div>`)
  if ($('#fr-aplicar')) $('#fr-aplicar').onclick = async () => {
    const nube = f.modo === 'pr'
    if (!(await confirmar(nube ? '¿Aprobar este cambio?' : `¿Aplicar este cambio al código (rama ${rama ?? 'actual'})?`, { detalle: nube ? 'Se mergea en GitHub y la nube se actualiza sola en unos minutos. Si la versión nueva no levanta, la revierto sola.' : 'Después hay que reiniciar el servidor.', si: nube ? 'Aprobar' : 'Aplicar el cambio' }))) return
    try { await api(`/fragua/${id}/aplicar`, {}); cerrarModal(); toast(nube ? 'Aprobada<small>La nube se actualiza sola en unos minutos.</small>' : 'Aplicada<small>Reiniciá el servidor para que corra lo nuevo.</small>'); refrescarFragua() } catch (e) { error(e) }
  }
  if ($('#fr-revertir')) $('#fr-revertir').onclick = async () => {
    if (!(await confirmar('¿Revertir este cambio en main?', { detalle: 'Vuelve el código de antes; la nube se actualiza sola.', si: 'Revertir', peligro: true }))) return
    try { await api(`/fragua/${id}/revertir`, {}); cerrarModal(); toast('Revertida', 'suave'); refrescarFragua() } catch (e) { error(e) }
  }
  if ($('#fr-reintentar')) $('#fr-reintentar').onclick = async () => {
    try { const r = await api(`/fragua/${id}/reintentar`, {}); cerrarModal(); toast(r.forja ? 'Pull request abierto' : r.aviso || 'Forjando de nuevo'); refrescarFragua() } catch (e) { error(e) }
  }
  if ($('#fr-descartar')) $('#fr-descartar').onclick = async () => { try { await api(`/fragua/${id}/descartar`, {}); cerrarModal(); refrescarFragua() } catch (e) { error(e) } }
}
