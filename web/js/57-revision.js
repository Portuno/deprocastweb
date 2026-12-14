'use strict'
// La Revisión (plan v24): cómo le viene sirviendo Deprocast, medido con su propio feedback. Cuánto acierta cada cosa
// (clases, explicaciones, preguntas, visuales, fuentes, sugerencias, proyectos, el chat), los visuales por plantilla, qué
// sitios sirven, cuánto domina y retiene en cada dominio, y las lecciones que salieron de su feedback (se corrigen acá).

async function montarRevision() {
  $('#principal').innerHTML = `
    <div class="titulo"><h1>Revisión</h1><p>Lo que te sirve y lo que no, medido con tu feedback (👍/👎, estrellas, «no entendí», lo que aceptás y descartás). Los domingos se vuelve lecciones que entran a los prompts.</p></div>
    <div id="rev-cuerpo"><p class="tenue">Juntando…</p></div>
    <div id="rev-turnos"></div>
    <div id="rev-banco"></div>`
  pintarRevision()
  pintarTurnos()
  pintarBanco()
}

// El Benchmarkeador (Fragua #236): cada prueba contra el motor de siempre y dos alternativas, con su número.
async function pintarBanco() {
  const cont = $('#rev-banco')
  if (!cont) return
  let r
  try { r = await api('/benchmark') } catch (e) { return error(e) }
  const seg = (ms) => `${(ms / 1000).toFixed(1)} s`
  cont.innerHTML = `<section class="seccion"><div class="aca-sec-cab"><h3>Banco de pruebas de los motores</h3><span class="tenue chico">${r.en ? `Última corrida: ${new Date(r.en).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}. Corre solo los lunes; el veredicto queda como quántomo sellado.` : 'Todavía no corrió: lo hace los lunes a la madrugada (en la nube).'}</span>
      <button class="btn btn-chico" id="rev-banco-correr" title="Correr las cinco pruebas ahora (en la nube; unos minutos)">▶ Correr ahora</button></div>
    ${r.pruebas.map((p) => `<h4>${esc(p.nombre)}${p.veredicto.rotar ? ' <span class="estado-chip vivo">conviene rotar</span>' : p.veredicto.noDistingue ? ' <span class="chip" title="Todos los motores aciertan: hay que endurecer la prueba">no distingue</span>' : ''}</h4>
      <p class="chico tenue">Criterio: ${esc(p.criterio)}</p>
      <table class="rev-tabla"><thead><tr><th>Motor</th><th>Acierto</th><th>Créditos</th><th>Tiempo</th><th>Detalle</th></tr></thead><tbody>
        ${p.mediciones.map((m) => `<tr><td>${esc(m.modelo)}${m.porDefecto ? ' <small class="tenue">(el de siempre)</small>' : ''}${m.modelo === p.veredicto.ganador.modelo ? ' 🏆' : ''}</td><td>${Math.round(m.puntaje * 100)} %</td><td>${m.creditos ?? '—'}</td><td>${seg(m.ms)}</td><td class="chico">${esc(m.detalle ?? '')}</td></tr>`).join('')}</tbody></table>`).join('')}
    ${r.historia.length ? `<p class="chico tenue">Últimos 60 días: ${r.historia.map((h) => `${esc(h.modelo)} ${Math.round(h.acierto * 100)} % (${h.n} pruebas, ${h.creditos} cr.)`).join(' · ')}</p>` : ''}
  </section>`
  $('#rev-banco-correr').onclick = async (e) => {
    const b = e.currentTarget
    b.disabled = true
    toast('Corriendo el banco<small>Unos minutos: cinco pruebas contra tres motores.</small>', 'suave')
    try { await api('/benchmark', {}); pintarBanco() } catch (err) { error(err) } finally { b.disabled = false }
  }
}

