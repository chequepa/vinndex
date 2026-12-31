/**
 * Qué foto representa a una ficha cuando varias vinotecas tienen una.
 *
 * Antes era la de la primera oferta con foto (la más barata), viniera de
 * donde viniera. Las tiendas con WordPress propio borran archivos, cortan
 * conexiones o rechazan a nuestro servidor; los CDN de plataforma casi
 * nunca, y además achican la foto ellos. Si hay una foto de la misma botella
 * suelta en un CDN, va esa.
 */
const CDN_HOSTS = [
  /\.mitiendanube\.com$/,
  /\.vteximg\.com\.br$/,
  /^cdn\.shopify\.com$/,
  /^lgr\.vinotecaligier\.com$/, // CDN propio de Ligier
];
/** Miniaturas de buscador u otros que sólo sirven si no hay nada más. */
const LAST_RESORT = [/^imgs\.search\.brave\.com$/, /^almacenbeberbien\.com$/];

/** 0 = CDN de plataforma, 1 = servidor propio, 2 = último recurso, null = no sirve. */
export function photoTier(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  if (LAST_RESORT.some((re) => re.test(u.hostname))) return 2;
  return CDN_HOSTS.some((re) => re.test(u.hostname)) ? 0 : 1;
}

/**
 * La botella suelta le gana siempre a la caja o el magnum (una foto de caja
 * no representa la ficha); después manda el origen, y a igualdad el orden en
 * que vienen las ofertas.
 */
export function pickGroupPhoto(offers) {
  let best = null;
  let bestScore = Infinity;
  for (const o of offers) {
    const tier = photoTier(o.imageUrl);
    if (tier === null) continue;
    const score = (o.comparable ? 0 : 10) + tier;
    if (score < bestScore) {
      best = o.imageUrl;
      bestScore = score;
    }
  }
  return best;
}
