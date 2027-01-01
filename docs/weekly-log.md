# Bitácora semanal de Vinndex

La escribe el repaso semanal (tarea programada de los viernes, en la nube).
Cada entrada: números para comparar semana a semana, qué se hizo, qué quedó.
El **backlog vivo** está al final de la última entrada: la corrida siguiente
arranca por ahí.

---

## 2026-11-06 (viernes)

Primera entrada. Reemplaza al agente local de los domingos (corría en la Mac de
Juan y no se estaba ejecutando: los PRs del 30/10 quedaron una semana sin
mergear). El log viejo de ese agente vive fuera del repo
(`~/Desktop/Claude/PERSONAL/vinndex-weekly-log.md`); no se migró.

### Números

| | valor |
|---|---|
| tiendas activas (snapshot) | 126 (1 en cero: mercado-libre) |
| productos scrapeados | 84.617 (+9.799 vs. día anterior: Ligier + 17 altas) |
| fichas (grupos) | 30.297 · multi-tienda 6.045 |
| ofertas en fichas | 86.211 |
| data/snapshot.json | 54,8 MB local / 52,3 MB en el push (GitHub avisa > 50 MB; límite duro 100 MB) |
| build | OK, ~60 s, pico ~2,5 GB en un proceso (type-check) |
| RAM del server (`next start`, 2.000 URLs) | 1.450 MB → 720 MB tras #232 |
| Railway (ciclo en curso) | estimado US$17,72: memoria 13,22 · egress 3,33 · CPU 1,18. Un solo servicio. |
| reportes de usuarios (reporte-ficha) | 0 abiertos; el último entró el 19/09 |
| votos (voto-match) | 0 abiertos |
| build-groups-v2 | partidos por precio incoherente: 4 · fusiones bloqueadas por precio: 23 |
| deploys por semana | ~28 (22 eran del sommelier, que la web no lee) |

### Qué se hizo

- Mergeados #228 (17 vinotecas), #229 (token rotativo de ML + diagnóstico de
  scrapers en 0), #230 (5 bajas), #231 (adapter nuevo de Ligier). Probados
  juntos: 13/13 tests, tsc, build.
  - Verificado en el scrape del 06/11: Ligier 3.571 productos; las 17 altas
    con productos (de 10 a 960 cada una).
- #232: el snapshot se lee del disco una vez por proceso en lugar de
  embeberse en dos chunks del servidor. RAM 1,45 → 0,72 GB, mismo HTML en 154
  URLs. Es ~75% de la factura de Railway.
- Juan configuró Watch Paths en Railway (`**` y `!data/sommelier/**`) para que
  los commits del sommelier no disparen deploys.
- Juan habilitó "Allow GitHub Actions to create and approve pull requests":
  store-discovery y shipping-survey ya pueden abrir sus PRs.
- Juan re-autorizó la app de Mercado Libre y cargó `ML_REFRESH_TOKEN`.
- `maxPages` sube para las 4 tiendas que el healthcheck marcaba cortadas por
  el tope (bari, rogeralmacendebebidas, vinosadomicilio: 80 → 250;
  romawine: 250 → 400). Las cuatro son casi todo vino (las ofertas en
  fichas igualan a los productos). Costo: ~+10 min de scrape (el job tarda
  ~80 de 240).

### Hallazgos

