# 🎮 API Cotizaciones Play

API REST en Node.js y Express para cotizar y comparar precios de videojuegos PS4/PS5 en tiendas chilenas. Busca dinámicamente por nombre del juego y plataforma en lugar de depender de URLs fijas de producto.

## 📋 Características

- **Búsqueda dinámica por nombre con fallback y filtro de relevancia**: consulta las tiendas usando `${game.name} ${game.platform}` y, si una tienda no arroja resultados relevantes con precio, prueba en cascada los `aliases` del catálogo y variantes automáticas (sin tildes, números arábigos ↔ romanos, guiones). Descarta relleno del buscador (consolas, figuras, otras plataformas, ediciones distintas u otros títulos) y etiqueta los productos usados o reacondicionados (`condition` y `conditionLabel`).
- **Estrategias por tienda**:
  - **Falabella**: búsqueda liviana con `fetch` extrayendo el estado `__NEXT_DATA__` (sin navegador).
  - **Paris**: búsqueda liviana con `fetch` extrayendo el JSON-LD (`ItemList`) de la página de resultados.
  - **Sniper, 8-Bits y Bestmart**: búsquedas livianas con `fetch` sobre el endpoint JSON `/search/suggest.json` de Shopify (`scrapers/shopify.js`).
  - **TodoJuegos**: búsqueda liviana con `fetch` sobre `buscador_ajax.asp`, parseando la tabla HTML y filtrando por plataforma.
  - **Weplay**: búsqueda con `puppeteer-extra` + `puppeteer-extra-plugin-stealth` sobre la página de resultados (desactivable con `ENABLE_WEPLAY=false`).
- **Persistencia e historial de precios**: guarda los últimos precios y cooldowns entre reinicios usando SQLite local (`node:sqlite`) o PostgreSQL (`DATABASE_URL` para producción en Render), además de registrar un historial por tienda para calcular mínimos y máximos históricos.
- **Auto-actualización en segundo plano**: al arrancar el servidor actualiza automáticamente solo los juegos sin datos o cuyo caché superó el TTL (`PRICE_TTL_MINUTES`), y ejecuta refrescos periódicos configurables (`AUTO_UPDATE_INTERVAL_MINUTES`).
- **Cooldown por juego**: limita actualizaciones manuales individuales con un cooldown de 5 minutos (`429 Too Many Requests`), persistido entre reinicios.
- **Archivos estáticos**: sirve imágenes de portada desde `/static`.
- **Suite de tests integrada**: pruebas de endpoints, persistencia, historial, scheduler y lógica de negocio usando `node:test` con tiendas mockeadas.

## 🛠️ Requisitos

- **Node.js 22.13+** (probado con Node v24; usa `node:sqlite`, `fetch` nativo, `AbortSignal.timeout`, `--watch` y `node:test`)
- **npm**
- **PostgreSQL** (opcional en local; recomendado en producción vía `DATABASE_URL`)

## 🚀 Instalación y configuración

1. Clona el repositorio e instala las dependencias desde la raíz:

```bash
git clone https://github.com/ferdawa/backend-cotizacionesplay.git
cd backend-cotizacionesplay
npm install
```

2. Configura las variables de entorno creando `api-cotizacionesplay/.env` a partir de `api-cotizacionesplay/.env.example`:

```env
PORT=3001
NODE_ENV=development

# Opcional: ruta custom al ejecutable de Chrome para Puppeteer
# PUPPETEER_EXECUTABLE_PATH=

# Persistencia: si DATABASE_URL está definida usa PostgreSQL (recomendado en Render).
# Si se omite, usa SQLite local (api-cotizacionesplay/data/cotizaciones.sqlite).
# DATABASE_URL=postgres://usuario:password@host:5432/cotizaciones
# SQLITE_PATH=

# Auto-actualización de precios en segundo plano
AUTO_UPDATE_ON_STARTUP=true
AUTO_UPDATE_INTERVAL_MINUTES=360
PRICE_TTL_MINUTES=360
```

> `server.js` carga automáticamente `api-cotizacionesplay/.env` respecto a su propia ubicación, por lo que funciona tanto ejecutando desde la raíz como desde `api-cotizacionesplay/`.

## ▶️ Uso

```bash
# Modo desarrollo (reinicio automático con --watch)
npm run dev

# Modo producción
npm start

# Ejecutar suite de tests
npm test
```

El servidor queda disponible por defecto en `http://localhost:3001`.

## ☁️ Despliegue en Render

La API de producción está desplegada como servicio web en Render:

- **URL:** <https://backend-cotizacionesplay-fklg.onrender.com>
- **Comando de inicio:** `npm start`
- **Variable de entorno recomendada:** `NODE_ENV=production` y `DATABASE_URL` (PostgreSQL externo como Neon, Supabase o Render Postgres, ya que el disco local en Render gratuito es efímero entre reinicios/suspensiones).
- **Puerto:** Render asigna `PORT` automáticamente; no fijes el puerto `10000` en el código ni en la configuración del servicio.

Render debe construir desde la raíz de este repositorio, donde están `package.json` y `package-lock.json`. El endpoint `/` sirve como comprobación de salud y `/api/games` devuelve el catálogo.

El frontend está publicado en Cloudflare Workers como Static Assets. La API habilita CORS mediante `cors()` para que el navegador pueda llamarla desde el dominio del frontend. La URL del backend se configura en el build del frontend con `REACT_APP_API_URL`; no es una variable de entorno que deba agregarse a Render.

## 📁 Estructura del proyecto

