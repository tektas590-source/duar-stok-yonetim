// Vercel sunucu fonksiyonu: telefona bildirim gönderir (Firebase Cloud Messaging HTTP v1).
// Ek paket kullanmaz; Google girişi için JWT'yi Node "crypto" ile imzalar.
//
// Ortam değişkenleri (Vercel → Project → Settings → Environment Variables):
//   FIREBASE_SERVICE_ACCOUNT  Firebase → Proje ayarları → Hizmet hesapları → "Yeni özel anahtar oluştur" JSON'unun tamamı
//   VAPID_PUBLIC_KEY          (isteğe bağlı) koddaki açık anahtarı değiştirmek için
//
// GET  /api/notify            → { configured, vapidKey }   (herkese açık; gizli bilgi içermez)
// POST /api/notify            → Authorization: Bearer <Firebase ID token>
//      { type: "assign", jobId }  ustaya / çırağa "araç atandı"
//      { type: "ready",  jobId }  işi açan danışmana "teslime hazır"
//      { type: "test" }           çağıranın kendi telefonlarına deneme
//      { ..., preview: true }     (yalnız yönetici) aynı bildirimi kendi telefonuna örnek olarak
import crypto from "node:crypto";

const PROJECT = "duar-stok-yonetim";
const OWNER = "tektas590@gmail.com";
// Web Push açık anahtarı (Firebase → Cloud Messaging → Web Push sertifikaları). Gizli değildir.
const VAPID_PUBLIC = process.env.VAPID_PUBLIC_KEY || "BPhCm5hWHBCChDDiXo74lTK1z1bF9JAaP3pcKBt4YJJX0FRLvzFDLlPloOCO1Enobfn892dgNShTWQzUCAa-it4";
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;

const b64url = (buf) => Buffer.from(buf).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");

function serviceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8"));
    return sa.client_email && sa.private_key ? sa : null;
  } catch {
    return null;
  }
}

let cachedToken = null;
async function googleToken(sa) {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.value;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const sig = b64url(crypto.createSign("RSA-SHA256").update(`${head}.${body}`).sign(sa.private_key.replace(/\\n/g, "\n")));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${body}.${sig}` }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`Google girişi başarısız: ${json.error_description || json.error || res.status}`);
  cachedToken = { value: json.access_token, exp: Date.now() + (json.expires_in || 3600) * 1000 };
  return cachedToken.value;
}

// Firebase ID token doğrulama (Google'ın açık sertifikalarıyla).
let certs = { at: 0, keys: {} };
async function verifyIdToken(token) {
  const [h, p, s] = String(token || "").split(".");
  if (!h || !p || !s) throw new Error("Giriş bilgisi yok.");
  const header = JSON.parse(fromB64url(h).toString("utf8"));
  const payload = JSON.parse(fromB64url(p).toString("utf8"));
  if (Date.now() - certs.at > 3600000 || !certs.keys[header.kid]) {
    const r = await fetch("https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
    certs = { at: Date.now(), keys: await r.json() };
  }
  const pem = certs.keys[header.kid];
  if (header.alg !== "RS256" || !pem) throw new Error("Geçersiz giriş anahtarı.");
  const ok = crypto.createVerify("RSA-SHA256").update(`${h}.${p}`).verify(pem, fromB64url(s));
  const now = Math.floor(Date.now() / 1000);
  if (!ok || payload.aud !== PROJECT || payload.iss !== `https://securetoken.google.com/${PROJECT}` || payload.exp < now || payload.iat > now + 300) throw new Error("Giriş doğrulanamadı.");
  if (!payload.email || !payload.email_verified) throw new Error("E-posta doğrulanmamış.");
  return payload;
}

// Firestore REST değerlerini düz nesneye çevirir.
function decode(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decode);
  if ("mapValue" in v) return fields(v.mapValue.fields);
  return null;
}
const fields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, decode(v)]));

