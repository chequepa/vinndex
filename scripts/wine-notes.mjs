#!/usr/bin/env node
/**
 * Notas con fuentes para las fichas de vino más comparadas (/vino/[slug])
 * → data/wine-notes.json. Mismo método y salvaguardas que las fichas de
 * bodega (scripts/bodega-notes.mjs): Claude + búsqueda web, se guarda sólo
 * si cita al menos una fuente que la búsqueda devolvió (ficha técnica del
 * productor, prensa, guías).
 *
 * Orden: fichas con más vinotecas primero (las más buscadas). Incremental:
 * las hechas no se rehacen; las que no encontraron datos se reintentan a
 * los 90 días. Clave: groupSlug (si una ficha cambia de slug, su nota deja
 * de mostrarse y se vuelve a escribir).
 *
 * Uso: node scripts/wine-notes.mjs [--max 100] [--usd 10] [--dry]
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ask, validate } from "./bodega-notes.mjs";
// El .ts directo: el workflow corre con Node 22, que le saca los tipos solo.
import { isNonWineGroup } from "../lib/junkSlugs.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_PATH = resolve(ROOT, "data/snapshot.json");
const OUT_PATH = resolve(ROOT, "data/wine-notes.json");
const args = process.argv.slice(2);
const argVal = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const DRY = args.includes("--dry");
const MAX = Number(argVal("--max", process.env.WINE_NOTES_MAX || "100"));
const RUN_USD = Number(argVal("--usd", process.env.WINE_NOTES_RUN_USD || "10"));
const MIN_STORES = Number(process.env.WINE_NOTES_MIN_STORES || "3");
const MISS_RETRY_DAYS = 90;

const SYSTEM = `Sos editor de una guía independiente de vinos argentinos. Escribís una nota breve sobre un vino puntual para lectores que comparan precios entre vinotecas.

Usá la búsqueda web: preferí la ficha técnica del productor, y si no, prensa especializada o guías. Contá lo que digan las fuentes: bodega y línea, cepa o corte, zona de origen, crianza (barrica, tiempo), y cómo describen el vino (estilo, aromas, boca). Si una fuente sugiere maridaje, podés mencionarlo.

Reglas:
- Sólo afirmaciones que estén en las fuentes. Nada de puntajes ni premios.
- Hablá del vino en general, no de una añada puntual, salvo que todas las fuentes coincidan.
- Sin adjetivos de marketing. Español rioplatense neutro, 2 a 4 oraciones, entre 50 y 110 palabras.
- No menciones precios, vinotecas ni este sitio.
- Si no podés identificar ese vino con certeza (nombre ambiguo, bodega distinta) o no hay información confiable, respondé encontrada=false.

Al final respondé SOLO con un objeto JSON (sin texto antes ni después, sin bloque de código):
{"encontrada": true|false, "texto": "...", "provincia": null, "fundacion": null, "fuentes": ["<url leída>", ...]}`;

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

export function wineCandidates(groups, minStores = MIN_STORES) {
  return groups
    .filter((g) => g.groupSlug && g.canonicalName && (g.storeCount ?? 0) >= minStores)
    // Fernet, aperol, whisky: no se ven en el sitio y cada consulta se paga.
    .filter((g) => !isNonWineGroup(g))
    .sort((a, b) => (b.storeCount ?? 0) - (a.storeCount ?? 0) || (b.offerCount ?? 0) - (a.offerCount ?? 0))
    .map((g) => ({
      slug: g.groupSlug,
      name: g.canonicalName,
      brand: g.brand ?? null,
      varietals: g.varietals ?? [],
      region: g.region ?? null,
      type: g.type ?? null,
      offerNames: [...new Set((g.offers ?? []).map((o) => o.name).filter(Boolean))].slice(0, 4),
      stores: g.storeCount ?? 0,
    }));
}

function prompt(c) {
  return `Vino: ${c.name}
Bodega: ${c.brand ?? "desconocida"}${c.varietals.length ? `\nCepa(s): ${c.varietals.join(", ")}` : ""}${c.region ? `\nRegión según nuestro catálogo (puede estar mal): ${c.region}` : ""}${c.type ? `\nTipo: ${c.type}` : ""}
Así lo nombran las vinotecas: ${c.offerNames.join(" · ")}`;
}

async function main() {
  const snapshot = loadJson(SNAPSHOT_PATH, { productGroups: [] });
  const store = loadJson(OUT_PATH, null) ?? {
    _doc: "Notas de vino para /vino/[slug] (clave: groupSlug). Las genera scripts/wine-notes.mjs (Claude + búsqueda web, con fuentes verificadas). Se pueden corregir a mano (no se pisan).",
    notes: {},
    misses: {},
  };
  const now = Date.now();
  const todo = wineCandidates(snapshot.productGroups ?? []).filter((c) => {
    if (store.notes[c.slug]) return false;
    const miss = store.misses[c.slug];
    return !miss || now - Date.parse(miss.at) > MISS_RETRY_DAYS * 86400e3;
  });
  console.log(`Notas de vino — ${todo.length} fichas con ≥${MIN_STORES} vinotecas por hacer · ${Object.keys(store.notes).length} hechas · esta corrida: hasta ${MAX} o $${RUN_USD}`);
  if (DRY) {
    for (const c of todo.slice(0, Math.min(MAX, 15))) console.log(`  ${c.slug} (${c.stores}) ← ${c.name}`);
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("Sin ANTHROPIC_API_KEY: no hay nada que hacer.");
    return;
  }
  let spent = 0, ok = 0, miss = 0, failed = 0;
  for (const c of todo.slice(0, MAX)) {
    if (spent >= RUN_USD) {
      console.log(`  tope de la corrida ($${RUN_USD}) alcanzado`);
      break;
    }
    try {
      const r = await ask(c, SYSTEM, prompt(c));
      spent += r.cost;
      const v = r.error ? { ok: false, reason: r.error } : validate(r.answer, r.seenUrls);
      if (v.ok) {
        store.notes[c.slug] = { name: c.name, texto: v.note.texto, fuentes: v.note.fuentes, at: new Date().toISOString() };
        ok++;
        console.log(`  ✓ ${c.slug} · ${v.note.fuentes.length} fuentes · $${r.cost.toFixed(3)}`);
      } else {
        store.misses[c.slug] = { reason: v.reason, at: new Date().toISOString() };
        miss++;
        console.log(`  · ${c.slug}: ${v.reason} · $${r.cost.toFixed(3)}`);
      }
    } catch (err) {
      failed++;
      console.log(`  ✗ ${c.slug}: ${String(err.message).slice(0, 160)}`);
      if (/401|403|authentication|permission/i.test(String(err.message))) break;
      if (failed >= 5 && ok === 0) break;
    }
    writeFileSync(OUT_PATH, JSON.stringify(store, null, 1) + "\n");
  }
  writeFileSync(OUT_PATH, JSON.stringify(store, null, 1) + "\n");
  console.log(`Listo: ${ok} notas nuevas · ${miss} sin datos confiables · ${failed} errores · gasto estimado $${spent.toFixed(2)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
