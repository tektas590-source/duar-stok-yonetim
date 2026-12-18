// Telefon bildirimleri: service worker kaydı, izin, FCM token kaydı, sunucuya
// "bildir" çağrısı ve uygulama açıkken sesli/titreşimli uyarı.
import { app, auth, db } from "./firebase.js";
import { doc, setDoc, deleteDoc } from "firebase/firestore";

const isBrowser = typeof window !== "undefined";
export const isIOS = () => isBrowser && /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
export const isStandalone = () => isBrowser && (window.matchMedia?.("(display-mode: standalone)").matches || window.navigator.standalone === true);
export const pushSupported = () => isBrowser && "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

let regPromise = null;
export function registerSW() {
  if (!isBrowser || !("serviceWorker" in navigator)) return Promise.resolve(null);
  if (!regPromise) regPromise = navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch((e) => { console.warn("SW", e); return null; });
  return regPromise;
}

let serverInfo = null;
export async function pushServer() {
  if (serverInfo) return serverInfo;
  try {
    const r = await fetch("/api/notify", { cache: "no-store" });
    serverInfo = r.ok ? await r.json() : { configured: false };
  } catch {
    serverInfo = { configured: false };
  }
  return serverInfo;
}

async function sha(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Durum: "unsupported" | "ios-install" | "denied" | "off" | "on" | "server-missing"
export async function pushState() {
  if (!pushSupported()) return isIOS() && !isStandalone() ? "ios-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  const info = await pushServer();
  if (!info.configured) return Notification.permission === "granted" ? "server-missing" : "off";
  try { return Notification.permission === "granted" && localStorage.getItem("duar-push-token") ? "on" : "off"; } catch { return "off"; }
}

// Kullanıcı düğmeye basınca çağrılır (iPhone izin penceresi yalnız dokunuşla açılır).
export async function enablePush(staff) {
  if (!pushSupported()) throw new Error(isIOS() ? "iPhone'da önce Safari → Paylaş → \"Ana Ekrana Ekle\" yapın, uygulamayı ana ekrandaki simgeden açın." : "Bu tarayıcı bildirim desteklemiyor. Android'de Chrome kullanın.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Bildirim izni verilmedi. Telefon ayarlarından bu uygulamaya bildirim izni verin.");
  const reg = await registerSW();
  await navigator.serviceWorker.ready;
  const info = await pushServer();
  if (!info.configured || !info.vapidKey) return { token: null, note: "Uygulama açıkken uyarı çalışıyor. Kapalıyken bildirim için yöneticinin sunucu kurulumunu tamamlaması gerekiyor." };
  const { getMessaging, getToken } = await import("firebase/messaging");
  const token = await getToken(getMessaging(app), { vapidKey: info.vapidKey, serviceWorkerRegistration: reg });
  if (!token) throw new Error("Bildirim anahtarı alınamadı.");
  const email = String(auth.currentUser?.email || "").toLowerCase();
  const id = await sha(token);
  await setDoc(doc(db, "pushTokens", id), { token, email, staffId: staff?.id || null, name: staff?.name || "", ua: navigator.userAgent.slice(0, 160), ios: isIOS(), updatedAt: new Date().toISOString() });
  try { localStorage.setItem("duar-push-token", id); } catch { /* yoksay */ }
  return { token: id };
}

export async function disablePush() {
  try {
    const id = localStorage.getItem("duar-push-token");
    if (id) await deleteDoc(doc(db, "pushTokens", id));
    localStorage.removeItem("duar-push-token");
    const { getMessaging, deleteToken } = await import("firebase/messaging");
    await deleteToken(getMessaging(app)).catch(() => {});
  } catch { /* yoksay */ }
}

// Sunucuya bildirim isteği. Kurulum yoksa sessizce geçer.
export async function notify(type, jobId) {
  try {
    const info = await pushServer();
    if (!info.serviceAccount) return { skipped: true };
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) return { skipped: true };
    const r = await fetch("/api/notify", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${idToken}` }, body: JSON.stringify({ type, jobId }) });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(json.error || `Bildirim gönderilemedi (${r.status}).`);
    return json;
  } catch (error) {
    console.warn("notify", error);
    return { error: error.message };
  }
}

// Uygulama açıkken: ses + titreşim (+ arka plandaysa sistem bildirimi).
let audio = null;
export function ding() {
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const t = audio.currentTime;
    [[880, 0], [1320, 0.18]].forEach(([f, d]) => {
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.25);
      o.connect(g).connect(audio.destination);
      o.start(t + d); o.stop(t + d + 0.3);
    });
  } catch { /* ses yoksa geç */ }
  try { navigator.vibrate?.([200, 100, 200, 100, 300]); } catch { /* yoksay */ }
}

export async function localNotice(title, body, url, tag) {
  ding();
  if (!isBrowser || !("Notification" in window) || Notification.permission !== "granted" || !document.hidden) return;
  const reg = await registerSW();
  reg?.showNotification(title, { body, tag, renotify: true, icon: "/icon-192.png", badge: "/badge-96.png", data: { url } });
}

export function whatsappLink(phone, text) {
  let p = String(phone || "").replace(/\D/g, "");
  if (p.startsWith("0")) p = `9${p}`;
  else if (p.length === 10) p = `90${p}`;
  return `https://wa.me/${p}?text=${encodeURIComponent(text)}`;
}
