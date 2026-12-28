import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppContext } from "./context.js";
import { Icon } from "./kit.jsx";
import { Assistant } from "./Assistant.jsx";
import { CarIntro } from "./CarIntro.jsx";
import { LoginScreen, NoAccessScreen, SetupScreen, VerifyScreen } from "./Auth.jsx";
import { DashboardPage, ReportsPage } from "./pages/Overview.jsx";
import { StockPage } from "./pages/Stock.jsx";
import { IssuesPage, PurchasesPage } from "./pages/Docs.jsx";
import { CountPage, MovementsPage, OrdersPage, SettingsPage } from "./pages/Ops.jsx";
import { VehiclesPage } from "./pages/Vehicles.jsx";
import { PlansPage } from "./pages/Plans.jsx";
import { QuotePage } from "./pages/Quote.jsx";
import { ManagementPage } from "./pages/Management.jsx";
import { firebaseConfigured, getAccess, logOut, OWNER_EMAIL, watchAuth } from "../firebase.js";
import { canSee, homePage, isFloor, normRole, ROLES } from "../core/workshop.js";
import { WorkshopPage } from "./pages/Workshop.jsx";
import { localNotice, registerSW } from "../push.js";
import { level } from "../core/stock.js";
import { planReadiness, planTab, reservedMap } from "../core/plans.js";

const NAV = [
  ["genel", "Genel bakış", "grid"],
  ["atolye", "Atölye", "car"],
  ["yonetim", "Yönetim", "bolt"],
  ["stok", "Stok", "box"],
  ["alis", "Alış faturaları", "inbox"],
  ["satis", "Satış / çıkış", "out"],
  ["teklif", "Fiyat teklifi", "receipt"],
  ["tespit", "Ön tespit", "clipboard"],
  ["arac", "Araç & parça", "car"],
  ["hareket", "Hareketler", "swap"],
  ["sayim", "Sayım", "clipboard"],
  ["siparis", "Sipariş listesi", "cart"],
  ["rapor", "Raporlar", "chart"],
  ["ayarlar", "Ayarlar", "users"],
];
const PAGES = { genel: DashboardPage, atolye: WorkshopPage, yonetim: ManagementPage, stok: StockPage, alis: PurchasesPage, satis: IssuesPage, teklif: QuotePage, tespit: PlansPage, arac: VehiclesPage, hareket: MovementsPage, sayim: CountPage, siparis: OrdersPage, rapor: ReportsPage, ayarlar: SettingsPage };

// Sinematik sayfa geçişi: perde açılır, ışık çizgisi süpürür, sayfa adı
// büyük harflerle belirip kaybolur. Tıklamaları engellemez.
function RouteFx({ page }) {
  const index = NAV.findIndex(([id]) => id === page);
  const label = index >= 0 ? NAV[index][1] : "";
  return (
    <div className="route-fx" aria-hidden="true">
      <i className="fx-shutter fx-top" />
      <i className="fx-shutter fx-bottom" />
      <i className="fx-beam" />
      <span className="fx-title"><small>DUAR · {String(index + 1).padStart(2, "0")}</small>{label}</span>
    </div>
  );
}

function readRoute() {
  const r = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  return PAGES[r] ? r : "genel";
}

function useTheme() {
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem("duar-theme") || "dark"; } catch { return "dark"; } });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem("duar-theme", theme); } catch { /* yoksay */ }
  }, [theme]);
  return [theme, () => setTheme(theme === "dark" ? "light" : "dark")];
}

