// Uji registry Pantau dari Jauh — tanpa kredensial, store memori,
// handler dipanggil langsung. Jalankan dari root website:
//   node --test tests/registry.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  createHandlers,
  createMemoryStore,
  isValidUsername,
  normalizePanelUrl,
  hashSecret,
} = require("../api/_registry.js");

const SECRET_A = "a".repeat(48); // bukti perangkat pemilik
const SECRET_B = "b".repeat(48); // bukti perangkat orang lain
const PANEL_1 = "https://abc-def.trycloudflare.com";
const PANEL_2 = "https://xyz-123.trycloudflare.com";

function mockReq({ method = "POST", url = "/api/registry/register", body, ip = "203.0.113.7" } = {}) {
  return {
    method,
    url,
    body,
    headers: { "x-forwarded-for": ip },
    socket: { remoteAddress: ip },
  };
}

function mockRes() {
  return {
    statusCode: null,
    headers: {},
    body: null,
    writableEnded: false,
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v;
    },
    end(text) {
      this.body = text ? JSON.parse(text) : null;
      this.writableEnded = true;
    },
  };
}

async function call(handler, reqOpts) {
  const res = mockRes();
  await handler(mockReq(reqOpts), res);
  return res;
}

function freshHandlers(extra = {}) {
  const store = createMemoryStore();
  return { store, h: createHandlers({ store, ...extra }) };
}

test("register unik -> 201, lookup ketemu -> panelUrl + lastSeen", async () => {
  const { h } = freshHandlers();
  const reg = await call(h.register, {
    body: { username: "boss_nanda", panelUrl: PANEL_1, deviceSecret: SECRET_A },
  });
  assert.equal(reg.statusCode, 201);
  assert.equal(reg.body.ok, true);
  assert.equal(reg.body.username, "boss_nanda");
  assert.ok(reg.body.lastSeen);

  const look = await call(h.lookup, {
    method: "GET",
    url: "/api/registry/lookup?username=boss_nanda",
  });
  assert.equal(look.statusCode, 200);
  assert.equal(look.body.ok, true);
  assert.equal(look.body.panelUrl, PANEL_1);
  assert.equal(look.body.lastSeen, reg.body.lastSeen);
  // Header keamanan + no-store terpasang.
  assert.equal(look.headers["cache-control"], "no-store");
  assert.equal(look.headers["x-content-type-options"], "nosniff");
});

test("nama sama didaftarkan lagi -> 409 username_taken (secret siapa pun)", async () => {
  const { h } = freshHandlers();
  await call(h.register, { body: { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A } });
  const againOther = await call(h.register, {
    body: { username: "boss", panelUrl: PANEL_2, deviceSecret: SECRET_B },
  });
  assert.equal(againOther.statusCode, 409);
  assert.deepEqual(againOther.body, { error: "username_taken" });
  const againOwner = await call(h.register, {
    body: { username: "boss", panelUrl: PANEL_2, deviceSecret: SECRET_A },
  });
  assert.equal(againOwner.statusCode, 409);
});

test("update oleh perangkat lain -> 403 not_owner, alamat tidak berubah", async () => {
  const { h } = freshHandlers();
  await call(h.register, { body: { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A } });
  const upd = await call(h.update, {
    url: "/api/registry/update",
    body: { username: "boss", panelUrl: PANEL_2, deviceSecret: SECRET_B },
  });
  assert.equal(upd.statusCode, 403);
  assert.deepEqual(upd.body, { error: "not_owner" });
  const look = await call(h.lookup, { method: "GET", url: "/api/registry/lookup?username=boss" });
  assert.equal(look.body.panelUrl, PANEL_1);
});

test("update pemilik saat alamat berubah -> 200, lookup alamat baru", async () => {
  const { h } = freshHandlers();
  await call(h.register, { body: { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A } });
  const upd = await call(h.update, {
    url: "/api/registry/update",
    body: { username: "boss", panelUrl: PANEL_2 + "/", deviceSecret: SECRET_A },
  });
  assert.equal(upd.statusCode, 200);
  assert.equal(upd.body.ok, true);
  assert.ok(upd.body.lastSeen);
  const look = await call(h.lookup, { method: "GET", url: "/api/registry/lookup?username=boss" });
  assert.equal(look.body.panelUrl, PANEL_2); // ternormalisasi tanpa slash akhir
});

