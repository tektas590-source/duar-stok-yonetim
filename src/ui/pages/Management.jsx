// Yönetim: rutin listeleri, haftalık KPI, sızıntı taraması, A/B/C devir hızı,
// alacak / vade takibi ve zimmet. Hepsi mevcut verilerden ya da kısa girişten.
import React, { useMemo, useState } from "react";
import { Button, Empty, Field, Icon, Modal, PageHead, Ring, Sparkline, Stat } from "../kit.jsx";
import { useApp } from "../context.js";
import { amountText, dateLabel, money, moneyShort, qty, toAmount } from "../../core/format.js";
import {
  ASSET_STATE, RECEIVABLE_STATE, ROUTINES,
  abcTurnover, daysLate, leakScan, periodKey, receivableState, receivableSummary, routineDocId, routineProgress, weekRangeLabel, weeklyKpis,
} from "../../core/management.js";

const TABS = [
  ["rutin", "Rutin", "check"],
  ["kpi", "Haftalık KPI", "chart"],
  ["sizinti", "Sızıntı taraması", "alert"],
  ["abc", "A/B/C stok", "box"],
  ["alacak", "Alacak / vade", "receipt"],
  ["zimmet", "Zimmet", "users"],
];

const DAY = 86400000;
const todayStr = () => periodKey("daily", new Date());
const shortTime = (iso) => (iso ? new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const who = (email) => String(email || "").split("@")[0];

export function ManagementPage({ params }) {
  const { data } = useApp();
  const [tab, setTab] = useState(params?.tab || (() => { try { return sessionStorage.getItem("duar-mgmt-tab") || "rutin"; } catch { return "rutin"; } }));
  const pick = (t) => { setTab(t); try { sessionStorage.setItem("duar-mgmt-tab", t); } catch { /* yoksay */ } };
  const mgmt = data.mgmt || [];
  const recSum = receivableSummary(mgmt.filter((x) => x.kind === "receivable"));
  const badges = {
    alacak: recSum.overdueCount || undefined,
    zimmet: mgmt.filter((x) => x.kind === "asset" && !x.archived && x.state && x.state !== "ok").length || undefined,
  };
  return (
    <div className="page">
      <PageHead eyebrow="YÖNETİM" title="Yönetim paneli" text="Günlük/haftalık/aylık kontrol listesi, haftalık göstergeler, para kaçağı taraması, stok devir hızı, alacaklar ve zimmet." />
      <nav className="tabs" role="tablist">
        {TABS.map(([id, label, icon]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`tab ${tab === id ? "active" : ""}`} onClick={() => pick(id)}>
            <Icon name={icon} size={15} />{label}{badges[id] ? <small className="tab-alert">{badges[id]}</small> : null}
          </button>
        ))}
      </nav>
      <div className="stage" key={tab}>
        {tab === "rutin" ? <RoutineTab /> : null}
        {tab === "kpi" ? <KpiTab /> : null}
        {tab === "sizinti" ? <LeakTab /> : null}
        {tab === "abc" ? <AbcTab /> : null}
        {tab === "alacak" ? <ReceivablesTab /> : null}
        {tab === "zimmet" ? <AssetsTab /> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Rutin
function shiftPeriod(period, date, dir) {
  const d = new Date(date);
  if (period === "daily") d.setDate(d.getDate() + dir);
  else if (period === "weekly") d.setDate(d.getDate() + 7 * dir);
  else d.setMonth(d.getMonth() + dir);
  return d;
}

function RoutineTab() {
  const { data, store, run } = useApp();
  const [period, setPeriod] = useState("daily");
  const [date, setDate] = useState(() => new Date());
  const key = periodKey(period, date);
  const isNow = key === periodKey(period, new Date());
  const docs = (data.mgmt || []).filter((x) => x.kind === "routine");
  const doc = docs.find((x) => x.id === routineDocId(period, key));
  const prog = routineProgress(period, doc);
  const def = ROUTINES[period];
  const toggle = (itemId) => run(() => store.setRoutineCheck(period, key, itemId, !doc?.checks?.[itemId]?.done));
  const label = period === "daily" ? dateLabel(key) : period === "weekly" ? `${key.replace("-W", ". yıl ")}. hafta · ${weekRangeLabel(key)}` : new Date(`${key}-01T12:00:00`).toLocaleDateString("tr-TR", { month: "long", year: "numeric" });
  // Son 14 gün / 8 hafta / 6 ay tamamlanma
  const history = useMemo(() => {
    const n = period === "daily" ? 14 : period === "weekly" ? 8 : 6;
    return Array.from({ length: n }, (_, i) => {
      const k = periodKey(period, shiftPeriod(period, new Date(), -(n - 1 - i)));
      const d = docs.find((x) => x.id === routineDocId(period, k));
      return { k, pct: routineProgress(period, d).pct };
    });
  }, [docs, period]);

  return (
    <>
      <section className="panel pad routine-head">
        <div className="joined-btns">
          {Object.entries(ROUTINES).map(([id, r]) => (
            <button key={id} type="button" className={`toggle ${period === id ? "on" : ""}`} onClick={() => { setPeriod(id); setDate(new Date()); }}>{r.label}<small>{r.hint}</small></button>
          ))}
        </div>
        <div className="routine-nav">
          <button type="button" className="icon-btn" onClick={() => setDate(shiftPeriod(period, date, -1))} aria-label="Önceki"><Icon name="chevron" className="rot180" /></button>
          <strong>{label}</strong>
          <button type="button" className="icon-btn" onClick={() => setDate(shiftPeriod(period, date, 1))} disabled={isNow} aria-label="Sonraki"><Icon name="chevron" /></button>
          {!isNow ? <button type="button" className="link-btn" onClick={() => setDate(new Date())}>Bugüne dön</button> : null}
        </div>
      </section>
      <div className="routine-layout">
        <div className="routine-groups">
          {def.groups.map((g) => (
            <section key={g.title} className="panel pad">
              <h3 className="routine-title">{g.title}</h3>
              <ul className="checklist">
                {g.items.map(([id, text]) => {
                  const c = doc?.checks?.[id];
                  return (
                    <li key={id} className={c?.done ? "done" : ""}>
                      <button type="button" className="check-box" onClick={() => toggle(id)} aria-pressed={Boolean(c?.done)} aria-label={text}>{c?.done ? <Icon name="check" size={14} /> : null}</button>
                      <span>{text}{c?.done ? <small>{who(c.by)} · {shortTime(c.at)}</small> : null}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <aside className="panel pad routine-side">
          <Ring value={prog.pct} label="Rutin" sub={`${prog.done}/${prog.total} tamamlandı`} />
          <h4>Geçmiş</h4>
          <div className="routine-history">
            {history.map((h) => <span key={h.k} title={`${h.k}: %${h.pct}`} className={h.pct === 100 ? "full" : h.pct > 0 ? "part" : ""} style={{ "--h": `${Math.max(6, h.pct)}%` }} />)}
          </div>
          <small className="muted">{period === "daily" ? "Son 14 gün" : period === "weekly" ? "Son 8 hafta" : "Son 6 ay"} · yeşil: tamamı yapıldı</small>
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ KPI
function KpiTab() {
  const { data, go } = useApp();
  const rows = useMemo(() => weeklyKpis(data.issues, data.plans, { weeks: 8 }), [data.issues, data.plans]);
  const rec = receivableSummary((data.mgmt || []).filter((x) => x.kind === "receivable"));
  const cur = rows[rows.length - 1];
  const prev = rows[rows.length - 2];
  const delta = (a, b) => (b ? Math.round(((a - b) / Math.abs(b)) * 100) : null);
  const dTxt = (d) => (d === null ? "geçen hafta veri yok" : `geçen haftaya göre ${d >= 0 ? "+" : "−"}%${Math.abs(d)}`);
  return (
    <>
      <p className="muted kpi-note">Bu hafta ({weekRangeLabel(cur.week)}). Pazartesi başlar; rakamlar KDV hariç, eDMS'ten yüklenen satışlardan gelir.</p>
      <div className="stats-row">
        <Stat label="Ciro" value={moneyShort(cur.sales)} sub={dTxt(delta(cur.sales, prev.sales))} style={{ "--i": 0 }} />
        <Stat label="Parça marjı" value={cur.partMargin === null ? "—" : `%${String(cur.partMargin).replace(".", ",")}`} sub={`parça kârı ${moneyShort(cur.partProfit)}`} tone={cur.partMargin !== null && cur.partMargin < 25 ? "warn" : "ok"} style={{ "--i": 1 }} />
        <Stat label="İşçilik geliri" value={moneyShort(cur.labor)} sub={dTxt(delta(cur.labor, prev.labor))} style={{ "--i": 2 }} />
        <Stat label="Açık alacak" value={moneyShort(rec.open)} sub={rec.overdue ? `${moneyShort(rec.overdue)} gecikmiş` : "gecikmiş yok"} tone={rec.overdue ? "bad" : ""} style={{ "--i": 3 }} />
        <Stat label="Ort. parça bekleme" value={cur.waitDays === null ? "—" : `${String(cur.waitDays).replace(".", ",")} gün`} sub="ön tespit → parça geldi" style={{ "--i": 4 }} />
      </div>
      <section className="panel pad">
        <div className="panel-head"><h3>Son 8 hafta</h3><Button icon="chart" onClick={() => go("rapor")}>Ayrıntılı rapor</Button></div>
        <div className="kpi-sparks">
          <div><span>Ciro</span><Sparkline values={rows.map((r) => r.sales)} height={54} /></div>
          <div><span>İşçilik</span><Sparkline values={rows.map((r) => r.labor)} height={54} /></div>
          <div><span>Parça marjı %</span><Sparkline values={rows.map((r) => r.partMargin ?? 0)} height={54} /></div>
        </div>
        <div className="table-scroll">
          <table className="table compact">
            <thead><tr><th>HAFTA</th><th className="num">BELGE</th><th className="num">CİRO</th><th className="num">PARÇA SATIŞI</th><th className="num">PARÇA KÂRI</th><th className="num">PARÇA MARJI</th><th className="num">İŞÇİLİK</th><th className="num">ORT. FİŞ</th><th className="num">BEKLEME</th></tr></thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.week}>
                  <td><strong>{weekRangeLabel(r.week)}</strong> <small className="muted">{r.week.slice(-3)}</small></td>
                  <td className="num">{r.docs}</td>
                  <td className="num strong">{money(r.sales)}</td>
                  <td className="num">{money(r.partSales)}</td>
                  <td className={`num ${r.partProfit < 0 ? "bad" : ""}`}>{money(r.partProfit)}</td>
                  <td className={`num ${r.partMargin !== null && r.partMargin < 25 ? "warn" : ""}`}>{r.partMargin === null ? "—" : `%${String(r.partMargin).replace(".", ",")}`}</td>
                  <td className="num">{money(r.labor)}</td>
                  <td className="num">{r.docs ? money(r.avgTicket) : "—"}</td>
                  <td className="num">{r.waitDays === null ? "—" : `${String(r.waitDays).replace(".", ",")} g`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted kpi-note">Parça marjı = (parça satışı − satılan parçaların alışı) ÷ parça satışı. %25'in altı sarı görünür. Bekleme: ön tespit açıldıktan parçaya "geldi" işareti konana kadar geçen ortalama gün.</p>
      </section>
    </>
  );
}

// ------------------------------------------------------------------ Sızıntı
function LeakTab() {
  const { data } = useApp();
  const [days, setDays] = useState("30");
  const [limit, setLimit] = useState(15);
  const from = periodKey("daily", new Date(Date.now() - Number(days) * DAY));
  const markup = Number(data.settings?.find((x) => x.id === "pricing")?.policy?.bands?.slice(-1)?.[0]?.markup) || 42;
  const r = useMemo(() => leakScan(data.issues, { from, markup, discountLimit: limit }), [data.issues, from, markup, limit]);
  const totalLeak = r.totals.underPriced + r.totals.belowCost + r.totals.highDiscount;
  return (
    <>
      <section className="panel pad leak-head">
        <div>
          <h3>Para nereden kaçıyor?</h3>
          <p className="muted">Kural: KDV hariç alış × {(1 + markup / 100).toFixed(2).replace(".", ",")}. Bu oranın altında satılan parçalar, yüksek iskontolar, işçiliksiz satışlar ve iptaller.</p>
        </div>
        <div className="joined-btns">
          <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Dönem"><option value="7">Son 7 gün</option><option value="30">Son 30 gün</option><option value="90">Son 90 gün</option><option value="365">Son 1 yıl</option></select>
          <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} aria-label="İskonto sınırı"><option value={10}>İskonto ≥ %10</option><option value={15}>İskonto ≥ %15</option><option value={20}>İskonto ≥ %20</option><option value={30}>İskonto ≥ %30</option></select>
        </div>
      </section>
      <div className="stats-row">
        <Stat label="Tahmini kaçak" value={moneyShort(totalLeak)} sub={`${r.totals.docs} satış belgesi tarandı`} tone={totalLeak > 0 ? "bad" : "ok"} style={{ "--i": 0 }} />
        <Stat label="Kuralın altında satış" value={moneyShort(r.totals.underPriced)} sub={`${r.underPriced.length} kalem`} tone={r.underPriced.length ? "warn" : "ok"} style={{ "--i": 1 }} />
        <Stat label="Zararına satış" value={moneyShort(r.totals.belowCost)} sub={`${r.belowCost.length} kalem · alışın altında`} tone={r.belowCost.length ? "bad" : "ok"} style={{ "--i": 2 }} />
        <Stat label="Yüksek iskonto" value={moneyShort(r.totals.highDiscount)} sub={`${r.highDiscount.length} kalem · verilen indirim`} tone={r.highDiscount.length ? "warn" : "ok"} style={{ "--i": 3 }} />
        <Stat label="İşçiliksiz satış" value={r.totals.noLaborDocs} sub="parça var, işçilik yok" tone={r.totals.noLaborDocs ? "warn" : "ok"} style={{ "--i": 4 }} />
        <Stat label="İptal" value={moneyShort(r.totals.cancelled)} sub={`${r.cancelled.length} belge`} style={{ "--i": 5 }} />
      </div>
      <LeakTable title="Zararına satılan parçalar" hint="Satış tutarı alış maliyetinin altında." rows={r.belowCost} cols={["Belge", "Parça", "Adet", "Alış", "Satış", "Kural", "Kayıp"]} render={(x) => [<DocCell x={x} />, <PartCell x={x} />, qty(x.qty), money(x.cost), money(x.net), money(x.target), <b className="bad">{money(x.lost)}</b>]} />
      <LeakTable title="Kuralın altında satılan parçalar" hint={`×${(1 + markup / 100).toFixed(2).replace(".", ",")} ile hesaplanan tutardan düşük satılanlar.`} rows={r.underPriced} cols={["Belge", "Parça", "Adet", "Alış", "Satış", "Kural", "Eksik"]} render={(x) => [<DocCell x={x} />, <PartCell x={x} />, qty(x.qty), money(x.cost), money(x.net), money(x.target), <b className="warn">{money(x.lost)}</b>]} />
      <LeakTable title={`İskontosu %${limit} ve üstü olanlar`} hint="eDMS liste fiyatından verilen indirim." rows={r.highDiscount} cols={["Belge", "Parça", "İskonto", "Liste", "Satış", "Verilen"]} render={(x) => [<DocCell x={x} />, <PartCell x={x} />, `%${qty(x.discountPct)}`, money(x.list), money(x.net), <b className="warn">{money(x.given)}</b>]} />
      <LeakTable title="İşçiliği yazılmamış satışlar" hint="Parça satılmış ama belgede işçilik yok. Gerçekten tezgâh satışı mı, yoksa işçilik unutuldu mu?" rows={r.noLabor} cols={["Belge", "Müşteri", "Parça tutarı"]} render={(x) => [<DocCell x={x} />, x.customer || "—", money(x.partsNet)]} />
      <LeakTable title="İptal edilen belgeler" hint="" rows={r.cancelled} cols={["Belge", "Tutar"]} render={(x) => [<DocCell x={x} />, money(x.net)]} />
    </>
  );
}

const DocCell = ({ x }) => <span className="leak-doc"><strong className="mono">{x.no}</strong><small>{dateLabel(x.date)}{x.plate ? ` · ${x.plate}` : ""}</small></span>;
const PartCell = ({ x }) => <span className="leak-doc"><strong className="mono">{x.sku}</strong><small>{x.name}</small></span>;

function LeakTable({ title, hint, rows, cols, render }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return <section className="panel pad leak-ok"><Icon name="check" size={16} /><span><b>{title}:</b> sorun yok.</span></section>;
  const shown = all ? rows : rows.slice(0, 10);
  return (
    <section className="panel table-panel">
      <div className="panel-head pad-x"><h3>{title} <small className="muted">{rows.length}</small></h3>{hint ? <span className="muted">{hint}</span> : null}</div>
      <div className="table-scroll">
        <table className="table compact">
          <thead><tr>{cols.map((c, i) => <th key={c} className={i > 1 ? "num" : ""}>{c.toLocaleUpperCase("tr")}</th>)}</tr></thead>
          <tbody>{shown.map((x, idx) => <tr key={`${x.docId}-${x.sku || ""}-${idx}`}>{render(x).map((cell, i) => <td key={i} className={i > 1 ? "num" : ""}>{cell}</td>)}</tr>)}</tbody>
        </table>
      </div>
      {rows.length > 10 ? <button type="button" className="link-btn more-btn" onClick={() => setAll(!all)}>{all ? "Daha az göster" : `Tümünü göster (${rows.length})`}</button> : null}
    </section>
  );
}

// ------------------------------------------------------------------ A/B/C
function AbcTab() {
  const { data, go } = useApp();
  const [days, setDays] = useState(90);
  const [cls, setCls] = useState("all");
  const [q, setQ] = useState("");
  const r = useMemo(() => abcTurnover(data.items, data.issues, { days }), [data.items, data.issues, days]);
  const ql = q.trim().toLocaleLowerCase("tr");
  const list = r.rows.filter((x) => (cls === "all" ? true : cls === "dead" ? x.stock > 0 && x.soldQty <= 0 : cls === "grow" ? x.advice.text.includes("artır") : x.cls === cls))
    .filter((x) => !ql || `${x.sku} ${x.name} ${x.category}`.toLocaleLowerCase("tr").includes(ql));
  const sum = Object.fromEntries(r.summary.map((s) => [s.cls, s]));
  const grow = r.rows.filter((x) => x.advice.text.includes("artır")).length;
  return (
    <>
      <section className="panel pad leak-head">
        <div>
          <h3>Rafta ne durmalı?</h3>
          <p className="muted"><b>A</b>: satış tutarının ilk %80'ini getiren parçalar (rafta tut). <b>B</b>: sonraki %15 (az tut). <b>C</b>: kalan (sipariş üzerine al). Devir hızı: rafta bekleyen stok yılda kaç kez satılıp yenileniyor.</p>
        </div>
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Dönem"><option value={30}>Son 30 gün satışları</option><option value={90}>Son 90 gün satışları</option><option value={180}>Son 180 gün satışları</option><option value={365}>Son 1 yıl satışları</option></select>
      </section>
      <div className="stats-row">
        {["A", "B", "C"].map((c, i) => <Stat key={c} label={`${c} sınıfı`} value={`${sum[c].count} parça`} sub={`satış ${moneyShort(sum[c].soldNet)} · rafta ${moneyShort(sum[c].stockValue)}`} tone={c === "A" ? "ok" : ""} style={{ "--i": i }} />)}
        <Stat label="Hiç satılmayan stok" value={moneyShort(r.deadValue)} sub={`${r.dead.length} parça rafta para bağlıyor`} tone={r.dead.length ? "bad" : "ok"} style={{ "--i": 3 }} />
        <Stat label="Stoğu artırılmalı" value={grow} sub="hızlı dönüyor, 2 haftadan az kaldı" tone={grow ? "warn" : "ok"} style={{ "--i": 4 }} />
      </div>
      <section className="panel table-panel">
        <div className="panel-head pad-x abc-filter">
          <div className="chips">
            {[["all", "Tümü"], ["A", "A"], ["B", "B"], ["C", "C"], ["grow", "Stoğu artır"], ["dead", "Hiç satılmayan"]].map(([id, label]) => <button key={id} type="button" className={`chip ${cls === id ? "on" : ""}`} onClick={() => setCls(id)}>{label}</button>)}
          </div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Kod, ad veya kategori ara" aria-label="Ara" />
        </div>
        {list.length ? (
          <div className="table-scroll">
            <table className="table compact">
              <thead><tr><th>SINIF</th><th>PARÇA</th><th className="num">SATILAN</th><th className="num">SATIŞ TUTARI</th><th className="num">STOK</th><th className="num">RAFTAKİ DEĞER</th><th className="num">YETER</th><th className="num">DEVİR / YIL</th><th>ÖNERİ</th></tr></thead>
              <tbody>
                {list.slice(0, 250).map((x) => (
                  <tr key={x.id} className="clickable" onClick={() => go("stok", { itemId: x.id })}>
                    <td><span className={`abc-badge abc-${x.cls}`}>{x.cls}</span></td>
                    <td><span className="leak-doc"><strong className="mono">{x.sku}</strong><small>{x.name}{x.category ? ` · ${x.category}` : ""}</small></span></td>
                    <td className="num">{qty(x.soldQty)}</td>
                    <td className="num">{money(x.soldNet)}</td>
                    <td className="num">{qty(x.stock)}</td>
                    <td className="num">{money(x.stockValue)}</td>
                    <td className="num">{x.cover === null ? "—" : `${x.cover} gün`}</td>
                    <td className="num">{x.turnover === null ? "—" : `${String(x.turnover).replace(".", ",")}×`}</td>
                    <td><span className={`pill ${x.advice.tone ? `is-${x.advice.tone}` : ""}`}>{x.advice.text}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty icon="box" title="Bu filtrede parça yok" text="Başka bir sınıf seçin." />}
        {list.length > 250 ? <p className="muted pad-x">İlk 250 gösteriliyor; aramayı daraltın.</p> : null}
      </section>
    </>
  );
}

// ------------------------------------------------------------------ Alacak
const REC_TYPES = { filo: "Filo", sigorta: "Sigorta", cari: "Cari / bireysel" };
const blankRec = () => ({ party: "", type: "filo", docNo: "", plate: "", amount: "", paidAmount: "", date: todayStr(), dueDate: periodKey("daily", new Date(Date.now() + 30 * DAY)), approvalCode: "", note: "" });

function ReceivablesTab() {
  const { data, store, run } = useApp();
  const [edit, setEdit] = useState(null);
  const [show, setShow] = useState("open");
  const [q, setQ] = useState("");
  const all = (data.mgmt || []).filter((x) => x.kind === "receivable" && !x.archived);
  const s = receivableSummary(all);
  const today = todayStr();
  const ql = q.trim().toLocaleLowerCase("tr");
  const order = { overdue: 0, soon: 1, open: 2, paid: 3 };
  const list = all.map((r) => ({ ...r, st: receivableState(r, today) }))
    .filter((r) => (show === "open" ? r.st !== "paid" : show === "paid" ? r.st === "paid" : true))
    .filter((r) => !ql || `${r.party} ${r.docNo} ${r.plate} ${r.approvalCode}`.toLocaleLowerCase("tr").includes(ql))
    .sort((a, b) => order[a.st] - order[b.st] || String(a.dueDate).localeCompare(String(b.dueDate)));
  const byParty = useMemo(() => {
    const m = new Map();
    all.filter((r) => !r.paid).forEach((r) => m.set(r.party, (m.get(r.party) || 0) + Math.max(0, r.amount - (r.paidAmount || 0))));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [all]);
  const save = async (form) => {
    const ok = await run(() => store.saveMgmt("receivable", { ...form, amount: toAmount(form.amount), paidAmount: toAmount(form.paidAmount) }), form.id ? "Alacak güncellendi." : "Alacak eklendi.");
    if (ok) setEdit(null);
  };
  const markPaid = (r) => run(() => store.saveMgmt("receivable", { ...r, paid: !r.paid, paidAmount: !r.paid ? r.amount : r.paidAmount }), r.paid ? "Tahsilat geri alındı." : `${r.party}: tahsil edildi.`);
  return (
    <>
      <div className="stats-row">
        <Stat label="Açık alacak" value={moneyShort(s.open)} sub={`${s.openCount} kayıt`} style={{ "--i": 0 }} />
        <Stat label="Vadesi geçmiş" value={moneyShort(s.overdue)} sub={s.overdueCount ? `${s.overdueCount} kayıt · ara!` : "yok"} tone={s.overdue ? "bad" : "ok"} style={{ "--i": 1 }} />
        <Stat label="7 gün içinde vadesi dolan" value={moneyShort(s.soon)} sub={`${s.soonCount} kayıt`} tone={s.soon ? "warn" : ""} style={{ "--i": 2 }} />
        {byParty.length ? <div className="stat party-stat" style={{ "--i": 3 }}><span>En çok borcu olan</span>{byParty.map(([p, v]) => <p key={p}><b>{p}</b><span>{moneyShort(v)}</span></p>)}</div> : null}
      </div>
      <section className="panel table-panel">
        <div className="panel-head pad-x abc-filter">
          <div className="chips">
            {[["open", "Açık"], ["paid", "Tahsil edilen"], ["all", "Tümü"]].map(([id, label]) => <button key={id} type="button" className={`chip ${show === id ? "on" : ""}`} onClick={() => setShow(id)}>{label}</button>)}
          </div>
          <div className="joined-btns">
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Cari, fatura no, plaka, onay kodu" aria-label="Ara" />
            <Button variant="primary" icon="plus" onClick={() => setEdit(blankRec())}>Alacak ekle</Button>
          </div>
        </div>
        {list.length ? (
          <div className="table-scroll">
            <table className="table compact">
              <thead><tr><th>DURUM</th><th>CARİ / FİLO</th><th>BELGE</th><th>ONAY KODU</th><th className="num">TUTAR</th><th className="num">KALAN</th><th className="num">VADE</th><th /></tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id} className={r.st === "overdue" ? "is-bad" : ""}>
                    <td><span className={`pill ${r.st === "overdue" ? "is-bad" : r.st === "soon" ? "is-warn" : r.st === "paid" ? "is-ok" : ""}`}>{RECEIVABLE_STATE[r.st]}{r.st === "overdue" ? ` · ${daysLate(r, today)} gün` : ""}</span></td>
                    <td><span className="leak-doc"><strong>{r.party}</strong><small>{REC_TYPES[r.type] || r.type}{r.plate ? ` · ${r.plate}` : ""}</small></span></td>
                    <td className="mono">{r.docNo || "—"}<small className="muted"> {r.date ? dateLabel(r.date) : ""}</small></td>
                    <td className="mono">{r.approvalCode || <span className="warn">yok</span>}</td>
                    <td className="num">{money(r.amount)}</td>
                    <td className="num strong">{money(r.paid ? 0 : Math.max(0, r.amount - (r.paidAmount || 0)))}</td>
                    <td className="num">{r.dueDate ? dateLabel(r.dueDate) : "—"}</td>
                    <td className="row-actions">
                      <button type="button" className="link-btn" onClick={() => markPaid(r)}>{r.paid ? "Geri al" : "Tahsil edildi"}</button>
                      <button type="button" className="icon-btn sm" onClick={() => setEdit({ ...r, amount: amountText(r.amount), paidAmount: r.paidAmount ? amountText(r.paidAmount) : "" })} aria-label="Düzenle"><Icon name="edit" size={14} /></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <Empty icon="receipt" title={all.length ? "Bu filtrede kayıt yok" : "Henüz alacak kaydı yok"} text="Vadeli kestiğin filo, sigorta veya cari faturaları ekle; vadesi yaklaşınca ve geçince burada kırmızı görünür." action={<Button variant="primary" icon="plus" onClick={() => setEdit(blankRec())}>Alacak ekle</Button>} />}
      </section>
      {edit ? <ReceivableForm initial={edit} onClose={() => setEdit(null)} onSave={save} onArchive={edit.id ? () => run(() => store.saveMgmt("receivable", { ...edit, amount: toAmount(edit.amount), paidAmount: toAmount(edit.paidAmount), archived: true }), "Kayıt kaldırıldı.").then((ok) => ok && setEdit(null)) : null} /> : null}
    </>
  );
}

function ReceivableForm({ initial, onClose, onSave, onArchive }) {
  const [f, setF] = useState(initial);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const parties = [...new Set(((useApp().data.mgmt) || []).filter((x) => x.kind === "receivable").map((x) => x.party))];
  return (
    <Modal title={initial.id ? "Alacağı düzenle" : "Yeni alacak"} subtitle="Vadeli kesilen filo / sigorta / cari faturası" onClose={onClose}
      footer={<>{onArchive ? <button type="button" className="link-btn danger" onClick={onArchive}>Kaydı kaldır</button> : <span />}<Button variant="primary" icon="check" onClick={() => onSave(f)}>Kaydet</Button></>}>
      <div className="form-grid cols-2">
        <Field label="Cari / filo adı"><input value={f.party} onChange={set("party")} list="rec-parties" autoFocus /></Field>
        <datalist id="rec-parties">{parties.map((p) => <option key={p} value={p} />)}</datalist>
        <Field label="Tür"><select value={f.type} onChange={set("type")}>{Object.entries(REC_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Fatura / belge no"><input value={f.docNo} onChange={set("docNo")} /></Field>
        <Field label="Plaka"><input value={f.plate} onChange={set("plate")} /></Field>
        <Field label="Tutar (KDV dahil)"><input inputMode="decimal" value={f.amount} onChange={set("amount")} onBlur={(e) => e.target.value && setF({ ...f, amount: amountText(toAmount(e.target.value)) })} /></Field>
        <Field label="Tahsil edilen (kısmi)" hint="boş bırakılabilir"><input inputMode="decimal" value={f.paidAmount} onChange={set("paidAmount")} onBlur={(e) => e.target.value && setF({ ...f, paidAmount: amountText(toAmount(e.target.value)) })} /></Field>
        <Field label="Fatura tarihi"><input type="date" value={f.date} onChange={set("date")} /></Field>
        <Field label="Vade tarihi"><input type="date" value={f.dueDate} onChange={set("dueDate")} /></Field>
        <Field label="Onay kodu / protokol no" hint="filo onay kodu, POS işlem no"><input value={f.approvalCode} onChange={set("approvalCode")} /></Field>
        <Field label="Not"><input value={f.note} onChange={set("note")} /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Zimmet
const blankAsset = (holder = "") => ({ name: "", code: "", holder, state: "ok", note: "" });

function AssetsTab() {
  const { data, store, run } = useApp();
  const [edit, setEdit] = useState(null);
  const all = (data.mgmt || []).filter((x) => x.kind === "asset" && !x.archived);
  const holders = [...new Set(all.map((a) => a.holder || "Atölye (ortak)"))].sort((a, b) => a.localeCompare(b, "tr"));
  const problems = all.filter((a) => a.state && a.state !== "ok");
  const setState = (a, state) => run(() => store.saveMgmt("asset", { ...a, state }), `${a.name}: ${ASSET_STATE[state]}`);
  const save = async (form) => { const ok = await run(() => store.saveMgmt("asset", form), form.id ? "Zimmet güncellendi." : "Zimmet eklendi."); if (ok) setEdit(null); };
  return (
    <>
      <div className="stats-row">
        <Stat label="Zimmetli takım / cihaz" value={all.length} sub={`${holders.length} kişi / yer`} style={{ "--i": 0 }} />
        <Stat label="Eksik / bozuk / tamirde" value={problems.length} sub={problems.slice(0, 3).map((a) => a.name).join(", ") || "sorun yok"} tone={problems.length ? "bad" : "ok"} style={{ "--i": 1 }} />
        <div className="stat-action" style={{ "--i": 2 }}><Button variant="primary" icon="plus" onClick={() => setEdit(blankAsset())}>Zimmet ekle</Button></div>
      </div>
      {holders.length ? (
        <div className="asset-grid">
          {holders.map((h) => (
            <section key={h} className="panel pad">
              <div className="panel-head"><h3>{h}</h3><button type="button" className="link-btn" onClick={() => setEdit(blankAsset(h === "Atölye (ortak)" ? "" : h))}>+ ekle</button></div>
              <ul className="asset-list">
                {all.filter((a) => (a.holder || "Atölye (ortak)") === h).sort((a, b) => a.name.localeCompare(b.name, "tr")).map((a) => (
                  <li key={a.id} className={`st-${a.state || "ok"}`}>
                    <span><strong>{a.name}</strong><small>{[a.code, a.note].filter(Boolean).join(" · ")}{a.stateAt && a.state !== "ok" ? ` · ${shortTime(a.stateAt)}` : ""}</small></span>
                    <select value={a.state || "ok"} onChange={(e) => setState(a, e.target.value)} aria-label="Durum">{Object.entries(ASSET_STATE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
                    <button type="button" className="icon-btn sm" onClick={() => setEdit(a)} aria-label="Düzenle"><Icon name="edit" size={13} /></button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : <section className="panel pad"><Empty icon="users" title="Henüz zimmet yok" text="Ustalara verilen takım ve cihazları ekle (ör. tork anahtarı, DiagBox, akü test cihazı). Eksik ya da bozuk olunca durumunu değiştir." action={<Button variant="primary" icon="plus" onClick={() => setEdit(blankAsset())}>Zimmet ekle</Button>} /></section>}
      {edit ? <AssetForm initial={edit} holders={holders.filter((h) => h !== "Atölye (ortak)")} onClose={() => setEdit(null)} onSave={save} onArchive={edit.id ? () => run(() => store.saveMgmt("asset", { ...edit, archived: true }), "Zimmet kaldırıldı.").then((ok) => ok && setEdit(null)) : null} /> : null}
    </>
  );
}

function AssetForm({ initial, holders, onClose, onSave, onArchive }) {
  const [f, setF] = useState(initial);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={initial.id ? "Zimmeti düzenle" : "Yeni zimmet"} onClose={onClose}
      footer={<>{onArchive ? <button type="button" className="link-btn danger" onClick={onArchive}>Zimmeti kaldır</button> : <span />}<Button variant="primary" icon="check" onClick={() => onSave(f)}>Kaydet</Button></>}>
      <div className="form-grid cols-2">
        <Field label="Takım / cihaz"><input value={f.name} onChange={set("name")} placeholder="ör. DiagBox tableti" autoFocus /></Field>
        <Field label="Seri / demirbaş no"><input value={f.code} onChange={set("code")} /></Field>
        <Field label="Zimmetli kişi" hint="boşsa atölye ortak"><input value={f.holder} onChange={set("holder")} list="asset-holders" /></Field>
        <datalist id="asset-holders">{holders.map((h) => <option key={h} value={h} />)}</datalist>
        <Field label="Durum"><select value={f.state} onChange={set("state")}>{Object.entries(ASSET_STATE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Not" className="span-2"><input value={f.note} onChange={set("note")} /></Field>
      </div>
    </Modal>
  );
}

