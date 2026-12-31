/**
 * De dónde se baja la foto de un vino.
 *
 * Las fotos viven en el servidor de cada vinoteca. Hay dos caminos: pedirla
 * directo (el navegador al CDN de la tienda) o pasarla por el optimizador de
 * Next, que la baja, la achica con sharp y la reenvía desde Railway (RAM, CPU
 * y egress). Funciones puras, sin red: ver scripts/test-photo.mjs.
 */

/** Lado mayor de la foto que se pide directo a un CDN. */
const CDN_SIZE = 480;

/**
 * Tiendas que rechazan (403) los pedidos del servidor: pasar por el
 * optimizador falla siempre. Medido en los logs del 28 al 30/12: 456 de 500
 * fotos rechazadas eran de Almacén Beberbien.
 */
const SERVER_BLOCKED_HOSTS = new Set(["almacenbeberbien.com"]);

/**
 * URL para pedir la foto directo, ya achicada por el CDN de la plataforma, o
 * null si la tienda no tiene CDN que achique (ahí conviene el optimizador:
 * el original puede pesar varios MB).
 */
export function cdnPhotoUrl(src: string): string | null {
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const { hostname, pathname } = url;

  // Tiendanube (~73% del catálogo): el scraper ya guarda la versión de 480 px.
  if (hostname.endsWith(".mitiendanube.com")) {
    return /-480-0\.\w+$/.test(pathname) ? src : null;
  }
  // VTEX (supermercados): /arquivos/ids/766857/x.jpg → /ids/766857-480-auto/x.jpg
  if (hostname.endsWith(".vteximg.com.br")) {
    const resized = pathname.replace(
      /^(\/arquivos\/ids\/\d+)(?=\/)/,
      `$1-${CDN_SIZE}-auto`,
    );
    if (resized === pathname) return null;
    url.pathname = resized;
    return url.toString();
  }
  if (hostname === "cdn.shopify.com") {
    url.searchParams.set("width", String(CDN_SIZE));
    return url.toString();
  }
  return null;
}

export type PhotoSource = { src: string; direct: boolean };

/**
 * Intentos en orden para mostrar una foto. Si uno falla se pasa al
 * siguiente y recién después se dibuja la botella ilustrada: que el servidor
 * no llegue a una tienda no quiere decir que el visitante no llegue.
 */
export function photoSources(src: string): PhotoSource[] {
  const optimized: PhotoSource = { src, direct: false };
  const cdn = cdnPhotoUrl(src);
  if (cdn) return [{ src: cdn, direct: true }, optimized];
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return [];
  }
  if (url.protocol !== "https:") return [];
  const direct: PhotoSource = { src, direct: true };
  return SERVER_BLOCKED_HOSTS.has(url.hostname) ? [direct] : [optimized, direct];
}
