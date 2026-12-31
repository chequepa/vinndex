#!/usr/bin/env node
/**
 * Casos de los vinos repetidos por formato del nombre (lib-same-name.mjs).
 * Mitad se juntan, mitad NO: la regla vale por lo que deja separado.
 * Correr: node scripts/test-same-name.mjs
 */
import assert from "node:assert/strict";
import { carriedToLive, mergeColorTwins, mergeSameName, nameCore } from "./lib-same-name.mjs";
import { normalizeShorthand } from "./lib-identity.mjs";
import { sommelierGate } from "./lib-sommelier.mjs";

// ── Núcleo del nombre ──
const same = (a, b, bodega) => assert.equal(nameCore(a, bodega), nameCore(b, bodega), `${a} = ${b}`);
const differ = (a, b, bodega) => assert.notEqual(nameCore(a, bodega), nameCore(b, bodega), `${a} ≠ ${b}`);

same("Don Nicanor Malbec 750", "Don Nicanor Malbec", "Nieto Senetiner");
same("Vino Don Nicanor Malbec x 750 cc", "DON NICANOR MALBEC 2023", "Nieto Senetiner");
same("Lagarde Henry Pure Malbec 750 Ml", "Henry Pure Malbec", "Lagarde");
same("Johnnie Walker Black Label 0.75 lts", "Johnnie Walker Black Label 750ml", "Johnnie Walker");
differ("Alma Malbec", "Alma Cabernet Franc", "X");
differ("Alma Reserva Malbec", "Alma Gran Reserva Malbec", "X");
differ("Alma Malbec 750", "Alma Malbec 1 litro", "X");
differ("Alma Malbec 750", "Alma Malbec Magnum 1500 ml", "X");
differ("Alma Malbec 750", "Alma Malbec 375", "X");
differ("Art Wine 1", "Art Wine 2", "Dada");
differ("Yacochuya Malbec", "San Pedro de Yacochuya Malbec", "San Pedro de Yacochuya");
assert.equal(nameCore("Trumpeter", "Trumpeter"), "", "sólo la bodega no dice qué vino es");
assert.equal(normalizeShorthand("Alma Cabernet-Franc"), "Alma Cabernet Franc");
assert.equal(normalizeShorthand("Cabernet-Malbec"), "Cabernet-Malbec");

// ── Fusiones ──
const h = {
  rawName: (o) => o.name,
  bodegaOf: (g) => g.bodega,
  canonOf: (g) => g.offers[0].name,
  gate: sommelierGate,
  pricesCompatible: () => true,
};
let seq = 0;
const offers = (names, priceArs = 10000, extra = {}) =>
  names.map((name) => ({
    name, priceArs, storeSlug: `t${seq++}`, inStock: true, comparable: true, pack: 1, ...extra,
  }));
/** Cada argumento es una ficha; devuelve cuántas quedan. */
function run(bodega, ...lists) {
  const groups = new Map(lists.map((l, i) => [`g${i}`, { wine: null, bodega, offers: l }]));
  const total = lists.flat().length;
  mergeSameName(groups, h);
  assert.equal([...groups.values()].flatMap((g) => g.offers).length, total, "no se pierde ninguna oferta");
  return groups.size;
}
const BIG = ["Don Nicanor Malbec", "Don Nicanor Malbec", "Nieto Senetiner Don Nicanor Malbec"];

// Se juntan
assert.equal(run("Nieto Senetiner", offers(BIG), offers(["Don Nicanor Malbec 750"])), 1);
assert.equal(
  run("Nieto Senetiner", offers(BIG), offers(["Don Nicanor Malbec 750"]), offers(["Vino Don Nicanor Malbec x 750 cc"])),
  1,
);
assert.equal(run("X", offers(["Alma Malbec"]), offers(["Alma Malbec 750"]), offers(["Alma Malbec 750 ml"])), 1);

