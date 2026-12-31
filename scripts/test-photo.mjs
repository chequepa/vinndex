#!/usr/bin/env node
/**
 * Casos de las fotos: cuál se elige para la ficha (lib-photo.mjs) y por
 * dónde se pide (lib/photo.ts). Correr: node scripts/test-photo.mjs
 */
import assert from "node:assert/strict";
import { cdnPhotoUrl, photoSources } from "../lib/photo.ts";
import { photoTier, pickGroupPhoto } from "./lib-photo.mjs";

const TN = "https://acdn-us.mitiendanube.com/stores/1/2/products/a-1-480-0.webp";
const VTEX = "https://jumboargentina.vteximg.com.br/arquivos/ids/766857/Vino-750.jpg?v=638";
const SHOP = "https://cdn.shopify.com/s/files/1/2/files/a.jpg?v=17";
const WP = "https://galowines.com.ar/wp-content/uploads/2025/11/a.jpeg";
const BLOCKED = "https://almacenbeberbien.com/wp-content/uploads/2020/05/a.jpg";

// Por dónde se pide
assert.equal(cdnPhotoUrl(TN), TN);
assert.equal(
  cdnPhotoUrl(VTEX),
  "https://jumboargentina.vteximg.com.br/arquivos/ids/766857-480-auto/Vino-750.jpg?v=638",
);
assert.equal(cdnPhotoUrl(SHOP), "https://cdn.shopify.com/s/files/1/2/files/a.jpg?v=17&width=480");
assert.equal(cdnPhotoUrl(WP), null);
assert.equal(cdnPhotoUrl("/ligier-logo.jpg"), null);
assert.deepEqual(photoSources(VTEX).map((s) => s.direct), [true, false]);
assert.deepEqual(photoSources(WP), [{ src: WP, direct: false }, { src: WP, direct: true }]);
assert.deepEqual(photoSources(BLOCKED), [{ src: BLOCKED, direct: true }]);
assert.deepEqual(photoSources("/ligier-logo.jpg"), []);
assert.deepEqual(photoSources("http://x.com/a.jpg"), []);

// Cuál se elige
assert.equal(photoTier("/ligier-logo.jpg"), null);
assert.equal(photoTier(null), null);
const o = (imageUrl, comparable = true) => ({ imageUrl, comparable });
assert.equal(pickGroupPhoto([o(BLOCKED), o(WP), o(TN)]), TN);
assert.equal(pickGroupPhoto([o(BLOCKED), o(WP)]), WP);
assert.equal(pickGroupPhoto([o(BLOCKED)]), BLOCKED);
// La caja en un CDN no le gana a la botella suelta de un WordPress.
assert.equal(pickGroupPhoto([o(TN, false), o(WP)]), WP);
assert.equal(pickGroupPhoto([o(null), o("/ligier-logo.jpg")]), null);
// A igualdad de origen, el orden de las ofertas.
assert.equal(pickGroupPhoto([o(SHOP), o(TN)]), SHOP);

console.log("test-photo: OK");
