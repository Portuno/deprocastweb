// El puente entre el edificio de la Academia y Deprocast. La página nació en claude.ai y usaba lo que le daba esa
// plataforma (window.claude.use: su base, el usuario, Claude con herramientas, la voz y las descargas). Acá todo eso lo
// da el servidor de Deprocast: lo que guarda vive en su base, el modelo corre en la nube (y cuenta en Gasto) y la voz
// es la de Mastropiero. Además: window.deprocast, para lo que cruza con el resto (proyectos, eventos, fuentes).
;(() => {
  // El tema: el mismo que eligió en Deprocast (claro, oscuro o el del sistema).
  try { const t = localStorage.getItem('mastro-tema'); if (t === 'claro') document.documentElement.dataset.theme = 'light'; else if (t === 'oscuro') document.documentElement.dataset.theme = 'dark' } catch {}

  const espera = (ms) => new Promise((ok) => setTimeout(ok, ms))
  /** Un pedido a la API. Lo largo sigue de fondo en el servidor (202 + clave): se pregunta hasta que termina. */
  async function api(ruta, cuerpo) {
    const r = await fetch('/api' + ruta, cuerpo === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })
    let j = await r.json().catch(() => ({}))
    if (r.status === 202 && j?.trabajo) {
      for (let i = 0; ; i++) {
        await espera(Math.min(4000, 1000 + i * 500))
        let t
        try { t = await (await fetch(`/api/trabajos/${j.trabajo}`)).json() } catch { continue }
        if (t.estado === 'listo') return t.resultado
        if (t.estado === 'error' || t.estado === 'perdido') throw Object.assign(new Error(t.error ?? 'Falló'), { code: /nube/i.test(t.error ?? '') ? 'not_granted' : 'error' })
      }
    }
    if (r.status === 401) { location.href = '/'; throw new Error('Sin sesión') }
    if (!r.ok) throw Object.assign(new Error(j?.error ?? `HTTP ${r.status}`), { status: r.status, code: /nube|Sin modelo/i.test(j?.error ?? '') ? 'not_granted' : r.status === 429 ? 'rate_limited' : 'error' })
    return j
  }

  // ─── la base: colecciones y documentos por ruta (como la de antes) ───
  // Lo que no se pudo guardar (el servidor se estaba reiniciando, o contestó una versión vieja sin esta ruta: Fragua
  // #428) no se pierde: queda en esta compu, se lee de acá mientras tanto y se reintenta hasta que entra.
  const CLAVE_PEND = 'academia-pendientes'
  const pendientes = (() => { try { return JSON.parse(localStorage.getItem(CLAVE_PEND) || '{}') ?? {} } catch { return {} } })()
  const anotarPend = () => { try { localStorage.setItem(CLAVE_PEND, JSON.stringify(pendientes)) } catch { /* sin lugar: queda en memoria */ } }
  const reintentable = (e) => !e?.status || e.status === 404 || e.status === 408 || e.status === 429 || e.status >= 500
  let reintento = null
  async function vaciarPendientes() {
    reintento = null
    for (const [ruta, datos] of Object.entries(pendientes)) {
      try { await api('/edificios/academia/doc', { ruta, datos }) } catch (e) { if (reintentable(e)) return void programarReintento(); console.warn('academia: no se pudo guardar', ruta, e) }
      if (pendientes[ruta] === datos) { delete pendientes[ruta]; anotarPend() }
    }
  }
  const programarReintento = () => { if (!reintento) reintento = setTimeout(vaciarPendientes, 30_000) }
  async function guardarDoc(ruta, datos) {
    try {
      const r = await api('/edificios/academia/doc', { ruta, datos })
      if (ruta in pendientes) { delete pendientes[ruta]; anotarPend() }
      return r
    } catch (e) {
      if (!reintentable(e)) throw e
      pendientes[ruta] = datos
      anotarPend()
      programarReintento()
      return { ruta, pendiente: true }
    }
  }
  if (Object.keys(pendientes).length) setTimeout(vaciarPendientes, 2000)
  const padreDe = (ruta) => ruta.split('/').slice(0, -1).join('/')
  const idDe = (ruta) => ruta.split('/').pop()
  const doc = (ruta) => ({
    id: idDe(ruta),
    set: (datos) => guardarDoc(ruta, JSON.parse(JSON.stringify(datos))),
    get: async () => {
      if (ruta in pendientes) return { exists: true, data: () => pendientes[ruta] }
      const d = (await api(`/edificios/academia/col?ruta=${encodeURIComponent(padreDe(ruta))}`)).docs.find((x) => x.id === idDe(ruta))
      return { exists: !!d, data: () => d?.datos ?? null }
    },
  })
  /** Una colección: lo del servidor, con lo que todavía no entró encima. */
  async function coleccion(ruta) {
    const docs = (await api(`/edificios/academia/col?ruta=${encodeURIComponent(ruta)}`)).docs.map((d) => ({ id: d.id, datos: d.datos }))
    for (const [r, datos] of Object.entries(pendientes)) {
      if (padreDe(r) !== ruta) continue
      const ya = docs.find((d) => d.id === idDe(r))
      if (ya) ya.datos = datos
      else docs.push({ id: idDe(r), datos })
    }
    return docs.map((d) => ({ id: d.id, data: () => d.datos }))
  }
  const db = {
    collection: (ruta) => ({ get: async () => ({ docs: await coleccion(ruta) }), doc: (id) => doc(`${ruta}/${id}`) }),
    doc,
  }

  // ─── el modelo (con herramientas que corren acá, en la página) ───
  const mensajesDe = (x) => (typeof x === 'string' ? [{ role: 'user', content: x }] : x.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) })))
  async function sample(entrada, o = {}) {
    const herramientas = (o.tools ?? []).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } } }))
    const msgs = mensajesDe(entrada)
    for (let vuelta = 0; vuelta < 8; vuelta++) {
      const r = await api('/edificios/academia/modelo', { mensajes: msgs, herramientas })
      if (!r.llamadas?.length || !o.tools?.length) { o.onText?.({ text: r.texto }); return { text: r.texto } }
      msgs.push({ role: 'assistant', content: r.texto || '', tool_calls: r.llamadas.map((c) => ({ id: c.id, type: 'function', function: { name: c.nombre, arguments: c.argumentos } })) })
      for (const c of r.llamadas) {
        const t = o.tools.find((x) => x.name === c.nombre)
        let salida
        try { salida = t ? await t.execute(JSON.parse(c.argumentos || '{}')) : { error: `No existe la herramienta ${c.nombre}` } } catch (e) { salida = { error: String(e?.message ?? e) } }
        msgs.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(salida).slice(0, 14000) })
      }
    }
    throw new Error('El tutor dio demasiadas vueltas')
  }
  sample.json = async (pedido, _o) => {
    const r = await api('/edificios/academia/modelo', { mensajes: [{ role: 'user', content: pedido }], json: true, maxTokens: 8000 })
    const t = String(r.texto ?? '').trim()
    try { return JSON.parse(t) } catch {}
    const m = t.match(/[[{][\s\S]*[\]}]/)
    if (m) return JSON.parse(m[0])
    throw new Error('El modelo no devolvió JSON')
  }

  // ─── la voz de Mastropiero (kokoro, con caché en el servidor) ───
  let sonando = null
  const tts = {
    speak: async (texto) => {
      const { urls } = await api('/edificios/academia/voz', { texto })
      sonando?.pause()
      for (const u of urls) { await new Promise((ok) => { const a = new Audio(u); sonando = a; a.onended = ok; a.onerror = ok; a.play().catch(ok) }) }
    },
  }

  // ─── bajar un archivo ───
  const downloads = { save: async ({ filename, data }) => { const a = document.createElement('a'); a.href = URL.createObjectURL(data); a.download = filename; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove() }, 1000) } }

  const capacidades = { db, user: { id: async () => 'yo' }, sample, tts, downloads }
  window.claude = { use: async (que) => capacidades[que] ?? null }

  // ─── lo que cruza con Deprocast ───
  window.deprocast = {
    api,
    contexto: () => api('/edificios/academia/contexto'),
    decidir: (id, estado, extra = {}) => api(`/edificios/academia/eventos/${id}`, { estado, ...extra }),
    evento: (e) => api('/edificios/academia/evento', { formato: 'gnosis-evento', version: '0.1', ...e }),
    async cargarEdificio(archivo) {
      const r = await fetch(`/api/edificios/academia/cargar?nombre=${encodeURIComponent(archivo.name)}`, { method: 'POST', body: archivo })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
      return j
    },
    async importarDatos(archivo) { return api('/edificios/academia/datos', JSON.parse(await archivo.text())) },
  }
})()
