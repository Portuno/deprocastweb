'use strict'
// La máquina → Mastropiero: el cerebro de Deprocast, en una página. Como el programa de un concierto: el retrato y los
// números arriba, y diez movimientos (cómo habla, su personaje, cómo trabaja, qué ve en cada turno, sus herramientas,
// sus modelos, su memoria, cómo viene, lo que se le propone en La Fragua y los servidores MCP de afuera que usa). Todo sale del código y del documento de
// personalidad que corren de verdad (GET /api/mastropiero): si cambian, cambia la página.

let mastroFicha = null
const MS_ROMANOS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI']
const MS_SUP_ESTADO = { conectada: ['ok', 'conectada'], siempre: ['ok', 'siempre'], 'sin conectar': ['', 'sin conectar'] }
const MS_MCP_ESTADO = { arriba: ['ok', 'arriba'], abajo: ['mal', 'abajo'], sin_probar: ['', 'sin probar'] }
const MS_MODELO = { 'deepseek-v4-flash': 'DeepSeek Flash', 'deepseek-v4-pro': 'DeepSeek Pro', 'mimo-v2.6-flash': 'MiMo', 'qwen3.8-flash': 'Qwen', 'glm5.3-flash': 'GLM', hy4: 'Hy4' }
const MS_SUPERFICIE = { ceremonia: 'Ceremonias', chat: 'Chat', intima: 'Lo íntimo', tecnica: 'Lo técnico', voz_del_operador: 'En su voz' }
const MS_DOSIS = { plena: 'plena', minima: 'mínima', ninguna: 'sin personaje' }
const MS_MEMORIA = { hecho: 'Hechos', meta: 'Metas', preferencia: 'Preferencias', 'sueño': 'Sueños', vision: 'Visión', correccion: 'Correcciones' }
const MS_TURNO = { breve: 'Breve', confirmacion: 'Confirmación', completo: 'Completo' }

const msNum = (n) => Number(n ?? 0).toLocaleString('es-AR', { maximumFractionDigits: Number(n) >= 100 ? 0 : 1 })
const msMil = (n) => (Number(n) >= 1e6 ? `${msNum(n / 1e6)} M` : Number(n) >= 1000 ? `${msNum(n / 1000)} mil` : msNum(n))

async function montarMastropiero() {
  $('#principal').innerHTML = '<div id="mastro" class="ms"><p class="tenue">Afinando…</p></div>'
  try { mastroFicha = await api('/mastropiero') } catch (e) { return error(e) }
  if (vista !== 'mastropiero') return
  pintarMastropiero()
}

/** Un movimiento: su número romano, su nombre y lo de adentro. */
function msMovimiento(i, nombre, cuerpo, clase = '') {
  return `<section class="ms-mov ${clase}"><header><span class="ms-num">${MS_ROMANOS[i]}</span><h3>${esc(nombre)}</h3></header>${cuerpo}</section>`
}

