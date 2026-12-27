// Uji statis halaman /dashboard/: elemen wajib ada, JS valid,
// tidak ada sisa cara lama (tempel alamat panel / trycloudflare).
//   node --test tests/dashboard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(root, "dashboard", "index.html"), "utf8");

test("kolom nama pengguna + tombol Buka Dashboard Saya ada", () => {
  assert.match(html, /<label for="username">Nama pengguna Pantau dari Jauh<\/label>/);
  assert.match(html, /<input id="username"[^>]*type="text"/);
  assert.match(html, />Buka Dashboard Saya<\/button>/);
});

test("tidak ada sisa cara lama tempel-alamat", () => {
  assert.doesNotMatch(html, /trycloudflare/i);
  assert.doesNotMatch(html, /id="panel-url"/);
  assert.doesNotMatch(html, /Alamat panel NayoServer kamu/);
});

test("JS halaman valid dan memanggil lookup registry", () => {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1);
  assert.doesNotThrow(() => new Function(scripts[0])); // parse saja, tidak dijalankan
  assert.match(scripts[0], /\/api\/registry\/lookup\?username=/);
  assert.match(scripts[0], /15 \* 60 \* 1000/); // ambang "terakhir terlihat" 15 menit
});

test("penjelasan keamanan + langkah aktivasi ada", () => {
  assert.match(html, /Password kamu tidak pernah ke sini/);
  assert.match(html, /nama pengguna kamu dan alamat panel/);
  assert.match(html, /menu <strong>Pantau dari Jauh<\/strong>/);
  assert.match(html, /id="gate-stale"/);
  assert.match(html, /Tetap Lanjut ke Panel/);
});

test("beranda & halaman NayoServer menyebut Pantau dari Jauh, bukan tempel alamat", () => {
  for (const page of ["index.html", join("nayoserver", "index.html")]) {
    const text = readFileSync(join(root, page), "utf8");
    assert.match(text, /Pantau dari Jauh/, page);
    assert.match(text, /dashboard\//, page);
    assert.doesNotMatch(text, /trycloudflare/i, page);
  }
});