- **Upstash no está en los secrets de GitHub.** `UPSTASH_REDIS_REST_URL` y
  `_TOKEN` llegan vacíos al daily-scrape. Consecuencia: el token rotado de ML
  no se guarda, y el `ML_REFRESH_TOKEN` que Juan cargó hoy se quemó en el run
  del 06/11 (log: "ml-auth: sin UPSTASH_REDIS_REST_URL/TOKEN — el refresh
  token rotado no se guarda"). Hay que cargar los dos secrets y re-autorizar
  ML una vez más.
- **`OPENAI_API_KEY` rechazada** ("Incorrect API key provided", 108 batches
  con 401 en el catálogo incremental del 06/11). Las fichas nuevas no pasan
  por el clasificador LLM del catálogo. El cache igual sumó +41 entradas ese
  día; no está claro si de batches que pasaron o de otra vía. Hay que revisar
  desde cuándo pasa.
- **El listado de ML sigue bloqueado** (redirige a account-verification): no
  tiene arreglo desde IPs de data-center. El camino es la API autenticada
  (ver backlog).
- **Reportes de usuarios en cero desde el 19/09.** Sospecha: `GITHUB_TOKEN`
  de Railway vencido. Juan tiene que probar el botón en una ficha.
- **Las alertas de precio por mail están apagadas** (`vars.ALERTS_ENABLED`
  sin setear, secrets vacíos). Es a propósito según el workflow; queda como
  decisión de producto.
- El daily-scrape programado a las 06:00 UTC arranca de hecho ~14:00 UTC:
  GitHub lo demora unas 8 horas.
- Ramas de bot sin PR: `bot/vinotecas-20261102-4` (19 altas) y
  `bot/envios-20261101-3`. Ahora que Actions puede abrir PRs, las próximas
  corridas los abren solas. Esas dos ramas se pueden borrar cuando entren las
  nuevas.

### Pendiente de Juan

1. GitHub → Settings → Secrets → Actions: crear `UPSTASH_REDIS_REST_URL` y
   `UPSTASH_REDIS_REST_TOKEN` copiando los valores de Railway → Variables.
   Después repetir la autorización de ML
   (`https://vinndex.com.ar/api/auth/mercadolibre/login`) y pegar el código
   nuevo en `ML_REFRESH_TOKEN`.
2. ~~`OPENAI_API_KEY`~~ — resuelto el 07/11: el catálogo pasó a Claude
   (#234) y Juan dio de baja OpenAI. No queda nada que dependa de OpenAI.
3. Probar el botón "¿Ves algo mal en esta ficha?" para saber si `GITHUB_TOKEN`
   anda.

### Backlog vivo

- **snapshot.json pasa de 50 MB** y crece ~4 MB por semana con las altas. A
  100 MB GitHub rechaza el push y se corta todo el pipeline. Opciones:
  sacar `offers[].imageUrl` (9,4 MB) o `externalUrl` redundante, partir el
  archivo, o comprimirlo. Prioridad alta en 3-4 semanas.
- **ML por API autenticada** en lugar del listado HTML: `/products/search`
  del catálogo y `/products/{id}/items` para precios. Necesita el token
  funcionando (pendiente 1).
- De Barricas volvió con 2.204 productos (#229 la daba por bloqueada por
  Cloudflare): verificar que siga la semana que viene.
- SEO: `gsc-report.mjs` necesita `GOOGLE_SERVICE_ACCOUNT_JSON`, que hoy sólo
  está en la Mac de Juan. Sin eso el repaso trabaja SEO on-page a ciegas.
  Proponerle cargarlo como secret de GitHub o como credencial de la sesión.
- La sesión no llega a vinndex.com.ar (proxy): no se puede verificar prod
  después de mergear. Proponer habilitar el dominio en el entorno.
- Verificar en Railway → Usage que la RAM base baje de ~1,3 GB a ~0,7 GB
  después de #232.

---

## 2026-11-27 (viernes)

El repaso del 13/11 y del 20/11 no corrió: la tarea quedó pausada sin querer
el 12/11 y Juan la reactivó el 21/11.

### Números

| | valor |
|---|---|
| tiendas activas (snapshot) | 127 (1 con error: mercado-libre, listado bloqueado) |
| productos scrapeados | 89.091 |
| fichas (grupos) | 30.500 · multi-tienda 6.340 |
| ofertas en fichas | 89.250 |
| data/snapshot.json | 56,4 MB local / 53,75 MB en el push (+1,4 MB en 3 semanas: el riesgo de 100 MB queda lejos) |
| corridas de Actions (7 días) | todas OK: daily-scrape 7, sommelier 21, fichas de bodega 8, lighthouse 1, vinotecas nuevas 1 |
| catálogo incremental (Claude) | 16 a preguntar, 0 errores |
| build-groups-v2 | partidos por precio incoherente: 8 · fusiones bloqueadas por precio: 23 |
| reportes de usuarios / votos | 0 abiertos (sigue sin entrar nada desde el 19/09) |
| fichas de bodega | 779 hechas · 281 sin datos confiables · 87 por hacer (de 1.147) |
| gasto de API del ciclo (desde 16/11) | sommelier ~US$10 · fichas de bodega ~US$90 (estimado) |

### Qué se hizo (21/11 → 27/11)

- #239: tope de heap de 384 MB en `npm start` (pico medido 1.358 → 551 MB) y
  fotos de Tiendanube directo del CDN (el 73% de las fotos deja de pasar por
  el optimizador de Next).
- #240/#241: fichas de bodega con Claude + búsqueda web, 150 por día. Muestra
  revisada al azar (Les Astronautes, Saurus/Schroeder, Elefante, Onofri,
  Rutini): correctas y con fuentes reales. Fuentes más usadas: bonvivir,
  vivino, vinomanos, La Nación, mendoza.tur.ar.
- #238: alta de Fullescabio (Shopify). #237 cerrado por duplicado.
- #242: PR del vet semanal con 0 altas (sólo actualiza el ledger): mergeado.
- Sommelier: revisión xhigh de las bodegas con bajo acuerdo (21/11). Siguen
  ~29 sin acuerdo; no se insiste.

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó a 0,3-0,5 GB después de
   #239. Si no bajó, Railway no arranca con `npm start`: agregar la variable
   `NODE_OPTIONS=--max-old-space-size=384` en el servicio.
2. Secrets `UPSTASH_REDIS_REST_URL` y `UPSTASH_REDIS_REST_TOKEN` en GitHub
   (copiados de Railway). Hoy el enriquecimiento de ML anda igual, pero el log
   avisa que el token rotado no se guarda.
3. Probar el botón de reportes en una ficha de vino (GITHUB_TOKEN de Railway).

### Backlog vivo

- Las fichas de bodega terminan la semana que viene. Siguiente uso de los
  créditos: introducciones editoriales con fuentes para /region, /varietal y
  /ranking (pocas páginas, mucho tráfico potencial), y reintentar las 281
  "no encontradas" con el nombre de la bodega desambiguado por sus vinos.
- Algunas fichas citan páginas de producto de vinotecas (enofilo, divinos,
  bricco). No es grave; si molesta, preferir fuentes editoriales en el prompt.
- snapshot.json: crece ~0,5 MB por semana; revisar cuando pase de 70 MB.
- ML por API autenticada en vez del listado (el listado sigue bloqueado).
- SEO sin datos de Search Console desde la nube (falta GOOGLE_SERVICE_ACCOUNT_JSON).

---

## 2026-12-04 (viernes)

### Números

| | valor |
|---|---|
| tiendas (snapshot) | 127 · en cero: mercado-libre, cafayate-wines, pueyrredonbebidas |
| fichas (grupos) | 30.600 · multi-tienda 6.197 |
| ofertas en fichas | 88.619 |
| data/snapshot.json | 53,6 MB en el push (estable) |
| corridas de Actions (7 días) | todas OK (daily-scrape 5 + 1 en curso, sommelier 12, fichas de bodega 5, envíos 1, vinotecas nuevas 1) |
| catálogo incremental (Claude) | 3 a preguntar, 0 errores |
| reportes de usuarios / votos | 0 |
| fichas de bodega | 842 hechas · 318 sin datos confiables · terminadas |
| gasto de API del ciclo (desde 16/11) | sommelier US$13 · fichas de bodega ~US$100 (estimado) |

### Qué se hizo

- Mergeados #244 (vet semanal, 0 altas) y #245 (relevamiento mensual de
  envíos gratis, 2026-12).
- Fichas de bodega terminadas. Nuevo: introducciones con fuentes para las 32
  páginas de varietal y región (scripts/facet-notes.mjs, mismo método y
  salvaguardas; corre en el workflow de fichas). Componente compartido
  components/SourcedNote.tsx.

### Hallazgos

- **cafayate-wines en cero desde el 03/12**: `ENOTFOUND` (el dominio no
  resuelve). Si sigue así el 11/12, darla de baja.
- **pueyrredonbebidas en cero desde ~28/11**: la página responde (319 KB) pero
  sin JSON-LD de productos; probablemente cambió de tema en Tiendanube. Revisar
  el HTML del listado y, si no tiene arreglo, darla de baja el 11/12.
- El daily-scrape de hoy arrancó 07:31 UTC (por una vez, a horario).

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó a 0,3-0,5 GB (#239). Si no
   bajó: variable `NODE_OPTIONS=--max-old-space-size=384` en el servicio.
2. Secrets `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` en GitHub.
3. Probar el botón de reportes en una ficha de vino.

### Backlog vivo

- Siguiente uso de créditos: introducciones para /ranking/* (63 páginas) y
  reintentar las 318 bodegas sin datos con un prompt que desambigüe mejor.
- pueyrredonbebidas / cafayate-wines (ver hallazgos).
- ML por API autenticada; SEO sin Search Console desde la nube.

---

## 2026-12-11 (viernes)

### Números

| | valor |
|---|---|
| tiendas (snapshot) | 127 · en cero: sólo mercado-libre (listado bloqueado) |
| fichas (grupos) | 30.884 · multi-tienda 6.327 |
| ofertas en fichas | 89.635 |
| data/snapshot.json | 56,8 MB local (estable) |
| corridas de Actions (7 días) | todas OK: daily-scrape 6, sommelier 13, fichas 6, vinotecas nuevas 1 |
| reportes de usuarios / votos | 0 |
| textos con IA | bodegas: 848 con ficha · 323 sin datos · varietal/región: 31 de 32 |
| gasto de API del ciclo (16/11 → 16/12) | sommelier US$17 · fichas de bodega ~US$105 · varietal/región US$4 |

### Qué se hizo

- Mergeado #247 (vet semanal, 0 altas).
- cafayate-wines (538) y pueyrredonbebidas (736) volvieron solas: no se dan de baja.
- 36 fichas de bodegas extranjeras decían "es una bodega chilena, no
  argentina": reparación scripteada que saca el "no argentina" y el prompt
  ahora pide describirlas con su país sin esa aclaración.

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó a 0,3-0,5 GB (#239). Si no
   bajó: variable `NODE_OPTIONS=--max-old-space-size=384` en el servicio.
2. Secrets `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` en GitHub.
3. Probar el botón de reportes en una ficha de vino.

### Backlog vivo

- Créditos del ciclo que arranca el 16/12: los rankings (/ranking/*) ya tienen
  título y descripción propios; un texto con IA ahí aporta poco. Candidatos con
  más impacto: notas de cata/maridaje por línea de vino para las ~500 fichas
  con más tráfico (con fuentes, mismo método), o FAQ por varietal.
- ML por API autenticada; SEO sin Search Console desde la nube.

---

## 2026-12-18 (viernes)

### Números

| | valor |
|---|---|
| tiendas (snapshot) | 127 · en cero: sólo mercado-libre |
| fichas (grupos) | 30.942 · multi-tienda 6.304 |
| ofertas en fichas | 87.934 |
| data/snapshot.json | 56,1 MB local (estable) |
| corridas de Actions (7 días) | todas OK: daily-scrape 7, sommelier 14, fichas 7, vinotecas nuevas 1 |
| reportes de usuarios / votos | 0 |
| textos con IA | bodegas 863 (325 sin datos) · varietal/región 31 |
| gasto de API, ciclo desde 16/12 | US$4,89 (sommelier) al arrancar el repaso |

### Qué se hizo

- Mergeado #249 (vet semanal, 0 altas).
- Entraron fuera del repaso (otra sesión): 543ed1d (imagen OG sin error de
  display:flex + MALLOC_ARENA_MAX=2) y 5cbad4e (fuentes Inter/Fraunces con
  next/font/local, el build ya no depende de Google Fonts).
- Nuevo: notas con fuentes en las fichas de vino ("Sobre este vino"),
  scripts/wine-notes.mjs, mismo método y salvaguardas que las fichas de
  bodega. ~4.000 fichas con 3+ vinotecas, de más a menos comparadas; corre
  en bodega-notes.yml, 40 por día con tope de US$5 por corrida (variables
  WINE_NOTES_MAX / WINE_NOTES_RUN_USD).

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó (0,3-0,5 GB esperado).
2. Secrets de Upstash en GitHub.
3. Probar el botón de reportes en una ficha de vino.

### Backlog vivo

- Revisar el viernes que viene 5 notas de vino al azar (precisión, fuentes) y
  el ritmo de gasto; si la calidad es buena y sobran créditos, subir a 80/día.
- ML por API autenticada; SEO sin Search Console desde la nube.

---

## 2026-12-25 (viernes)

### Números

| | valor |
|---|---|
| tiendas (snapshot) | 127 · en cero: sólo mercado-libre |
| fichas (grupos) | 30.729 · multi-tienda 6.157 |
| ofertas en fichas | 88.668 |
| data/snapshot.json | 56,3 MB local (estable) |
| corridas de Actions (7 días) | todas OK: daily-scrape 7, sommelier 21, fichas/notas 6, vinotecas nuevas 1 |
| textos con IA | bodegas 863 · varietal/región 31 · **notas de vino 303** (16 sin datos: casi todas destilados o nombres ambiguos) |
| gasto de API, ciclo desde 16/12 | sommelier US$6,5 · notas de vino ~US$40 (estimado, ~US$0,13 c/u) |

### Qué se hizo

- Mergeado #252 (vet semanal, 0 altas).
- Muestra de 5 notas de vino al azar (DV Catena Cabernet-Malbec, Las Perdices
  Reserva Pinot Noir, DV Catena L'Esploratore Salta, DV Catena Chardonnay,
  Terrazas Grand Chardonnay): correctas, con fichas técnicas de las bodegas
  como fuente principal.

### Hallazgos

- **Los votos "¿es el mismo vino?" llegan**: #251 (Salentein Barrel Blend vs
  Barrel Selection Malbec-Petit Verdot, 1 voto "no sé") y #253 (Montchenot,
  1 voto "no"). El GITHUB_TOKEN de Railway funciona: se saca de los
  pendientes de Juan. Con un voto por par no se decide nada; quedan abiertos.
- Ritmo de las notas de vino: 40 por día ≈ US$5/día ≈ US$150/mes, que con el
  sommelier deja el ciclo cerca de los US$190. No se sube.

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó (0,3-0,5 GB esperado).
2. Secrets de Upstash en GitHub.

### Backlog vivo

- Excluir destilados y no-vinos de wine-notes.mjs (fernet, aperol, campari
  gastan una consulta para nada).
- Votos: si #251 o #253 juntan 3+ votos con acuerdo, revisar el par.
- ML por API autenticada; SEO sin Search Console desde la nube.

---

## 2026-12-31 (fuera del repaso)

Pedido de Juan del 30/12: fotos que fallan, vinos repetidos y otras mejoras.

### Fotos

- **500 del optimizador (60 a 166 por día)**: Node corta cada conexión a los
  250 ms (`autoSelectFamilyAttemptTimeout`) y de Singapur a Argentina el viaje
  ronda eso. `instrumentation.ts` lo sube a 2,5 s. Reproducido en Node 20.20.2
  con un host que tarda 400 ms: default → ETIMEDOUT a los 309 ms; 2.500 → 200.
- **403 (35 a 196 por día)**: 91% de Almacén Beberbien, que rechaza al
  servidor. Sus fotos ya no pasan por el optimizador.
- `components/WineImage.tsx` prueba otro camino antes de dibujar la botella
  (lib/photo.ts). VTEX y Shopify achican la foto ellos: se piden directo, como
  Tiendanube. Menos sharp, RAM y egress en Railway.
- La foto de la ficha sale de un CDN de plataforma si alguna oferta de la
  botella suelta tiene una (scripts/lib-photo.mjs, 903 fichas cambian con el
  próximo scrape). Pruebas: scripts/test-photo.mjs.

- Primeros 90 minutos (23:00 a 00:30): 2 fallas en 229 pedidos (un 500, un
  404); la noche anterior a la misma hora, 8 en 193. Muestra chica.

### Vinos repetidos

- Causa: el sommelier separa ofertas por el nombre literal de cada tienda
  ("Don Nicanor Malbec 750" en ficha propia al lado de "Don Nicanor Malbec").
- `scripts/lib-same-name.mjs`: junta fichas de la misma bodega con el mismo
  nombre salvo el formato. No toca varietal, nivel, tamaño ni precio lejano.
  Casos en scripts/test-same-name.mjs (bloqueante en daily-scrape). Se apaga
  con `SAME_NAME_APPLY=0`.
- Dos vinos distintos con el mismo título: la ficha que ninguna tienda llama
  así toma el nombre que usan las suyas (Colomé Malbec salía "1831 Malbec").
- "Cabernet-Franc" con guion se leía como Cabernet Sauvignon.
- Medido en sombra sobre el snapshot del 30/12: 81 fusiones por nombre, 3 por
  color, 20 títulos corregidos. Pares de fichas de una bodega con el mismo
  título, con stock: 61 → 15. Lista de 89 casos del 15/12: 80 → 52 abiertos,
  casi todos vinos distintos de verdad (Reserva / Gran Reserva, Famiglia /
  Gran Famiglia). 0 URLs viejas sin destino.

- En vivo desde las 00:32 del 31/12 (scrape lanzado a mano): 30.488 fichas,
  6.134 multi-tienda; 76 fusiones por nombre, 3 por color, 21 títulos. Títulos
  repetidos con stock en una bodega: 63 → 14.
- Las fichas arrastradas (sin precio hoy) entran después de agrupar y se
  salteaban la regla: ahora redirigen a la ficha viva con el mismo nombre
  (`carriedToLive`; 2 casos).

### Costo

- `wine-notes.mjs` ya no pide notas de destilados y aperitivos (item del
  backlog): 317 fichas que el sitio ni muestra. `bodega-notes.yml` pasa a
  Node 22 por el import de lib/junkSlugs.ts.
- `app/robots.ts`: ocho rastreadores de SEO y buscadores sin público acá dejan
  de leer /buscar (sus combinaciones de filtros ya eran noindex). /buscar era
  3,8 de los 9,8 GB servidos del 28 al 30/12. Google, Bing y los asistentes
  de IA siguen igual. Medir en unos días si lo respetan.
- **CPU por página**: Next arma el árbol de not-found.tsx con cada página, y
  esa vista contaba todas las ofertas y marcas en cada visita. Guardado en
  memoria (snapshotStats y topBrands en lib/snapshot.ts): una ficha pasa de
  103 a 30 ms en local (p95 121 → 44), mismo HTML en 31 páginas. En
  producción: p50 269 → 132 ms, p95 1.418 → 320 ms (70 minutos, de noche;
  volver a medir). CPU de base para comparar: 0,15 núcleos de promedio.
- Railway: ciclo anterior US$18,88; el actual proyecta US$11,32 (31/12).

### Pendiente de Juan

1. DNS (lo ve el lunes 4/1): permite mudar el servidor de Singapur.
2. Secrets de Upstash en GitHub.

### Backlog vivo

- Votos: si #251 o #253 juntan 3+ votos con acuerdo, revisar el par.
- Medir una semana de /_next/image por estado contra el 25 al 30/12
  (500: 60 a 166 por día; 403: 35 a 196).
- ML por API autenticada; SEO sin Search Console desde la nube.

---

## 2027-01-01 (viernes)

### Números

| | valor |
|---|---|
| tiendas (snapshot) | 127 · en cero: mercado-libre y fullescabio (HTTP 401 desde hoy) |
| fichas (grupos) | 30.496 · multi-tienda 6.137 (bajan por la unificación de repetidos del 31/12) |
| ofertas en fichas | 87.973 |
| data/snapshot.json | 55,9 MB local (estable) |
| corridas de Actions (7 días) | todas OK: daily-scrape 7 + 1 en curso, sommelier 20, fichas/notas 6, vinotecas nuevas 1 |
| textos con IA | bodegas 863 · varietal/región 31 · notas de vino 561 (34 sin datos) |
| gasto de API, ciclo desde 16/12 | sommelier US$8,6 · notas de vino ~US$75 (estimado) |

### Qué se hizo

- Mergeado #255 (vet semanal, 0 altas).
- Entraron el 31/12 desde otra sesión: unificación de vinos repetidos por
  formato del nombre, redirect de fichas sin precio repetidas a una viva,
  /buscar cerrado a crawlers de SEO que no traen visitas, página de error sin
  recalcular en cada visita, y mejoras en las fotos (timeout, CDN directo,
  mejor elección de foto).
- Muestra de 4 notas de vino (Bressia Conjuro, DV Catena Blanco Histórico, DV
  Catena Cabernet La Pirámide...): correctas y con fuentes.

### Hallazgos

- **fullescabio (Shopify) en cero hoy**: `page 1: HTTP 401`. Tenía ~380
  productos hasta ayer; puede ser la tienda cerrada con contraseña o que
  restringió products.json. Si sigue así el 08/01, darla de baja.
- Votos #251 y #253 siguen con 1 voto cada uno: abiertos.

### Pendiente de Juan

1. Railway → Usage: confirmar que la RAM base bajó (0,3-0,5 GB esperado).
2. Secrets de Upstash en GitHub.

### Backlog vivo

- fullescabio (ver hallazgos).
- Excluir destilados de wine-notes.mjs.
- ML por API autenticada; SEO sin Search Console desde la nube.
