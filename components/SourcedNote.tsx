/**
 * Texto editorial con sus fuentes (fichas de bodega, introducciones de
 * varietal y región). Lo escriben scripts/bodega-notes.mjs y
 * scripts/facet-notes.mjs con Claude + búsqueda web; acá sólo se muestra.
 */
function sourceLabel(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function SourcedNote({ texto, fuentes }: { texto: string; fuentes: string[] }) {
  return (
    <div className="mt-6 max-w-2xl">
      <p className="text-ink leading-relaxed">{texto}</p>
      <p className="text-xs text-graphite mt-2">
        Fuentes:{" "}
        {fuentes.map((u, i) => (
          <span key={u}>
            {i > 0 && " · "}
            <a href={u} target="_blank" rel="nofollow noopener noreferrer" className="underline hover:text-ink">
              {sourceLabel(u)}
            </a>
          </span>
        ))}
      </p>
    </div>
  );
}
