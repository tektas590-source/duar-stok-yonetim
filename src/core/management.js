// Yönetim: günlük/haftalık/aylık rutin, haftalık KPI, sızıntı taraması,
// A/B/C devir hızı, alacak/vade ve zimmet hesapları. Saf fonksiyonlar.
import { round } from "./format.js";

const DAY = 86400000;
const dayKey = (d) => new Date(d).toISOString().slice(0, 10);

// ---------------------------------------------------------------- Rutinler
export const ROUTINES = {
  daily: {
    label: "Günlük",
    hint: "Her gün sıfırlanır",
    groups: [
      { title: "Açılış · 08:30–09:15", items: [
        ["d-randevu", "Randevu ve lift planı yapıldı"],
        ["d-parca", "Bugünkü araçların parçaları (şasi/VIN ile) rafta veya tedarikte hazır mı kontrol edildi"],
        ["d-ontespit", "Ön tespitte bekleyen parçalar ve gelen faturalar işaretlendi"],
      ] },
      { title: "Gün içi", items: [
        ["d-onay", "Onaysız işe geçilmedi; filo/sigorta/bireysel onaylar yazılı veya sistemde kayıtlı"],
        ["d-teklif", "Tekliflerde zorunlu / önerilen ayrımı yapıldı"],
      ] },
      { title: "Kapanış · 17:30–18:30", items: [
        ["d-isemri", "Açık iş emirleri kontrol edildi"],
        ["d-fatura", "Efes Pro / eDMS entegrasyon ve fatura retleri bugün çözüldü"],
        ["d-pos", "Kasa / POS belgeleri İşlem No ve Onay Kodu ile eşleştirildi"],
        ["d-stok", "Bugünün alış ve satış faturaları sisteme işlendi"],
      ] },
    ],
  },
  weekly: {
    label: "Haftalık",
    hint: "Cuma / cumartesi",
    groups: [
      { title: "Stok ve alacak", items: [
        ["w-kritik", "Kritik stok ve devir hızı raporu incelendi (A/B/C sekmesi)"],
        ["w-hizli", "Hızlı dönenler (filtre, balata, yağ, 1.2 PureTech dağıtım seti) sipariş edildi"],
        ["w-alacak", "Vadesi yaklaşan ve geciken filo/cari alacaklar arandı"],
        ["w-sizinti", "Sızıntı taraması gözden geçirildi"],
      ] },
      { title: "Atölye", items: [
        ["w-zimmet", "Personel zimmet kontrolü yapıldı"],
        ["w-duzen", "Atölye düzeni ve iş güvenliği turu atıldı"],
      ] },
    ],
  },
  monthly: {
    label: "Aylık",
    hint: "Ay sonu kapanışı",
    groups: [
      { title: "Kapanış", items: [
        ["m-saat", "İşçilik saat doluluğu ile faturalanan saat karşılaştırıldı"],
        ["m-marj", "Parça marjı, iskonto kaçakları ve iade/ıskarta oranları incelendi"],
        ["m-filo", "Filo mutabakatları yapıldı"],
        ["m-tedarik", "Tedarikçi mutabakatları yapıldı"],
      ] },
    ],
  },
};

// ISO hafta: "2026-W51"
export function weekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / DAY + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

export function periodKey(period, date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  if (period === "weekly") return weekKey(date);
  if (period === "monthly") return local.toISOString().slice(0, 7);
  return local.toISOString().slice(0, 10);
}

export const routineDocId = (period, key) => `routine_${period}_${key}`;

export function routineProgress(period, doc) {
  const all = ROUTINES[period].groups.flatMap((g) => g.items.map(([id]) => id));
  const done = all.filter((id) => doc?.checks?.[id]?.done).length;
  return { done, total: all.length, pct: all.length ? Math.round((done / all.length) * 100) : 0 };
}

