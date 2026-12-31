import { readFileSync } from "node:fs";
import { join } from "node:path";
import storesConfig from "@/data/stores.json";
import groupMergesJson from "@/data/group-merges.json";
import type { ScrapedProduct } from "./adapters/types";
import type { ProductGroup, ProductOffer } from "./matching";
import { bestScoreFor } from "./scores";
import { isJunkWineGroup, isNonWineGroup } from "./junkSlugs";
import { resolveBrandFallback, type FallbackDeps } from "./brandFallback";
import {
  buildVocabulary,
  correctTokens,
  suggestQueries,
  type Vocabulary,
} from "./fuzzy";

// Stores actualmente VIGENTES según `data/stores.json` — fuente de verdad.
// Sirve para filtrar offers fantasma: cuando sacamos una tienda del config
// (porque no tiene compra online, está rota, etc.) las ofertas del último
// snapshot siguen ahí hasta el próximo daily-scrape regenerar el archivo.
// Self-heal en runtime: excluimos esas offers de la UI inmediatamente.
const ACTIVE_STORE_SLUGS = new Set(
  (storesConfig as Array<{ slug: string }>).map((s) => s.slug),
);

export type SnapshotStore = {
  storeSlug: string;
  storeName: string;
  startedAt: string;
  durationMs: number;
  pagesFetched: number;
  productCount: number;
  errors: string[];
};

export type Snapshot = {
  generatedAt: string;
  generator: string;
  maxPagesPerStore?: number;
  sources?: { platform: string; path: string; generatedAt: string }[];
  storeCount: number;
  productCount: number;
  stores: SnapshotStore[];
  /** Legacy — dropped from shipped snapshot in favor of productGroups[].offers[]. */
  products?: ScrapedProduct[];
  productGroups?: ProductGroup[];
  groupCount?: number;
  multiStoreGroupCount?: number;
  groupsGeneratedAt?: string;
};

// El snapshot (~50 MB) se lee del disco en runtime, una sola vez por proceso,
// en lugar de importarlo. Importado, el bundler lo embebía como string literal
// en cada chunk de servidor que lo usaba (páginas y route handlers: dos copias
// de ~51 MB de texto más dos objetos parseados vivos a la vez), y eso era la
// mayor parte de la RAM fija del server en Railway. El cache en globalThis
// hace que todos los chunks compartan el mismo objeto.
const SNAPSHOT_KEY = Symbol.for("vinndex.snapshot");
function loadSnapshot(): Snapshot {
  const g = globalThis as unknown as Record<symbol, Snapshot | undefined>;
  const cached = g[SNAPSHOT_KEY];
  if (cached) return cached;
  const parsed = JSON.parse(
    readFileSync(join(process.cwd(), "data", "snapshot.json"), "utf8"),
  ) as Snapshot;
  g[SNAPSHOT_KEY] = parsed;
  return parsed;
}

export const snapshot = loadSnapshot();

// Next arma el árbol de not-found.tsx con CADA página, así que lo que llama
// esa vista corre en todas las visitas. Sin guardar el resultado, contar
// ofertas y marcas era ~60% del CPU de una ficha (31/12). El snapshot no
// cambia mientras vive el proceso.
let statsCache: ReturnType<typeof computeStats> | null = null;
export function snapshotStats() {
  return (statsCache ??= computeStats());
}

function computeStats() {
  let inStock = 0;
  let withPrice = 0;
  let withBrand = 0;
  for (const g of groups) {
    for (const o of g.offers) {
      if (o.inStock) inStock++;
      if (o.priceArs !== null && o.priceArs > 0) withPrice++;
    }
    if (g.brand) {
      for (const _ of g.offers) withBrand++;
    }
  }
  return {
    productCount: snapshot.productCount,
    storeCount: snapshot.storeCount,
    generatedAt: snapshot.generatedAt,
    inStock,
    withPrice,
    withBrand,
    groupCount: snapshot.groupCount ?? 0,
    multiStoreGroupCount: snapshot.multiStoreGroupCount ?? 0,
  };
}

/**
 * Oferta que entra a la BASE DE PRECIO de un grupo (min/max/storeCount de
 * la tarjeta, del hero de la ficha, del JSON-LD): botella suelta de 750ml
 * (`comparable`, o la heurística por volumen/nombre si el snapshot no trae
 * el campo), no de colección y sin precio sospechoso. Es la misma regla
 * que `bottleStats()` y que el pipeline (scripts/build-groups-v2.mjs,
 * buscar "let basis = inStock.filter"). Exportada porque el índice de
 * vinotecas (lib/storeIndex.ts) compara precios sobre esta misma base.
 */
export function isPriceBasisOffer(o: ProductOffer): boolean {
  if (o.priceSuspect || o.isCollector) return false;
  if (typeof o.comparable === "boolean") return o.comparable;
  return !isNonComparableOffer(o);
}

/**
 * Base de precio de un grupo con la MISMA cadena de fallback que el
 * pipeline: comparables → cualquier in-stock no-colección no-sospechosa
 * (magnum, caja, estuche) → cualquier in-stock no-sospechosa (colección).
 * Si no queda nada, la base es vacía y el grupo publica precio null. Los
 * precios sospechosos NUNCA vuelven a entrar.
 */
function priceBasis(inStock: ProductOffer[]): ProductOffer[] {
  let basis = inStock.filter(isPriceBasisOffer);
  if (basis.length === 0) {
    basis = inStock.filter((o) => !o.isCollector && !o.priceSuspect);
  }
  if (basis.length === 0) basis = inStock.filter((o) => !o.priceSuspect);
  return basis;
}

/**
 * En Argentina "Cabernet" a secas es Cabernet Sauvignon: el pipeline
 * emitía las dos etiquetas como facetas distintas ("Cabernet" 763 +
 * "Cabernet Sauvignon" 1.757) y había fichas con ambas. Unificamos acá,
 * en la fuente única, y dedupeamos. "Cabernet Franc" no se toca.
 */