test("update nama belum terdaftar -> 404 not_found", async () => {
  const { h } = freshHandlers();
  const upd = await call(h.update, {
    url: "/api/registry/update",
    body: { username: "belum_ada", panelUrl: PANEL_1, deviceSecret: SECRET_A },
  });
  assert.equal(upd.statusCode, 404);
  assert.deepEqual(upd.body, { error: "not_found" });
});

test("lookup tidak ada / format salah / tanpa parameter -> 404 generik sama", async () => {
  const { h } = freshHandlers();
  for (const url of [
    "/api/registry/lookup?username=tidak_ada",
    "/api/registry/lookup?username=AB", // format salah
    "/api/registry/lookup",
  ]) {
    const look = await call(h.lookup, { method: "GET", url });
    assert.equal(look.statusCode, 404, url);
    assert.deepEqual(look.body, { error: "not_found" }, url);
  }
});

test("validasi username", async () => {
  const { h } = freshHandlers();
  const bad = ["ab", "Boss", "-boss", "_boss", "bo ss", "boss!", "a".repeat(31), "", 123, null];
  for (const username of bad) {
    const res = await call(h.register, {
      body: { username, panelUrl: PANEL_1, deviceSecret: SECRET_A },
    });
    assert.equal(res.statusCode, 400, JSON.stringify(username));
    assert.deepEqual(res.body, { error: "invalid_username" });
  }
  for (const username of ["abc", "a1_-x", "a".repeat(30)]) {
    assert.equal(isValidUsername(username), true, username);
  }
});

test("validasi panelUrl: hanya https origin, bukan IP/localhost/path/query/kredensial", async () => {
  const { h } = freshHandlers();
  const bad = [
    "http://abc.trycloudflare.com", // bukan https
    "https://abc.trycloudflare.com/panel", // ada path
    "https://abc.trycloudflare.com/?x=1", // ada query
    "https://abc.trycloudflare.com/#frag", // ada fragment
    "https://user:pass@abc.trycloudflare.com", // kredensial
    "https://127.0.0.1",
    "https://192.168.1.10:8443",
    "https://[::1]",
    "https://localhost",
    "https://localhost:3000",
    "https://hp.local",
    "https://intranet",
    "bukan-url",
    "",
    null,
  ];
  for (const panelUrl of bad) {
    const res = await call(h.register, {
      body: { username: "boss", panelUrl, deviceSecret: SECRET_A },
    });
    assert.equal(res.statusCode, 400, JSON.stringify(panelUrl));
    assert.deepEqual(res.body, { error: "invalid_panel_url" }, JSON.stringify(panelUrl));
    assert.equal(normalizePanelUrl(panelUrl), null, JSON.stringify(panelUrl));
  }
  assert.equal(normalizePanelUrl(PANEL_1), PANEL_1);
  assert.equal(normalizePanelUrl(PANEL_1 + "/"), PANEL_1);
  assert.equal(normalizePanelUrl("https://server.domainku.com"), "https://server.domainku.com");
});

test("validasi deviceSecret: minimal 32 karakter", async () => {
  const { h } = freshHandlers();
  for (const deviceSecret of ["pendek", "x".repeat(31), "", 12345, null]) {
    const res = await call(h.register, {
      body: { username: "boss", panelUrl: PANEL_1, deviceSecret },
    });
    assert.equal(res.statusCode, 400, JSON.stringify(deviceSecret));
    assert.deepEqual(res.body, { error: "invalid_secret" });
  }
  const ok = await call(h.register, {
    body: { username: "boss", panelUrl: PANEL_1, deviceSecret: "x".repeat(32) },
  });
  assert.equal(ok.statusCode, 201);
});