// ---------------------------------------------------------------- Sızıntı
// Kuralın altında satılan parçalar, yüksek iskonto, işçiliksiz satış, iptaller.
export function leakScan(issues, { from, to, markup = 42, tolerance = 2, discountLimit = 15 } = {}) {
  const inRange = (d) => (!from || String(d.date) >= from) && (!to || String(d.date) <= to);
  const docs = (issues || []).filter(inRange);
  const active = docs.filter((d) => !d.cancelled);
  const underPriced = [];
  const belowCost = [];
  const highDiscount = [];
  const noLabor = [];
  active.forEach((d) => {
    (d.lines || []).forEach((l) => {
      const q = Number(l.qty) || 0;
      const cost = Number(l.cost) || 0;
      const net = Number(l.net) || 0;
      if (q > 0 && cost > 0) {
        const target = cost * (1 + markup / 100);
        const ratio = net / cost;
        const row = { docId: d.id, no: d.no, date: d.date, plate: d.plate, sku: l.sku, name: l.name, qty: q, net, cost, target: round(target), ratio: round(ratio, 3), lost: round(target - net) };
        if (net < cost) belowCost.push(row);
        else if (net < target * (1 - tolerance / 100)) underPriced.push(row);
      }
      const disc = Number(l.discountPct) || 0;
      if (disc >= discountLimit) {
        const list = Number(l.unitPrice) * q;
        highDiscount.push({ docId: d.id, no: d.no, date: d.date, plate: d.plate, sku: l.sku, name: l.name, discountPct: disc, list: round(list), net, given: round(list - net) });
      }
    });
    const partsNet = Number(d.totals?.partsNet) || 0;
    const laborNet = Number(d.totals?.laborNet) || 0;
    if (partsNet > 0 && laborNet <= 0) noLabor.push({ docId: d.id, no: d.no, date: d.date, plate: d.plate, customer: d.customer, partsNet });
  });
  const cancelled = docs.filter((d) => d.cancelled).map((d) => ({ docId: d.id, no: d.no, date: d.date, plate: d.plate, net: Number(d.totals?.net) || 0 }));
  const sum = (list, k) => round(list.reduce((s, x) => s + (Number(x[k]) || 0), 0));
  const byLost = (a, b) => b.lost - a.lost;
  return {
    underPriced: underPriced.sort(byLost),
    belowCost: belowCost.sort(byLost),
    highDiscount: highDiscount.sort((a, b) => b.given - a.given),
    noLabor: noLabor.sort((a, b) => b.partsNet - a.partsNet),
    cancelled,
    totals: {
      underPriced: sum(underPriced, "lost"),
      belowCost: sum(belowCost, "lost"),
      highDiscount: sum(highDiscount, "given"),
      noLaborDocs: noLabor.length,
      cancelled: sum(cancelled, "net"),
      docs: active.length,
    },
  };
}

// ---------------------------------------------------------------- KPI
// Son `weeks` haftanın ciro, parça marjı, işçilik, belge sayısı ve parça bekleme süresi.
export function weeklyKpis(issues, plans, { weeks = 8, now = new Date() } = {}) {
  const keys = [];
  for (let i = weeks - 1; i >= 0; i -= 1) keys.push(weekKey(new Date(now.getTime() - i * 7 * DAY)));
  const rows = new Map(keys.map((k) => [k, { week: k, sales: 0, partSales: 0, partCost: 0, labor: 0, profit: 0, docs: 0, waitSum: 0, waitN: 0 }]));
  (issues || []).forEach((d) => {
    if (d.cancelled || !d.date) return;
    const r = rows.get(weekKey(new Date(`${d.date}T12:00:00`)));
    if (!r) return;
    const t = d.totals || {};
    r.sales += Number(t.net) || 0;
    r.partSales += (Number(t.net) || 0) - (Number(t.laborNet) || 0);
    r.partCost += Number(t.cost) || 0;
    r.labor += Number(t.laborNet) || 0;
    r.profit += Number(t.profit) || 0;
    r.docs += 1;
  });
  (plans || []).forEach((p) => {
    (p.lines || []).forEach((l) => {
      if (!l.arrivedAt || !p.createdAt) return;
      const r = rows.get(weekKey(new Date(l.arrivedAt)));
      if (!r) return;
      const days = (new Date(l.arrivedAt) - new Date(p.createdAt)) / DAY;
      if (days >= 0) { r.waitSum += days; r.waitN += 1; }
    });
  });
  return keys.map((k) => {
    const r = rows.get(k);
    const partProfit = r.profit - r.labor;
    return {
      week: k, docs: r.docs,
      sales: round(r.sales), labor: round(r.labor), profit: round(r.profit), partSales: round(r.partSales), partProfit: round(partProfit),
      partMargin: r.partSales > 0 ? round((partProfit / r.partSales) * 100, 1) : null,
      avgTicket: r.docs ? round(r.sales / r.docs) : 0,
      waitDays: r.waitN ? round(r.waitSum / r.waitN, 1) : null,
    };
  });
}

