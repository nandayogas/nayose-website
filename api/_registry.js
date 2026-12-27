"use strict";
/*
 * Registry "Pantau dari Jauh" NayoServer — logika bersama untuk
 * api/registry/{register,update,unregister,lookup}.js (Vercel serverless).
 *
 * Pusat HANYA menyimpan: username -> panelUrl terakhir + SHA-256 hash dari
 * deviceSecret + lastSeen. Password admin lokal TIDAK PERNAH sampai ke sini;
 * login terjadi di panel HP pengguna sendiri.
 *
 * Penyimpanan:
 *  - Produksi: Supabase (env SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY),
 *    tabel `nayoserver_registry` lewat REST/PostgREST. Lihat
 *    supabase-registry.sql di root website.
 *  - Tanpa env itu: store memori proses. HANYA untuk uji lokal — di Vercel
 *    tiap instance serverless punya memori sendiri dan data hilang saat
 *    instance mati. PRODUKSI WAJIB SUPABASE.
 *
 * CORS sengaja tidak dibuka: halaman /dashboard/ same-origin dan aplikasi
 * Android memanggil API secara native (bukan dari browser), jadi tidak ada
 * kebutuhan cross-origin. Tanpa header CORS, situs lain tidak bisa membaca
 * respons endpoint ini dari browser pengunjungnya.
 */
const crypto = require("node:crypto");
const net = require("node:net");

const USERNAME_RE = /^[a-z0-9][a-z0-9_-]{2,29}$/;
const MAX_BODY_BYTES = 4096;
const MAX_SECRET_LEN = 512;
const MAX_PANEL_URL_LEN = 2048;

// Rate-limit dasar per IP, jendela tetap 60 detik. Lookup lebih ketat
// karena itu endpoint publik tanpa secret (anti-enumerasi nama pengguna).
// Catatan jujur: di serverless hitungan ini per-instance (best effort),
// bukan batas global. Cukup sebagai rem dasar; batas keras butuh store
// bersama (mis. tabel/Redis) dan sengaja tidak dibuat sekarang.
const DEFAULT_RATE_LIMITS = {
  lookup: { limit: 30, windowMs: 60_000 },
  write: { limit: 60, windowMs: 60_000 },
};

/* ---------------- validasi ---------------- */

function isValidUsername(username) {
  return typeof username === "string" && USERNAME_RE.test(username);
}

// panelUrl hanya boleh https origin murni: tanpa path (selain "/"),
// query, fragment, kredensial, IP, atau localhost. Mengembalikan origin
// ternormalisasi (tanpa slash akhir) atau null bila tidak valid.
function normalizePanelUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PANEL_URL_LEN) {
    return null;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return null;
  }
  if (net.isIP(host)) return null; // IPv4 maupun IPv6
  if (!host.includes(".")) return null; // nama intranet satu label
  if (host.endsWith(".")) return null;
  return url.origin;
}

function isValidSecret(secret) {
  return typeof secret === "string" && secret.length >= 32 && secret.length <= MAX_SECRET_LEN;
}

function hashSecret(secret) {
  return crypto.createHash("sha256").update(secret, "utf8").digest("hex");
}

