/**
 * lib-same-name.mjs — último repaso: fichas de la misma bodega cuyo nombre es
 * EL MISMO una vez que se le saca el formato.
 *
 * POR QUÉ EXISTE. Medido el 31/12/2026: el sommelier separa ofertas por su
 * nombre tal cual lo escribe la tienda, así que "Don Nicanor Malbec 750"
 * terminaba en una ficha propia al lado de "Don Nicanor Malbec" (15
 * vinotecas), "Johnnie Walker Black Label" en cinco fichas según cómo se
 * escribiera "750 ml", y "Lagarde Henry Pure Malbec 750" fuera de "Henry Pure
 * Malbec". En la búsqueda se ven como el mismo vino repetido.
 *
 * QUÉ HACE. Reduce cada nombre a su núcleo (sin añada, sin 750 ml, sin
 * "vino/botella/bodega", sin el nombre de la bodega) y junta la ficha chica
 * con la grande SÓLO si:
 *   · son de la misma bodega;
 *   · TODOS los nombres de la chica existen, idénticos, en la grande, y ahí
 *     no son una rareza (una tienda que escribió "Trumpeter" a secas no hace
 *     que todo "Trumpeter" sea el Doux);
 *   · hay una sola candidata (si dos fichas distintas tienen ese nombre, no se
 *     adivina);
 *   · ningún gate de tipo, color, dulzor o varietal lo contradice y el precio
 *     es compatible.
 *
 * QUÉ NO HACE. El varietal es parte del núcleo: Malbec y Cabernet Franc de la
 * misma etiqueta son dos vinos. También los niveles (Reserva / Gran Reserva),
 * los números y los otros tamaños (375, magnum, 1 litro). No descarta ofertas:
 * es una regla de agrupación, sacarla vuelve todo a como estaba.
 */
import { stripAccents, canonicalizeName } from "./lib-identity.mjs";
import { normalizeBodegaKey } from "./lib-offer-identity.mjs";

const NOISE = new Set([
  "vino", "vinos", "botella", "bot", "botellas", "bodega", "bodegas", "estuche",
  "de", "del", "la", "las", "el", "los", "y", "e", "en", "con", "by", "x", "fino",
]);

/** Solas no dicen qué vino es: "Malbec" de una bodega puede ser cualquiera. */
const GENERIC = new Set([
  "malbec", "cabernet", "sauvignon", "franc", "merlot", "syrah", "shiraz", "bonarda",
  "pinot", "noir", "gris", "grigio", "chardonnay", "blanc", "torrontes", "viognier",
  "tannat", "petit", "verdot", "tempranillo", "semillon", "riesling", "criolla",
  "chenin", "sangiovese", "moscatel", "blend", "red", "white", "corte", "tinto",
  "blanco", "rosado", "rose", "espumante", "dulce", "natural", "brut", "extra",
  "nature", "demi", "sec", "reserva", "reserve", "gran", "roble", "joven",
  "clasico", "classic", "coleccion", "familia", "family", "estate", "single",
  "vineyard", "finca", "vina", "edicion", "limitada", "especial",
]);

function tokensOf(s) {
  return stripAccents(canonicalizeName(s))
    .toLowerCase()
    .replace(/\b(cosecha|anada|ano)\s+(?=(19|20)\d{2}\b)/g, " ")
    .replace(/\b(19|20)\d{2}\b/g, " ")
    // La botella común es el formato por omisión. Los otros tamaños quedan.
    .replace(/\bx?\s*750\s*[-.]?\s*(ml|cc|cm3|c\.\s*c\.?|m\.\s*l\.?)?(?![a-z0-9])/g, " ")
    .replace(/\bx?\s*0?[.,]75\s*(lt|lts|l|litros?)\b/g, " ")
    .replace(/\bx?\s*75\s*cl\b/g, " ")
    .replace(/\b(\d+(?:[.,]\d+)?)\s*(?:litros?|lts?|l)\b/g, "$1l")
    .replace(/\bred blend\b/g, "blend")
    .replace(/[^a-z0-9.,\s]/g, " ")
    .replace(/(?<!\d)[.,]|[.,](?!\d)/g, " ")
    .split(/\s+/)
    .filter((t) => t && !NOISE.has(t));
}

/**
 * Núcleo del nombre: tokens ordenados. Sin la bodega sólo si lo que queda
 * identifica algo; "Yacochuya Malbec" y "San Pedro de Yacochuya Malbec" son
 * dos vinos y sacándoles la bodega los dos serían "malbec".
 */
export function nameCore(rawName, bodega) {
  const tokens = tokensOf(rawName);
  const own = new Set(tokensOf(bodega ?? ""));
  const rest = tokens.filter((t) => !own.has(t));
  // Un número corto o un volumen no identifica; "1831", "1300" o "581" sí.
  const useful = rest.some((t) => !GENERIC.has(t) && !/^(\d{1,2}|[\d.,]+l|\d+[.,]\d+)$/.test(t));
  if (!useful && !rest.length) return ""; // sólo la bodega: no dice qué vino es
  return (useful ? rest : tokens).sort().join(" ");
}

