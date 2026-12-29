/**
 * El contrato de la API del dispositivo (Mobile 2.2): una sola lista de lo que un dispositivo (el teléfono, la app
 * nativa de escritorio en Rust, la que venga) puede pedirle a Deprocast en /api/dispositivo/*, con el token `dpd_…`
 * (salvo vincular). Es la fuente: el servidor no atiende una ruta que no esté acá (test/contrato-dispositivo.test.ts lo
 * verifica), el móvil copia este archivo (npm run traer-contrato en depromobile) y no pide nada que no esté, y
 * `npm run contrato` lo escribe en docs/api-dispositivo.json para los clientes que no son TypeScript.
 *
 * Cambiar algo que ya usa un cliente es romperlo: se agrega (y se sube VERSION); no se cambia en el lugar.
 */

/** Sube con cada ruta nueva o cambio compatible. */
export const VERSION = 29

export type Ruta = {
  /** Lo que va después de /api/dispositivo/. «:id» es un número; «:archivo», un nombre de archivo. */
  ruta: string
  metodo: 'GET' | 'POST'
  /** Para qué sirve, en una línea. */
  para: string
  /** El cuerpo (POST) o los parámetros (GET), en corto. */
  pide?: string
  /** Lo que devuelve, en corto. */
  da: string
  /** Desde qué versión de la app existe. */
  desde: string
  /** Sin token (solo vincular). */
  publica?: true
}

