#!/usr/bin/env node
/**
 * Introducciones con fuentes para /varietal/[slug] y /region/[slug]
 * → data/facet-notes.json. Mismo método y salvaguardas que las fichas de
 * bodega (scripts/bodega-notes.mjs): Claude + búsqueda web, se guarda sólo
 * si cita al menos una fuente que la búsqueda devolvió.
 *
 * Son ~30 páginas y de las más buscadas ("malbec precios", "vinos de
 * salta"). Incremental: las hechas no se rehacen.
 *
 * Uso: node scripts/facet-notes.mjs [--usd 5] [--dry]
 */

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { ask, validate } from "./bodega-notes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAPSHOT_PATH = resolve(ROOT, "data/snapshot.json");
const OUT_PATH = resolve(ROOT, "data/facet-notes.json");
const args = process.argv.slice(2);
const DRY = args.includes("--dry");
const i = args.indexOf("--usd");
const RUN_USD = Number(i >= 0 ? args[i + 1] : process.env.FACET_NOTES_RUN_USD || "5");
const MISS_RETRY_DAYS = 30;

// Mismas reglas que varietalPages() / regionPages() en lib/snapshot.ts.
export function facetSlug(s) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function facetCandidates(groups) {
  const vars = new Map();
  const regs = new Map();
  for (const g of groups) {
    for (const v of g.varietals ?? []) vars.set(v, (vars.get(v) ?? 0) + 1);
    if (g.region) regs.set(g.region, (regs.get(g.region) ?? 0) + 1);
  }
  const out = [];
  for (const [name, n] of vars) if (n >= 10) out.push({ kind: "varietal", name, slug: facetSlug(name), groups: n });
  for (const [name, n] of regs) if (n >= 5) out.push({ kind: "region", name, slug: facetSlug(name), groups: n });
  return out.sort((a, b) => b.groups - a.groups);
}

const COMMON = `Usá la búsqueda web y escribí SÓLO con información de las fuentes que leíste (preferí organismos como INV o Wines of Argentina, prensa especializada y guías reconocidas). Nada de puntajes, precios, vinotecas ni este sitio. Sin adjetivos de marketing. Español rioplatense neutro, 3 a 5 oraciones, entre 60 y 130 palabras.

Al final respondé SOLO con un objeto JSON (sin texto antes ni después, sin bloque de código):
{"encontrada": true|false, "texto": "...", "provincia": null, "fundacion": null, "fuentes": ["<url leída>", ...]}`;

const SYSTEM_VARIETAL = `Sos editor de una guía independiente de vinos argentinos. Escribís la introducción de la página de una cepa para lectores que comparan precios de vinos en Argentina: qué es la variedad, dónde se cultiva en el país y con qué estilo de vino se la asocia allí. ${COMMON}`;

const SYSTEM_REGION = `Sos editor de una guía independiente de vinos argentinos. Escribís la introducción de la página de una región vitivinícola argentina para lectores que comparan precios: dónde queda, qué la caracteriza (altura, clima, suelos si las fuentes lo dicen) y qué cepas o estilos son típicos. Si la región no es argentina, igual describila brevemente. ${COMMON}`;

function loadJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}

async function main() {
  const snapshot = loadJson(SNAPSHOT_PATH, { productGroups: [] });
  const store = loadJson(OUT_PATH, null) ?? {
    _doc: "Introducciones para /varietal/[slug] y /region/[slug]. Las genera scripts/facet-notes.mjs (Claude + búsqueda web, con fuentes verificadas). Clave: \"varietal:<slug>\" o \"region:<slug>\". Se pueden corregir a mano (no se pisan).",
    notes: {},
    misses: {},
  };
  const now = Date.now();
  const todo = facetCandidates(snapshot.productGroups ?? []).filter((c) => {
    const key = `${c.kind}:${c.slug}`;
    if (store.notes[key]) return false;
    const miss = store.misses[key];
    return !miss || now - Date.parse(miss.at) > MISS_RETRY_DAYS * 86400e3;
  });
  console.log(`Introducciones de varietal/región — ${todo.length} por hacer · tope $${RUN_USD}`);
  if (DRY) {
    for (const c of todo) console.log(`  ${c.kind}:${c.slug} (${c.groups}) ← ${c.name}`);
    return;
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.log("Sin ANTHROPIC_API_KEY: no hay nada que hacer.");
    return;
  }
  let spent = 0, ok = 0;
  for (const c of todo) {
    if (spent >= RUN_USD) break;
    const key = `${c.kind}:${c.slug}`;
    const system = c.kind === "varietal" ? SYSTEM_VARIETAL : SYSTEM_REGION;
    const prompt = c.kind === "varietal" ? `Cepa: ${c.name}` : `Región: ${c.name}`;
    try {
      const r = await ask(c, system, prompt);
      spent += r.cost;
      const v = r.error ? { ok: false, reason: r.error } : validate(r.answer, r.seenUrls);
      if (v.ok) {
        store.notes[key] = { name: c.name, texto: v.note.texto, fuentes: v.note.fuentes, at: new Date().toISOString() };
        ok++;
        console.log(`  ✓ ${key} · ${v.note.fuentes.length} fuentes · $${r.cost.toFixed(3)}`);
      } else {
        store.misses[key] = { reason: v.reason, at: new Date().toISOString() };
        console.log(`  · ${key}: ${v.reason} · $${r.cost.toFixed(3)}`);
      }
    } catch (err) {
      console.log(`  ✗ ${key}: ${String(err.message).slice(0, 160)}`);
      if (/401|403|authentication|permission/i.test(String(err.message))) break;
    }
    writeFileSync(OUT_PATH, JSON.stringify(store, null, 1) + "\n");
  }
  writeFileSync(OUT_PATH, JSON.stringify(store, null, 1) + "\n");
  console.log(`Listo: ${ok} nuevas · gasto estimado $${spent.toFixed(2)}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