function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1] : null;
}

const PRICE_RATIO_MAX = 1.8;

/** Cada nombre de la chica tiene que pesar en la grande: ≥2 ofertas o ≥25 %. */
function representative(big, small) {
  const total = [...big.cores.values()].reduce((a, b) => a + b, 0);
  return [...small.cores.keys()].every((c) => {
    const n = big.cores.get(c) ?? 0;
    return n >= 2 || n / total >= 0.25;
  });
}

function bottlePrice(g) {
  return median(
    g.offers
      .filter((o) => o.inStock && o.comparable && !o.isCollector && !o.priceSuspect && o.priceArs >= 1000)
      .map((o) => o.priceArs),
  );
}

/** Nivel que declara la mayoría de los nombres: "Gran Famiglia" no es "Famiglia". */
function majorityTiers(g, rawName) {
  const names = g.offers.map((o) => stripAccents(canonicalizeName(rawName(o))).toLowerCase());
  const most = (re) => names.filter((n) => re.test(n)).length * 2 >= names.length;
  return `${most(/\b(gran|grand)\b/)}|${most(/\b(reserva|reserve)\b/)}`;
}

const OTHER_COLOR = /\b(blanco|blanc|white|rosado|rose|rosato|naranjo|espumante|champagne|champana|sparkling|brut|frizzante)\b/;

/**
 * Dos entradas del catálogo que son el mismo vino, una cargada con color y la
 * otra sin ("Amalaya Gran Corte" / "Amalaya Gran Corte tinto"). El catálogo ya
 * las pliega cuando la línea tiene un solo color; si además existe un blanco
 * no se anima, porque la que no dice color podría ser cualquiera de las dos.
 * Acá ya se ven las ofertas: si ninguna nombra otro color, es el tinto.
 */
export function mergeColorTwins(groups, h) {
  const stats = { fusiones: 0, bloqueadas: 0, ejemplos: [] };
  const clusters = new Map();
  for (const [key, g] of groups) {
    const w = g.wine;
    // Con expresión (paraje, edición, nivel) en la clave ya es otra ficha.
    if (!w || key !== w.id) continue;
    const linea = tokensOf(w.linea).sort().join(" ");
    const id = [normalizeBodegaKey(w.bodega), linea, w.varietal ?? "", w.dulzor ?? ""].join("|");
    if (!clusters.has(id)) clusters.set(id, []);
    clusters.get(id).push(key);
  }
  for (const [id, keys] of clusters) {
    const plain = keys.filter((k) => !groups.get(k).wine.color);
    const red = keys.filter((k) => groups.get(k).wine.color === "tinto");
    if (plain.length !== 1 || red.length !== 1) continue;
    const [bigKey, smallKey] = [plain[0], red[0]].sort(
      (x, y) => groups.get(y).offers.length - groups.get(x).offers.length || (x < y ? -1 : 1),
    );
    const big = groups.get(bigKey);
    const small = groups.get(smallKey);
    const names = groups.get(plain[0]).offers.map((o) => stripAccents(h.rawName(o)).toLowerCase());
    const pa = bottlePrice(big);
    const pb = bottlePrice(small);
    const far = pa !== null && pb !== null && Math.max(pa, pb) / Math.min(pa, pb) > PRICE_RATIO_MAX;
    const label = `${id} "${h.canonOf(big)}" (${big.offers.length}, $${pa ?? "?"}) / "${h.canonOf(small)}" (${small.offers.length}, $${pb ?? "?"})`;
    // Una tienda que vende las dos por separado sabe que son dos vinos.
    const stores = new Set(big.offers.map((o) => o.storeSlug));
    if (
      small.offers.some((o) => stores.has(o.storeSlug)) ||
      names.some((n) => OTHER_COLOR.test(n)) ||
      majorityTiers(big, h.rawName) !== majorityTiers(small, h.rawName) ||
      far ||
      !h.pricesCompatible(big, small) ||
      h.gate(h.canonOf(big), h.canonOf(small))
    ) {
      stats.bloqueadas++;
      stats.ejemplos.push(`NO ${label}`);
      continue;
    }
    stats.fusiones++;
    stats.ejemplos.push(`SI ${label}`);
    big.offers.push(...small.offers);
    groups.delete(smallKey);
  }
  return stats;
}

/**
 * @param {Map<string,{wine:object|null, offers:object[]}>} groups  se modifica
 * @param {object} h
 * @param {(o:object)=>string} h.rawName
 * @param {(g:object)=>string|null} h.bodegaOf
 * @param {(g:object)=>string} h.canonOf
 * @param {(a:string,b:string)=>string|null} h.gate
 * @param {(a:object,b:object)=>boolean} h.pricesCompatible
 */
