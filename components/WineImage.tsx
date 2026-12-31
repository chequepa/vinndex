"use client";

import Image, { type ImageProps } from "next/image";
import { useState } from "react";
import { photoSources } from "@/lib/photo";
import { BottleFallback } from "./BottleFallback";

type Props = Omit<ImageProps, "src" | "alt" | "onError" | "unoptimized"> & {
  src: string | null | undefined;
  /** Nombre del vino · alt del `<img>` y semilla del fallback. */
  name: string;
  brand?: string | null;
};

/**
 * Foto de botella con fallback. Las imágenes vienen del servidor de cada
 * vinoteca y se caen seguido (producto discontinuado, CDN que rota URLs,
 * tienda que no le contesta a nuestro servidor). `photoSources` dice por
 * dónde pedirla y en qué orden; si ningún camino anda, o no hay URL,
 * mostramos la botella ilustrada de `BottleFallback`, la misma que ya
 * usábamos para los vinos sin foto.
 */
export function WineImage({ src, name, brand, className, ...rest }: Props) {
  const [failed, setFailed] = useState<{ src: string; count: number } | null>(null);
  const attempt = src && failed?.src === src ? failed.count : 0;
  const source = src ? photoSources(src)[attempt] : undefined;
  if (!src || !source) {
    return <BottleFallback name={name} brand={brand} />;
  }
  return (
    <Image
      {...rest}
      // Otra key por intento: next/image recuerda el estado del <img> anterior.
      key={attempt}
      unoptimized={source.direct}
      src={source.src}
      alt={name}
      className={className ?? "object-contain"}
      onError={() => setFailed({ src, count: attempt + 1 })}
    />
  );
}