// Los turnos del chat como métrica (Fragua #238): por día, por tipo, las causas que se repiten y cada turno con su resultado.
const RESULTADO = { acierto: ['👍 acierto', 'ok'], desvio: ['👎 desvío', 'mal'], error: ['⚠ error', 'mal'] }
async function pintarTurnos() {
  const cont = $('#rev-turnos')
  if (!cont) return
  let r
  try { r = await api('/revision/turnos?dias=14') } catch (e) { return error(e) }
  const seg = (ms) => (ms == null ? '—' : ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 1000)} s`)
  const hora = (ms) => new Date(ms).toLocaleString('es-AR', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  // Verde, amarillo o rojo según cuánto esperó él (lento: más de 30 s).
  const tono = (ms) => (ms == null ? '' : ms > 30_000 ? 'vel-mal' : ms > 12_000 ? 'vel-aviso' : 'vel-ok')
  const v = r.velocidad
  const nombre = (k) => ({ preparar: 'preparar', modelo: 'modelo', historial: 'historial', archivo: 'archivo', arch_vector: 'archivo · vector', arch_busqueda: 'archivo · búsqueda', arch_quantomos: 'archivo · quántomos', prompt: 'prompt' }[k] ?? k)
  const ks = (n) => (n == null ? '—' : `${Math.round(n / 1000)}k`)
  cont.innerHTML = `<section class="seccion"><div class="aca-sec-cab"><h3>Turnos del chat · 14 días</h3><span class="tenue chico">${r.total} turnos${r.tasa != null ? ` · acierta ${pct(r.tasa)}` : ''}</span></div>
    ${r.total ? `<div class="plata-stats">
      <div class="stat"><small>Mediana</small><b class="${tono(v.msMediana)}">${seg(v.msMediana)}</b></div>
      <div class="stat" title="El 10 % más lento tarda más que esto"><small>Lentos (p90)</small><b class="${tono(v.msP90)}">${seg(v.msP90)}</b></div>
      <div class="stat" title="Turnos de más de 30 s"><small>Más de 30 s</small><b class="${v.lentos ? 'vel-mal' : 'vel-ok'}">${v.lentos}</b></div>
      <div class="stat" title="Lo que esperás antes de que Mastropiero empiece a pensar (historial, archivo, prompt)"><small>Espera</small><b class="${tono(v.antesMediana)}">${seg(v.antesMediana)}</b></div>
      <div class="stat" title="Qué parte del turno trabajó el modelo; lo demás fue espera"><small>En el modelo</small><b>${pct(v.enModelo)}</b></div>
    </div>` : ''}
    ${v.herramientas.length || Object.values(v.preparar).some((ms) => ms >= 500) ? `<h4>Lo que más tarda</h4><ol class="vel-top">
      ${Object.entries(v.preparar).filter(([, ms]) => ms >= 500).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, ms]) => `<li>${esc(nombre(k))} <small>${seg(ms)} por turno</small></li>`).join('')}
      ${v.herramientas.map((h) => `<li><code>${esc(h.herramienta)}</code> <small>${seg(h.msMediana)} × ${h.veces}</small></li>`).join('')}
    </ol>` : ''}
    ${r.porDia.length ? `<table class="rev-tabla"><thead><tr><th>Día</th><th>Turnos</th><th>👍</th><th>👎</th><th>⚠</th><th>Mediana</th><th title="El 10 % más lento">p90</th><th title="Más de 30 s">Lentos</th><th title="Antes de que el modelo arranque">Espera</th><th title="Qué parte del turno trabajó el modelo">Modelo</th><th title="Tokens que se mandan al modelo en un turno (todas sus vueltas) y, entre paréntesis, el contexto fijo">Tokens</th></tr></thead><tbody>
      ${[...r.porDia].reverse().map((d) => `<tr><td>${esc(d.fecha)}</td><td>${d.turnos}</td><td>${d.aciertos}</td><td>${d.desvios}</td><td>${d.errores}</td><td class="${tono(d.msMediana)}">${seg(d.msMediana)}</td><td class="${tono(d.msP90)}">${seg(d.msP90)}</td><td>${d.lentos || '—'}</td><td>${seg(d.antesMediana)}</td><td>${pct(d.enModelo)}</td><td>${d.tokensMediana != null ? `${ks(d.tokensMediana)}${d.contextoMediana != null ? ` (${ks(d.contextoMediana)})` : ''}` : '—'}</td></tr>`).join('')}</tbody></table>` : '<p class="tenue">Todavía no hay turnos medidos.</p>'}
    ${r.porTipo.length ? `<p class="chico tenue">Por tipo: ${r.porTipo.map((t) => `${esc(t.tipo)} ${t.n} (${seg(t.msMediana)})`).join(' · ')}</p>` : ''}
    ${r.causas.length ? `<h4>Lo que más se repite</h4><ul class="rev-notas">${r.causas.map((c) => `<li>${c.tipo === 'error' ? '⚠' : '👎'} ×${c.veces} · ${esc(c.causa)}</li>`).join('')}</ul>` : ''}
    ${r.ultimos.length ? `<details open><summary class="tenue">Cada turno</summary><div class="rev-desliza"><table class="rev-tabla"><thead><tr><th>Cuándo</th><th>Tipo</th><th>Tardó</th><th title="Antes de que el modelo arranque">Espera</th><th>Modelo</th><th>Herram.</th><th>Vueltas</th><th>Tokens</th><th>Lo más lento</th><th>Herramientas</th><th>Resultado</th></tr></thead><tbody>
      ${r.ultimos.map((t) => `<tr><td class="nw">${hora(t.en)}</td><td>${esc(t.tipo)}</td><td class="${tono(t.ms)}"><b>${seg(t.ms)}</b></td><td>${seg(t.antes_ms)}</td><td>${seg(t.modelo_ms)}</td><td>${t.herramientas_ms ? seg(t.herramientas_ms) : '—'}</td><td>${t.vueltas}</td><td>${ks(t.tokens)}</td><td class="chico nw">${t.lento ? `${esc(nombre(t.lento.que))} <span class="tenue">${seg(t.lento.ms)}</span>` : '—'}${t.agotadas ? ` <span class="vel-mal" title="Llamadas al modelo que se quedaron sin respuesta el tiempo entero">⏱×${t.agotadas}</span>` : ''}</td><td class="chico">${t.herramientas.map(esc).join(', ') || '—'}</td><td>${t.resultado ? `<span class="estado-chip ${RESULTADO[t.resultado][1]}">${RESULTADO[t.resultado][0]}</span>` : '<span class="tenue">—</span>'}${t.causa ? `<br><small class="tenue">${esc(t.causa)}</small>` : ''}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
  </section>`
}

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)} %`)