export function mergeSameName(groups, h) {
  const stats = { fusiones: 0, ambiguas: 0, porGate: 0, porPrecio: 0, ejemplos: [] };
  const info = new Map(); // groupKey → { bodega, cores, n }
  const byCore = new Map(); // bodega|núcleo → Set(groupKey)
  for (const [key, g] of groups) {
    const bodega = h.bodegaOf(g);
    if (!bodega) continue;
    const bk = normalizeBodegaKey(bodega);
    const cores = new Map();
    for (const o of g.offers) {
      // Cajas y combos no opinan: su nombre describe el envase.
      if (o.pack && o.pack !== 1) continue;
      const c = nameCore(h.rawName(o), bodega);
      if (c) cores.set(c, (cores.get(c) ?? 0) + 1);
    }
    if (!cores.size) continue;
    info.set(key, { bodega: bk, cores, n: g.offers.length });
    for (const c of cores.keys()) {
      const id = `${bk}|${c}`;
      if (!byCore.has(id)) byCore.set(id, new Set());
      byCore.get(id).add(key);
    }
  }

  // De la más chica a la más grande: "A 750" y "A x 750 cc" van las dos a "A".
  const order = [...info.keys()].sort((a, b) => {
    const wa = groups.get(a).wine ? 1 : 0;
    const wb = groups.get(b).wine ? 1 : 0;
    return info.get(a).n - info.get(b).n || wa - wb || (a < b ? -1 : 1);
  });
  const rank = new Map(order.map((k, i) => [k, i]));

  for (const srcKey of order) {
    const src = info.get(srcKey);
    let candidates = null;
    for (const c of src.cores.keys()) {
      const here = byCore.get(`${src.bodega}|${c}`);
      candidates = candidates === null ? [...here] : candidates.filter((k) => here.has(k));
    }
    let list = candidates.filter((k) => rank.get(k) > rank.get(srcKey) && representative(info.get(k), src));
    if (!list.length) continue;
    // Varias candidatas: vale sólo si todas tienen ese único nombre. Va a la
    // más grande; las otras llegan solas cuando les toca.
    if (list.length > 1) {
      if (!list.every((k) => info.get(k).cores.size === 1)) {
        stats.ambiguas++;
        continue;
      }
      list = [list.sort((a, b) => rank.get(b) - rank.get(a))[0]];
    }
    const dstKey = list[0];
    const dst = groups.get(dstKey);
    const small = groups.get(srcKey);
    const an = h.canonOf(dst);
    const bn = h.canonOf(small);
    if (h.gate(an, bn)) {
      stats.porGate++;
      continue;
    }
    const pa = bottlePrice(dst);
    const pb = bottlePrice(small);
    const far = pa !== null && pb !== null && Math.max(pa, pb) / Math.min(pa, pb) > PRICE_RATIO_MAX;
    if (far || !h.pricesCompatible(dst, small)) {
      stats.porPrecio++;
      continue;
    }
    stats.fusiones++;
    stats.ejemplos.push(
      `"${bn}" (${small.offers.length}, $${pb ?? "?"}) → "${an}" (${dst.offers.length}, $${pa ?? "?"}) [${src.bodega}] ${[...src.cores.keys()].join(" / ")}`,
    );
    dst.offers.push(...small.offers);
    groups.delete(srcKey);
    const into = info.get(dstKey);
    for (const [c, n] of src.cores) into.cores.set(c, (into.cores.get(c) ?? 0) + n);
    for (const c of src.cores.keys()) byCore.get(`${src.bodega}|${c}`).delete(srcKey);
  }
  return stats;
}

/**
 * Las fichas arrastradas (el scrape de hoy no las vio) se publican después de
 * agrupar, así que mergeSameName no las ve: "Don Nicanor Malbec 750", sin
 * precio, quedaba debajo del Don Nicanor de 14 vinotecas. Si una sola ficha
 * viva de la bodega tiene todos sus nombres, la arrastrada pasa a redirigir a
 * ella. Cuando la tienda la vuelva a listar entra a esa ficha como una oferta
 * más, o recupera su página si resulta ser otro vino (la página viva gana).
 *
 * @returns {Map<string,string>} slug arrastrado → slug vivo
 */
export function carriedToLive(carried, live, gate) {
  const coresOf = (g) => {
    const cores = new Map();
    for (const o of g.offers) {
      if (o.pack && o.pack !== 1) continue;
      const c = nameCore(o.name, g.brand);
      if (c) cores.set(c, (cores.get(c) ?? 0) + 1);
    }
    return cores;
  };
  const byCore = new Map();
  for (const g of live) {
    if (!g.brand) continue;
    const entry = { g, cores: coresOf(g) };
    for (const c of entry.cores.keys()) {
      const id = `${normalizeBodegaKey(g.brand)}|${c}`;
      if (!byCore.has(id)) byCore.set(id, []);
      byCore.get(id).push(entry);
    }
  }
  const out = new Map();
  for (const g of carried) {
    if (!g.brand) continue;
    const cores = coresOf(g);
    if (!cores.size) continue;
    const [first] = cores.keys();
    const found = (byCore.get(`${normalizeBodegaKey(g.brand)}|${first}`) ?? []).filter(
      (e) => representative(e, { cores }) && !gate(e.g.canonicalName, g.canonicalName),
    );
    if (found.length === 1) out.set(g.groupSlug, found[0].g.groupSlug);
  }
  return out;
}