function pintarMastropiero() {
  const f = mastroFicha
  const cont = $('#mastro')
  if (!f || !cont) return
  const r = f.rendimiento
  const memoriaTotal = f.memoria.porTipo.reduce((s, x) => s + x.n, 0)
  const datos = [
    [msNum(f.actividad.hoy), 'respuestas hoy'],
    [msNum(f.actividad.semana), 'en 7 días'],
    [r?.tasa != null ? `${Math.round(r.tasa * 100)} %` : '—', 'acierto'],
    [msNum(f.herramientas.total), 'herramientas'],
    [msNum(memoriaTotal), 'recuerdos'],
    [msNum(f.modelos.gasto.creditosMes), 'créditos del mes'],
  ]
  const modo = f.modelos.modo
  const tokensFijo = f.contexto.fijo.tokens
  const tokensMomento = f.contexto.momento.tokens
  const totalPrompt = Math.max(1, tokensFijo + tokensMomento)
  const maxDia = Math.max(1, ...(r?.dias ?? []).map((d) => d.turnos))
  const maxUso = Math.max(1, ...f.herramientas.usadas.map((u) => u.n))
  const maxGrupo = Math.max(1, ...f.herramientas.grupos.map((g) => g.herramientas.length))
  const siempre = f.reglas.filter((x) => x.siempre)
  const porTema = f.reglas.filter((x) => !x.siempre)

  cont.innerHTML = `
    <header class="ms-hero">
      <div class="ms-pentagrama" aria-hidden="true"></div>
      <div class="ms-sello" aria-hidden="true"><span>M</span></div>
      <div class="ms-hero-txt">
        <p class="ms-sobre">El cerebro de Deprocast</p>
        <h1>Mastropiero</h1>
        <blockquote class="ms-retrato">${esc(f.retrato)}</blockquote>
        <div class="ms-acciones">
          <button class="btn btn-primario" data-ms-hablar>Hablarle</button>
          <button class="btn" data-ms-fragua>En La Fragua${f.fragua.abiertas.length ? ` · ${f.fragua.abiertas.length}` : ''}</button>
          <button class="btn" data-ms-prompt>Ver el prompt entero</button>
          <span class="estado-chip ${modo === 'pausa' ? 'mal' : modo === 'potente' ? 'vivo' : 'ok'}" title="El modo del chat en Gasto">${modo === 'pausa' ? 'en pausa' : modo === 'potente' ? 'potente' : 'normal'}</span>
        </div>
      </div>
      <dl class="ms-datos">${datos.map(([v, t]) => `<div><dt>${esc(t)}</dt><dd>${v}</dd></div>`).join('')}</dl>
    </header>

    <div class="ms-grilla">
      ${msMovimiento(0, 'Cómo habla', `
        <p class="ms-lema">Trata de <b>usted</b> · cálido y filoso · lo útil primero</p>
        <div class="ms-largos" title="Largo de sus respuestas según por dónde le escribe">${(f.voz.largos ?? []).map((c) => `<div class="ms-largo"><span>${esc(c.nombre)}</span><div class="tl-seg">${['corto', 'medio', 'libre'].map((l) => `<button class="${c.largo === l ? 'on' : ''}" data-ms-largo="${c.id}" data-l="${l}">${l}</button>`).join('')}</div></div>`).join('')}</div>
        <ul class="ms-lista">${f.voz.reglas.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        ${f.voz.ejemplo.pregunta ? `<div class="ms-tono">
          <p class="ms-tono-preg">«${esc(f.voz.ejemplo.pregunta)}»</p>
          <div class="ms-tono-par"><div class="ms-mal"><b>Así no</b><p>${esc(f.voz.ejemplo.mal ?? '')}</p></div><div class="ms-bien"><b>Así</b><p>${esc(f.voz.ejemplo.bien ?? '')}</p></div></div>
        </div>` : ''}`, 'ms-ancho')}

      ${msMovimiento(1, 'El personaje', `
        <div class="ms-dosis">${f.personalidad.dosis.map((x) => `<span class="ms-dosis-${x.dosis}"><small>${esc(MS_SUPERFICIE[x.superficie] ?? x.superficie)}</small>${esc(MS_DOSIS[x.dosis] ?? x.dosis)}</span>`).join('')}</div>
        ${f.personalidad.secciones.map((s, i) => `<details class="ms-plegable"><summary>${esc(i === 0 ? 'Quién es' : s.titulo)}</summary>
          ${s.parrafos.map((p) => `<p>${esc(p)}</p>`).join('')}${s.vinetas.length ? `<ul class="ms-lista">${s.vinetas.map((v) => `<li>${esc(v)}</li>`).join('')}</ul>` : ''}</details>`).join('')}
        <p class="tenue chico"><code>${esc(f.personalidad.documento)}</code></p>`)}

      ${msMovimiento(2, 'Cómo trabaja', `
        <p class="ms-lema">${siempre.length} reglas siempre · ${porTema.length} según el tema</p>
        <ol class="ms-reglas">${siempre.slice(0, 8).map((x) => `<li>${esc(x.texto)}</li>`).join('')}</ol>
        ${siempre.length > 8 || porTema.length ? `<details class="ms-plegable"><summary>Ver las ${f.reglas.length}</summary>
          <ol class="ms-reglas" start="9">${siempre.slice(8).map((x) => `<li>${esc(x.texto)}</li>`).join('')}</ol>
          ${porTema.length ? `<p class="ms-sub">Con su tema</p><ul class="ms-lista">${porTema.map((x) => `<li>${esc(x.texto)}</li>`).join('')}</ul>` : ''}
        </details>` : ''}`)}

      ${msMovimiento(3, 'Qué ve en cada turno', `
        <div class="ms-anatomia" title="Lo fijo se reusa de la caché; lo del momento cambia con cada mensaje">
          <i class="ms-fijo" data-ancho="${(tokensFijo / totalPrompt) * 100}"></i><i class="ms-momento" data-ancho="${(tokensMomento / totalPrompt) * 100}"></i>
        </div>
        <div class="ms-leyenda"><span><i class="ms-fijo"></i>Fijo · ${msMil(tokensFijo)} tokens · en caché</span><span><i class="ms-momento"></i>Del momento · ${msMil(tokensMomento)}</span></div>
        <div class="ms-turnos">${f.contexto.turnos.map((t) => `<div><b>${esc(MS_TURNO[t.tipo] ?? t.tipo)}</b><small>${esc(t.que)}</small></div>`).join('')}</div>
        <p class="ms-sub">Viaja solo si el turno es de su tema</p>
        <div class="chips">${f.contexto.porTema.map((b) => `<span class="chip" title="Grupo ${esc(b.grupo)}">${esc(b.que)}</span>`).join('')}</div>
        <p class="tenue chico">Tope por turno: ${msMil(f.contexto.tokensTurno)} tokens · lo ya leído vuelve recortado a ${msNum(f.contexto.recorte)} caracteres</p>`)}

      ${msMovimiento(4, 'Sus herramientas', `
        <p class="ms-lema">${f.herramientas.nucleo.length} siempre a mano · ${f.herramientas.grupos.length} grupos que pide por tema</p>
        <div class="ms-nucleo">${f.herramientas.nucleo.map((h) => `<span class="ms-herr ms-${h.familia}" title="${esc(h.descripcion)}">${esc(h.nombre)}</span>`).join('')}</div>
        <div class="ms-barras">${f.herramientas.grupos.map((g) => `<details class="ms-grupo"><summary><span>${esc(g.id)}</span><span class="ms-barra"><i data-ancho="${(g.herramientas.length / maxGrupo) * 100}"></i></span><small>${g.herramientas.length}</small></summary>
          <div class="ms-nucleo">${g.herramientas.map((h) => `<span class="ms-herr ms-${h.familia}" title="${esc(h.descripcion)}">${esc(h.nombre)}</span>`).join('')}</div></details>`).join('')}</div>
        ${f.herramientas.usadas.length ? `<p class="ms-sub">Las que más usó en 30 días</p>
        <div class="ms-barras">${f.herramientas.usadas.map((u) => `<div class="ms-grupo-fila"><span>${esc(u.nombre)}</span><span class="ms-barra"><i data-ancho="${(u.n / maxUso) * 100}"></i></span><small>${u.n}</small></div>`).join('')}</div>` : ''}
        <div class="ms-leyenda"><span><i class="ms-lectura"></i>lee</span><span><i class="ms-accion"></i>hace</span><span><i class="ms-destructiva"></i>pide confirmación</span></div>`, 'ms-ancho')}

      ${msMovimiento(5, 'Sus modelos', `
        <div class="ms-cadenas">${f.modelos.cadenas.map((c) => `<div class="ms-cadena"><div><b>${esc(c.uso)}</b><small>${esc(c.que)}</small></div>
          <div class="ms-pildoras">${c.modelos.map((m, i) => `<span class="ms-pildora ${i === 0 ? 'primero' : ''}">${esc(MS_MODELO[m] ?? m)}</span>`).join('<span class="ms-flecha">→</span>')}</div></div>`).join('')}</div>
        <p class="tenue chico">Si el primero falla, pasa al siguiente. Chat hoy: ${msNum(f.modelos.gasto.creditosHoy)} créditos · ${msNum(f.modelos.gasto.llamadasHoy)} llamadas · <button class="btn btn-chico" data-ms-gasto>Gasto →</button></p>`)}

      ${msMovimiento(6, 'Su memoria', `
        <div class="ms-memoria">${f.memoria.porTipo.map((x) => `<div><dd>${msNum(x.n)}</dd><dt>${esc(MS_MEMORIA[x.tipo] ?? x.tipo)}</dt></div>`).join('') || '<p class="vacio">Todavía no anotó nada.</p>'}</div>
        ${f.memoria.ultimas.length ? `<p class="ms-sub">Lo último que aprendió</p><ul class="ms-lista">${f.memoria.ultimas.map((m) => `<li>${esc(m.texto)} <small class="tenue">${esc(m.fecha)}</small></li>`).join('')}</ul>` : ''}
        ${f.correcciones.length ? `<p class="ms-sub">Lo que usted le corrigió</p><ul class="ms-lista">${f.correcciones.map((c) => `<li>${esc(c.texto)}</li>`).join('')}</ul>` : ''}`)}

      ${msMovimiento(7, 'Cómo viene', r && r.turnos ? `
        <div class="ms-columnas" title="Turnos por día (14 días)">${r.dias.map((d) => `<div title="${esc(d.fecha)}: ${d.turnos} turnos${d.tasa != null ? ` · ${Math.round(d.tasa * 100)} % acierto` : ''}"><i data-alto="${(d.turnos / maxDia) * 100}" class="${d.tasa != null && d.tasa < 0.6 ? 'flojo' : ''}"></i><small>${esc(d.fecha.slice(8, 10))}</small></div>`).join('')}</div>
        <div class="ms-turnos">${r.porTipo.map((t) => `<div><b>${esc(MS_TURNO[t.tipo] ?? t.tipo)} · ${t.n}</b><small>${t.msMediana != null ? `${msNum(t.msMediana / 1000)} s de mediana` : ''}</small></div>`).join('')}</div>
        ${(r.tokensPorResultado ?? []).length ? `<p class="ms-sub">Tokens por turno según cómo salió</p>
        <div class="ms-turnos">${r.tokensPorResultado.map((t) => `<div><b>${esc({ acierto: '👍 Acierto', desvio: '👎 Desvío', error: 'Error' }[t.resultado] ?? 'Sin marcar')} · ${t.turnos}</b><small>${t.tokensMediana != null ? `${msMil(t.tokensMediana)} tokens de mediana` : ''}</small></div>`).join('')}</div>` : ''}
        ${r.causas.length ? `<p class="ms-sub">Lo que más falla</p><ul class="ms-lista">${r.causas.map((c) => `<li>${esc(c.causa)} <small class="tenue">×${c.veces}</small></li>`).join('')}</ul>` : ''}` : '<p class="vacio">Sin turnos en dos semanas.</p>')}

      ${msMovimiento(8, 'En La Fragua', `
        ${f.fragua.abiertas.length ? `<ul class="ms-fragua">${f.fragua.abiertas.slice(0, 8).map((p) => `<li><span class="num">#${p.id}</span>${esc(p.titulo)}${p.prioridad === 'alta' ? ' <span class="estado-chip vivo">alta</span>' : ''}</li>`).join('')}</ul>` : '<p class="vacio">Nada abierto para él.</p>'}
        <p class="tenue chico">${f.fragua.cerradas} cerradas en 30 días · <button class="btn btn-chico" data-ms-fragua>Su sección →</button></p>`)}

      ${msMovimiento(9, 'Servidores MCP', `
        ${(f.mcp ?? []).length ? `<div class="ms-mcp">${f.mcp.map((s) => { const [cl, et] = MS_MCP_ESTADO[s.estado] ?? MS_MCP_ESTADO.sin_probar; return `<div class="ms-mcp-fila${s.activo ? '' : ' apagado'}">
          <span class="estado-chip ${s.activo ? cl : ''}" title="${esc(s.error ?? '')}">${s.activo ? et : 'desconectado'}</span>
          <b title="${esc(s.url)}">${esc(s.nombre)}</b>
          <small>${esc(s.transporte.toUpperCase())} · ${s.alcance === 'todo' ? 'todo' : 'lectura'} · ${s.usables}/${s.herramientas} herramientas · tope ${s.tope}/turno</small>
          <small class="tenue" title="Últimos 30 días">${msMil(s.tokens30)} tokens · ${msNum(s.usos30)} usos${s.fallos30 ? ` · ${msNum(s.fallos30)} fallas` : ''}</small>
          <span class="ms-mcp-acc"><button class="btn btn-chico" data-mcp-probar="${s.id}">Probar</button><button class="btn btn-chico" data-mcp-activo="${s.id}" data-v="${s.activo ? 0 : 1}">${s.activo ? 'Desconectar' : 'Conectar'}</button><button class="btn btn-chico" data-mcp-quitar="${s.id}" title="Quitar">✕</button></span>
        </div>` }).join('')}</div>` : '<p class="vacio">Ninguno conectado.</p>'}
        <form class="ms-mcp-form" data-mcp-form>
          <input class="campo-suelto" name="nombre" placeholder="Nombre" required maxlength="60">
          <input class="campo-suelto" name="url" type="url" placeholder="https://…/mcp" required>
          <input class="campo-suelto" name="token" type="password" placeholder="Token" autocomplete="off">
          <select class="campo-suelto" name="alcance" title="Qué herramientas puede usar"><option value="lectura">Lectura</option><option value="todo">Todo</option></select>
          <input class="campo-suelto" name="tope" type="number" min="1" max="20" value="4" title="Llamadas por turno">
          <button class="btn btn-primario">Conectar</button>
        </form>`, 'ms-ancho')}
      ${f.superficies ? msMovimiento(10, 'Dónde actúa', `
        <p class="tenue">${esc(f.superficies.contexto)}</p>
        <div class="ms-mcp">${f.superficies.superficies.map((s) => { const [cl, et] = MS_SUP_ESTADO[s.estado] ?? MS_SUP_ESTADO['sin conectar']; return `<div class="ms-mcp-fila ms-sup-fila${s.estado === 'sin conectar' ? ' apagado' : ''}">
          <span class="estado-chip ${cl}">${et}</span>
          <b title="${esc(s.detalle ?? '')}">${esc(s.nombre)}</b>
          <small>${[s.lee && `lee ${s.lee}`, s.escribe && `escribe ${s.escribe}`, s.dispara && `dispara ${s.dispara}`].filter(Boolean).map(esc).join(' · ')}</small>
          <small class="tenue" title="${esc(s.herramientas.join(', '))}">${s.falta ? `Falta: ${esc(s.falta)}` : `${s.herramientas.length} herramientas`}</small>
        </div>` }).join('')}</div>`, 'ms-ancho') : ''}
    </div>`

  $$('[data-ancho]', cont).forEach((el) => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.ancho)))}%` })
  $$('[data-alto]', cont).forEach((el) => { el.style.height = `${Math.max(4, Math.min(100, Number(el.dataset.alto)))}%` })
  $$('[data-ms-fragua]', cont).forEach((b) => (b.onclick = () => irA('fragua/mastropiero')))
  // El largo por canal (Fragua #350): se guarda al tocar y vale desde el próximo mensaje.
  $$('[data-ms-largo]', cont).forEach((b) => (b.onclick = async () => {
    try {
      await api('/mastropiero/largo', { canal: b.dataset.msLargo, largo: b.dataset.l })
      const c = f.voz.largos.find((x) => x.id === b.dataset.msLargo)
      if (c) c.largo = b.dataset.l
      $$(`[data-ms-largo="${b.dataset.msLargo}"]`, cont).forEach((x) => x.classList.toggle('on', x === b))
      toast(`${esc(c?.nombre ?? '')}: ${b.dataset.l}`, 'suave')
    } catch (e) { error(e) }
  }))
  // Los servidores MCP (Fragua #357): conectar guarda y prueba; cada acción vuelve con la lista al día.
  const msMcp = async (ruta, cuerpo, ok) => {
    try {
      const r = await api(ruta, cuerpo)
      f.mcp = r.servidores
      pintarMastropiero()
      if (r.prueba?.estado === 'abajo') toast(`Abajo: ${esc(r.prueba.error ?? '')}`, 'error')
      else if (ok) toast(ok(r), 'suave')
    } catch (e) { error(e) }
  }
  $$('[data-mcp-probar]', cont).forEach((b) => (b.onclick = () => { b.disabled = true; msMcp('/mcp-servidores/probar', { id: Number(b.dataset.mcpProbar) }, (r) => `Arriba · ${r.prueba.herramientas} herramientas`) }))
  $$('[data-mcp-activo]', cont).forEach((b) => (b.onclick = () => { b.disabled = true; msMcp('/mcp-servidores', { id: Number(b.dataset.mcpActivo), activo: b.dataset.v === '1' }) }))
  $$('[data-mcp-quitar]', cont).forEach((b) => (b.onclick = async () => {
    const s = f.mcp.find((x) => x.id === Number(b.dataset.mcpQuitar))
    if (await confirmar(`¿Quitar ${s?.nombre ?? 'el servidor'}?`, { si: 'Quitar', peligro: true })) msMcp('/mcp-servidores/quitar', { id: Number(b.dataset.mcpQuitar) })
  }))
  const form = $('[data-mcp-form]', cont)
  if (form) form.onsubmit = (e) => {
    e.preventDefault()
    const d = Object.fromEntries(new FormData(form))
    form.querySelector('button').disabled = true
    msMcp('/mcp-servidores', { nombre: d.nombre, url: d.url, token: d.token || undefined, alcance: d.alcance, tope: Number(d.tope) }, (r) => `${esc(d.nombre)}: arriba · ${r.prueba?.herramientas ?? 0} herramientas`)
  }
  $('[data-ms-hablar]', cont).onclick = () => irA('chat')
  $('[data-ms-gasto]', cont).onclick = () => irA('gasto')
  $('[data-ms-prompt]', cont).onclick = () => abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>El prompt de Mastropiero</h2>
    <p class="tenue chico">Así sale ahora, con todos los temas. Lo fijo va primero y se reusa de la caché; lo del momento viaja pegado a su último mensaje.</p>
    <details open><summary><b>Fijo</b> · ${msMil(tokensFijo)} tokens</summary><pre class="ms-prompt">${esc(f.prompt.fijo)}</pre></details>
    <details><summary><b>Del momento</b> · ${msMil(tokensMomento)} tokens</summary><pre class="ms-prompt">${esc(f.prompt.momento)}</pre></details>`)
}
