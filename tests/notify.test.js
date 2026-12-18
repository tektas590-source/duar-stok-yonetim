import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const fsStr = (v) => ({ stringValue: v });

function fakeRes() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

test("api/notify: kurulum yokken GET bilgi verir, POST reddeder", async () => {
  delete process.env.FIREBASE_SERVICE_ACCOUNT; delete process.env.VAPID_PUBLIC_KEY;
  const { default: handler } = await import(`../api/notify.js?a=${Date.now()}`);
  const r1 = fakeRes(); await handler({ method: "GET", headers: {} }, r1);
  assert.equal(r1.body.configured, false);
  assert.match(r1.body.vapidKey, /^B[\w-]{86}$/);
  const r2 = fakeRes(); await handler({ method: "POST", headers: {}, body: {} }, r2);
  assert.equal(r2.code, 503);
});

test("api/notify: giriş doğrulama + atama bildirimi ustanın telefonlarına gider, ölü token silinir", async () => {
  const sa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const idk = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ client_email: "svc@x.iam", private_key: sa.privateKey.export({ type: "pkcs8", format: "pem" }) });
  process.env.VAPID_PUBLIC_KEY = "BPUB";
  const now = Math.floor(Date.now() / 1000);
  const idHead = b64url(JSON.stringify({ alg: "RS256", kid: "k1" }));
  const idBody = b64url(JSON.stringify({ aud: "duar-stok-yonetim", iss: "https://securetoken.google.com/duar-stok-yonetim", exp: now + 600, iat: now, email: "Danisman@x.com", email_verified: true }));
  const idSig = b64url(crypto.createSign("RSA-SHA256").update(`${idHead}.${idBody}`).sign(idk.privateKey));
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push([String(url), opts.method || "GET"]);
    const ok = (b) => ({ ok: true, status: 200, json: async () => b });
    if (String(url).includes("x509")) return ok({ k1: idk.publicKey.export({ type: "spki", format: "pem" }) });
    if (String(url).includes("oauth2")) {
      const assertion = new URLSearchParams(opts.body).get("assertion");
      const [h, p, s] = assertion.split(".");
      assert.ok(crypto.createVerify("RSA-SHA256").update(`${h}.${p}`).verify(sa.publicKey, Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64")));
      return ok({ access_token: "AT", expires_in: 3600 });
    }
    if (String(url).endsWith("allowedUsers/danisman%40x.com")) return ok({ fields: { email: fsStr("danisman@x.com") } });
    if (String(url).endsWith("/jobs/j_1")) return ok({ fields: { plate: fsStr("55 ABC 1"), vehicle: fsStr("208"), assignee: fsStr("p_1"), complaint: fsStr("Bakım"), tasks: { arrayValue: { values: [{ mapValue: { fields: { name: fsStr("Bakım") } } }] } } } });
    if (String(url).endsWith("/mgmt/p_1")) return ok({ fields: { email: fsStr("usta@x.com"), name: fsStr("Ali") } });
    if (String(url).endsWith(":runQuery")) {
      assert.match(opts.body, /usta@x\.com/);
      return ok([{ document: { name: "projects/p/databases/(default)/documents/pushTokens/a", fields: { token: fsStr("T1"), email: fsStr("usta@x.com") } } }, { document: { name: "projects/p/databases/(default)/documents/pushTokens/b", fields: { token: fsStr("DEAD"), email: fsStr("usta@x.com") } } }]);
    }
    if (String(url).includes("messages:send")) {
      const m = JSON.parse(opts.body).message;
      assert.equal(m.data.title, "🔧 Yeni araç: 55 ABC 1");
      assert.match(m.data.url, /\?job=j_1#\/atolye$/);
      if (m.token === "DEAD") return { ok: false, status: 404, json: async () => ({ error: { status: "NOT_FOUND" } }) };
      return ok({ name: "msg" });
    }
    if (opts.method === "DELETE") return ok({});
    throw new Error(`beklenmeyen ${url}`);
  };
  const { default: handler } = await import(`../api/notify.js?b=${Date.now()}`);
  const r = fakeRes();
  await handler({ method: "POST", headers: { authorization: `Bearer ${idHead}.${idBody}.${idSig}`, host: "duar.test" }, body: { type: "assign", jobId: "j_1" } }, r);
  assert.equal(r.code, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { ok: true, people: 1, devices: 2, sent: 1 });
  assert.ok(calls.some(([u, m]) => m === "DELETE" && u.endsWith("pushTokens/b")));

  // Sahte imza reddedilir.
  const bad = fakeRes();
  await handler({ method: "POST", headers: { authorization: `Bearer ${idHead}.${idBody}.${b64url("x")}` }, body: { type: "test" } }, bad);
  assert.equal(bad.code, 400);
  assert.match(bad.body.error, /doğrulanamadı/);
});