export const RUTAS: Ruta[] = [
  { ruta: 'vincular', metodo: 'POST', publica: true, para: 'Vincular con el código de 6 dígitos de Apps conectadas', pide: '{ codigo, nombre, plataforma: ios|android|web|otro, tipo: telefono|escritorio|… }', da: '{ token: "dpd_…", dispositivo }', desde: '1.0' },
  { ruta: 'hoy', metodo: 'GET', para: 'El paquete de Hoy: mensajes (los últimos 30, o los que pida hasta 300), lo que espera tu ok, actividad y uso', pide: '?mensajes=150 (opcional)', da: '{ dispositivo, estado, conversacion, hayMas, mensajes[{id, rol, texto, en}], paraValidar, servidorEn, marca, actividad, uso }', desde: '1.0' },
  { ruta: 'mensajes', metodo: 'GET', para: 'Los mensajes de la charla de hoy anteriores a uno (para cargarlos al subir)', pide: '?antes=<id>&n=60', da: '{ conversacion, hayMas, mensajes[{id, rol, texto, en}] }', desde: '2.22' },
  { ruta: 'cambio', metodo: 'GET', para: 'La marca barata de «algo cambió en Hoy»', da: '{ marca, servidorEn }', desde: '1.0' },
  { ruta: 'mensaje', metodo: 'POST', para: 'Escribirle a Mastropiero (con «compartido», lo que llegó por Compartir: links y textos quedan antes en el corpus)', pide: '{ texto, id?, en?, compartido?: true }', da: '{ ok, repetido? }', desde: '1.0' },
  { ruta: 'voz', metodo: 'POST', para: 'Un tramo de voz (WAV/M4A crudo); se transcribe', pide: 'cuerpo: audio · ?modo=dictado|pasivo|conversacion&inicio&fin&caminando&id&lat&lon&nota=1&db&dbMax&piso&llamada (2.12: un audio de mantener apretado, se contesta como mensaje)', da: '{ texto, destino: chat|nota|conversacion|nada|ajeno|silencio, hablante?, esEl? } (422: sin voz)', desde: '1.0' },
  { ruta: 'turnos', metodo: 'GET', para: 'Lo último que se dijo, con su hablante', pide: '?desde=<ms>', da: '{ turnos[{id, hablante, texto, inicio, fin, modo}], hablantes }', desde: '1.0' },
  { ruta: 'hablantes/:id', metodo: 'POST', para: 'Ponerle nombre a una voz', pide: '{ entidadId? , yo? }', da: 'Hablante', desde: '1.0' },
  { ruta: 'hablantes/:id/olvidar', metodo: 'POST', para: 'Olvidar una voz (borra su huella)', da: '{ ok }', desde: '1.0' },
  { ruta: 'personas', metodo: 'GET', para: 'Buscar en tus personas', pide: '?q=', da: '{ personas[{id, nombre, tipo}] }', desde: '1.0' },
  { ruta: 'capas', metodo: 'POST', para: 'Los minutos del día en capas (solo números)', pide: '{ minutos[MinutoCapa] }', da: '{ guardados }', desde: '1.0' },
  { ruta: 'rescate', metodo: 'GET', para: 'El estado del rescate de un teléfono recién vinculado', da: '{ estado, total, faltan, aSalvo, procesados }', desde: '1.0' },
  { ruta: 'rescate', metodo: 'POST', para: 'El inventario del rescate', pide: '{ items[{clave, tipo, nombre, bytes?, fecha?, meta?}] }', da: 'EstadoRescate', desde: '1.0' },
  { ruta: 'rescate/subir', metodo: 'POST', para: 'Un ítem crudo del rescate', pide: 'cuerpo: archivo o texto · ?clave=', da: '{ clave, estado }', desde: '1.0' },
  { ruta: 'rescate/cerrar', metodo: 'POST', para: 'Cerrar el rescate (de ahí en más, activo)', da: 'EstadoRescate', desde: '1.0' },
  { ruta: 'puntos', metodo: 'POST', para: 'Los puntos del recorrido', pide: '{ puntos[{en, lat, lon, precision}] }', da: '{ guardados }', desde: '1.0.1' },
  { ruta: 'mapa', metodo: 'GET', para: 'El recorrido de un día o de un rango', pide: '?dia=AAAA-MM-DD | ?desde=&hasta=', da: '{ fecha, puntos, paradas, distanciaKm, fuentes, ultimo }', desde: '1.0.1' },
  { ruta: 'ubicacion', metodo: 'POST', para: 'La ubicación en vivo (side quests cercanas)', pide: '{ lat, lon, precision?, en? }', da: '{ ok }', desde: '1.0.1' },
  { ruta: 'actividad', metodo: 'POST', para: 'Los pasos por día y por hora', pide: '{ dias[{fecha, pasos}], horas?[{hora, pasos}] }', da: 'Actividad', desde: '1.2' },
  { ruta: 'archivo', metodo: 'POST', para: 'Una foto, un video, un audio o un documento; se procesa de fondo', pide: 'cuerpo: archivo · ?id&nombre&tipo&nota&en&lat&lon&auto=1', da: '{ tipo, bytes, procesando } (202)', desde: '1.2' },
  { ruta: 'lugares', metodo: 'GET', para: 'Tus lugares y los que frecuentás sin nombre', da: '{ lugares[{id, nombre, lat, lon, tipo}], frecuentes[{lat, lon, dias, horas}] }', desde: '1.2' },
  { ruta: 'lugares', metodo: 'POST', para: 'Marcar un lugar', pide: '{ nombre, lat, lon, tipo?: casa|trabajo|empresa|tienda|destino|frecuente|otro }', da: '{ id, nombre, tipo }', desde: '1.2' },
  { ruta: 'uso', metodo: 'POST', para: 'El uso del teléfono por día (pantalla, desbloqueos, apps, sesiones y, desde 2.3, los cambios de app)', pide: '{ dias[DiaUso + cambios?[[t, paquete]]] }', da: '{ guardados, hoy }', desde: '1.3' },
  { ruta: 'avisos', metodo: 'GET', para: 'Lo que viene (para programar avisos locales) y el widget', da: '{ minutosAntes, avisos[{clave, titulo, cuerpo, en}], ahora?, paraValidar? }', desde: '1.3' },
  { ruta: 'pagos', metodo: 'POST', para: 'Los avisos de las apps de pago y banco', pide: '{ avisos[{paquete, app, titulo, texto, en}] }', da: '{ recibidos, sugeridos }', desde: '1.3' },
  { ruta: 'validar', metodo: 'GET', para: 'Una tanda de tarjetas para validar (desde 2.7, filtrada por tipo y ordenada)', pide: '?n=12&tipos=recuerdo,sueno&orden=variado|peso|nuevo|viejo|azar', da: '{ total, filtrado, tipos[{tipo, nombre, n}], orden, tarjetas[Tarjeta + en] }', desde: '1.6' },
  { ruta: 'validar/comentario', metodo: 'POST', para: 'Comentar una tarjeta (con @persona o #proyecto, que quedan vinculados); no la resuelve', pide: '{ tipo, id, texto, sobre?, entidades?[] }', da: '{ id, pieza, entidades[{id, nombre, tipo}] }', desde: '2.11' },
  { ruta: 'entidades', metodo: 'GET', para: 'Buscar entidades (personas, proyectos, empresas, lugares…) para nombrarlas en un comentario', pide: '?q=&tipo=', da: '{ entidades[{id, tipo, nombre, piezas}] }', desde: '2.11' },
  { ruta: 'validar/exportar', metodo: 'GET', para: 'Lo cribado (cada decisión) y lo que falta (todo lo pendiente, con fecha), con un resumen por tipo', da: '{ generado, fecha, resumen{tipo: {pendientes, aceptadas, rechazadas, editadas, solo, deshechas}}, validadas[{tipo, ref, accion, texto, sub, via, en}], cribadas[decisiones], pendientes[] }', desde: '2.7' },
  { ruta: 'validar', metodo: 'POST', para: 'Sí o no a una tarjeta', pide: '{ tipo, id, accion: aceptar|descartar, texto?, sub? (lo que se mostró, para el registro), parecidas?[] (la misma respuesta para esas) }', da: '{ ok }', desde: '1.6' },
  { ruta: 'adjunto/:archivo', metodo: 'GET', para: 'Un adjunto del chat (foto, PDF…)', pide: '?ancho= (miniatura)', da: 'el archivo', desde: '2.0' },
  { ruta: 'carga', metodo: 'POST', para: 'Cuándo estuvo enchufado (para el sueño estimado)', pide: '{ muestras[{en, cargando, nivel}] }', da: '{ guardadas }', desde: '2.1' },
  { ruta: 'animo', metodo: 'POST', para: 'Ánimo y energía, de 1 a 5', pide: '{ animo, energia?, en?, nota? }', da: '{ id, titulo } (422: fuera de 1–5)', desde: '2.1' },
  { ruta: 'sueno', metodo: 'POST', para: 'Lo que soñaste', pide: '{ texto, despertar?: HH:MM, fecha? }', da: '{ id, fecha }', desde: '2.1' },
  { ruta: 'escuchas', metodo: 'POST', para: 'Lo que sonó en las apps de música (de sus avisos de reproducción)', pide: '{ escuchas[{en, tema, artista, app?}] }', da: '{ nuevas }', desde: '2.3' },
  { ruta: 'contexto', metodo: 'POST', para: 'A qué wifi y a qué audio Bluetooth estaba conectado (cuando cambia)', pide: '{ en, wifi: string|null, bt: string[] }', da: '{ guardado }', desde: '2.3' },
  { ruta: 'llamadas', metodo: 'POST', para: 'Las llamadas del registro (quién, cuándo, cuánto, de qué tipo; nunca lo hablado)', pide: '{ llamadas[{en, numero?, nombre?, tipo: entrante|saliente|perdida|rechazada, duracionS}] }', da: '{ nuevas }', desde: '2.4' },
  { ruta: 'recibidos', metodo: 'POST', para: 'Quién te escribió (de los avisos de las apps de mensajería; nunca el texto)', pide: '{ mensajes[{en, app, remitente, conversacion?, grupo}] }', da: '{ nuevos }', desde: '2.4' },
  { ruta: 'run', metodo: 'GET', para: 'La run de hoy (en curso o propuesta): sus bandas, cuál toca y cuál sigue', da: '{ run|null, bandas[{id, titulo, detalle, categoria, inicio, fin, minutos, estado, nota}], ahora, siguiente, hechas }', desde: '2.5' },
  { ruta: 'run/banda', metodo: 'POST', para: 'Marcar una banda', pide: '{ id, estado: hecha|parcial|no|activa, nota? }', da: '{ id, estado }', desde: '2.5' },
  { ruta: 'run/arrancar', metodo: 'POST', para: 'Arrancar la run propuesta', pide: '{ id }', da: 'RunTelefono', desde: '2.5' },
  { ruta: 'run/siguiente', metodo: 'POST', para: 'Cerrar la banda de ahora y adelantar la que sigue', pide: '{ id }', da: 'RunTelefono', desde: '2.5' },
  { ruta: 'compras', metodo: 'GET', para: 'La lista de compras', da: '{ pendientes[Compra], comprados[Compra] }', desde: '2.5' },
  { ruta: 'compras', metodo: 'POST', para: 'Sumar a la lista', pide: '{ items[{item, cantidad?, nota?}] }', da: '{ nuevos[Compra], yaEstaban[Compra] }', desde: '2.5' },
  { ruta: 'compras/marcar', metodo: 'POST', para: 'Tachar (o volver a poner) de la lista', pide: '{ ids[], estado: comprado|pendiente|descartado }', da: '{ compras }', desde: '2.5' },
  { ruta: 'cerca', metodo: 'GET', para: 'Las geovallas a vigilar: side quests con lugar y tiendas si hay compras', da: '{ regiones[{id, tipo: side|compras, lat, lon, radio, titulo, cuerpo}] }', desde: '2.5' },
  { ruta: 'estado', metodo: 'GET', para: 'La última vez que llegó cada cosa de este teléfono', da: '{ servidorEn, ultimas{recorrido, escucha, pasos, uso, carga, llamadas, mensajes, sitios} }', desde: '2.5' },
  { ruta: 'error', metodo: 'POST', para: 'Un error de la app (para arreglarlo sin ver el teléfono)', pide: '{ mensaje, donde?, pila?, version?, en? }', da: '{ anotado }', desde: '2.5' },
  { ruta: 'plata', metodo: 'GET', para: 'El mes, lo gastado hoy y lo que espera tu firma (de los avisos del banco)', da: '{ mes{ingresos, gastos, neto, porCategoria, meta, avanceMeta}, hoy[Movimiento], sugeridos[{id, fecha, monto, moneda, descripcion}], categorias[] }', desde: '2.6' },
  { ruta: 'plata', metodo: 'POST', para: 'Anotar un gasto (monto negativo) o un ingreso', pide: '{ monto, descripcion?, categoria?, fecha? }', da: '{ id, monto, descripcion, categoria } (422: monto inválido)', desde: '2.6' },
  { ruta: 'plata/sugerido', metodo: 'POST', para: 'Firmar o descartar un movimiento sugerido', pide: '{ id, accion: aceptar|descartar }', da: '{ ok }', desde: '2.6' },
  { ruta: 'semana', metodo: 'GET', para: 'Los últimos 7 días en números y sus promedios', da: '{ dias[{fecha, pasos, km, suenoHoras, animo, pantallaMin, gastos, llamadas, recibidos, fotos}], promedio }', desde: '2.6' },
  { ruta: 'buscar', metodo: 'GET', para: 'Buscar en todo: corpus (palabras y significado), personas, misiones, lugares y la charla', pide: '?q=', da: '{ piezas[{id, titulo, fuente, fecha, extracto}], personas[], misiones[], lugares[], charla[] }', desde: '2.8' },
  { ruta: 'pieza/:id', metodo: 'GET', para: 'Una pieza del corpus para leer', da: '{ id, titulo, fuente, nivel, fecha, autor, url, contenido, largo }', desde: '2.8' },
  { ruta: 'gente', metodo: 'GET', para: 'Tu gente: a quién le toca (se pasó su «cada cuántos días») y las importantes con más silencio', da: '{ toca[Ficha], importantes[Ficha] }', desde: '2.8' },
  { ruta: 'gente/contacto', metodo: 'POST', para: '«Hablé hoy con …»: queda como último contacto', pide: '{ id }', da: '{ id, ultimoContacto }', desde: '2.8' },
  { ruta: 'respirar', metodo: 'GET', para: 'Los ejercicios de respiración (con sus fases) y cómo viene el mes', da: '{ ejercicios[{id, nombre, intencion, descripcion, fases[{tipo, seg}], ciclos, minutos, segundos}], resumen }', desde: '2.8' },
  { ruta: 'gasto', metodo: 'GET', para: 'El gasto de IA: el saldo del mes y a qué ritmo, hoy, las últimas 24 h, cada categoría con su modo, los usos y modelos que más gastan, otros proveedores y las últimas llamadas', pide: '?categoria=chat|directo|liga|fondo|taller&n=40', da: '{ en, saldo{mes, gastado, limite, queda, pct, ritmoDia, seAcaba, alcanza}, autopausa, hoy{creditos, llamadas, tokens, cachePct}, categorias[{id, nombre, modo, hasta, auto, creditosHoy, creditosMes, llamadasHoy}], horas[{hora, creditos, llamadas}], dias[{fecha, creditos}], modelos[], usos[{uso, categoria, creditos, llamadas}], otros[{proveedor, usos, tokens}], ultimas[{en, uso, categoria, modelo, motor, entrada, cache, salida, creditos, ms, ok}] }', desde: '2.9' },
  { ruta: 'gasto/modo', metodo: 'POST', para: 'Pausar, reanudar o potenciar una categoría (o todo menos el chat)', pide: '{ categoria: chat|directo|liga|fondo|taller|todo, modo: pausa|normal|potente, hasta?: ms (solo la pausa) }', da: '{ categorias } (como en gasto)', desde: '2.9' },
  { ruta: 'gasto/ajustes', metodo: 'POST', para: 'El saldo del mes (créditos) y la autopausa', pide: '{ limite?: número|null, autopausa?: 80|90|95|null }', da: '{ limite, autopausa }', desde: '2.9' },
  { ruta: 'respirar', metodo: 'POST', para: 'Anotar una sesión', pide: '{ ejercicio, segundos, completa?, animo?: mejor|igual|peor, nota? }', da: '{ anotada, id? }', desde: '2.8' },
  { ruta: 'tablero', metodo: 'GET', para: 'El tablero al abrir: lo que queda de hoy y lo próximo de la agenda, los correos sin leer y cómo está cada conexión', da: '{ en, agenda{hoy[{titulo, fecha, hora, fin, lugar, capa, url}], proximo, aviso}, correo{noLeidos, conectado}, conexiones[{id, nombre, ok, detalle}] }', desde: '2.13' },
  { ruta: 'calendario', metodo: 'GET', para: 'La agenda de unos días por capa (Google o .ics, la Línea, misiones, Radar, horario fijo), sin repetidos: lo mismo en dos capas es uno con «tambien»', pide: '?desde=AAAA-MM-DD&hasta=&capas=google,linea,mision,radar,horario (sin capas: google, linea y mision)', da: '{ items[{id, titulo, fecha, hora, fin, lugar, detalle, capa, url, fondo, tambien[]}], aviso, puedeCrear, capas }', desde: '2.14' },
  { ruta: 'calendario', metodo: 'POST', para: 'Crear un evento rápido en Google Calendar', pide: '{ titulo, fecha, hora?, duracionMin?, lugar? }', da: '{ id, titulo, url }', desde: '2.14' },
  { ruta: 'correo', metodo: 'GET', para: 'La bandeja con lo importante primero', pide: '?filtro=responder|no_leidos|todo|enviados&q=', da: '{ cuantos{responder, no_leidos, sin_triar}, correos[{id, de, asunto, fecha, leido, extracto, urgencia, resumen, pideRespuesta}] }', desde: '2.14' },
  { ruta: 'correo/:mail', metodo: 'GET', para: 'Un mail con su hilo', da: '{ id, de, para, asunto, fecha, link, resumen, cuerpo, hilo[{id, de, fecha, texto}] }', desde: '2.14' },
  { ruta: 'correo/:mail/proponer', metodo: 'POST', para: 'Una respuesta propuesta en su voz (no se guarda)', pide: '{ indicacion? }', da: '{ texto }', desde: '2.14' },
  { ruta: 'correo/:mail/borrador', metodo: 'POST', para: 'La respuesta como borrador en Gmail (nunca se manda sola); el mail sale de lo pendiente', pide: '{ texto }', da: '{ borrador, para, asunto, link, nota }', desde: '2.14' },
  { ruta: 'correo/:mail/atendido', metodo: 'POST', para: 'Sacar un mail de lo pendiente (o volverlo)', pide: '{ si? }', da: '{ ok }', desde: '2.14' },
  { ruta: 'musica', metodo: 'GET', para: 'Lo que sonó en 24 horas, la semana y el gusto', da: '{ hoy[{en, artista, tema, fuente}], semana{horas, escuchas, artistas[], temas[]}, gusto{desde, horas, artistas[], suben[]} | null }', desde: '2.14' },
  { ruta: 'app/uso', metodo: 'POST', para: 'El uso de la app: cuándo se abrió y cuánto en cada módulo (no repite si reintenta)', pide: '{ aperturas[ms], tramos[{modulo, desde, hasta}] }', da: '{ aperturas, tramos }', desde: '2.16' },
  { ruta: 'app/metricas', metodo: 'GET', para: 'Las métricas de la app: hoy, por día, módulos, racha', pide: '?dias=30', da: '{ hoy{fecha, aperturas, minutos}, dias[], racha, mejorRacha, promedio{aperturas, minutos}, modulos[{modulo, minutos, veces}] }', desde: '2.16' },
  { ruta: 'sitios', metodo: 'POST', para: 'Los sitios que visitó en los navegadores del teléfono (de la barra de direcciones; no repite si reintenta)', pide: '{ sitios[{url, desde, hasta, navegador?}] }', da: '{ nuevos }', desde: '2.17' },
  { ruta: 'sitios', metodo: 'GET', para: 'Los sitios de un día: visitas, minutos, dominios y las últimas direcciones', pide: '?fecha=AAAA-MM-DD', da: '{ fecha, visitas, minutos, dominios[{dominio, veces, minutos}], ultimas[{en, url, dominio, minutos, navegador}] }', desde: '2.17' },
  { ruta: 'nota', metodo: 'POST', para: 'Una nota atada a un lugar (desde una parada o desde donde está); queda en el corpus con el lugar y la hora', pide: '{ texto, lat, lon, en?, lugar? }', da: '{ id, titulo } (422: sin texto o sin lugar)', desde: '2.19' },
  { ruta: 'notas', metodo: 'GET', para: 'Lo anotado cerca de un punto, o en un lugar por su nombre', pide: '?lat=&lon=&radio=250 | ?q=Xàtiva', da: '{ notas[{id, titulo, texto, fecha, en}] } | { lugar, visitas[], piezas[], aviso }', desde: '2.19' },
  { ruta: 'privacidad', metodo: 'GET', para: 'Las zonas y franjas del recorrido que no se registran', da: '{ zonas[{nombre, lat, lon, radio}], franjas[{desde, hasta}], pausadoHasta }', desde: '2.19' },
  { ruta: 'privacidad', metodo: 'POST', para: 'Sumar o sacar una zona privada', pide: '{ que: zona|quitar_zona, nombre, lat?, lon?, radio? }', da: '{ zonas, franjas, pausadoHasta }', desde: '2.19' },
  { ruta: 'exportar', metodo: 'POST', para: 'Exportar a su Drive (carpeta Mastropiero): métricas, Validar (cribado y pendiente, CSV) o el Diario de un día', pide: '{ que: metricas|validar|diario, fecha? }', da: '{ archivos[{titulo, link}] }', desde: '2.16' },
  { ruta: 'diario', metodo: 'GET', para: 'El Diario del día: todo lo capturado en una línea (cada momento con su clave, qué borra y, las charlas, sus turnos; sin lo sacado)', pide: '?fecha=AAAA-MM-DD', da: 'DiarioDia { fecha, resumen, momentos[{…, clave, borra, partes?}], ocultos, pasosPorHora, mapa }', desde: '2.2' },
  { ruta: 'diario', metodo: 'POST', para: 'Sacar un momento del Diario: ocultarlo (queda registrado) o borrarlo también en su origen; o devolver uno oculto. No vuelve con la sincronización', pide: '{ que?: quitar|devolver, clave, como: ocultar|borrar, fecha, tipo, titulo, desde?, hasta? }', da: '{ clave, como, borrado[] } | { clave, devuelto } (422: sin clave, o borrar lo que vive afuera)', desde: '2.21' },
  { ruta: 'voz/propia', metodo: 'GET', para: 'Si Deprocast reconoce su voz (Fragua #459): cuántas frases y desde cuándo; nunca la huella', da: '{ sabe, frases, en }', desde: '2.23' },
  { ruta: 'voz/propia', metodo: 'POST', para: 'Enseñar su voz con una frase de referencia (WAV): queda solo la huella, no el audio. O olvidarla', pide: 'cuerpo: WAV · ?nueva=1 (la primera frase: reemplaza) | ?que=olvidar', da: '{ sabe, frases, en, consistencia } (422: la frase no tenía voz)', desde: '2.23' },
  { ruta: 'voces', metodo: 'GET', para: 'Las voces de los agentes (Fragua #458): una tarjeta por agente con su voz asignada, y las voces de la nube', da: '{ agentes[{clave, nombre, para, input, proceso, output, hoy, voz{telefono, nube, vivo, velocidad, tono, idioma, citas, timbre, intensidad}}], nube{id: nombre}, vivo[{id, nombre, genero, tono, descripcion}], timbres[{id, nombre, para}] (2.27) }', desde: '2.23' },
  { ruta: 'voces', metodo: 'POST', para: 'Asignar (o cambiar) la voz de un agente; queda en la nube', pide: '{ clave, voz{telefono?, nube?, vivo?, velocidad?, tono?, idioma?, citas?, timbre?, intensidad? (2.27)} }', da: '{ clave, voz } (422: agente o voz que no existe)', desde: '2.23' },
  { ruta: 'voces/probar', metodo: 'POST', para: 'Probar una voz de la nube antes de asignarla: el mp3 de una frase corta', pide: '{ nube | vivo, texto?, timbre?, intensidad? (2.27: con el timbre, Fragua #477) }', da: '{ audio: base64, tipo: mp3|wav }', desde: '2.23' },
  { ruta: 'llamada', metodo: 'POST', para: 'Una llamada en vivo con un agente (Fragua #457): empezar (o retomar si cortó hace menos de 10 min) y terminar (queda en el Diario y, si habló, como pieza suya)', pide: '{ que: empezar|terminar|token, id?, agente?, vivo?: true (2.24: tiempo real), turnos?[{quien: el|agente, texto, en}], uso?{entrada, salida, ms, modelo}, eventos?[{en, que: silencio|vacia|reconexion|volvio|error, detalle}] (2.29: cómo anduvo el canal, Fragua #493) }', da: '{ id, agente, inicio, fin, cortes, piezaId, retomada?, vivo?{url, token, modelo, voz, idioma, silencioMs, instrucciones, timbre?, intensidad? (2.27: el teléfono aplica el timbre con src/timbres.ts)}, sinVivo? | minutos, turnos | token }', desde: '2.23' },
  { ruta: 'llamada/audio', metodo: 'POST', para: 'El sonido en bruto de una llamada en vivo, en pedazos y con los dos lados por separado: queda en el Archivo en tandas de 80 minutos con su metadata (no repite si reintenta)', pide: 'cuerpo: WAV (PCM de 16 bits, mono) · ?id= (la llamada) &pista=el|agente &desde= (ms en que empieza el pedazo)', da: '{ ok, guardado } | 422 si la llamada no existe (no reintentar)', desde: '2.30' },
  { ruta: 'marca', metodo: 'POST', para: 'Marcar un momento mientras graba (Fragua #460): queda la hora y, si hay, una nota; aparece en el Diario', pide: '{ en?, nota? }', da: '{ id, en, nota }', desde: '2.23' },
  { ruta: 'charla-ia', metodo: 'POST', para: 'Una charla de voz con una IA grabada en la compu en dos pistas: su ficha (la clave la pone el cliente; repetirla devuelve la misma)', pide: '{ clave, inicio, fin, ia, para, espero }', da: '{ id, estado: subiendo|procesando|lista|fallo } (422: sin clave o sin fecha)', desde: 'grabador 1' },
  { ruta: 'charla-ia/pista', metodo: 'POST', para: 'Una pista de esa charla, tal como se grabó (FLAC o WAV, hasta 300 MB). Con las dos, se transcribe sola; repetir la misma no la duplica', pide: 'cuerpo: el audio · ?id=&cual=microfono|sistema&sha=<sha-256 del archivo>', da: '{ id, estado } (422: el sha no coincide, no es FLAC ni WAV, o ya hay otra)', desde: 'grabador 1' },
  { ruta: 'academia', metodo: 'GET', para: 'La práctica de la Academia: una tanda de 12 preguntas de un dominio y nivel (las mismas de la web); sin dom, el que toca. Si faltan preguntas, se preparan en la nube y vuelve preparando', pide: '?dom=&n= | ?azar=1', da: '{ tema{dom, n, nombre, casa, nivel, verificado, mejor}, preguntas[{id, q, ops[], c, ex}], preparando, aprueba }', desde: '2.25' },
  { ruta: 'academia', metodo: 'POST', para: 'Anotar una tanda de la práctica en el perfil de la Academia (lo ve la web) y, si pasó y lo pide, dar el nivel por aprobado', pide: '{ dom, n, respuestas?[{id, ok}], aprobar? }', da: '{ ok, tot, paso, minimo, tema }', desde: '2.25' },
  { ruta: 'academia/temas', metodo: 'GET', para: 'Los dominios de la Academia por casa, con el nivel verificado de cada uno (para elegir qué practicar)', da: '{ casas[{id, nombre, dominios[{id, nombre, verificado}]}] }', desde: '2.25' },
  { ruta: 'diario/ocultos', metodo: 'GET', para: 'Lo sacado del Diario de un día (para devolver lo oculto)', pide: '?fecha=AAAA-MM-DD', da: '{ ocultos[{clave, tipo, titulo, como, en}] }', desde: '2.21' },
  { ruta: 'feed', metodo: 'GET', para: 'Lo del feed por cribar hoy (X, YouTube, Reddit), con la escala 1–12 y sus tramos (Fragua #449)', da: '{ items[{id, plataforma, url, titulo, texto, autor, fecha}], escala{slop, ok, audio, accion: [desde, hasta]} }', desde: '2.26' },
  { ruta: 'feed/:id/cribar', metodo: 'POST', para: 'Cribar un ítem del feed: 1–3 silencia la cuenta, 4–6 guarda, 7–9 extrae el audio y lo transcribe, 10–12 deja la acción en Tareas humanas', pide: '{ valor: 1..12, signo?: 1|-1, comentario?, tags?[] (proyectos), agente? }', da: '{ item, valor, signo, tramo: slop|ok|audio|accion, hecho[], piezaId }', desde: '2.26' },
]

/** La ruta del contrato que atiende un pedido (o null): «hablantes/12/olvidar» → «hablantes/:id/olvidar». */
export function rutaDe(pedida: string, metodo: string): Ruta | null {
  const p = pedida.replace(/^\/+|\/+$/g, '').split('?')[0]
  return RUTAS.find((r) => r.metodo === metodo && new RegExp(`^${r.ruta.replace(':id', '\\d+').replace(':archivo', '[^/]+').replace(':mail', '[^/]+')}$`).test(p)) ?? null
}

/** El contrato como JSON, para los clientes que no son TypeScript (la app nativa en Rust). */
export const comoJson = () => ({ version: VERSION, base: '/api/dispositivo/', autenticacion: 'Authorization: Bearer dpd_… (salvo vincular)', rutas: RUTAS })
