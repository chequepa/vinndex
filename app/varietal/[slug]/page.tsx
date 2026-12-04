import type { Metadata } from "next";
import { SourcedNote } from "@/components/SourcedNote";
import facetNotesJson from "@/data/facet-notes.json";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { notFound, permanentRedirect } from "next/navigation";
import { findFacetPage, formatArs, bodegaUrl } from "@/lib/snapshot";
import { displayWineName } from "@/lib/displayWineName";
import { WineImage } from "@/components/WineImage";
import Link from "next/link";

type Params = { params: Promise<{ slug: string }> };

// Slugs viejos → vigente. "Cabernet" a secas se unificó con Cabernet
// Sauvignon en lib/snapshot.ts (normalizeVarietals): la faceta ya no
// existe pero la URL seguía indexada, así que redirige 308 en vez de 404.
const VARIETAL_SLUG_REDIRECTS: Record<string, string> = {
  cabernet: "cabernet-sauvignon",
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  const p = findFacetPage("varietal", slug);
  if (!p) return { title: "Varietal no encontrado · Vinndex" };
  // "Malbec precio", "vinos malbec": el título dice qué es (vinos +
  // varietal), el dato (cuántos) y dónde (vinotecas online).
  const nf = new Intl.NumberFormat("es-AR");
  return {
    title: `Vinos ${p.name}: precios de ${nf.format(p.groupCount)} etiquetas en ${p.storeCount} vinotecas | Vinndex`,
    description: `Compará precios de ${nf.format(p.groupCount)} vinos ${p.name} en ${p.storeCount} vinotecas online de Argentina. Los más comparados, del más barato al más caro, actualizados a diario.`,
    alternates: {
      canonical: `https://vinndex.com.ar/varietal/${slug}`,
    },
    openGraph: {
      url: `https://vinndex.com.ar/varietal/${slug}`,
      title: `${p.name} · Vinndex`,
      description: `${p.groupCount} etiquetas de ${p.name} en ${p.storeCount} vinotecas`,
      type: "website",
      locale: "es_AR",
      siteName: "Vinndex",
      images: p.topGroups[0]?.imageUrl ? [{ url: p.topGroups[0].imageUrl }] : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title: `${p.name} · Vinndex`,
      description: `${p.groupCount} etiquetas de ${p.name} en ${p.storeCount} vinotecas online de Argentina.`,
      images: p.topGroups[0]?.imageUrl ? [p.topGroups[0].imageUrl] : undefined,
    },
  };
}

export default async function VarietalPage({ params }: Params) {
  const { slug } = await params;
  const facet = findFacetPage("varietal", slug);
  if (!facet) {
    const dest = VARIETAL_SLUG_REDIRECTS[slug];
    if (dest) permanentRedirect(`/varietal/${dest}`);
    notFound();
  }
  return <FacetLayout facet={facet} kindLabel="varietal" slug={slug} />;
}