test("yang disimpan hanya hash SHA-256 secret, bukan secret mentah", async () => {
  const { store, h } = freshHandlers();
  await call(h.register, { body: { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A } });
  const row = await store.get("boss");
  assert.equal(row.secretHash, hashSecret(SECRET_A));
  assert.match(row.secretHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row).includes(SECRET_A));
});

test("unregister: bukan pemilik 403, pemilik 200 lalu lookup 404", async () => {
  const { h } = freshHandlers();
  await call(h.register, { body: { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A } });

  const notOwner = await call(h.unregister, {
    url: "/api/registry/unregister",
    body: { username: "boss", deviceSecret: SECRET_B },
  });
  assert.equal(notOwner.statusCode, 403);
  assert.deepEqual(notOwner.body, { error: "not_owner" });

  const owner = await call(h.unregister, {
    url: "/api/registry/unregister",
    body: { username: "boss", deviceSecret: SECRET_A },
  });
  assert.equal(owner.statusCode, 200);
  assert.deepEqual(owner.body, { ok: true });

  const look = await call(h.lookup, { method: "GET", url: "/api/registry/lookup?username=boss" });
  assert.equal(look.statusCode, 404);

  const again = await call(h.unregister, {
    url: "/api/registry/unregister",
    body: { username: "boss", deviceSecret: SECRET_A },
  });
  assert.equal(again.statusCode, 404);
  assert.deepEqual(again.body, { error: "not_found" });
});

test("method salah -> 405", async () => {
  const { h } = freshHandlers();
  const getRegister = await call(h.register, { method: "GET" });
  assert.equal(getRegister.statusCode, 405);
  const postLookup = await call(h.lookup, {
    method: "POST",
    url: "/api/registry/lookup?username=boss",
    body: {},
  });
  assert.equal(postLookup.statusCode, 405);
});

test("body bukan JSON / terlalu besar ditolak", async () => {
  const { h } = freshHandlers();
  const badJson = await call(h.register, { body: "{ini bukan json" });
  assert.equal(badJson.statusCode, 400);
  assert.deepEqual(badJson.body, { error: "invalid_json" });

  const tooBig = await call(h.register, {
    body: { username: "boss", panelUrl: PANEL_1, deviceSecret: "x".repeat(5000) },
  });
  assert.equal(tooBig.statusCode, 413);
  assert.deepEqual(tooBig.body, { error: "body_too_large" });
});

test("rate-limit lookup lebih ketat: lewat batas -> 429 + Retry-After, IP lain bebas", async () => {
  const { h } = freshHandlers({
    rateLimits: {
      lookup: { limit: 3, windowMs: 60_000 },
      write: { limit: 100, windowMs: 60_000 },
    },
  });
  for (let i = 0; i < 3; i++) {
    const res = await call(h.lookup, { method: "GET", url: "/api/registry/lookup?username=boss" });
    assert.equal(res.statusCode, 404); // belum kena limit
  }
  const blocked = await call(h.lookup, { method: "GET", url: "/api/registry/lookup?username=boss" });
  assert.equal(blocked.statusCode, 429);
  assert.deepEqual(blocked.body, { error: "rate_limited" });
  assert.ok(Number(blocked.headers["retry-after"]) >= 1);

  const otherIp = await call(h.lookup, {
    method: "GET",
    url: "/api/registry/lookup?username=boss",
    ip: "198.51.100.9",
  });
  assert.equal(otherIp.statusCode, 404); // IP lain tidak ikut terblokir
});

test("rate-limit write: lewat batas -> 429", async () => {
  const { h } = freshHandlers({
    rateLimits: {
      lookup: { limit: 100, windowMs: 60_000 },
      write: { limit: 2, windowMs: 60_000 },
    },
  });
  const body = { username: "boss", panelUrl: PANEL_1, deviceSecret: SECRET_A };
  assert.equal((await call(h.register, { body })).statusCode, 201);
  assert.equal(
    (await call(h.update, { url: "/api/registry/update", body })).statusCode,
    200
  );
  const blocked = await call(h.update, { url: "/api/registry/update", body });
  assert.equal(blocked.statusCode, 429);
  assert.deepEqual(blocked.body, { error: "rate_limited" });
});