// Perbandingan hash timing-safe. Panjang tak sama -> false (hash SHA-256
// hex selalu 64 karakter, jadi ini hanya untuk data rusak).
function secretMatches(secret, storedHash) {
  if (typeof storedHash !== "string") return false;
  const a = Buffer.from(hashSecret(secret), "utf8");
  const b = Buffer.from(storedHash, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/* ---------------- store memori (uji lokal saja) ---------------- */

function createMemoryStore() {
  const rows = new Map();
  return {
    kind: "memory",
    async get(username) {
      const row = rows.get(username);
      return row ? { ...row } : null;
    },
    async insert(record) {
      if (rows.has(record.username)) return false;
      rows.set(record.username, { ...record });
      return true;
    },
    async update(username, panelUrl, lastSeen) {
      const row = rows.get(username);
      if (!row) return false;
      row.panelUrl = panelUrl;
      row.lastSeen = lastSeen;
      return true;
    },
    async remove(username) {
      return rows.delete(username);
    },
  };
}

/* ---------------- store Supabase (produksi) ---------------- */

function createSupabaseStore({ url, serviceRoleKey, fetchImpl }) {
  const base = url.replace(/\/+$/, "");
  const doFetch = fetchImpl || globalThis.fetch;
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
    "Content-Type": "application/json",
  };
  const table = `${base}/rest/v1/nayoserver_registry`;

  async function request(path, options) {
    const res = await doFetch(path, { ...options, headers: { ...headers, ...(options.headers || {}) } });
    return res;
  }

  return {
    kind: "supabase",
    async get(username) {
      const q = `?username=eq.${encodeURIComponent(username)}&select=username,panel_url,secret_hash,last_seen,created_at&limit=1`;
      const res = await request(table + q, { method: "GET" });
      if (!res.ok) throw new Error(`supabase get ${res.status}`);
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length === 0) return null;
      const r = rows[0];
      return {
        username: r.username,
        panelUrl: r.panel_url,
        secretHash: r.secret_hash,
        lastSeen: r.last_seen,
        createdAt: r.created_at,
      };
    },
    async insert(record) {
      const res = await request(table, {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          username: record.username,
          panel_url: record.panelUrl,
          secret_hash: record.secretHash,
          last_seen: record.lastSeen,
          created_at: record.createdAt,
        }),
      });
      if (res.status === 409) return false; // PK username sudah ada
      if (!res.ok) throw new Error(`supabase insert ${res.status}`);
      return true;
    },
    async update(username, panelUrl, lastSeen) {
      const res = await request(`${table}?username=eq.${encodeURIComponent(username)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ panel_url: panelUrl, last_seen: lastSeen }),
      });
      if (!res.ok) throw new Error(`supabase update ${res.status}`);
      return true;
    },
    async remove(username) {
      const res = await request(`${table}?username=eq.${encodeURIComponent(username)}`, {
        method: "DELETE",
        headers: { Prefer: "return=minimal" },
      });
      if (!res.ok) throw new Error(`supabase delete ${res.status}`);
      return true;
    },
  };
}

// Store default dari env. Singleton di globalThis supaya instance serverless
// yang hangat memakai store (dan hitungan rate-limit) yang sama.
function defaultStore() {
  if (globalThis.__nayoserverRegistryStore) return globalThis.__nayoserverRegistryStore;
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  let store;
  if (url && key) {
    store = createSupabaseStore({ url, serviceRoleKey: key });
  } else {
    console.warn(
      "[registry] SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY tidak ada — memakai store MEMORI. " +
        "Ini hanya untuk uji lokal; produksi wajib Supabase (lihat PANDUAN-ONLINE.md)."
    );
    store = createMemoryStore();
  }
  globalThis.__nayoserverRegistryStore = store;
  return store;
}

/* ---------------- rate limit ---------------- */

function createRateLimiter(limits) {
  const buckets = new Map(); // `${bucket}:${ip}` -> {count, resetAt}
  return function allow(bucket, ip, nowMs) {
    const cfg = limits[bucket];
    const key = `${bucket}:${ip}`;
    let entry = buckets.get(key);
    if (!entry || nowMs >= entry.resetAt) {
      entry = { count: 0, resetAt: nowMs + cfg.windowMs };
      buckets.set(key, entry);
      // Bersihkan sesekali supaya Map tidak tumbuh tanpa batas.
      if (buckets.size > 10000) {
        for (const [k, v] of buckets) if (nowMs >= v.resetAt) buckets.delete(k);
      }
    }
    entry.count += 1;
    if (entry.count > cfg.limit) {
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000)) };
    }
    return { ok: true };
  };
}

function clientIp(req) {
  const xff = req.headers && req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) return xff.split(",")[0].trim();
  const real = req.headers && req.headers["x-real-ip"];
  if (typeof real === "string" && real.trim()) return real.trim();
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

/* ---------------- HTTP helpers ---------------- */

function sendJson(res, status, body, extraHeaders) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

// Baca body JSON dengan batas ukuran. Vercel biasanya sudah mem-parse body
// JSON ke req.body; jalur stream untuk runtime lain/uji.
async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
      if (Buffer.byteLength(JSON.stringify(req.body), "utf8") > MAX_BODY_BYTES) {
        return { error: "body_too_large" };
      }
      return { value: req.body };
    }
    const text = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body);
    if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return { error: "body_too_large" };
    try {
      return { value: JSON.parse(text) };
    } catch {
      return { error: "invalid_json" };
    }
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return { error: "body_too_large" };
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return { value: {} };
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: "invalid_json" };
  }
}

/* ---------------- handler ---------------- */

function createHandlers(options = {}) {
  const store = options.store || defaultStore();
  const now = options.now || (() => new Date());
  const allow = createRateLimiter(options.rateLimits || DEFAULT_RATE_LIMITS);

  function checkRate(req, res, bucket) {
    const verdict = allow(bucket, clientIp(req), now().getTime());
    if (!verdict.ok) {
      sendJson(res, 429, { error: "rate_limited" }, { "Retry-After": String(verdict.retryAfterSec) });
      return false;
    }
    return true;
  }

  // Validasi bersama register/update. Mengembalikan {username, panelUrl, deviceSecret}
  // atau mengirim 400 dan mengembalikan null.
  async function readRegistration(req, res) {
    const body = await readJsonBody(req);
    if (body.error === "body_too_large") {
      sendJson(res, 413, { error: "body_too_large" });
      return null;
    }
    if (body.error || !body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
      sendJson(res, 400, { error: "invalid_json" });
      return null;
    }
    const { username, panelUrl, deviceSecret } = body.value;
    if (!isValidUsername(username)) {
      sendJson(res, 400, { error: "invalid_username" });
      return null;
    }
    const origin = normalizePanelUrl(panelUrl);
    if (!origin) {
      sendJson(res, 400, { error: "invalid_panel_url" });
      return null;
    }
    if (!isValidSecret(deviceSecret)) {
      sendJson(res, 400, { error: "invalid_secret" });
      return null;
    }
    return { username, panelUrl: origin, deviceSecret };
  }

  async function register(req, res) {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
    if (!checkRate(req, res, "write")) return;
    const input = await readRegistration(req, res);
    if (!input) return;
    const ts = now().toISOString();
    const inserted = await store.insert({
      username: input.username,
      panelUrl: input.panelUrl,
      secretHash: hashSecret(input.deviceSecret),
      lastSeen: ts,
      createdAt: ts,
    });
    if (!inserted) return sendJson(res, 409, { error: "username_taken" });
    return sendJson(res, 201, { ok: true, username: input.username, lastSeen: ts });
  }

  async function update(req, res) {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
    if (!checkRate(req, res, "write")) return;
    const input = await readRegistration(req, res);
    if (!input) return;
    const row = await store.get(input.username);
    if (!row) return sendJson(res, 404, { error: "not_found" });
    if (!secretMatches(input.deviceSecret, row.secretHash)) {
      return sendJson(res, 403, { error: "not_owner" });
    }
    const ts = now().toISOString();
    await store.update(input.username, input.panelUrl, ts);
    return sendJson(res, 200, { ok: true, lastSeen: ts });
  }

  async function unregister(req, res) {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "POST" });
    if (!checkRate(req, res, "write")) return;
    const body = await readJsonBody(req);
    if (body.error === "body_too_large") return sendJson(res, 413, { error: "body_too_large" });
    if (body.error || !body.value || typeof body.value !== "object" || Array.isArray(body.value)) {
      return sendJson(res, 400, { error: "invalid_json" });
    }
    const { username, deviceSecret } = body.value;
    if (!isValidUsername(username)) return sendJson(res, 400, { error: "invalid_username" });
    if (!isValidSecret(deviceSecret)) return sendJson(res, 400, { error: "invalid_secret" });
    const row = await store.get(username);
    if (!row) return sendJson(res, 404, { error: "not_found" });
    if (!secretMatches(deviceSecret, row.secretHash)) {
      return sendJson(res, 403, { error: "not_owner" });
    }
    await store.remove(username);
    return sendJson(res, 200, { ok: true });
  }

  async function lookup(req, res) {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET" });
    if (!checkRate(req, res, "lookup")) return;
    let username = null;
    try {
      username = new URL(req.url || "", "http://registry.local").searchParams.get("username");
    } catch {
      username = null;
    }
    // Generik anti-enumerasi: format salah dan tidak terdaftar sama-sama
    // 404 {error:"not_found"}, tidak membedakan sebabnya.
    if (!isValidUsername(username)) return sendJson(res, 404, { error: "not_found" });
    const row = await store.get(username);
    if (!row) return sendJson(res, 404, { error: "not_found" });
    return sendJson(res, 200, { ok: true, panelUrl: row.panelUrl, lastSeen: row.lastSeen });
  }

  // Bungkus supaya error store (mis. Supabase down) jadi 500 generik,
  // tanpa membocorkan detail/secret ke klien.
  function wrap(fn) {
    return async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        console.error("[registry] error:", err && err.message ? err.message : err);
        if (!res.writableEnded) sendJson(res, 500, { error: "server_error" });
      }
    };
  }

  return {
    register: wrap(register),
    update: wrap(update),
    unregister: wrap(unregister),
    lookup: wrap(lookup),
  };
}

let sharedHandlers = null;
function handlers() {
  if (!sharedHandlers) sharedHandlers = createHandlers();
  return sharedHandlers;
}

module.exports = {
  createHandlers,
  createMemoryStore,
  createSupabaseStore,
  createRateLimiter,
  isValidUsername,
  normalizePanelUrl,
  isValidSecret,
  hashSecret,
  secretMatches,
  handlers,
  DEFAULT_RATE_LIMITS,
  MAX_BODY_BYTES,
};