function FacetLayout({
  facet,
  kindLabel,
  slug,
}: {
  facet: ReturnType<typeof findFacetPage> extends infer T ? NonNullable<T> : never;
  kindLabel: string;
  slug: string;
}) {
  const multi = facet.topGroups.filter((g) => g.storeCount >= 2);
  const single = facet.topGroups.filter((g) => g.storeCount === 1);
  const breadcrumbJsonLd = {
    "@context": "https://schema.org/",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Inicio", item: "https://vinndex.com.ar" },
      { "@type": "ListItem", position: 2, name: kindLabel === "varietal" ? "Varietal" : "Región", item: "https://vinndex.com.ar/buscar" },
      { "@type": "ListItem", position: 3, name: facet.name, item: `https://vinndex.com.ar/${kindLabel}/${slug}` },
    ],
  };

  // CollectionPage + ItemList · la página representa una colección de
  // vinos del varietal/región. Rich snippets de ItemList con posición
  // y links para queries como "vinos malbec" o "vinos de mendoza".
  // Top 30 para no sobrecargar el JSON-LD. Audit 22/05.
  const itemListJsonLd = {
    "@context": "https://schema.org/",
    "@type": "CollectionPage",
    name: `Vinos ${kindLabel === "varietal" ? "" : "de "}${facet.name}`,
    description: `${facet.groupCount} etiquetas comparadas en ${facet.storeCount} vinotecas online`,
    url: `https://vinndex.com.ar/${kindLabel}/${slug}`,
    mainEntity: {
      "@type": "ItemList",
      numberOfItems: Math.min(multi.length, 30),
      itemListElement: multi.slice(0, 30).map((g, i) => ({
        "@type": "ListItem",
        position: i + 1,
        url: `https://vinndex.com.ar/vino/${g.groupSlug}`,
        name: g.canonicalName,
      })),
    },
  };

  return (
    <div className="bg-white min-h-[100dvh]">
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: JSON.stringify(breadcrumbJsonLd) }}
      />
      <script
        type="application/ld+json"
        // eslint-disable-next-line react/no-danger
        dangerouslySetInnerHTML={{ __html: JSON.stringify(itemListJsonLd) }}
      />
      <SiteHeader />

      <section className="bg-snow border-b border-ink/10">
        <div className="max-w-7xl mx-auto px-4 lg:px-8 py-10">
          <div className="flex items-center gap-2 text-xs text-graphite uppercase tracking-wider mb-4">
            <Link href="/" className="hover:text-ink">
              Inicio
            </Link>
            <span>/</span>
            <span>{kindLabel === "varietal" ? "Varietal" : "Región"}</span>
            <span>/</span>
            <span>{facet.name}</span>
          </div>
          <h1 className="display text-4xl md:text-6xl font-semibold text-ink leading-[1.05]">
            {facet.name}
          </h1>
          <p className="text-graphite text-lg mt-4 max-w-2xl">
            <span className="font-semibold text-ink">{facet.groupCount}</span>{" "}
            etiquetas relevadas en{" "}
            <span className="font-semibold text-ink">{facet.storeCount}</span>{" "}
            vinotecas.
          </p>
          {(() => {
            const n = (facetNotesJson as { notes: Record<string, { texto: string; fuentes: string[] }> }).notes[`varietal:${facet.slug}`];
            return n ? <SourcedNote texto={n.texto} fuentes={n.fuentes} /> : null;
          })()}
          {(() => {
            // Top bodegas con este varietal: cuenta de vinos en topGroups
            // por marca, filtra las que tienen página (≥3 vinos) y top 8.
            // Internal linking /varietal → /bodega para distribuir
            // autoridad y ayudar al crawler.
            const counts = new Map<string, number>();
            for (const g of facet.topGroups) {
              if (!g.brand) continue;
              counts.set(g.brand, (counts.get(g.brand) ?? 0) + 1);
            }
            const top = [...counts.entries()]
              .sort((a, b) => b[1] - a[1])
              .map(([brand]) => ({ brand, href: bodegaUrl(brand) }))
              .filter((b): b is { brand: string; href: string } => b.href !== null)
              .slice(0, 8);
            if (top.length === 0) return null;
            return (
              <div className="mt-5">
                <p className="text-xs uppercase tracking-wider text-graphite mb-2">
                  Top bodegas con {facet.name}
                </p>
                <div className="flex gap-2 flex-wrap">
                  {top.map((b) => (
                    <Link
                      key={b.brand}
                      href={b.href}
                      className="px-3 py-1 rounded-full text-xs font-medium bg-white border border-ink/15 hover:border-cobalt hover:text-cobalt transition-colors"
                    >
                      {b.brand}
                    </Link>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      </section>

      <main id="contenido" className="max-w-7xl mx-auto px-4 lg:px-8 py-10 lg:py-14">
        {multi.length > 0 && (
          <section className="mb-12">
            <h2 className="display text-2xl font-semibold text-ink mb-6">
              Comparables en múltiples vinotecas
            </h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {multi.map((g) => (
                <a
                  key={g.groupSlug}
                  href={`/vino/${g.groupSlug}`}
                  className="postcard p-5 flex gap-4"
                >
                  <div className="relative w-20 h-28 shrink-0 rounded-lg overflow-hidden bg-snow border border-ink/10">
                    <WineImage
                      src={g.imageUrl}
                      name={g.canonicalName}
                      brand={g.brand}
                      fill
                      sizes="80px"
                      className="object-contain"
                    />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="display text-lg font-semibold text-ink leading-tight line-clamp-2 min-h-[2.5em]">
                      {displayWineName(g.canonicalName)}
                    </div>
                    <div className="text-xs text-graphite mt-1 truncate">
                      {g.brand ? g.brand : ""}
                    </div>
                    <div className="text-xs text-graphite mt-1">
                      <span
                        className="inline-block px-2 py-0.5 rounded-full font-semibold tag-green"
                      >
                        {g.storeCount} vinotecas
                      </span>
                    </div>
                    <div className="display text-xl font-semibold text-cobalt mt-2">
                      {formatArs(g.minPrice)}
                    </div>
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}

        {single.length > 0 && (
          <section>
            <h2 className="display text-2xl font-semibold text-ink mb-6">
              Etiquetas sueltas
            </h2>
            <div className="grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
              {single.slice(0, 16).map((g) => (
                <a
                  key={g.groupSlug}
                  href={`/vino/${g.groupSlug}`}
                  className="bg-white rounded-2xl p-4 border border-ink/10 hover:shadow-lg transition-shadow flex flex-col"
                >
                  <div className="relative w-full aspect-[3/4] bg-snow rounded-lg overflow-hidden mb-3 border border-ink/10">
                    <WineImage
                      src={g.imageUrl}
                      name={g.canonicalName}
                      brand={g.brand}
                      fill
                      sizes="(max-width: 640px) 50vw, (max-width: 768px) 33vw, 25vw"
                      className="object-contain"
                    />
                  </div>
                  <div className="display text-sm font-semibold line-clamp-2 min-h-[2.5em] text-ink">
                    {displayWineName(g.canonicalName)}
                  </div>
                  <div className="display text-lg font-semibold text-cobalt mt-2">
                    {formatArs(g.minPrice)}
                  </div>
                </a>
              ))}
            </div>
          </section>
        )}
      </main>

      <SiteFooter />
    </div>
  );
}
