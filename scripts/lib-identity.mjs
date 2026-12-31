/**
 * lib-identity.mjs — fuente ÚNICA de la identidad de marca/etiqueta y de
 * las primitivas de normalización de texto del pipeline de matching.
 *
 * Antes, NAME_PREFIX_TO_BRAND vivía duplicado en build-groups.mjs (176
 * entradas) y remerge-groups.mjs (179) — ya divergían (3 entradas extra
 * en remerge, sin conflictos de valor). Mantenerlos a mano en dos lados
 * era un foco de bugs. Acá queda la UNIÓN (179), importada por ambos
 * scripts y por la capa de merge-only (stage4-token-merge.mjs).
 *
 * Regla para crecer el dict: agregá entradas SOLO cuando confirmaste, vía
 * find-duplicates.mjs, que una etiqueta aparece como N grupos casi
 * idénticos con marcas mal atribuidas. El prefijo debe ser específico
 * (NUNCA "malbec", "reserva", etc.).
 */

export function stripAccents(s) {
  return String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "");
}

/** Decodifica entidades HTML (&amp; &#8220; &#8211; etc) para mostrar limpio. */
const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
export function decodeEntities(s) {
  if (!s || typeof s !== "string") return s;
  return s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

/**
 * Iniciales con puntuación → una sola palabra: "D.V. Catena", "D,V, Catena",
 * "D. V. Catena" y "D.V Catena" → "DV Catena"; "S.V." → "SV"; "J.P." → "JP".
 *
 * Es la fábrica de duplicados más visible del sitio (auditoría 13/09):
 * el mismo DV Catena Malbec-Malbec vivía en 7 fichas separadas SOLO por
 * cómo cada tienda puntúa las iniciales — la "v" suelta sobrevivía como
 * token de línea y la "d" se perdía, así que "d.v. catena" nunca era
 * "dv catena" ni para el prefijo de bodega ni para la relación de líneas.
 *
 * Sólo runs de EXACTAMENTE dos letras. "D.O.C" (tres) se deja como está:
 * el harness exige que "Luigi Bosca Malbec D.O.C" siga siendo el mismo
 * vino que "Luigi Bosca Malbec" (las letras sueltas caen como ruido, y
 * "doc" como token nuevo los partiría).
 */
export function joinInitials(s) {
  return String(s ?? "").replace(
    /(?<![\p{L}\d])(?:\p{L}[.,]\s?)+\p{L}[.,]?(?![\p{L}\d])/gu,
    (run) => {
      const letters = run.replace(/[^\p{L}]/gu, "");
      return letters.length === 2 ? letters : run;
    },
  );
}

/** Elisión romance: "L'Esploratore", "L`Esploratore", "L ’ESPLORATORE",
 * "D'Angelo" → "Esploratore", "Angelo". Sin esto cada tienda que usa un
 * apóstrofo distinto (', `, ´, ’) partía la línea. */
export function stripElision(s) {
  return String(s ?? "").replace(/(?<![\p{L}\d])[lLdD]\s?['´’`‘]\s?(?=\p{L})/gu, "");
}

/** Números romanos (2 a 7 letras, ≤ 89) → arábigos, como token entero:
 * "Antología XXXVIII" y "Antología 38" son la misma edición. Se exigen
 * ≥2 letras para no tocar "V" (inicial) ni "X" (pack). */
// Límites Unicode a mano: el \b de JS es ASCII y partía "Viña" en "Vi"+"ña"
// (→ "6ña"). Un romano sólo cuenta si NO está pegado a otra letra o dígito.
const ROMAN_TOKEN_RE = /(?<![\p{L}\d])[ivxlIVXL]{2,7}(?![\p{L}\d])/gu;
const ROMAN_VALID_RE = /^(?=[ivxl]{2,7}$)(l?x{0,3})(ix|iv|v?i{0,3})$/;
const ROMAN_VAL = { i: 1, v: 5, x: 10, l: 50 };
export function romanToArabic(s) {
  return String(s ?? "").replace(ROMAN_TOKEN_RE, (t) => {
    const low = t.toLowerCase();
    if (!ROMAN_VALID_RE.test(low)) return t;
    let n = 0;
    for (let i = 0; i < low.length; i++) {
      const a = ROMAN_VAL[low[i]];
      const b = ROMAN_VAL[low[i + 1]] ?? 0;
      n += a < b ? -a : a;
    }
    return n >= 2 ? String(n) : t;
  });
}

/**
 * Canonicalización de un nombre de producto ANTES de cualquier extractor.
 * Idempotente. Es el "paso 0" que la auditoría del 13/09 pedía: lo que
 * entra al parser, al catálogo y a los gates ya viene sin la puntuación
 * y el ruido tipográfico que las tiendas meten en el título.
 */
export function canonicalizeName(raw) {
  return normalizeShorthand(romanToArabic(stripElision(joinInitials(decodeEntities(String(raw ?? ""))))))
    // "Cajax4", "Estuchex2": la cantidad pegada al envase. Sin separarla, la
    // edición leía un "4" y el pack no se veía (09/10).
    .replace(/(?<![\p{L}\d])(caja|cajas|estuche|estuches|pack|box|cofre)x(?=\s*\d)/giu, "$1 x");
}

/**
 * Taquigrafía de tienda → forma canónica. Salió de la evaluación con Jev
 * del 17/09/2026: de los pares que un modelo daba como "mismo vino" con
 * ≥0,9 de seguridad pero un gate vetaba, casi todos eran la MISMA etiqueta
 * escrita de otra forma, y el gate lo leía como otro vino:
 *
 *   · "Capítulo Dos" / "Cap 2" / "Cap II"  → edición {2} vs {} (gate edición)
 *   · "Rva", "Res", "Gran R."              → tier {reserva} vs {} (gate tier)
 *   · "Grand Vin" / "Gran Vin"             → tier {gran} vs {}
 *   · "0%" / "sin alcohol"                 → edición {0} vs {}
 *   · "20Y" / "20 Year Old" / "20 años"    → edición {} vs {20}
 *   · "25º", "13,5%" (graduación)          → edición fantasma
 *
 * Criterio: sólo equivalencias que NUNCA cambian el vino. Los números en
 * palabra se convierten únicamente detrás de un marcador de edición
 * ("Capítulo", "Cuartel", "Nº"...), porque sueltos son marca: "Dos Almas",
 * "Tres Esquinas", "Siete Fincas". Idempotente.
 */
const NUM_WORDS = { uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const L = "(?<![\\p{L}\\d])"; // límite izquierdo Unicode
const R = "(?![\\p{L}\\d])";  // límite derecho Unicode
const EDITION_MARK = "(cap[ií]tulo|cap\\.?|cuartel|lote|n[º°]|nro\\.?|n[uú]mero)";
const SHORTHAND_RULES = [
  // graduación alcohólica: "0%" es un producto (sin alcohol); el resto no es identidad
  [new RegExp(`${L}0(?:[.,]0)?\\s*%(?:\\s*(?:alc(?:ohol)?|vol)\\.?)?`, "giu"), " sin alcohol "],
  // "%" siempre es graduación; "º/°" sólo con decimal o con "alc/vol"
  // detrás, porque sueltos son parte de la marca ("Latitud 33°").
  [new RegExp(`${L}\\d{1,2}(?:[.,]\\d)?\\s*%(?:\\s*(?:alc(?:ohol)?|vol)\\.?)?`, "giu"), " "],
  [new RegExp(`${L}\\d{1,2}(?:[.,]\\d\\s*[º°]|\\s*[º°]\\s*(?:alc(?:ohol)?|vol|gl)\\.?)`, "giu"), " "],
  // edad: "20Y", "20 yo", "20 Year Old", "12 yrs" → "20 años"
  [new RegExp(`${L}(\\d{1,2})\\s*(?:y\\.?o\\.?|years?|yrs?|y)(?:\\s+old)?${R}`, "giu"), "$1 años"],
  // marcador de edición + número en palabra: "Capítulo Dos", "Cuartel Uno"
  [new RegExp(`${L}${EDITION_MARK}\\s*(${Object.keys(NUM_WORDS).join("|")})${R}`, "giu"), (_, m, w) => `${m} ${NUM_WORDS[w.toLowerCase()]}`],
  // "Cap 2", "Cap. 2" → "Capitulo 2"
  [new RegExp(`${L}cap\\.?\\s*(\\d{1,2})${R}`, "giu"), "Capitulo $1"],
  // nivel: "Gran R.", "Gran Rva", "Gran Res" → "Gran Reserva"; "Rva"/"Res" → "Reserva"
  [new RegExp(`${L}gran\\s+(?:rva|rsva|resv|res|r)\\.?${R}`, "giu"), "Gran Reserva"],
  [new RegExp(`${L}(?:rva|rsva|resv)\\.?${R}`, "giu"), "Reserva"],
  [new RegExp(`${L}res\\.?(?=\\s+(?:malbec|cabernet|merlot|syrah|chardonnay|blend|bonarda|pinot|tannat|torront[eé]s|sauvignon|petit|tempranillo|rosado|ros[eé])${R})`, "giu"), "Reserva"],
  [new RegExp(`${L}grand${R}`, "giu"), "Gran"],
  // ── Ruido de formato de tienda (auditoría 26/09) ──
  // Código interno de la tienda entre paréntesis: "Don Nicanor Blend
  // (77590)", "Patrimonial Malbec DOC(77315)". El número se leía como
  // edición y abría una ficha aparte. Un año entre paréntesis se queda
  // (es la añada).
  [/\(\s*(?!(?:19|20)\d{2}\s*\))\d{4,6}\s*\)/gu, " "],
  // Unidad pegada a otra cosa: "750mlx1" (el "1" quedaba como edición),
  // "Bot-0.75-lt." (el "0" y el "75" también).
  [/(\d(?:[.,]\d+)?\s*(?:ml|cc|cl|lts|lt|l))x(?=\s*\d)/giu, "$1 x"],
  [/(\d)\s*-\s*(?=(?:ml|cc|cl|lts|lt|l)\b)/giu, "$1 "],
  [new RegExp(`${L}(bot|botella)\\s*-\\s*(?=\\d)`, "giu"), "$1 "],
  // Dulzor escrito con guion: "Extra-Brut", "Brut-Nature" (el gate de
  // dulzor sólo reconocía el espacio y "Cosecha Especial - Extra-Brut"
  // quedaba como Brut, otra ficha).
  [new RegExp(`${L}extra\\s*-\\s*brut${R}`, "giu"), "Extra Brut"],
  [new RegExp(`${L}brut\\s*-\\s*nature${R}`, "giu"), "Brut Nature"],
  // Varietal de dos palabras con guion pegado: "Cabernet-Franc" se leía como
  // Cabernet Sauvignon de una línea "Franc" (31/12).
  [new RegExp(`${L}(cabernet|pinot|petit)-(franc|noir|gris|grigio|verdot)${R}`, "giu"), "$1 $2"],
];
export function normalizeShorthand(s) {
  let out = String(s ?? "");
  for (const [re, rep] of SHORTHAND_RULES) out = out.replace(re, rep);
  return out
    .replace(/(sin alcohol)(?:\s+sin alcohol)+/giu, "$1")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * Prefijo de nombre → bodega canónica. Corre ANTES de cualquier matching.
 * Algunas etiquetas se atribuyen inconsistentemente entre tiendas (una
 * lista "A Lisa Malbec" con brand="A Lisa", otra con brand="Noemia"):
 * forzamos la marca por el prefijo del nombre, que es lo que el comprador
 * ve en la botella y busca.
 *
 * Key = prefijo en minúsculas y sin acentos. Match = "name empieza con
 * `<prefijo> `" o igualdad exacta.
 */
export const NAME_PREFIX_TO_BRAND = {
  "a lisa": "A Lisa",
  "a. lisa": "A Lisa",
  "j alberto": "J. Alberto",
  "j. alberto": "J. Alberto",
  // Etiquetas → bodega MADRE (auditoría 13/09: "DV Catena", "Saint Felicien",
  // "Trumpeter" o "Gran Enemigo" figuraban como bodegas propias en /bodegas y
  // partían el mismo vino según qué tienda nombrara a la madre). La etiqueta
  // queda como token de LÍNEA; la bodega es la real.
  "dv catena": "Catena Zapata",
  "dv adrianna": "Catena Zapata",
  "dv catena adrianna": "Catena Zapata",
  "catena zapata": "Catena Zapata",
  catena: "Catena Zapata",
  "ernesto catena": "Ernesto Catena",
  alamos: "Alamos",
  "saint felicien": "Catena Zapata",
  luca: "Luca",
  "nicolas catena": "Catena Zapata",
  "angelica zapata": "Catena Zapata",
  "angélica zapata": "Catena Zapata",
  adrianna: "Catena Zapata",
  nicasia: "Catena Zapata",
  argentino: "Catena Zapata",
  "alma negra": "Alma Negra",
  padrillos: "Padrillos",
  tikal: "Tikal",
  "el enemigo": "El Enemigo",
  "gran enemigo": "El Enemigo",
  portillo: "Salentein",
  numina: "Salentein",
  primus: "Salentein",
  killka: "Salentein",
  pyros: "Salentein",
  alyda: "Salentein",
  concreto: "Zuccardi",
  emma: "Zuccardi",
  aluvional: "Zuccardi",
  fosil: "Zuccardi",
  "piedra infinita": "Zuccardi",
  "finca piedra infinita": "Zuccardi",
  poligonos: "Zuccardi",
  "polígonos": "Zuccardi",
  "serie a": "Zuccardi",
  "santa julia": "Santa Julia",
  encuentro: "Rutini",
  antologia: "Rutini",
  "antología": "Rutini",
  expresiones: "Rutini",
  trumpeter: "Rutini",
  apartado: "Rutini",
  paradigma: "Luigi Bosca",
  "finca los nobles": "Luigi Bosca",
  "la linda": "La Linda",
  "finca la linda": "La Linda",
  perdriel: "Norton",
  "cosecha especial": "Norton",
  "sexy fish": "Sexy Fish",
  "lote negro": "Lote Negro",
  medalla: "Trapiche",
  broquel: "Trapiche",
  iscay: "Trapiche",
  "costa & pampa": "Trapiche",
  alaris: "Trapiche",
  "la posta": "La Posta",
  "los intocables": "Los Intocables",
  "domaine nico": "Domaine Nico",
  callia: "Callia",
  "baron b": "Baron B",
  "barón b": "Baron B",
  mumm: "Mumm",
  chacabuco: "Chacabuco",
  cruzat: "Cruzat",
  pascual: "Pascual Toso",
  "don david": "El Esteco",
  colome: "Colome",
  "colomé": "Colome",
  garzon: "Garzon",
  "garzón": "Garzon",
  argento: "Argento",
  dada: "Dada",
  privada: "Norton Privada",
  particular: "Bianchi Particular",
  "cheval des andes": "Cheval Des Andes",
  "cheval-des-andes": "Cheval Des Andes",
  malamado: "Malamado",
  felino: "Viña Cobos",
  "casa boher": "Casa Boher",
  amalaya: "Amalaya",
  chandon: "Chandon",
  // Los súper cargan Colón con la bodega en el nombre y el campo `brand`
  // vacío ("Vino tinto Malbec Bonarda Colón 750 ml"), así que sin esta
  // entrada la bodega quedaba sin resolver y CADA vino de la línea caía
  // en una clave `fb|` de fallback — incluido el Frutos Rojos, que es la
  // página #1 de tráfico del sitio. Medido sobre el snapshot del 09/08:
  // 159 ofertas traen el token suelto `colon` y las 159 son la bodega
  // (el match es por límite de palabra, así que "Colonia Las Liebres" no
  // engancha).
  colon: "Colón",
  araucana: "Araucana",
  "perro callejero": "Perro Callejero",
  monteagrelo: "Monteagrelo",
  festivo: "Festivo",
  "terrazas reserva": "Terrazas de los Andes",
  "zuccardi q": "Zuccardi",
  hey: "Hey",
  bramare: "Viña Cobos",
  "el esteco": "El Esteco",
  "achaval ferrer": "Achaval Ferrer",
  quimera: "Achaval Ferrer",
  coquena: "Coquena",
  demencial: "Demencial",
  "conejo verde": "Conejo Verde",
  aperol: "Aperol",
  animal: "Animal",
  "cuchillo de palo": "Cuchillo de Palo",
  catalpa: "Catalpa",
  frizze: "Frizze",
  cafayate: "Etchart",
  aruma: "Aruma",
  "casa de herrero": "Casa de Herrero",
  benmarco: "Benmarco",
  "casillero del diablo": "Casillero del Diablo",
  "mil demonios": "Mil Demonios",
  cocodrilo: "Viña Cobos",
  puramun: "Salentein",
  otronia: "Otronia",
  "familia gascon": "Familia Gascón",
  "familia gascón": "Familia Gascón",
  crios: "Susana Balbo",
  "petite fleur": "Monteviejo",
  hermandad: "Hermandad",
  vallisto: "Vallisto",
  serbal: "Atamisque",
  "latitud 33": "Chandon",
  "la cayetana": "Ver Sacrum",
  teho: "Teho",
  alandes: "Alandes",
  mendel: "Mendel",
  septima: "Séptima",
  "séptima": "Séptima",
  catamarca: "La Riojana",
  "mosquita muerta": "Mosquita Muerta",
  salentein: "Salentein",
  pulenta: "Pulenta Estate",
  otornia: "Otronia",
  "veuve cliquot": "Veuve Clicquot",
  "veuve clicquot": "Veuve Clicquot",
  andillian: "La Coste de los Andes",
  "los cardos": "Doña Paula",
  "almacen de la quebrada": "Almacén de la Quebrada",
  "almacén de la quebrada": "Almacén de la Quebrada",
  "nicola catena": "Catena Zapata",
  "un mundo chiquito": "Un Mundo Chiquito",
  judas: "Sottano",
  patriota: "Tikal",
  exploracion: "Las Perdices",
  "exploración": "Las Perdices",
  "la flor de pulenta": "Pulenta Estate",
  "primeras viñas": "Lagarde",
  "primeras vinas": "Lagarde",
  "lagarde primeras": "Lagarde",
  "cafayate terroir": "Etchart",
  "don nicanor": "Don Nicanor",
  emilia: "Nieto Senetiner",
  cadus: "Cadus",
  "alta vista": "Alta Vista",
  riglos: "Riglos",
  "texto subito": "Texto Subito",
  "casa boher gran": "Casa Boher",
  "casa tano": "Casa Tano",
  "estancia mendoza": "Estancia Mendoza",
  "finca las moras": "Finca Las Moras",
  abremundos: "Abremundos",
  "mendel unus": "Mendel",
  lunta: "Mendel",
  rutini: "Rutini",
  zaha: "Zaha",
  "humberto canale": "Humberto Canale",
  "la poderosa": "La Poderosa",
  "pequeñas producciones": "Escorihuela",
  "pequenas producciones": "Escorihuela",
  "casa ambrosia": "Finca Ambrosía",
  "casa ambrosía": "Finca Ambrosía",
  "sapo de otro pozo": "Mosquita Muerta",
  "chateau subsonico": "Falasco Wines",
  yacochuya: "San Pedro de Yacochuya",
  "cuvelier los andes": "Cuvelier Los Andes",
  sophenia: "Sophenia",
  antigal: "Antigal",
  kriptos: "Kriptos Wines",
  "de mono rojo": "De Moño Rojo",
  "de moño rojo": "De Moño Rojo",
  "zuccardi fosil": "Zuccardi",
  "gaia by mosquita muerta": "Mosquita Muerta",
  "sangre azul": "Sottano",};

// Stopwords de contenido — palabras que NO cargan identidad de vino. OJO:
// "gran" y "reserva" NO están acá a propósito: son discriminadores de tier
// (Gran Enemigo ≠ El Enemigo) que el IDF-matching y los gates necesitan.
export const CONTENT_STOPWORDS = new Set([
  "vino", "vinos", "tinto", "blanco", "rosado", "rose", "rojo", "red",
  "white", "espumante", "champagne", "brut", "dulce", "seco", "de", "del",
  "la", "el", "los", "las", "y", "con", "sin", "un", "una", "x", "ml", "cc",
  "l", "750", "1500", "375", "187", "botella", "bot", "caja", "box", "pack",
  "estuche", "magnum", "media", "half", "bodega", "bodegas", "familia",
  "premium", "cosecha", "wine", "wines", "winery",
  // Abreviaturas de bodega/familia que nunca son identidad ("FLIA.
  // ZUCCARDI SERIE A" partía el grupo de Serie A).
  "flia", "fla", "bod", "fca",
  // Ruido de retail que sobrevivía como "línea" (auditoría 13/09): "caja x
  // 6 unidades" dejaba "unidades", "1.500 lts" dejaba "lts", "estuche x 2
  // botellas" dejaba "botellas", y cada uno abría una ficha aparte.
  "unidades", "unidad", "unid", "und", "botellas", "botellon", "botellones",
  // "lata" es formato (ver parseOffer.lata), no línea: "Santa Julia Tinto Dulce Lata"
  "lata", "latas", "latita", "latitas",
  "lts", "lt", "litro", "litros", "cm3", "cajas", "estuches", "cofre",
  "en", "por", "para", "c", "u", "cl",
  // "Nicasia Vineyard(s) Malbec" = "Nicasia Malbec"; "Viñedo Elena" idem.
  // El viñedo que SÍ distingue vive en parcels.json (Tilcara, Gualtallary…).
  "vineyard", "vineyards", "vinedo", "vinedos",
  // "Viña Cobos Malbec" y "Cobos Malbec" son el mismo vino: "viña" es
  // tratamiento de bodega, no línea (30/09: partía al Cobos en dos).
  "vina", "vinas",
  // "Champaña" (sin la ñ, "champana") y "espumoso" son la categoría, no la
  // línea: "Champaña Alamos Brut Rosé" abría la línea "champana" y quedaba
  // en otra ficha que "Alamos Brut Rosé" (26/09: 5 fichas de catálogo
  // duplicadas y ~30 de fallback). "Sin Atributo" es relleno de VTEX.
  "champana", "champan", "espumoso", "espumosos", "atributo",
]);

/**
 * Tokens de CONTENIDO de un nombre, normalizados para IDF/Jaccard:
 * sin acentos, minúsculas, sin vintage/volumen/packs, sin stopwords,
 * sin números sueltos, len ≥ 2.
 */
export function contentTokens(name) {
  return stripAccents(canonicalizeName(name))
    .toLowerCase()
    // "año 2023" / "añada 2019" / "cosecha 2020": la palabra pegada al
    // vintage se va CON el vintage (sola no — "Año Cero" es una etiqueta).
    .replace(/\b(ano|anada|cosecha)\s+(?=(19\d{2}|20[0-2]\d)\b)/g, " ")
    .replace(/\b(19\d{2}|20[0-2]\d)\b/g, " ")
    // "mini" es formato (la botellita de 187-200 ml, ver volMl), no línea:
    // "Mionetto Prosecco Mini" es Mionetto Prosecco en otro formato. Salvo
    // en las líneas que lo llevan: "Decero Mini Ediciones", "Mini Block".
    .replace(/\bmini\b(?!\s*(?:ed\b|ediciones|block))/g, " ")
    // "caja de madera x6" es envase, no línea ("Madera" sí es una línea de
    // Rutini — por eso se saca la frase entera y no la palabra).
    .replace(/\b(caja|estuche)\s+(?:de\s+)?madera\b/g, " ")
    // "x 1u.", "x 2 bot", "6 unidades": firma de pack, no de línea.
    .replace(/\bx?\s*\d{1,2}\s*(u|un|unid|unidades|bot|botellas)\b/g, " ")
    // Volúmenes con cualquier unidad, con o sin espacio y con decimales:
    // "750 Cc", "1.500 lts", "1,5 L", "300cl", "X750CC".
    .replace(/\bx?\d+(?:[.,]\d+)?\s*(ml|cc|cm3|cm³|l|lt|lts|litros?|cl|c)\b/g, " ")
    .replace(/\bx\s*\d+\b/g, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t && t.length > 1 && !/^\d+$/.test(t) && !CONTENT_STOPWORDS.has(t));
}
