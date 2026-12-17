# Encargos: Mastropiero le manda órdenes a un artefacto

Un artefacto (Slop or Not, Chwit, Morpheon, Corruptópolis, Terreta Hub o la app que venga) recibe órdenes de Mastropiero cuando el dueño se las pide desde el chat, Telegram o WhatsApp. La orden queda en una cola con su destino y su origen; la app la lee, la toma y la cierra con su respuesta, que vuelve a la charla de donde salió.

Esto es lo que hay que pegarle a quien construye el artefacto.

## Conectarse

En Deprocast, *Apps conectadas* → nueva app con el permiso **`encargos`**. El nombre de la app dice qué encargos lee: «Chwit» lee los de Chwit, «Slop or Not» los de Slop or Not. El token (`dpc_…`) se ve una sola vez.

Todo pedido lleva `Authorization: Bearer dpc_…`. Sin token: 401. Sin el permiso: 403.

## Leer lo que hay para hacer

```http
GET https://<servidor>/api/apps/encargos
```

```json
{
  "app": "Chwit",
  "destinos": ["chwit"],
  "encargos": [
    { "id": 12, "destino": "chwit", "orden": "Publicá el hilo sobre los 72 vectores", "contexto": "pieza #12",
      "origen": "telegram", "estado": "pendiente", "creadoEn": 1797000000000 }
  ]
}
```

Vienen los pendientes de su destino y los que ya tomó esta app, los más viejos primero (hasta 50). Consultar cada uno o dos minutos alcanza.

## Tomarlo

```http
POST https://<servidor>/api/apps/encargos/12/tomar
```

Lo marca `tomado` por esta app: ninguna otra lo toma. Es opcional (se puede cerrar directo), pero sirve si hacerlo tarda.

## Cerrarlo

```http
POST https://<servidor>/api/apps/encargos/12
Content-Type: application/json

{ "estado": "hecho", "respuesta": "Publicado: https://…" }
```

`estado` es `hecho` (por defecto) o `fallido`. La `respuesta` (hasta 8.000 caracteres) le llega al dueño en la charla de donde salió la orden, como mensaje de Mastropiero: «✅ Chwit hizo el encargo #12 (…): …» o «⚠️ Chwit no pudo con el encargo #12 (…): …». Un encargo cerrado o cancelado no se vuelve a cerrar (400).

## Lo que no es

- No es para mejoras del artefacto: eso es una propuesta de La Fragua.
- La app no le puede mandar órdenes a Mastropiero por acá: para hablarle está `POST /api/apps/mensaje` (permiso `mensaje`).