export function weekRangeLabel(key) {
  const [y, w] = key.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = new Date(jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * DAY + (w - 1) * 7 * DAY);
  const sunday = new Date(monday.getTime() + 6 * DAY);
  const f = (d) => `${d.getUTCDate()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `${f(monday)}–${f(sunday)}`;
}

// ---------------------------------------------------------------- A/B/C devir hızı
// Satış tutarına göre A (ilk %80), B (%80–95), C (kalan). Devir hızı: dönemde
// satılan maliyet / ortalama stok değeri, yıllığa çevrilmiş.
export function abcTurnover(items, issues, { days = 90, now = new Date() } = {}) {
  const from = dayKey(now.getTime() - days * DAY);
  const sold = new Map();
  (issues || []).forEach((d) => {
    if (d.cancelled || String(d.date) < from) return;
    (d.lines || []).forEach((l) => {
      if (!l.itemId) return;
      const s = sold.get(l.itemId) || { qty: 0, net: 0, cost: 0, docs: 0, last: "" };
      s.qty += Number(l.qty) || 0; s.net += Number(l.net) || 0; s.cost += Number(l.cost) || 0; s.docs += 1;
      if (String(d.date) > s.last) s.last = String(d.date);
      sold.set(l.itemId, s);
    });
  });
  const list = (items || []).filter((i) => !i.archived).map((i) => {
    const s = sold.get(i.id) || { qty: 0, net: 0, cost: 0, docs: 0, last: "" };
    const stock = Math.max(0, Number(i.stock) || 0);
    const stockValue = round(stock * (Number(i.cost) || 0));
    const daily = s.qty / days;
    const turnover = stockValue > 0 ? round((s.cost / stockValue) * (365 / days), 1) : null;
    return { id: i.id, sku: i.sku, name: i.name, category: i.category || "", stock, minimum: Number(i.minimum) || 0, stockValue, soldQty: round(s.qty, 3), soldNet: round(s.net), soldCost: round(s.cost), docs: s.docs, last: s.last, cover: daily > 0 ? Math.floor(stock / daily) : null, turnover };
  });
  const ranked = [...list].sort((a, b) => b.soldNet - a.soldNet);
  const total = ranked.reduce((s, x) => s + x.soldNet, 0);
  let run = 0;
  ranked.forEach((x) => {
    x.cls = !total || x.soldNet <= 0 ? "C" : run / total < 0.8 ? "A" : run / total < 0.95 ? "B" : "C";
    run += x.soldNet;
    x.advice = adviceFor(x);
  });
  const summary = ["A", "B", "C"].map((cls) => {
    const g = ranked.filter((x) => x.cls === cls);
    return { cls, count: g.length, soldNet: round(g.reduce((s, x) => s + x.soldNet, 0)), stockValue: round(g.reduce((s, x) => s + x.stockValue, 0)) };
  });
  const dead = ranked.filter((x) => x.stock > 0 && x.soldQty <= 0);
  return { rows: ranked, summary, dead, deadValue: round(dead.reduce((s, x) => s + x.stockValue, 0)), days };
}

function adviceFor(x) {
  if (x.stock > 0 && x.soldQty <= 0) return { tone: "bad", text: "Hiç satılmadı · iade / kampanya" };
  if (x.cls === "A" && (x.stock <= 0 || (x.cover !== null && x.cover < 14))) return { tone: "warn", text: "Hızlı dönüyor · stoğu artır" };
  if (x.cls === "A") return { tone: "ok", text: "Rafta tut" };
  if (x.cls === "B") return { tone: "ok", text: "Az miktar tut" };
  if (x.stock > 1 && x.cover !== null && x.cover > 120) return { tone: "warn", text: "Fazla stok · sipariş üzerine al" };
  return { tone: "", text: "Sipariş üzerine al" };
}

// ---------------------------------------------------------------- Alacak / vade
export function receivableState(r, today = dayKey(Date.now())) {
  if (r.paid) return "paid";
  if (!r.dueDate) return "open";
  if (r.dueDate < today) return "overdue";
  const days = (new Date(r.dueDate) - new Date(today)) / DAY;
  return days <= 7 ? "soon" : "open";
}

export const RECEIVABLE_STATE = { overdue: "Gecikti", soon: "Vadesi yaklaşıyor", open: "Açık", paid: "Tahsil edildi" };

export function receivableSummary(list, today) {
  const out = { open: 0, overdue: 0, soon: 0, overdueCount: 0, soonCount: 0, openCount: 0 };
  (list || []).filter((r) => !r.archived).forEach((r) => {
    const st = receivableState(r, today);
    if (st === "paid") return;
    const amt = Math.max(0, (Number(r.amount) || 0) - (Number(r.paidAmount) || 0));
    out.open += amt; out.openCount += 1;
    if (st === "overdue") { out.overdue += amt; out.overdueCount += 1; }
    if (st === "soon") { out.soon += amt; out.soonCount += 1; }
  });
  return { ...out, open: round(out.open), overdue: round(out.overdue), soon: round(out.soon) };
}

export const daysLate = (r, today = dayKey(Date.now())) => (r.dueDate && !r.paid && r.dueDate < today ? Math.round((new Date(today) - new Date(r.dueDate)) / DAY) : 0);

// ---------------------------------------------------------------- Zimmet
export const ASSET_STATE = { ok: "Sağlam", missing: "Eksik", broken: "Bozuk", repair: "Tamirde" };

// ---------------------------------------------------------------- Onay
export const APPROVAL_FROM = { individual: "Bireysel", fleet: "Filo", insurance: "Sigorta" };
export const APPROVAL_VIA = { written: "Yazılı / imzalı", whatsapp: "WhatsApp", phone: "Telefon", system: "Sistem kaydı", email: "E-posta" };

// ---------------------------------------------------------------- Teklif şablonları
export const DEFAULT_TEMPLATES = [
  { id: "tpl-bakim", name: "Periyodik bakım", note: "Yağ, yağ filtresi, hava ve polen filtresi", lines: [
    { name: "Motor yağı", qty: 4.5, group: "required" }, { name: "Yağ filtresi", qty: 1, group: "required" },
    { name: "Hava filtresi", qty: 1, group: "required" }, { name: "Polen filtresi", qty: 1, group: "recommended" },
  ], labor: [{ name: "Periyodik bakım", hours: 1, group: "required" }] },
  { id: "tpl-puretech", name: "1.2 PureTech triger / dağıtım", note: "Kayış, gergi, devirdaim", lines: [
    { name: "Triger (dağıtım) seti", qty: 1, group: "required" }, { name: "Devirdaim", qty: 1, group: "required" },
    { name: "Motor yağı", qty: 3.5, group: "required" }, { name: "Yağ filtresi", qty: 1, group: "required" },
    { name: "Yağ pompası kayışı", qty: 1, group: "recommended" },
  ], labor: [{ name: "Triger seti değişimi", hours: 3.5, group: "required" }] },
  { id: "tpl-fren-on", name: "Ön fren (disk + balata)", note: "Güvenlik kalemi", lines: [
    { name: "Ön fren balatası", qty: 1, group: "required" }, { name: "Ön fren diski", qty: 2, group: "required" },
    { name: "Fren hidroliği", qty: 1, group: "recommended" },
  ], labor: [{ name: "Ön disk + balata değişimi", hours: 1.5, group: "required" }] },
  { id: "tpl-fren-arka", name: "Arka fren balata", note: "", lines: [
    { name: "Arka fren balatası", qty: 1, group: "required" },
  ], labor: [{ name: "Arka balata değişimi", hours: 0.75, group: "required" }] },
];

export const GROUP_LABEL = { required: "Zorunlu / güvenlik", recommended: "Önerilen / sonraki bakım" };