```text
backend-cotizacionesplay/
├── package.json
└── api-cotizacionesplay/
    ├── .env.example
    ├── server.js                  # App Express (createApp) y punto de entrada
    ├── db/
    │   ├── games.js               # Catálogo de juegos
    │   └── storage.js             # Persistencia SQLite / PostgreSQL e historial
    ├── services/
    │   └── priceUpdater.js        # Orquestación de scrapers, locks y scheduler
    ├── scrapers/
    │   ├── 8bits.js               # Buscador Shopify para 8-Bits
    │   ├── bestmart.js            # Buscador Shopify para Bestmart
    │   ├── falabella.js           # Buscador con fetch (__NEXT_DATA__)
    │   ├── paris.js               # Buscador con fetch (JSON-LD ItemList)
    │   ├── queries.js             # Generador de aliases y variantes por reglas
    │   ├── shopify.js             # Helper compartido para tiendas Shopify
    │   ├── sniper.js              # Buscador Shopify para Sniper
    │   ├── todojuegos.js          # Buscador con fetch (buscador_ajax.asp)
    │   └── weplay.js              # Buscador con puppeteer-extra + stealth
    ├── public/
    │   └── static/imagenes/       # Portadas locales servidas en /static
    └── tests/
        ├── server.test.js         # Tests de endpoints y scrapers con node:test
        └── persistence.test.js    # Tests de SQLite, PostgreSQL, historial y scheduler
```

## 📡 API Endpoints

### `GET /`
Health check y listado de endpoints disponibles.

```json
{
  "status": "online",
  "message": "API Cotizaciones Play",
  "storage": "sqlite",
  "endpoints": {
    "games": "/api/games",
    "gameById": "/api/games/:id",
    "gameHistory": "/api/games/:id/history",
    "updatePrices": "/api/games/:id/update",
    "updateAll": "/api/update-all",
    "status": "/api/status"
  }
}
```

### `GET /api/games`
Devuelve todos los juegos del catálogo junto con sus precios cacheados (`prices`), la fecha de última actualización (`lastUpdate`) y el próximo horario permitido (`nextUpdateAvailable`).

### `GET /api/games/:id`
Devuelve el detalle de un juego específico por su ID numérico. Retorna `404` si el ID no existe o no es un entero válido.

### `GET /api/games/:id/history`
Devuelve el historial de precios registrado por tienda para el juego indicado junto con un resumen (`lowestEver`, `highestEver`, `lowestNewEver`, `currentBestPrice`).

Parámetros de consulta opcionales:
- `store`: filtra por tienda (ej. `falabella`, `weplay`, `todojuegos`).
- `days`: filtra los últimos N días.
- `limit`: máximo de registros a devolver (por defecto `200`, máximo `1000`).
- `order`: `asc` (por defecto) o `desc`.

### `GET /api/status`
Devuelve el backend de almacenamiento activo (`sqlite` o `postgres`), estado del scheduler automático y resumen de la última actualización masiva.

### `POST /api/games/:id/update`
Consulta todas las tiendas registradas para el juego indicado, ordena los resultados con precio de menor a mayor, actualiza la caché si hubo al menos una tienda con resultados y activa el cooldown de 5 minutos.

**Respuesta exitosa (`200`):**

```json
{
  "success": true,
  "data": {
    "gameId": 1,
    "gameName": "Ghost of Yotei",
    "results": [
      {
        "store": "falabella",
        "success": true,
        "query": "Ghost of Yotei PS5",
        "results": [
          {
            "name": "PS5 Ghost of Yotei",
            "seller": "Tienda Retrogamers",
            "price": 69990,
            "currency": "CLP",
            "url": "https://www.falabella.com/...",
            "image": "https://media.falabella.com/...",
            "condition": "new",
            "conditionLabel": null
          }
        ],
        "bestPrice": 69990,
        "scrapedAt": "2026-11-27T16:41:29.000Z"
      }
    ],
    "successfulCount": 1,
    "totalCount": 3,
    "nextUpdateAvailable": "2026-11-27T16:46:29.000Z"
  }
}
```

Si se solicita nuevamente antes de los 5 minutos, responde `429`:

```json
{
  "success": false,
  "error": "Por favor espera 5 minutos antes de actualizar nuevamente",
  "remainingMs": 295000,
  "nextUpdateAvailable": "2026-11-27T16:46:29.000Z"
}
```

### `POST /api/update-all`
Recorre todos los juegos del catálogo secuencialmente (con una pausa de 2 segundos entre cada uno) para actualizar sus precios en caché e historial. Acepta `?onlyStale=true` para refrescar solo los juegos faltantes o vencidos según `PRICE_TTL_MINUTES`, y responde `409 Conflict` si ya hay una actualización masiva en curso.

### `GET /static/*`
Sirve los archivos estáticos ubicados en `api-cotizacionesplay/public/static/`, por ejemplo:
`/static/imagenes/PS5%20Ghost%20Of%20Yotei%20Cover.png`.

## 🧩 Cómo agregar una nueva tienda

1. Crea un buscador en `api-cotizacionesplay/scrapers/<tienda>.js` que exporte una función `search<Tienda>(query)` y devuelva un objeto con esta forma:

```js
{
  store: "nombre-tienda",
  query,
  results: [
    {
      name: "Nombre del producto",
      seller: "Vendedor",
      price: 49990,
      currency: "CLP",
      url: "https://...",
      image: "https://..."
    }
  ],
  scrapedAt: new Date().toISOString(),
  success: true
}
```

2. Registra la tienda en `DEFAULT_STORES` dentro de `api-cotizacionesplay/server.js`.

## 🧪 Tests

Los tests usan el runner nativo `node:test` con tiendas mockeadas (sin abrir Chromium ni realizar peticiones externas):

```bash
npm test
```

## 📄 Licencia

ISC