async function pintarRevision() {
  const cont = $('#rev-cuerpo')
  if (!cont) return
  let r
  try { r = await api('/revision') } catch (e) { return error(e) }
  const conDatos = r.porSuperficie.filter((s) => s.n)
  cont.innerHTML = `
    <section class="seccion"><h3>Cuánto acierta cada cosa</h3>
      ${conDatos.length ? `<table class="rev-tabla"><thead><tr><th>Qué</th><th>Valoraciones</th><th>Le sirvió</th><th title="Lo mínimo que acierta con un 95 % de seguridad (con pocas valoraciones, baja)">Seguro</th></tr></thead><tbody>
        ${conDatos.map((s) => `<tr><td>${esc(s.nombre)}</td><td>${s.n}</td><td>${pct(s.tasa)}</td><td>${pct(s.cota)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="tenue">Todavía no valoraste nada. Usá 👍/👎 en el chat y en las clases, las ★ en los visuales y en el material de cada dominio.</p>'}
      ${r.sugerencias.aceptadas + r.sugerencias.rechazadas ? `<p class="chico">Lo que te propone aprender: aceptaste ${r.sugerencias.aceptadas} de ${r.sugerencias.aceptadas + r.sugerencias.rechazadas} (seguro: ${pct(r.sugerencias.cota)}).</p>` : ''}
    </section>
    <section class="seccion"><div class="aca-sec-cab"><h3>Lecciones</h3><button class="btn btn-chico" id="rev-destilar" title="Volver a sacar las lecciones de tu feedback ahora (en la nube)">↻ Destilar ahora</button></div>
      ${r.lecciones.length ? `<ul class="rev-lecciones">${r.lecciones.map((l) => `<li><span class="chip">${esc(r.porSuperficie.find((s) => s.superficie === l.superficie)?.nombre ?? l.superficie)}</span>
        <span class="f1">${esc(l.texto)}${l.fijada ? ' <small class="tenue">(tuya)</small>' : ` <small class="tenue">(${l.apoyo})</small>`}</span>
        <button class="btn btn-chico btn-icono" data-lec-editar="${l.id}" title="Corregirla (queda fija)">✎</button><button class="btn btn-chico btn-icono" data-lec-borrar="${l.id}" title="Borrarla">✕</button></li>`).join('')}</ul>`
        : '<p class="tenue">Cuando haya feedback suficiente (3 valoraciones nuevas de algo), los domingos salen las primeras.</p>'}
    </section>
    ${r.visuales.length ? `<section class="seccion"><h3>Visuales por plantilla</h3><table class="rev-tabla"><thead><tr><th>Plantilla</th><th>Hechos</th><th>Valorados</th><th>★</th><th>Tokens</th></tr></thead><tbody>
      ${r.visuales.map((v) => `<tr><td>${esc(v.plantilla)}</td><td>${v.n}</td><td>${v.valorados}</td><td>${v.estrellas ?? '—'}</td><td>${v.tokens != null ? v.tokens.toLocaleString('es-AR') : '—'}</td></tr>`).join('')}</tbody></table></section>` : ''}
    ${r.dominios.length ? `<section class="seccion"><h3>Tus dominios</h3><table class="rev-tabla"><thead><tr><th>Dominio</th><th>Nivel</th><th title="Promedio de lo que domina en los conceptos que ya vio">Domina</th><th title="Tarjetas que recordó de las que repasó">Retiene</th></tr></thead><tbody>
      ${r.dominios.map((d) => `<tr><td>${esc(d.tema)}</td><td>${d.nivel}</td><td>${pct(d.dominio)}</td><td>${d.repasos ? `${pct(d.retencion)} <small class="tenue">(${d.repasos})</small>` : '—'}</td></tr>`).join('')}</tbody></table></section>` : ''}
    ${r.fuentes.length ? `<section class="seccion"><h3>Qué sitios te sirven</h3><table class="rev-tabla"><thead><tr><th>Sitio</th><th>👍</th><th>👎</th></tr></thead><tbody>
      ${r.fuentes.map((f) => `<tr><td>${esc(f.sitio)}</td><td>${f.sirve}</td><td>${f.noSirve}</td></tr>`).join('')}</tbody></table></section>` : ''}
    ${r.chat.length ? `<section class="seccion"><h3>El chat, por semana</h3><table class="rev-tabla"><thead><tr><th>Semana del</th><th>👍</th><th>👎</th></tr></thead><tbody>
      ${r.chat.map((c) => `<tr><td>${esc(c.semana)}</td><td>${c.bien}</td><td>${c.mal}</td></tr>`).join('')}</tbody></table></section>` : ''}
    ${r.ultimas.length ? `<section class="seccion"><h3>Tus últimas notas</h3><ul class="rev-notas">${r.ultimas.map((d) => `<li>${d.valor === 1 || d.valor >= 4 ? '👍' : '👎'} <span class="tenue">${esc(r.porSuperficie.find((s) => s.superficie === d.superficie)?.nombre ?? d.superficie)}:</span> ${esc(d.nota)}</li>`).join('')}</ul></section>` : ''}`
  $('#rev-destilar').onclick = async () => {
    const b = $('#rev-destilar')
    b.disabled = true
    try { const x = await api('/lecciones/destilar', {}); toast(Object.keys(x).length ? 'Lecciones al día' : 'Nada nuevo para aprender todavía', 'suave'); pintarRevision() } catch (e) { error(e) } finally { b.disabled = false }
  }
  $$('[data-lec-editar]', cont).forEach((b) => (b.onclick = async () => {
    const l = r.lecciones.find((x) => x.id === Number(b.dataset.lecEditar))
    const texto = await preguntar('Corregí la lección (queda fija: la destilación no la cambia)', l.texto, { ok: 'Guardar' })
    if (!texto?.trim()) return
    try { await api(`/lecciones/${l.id}`, { texto }); pintarRevision() } catch (e) { error(e) }
  }))
  $$('[data-lec-borrar]', cont).forEach((b) => (b.onclick = async () => { try { await api(`/lecciones/${b.dataset.lecBorrar}`, { borrar: true }); pintarRevision() } catch (e) { error(e) } }))
}