const VARIETAL_ALIASES: Record<string, string> = {
  cabernet: "Cabernet Sauvignon",
};
function normalizeVarietals(vs: string[] | undefined): string[] | undefined {
  if (!vs) return vs;
  const out: string[] = [];
  for (const v of vs) {
    const n = VARIETAL_ALIASES[v.trim().toLowerCase()] ?? v;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

// Detects "case", "estuche", "pack", "caja x N" wines — different SKU
// from a single bottle. Pooling them in the same group inflates max
// price (e.g. "AHORRO MÁXIMO 95%" comparing 1 bottle vs a case of 6).
// Declarada acá arriba porque `groups` (más abajo) la usa al cargar el
// módulo vía isPriceBasisOffer → isNonComparableOffer → isCaseOffer; como
// `const`, más abajo sería TDZ.
const CASE_OFFER_RE =
  /\b(estuche|caja\b|cajas\b|caj[ìí]n|pack|gift\s*box|6\s*pack|six\s*pack|x\s*[2-9]\d*\b|x[2-9]\d*\b)/i;

/** All productGroups (sorted by relevance — multi-store first, then price).
 *
 * Normalizaciones runtime sobre el snapshot:
 *
 * 1. **Agregados de precio** — `minPrice/maxPrice/storeCount/offerCount`
 *    se recalculan sobre la base de precio (`priceBasis`, ver arriba) y
 *    no sobre todas las ofertas in-stock. Antes la tarjeta de /buscar
 *    decía "ahorrá hasta 92%" (DV Catena Malbec-Malbec contra una caja x6
 *    a $195.000) mientras la ficha, que usa `bottleStats()`, decía 53%;
 *    "Felipe Rutini" publicaba "desde $442.000 hasta $13.860.000, 97%"
 *    contra una cosecha 1997. Auditoría 2026-09-13. Los totales sobre
 *    ofertas vivas quedan en `totalStoreCount/totalOfferCount/
 *    inStockOfferCount`.
 *
 * 2. **`inStock` vs `priceArs`** — varios adapters marcan ofertas como
 *    `inStock=true` aunque no pudieron extraer el precio (priceArs=null),
 *    lo que hace que la UI muestre "Consultar precio" para algo
 *    teóricamente disponible. Si no hay precio no es realmente comprable,
 *    así que forzamos inStock a false. El fix correcto sería en cada
 *    adapter pero son 8 platforms y este punto cubre todos.
 *
 * 3. **Precios basura (<$1000)** — algunos adapters parsean mal y emiten
 *    ofertas con `priceArs=20` o similar (parsing del símbolo $ + ID, por
 *    ejemplo). Una botella 750ml en AR 2026 no baja de ~$1.500. Forzamos
 *    `inStock=false` cuando `priceArs<1000` para que no contaminen el
 *    lowPrice del JSON-LD ni la columna de precios. La oferta sigue en la
 *    lista pero con badge "Consultar".
 *
 * 4. **Stores fantasma** — cuando sacamos un store del config (catalog
 *    mode, sin compra real, etc.), las offers siguen en el snapshot hasta
 *    el próximo daily-scrape. Filtramos esas offers acá para que no
 *    aparezcan con links rotos hacia tiendas que ya no soportamos.
 *    Audit 23/05.
 */
const MIN_VALID_PRICE_ARS = 1000;
export const groups: ProductGroup[] = (snapshot.productGroups ?? [])
  .map((g: ProductGroup) => {
    // Filtrá offers de stores que ya no están en `data/stores.json`.
    const liveOffers = (g.offers ?? []).filter((o) =>
      ACTIVE_STORE_SLUGS.has(o.storeSlug),
    );
    // Recalcular agregados sin las offers fantasma.
    //
    // El piso de `MIN_VALID_PRICE_ARS` se aplica ACÁ y no sólo abajo:
    // el punto 3 del comentario de arriba dice que una oferta por
    // debajo del piso no puede contaminar "el lowPrice del JSON-LD ni
    // la columna de precios", pero el filtro vivía únicamente en el
    // `.map()` de `offers`. Los agregados se calculaban sobre el set
    // sin filtrar, así que la oferta quedaba marcada sin stock en la
    // tabla y AL MISMO TIEMPO seguía siendo el `minPrice` publicado —
    // que es de donde salen el hero, el `<title>`, la meta description
    // y el `lowPrice` del JSON-LD.
    //
    // Medido sobre el snapshot del 30/08: 86 fichas publicaban un
    // precio por debajo del piso (Portillo Malbec a $630 cuando su
    // oferta real más barata es $3.300).
    const inStockLive = liveOffers.filter(
      (o) =>
        o.inStock &&
        o.priceArs != null &&
        o.priceArs >= MIN_VALID_PRICE_ARS,
    );
    // Base de precio: misma regla que la ficha y que el pipeline (punto 1
    // del comentario de arriba). Cajas, magnums, colección y sospechosos
    // no compiten en el "desde / hasta / ahorrá" de la tarjeta.
    const basis = priceBasis(inStockLive);
    const prices = basis
      .map((o) => o.priceArs)
      .filter((p): p is number => p != null);
    return {
      ...g,
      offers: liveOffers.map((o) => {
        if (o.inStock && o.priceArs == null) return { ...o, inStock: false };
        if (o.inStock && typeof o.priceArs === "number" && o.priceArs < MIN_VALID_PRICE_ARS) {
          return { ...o, inStock: false };
        }
        return o;
      }),
      varietals: normalizeVarietals(g.varietals),
      offerCount: basis.length,
      comparableBasis: basis.length,
      totalOfferCount: liveOffers.length,
      totalStoreCount: new Set(liveOffers.map((o) => o.storeSlug)).size,
      inStockOfferCount: inStockLive.length,
      storeCount: new Set(basis.map((o) => o.storeSlug)).size,
      minPrice: prices.length > 0 ? Math.min(...prices) : null,
      maxPrice: prices.length > 0 ? Math.max(...prices) : null,
    };
  })
  // Grupo huérfano: ninguna offer activa → no mostrar.
  .filter((g) => g.offers.length > 0)
  // Vinndex es un comparador de VINO (decisión de producto, 24/08/2026).
  // Las vinotecas también venden whisky, aperitivos, aceite de oliva,
  // cristalería y gift cards, y eso venía entrando al sitio: 4.718 fichas,
  // el 12,6% del catálogo, 442 de ellas multi-tienda renderizando el copy
  // "compará N vinotecas" sobre un Aperol.
  //
  // Se filtra ACÁ y no en cada consumidor porque `groups` es la fuente
  // única: búsqueda, explorar, rankings, home, /bodega, /vs, los contadores
  // y `findGroup` salen todos de este array. Filtrando en un solo lugar no
  // queda ningún camino por el que un no-vino vuelva a entrar.
  //
  // Ojo con la diferencia entre este filtro y `isJunkWineGroup`: ver el
  // comentario largo de `isNonWineGroup` en ./junkSlugs. Resumen: acá sólo
  // entra lo que NO ES VINO, no lo que está mal parseado o viene en otro
  // envase.
  .filter((g) => !isNonWineGroup(g));

// Índice slug → grupo. `findGroup` corre en cada request de /vino (dos
// veces: generateMetadata + page), en /vs, en el OG image y en los
// redirects; un `.find()` lineal sobre ~31k grupos no hace falta.
let groupsBySlug: Map<string, ProductGroup> | null = null;
export function findGroup(slug: string): ProductGroup | undefined {
  if (!groupsBySlug) {
    groupsBySlug = new Map();
    for (const g of groups) {
      if (!groupsBySlug.has(g.groupSlug)) groupsBySlug.set(g.groupSlug, g);
    }
  }
  return groupsBySlug.get(slug);
}

// Mapa slug-absorbido → slug-superviviente, escrito por
// scripts/stage4-token-merge.mjs cuando una capa de matching une dos
// grupos. Preserva el SEO: las URLs viejas /vino/<absorbido> redirigen
// 308 al grupo que las absorbió en vez de tirar 404. Ver
// app/vino/[slug]/page.tsx.
const GROUP_MERGES = groupMergesJson as Record<string, string>;

/**
 * Si `slug` fue absorbido por otro grupo, devuelve el slug superviviente
 * (verificado que existe como grupo vivo). Sino, null. Resuelve cadenas
 * de a un salto — el stage escribe destinos finales, pero igual seguimos
 * hasta 5 saltos por las dudas para no quedar en un redirect colgado.
 */
export function resolveMergedSlug(slug: string): string | null {
  let dest = GROUP_MERGES[slug];
  for (let i = 0; dest && i < 5; i++) {
    if (findGroup(dest)) return dest;
    dest = GROUP_MERGES[dest];
  }
  return null;
}

function groupPriceKey(g: ProductGroup): number {
  return g.minPrice != null && g.minPrice > 0
    ? g.minPrice
    : Number.POSITIVE_INFINITY;
}

export type SortKey =
  | "relevance"
  | "price-asc"
  | "price-desc"
  | "stores-desc"
  | "name-asc"
  | "score-desc";

export type SearchOptions = {
  multiStoreOnly?: boolean;
  varietal?: string | null;
  type?: string | null;
  region?: string | null;
  sort?: SortKey;
  /**
   * Sólo grupos con al menos 1 oferta in-stock (típicamente lo que el
   * usuario quiere — vinos comprables hoy). Mantenemos opt-in para no
   * romper páginas que sí muestran out-of-stock (e.g. ficha).
   */
  inStockOnly?: boolean;
  /** Filtro de rango de precio sobre `g.minPrice`. */
  priceMin?: number | null;
  priceMax?: number | null;
  /**
   * Filtro multi-bodega: array de brand keys (lowercased). Si hay >=1,
   * el grupo tiene que matchear alguna.
   */
  brands?: string[] | null;
};

function stripAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/**
 * Relevance score of a group against a user query. Higher = more
 * relevant. Rewards phrase matches, prefix matches, brand matches,
 * storeCount (more stores = more likely to be the one the user
 * actually meant), and penalises long noisy names that happened to
 * include the tokens (e.g., "Vino Blah Blah Malbec X Blah" shouldn't
 * beat "Malbec").
 */
function relevanceScore(
  g: ProductGroup,
  phrase: string,
  tokens: string[],
): number {
  const name = stripAccents(g.canonicalName.toLowerCase());
  const brand = stripAccents((g.brand ?? "").toLowerCase());
  // Compose a virtual "brand + name" haystack so phrases that span
  // brand→name (e.g. "zuccardi concreto" when the brand is Zuccardi and
  // the name is "Concreto Malbec") count as contiguous hits.
  const combined = brand ? `${brand} ${name}` : name;

  let score = 0;

  // Bodega browsing mode: single-token query that matches the brand
  // exactly. User is likely exploring that bodega's catalog — rank by
  // storeCount so flagship wines surface first.
  if (tokens.length === 1 && brand && brand === tokens[0]) {
    score += 100 + Math.min(g.storeCount, 30) * 10;
  }

  // Full phrase hit — strong signal for specific searches. Works on the
  // combined haystack so "zuccardi concreto" matches even when brand and
  // name are stored separately.
  if (name.startsWith(phrase)) score += 300;
  else if (combined.startsWith(phrase)) score += 240;
  else if (name.includes(phrase)) score += 180;
  else if (combined.includes(phrase)) score += 130;

  if (brand && phrase.length >= 3) {
    if (brand.startsWith(phrase)) score += 120;
    else if (brand.includes(phrase)) score += 60;
  }

  // Per-token matches. Word-boundary hit > substring.
  for (const t of tokens) {
    if (t.length === 0) continue;
    const wordRe = new RegExp(`\\b${t}\\b`);
    if (wordRe.test(combined)) score += 30;
    else if (combined.includes(t)) score += 8;
  }

  // Social proof: more stores = more likely to be the SKU users want.
  score += Math.min(g.storeCount, 25) * 5;

  // Penalise long names, but only above a threshold so normal wine
  // names ("Rutini Cabernet Malbec" = 22 chars) aren't hurt. Kicks in
  // for the "Box Varietal Gran Enemigo 3 botellas + accesorios" kind
  // of noisy names.
  if (name.length > 30) score -= (name.length - 30) * 0.6;

  // Boost wines with price data (in stock somewhere).
  if (g.minPrice != null && g.minPrice > 0) score += 10;

  return score;
}

function groupComparator(
  sort: SortKey,
  query: string,
): (a: ProductGroup, b: ProductGroup) => number {
  switch (sort) {
    case "price-desc":
      return (a, b) => {
        const ap = a.minPrice ?? -1;
        const bp = b.minPrice ?? -1;
        if (ap === -1 && bp !== -1) return 1;
        if (bp === -1 && ap !== -1) return -1;
        if (ap !== bp) return bp - ap;
        return b.storeCount - a.storeCount;
      };
    case "stores-desc":
      return (a, b) => {
        if (a.storeCount !== b.storeCount)
          return b.storeCount - a.storeCount;
        return groupPriceKey(a) - groupPriceKey(b);
      };
    case "name-asc":
      return (a, b) =>
        a.canonicalName.localeCompare(b.canonicalName, "es-AR");
    case "score-desc": {
      // Mejor puntaje de crítico primero — usamos la pivot 100 de
      // James Suckling / Robert Parker / etc. Si no hay scores en
      // ningún crítico, el grupo cae al final ordenado por price.
      return (a, b) => {
        const sa = bestScoreFor(a.groupSlug);
        const sb = bestScoreFor(b.groupSlug);
        if (sa !== sb) return sb - sa;
        return groupPriceKey(a) - groupPriceKey(b);
      };
    }
    case "relevance": {
      const phrase = stripAccents(query.toLowerCase().trim());
      const tokens = phrase ? phrase.split(/\s+/).filter(Boolean) : [];
      return (a, b) => {
        const sa = relevanceScore(a, phrase, tokens);
        const sb = relevanceScore(b, phrase, tokens);
        if (sa !== sb) return sb - sa;
        return groupPriceKey(a) - groupPriceKey(b);
      };
    }
    case "price-asc":
    default:
      return (a, b) => {
        if (groupPriceKey(a) !== groupPriceKey(b))
          return groupPriceKey(a) - groupPriceKey(b);
        return b.storeCount - a.storeCount;
      };
  }
}

/**
 * EAN/GTIN — código de barras de la botella. Es un identificador global
 * único: si dos tiendas publican el mismo EAN es el mismo producto (por
 * eso el pipeline lo usa como gate de merge sin falsos positivos).
 *
 * Los scrapers lo dejan en `externalSku` cuando la tienda lo publica:
 * 19.648 ofertas lo tienen hoy, alcanzando 8.342 fichas.
 *
 * Buscarlo importa porque la gente REALMENTE busca así. En Search
 * Console hay clics entrando por `7798353195803` y `7790168904663` —
 * códigos que resuelven a Gran Cordero con Piel de Lobo Malbec y al
 * Colón Selecto. Hasta ahora `/buscar` les contestaba "No encontramos".
 */
const EAN_RE = /^[0-9]{12,14}$/;

/** Query → EAN normalizado, o null si no parece un código de barras. */
function asEanQuery(raw: string): string | null {
  const digits = raw.replace(/[\s-]/g, "");
  return EAN_RE.test(digits) ? digits : null;
}

let eanIndex: Map<string, Set<string>> | null = null;

/** EAN → slugs de las fichas que tienen una oferta con ese código. */
function getEanIndex(): Map<string, Set<string>> {
  if (eanIndex) return eanIndex;
  const idx = new Map<string, Set<string>>();
  for (const g of groups) {
    for (const o of g.offers ?? []) {
      const sku = o.externalSku?.trim();
      if (!sku || !EAN_RE.test(sku)) continue;
      let set = idx.get(sku);
      if (!set) idx.set(sku, (set = new Set()));
      set.add(g.groupSlug);
    }
  }
  eanIndex = idx;
  return idx;
}

/**
 * Igualdad "de faceta" tolerante al formato del param: el footer linkea
 * `?varietal=cabernet-sauvignon` y `?region=valle-de-uco` (slug) mientras
 * el sidebar linkea `?varietal=Cabernet Sauvignon` (nombre). Comparamos
 * ambos lados slugificados (minúsculas, sin acentos, no-alfanuméricos →
 * guión) así "Torrontés", "torrontes" y "Torrontes" son el mismo filtro.
 */
function facetEquals(value: string | null | undefined, param: string): boolean {
  if (!value) return false;
  return slugify(value) === slugify(param);
}

/**
 * Coincidencias de una búsqueda SIN ordenar ni recortar. Es la base
 * compartida de `searchGroups` (API, home) y `searchGroupsPaged` (/buscar).
 */
function filterGroups(query: string, options: SearchOptions): ProductGroup[] {
  const q = stripAccents(query.trim().toLowerCase());
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const ean = asEanQuery(query.trim());
  // Non-wines (beer, spirits, food items) are excluded from /buscar even
  // when they're in the snapshot — Vinndex is a wine comparator, surfacing
  // "Leffe cerveza" or "Grana Padano queso" as top results destroys trust.
  let source = groups.filter(looksLikeWineGroup);

  if (options.multiStoreOnly) {
    source = source.filter((g) => g.storeCount >= 2);
  }
  if (options.inStockOnly) {
    // storeCount > 0 implica al menos una oferta in-stock (ver
    // build-groups.mjs: el statsBasis se calcula sólo con in-stock).
    source = source.filter((g) => (g.storeCount ?? 0) >= 1);
  }
  if (options.varietal) {
    const v = options.varietal;
    source = source.filter((g) =>
      (g.varietals ?? []).some((x) => facetEquals(x, v)),
    );
  }
  if (options.type) {
    const t = options.type;
    source = source.filter((g) => facetEquals(g.type, t));
  }
  if (options.region) {
    const r = options.region;
    source = source.filter((g) => facetEquals(g.region, r));
  }
  if (options.brands && options.brands.length > 0) {
    const set = new Set(options.brands.map((b) => b.toLowerCase()));
    source = source.filter((g) =>
      g.brand ? set.has(g.brand.toLowerCase()) : false,
    );
  }
  if (typeof options.priceMin === "number") {
    const min = options.priceMin;
    source = source.filter(
      (g) => typeof g.minPrice === "number" && g.minPrice >= min,
    );
  }
  if (typeof options.priceMax === "number") {
    const max = options.priceMax;
    source = source.filter(
      (g) => typeof g.minPrice === "number" && g.minPrice <= max,
    );
  }

  // Un EAN es identidad exacta, no texto: se resuelve por índice y no
  // pasa por el matcheo de tokens (el número no aparece en el nombre).
  if (ean) {
    const slugs = getEanIndex().get(ean);
    return slugs ? source.filter((g) => slugs.has(g.groupSlug)) : [];
  }
  if (!q) return source;
  return source.filter((g) => {
    const haystack = stripAccents(
      `${g.canonicalName} ${g.brand ?? ""}`.toLowerCase(),
    );
    return tokens.every((t) => haystack.includes(t));
  });
}

/** Orden efectivo: con query y sin sort explícito, relevancia — a cheap
 * Monnalisa should not outrank an exact-match A Lisa when the user
 * typed "a lisa". Sin query, precio ascendente. */
function sortGroups(
  matches: ProductGroup[],
  query: string,
  sort: SortKey | undefined,
): ProductGroup[] {
  const q = stripAccents(query.trim().toLowerCase());
  const effectiveSort: SortKey = sort ?? (q ? "relevance" : "price-asc");
  return [...matches].sort(groupComparator(effectiveSort, q));
}

export function searchGroups(
  query: string,
  limit = 48,
  options: SearchOptions = {},
): ProductGroup[] {
  return sortGroups(filterGroups(query, options), query, options.sort).slice(
    0,
    limit,
  );
}

// ── Tolerancia a typos ──
//
// Vocabulario de tokens (sin acentos, minúsculas, largo ≥ 3) de
// `canonicalName` y `brand` de todos los grupos, con frecuencia. Se arma
// una sola vez, en el primer uso (igual que el índice EAN). La búsqueda de
// vecinos vive en lib/fuzzy.ts y sólo corre cuando una query da 0.
let vocabulary: Vocabulary | null = null;
function getVocabulary(): Vocabulary {
  if (vocabulary) return vocabulary;
  const texts: string[] = [];
  for (const g of groups) {
    texts.push(g.canonicalName);
    if (g.brand) texts.push(g.brand);
  }
  vocabulary = buildVocabulary(texts);
  return vocabulary;
}

export type PagedSearchOptions = SearchOptions & {
  /** `?exact=1`: no corregir typos aunque la búsqueda dé 0. */
  exact?: boolean;
};

export type PagedSearch = {
  /** Grupos de la página pedida. */
  results: ProductGroup[];
  /** Coincidencias totales de la búsqueda (sin tope). */
  total: number;
  /** Coincidencias con `storeCount >= 2`. */
  totalMulti: number;
  /** Todas las coincidencias, ordenadas — para facetas por búsqueda. */
  matches: ProductGroup[];
  page: number;
  pageCount: number;
  pageSize: number;
  /** Query efectivamente buscada cuando hubo corrección de typos. */
  correctedQuery: string | null;
  /** "¿Quisiste decir…?" cuando ni la corrección encontró nada. */
  suggestions: string[];
};

/**
 * Búsqueda paginada para /buscar. Misma semántica que `searchGroups` más:
 *   - paginación real (`page`, `pageSize`) con el total sin tope,
 *   - corrección de typos cuando la query textual da 0 ("catena sapata"
 *     → "catena zapata"), desactivable con `exact`,
 *   - sugerencias si ni la corrección encuentra nada.
 */
export function searchGroupsPaged(
  query: string,
  { page = 1, pageSize = 48 }: { page?: number; pageSize?: number } = {},
  options: PagedSearchOptions = {},
): PagedSearch {
  let matches = filterGroups(query, options);
  let effectiveQuery = query;
  let correctedQuery: string | null = null;
  let suggestions: string[] = [];

  const q = stripAccents(query.trim().toLowerCase());
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  if (
    matches.length === 0 &&
    tokens.length > 0 &&
    !options.exact &&
    !asEanQuery(query.trim())
  ) {
    const correction = correctTokens(tokens, getVocabulary());
    if (correction.changed) {
      const retry = filterGroups(correction.query, options);
      if (retry.length > 0) {
        matches = retry;
        effectiveQuery = correction.query;
        correctedQuery = correction.query;
      } else {
        suggestions = suggestQueries(tokens, correction).filter(
          (s) => filterGroups(s, options).length > 0,
        );
      }
    }
  }

  const sorted = sortGroups(matches, effectiveQuery, options.sort);
  const total = sorted.length;
  const totalMulti = sorted.reduce(
    (n, g) => (g.storeCount >= 2 ? n + 1 : n),
    0,
  );
  const size = Math.max(1, pageSize);
  const pageCount = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pageCount);
  const start = (current - 1) * size;

  return {
    results: sorted.slice(start, start + size),
    total,
    totalMulti,
    matches: sorted,
    page: current,
    pageCount,
    pageSize: size,
    correctedQuery,
    suggestions,
  };
}

/**
 * Return wines similar to the one passed in — for the "otros que te
 * pueden gustar" section at the bottom of /vino/[slug]. Ranking:
 *
 *   varietal match (+3) · region match (+2) · price band match (+2) · storeCount>=3 (+1)
 *
 * Only in-stock offers count, and we require at least a varietal match
 * so we never recommend a Chardonnay next to a Malbec.
 */
export function relatedGroups(
  base: ProductGroup,
  limit = 6,
): ProductGroup[] {
  const baseVarietals = (base.varietals ?? []).map((v) => v.toLowerCase());
  const baseRegion = base.region?.toLowerCase();
  const basePrice = base.minPrice ?? null;
  const priceMin = basePrice ? basePrice * 0.65 : null;
  const priceMax = basePrice ? basePrice * 1.45 : null;

  const candidates: { g: ProductGroup; score: number }[] = [];
  for (const g of groups) {
    if (g.groupSlug === base.groupSlug) continue;
    if (g.minPrice == null || g.minPrice <= 0) continue;
    if (!g.offers?.some((o) => o.inStock)) continue;

    const gVarietals = (g.varietals ?? []).map((v) => v.toLowerCase());
    const varietalOverlap =
      baseVarietals.length === 0 ||
      baseVarietals.some((v) => gVarietals.includes(v));
    if (!varietalOverlap) continue;

    let score = 0;
    if (baseVarietals.length > 0 && baseVarietals.some((v) => gVarietals.includes(v))) {
      score += 3;
    }
    if (baseRegion && g.region?.toLowerCase() === baseRegion) score += 2;
    if (priceMin && priceMax && g.minPrice >= priceMin && g.minPrice <= priceMax) {
      score += 2;
    }
    if (g.storeCount >= 3) score += 1;
    candidates.push({ g, score });
  }

  return candidates
    .sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score;
      return b.g.storeCount - a.g.storeCount;
    })
    .slice(0, limit)
    .map((x) => x.g);
}