function Shell({ store, user, role: rawRole }) {
  const role = normRole(rawRole);
  const nav = NAV.filter(([id]) => canSee(role, id));
  const [data, setData] = useState({ ready: false, items: [], movements: [], invoices: [], issues: [] });
  const [route, setRoute] = useState(() => { const p = readRoute(); return { page: canSee(normRole(rawRole), p) ? p : homePage(normRole(rawRole)), params: null, n: 0 }; });
  const [toasts, setToasts] = useState([]);
  const [navOpen, setNavOpen] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => store.subscribe(setData, (e) => toast(/quota|resource-exhausted/i.test(`${e.code} ${e.message}`) ? "Firebase günlük okuma kotası doldu; uygulama telefondaki kayıtlı verilerle açık. Kota her gün saat 11:00'de (TSİ) sıfırlanır." : `Veri okunamadı: ${e.message}`, "bad"), { role }), [store, role]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onHash = () => setRoute((r) => { const p = canSee(role, readRoute()) ? readRoute() : homePage(role); return p === r.page ? r : { page: p, params: null, n: r.n + 1 }; });
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const toast = useCallback((message, tone = "ok") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t.slice(-2), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "bad" ? 7000 : 3800);
  }, []);
  const run = useCallback(async (fn, success) => {
    try { await fn(); if (success) toast(success, "ok"); return true; }
    catch (error) {
      console.error(error);
      const quota = /quota|resource-exhausted/i.test(`${error?.code} ${error?.message}`);
      toast(quota ? "Firebase günlük ücretsiz kotası doldu; bu işlem kaydedilemedi. Kota her gün saat 11:00'de (TSİ) sıfırlanır." : error.message || "İşlem tamamlanamadı.", "bad");
      return false;
    }
  }, [toast]);
  const go = useCallback((pageIn, params = null) => {
    const page = canSee(role, pageIn) ? pageIn : homePage(role);
    setRoute((r) => ({ page, params, n: r.n + 1 }));
    if (window.location.hash !== `#/${page}`) window.history.pushState(null, "", `#/${page}`);
    setNavOpen(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, [role]);

  const isOwner = (user?.email || "").toLowerCase() === OWNER_EMAIL || store.kind === "memory";
  const ctx = useMemo(() => ({ data, store, user, role, isOwner, toast, run, go }), [data, store, user, role, isOwner, toast, run, go]);

  // Bildirimler: service worker kaydı; SW'den gelen mesajlar (uygulama açıkken gelen push, bildirime dokunma).
  useEffect(() => {
    if (store.kind !== "firestore") return undefined;
    registerSW();
    if (!("serviceWorker" in navigator)) return undefined;
    const onMsg = (e) => {
      const m = e.data || {};
      if (m.type === "duar-push") { localNotice(m.title, m.body, m.url, m.tag); toast(`${m.title} — ${String(m.body || "").split("\n")[0]}`); }
      if (m.type === "duar-open" && m.url) { window.location.href = m.url; }
    };
    navigator.serviceWorker.addEventListener("message", onMsg);
    return () => navigator.serviceWorker.removeEventListener("message", onMsg);
  }, [store, toast]);

  // Uygulama açıkken anında uyarı: bana yeni araç atandı / açtığım iş teslime hazır.
  const seenJobs = useRef(null);
  useEffect(() => {
    if (!data.ready || !data.jobs) return;
    const email = String(user?.email || "").toLowerCase();
    const me = (data.mgmt || []).find((x) => x.kind === "staff" && x.email && x.email === email);
    const prev = seenJobs.current;
    const next = new Map(data.jobs.map((j) => [j.id, { a: j.assignee, h: j.helper, s: j.status }]));
    seenJobs.current = next;
    if (!prev) return;
    data.jobs.forEach((j) => {
      const was = prev.get(j.id);
      const mine = me && (j.assignee === me.id || j.helper === me.id);
      const wasMine = was && me && (was.a === me.id || was.h === me.id);
      const url = `/?job=${j.id}#/atolye`;
      if (mine && !wasMine && j.updatedBy !== email) {
        localNotice(`Yeni araç: ${j.plate}`, [j.vehicle, j.complaint].filter(Boolean).join(" · "), url, `job-${j.id}-assign`);
        toast(`Sana yeni araç atandı: ${j.plate}${j.vehicle ? ` · ${j.vehicle}` : ""}`);
      }
      if (j.status === "ready" && was && was.s !== "ready" && String(j.createdBy || "").toLowerCase() === email && j.statusBy !== email) {
        localNotice(`Teslime hazır: ${j.plate}`, j.customer ? `Müşteri: ${j.customer}` : "", url, `job-${j.id}-ready`);
        toast(`Teslime hazır: ${j.plate}${j.customer ? ` · ${j.customer}` : ""}`);
      }
    });
  }, [data.ready, data.jobs, data.mgmt, user, toast]);
  const openPlans = useMemo(() => {
    const plans = data.plans || [];
    const reserved = reservedMap(plans, data.items);
    return plans.filter((p) => planTab(p, planReadiness(p, data.items, reserved)) === "waiting").length;
  }, [data.plans, data.items]);
  // Yönetim rozeti: vadesi geçmiş alacak + bozuk/eksik zimmet.
  const mgmtAlerts = useMemo(() => {
    const m = data.mgmt || [];
    const today = new Date().toISOString().slice(0, 10);
    return m.filter((x) => !x.archived && ((x.kind === "receivable" && !x.paid && x.dueDate && x.dueDate < today) || (x.kind === "asset" && x.state && x.state !== "ok"))).length;
  }, [data.mgmt]);
  const attention = data.items.filter((i) => !i.archived && ["out", "critical"].includes(level(i))).length;
  const Page = PAGES[route.page];

  return (
    <AppContext.Provider value={ctx}>
      <div className={`shell ${navOpen ? "nav-open" : ""}`}>
        <aside className="sidebar">
          <div className="brand">
            <span className="brand-mark"><svg viewBox="0 0 32 32" aria-hidden="true"><path d="M7 6h9a10 10 0 0 1 0 20H7z" fill="none" stroke="currentColor" strokeWidth="3" /><path d="M12 12h4a4 4 0 0 1 0 8h-4z" fill="currentColor" /></svg></span>
            <span><strong>DUAR</strong><small>STOK YÖNETİM</small></span>
          </div>
          {!isFloor(role) ? <button type="button" className="ai-nav" onClick={() => { setAiOpen(true); setNavOpen(false); }}><Icon name="spark" size={17} /><span>Duar Asistan</span><kbd>Ctrl K</kbd></button> : null}
          <nav>
            {nav.map(([id, label, icon]) => (
              <button key={id} type="button" className={`nav ${route.page === id ? "active" : ""}`} onClick={() => go(id)}>
                <Icon name={icon} size={17} /><span>{label}</span>
                {id === "stok" && attention ? <b className="nav-badge">{attention}</b> : null}
                {id === "siparis" && attention ? <b className="nav-dot" /> : null}
                {id === "yonetim" && mgmtAlerts ? <b className="nav-badge">{mgmtAlerts}</b> : null}
                {id === "tespit" && openPlans ? <b className="nav-badge is-info">{openPlans}</b> : null}
              </button>
            ))}
          </nav>
          <div className="side-foot">
            {store.kind === "memory" ? <span className="demo-tag">DEMO · veriler kaydedilmez</span> : null}
            <div className="me"><span className="me-avatar">{(user?.email || "D").slice(0, 1).toUpperCase()}</span><span className="me-mail">{user?.email}<small>{ROLES[role].label}</small></span></div>
            <div className="side-actions">
              <button type="button" className="icon-btn" onClick={toggleTheme} aria-label={theme === "dark" ? "Açık tema" : "Koyu tema"}><Icon name={theme === "dark" ? "sun" : "moon"} size={16} /></button>
              {store.kind === "firestore" ? <button type="button" className="icon-btn" onClick={logOut} aria-label="Çıkış yap"><Icon name="logout" size={16} /></button> : null}
            </div>
          </div>
        </aside>
        <button type="button" className="nav-scrim" aria-label="Menüyü kapat" onClick={() => setNavOpen(false)} />
        <main className="main">
          <header className="mobilebar">
            <button type="button" className="icon-btn" onClick={() => setNavOpen(true)} aria-label="Menü"><Icon name="menu" /></button>
            <strong>DUAR</strong>
            <button type="button" className="icon-btn" onClick={toggleTheme} aria-label="Tema"><Icon name={theme === "dark" ? "sun" : "moon"} size={16} /></button>
          </header>
          {!data.ready ? <div className="loading"><span className="loader" />Veriler yükleniyor…</div> : (
            <>
              <RouteFx key={`fx-${route.page}-${route.n}`} page={route.page} />
              <div className="route" key={`${route.page}-${route.n}`}>
                <Page params={route.params} />
              </div>
            </>
          )}
        </main>
        {data.ready && !isFloor(role) ? <Assistant open={aiOpen} setOpen={setAiOpen} /> : null}
        <div className="toasts" aria-live="polite">
          {toasts.map((t) => <div key={t.id} className={`toast toast-${t.tone}`}><Icon name={t.tone === "bad" ? "alert" : "check"} size={16} />{t.message}</div>)}
        </div>
      </div>
    </AppContext.Provider>
  );
}

export function App({ createStore, demo }) {
  const [auth, setAuth] = useState({ state: demo ? "ready" : "loading", user: demo ? { email: "demo@duar.local" } : null, role: "yonetici" });
  const store = useMemo(() => (auth.state === "ready" ? createStore(auth.user) : null), [auth.state, auth.user, createStore]);

  useEffect(() => {
    if (demo) return undefined;
    if (!firebaseConfigured) { setAuth({ state: "setup", user: null }); return undefined; }
    return watchAuth(async (user) => {
      if (!user) { setAuth({ state: "signedout", user: null }); return; }
      if (!user.emailVerified) { setAuth({ state: "verify", user }); return; }
      setAuth({ state: "checking", user });
      const acc = await getAccess(user);
      setAuth({ state: acc.ok ? "ready" : "noaccess", user, role: acc.role });
    });
  }, [demo]);

  let screen;
  if (auth.state === "loading" || auth.state === "checking") screen = <div className="splash"><span className="loader" /><strong>DUAR</strong></div>;
  else if (auth.state === "setup") screen = <SetupScreen />;
  else if (auth.state === "signedout") screen = <LoginScreen />;
  else if (auth.state === "verify") screen = <VerifyScreen user={auth.user} onChecked={async (u) => { const acc = await getAccess(u); setAuth({ state: acc.ok ? "ready" : "noaccess", user: u, role: acc.role }); }} />;
  else if (auth.state === "noaccess") screen = <NoAccessScreen user={auth.user} />;
  else screen = <>{demo ? <div className="demo-roles"><b>Önizleme, örnek veriler.</b>{["danisman", "usta", "yonetici"].map((r) => <button key={r} type="button" aria-pressed={auth.role === r} onClick={() => setAuth({ ...auth, role: r })}>{ROLES[r].label}</button>)}</div> : null}<Shell key={auth.role} store={store} user={auth.user} role={auth.role} /></>;
  return <>{screen}<CarIntro /></>;
}
