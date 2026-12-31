import type { MetadataRoute } from "next";

/**
 * Rastreadores de herramientas de SEO y buscadores sin público acá. Leen
 * todo el sitio menos /buscar: cada combinación de filtros es una URL más
 * (ya van con noindex) y del 28 al 30/12 se llevaron la mitad de los bytes
 * de esa página, 1,4 GB sólo SE Ranking. Google, Bing y los asistentes de
 * IA no están en la lista y siguen igual.
 */
const NO_SEARCH_PAGES = [
  "SERankingBacklinksBot",
  "MJ12bot",
  "DotBot",
  "AhrefsBot",
  "SemrushBot",
  "Baiduspider",
  "Bytespider",
  "PetalBot",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        // La API pública v1 y las bajas de precio quedan ABIERTAS a los
        // bots: los asistentes de IA (ChatGPT, Perplexity, Claude) citan
        // fuentes que pueden leer, y /llms.txt les explica cómo usarla.
        // El resto de /api (scrape, pageview, contact, groups) y /admin
        // siguen cerrados.
        allow: ["/", "/api/v1/", "/api/price-drops"],
        disallow: ["/api/", "/admin/"],
      },
      {
        // Un bot con grupo propio ignora el de "*": se repite completo.
        userAgent: NO_SEARCH_PAGES,
        allow: ["/", "/api/v1/", "/api/price-drops"],
        disallow: ["/api/", "/admin/", "/buscar"],
      },
    ],
    sitemap: "https://vinndex.com.ar/sitemap.xml",
    host: "https://vinndex.com.ar",
  };
}