export type FacetCounts = {
  varietals: { name: string; count: number }[];
  types: { name: string; count: number }[];
  regions: { name: string; count: number }[];
  /** Vinotecas con al menos una oferta in-stock entre los grupos dados. */
  stores: { slug: string; name: string; count: number }[];
};

/**
 * Facetas (varietal, tipo, región, vinoteca) contadas sobre un conjunto
 * de grupos — típicamente las coincidencias de la búsqueda actual, así el
 * sidebar de /buscar no dice "Malbec 7.259" cuando buscaste "rutini".
 * Sólo devuelve entradas con count > 0, de mayor a menor.
 */
export function facetCountsFor(source: ProductGroup[]): FacetCounts {
  const vCount = new Map<string, number>();
  const tCount = new Map<string, number>();
  const rCount = new Map<string, number>();
  const sCount = new Map<string, number>();

  for (const g of source) {
    for (const v of g.varietals ?? []) {
      vCount.set(v, (vCount.get(v) ?? 0) + 1);
    }
    if (g.type) tCount.set(g.type, (tCount.get(g.type) ?? 0) + 1);
    if (g.region) rCount.set(g.region, (rCount.get(g.region) ?? 0) + 1);
    const seen = new Set<string>();
    for (const o of g.offers) {
      if (!o.inStock || seen.has(o.storeSlug)) continue;
      seen.add(o.storeSlug);
      sCount.set(o.storeSlug, (sCount.get(o.storeSlug) ?? 0) + 1);
    }
  }

  const toSorted = (m: Map<string, number>) =>
    [...m.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es-AR"));

  return {
    varietals: toSorted(vCount),
    types: toSorted(tCount),
    regions: toSorted(rCount),
    stores: [...sCount.entries()]
      .map(([slug, count]) => ({ slug, name: storeName(slug), count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "es-AR")),
  };
}

/** Facetas del catálogo completo (todos los grupos que parecen vino). */
export function facetCounts(): FacetCounts {
  return facetCountsFor(groups.filter(looksLikeWineGroup));
}

/**
 * Nombre "bonito" de una faceta a partir de lo que vino en la URL
 * (`cabernet-sauvignon`, `Cabernet Sauvignon`, `torrontes`,
 * `valle-de-uco`, `espumante`): el que usa el catálogo, o el param tal
 * cual si no matchea ninguno. Mismo criterio que `facetEquals`.
 */
const facetNamesBySlug: Record<"varietal" | "type" | "region", Map<string, string> | null> = {
  varietal: null,
  type: null,
  region: null,
};
export function resolveFacetName(
  kind: "varietal" | "type" | "region",
  param: string,
): string {
  let names = facetNamesBySlug[kind];
  if (!names) {
    names = new Map();
    for (const g of groups) {
      const values =
        kind === "varietal" ? (g.varietals ?? []) : kind === "type" ? [g.type] : [g.region];
      for (const v of values) {
        if (!v) continue;
        const s = slugify(v);
        if (!names.has(s)) names.set(s, v);
      }
    }
    facetNamesBySlug[kind] = names;
  }
  return names.get(slugify(param)) ?? param;
}

// Note: findProductBySlug / searchProducts / productSlug were removed —
// all pages now operate on productGroups via findGroup / searchGroups.

// Vive en ./format para que los componentes de cliente lo importen sin
// arrastrar snapshot.json al bundle del navegador.
export { formatArs } from "./format";

// Re-export displayWineName from its own module (kept separate so
// client components can import without pulling in snapshot.json).
export { displayWineName } from "./displayWineName";

/** Return a human-readable store name for a given storeSlug. */
export function storeName(slug: string): string {
  return (
    snapshot.stores.find((s) => s.storeSlug === slug)?.storeName ?? slug
  );
}

export type BrandStat = {
  name: string;
  count: number;
  storeCount: number;
};

/**
 * Known brand aliases so "Familia Zuccardi" / "Bodegas Norton" / "Catena
 * Zapata" collapse with their short forms for the Top Brands ranking and
 * to avoid splitting the same bodega into multiple cards.
 * Keys lowercase; values are the canonical display form.
 */
const BRAND_ALIASES_DISPLAY: Record<string, string> = {
  "bodega catena zapata": "Catena Zapata",
  "catena zapata": "Catena Zapata",
  catena: "Catena Zapata",
  "familia zuccardi": "Zuccardi",
  zucardi: "Zuccardi",
  "bodegas zuccardi": "Zuccardi",
  "bodega norton": "Norton",
  "bodegas norton": "Norton",
  "bodega trapiche": "Trapiche",
  "bodegas trapiche": "Trapiche",
  "bodega salentein": "Salentein",
  "bodegas salentein": "Salentein",
  "bodega luigi bosca": "Luigi Bosca",
  "luigi bosca": "Luigi Bosca",
  "cheval des andes": "Cheval des Andes",
  "el esteco": "El Esteco",
  "finca las moras": "Las Moras",
  "las moras": "Las Moras",
  "don david": "Don David",
};

/**
 * Normalize brand for grouping (topBrands key). Strip redundant prefixes
 * ("Bodega", "Bodegas", "Familia"), lowercase, collapse whitespace, then
 * apply alias map so variants merge into one key.
 */
function normalizeBrandKey(s: string): string {
  const stripped = s
    .toLowerCase()
    .replace(/^\s*(bodegas?|familia)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  return BRAND_ALIASES_DISPLAY[stripped]?.toLowerCase() ?? stripped;
}

/**
 * Pretty brand name for display. Prefers the canonical alias when known
 * (e.g. "BODEGA CATENA ZAPATA" → "Catena Zapata"); otherwise applies
 * title-casing for all-uppercase VTEX brands and leaves the rest alone.
 */
function normalizeBrandCase(s: string): string {
  const trimmed = s.trim();
  const stripped = trimmed
    .toLowerCase()
    .replace(/^\s*(bodegas?|familia)\s+/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const alias = BRAND_ALIASES_DISPLAY[stripped];
  if (alias) return alias;
  // Preserve only properly mixed-case strings (has both upper and lower).
  // Strings that are all-lowercase ("zuccardi", "gran enemigo") need
  // title-casing, just like ALLCAPS — they typically come from scrapers
  // that lowercase brand keys.
  const hasLower = /[a-z]/.test(trimmed);
  const hasUpper = /[A-Z]/.test(trimmed);
  if (hasLower && hasUpper) return trimmed;
  // ALLCAPS or all-lowercase → Title Case
  return trimmed
    .toLowerCase()
    .split(/\s+/)
    .map((w) => {
      if (w.length === 0) return w;
      if (/^(de|del|la|el|las|los|y|&)$/.test(w)) return w;
      // Acronyms like DV, II, III stay uppercase
      if (/^(dv|doc|ii|iii|iv|vi|vii|viii|ix)$/i.test(w)) return w.toUpperCase();
      return w[0].toUpperCase() + w.slice(1);
    })
    .join(" ");
}

/** Pretty brand name for display (fixes SHOUT CASE from VTEX etc). */
export function displayBrand(brand: string | null | undefined): string {
  if (!brand) return "";
  return normalizeBrandCase(brand.trim());
}

let brandsCache: BrandStat[] | null = null;

/**
 * Top wine brands across all stores.
 *
 * We prefer brands whose products are tagged with a varietal — otherwise
 * supermarket spirits/champagne brands (Glenmorangie, Smirnoff, Veuve
 * Clicquot) drown out actual Argentine wine bodegas, since they're stocked
 * by 3-6 supermarkets each.
 */
export function topBrands(limit = 12): BrandStat[] {
  return (brandsCache ??= rankBrands()).slice(0, limit);
}

function rankBrands(): BrandStat[] {
  const byBrand = new Map<
    string,
    { count: number; stores: Set<string>; wineish: number }
  >();

  // Walk groups → offers (avoids needing snapshot.products, which is
  // redundant with offers and was dropped from the shipped snapshot).
  for (const g of groups) {
    const raw = g.brand?.trim();
    if (!raw) continue;
    if (/smirnoff|absolut|glen|johnnie|chivas|jack\s+daniels|ballantine|jameson|bombay|gordon|tanqueray|beefeater|bacardi|captain\s+morgan|malibu|baileys|campari|aperol|fernet|martini|cinzano|red\s+bull/i.test(raw))
      continue;
    const key = normalizeBrandKey(raw);
    const isWine =
      (g.varietals && g.varietals.length > 0) ||
      g.type === "Tinto" ||
      g.type === "Blanco";
    for (const offer of g.offers) {
      const existing = byBrand.get(key);
      if (existing) {
        existing.count++;
        existing.stores.add(offer.storeSlug);
        if (isWine) existing.wineish++;
      } else {
        byBrand.set(key, {
          count: 1,
          stores: new Set([offer.storeSlug]),
          wineish: isWine ? 1 : 0,
        });
      }
    }
  }

  return [...byBrand.entries()]
    .filter(([, { count, wineish }]) => count === 0 || wineish / count >= 0.4)
    .map(([key, { count, stores }]) => ({
      // key is normalized lowercase; run it through displayBrand for
      // proper casing + alias canonicalization for the home card.
      name: displayBrand(key),
      count,
      storeCount: stores.size,
    }))
    .sort(
      (a, b) =>
        b.storeCount - a.storeCount ||
        b.count - a.count ||
        a.name.localeCompare(b.name),
    );
}

/**
 * Top deals: multi-store groups with credible savings.
 *
 * Credibility filter: we require 3+ stores validating the price range (so a
 * single outlier store doesn't drive the "deal"), and cap savings at 70% —
 * anything higher usually signals bad data (stale price, wrong SKU match,
 * promo-locked listing) rather than a real bargain.
 */
// Keywords that signal the group is NOT wine: spirits, beer, soft drinks,
// food items (some "wine" stores carry charcuterie/cheese/oil too — those
// products end up in our snapshot when scrapers pull the full catalog).
const NOT_WINE_RE =
  /\b(sidra|gin|whisk[ey]+|vodka|ron(?!\s+(de\s+)?(la|los|las))|tequila|mezcal|vermut|vermouth|aperitivo|aperol|campari|fernet|gancia|cinzano|martini|cerveza|beer|ipa|lager|ale|stout|porter|pilsen|weiss|jugo|licor|bailey|baileys|absolut|smirnoff|johnnie|chivas|jack\s+daniels|ballantine|jameson|bombay|gordon|tanqueray|beefeater|bacardi|malibu|red\s+bull|coca|pepsi|agua\b|juice|chocolate|cacao|grana\s+padano|parmes[aá]no|queso|salame|jam[oó]n|fiamb|conserva|aceite|vinagre|caf[eé]\b|t[eé]\b|miel|aceitunas|kombucha|sangr[ií]a)\b/i;

// Bottle sizes that are NOT wine (wines are 375ml/750ml/1500ml/3L typically).
// 33cl/35cl = beer cans, 200ml/250ml/500ml = small spirits/snack sizes.
const NOT_WINE_SIZE_RE =
  /\b(33|35|473)\s*cl\b|\b(?:100|150|200|250|330|355|473)\s*ml\b|\b200\s*gr\b/i;

/** True if the offer name suggests a multi-bottle pack/case, not a single bottle. */
export function isCaseOffer(offerName: string | null | undefined): boolean {
  if (!offerName) return false;
  return CASE_OFFER_RE.test(offerName);
}

/**
 * Identidad v2: una oferta NO comparable no compite en el precio de la
 * ficha — es otro SKU del mismo vino (375ml, magnum, caja x6, estuche,
 * venta por copa). Con los campos estructurados de build-groups-v2 la
 * decisión es exacta; para snapshots sin esos campos caemos a la
 * heurística por nombre (isCaseOffer), que solo detecta cajas/estuches.
 */
export function isNonComparableOffer(o: {
  name: string | null | undefined;
  comparable?: boolean;
  volumeMl?: number;
  pack?: number;
  estuche?: boolean;
  copa?: boolean;
  lata?: boolean;
  priceSuspect?: boolean;
  stale?: boolean;
}): boolean {
  if (o.priceSuspect) return true;
  if (o.stale) return true;
  if (typeof o.comparable === "boolean") return !o.comparable;
  if (typeof o.volumeMl === "number") {
    return (
      o.volumeMl !== 750 ||
      (o.pack ?? 0) !== 0 ||
      o.estuche === true ||
      o.copa === true ||
      o.lata === true
    );
  }
  return isCaseOffer(o.name);
}

/** Etiqueta corta de la variante para badges de UI ("375 ml", "Magnum",
 * "Caja x6", "Estuche", "Copa"). null = botella comparable, sin badge. */
export function offerVariantLabel(o: {
  name: string | null | undefined;
  volumeMl?: number;
  pack?: number;
  estuche?: boolean;
  copa?: boolean;
  lata?: boolean;
  comparable?: boolean;
  priceSuspect?: boolean;
  stale?: boolean;
}): string | null {
  if (o.priceSuspect) return "Precio a verificar";
  if (o.stale) return "Precio sin actualizar";
  if (o.copa) return "Copa";
  if (o.estuche) return "Estuche";
  if (o.lata) return typeof o.volumeMl === "number" && o.volumeMl !== 750 ? `Lata ${o.volumeMl} ml` : "Lata";
  if ((o.pack ?? 0) > 0) return `Caja x${o.pack}`;
  if ((o.pack ?? 0) === -1) return "Pack";
  if (typeof o.volumeMl === "number" && o.volumeMl !== 750) {
    if (o.volumeMl === 1500) return "Magnum";
    return o.volumeMl > 1500 ? `${o.volumeMl / 1000} L` : `${o.volumeMl} ml`;
  }
  if (typeof o.volumeMl !== "number" && isCaseOffer(o.name)) return "Caja/Pack";
  return null;
}

/**
 * Bottle-only price + store stats for a group. Excludes:
 *   - case/estuche/pack offers (no inflar "ahorro máximo" 1 vs 6)
 *   - collector offers (vintages >5 años atrás — un Rutini 1996 a
 *     $395.120 distorsiona el highPrice del JSON-LD del Rutini actual)
 *   - precios <$1000 (parsing-basura, ya self-healed pero por defensa)
 *
 * Falls back to the snapshot's minPrice/maxPrice/storeCount si no quedan
 * bottles válidas (raro — grupos 100% caja o 100% collector).
 */
const MIN_BOTTLE_PRICE_ARS = 1000;
function isCommercialBottle(
  o: {
    name: string | null | undefined;
    isCollector?: boolean;
    priceArs: number | null;
    comparable?: boolean;
    volumeMl?: number;
    pack?: number;
    estuche?: boolean;
    copa?: boolean;
    lata?: boolean;
  },
): boolean {
  if (isNonComparableOffer(o)) return false;
  if (o.isCollector) return false;
  if (o.priceArs != null && o.priceArs > 0 && o.priceArs < MIN_BOTTLE_PRICE_ARS) return false;
  return true;
}

export function bottleStats(g: ProductGroup): {
  minPrice: number | null;
  maxPrice: number | null;
  storeCount: number;
  hasCases: boolean;
} {
  const offers = g.offers ?? [];
  const bottles = offers.filter(isCommercialBottle);
  const hasCases = offers.some((o) => isNonComparableOffer(o));
  if (bottles.length === 0) {
    return {
      minPrice: g.minPrice,
      maxPrice: g.maxPrice,
      storeCount: g.storeCount,
      hasCases,
    };
  }
  const inStockPrices = bottles
    .filter((o) => o.inStock)
    .map((o) => o.priceArs)
    .filter((p): p is number => p != null && p > 0);
  if (inStockPrices.length === 0) {
    // Match snapshot behaviour: fallback a todos los precios bottle-válidos.
    const allBottlePrices = bottles
      .map((o) => o.priceArs)
      .filter((p): p is number => p != null && p > 0);
    if (allBottlePrices.length === 0) {
      return {
        minPrice: null,
        maxPrice: null,
        storeCount: 0,
        hasCases,
      };
    }
    return {
      minPrice: Math.min(...allBottlePrices),
      maxPrice: Math.max(...allBottlePrices),
      storeCount: new Set(bottles.map((o) => o.storeSlug)).size,
      hasCases,
    };
  }
  return {
    minPrice: Math.min(...inStockPrices),
    maxPrice: Math.max(...inStockPrices),
    storeCount: new Set(
      bottles.filter((o) => o.inStock).map((o) => o.storeSlug),
    ).size,
    hasCases,
  };
}

function looksLikeWineGroup(g: ProductGroup): boolean {
  // Sniff the canonical name for explicit non-wine keywords first — these
  // override the varietal/type heuristic because some scrapers tag their
  // beer/soda catalog with bogus type values.
  if (NOT_WINE_RE.test(g.canonicalName)) return false;
  if (NOT_WINE_SIZE_RE.test(g.canonicalName)) return false;
  // If the group has a varietal or a wine type, trust that.
  if (g.varietals && g.varietals.length > 0) return true;
  if (g.type && g.type !== null) return true;
  return true;
}

export function topDeals(limit = 6): ProductGroup[] {
  return groups
    .filter(
      (g) =>
        g.storeCount >= 3 &&
        g.minPrice != null &&
        g.maxPrice != null &&
        g.minPrice >= 2000 && // exclude absurdly low min prices
        g.maxPrice > g.minPrice &&
        g.imageUrl &&
        looksLikeWineGroup(g),
    )
    .map((g) => ({
      g,
      savings:
        ((g.maxPrice as number) - (g.minPrice as number)) /
        (g.maxPrice as number),
    }))
    .filter(({ savings }) => savings >= 0.25 && savings <= 0.7)
    .sort((a, b) => {
      // Prioritize bigger savings, then more stores
      if (Math.abs(b.savings - a.savings) > 0.01)
        return b.savings - a.savings;
      return b.g.storeCount - a.g.storeCount;
    })
    .slice(0, limit)
    .map(({ g }) => g);
}

/** Brand slug for search filter */
export function brandSlug(brand: string): string {
  return brand
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type BrandPage = {
  slug: string;
  name: string;
  groupCount: number;
  wineCount: number;
  storeCount: number;
  regions: string[];
  varietals: string[];
  topGroups: ProductGroup[];
};

/**
 * Slug de /bodega/{slug} para una marca: la MISMA normalización con la
 * que `brandPages()` agrupa (sin acentos, sin prefijo "Bodega(s)"). Antes
 * `bodegaUrl()` usaba `brandSlug()`, que no saca el prefijo: "Bodega
 * Norton" daba `bodega-norton`, que no es una página, y la ficha
 * mostraba el chip de la bodega sin link.
 */
export function brandPageSlug(brand: string): string {
  return brand
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^bodega(s)?\s+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const SPIRITS_BRAND_RE = /smirnoff|absolut|glen|johnnie|chivas|jack\s+daniels|ballantine|jameson|bombay|gordon|tanqueray|beefeater|bacardi|captain\s+morgan|malibu|baileys|campari|aperol|fernet|martini|cinzano|red\s+bull/i;

/** ¿Este grupo alimenta una página de bodega? (mismo filtro que brandPages). */
export function feedsBrandPage(g: ProductGroup): boolean {
  if (!g.brand) return false;
  if (SPIRITS_BRAND_RE.test(g.brand)) return false;
  // Fichas no-vino/bundle/copa no alimentan páginas de bodega — sin
  // esto, marcas de espirituosas con 2+ tiendas ganaban /bodega/*
  // indexable (aviso GSC 2026-07-03).
  if (isJunkWineGroup(g)) return false;
  return true;
}

// Las páginas de faceta (bodega, varietal, región) se derivan del
// snapshot, que es inmutable durante la vida del proceso: se calculan
// una sola vez. `brandPages()` costaba ~125 ms por llamada y
// /bodega/[slug] lo llamaba dos veces por request (generateMetadata +
// page) → TTFB de ~300 ms en cada bodega. Los callers NO deben mutar
// los arrays devueltos (hoy todos hacen slice/filter/spread).
let brandPagesCache: BrandPage[] | null = null;
let brandPagesBySlug: Map<string, BrandPage> | null = null;

/** All brand pages for navigation / sitemap. Brand is normalized and
 * a page is generated only if the brand has at least 3 wines and is NOT
 * in the spirits blacklist. */
export function brandPages(): BrandPage[] {
  if (brandPagesCache) return brandPagesCache;
  const byKey = new Map<string, { canonicalName: string; groups: ProductGroup[] }>();

  for (const g of groups) {
    if (!g.brand || !feedsBrandPage(g)) continue;
    const normalized = brandPageSlug(g.brand);
    if (!normalized) continue;
    const entry = byKey.get(normalized);
    const pretty = displayBrand(g.brand);
    if (entry) {
      entry.groups.push(g);
      // Prefer longer canonical names
      if (pretty.length > entry.canonicalName.length)
        entry.canonicalName = pretty;
    } else {
      byKey.set(normalized, { canonicalName: pretty, groups: [g] });
    }
  }

  const pages: BrandPage[] = [];
  for (const [slug, { canonicalName, groups: gs }] of byKey.entries()) {
    if (gs.length < 3) continue;
    pages.push(buildBrandPage(slug, canonicalName, gs));
  }

  brandPagesCache = pages.sort(
    (a, b) => b.storeCount - a.storeCount || b.groupCount - a.groupCount,
  );
  return brandPagesCache;
}

function buildBrandPage(
  slug: string,
  canonicalName: string,
  gs: ProductGroup[],
): BrandPage {
  const stores = new Set<string>();
  const regions = new Set<string>();
  const varietals = new Set<string>();
  let wineCount = 0;
  for (const g of gs) {
    wineCount += g.offerCount;
    for (const o of g.offers) stores.add(o.storeSlug);
    if (g.region) regions.add(g.region);
    for (const v of g.varietals ?? []) varietals.add(v);
  }
  // Top groups by storeCount + min price
  const topGroups = [...gs]
    .sort((a, b) => {
      if (a.storeCount !== b.storeCount) return b.storeCount - a.storeCount;
      return (a.minPrice ?? 1e9) - (b.minPrice ?? 1e9);
    })
    .slice(0, 24);

  return {
    slug,
    name: canonicalName,
    groupCount: gs.length,
    wineCount,
    storeCount: stores.size,
    regions: [...regions],
    varietals: [...varietals].slice(0, 5),
    topGroups,
  };
}

export function findBrandPage(slug: string): BrandPage | undefined {
  if (!brandPagesBySlug) {
    brandPagesBySlug = new Map(brandPages().map((p) => [p.slug, p]));
  }
  return brandPagesBySlug.get(slug);
}

let brandFallbackDeps: FallbackDeps<ProductGroup> | null = null;

function fallbackDeps(): FallbackDeps<ProductGroup> {
  if (brandFallbackDeps) return brandFallbackDeps;
  const byBrand = new Map<string, ProductGroup[]>();
  const names: Array<[string, string, number]> = [];
  for (const g of groups) {
    // Además del filtro de las páginas, nada de no-vino: una bodega chica
    // de "Hesperidina" o "Monkey Shoulder" no tiene por qué revivir.
    if (!g.brand || !feedsBrandPage(g) || isNonWineGroup(g)) continue;
    const b = brandPageSlug(g.brand);
    if (!b) continue;
    const arr = byBrand.get(b);
    if (arr) arr.push(g);
    else byBrand.set(b, [g]);
    names.push([slugify(g.canonicalName), b, g.storeCount]);
  }
  brandFallbackDeps = {
    byBrand,
    pageSlugs: new Set(brandPages().map((p) => p.slug)),
    names,
    groupSlugOf: (g) => g.groupSlug,
    isWine: (g) => g.type != null || (g.varietals?.length ?? 0) > 0,
  };
  return brandFallbackDeps;
}

/**
 * Bodega con 2 fichas: la página se arma igual (fuera del sitemap y de
 * la navegación, que siguen pidiendo ≥3). Ver lib/brandFallback.ts.
 */
export function findSmallBrandPage(slug: string): BrandPage | undefined {
  const r = resolveBrandFallback(slug, fallbackDeps());
  if (r?.kind !== "small") return undefined;
  const name = r.groups
    .map((g) => displayBrand(g.brand))
    .reduce((a, b) => (b.length > a.length ? b : a), "");
  return buildBrandPage(slug, name, r.groups);
}

/** /bodega/{slug} sin página → adónde redirigir (308), o null = 404. */
export function resolveBrandRedirect(slug: string): string | null {
  const r = resolveBrandFallback(slug, fallbackDeps());
  if (r?.kind === "wine") return `/vino/${r.groupSlug}`;
  if (r?.kind === "brand") return `/bodega/${r.slug}`;
  return null;
}

export type FacetPage = {
  slug: string;
  name: string;
  kind: "varietal" | "region";
  groupCount: number;
  storeCount: number;
  topGroups: ProductGroup[];
};

function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

let varietalPagesCache: FacetPage[] | null = null;
let regionPagesCache: FacetPage[] | null = null;

export function varietalPages(): FacetPage[] {
  if (varietalPagesCache) return varietalPagesCache;
  const byVar = new Map<string, ProductGroup[]>();
  for (const g of groups) {
    for (const v of g.varietals ?? []) {
      const arr = byVar.get(v) ?? [];
      arr.push(g);
      byVar.set(v, arr);
    }
  }
  const pages: FacetPage[] = [];
  for (const [name, gs] of byVar.entries()) {
    if (gs.length < 10) continue;
    const stores = new Set<string>();
    for (const g of gs) for (const o of g.offers) stores.add(o.storeSlug);
    const topGroups = [...gs]
      .sort(
        (a, b) =>
          b.storeCount - a.storeCount ||
          (a.minPrice ?? 1e9) - (b.minPrice ?? 1e9),
      )
      .slice(0, 48);
    pages.push({
      slug: slugify(name),
      name,
      kind: "varietal",
      groupCount: gs.length,
      storeCount: stores.size,
      topGroups,
    });
  }
  varietalPagesCache = pages.sort((a, b) => b.groupCount - a.groupCount);
  return varietalPagesCache;
}

export function regionPages(): FacetPage[] {
  if (regionPagesCache) return regionPagesCache;
  const byReg = new Map<string, ProductGroup[]>();
  for (const g of groups) {
    if (!g.region) continue;
    const arr = byReg.get(g.region) ?? [];
    arr.push(g);
    byReg.set(g.region, arr);
  }
  const pages: FacetPage[] = [];
  for (const [name, gs] of byReg.entries()) {
    if (gs.length < 5) continue;
    const stores = new Set<string>();
    for (const g of gs) for (const o of g.offers) stores.add(o.storeSlug);
    const topGroups = [...gs]
      .sort(
        (a, b) =>
          b.storeCount - a.storeCount ||
          (a.minPrice ?? 1e9) - (b.minPrice ?? 1e9),
      )
      .slice(0, 48);
    pages.push({
      slug: slugify(name),
      name,
      kind: "region",
      groupCount: gs.length,
      storeCount: stores.size,
      topGroups,
    });
  }
  regionPagesCache = pages.sort((a, b) => b.groupCount - a.groupCount);
  return regionPagesCache;
}

export function findFacetPage(
  kind: "varietal" | "region",
  slug: string,
): FacetPage | undefined {
  const source = kind === "varietal" ? varietalPages() : regionPages();
  return source.find((p) => p.slug === slug);
}

// ===== Helpers de URL para internal linking =====
//
// El gran hueco SEO detectado el 2026-05-21: las páginas /vino, /bodega,
// /varietal, /region casi no se enlazaban entre sí. Estos helpers
// convierten un brand/varietal/region en su URL de página SEO **si la
// página existe** (sino devuelven null para que el caller decida — ej.
// renderizar un span sin link en vez de linkear a un 404).
//
// Pre-computamos los sets de slugs válidos a nivel módulo: el snapshot
// es estático, así que esto se evalúa una sola vez al cargar.

const _validBrandSlugs = new Set(brandPages().map((b) => b.slug));
const _validVarietalSlugs = new Set(varietalPages().map((v) => v.slug));
const _validRegionSlugs = new Set(regionPages().map((r) => r.slug));

export function bodegaUrl(brand: string | null | undefined): string | null {
  if (!brand) return null;
  const s = brandPageSlug(brand);
  return _validBrandSlugs.has(s) ? `/bodega/${s}` : null;
}

export function varietalUrl(varietal: string | null | undefined): string | null {
  if (!varietal) return null;
  const s = slugify(varietal);
  return _validVarietalSlugs.has(s) ? `/varietal/${s}` : null;
}

export function regionUrl(region: string | null | undefined): string | null {
  if (!region) return null;
  const s = slugify(region);
  return _validRegionSlugs.has(s) ? `/region/${s}` : null;
}