async function getDoc(at, path) {
  const r = await fetch(`${FS}/${path}`, { headers: { authorization: `Bearer ${at}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Firestore okunamadı (${r.status}).`);
  return fields((await r.json()).fields);
}

async function tokensFor(at, email) {
  const r = await fetch(`${FS}:runQuery`, {
    method: "POST",
    headers: { authorization: `Bearer ${at}`, "content-type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "pushTokens" }], where: { fieldFilter: { field: { fieldPath: "email" }, op: "EQUAL", value: { stringValue: email } } }, limit: 20 } }),
  });
  if (!r.ok) throw new Error(`Bildirim kayıtları okunamadı (${r.status}).`);
  return (await r.json()).filter((x) => x.document).map((x) => ({ name: x.document.name, ...fields(x.document.fields) }));
}

async function send(at, tokenDocs, msg) {
  let sent = 0;
  for (const t of tokenDocs) {
    const r = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${at}`, "content-type": "application/json" },
      body: JSON.stringify({ message: {
        token: t.token,
        data: { title: msg.title, body: msg.body, url: msg.url, tag: msg.tag },
        webpush: { headers: { Urgency: "high", TTL: "86400" }, fcm_options: { link: msg.url } },
      } }),
    });
    if (r.ok) { sent += 1; continue; }
    const err = await r.json().catch(() => ({}));
    const code = JSON.stringify(err);
    // Telefon uygulamayı sildi / izni kaldırdı: kaydı temizle.
    if (r.status === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(code)) {
      await fetch(`https://firestore.googleapis.com/v1/${t.name}`, { method: "DELETE", headers: { authorization: `Bearer ${at}` } }).catch(() => {});
    }
  }
  return sent;
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  const sa = serviceAccount();
  if (req.method === "GET") {
    res.status(200).json({ configured: Boolean(sa), serviceAccount: Boolean(sa), vapidKey: VAPID_PUBLIC });
    return;
  }
  if (req.method !== "POST") { res.status(405).json({ error: "Yalnız POST." }); return; }
  if (!sa) { res.status(503).json({ error: "Bildirim sunucusu kurulmadı (FIREBASE_SERVICE_ACCOUNT eksik)." }); return; }
  try {
    const caller = await verifyIdToken(String(req.headers.authorization || "").replace(/^Bearer\s+/i, ""));
    const email = caller.email.toLowerCase();
    const at = await googleToken(sa);
    if (email !== OWNER && !(await getDoc(at, `allowedUsers/${encodeURIComponent(email)}`))) { res.status(403).json({ error: "Bu hesabın erişimi yok." }); return; }
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    const base = `https://${req.headers["x-forwarded-host"] || req.headers.host || "duar-stok-yonetim-9pzc.vercel.app"}`;
    let targets = [];
    let msg = null;
    if (body.type === "test") {
      targets = [email];
      msg = { title: "Duar Stok · deneme", body: "Bildirimler bu telefonda çalışıyor ✅", url: `${base}/#/atolye`, tag: "duar-test" };
    } else if (body.type === "assign" || body.type === "ready") {
      if (!/^[\w-]{3,80}$/.test(String(body.jobId || ""))) throw new Error("Geçersiz iş.");
      const job = await getDoc(at, `jobs/${body.jobId}`);
      if (!job) throw new Error("İş kartı bulunamadı.");
      const url = `${base}/?job=${encodeURIComponent(body.jobId)}#/atolye`;
      const car = [job.plate, job.vehicle].filter(Boolean).join(" · ");
      if (body.type === "assign") {
        const people = await Promise.all([job.assignee, job.helper].filter(Boolean).map((id) => getDoc(at, `mgmt/${id}`)));
        targets = people.filter((p) => p?.email).map((p) => p.email.toLowerCase());
        const tasks = (job.tasks || []).map((t) => t.name).filter(Boolean).slice(0, 3).join(", ");
        msg = { title: `🔧 Yeni araç: ${job.plate}`, body: [car, job.complaint || tasks].filter(Boolean).join("\n"), url, tag: `job-${body.jobId}-assign` };
      } else {
        targets = job.createdBy ? [String(job.createdBy).toLowerCase()] : [];
        msg = { title: `✅ Teslime hazır: ${job.plate}`, body: [car, job.customer ? `Müşteri: ${job.customer}` : ""].filter(Boolean).join("\n"), url, tag: `job-${body.jobId}-ready` };
      }
      targets = targets.filter((t) => t !== email || body.type === "test");
      // Yönetici önizlemesi: aynı bildirimi yalnız kendi telefonlarına gönderir.
      if (body.preview && email === OWNER) { targets = [email]; msg = { ...msg, title: `[Örnek] ${msg.title}`, tag: `${msg.tag}-preview` }; }
    } else {
      throw new Error("Geçersiz istek.");
    }
    let sent = 0;
    let devices = 0;
    for (const t of [...new Set(targets)]) {
      const docs = await tokensFor(at, t);
      devices += docs.length;
      sent += await send(at, docs, msg);
    }
    res.status(200).json({ ok: true, people: targets.length, devices, sent });
  } catch (error) {
    res.status(400).json({ error: error.message || String(error) });
  }
}
