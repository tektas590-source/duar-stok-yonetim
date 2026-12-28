import React from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { App } from "./ui/App.jsx";
import { createFirestoreStore } from "./store/firestoreStore.js";
import { createDemoStore } from "./demo.js";
import { firebaseConfigured } from "./firebase.js";


// Yeni sürüm yayınlanınca açık kalan eski sekme, artık olmayan eski dosyayı ister
// ("Failed to fetch dynamically imported module"). Bu durumda sayfayı bir kez yenile.
function reloadForNewVersion() {
  try {
    const last = Number(sessionStorage.getItem("duar-chunk-reload") || 0);
    if (Date.now() - last < 30000) return false;
    sessionStorage.setItem("duar-chunk-reload", String(Date.now()));
  } catch { /* depolama yoksa yine de yenile */ }
  window.location.reload();
  return true;
}
window.addEventListener("vite:preloadError", (event) => { if (reloadForNewVersion()) event.preventDefault(); });
window.addEventListener("unhandledrejection", (event) => {
  if (/dynamically imported module|Importing a module script failed|error loading dynamically/i.test(String(event.reason?.message || event.reason))) reloadForNewVersion();
});

const demo = Boolean(import.meta.env.VITE_DEMO) || new URLSearchParams(window.location.search).has("demo") || !firebaseConfigured && window.location.hostname === "localhost";
const createStore = demo ? () => createDemoStore() : (user) => createFirestoreStore(() => user?.email || "bilinmiyor");

createRoot(document.getElementById("root")).render(<App createStore={createStore} demo={demo} />);
