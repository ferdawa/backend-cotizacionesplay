# 🎮 API Cotizaciones Play

API REST en Node.js y Express para cotizar y comparar precios de videojuegos PS4/PS5 en tiendas chilenas. Busca dinámicamente por nombre del juego y plataforma en lugar de depender de URLs fijas de producto.

## 📋 Características

- **Búsqueda dinámica por nombre con fallback y filtro de relevancia**: consulta las tiendas usando `${game.name} ${game.platform}` y, si una tienda no arroja resultados relevantes con precio, prueba en cascada los `aliases` del catálogo y variantes automáticas (sin tildes, números arábigos ↔ romanos, guiones). Descarta relleno del buscador (consolas, figuras, otras plataformas, ediciones distintas u otros títulos) y etiqueta los productos usados o reacondicionados (`condition` y `conditionLabel`).
- **Estrategias por tienda**:
  - **Falabella**: búsqueda liviana con `fetch` extrayendo el estado `__NEXT_DATA__` (sin navegador).
  - **Weplay**: búsqueda con `puppeteer-extra` + `puppeteer-extra-plugin-stealth` sobre la página de resultados.
  - **TodoJuegos**: búsqueda liviana con `fetch` sobre `buscador_ajax.asp`, parseando la tabla HTML y filtrando por plataforma.
- **Caché en memoria y cooldown**: guarda los últimos precios encontrados por juego y limita actualizaciones individuales con un cooldown de 5 minutos (`429 Too Many Requests`).
- **Archivos estáticos**: sirve imágenes de portada desde `/static`.
- **Suite de tests integrada**: pruebas de endpoints y lógica de negocio usando `node:test` con tiendas mockeadas.

## 🛠️ Requisitos

- **Node.js 18+** (probado con Node v24; requiere `fetch` nativo, `AbortSignal.timeout`, `--watch` y `node:test`)
- **npm**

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

## 📁 Estructura del proyecto

```text
backend-cotizacionesplay/
├── package.json
└── api-cotizacionesplay/
    ├── .env.example
    ├── server.js                  # App Express (createApp) y punto de entrada
    ├── db/
    │   └── games.js               # Catálogo de juegos y caché en memoria (Map)
    ├── scrapers/
    │   ├── falabella.js           # Buscador con fetch (__NEXT_DATA__)
    │   ├── queries.js             # Generador de aliases y variantes por reglas
    │   ├── todojuegos.js          # Buscador con fetch (buscador_ajax.asp)
    │   └── weplay.js              # Buscador con puppeteer-extra + stealth
    ├── public/
    │   └── static/imagenes/       # Portadas locales servidas en /static
    └── tests/
        └── server.test.js         # Tests de endpoints con node:test
```

## 📡 API Endpoints

### `GET /`
Health check y listado de endpoints disponibles.

```json
{
  "status": "online",
  "message": "API Cotizaciones Play",
  "endpoints": {
    "games": "/api/games",
    "gameById": "/api/games/:id",
    "updatePrices": "/api/games/:id/update",
    "updateAll": "/api/update-all"
  }
}
```

### `GET /api/games`
Devuelve todos los juegos del catálogo junto con sus precios cacheados (`prices`) y la fecha de última actualización (`lastUpdate`).

### `GET /api/games/:id`
Devuelve el detalle de un juego específico por su ID numérico. Retorna `404` si el ID no existe o no es un entero válido.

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
Recorre todos los juegos del catálogo secuencialmente (con una pausa de 2 segundos entre cada uno) para actualizar sus precios en caché. Pensado para ejecutarse desde un cron job.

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
