# Cotizaciones Play · API

API REST en Node.js y Express para comparar precios de videojuegos físicos de PlayStation, Nintendo Switch y Xbox en Chile. Consulta tiendas por nombre, plataforma y edición, y guarda los precios en SQLite o PostgreSQL para que el frontend pueda mostrar ofertas e historial.

[Estado de la API](https://backend-cotizacionesplay-fklg.onrender.com/api/status) · [Repositorio del frontend](https://github.com/ferdawa/frontend-cotizacionesplay)

El catálogo de `GET /api/games` incluye precios guardados y, cuando hay historial comparable, `priceTrend` con el mejor precio nuevo anterior y el mínimo previo de los últimos 30 días. El historial por juego está disponible en `GET /api/games/:id/history`.

---

## 🧠 Contexto arquitectónico para agentes IA

### Flujo principal
1. **Catálogo en código ([`api-cotizacionesplay/db/games.js`](api-cotizacionesplay/db/games.js))**: define el arreglo `games` con `id`, `name`, `platform`, `aliases` opcionales y ruta `image` (`/static/imagenes/...` o URL externa). No existe tabla `games` en base de datos.
2. **Almacenamiento dual ([`api-cotizacionesplay/db/storage.js`](api-cotizacionesplay/db/storage.js))**:
   - Si `DATABASE_URL` está definida → **PostgreSQL** (`pg`, `createPostgresStorage`).
   - Si no → **SQLite local** nativo con `node:sqlite` (`DatabaseSync`, `createSqliteStorage`) en `SQLITE_PATH` o `api-cotizacionesplay/data/cotizaciones.sqlite`.
   - En tests unitarios sin BD en disco → **memoria** (`createMemoryStorage`).
   - Al arrancar (`storage.init()`), crea automáticamente las tablas `game_snapshots` (último estado cacheado y timestamp `updated_at` para cooldowns) y `price_history` + índice `idx_price_history_game_time`.
3. **Orquestación, bloqueos y scheduler ([`api-cotizacionesplay/services/priceUpdater.js`](api-cotizacionesplay/services/priceUpdater.js))**:
   - `inFlightGames` evita scrapes paralelos del mismo juego; `inFlightCatalog` evita ejecuciones simultáneas de actualización masiva (`POST /api/update-all` responde `409 Conflict`).
   - El actualizador procesa un juego por vez y comparte solicitudes simultáneas del mismo juego. Consulta las tiendas HTTP con concurrencia 1 por defecto y después las de navegador en serie.
   - Si una actualización no obtiene resultados válidos con precio (`successful.length === 0`), **no sobrescribe** los snapshots previos ni activa el cooldown.
   - El scheduler de arranque (`AUTO_UPDATE_ON_STARTUP=true`) y periódico (`AUTO_UPDATE_INTERVAL_MINUTES=360`) actualiza solo juegos sin caché o vencidos según `PRICE_TTL_MINUTES`.
4. **Búsqueda en cascada y filtrado ([`api-cotizacionesplay/scrapers/queries.js`](api-cotizacionesplay/scrapers/queries.js))**:
   - `buildSearchCandidates(game)` genera candidatos deduplicados (`name`, `aliases`, variantes sin tildes, números arábigos ↔ romanos `2..5`, variantes sin guion) con sufijo de plataforma.
   - Cada tienda prueba candidatos en orden y corta en el primer acierto con precio relevante (`filterRelevantResults`) o ante un error (`success: false`).
   - `filterRelevantResults` descarta consolas/figuras/accesorios (`NON_GAME_PATTERN`), otras plataformas (`FOREIGN_PLATFORM_PATTERNS`) y ediciones incompatibles (`EDITION_PATTERNS`, incluyendo `complete` / `edicion completa`).
   - `detectItemCondition` etiqueta `"new"`, `"used"` (`Usado`) y `"refurbished"` (`Reacondicionado`).

### Tiendas implementadas y restricciones conocidas
- **Activas por defecto (`DEFAULT_STORES` en [`server.js`](api-cotizacionesplay/server.js))**:
  - `falabella` ([`scrapers/falabella.js`](api-cotizacionesplay/scrapers/falabella.js)): `fetch` + extracción de `__NEXT_DATA__`.
  - `paris` ([`scrapers/paris.js`](api-cotizacionesplay/scrapers/paris.js)): `fetch` + extracción de JSON-LD (`ItemList` en `<script type="application/ld+json">`).
  - `sniper`, `8bits`, `bestmart` ([`scrapers/shopify.js`](api-cotizacionesplay/scrapers/shopify.js), [`sniper.js`](api-cotizacionesplay/scrapers/sniper.js), [`8bits.js`](api-cotizacionesplay/scrapers/8bits.js), [`bestmart.js`](api-cotizacionesplay/scrapers/bestmart.js)): tiendas Shopify vía `fetch` a `/search/suggest.json`; filtran productos agotados (`available === false`) y precios `<= 0`.
  - `todojuegos` ([`scrapers/todojuegos.js`](api-cotizacionesplay/scrapers/todojuegos.js)): `fetch` a `buscador_ajax.asp`, normaliza sin tildes ni plataforma y parsea la tabla HTML.
  - [WePlay](api-cotizacionesplay/scrapers/weplay.js) lee primero el HTML. Solo carga Chromium si necesita JavaScript y la tienda acepta la consulta.
- **Bloqueos externos (no intentar evadir controles anti-bot)**:
  - Si WePlay devuelve HTTP 403, se informa el error sin abrir Chromium. Las demás tiendas continúan.
  - **Ripley (`simple.ripley.cl`)** y **MercadoLibre (`listado.mercadolibre.cl` / `api.mercadolibre.com/sites/MLC/search`)**: bloqueados con `HTTP 403` / verificación anti-bot (y API de ML requiere OAuth autorizado), incluso en URLs directas de producto.

---

## 🛠️ Requisitos

- **Node.js `>=22.13.0`** (requerido por `node:sqlite`, `fetch` nativo, `AbortSignal.timeout`, `--watch` y `node:test`; probado con Node v24).
- **npm**
- **PostgreSQL** (opcional en local; recomendado en producción vía `DATABASE_URL`).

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
# DATABASE_SSL=
# SQLITE_PATH=

# Auto-actualización de precios en segundo plano
AUTO_UPDATE_ON_STARTUP=true
AUTO_UPDATE_INTERVAL_MINUTES=360
PRICE_TTL_MINUTES=360

# En Render se recomienda procesar una tienda por vez
STORE_CONCURRENCY=1
```

> `server.js` carga `api-cotizacionesplay/.env` respecto a su propia ubicación, por lo que funciona ejecutando tanto desde la raíz como desde `api-cotizacionesplay/`.
> `resolvePostgresSsl` desactiva SSL automáticamente para `localhost`, `127.0.0.1` y hosts internos de Render sin dominio (ej. `dpg-xxxx-a`), y usa `{ rejectUnauthorized: false }` para URLs externas salvo `?sslmode=disable` o `DATABASE_SSL=false`.

## ▶️ Uso y Scripts

```bash
# Modo desarrollo (reinicio automático con --watch)
npm run dev

# Modo producción
npm start

# Ejecutar suite de tests (runner nativo node:test, sin red real)
npm test
```

Por defecto escucha en `http://localhost:3001`.

## ☁️ Despliegue en Render

- **URL de producción:** <https://backend-cotizacionesplay-fklg.onrender.com>
- **Comando de inicio:** `npm start` (construir desde la raíz donde está `package.json`).
- **Variables recomendadas en Render:**
  - `NODE_ENV=production`
  - `DATABASE_URL` (Internal Database URL de Render Postgres o URL externa de Neon/Supabase; el disco local de Render gratuito es efímero entre reinicios).
  - `STORE_CONCURRENCY` admite 1 (predeterminado) o 2 tiendas HTTP simultáneas. En `/api/status` revisa `activeGameId`, `queuedGameIds`, `storeConcurrency` y `nodeRssMiB`. La memoria de Node excluye los procesos de Chromium. Comprueba el consumo total en Render.
- **Puerto:** Render asigna `PORT` automáticamente; no fijarlo manualmente.
- **CORS:** habilitado globalmente con `cors()` para el frontend desplegado en Cloudflare Workers.

---

## 📁 Estructura del proyecto

```text
backend-cotizacionesplay/
├── package.json                       # scripts (start, dev, test) y engines.node >=22.13.0
└── api-cotizacionesplay/
    ├── .env.example
    ├── server.js                      # createApp (DI para tests) y entrypoint HTTP + shutdown
    ├── db/
    │   ├── games.js                   # Catálogo estático de juegos (IDs 1..13)
    │   └── storage.js                 # Persistencia SQLite / PostgreSQL / Memoria e historial
    ├── services/
    │   └── priceUpdater.js            # searchAllStores, concurrencia, locks y scheduler
    ├── scrapers/
    │   ├── browser.js                 # Helper genérico Puppeteer (no usado actualmente por weplay)
    │   ├── shopify.js                 # Helper compartido Shopify (/search/suggest.json)
    │   ├── 8bits.js                   # Buscador Shopify para 8-Bits
    │   ├── bestmart.js                # Buscador Shopify para Bestmart
    │   ├── sniper.js                  # Buscador Shopify para Sniper
    │   ├── falabella.js               # Buscador con fetch (__NEXT_DATA__)
    │   ├── paris.js                   # Buscador con fetch (JSON-LD ItemList)
    │   ├── todojuegos.js              # Buscador con fetch (buscador_ajax.asp)
    │   ├── weplay.js                  # Buscador Puppeteer baja memoria
    │   └── queries.js                 # Candidatos, relevancia y condición (new/used/refurbished)
    ├── public/
    │   └── static/imagenes/           # Portadas locales servidas en /static/imagenes/*
    └── tests/
        ├── server.test.js             # Endpoints, filtros y parsers HTML/JSON
        └── persistence.test.js        # SQLite entre reinicios, historial, scheduler, locks y PG mock
```

---

## 📡 API Endpoints

### `GET /`
Health check y listado de endpoints disponibles (`status`, `storage`, `endpoints`).

### `GET /api/games`
Devuelve todos los juegos del catálogo junto con `prices`, `lastUpdate` (ISO o `null`) y `nextUpdateAvailable` (ISO o `null` si no hay cooldown activo).

### `GET /api/games/:id`
Detalle de un juego por ID entero. Retorna `404` si el ID no existe o no es entero válido.

### `GET /api/games/:id/history`

Con `series=daily` devuelve en `data.history` los mínimos por día de Santiago, tienda y formato. Cada fila incluye `day`, `store`, `format`, `bestPrice` y `bestNewPrice`. Usa `days=7`, `30`, `90` o `365`, u omite el parámetro para consultar todo el historial. La serie pública solo incluye copias físicas.

Sin `series=daily` se conserva la consulta de registros individuales.

Devuelve el historial por tienda y un resumen estadístico (`entriesCount`, `currentBestPrice`, `lowestEver`, `highestEver`, `lowestNewEver`).

Query params opcionales:
- `store`: filtra por nombre de tienda (`falabella`, `paris`, `sniper`, `8bits`, `bestmart`, `todojuegos`, `weplay`).
- `days`: últimos N días.
- `limit`: máximo de registros (`1`–`1000`, defecto `200`).
- `order`: `asc` (defecto) o `desc`.

### `GET /api/status`
Devuelve el backend activo (`storageKind`: `sqlite` | `postgres` | `memory`), estado de locks (`isUpdatingAll`, `inFlightGameIds`), configuración del scheduler y resumen del último lote.

### `POST /api/games/:id/update`
Consulta todas las tiendas para el juego, filtra por relevancia, ordena por precio ascendente, persiste snapshot + historial si hubo al menos una tienda con resultados y activa el cooldown de 5 minutos (`429` si se reintenta antes).

### `POST /api/update-all`
Actualiza secuencialmente el catálogo (pausa de `2000ms` entre juegos por defecto).
- Acepta `?onlyStale=true` para procesar solo juegos sin datos o vencidos según `PRICE_TTL_MINUTES`.
- Devuelve `409 Conflict` si ya hay una actualización masiva en curso.

### `GET /static/*`
Sirve archivos estáticos desde `api-cotizacionesplay/public/static/`.

---

## 🧩 Guía rápida para cambios comunes (IA)

- **Agregar un juego**: añadir entrada en `api-cotizacionesplay/db/games.js` con nuevo `id` único, `aliases` útiles para tiendas locales, copiar portada en `api-cotizacionesplay/public/static/imagenes/` (y sincronizar en `frontend-cotizacionesplay/public/static/imagenes/` si aplica) y actualizar la aserción final del catálogo en `api-cotizacionesplay/tests/server.test.js`.
- **Agregar una tienda**:
  - Si usa Shopify (`/search/suggest.json`), crear un módulo usando `createShopifySearch` de `scrapers/shopify.js`.
  - Si es personalizada, exportar `search<Tienda>(query)` devolviendo `{ store, query, results: [{ name, seller, price, currency, url, image }], scrapedAt, success }`, exportando además una función pura `parse...` para testearla sin red.
  - Registrarla en `DEFAULT_STORES` dentro de `api-cotizacionesplay/server.js`.
- **Testing**: `createApp` acepta `{ catalog, storage, prices, updates, stores, cooldownMs, betweenGamesDelayMs, autoUpdateOnStartup, priceTtlMs }` para pruebas aisladas en memoria o SQLite temporal. Mantener todos los tests sin red ni lanzamiento real de Chromium.

## 📄 Licencia

ISC

## Validación automática

GitHub Actions ejecuta npm test en cada PR a main y push a main. Para que Render espere a que pase esta validación, selecciona **After CI Checks Pass** en Settings → Auto-Deploy.

La prueba independiente **Validar scrapers** se ejecuta diariamente a las 14:23 UTC, manualmente desde Actions y cuando main recibe cambios del validador o su workflow. Reprodúcela con npm run test:scrapers. Consulta las tiendas en serie con hasta dos títulos de muestra por tienda, sin actualizar precios ni conectar a PostgreSQL. Un bloqueo genera una advertencia. Si faltan resultados, comprueba el stock de las muestras antes de modificar selectores.

Los trabajos requieren un repositorio público, usan Linux estándar y tienen un límite de diez minutos. No suben artefactos ni usan cachés de Actions.

## Enlaces manuales y administración

En Render, configura `ADMIN_TOKEN` como secreto del servicio backend. Genera un valor aleatorio de 32 bytes o más con un gestor de contraseñas. No lo guardes en el archivo .env del repositorio, GitHub ni el frontend. Sin una clave de al menos 32 caracteres el panel devuelve 503. Usa HTTPS en producción.

Abre `/admin`, selecciona un juego y pega la ficha completa de una de las 17 tiendas. Se guarda una ficha por tienda y juego. Las URLs son públicas. Se eliminan parámetros de seguimiento y fragmentos. No se admiten acortadores ni se siguen redirecciones. La tabla product_links se crea al iniciar el backend.

- **Probar ficha** intenta obtener un precio CLP sin modificar el catálogo. Solo registra el diagnóstico si la URL coincide con la guardada.
- **Guardar** reemplaza la ficha para la próxima actualización. Cambiar la URL reinicia el diagnóstico y el último precio de referencia de ese enlace.
- **Eliminar** restaura la búsqueda automática. El historial general se conserva.
- Al actualizar se prioriza la ficha. Si falta stock o la lectura es incompatible se usa el buscador. Un bloqueo HTTP 403 o 429 detiene los intentos de esa tienda para esa actualización. El precio anterior de la ficha queda como referencia fechada.

La API usa GET /api/games/:id/links para las fichas públicas. Las operaciones PUT y DELETE en /api/admin/games/:id/links/:store y POST en esa ruta con el sufijo /test requieren Authorization Bearer. Para PUT y POST envía JSON con el campo url.

### Catálogo y operaciones por tienda

- POST /api/admin/games crea un juego. PUT y DELETE /api/admin/games/:id lo editan o retiran del catálogo. Se aceptan title, platform (PS4, PS5, Nintendo Switch, Nintendo Switch 2, Xbox One o Xbox Series X), edition, image (HTTPS o /static/) y aliases (hasta ocho). El título público incluye la edición.
- La tabla catalog_changes conserva las modificaciones al catálogo inicial entre reinicios. Al retirar un juego se reserva su ID y se conserva el historial. Esta configuración presupone una instancia de la API.
- POST /api/admin/games/:id/stores/:store/update procesa una tienda en la cola compartida. Reemplaza solo sus ofertas y agrega solo sus precios al historial. No cambia la fecha de actualización global.
- GET /api/admin/health muestra el último resultado de cada tienda desde el arranque, la cola y la memoria residente del proceso Node. Todas estas rutas requieren ADMIN_TOKEN.

### Fechas del catálogo

El panel acepta releaseDate en formato AAAA-MM-DD o vacío y preorder como booleano. Una preventa puede quedar sin fecha. El frontend usa la fecha de Chile para retirar los estrenos pasados del listado de próximos lanzamientos. Los juegos existentes no requieren migración.

## Catálogo físico y carga en Render

La base inicial contiene 200 fichas físicas. Las 100 incorporaciones se importan en tandas de 25 sin iniciar búsquedas por juego. Cada oferta conserva su hora de lectura. Las correcciones y bajas administrativas tienen prioridad. Las filas digitales antiguas se filtran en las respuestas públicas.

### Actualización y cobertura

- El planificador comparte la cola con las consultas manuales. Procesa hasta 16 páginas de catálogos por ciclo de Bestmart, Sniper, 8Bits, Hites, ABC, Lider y Fix Games. Lee un documento a la vez, de hasta 3 MB. Deja de iniciar páginas después de 90 segundos o al superar 285 MiB de RSS de Node. El cursor persiste entre reinicios y cada catálogo completo descansa 24 horas. Los errores de red y HTTP 5xx permiten un reintento. Un bloqueo pone en pausa la tienda.
- Cada lote individual procesa hasta seis juegos según antigüedad, visitas y cantidad de tiendas. Reutiliza coincidencias recientes de los catálogos. La cola y el umbral de 350 MiB de RSS de Node limitan nuevas consultas. El umbral no incluye procesos externos de Chromium ni garantiza un máximo de memoria. Los lotes parciales informan deferredGames.
- Ripley, PC Factory y SP Digital usan enlaces manuales. Hites compara el precio para todo medio de pago y exige un botón de compra disponible. Los enlaces administrativos tienen prioridad. Las señales de la tienda no garantizan el contenido de la caja.
- El tiempo entre ciclos depende de la actividad de Render. El proceso no usa servicios externos para mantener la instancia despierta.

### Revisión de datos

La tabla review_data en la misma base de datos guarda el avance de lotes, los reportes y hasta 25 propuestas pendientes. Las propuestas requieren aprobación antes de entrar en el catálogo.

- POST /api/games/:id/report recibe store, url y reason. Solo acepta una oferta publicada y un motivo predefinido. Agrupa los reportes por juego y tienda.
- GET /api/admin/review muestra la cobertura por tienda, últimas 24 horas, fichas sin precio, precios atípicos, posibles duplicados, propuestas y reportes. Las anomalías son avisos para revisión y no retiran automáticamente productos.
- POST /api/admin/review recibe key y action (approve o dismiss). POST /api/admin/review/refresh solicita un lote de hasta seis juegos con problemas. Las rutas de administración requieren ADMIN_TOKEN.

## Cuentas y correo

En [Render](https://dashboard.render.com/), abre el servicio del backend y entra a **Environment**. Agrega únicamente las variables que correspondan y guarda con **Save and deploy**. Las credenciales privadas se guardan en Render.

| Variable | Cómo obtenerla |
| --- | --- |
| GOOGLE_CLIENT_ID | En [Google Auth Platform](https://console.cloud.google.com/auth/clients), configura marca y audiencia. Crea un cliente OAuth de tipo Aplicación web y añade https://frontend-cotizacionesplay.mrlokendero.workers.dev como origen de JavaScript autorizado. Copia el ID terminado en .apps.googleusercontent.com. El flujo emergente no usa secreto de cliente. |
| GOOGLE_CLIENT_SECRET | Secreto del mismo cliente web, solo para autorizar el remitente desde el backend. |
| GMAIL_SENDER_EMAIL | Dirección de Gmail o Google Workspace del proyecto que enviará los mensajes. Debe coincidir con la cuenta autorizada. |

El botón de acceso solo requiere GOOGLE_CLIENT_ID. El backend completa el sufijo .apps.googleusercontent.com si se configuró el identificador abreviado. El inicio de sesión de los visitantes no solicita permisos de Gmail.

### Activar el envío con Gmail API

1. En el proyecto del cliente OAuth, habilita [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com). En el [cliente de aplicación web](https://console.cloud.google.com/auth/clients), añade esta URI de redirección autorizada, sin barra final.

   `https://backend-cotizacionesplay-fklg.onrender.com/api/admin/gmail/callback`

2. En Google Auth Platform, configura el [permiso de envío](https://developers.google.com/workspace/gmail/api/auth/scopes) `https://www.googleapis.com/auth/gmail.send`. Para una aplicación externa en pruebas, incluye al remitente en los usuarios de prueba. En este modo puede ser necesario [volver a autorizar a los siete días](https://developers.google.com/identity/protocols/oauth2#expiration).
3. Guarda las variables en Render y espera a que el nuevo despliegue figure como Live. No compartas el secreto ni lo guardes en el repositorio.
4. En [Administración](https://frontend-cotizacionesplay.mrlokendero.workers.dev/admin), abre Gmail, elige **Conectar Gmail** y autoriza la cuenta remitente. Vuelve a ingresar al panel y pulsa **Enviar prueba al remitente**. Comprueba la recepción en Gmail.
5. Para comprobar una alerta, inicia sesión con una dirección confirmada y marca el envío por correo al crear un objetivo que alcance un precio físico nuevo reciente. Solo se envía una vez por cruce.

La autorización del remitente usa una solicitud de un solo uso, válida por diez minutos, y se conserva cifrada en la base de datos. Si cambian el secreto, el cliente o el remitente, vuelve a conectar Gmail. Desconectar elimina la autorización almacenada en el proyecto. Para revocar también el acceso en Google usa [Conexiones de la cuenta](https://myaccount.google.com/connections).

La API usa las mismas bases PostgreSQL o SQLite que el catálogo. La inicialización crea tablas separadas para usuarios, sesiones, preferencias y límites. La contraseña se deriva con scrypt y una sal aleatoria. Las sesiones usan cookies seguras HttpOnly de 30 días y se invalidan al restablecer la contraseña. Los enlaces de confirmación y recuperación vencen en 24 horas y 30 minutos, respectivamente. Confirma la dirección desde una sesión iniciada con esa cuenta. La cuenta de Google se identifica por su identificador estable. Para vincularla a una cuenta existente, inicia sesión con la contraseña y confirma primero el correo.

El navegador llama a POST /api/account mediante el Worker del frontend. La API espera el origen público configurado en services/mail.js. Las pruebas inyectan una base en memoria, el origen local y servicios simulados. En producción, al cambiar de dominio, actualiza el origen público y los orígenes de Google.

Los avisos se evalúan al guardar el objetivo y al actualizar precios. Solo cuentan ofertas físicas nuevas revisadas en las últimas 24 horas. Una alerta se reactiva cuando se observa un precio superior al objetivo. La suspensión del servidor o la falta de lecturas frescas puede demorar el aviso. No hay un servicio adicional para despertar el backend.

La aplicación limita los intentos a 200 alertas y 70 mensajes de cuenta por día UTC, y tres pruebas administrativas por hora. Gmail aplica sus propias cuotas. La aplicación no reintenta automáticamente un envío de resultado incierto dentro de la misma ejecución.