// NO se juntan
assert.equal(run("X", offers(BIG), offers(["Don Nicanor Cabernet Franc 750"])), 2, "otro varietal");
assert.equal(run("X", offers(["Alma Malbec", "Alma Malbec"]), offers(["Alma Reserva Malbec"])), 2, "otro nivel");
assert.equal(run("X", offers(["Alma Malbec", "Alma Malbec"]), offers(["Alma Malbec 1 litro"])), 2, "otro tamaño");
assert.equal(
  run("X", offers(["Alma Malbec", "Alma Malbec"], 10000), offers(["Alma Malbec 750"], 25000)),
  2,
  "precio lejano: puede ser otra etiqueta",
);
assert.equal(
  run(
    "Rutini",
    offers(["Trumpeter Doux", "Trumpeter Doux", "Trumpeter Doux", "Trumpeter Doux", "Trumpeter Doux", "Trumpeter"]),
    offers(["Trumpeter 750"]),
  ),
  2,
  "una tienda que abrevió no arrastra a todo lo que se llama así",
);
assert.equal(
  run(
    "X",
    offers(["Alma Blend", "Alma Blend", "Alma Blend Roble"]),
    offers(["Alma Blend", "Alma Blend", "Alma Blend Joven"]),
    offers(["Alma Blend 750"]),
  ),
  3,
  "dos candidatas: no se adivina",
);
assert.equal(
  run("X", offers(["Alma Malbec", "Alma Malbec", "Alma Malbec"]), offers(["Alma Malbec 750", "Alma Malbec Viejas Viñas"])),
  2,
  "la chica tiene un nombre que la grande no conoce",
);
{
  const groups = new Map([
    ["a", { wine: null, bodega: "Uno", offers: offers(["Alma Malbec", "Alma Malbec"]) }],
    ["b", { wine: null, bodega: "Dos", offers: offers(["Alma Malbec 750"]) }],
  ]);
  mergeSameName(groups, h);
  assert.equal(groups.size, 2, "otra bodega");
}

// ── El mismo vino cargado con y sin color ──
function twins(a, b, over = {}) {
  const wine = (id, color, o) => ({ id, bodega: "Amalaya", linea: "Gran Corte", varietal: null, dulzor: null, color, ...o });
  const groups = new Map([
    ["p", { wine: wine("p", null), bodega: "Amalaya", offers: a }],
    ["t", { wine: wine("t", "tinto", over), bodega: "Amalaya", offers: b }],
  ]);
  mergeColorTwins(groups, h);
  return groups.size;
}
const plain = () => offers(["Amalaya Gran Corte", "Amalaya Gran Corte"]);
assert.equal(twins(plain(), offers(["Amalaya Gran Corte Tinto"])), 1);
assert.equal(twins(offers(["Amalaya Gran Corte Blanco", "Amalaya Gran Corte"]), offers(["Amalaya Gran Corte Tinto"])), 2, "hay un blanco");
assert.equal(twins(plain(), offers(["Amalaya Gran Corte Tinto"]), { color: "blanco" }), 2, "la otra es blanca");
assert.equal(twins(plain(), offers(["Amalaya Gran Corte Tinto"]), { linea: "Corte" }), 2, "otra línea");
assert.equal(twins(plain(), offers(["Amalaya Gran Corte Tinto"], 30000)), 2, "precio lejano");
{
  const a = plain();
  const b = offers(["Amalaya Gran Corte Tinto"], 10000, { storeSlug: a[0].storeSlug });
  assert.equal(twins(a, b), 2, "una tienda vende las dos");
}

// ── Fichas arrastradas (sin precio hoy) ──
{
  const page = (groupSlug, names, brand = "Nieto Senetiner") => ({
    groupSlug, brand, canonicalName: names[0], offers: offers(names),
  });
  const live = [page("don-nicanor-malbec", BIG), page("don-nicanor-cf", ["Don Nicanor Cabernet Franc"])];
  const to = (...a) => carriedToLive([page("x", ...a)], live, sommelierGate).get("x");
  assert.equal(to(["Don Nicanor Malbec 750"]), "don-nicanor-malbec");
  assert.equal(to(["Don Nicanor Malbec 1 litro"]), undefined, "otro tamaño");
  assert.equal(to(["Don Nicanor Merlot 750"]), undefined, "otro varietal");
  assert.equal(to(["Don Nicanor Malbec 750"], "Otra"), undefined, "otra bodega");
}

console.log("test-same-name: OK");
