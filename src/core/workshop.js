// Atölye: iş kartları (araç → usta → durum), süre takibi (FRT karşılaştırma),
// teslim öncesi kalite kontrol, geri dönüş, personel rolleri, danışman teklif
// dönüşü ve çırak yetkinlikleri. Saf fonksiyonlar.
import { round } from "./format.js";

const HOUR = 3600000;

// ---------------------------------------------------------------- Roller
export const ROLES = {
  yonetici: { label: "Yönetici", hint: "her şeyi görür" },
  danisman: { label: "Servis danışmanı", hint: "Raporlar ve Ayarlar hariç her şey" },
  usta: { label: "Usta", hint: "yalnız atölye; fiyat ve kâr görmez" },
  cirak: { label: "Çırak", hint: "yalnız atölye; fiyat ve kâr görmez" },
};
export const normRole = (r) => (ROLES[r] ? r : "yonetici");

// Rolün görebileceği sayfalar. null = hepsi.
const PAGE_ACCESS = {
  yonetici: null,
  danisman: ["genel", "atolye", "yonetim", "stok", "alis", "satis", "teklif", "tespit", "arac", "hareket", "sayim", "siparis"],
  usta: ["atolye"],
  cirak: ["atolye"],
};
export function canSee(role, page) {
  const list = PAGE_ACCESS[normRole(role)];
  return !list || list.includes(page);
}
export const isFloor = (role) => role === "usta" || role === "cirak";
export const homePage = (role) => (isFloor(role) ? "atolye" : "genel");

// ---------------------------------------------------------------- İş kartı
export const JOB_STATUS = {
  waiting: { label: "Bekliyor", tone: "" },
  working: { label: "İşlemde", tone: "info" },
  parts: { label: "Parça bekliyor", tone: "warn" },
  qc: { label: "Kalite kontrol", tone: "violet" },
  ready: { label: "Teslime hazır", tone: "ok" },
  delivered: { label: "Teslim edildi", tone: "" },
};
export const BOARD_COLUMNS = ["waiting", "working", "parts", "qc", "ready"];

export const QC_ITEMS = [
  ["tork", "Tekerlek ve sökülen bağlantıların torku kontrol edildi"],
  ["sizinti", "Yağ / su / fren hidroliği sızıntısı yok, seviyeler tamam"],
  ["ikaz", "Gösterge panelinde ikaz lambası yok (gerekirse arıza kodu silindi)"],
  ["eski", "Değişen eski parçalar müşteriye gösterilmek üzere ayrıldı"],
  ["test", "Test sürüşü yapıldı; ses, titreşim, fren normal"],
  ["temiz", "Koltuk kılıfı, paspas, direksiyon örtüsü alındı; araç temiz"],
];
export const qcDone = (job) => QC_ITEMS.every(([id]) => job?.qc?.checks?.[id]);
export const qcCount = (job) => QC_ITEMS.filter(([id]) => job?.qc?.checks?.[id]).length;

// Bir görevin (işçilik kalemi) çalışılan süresi, saat. Açık segment şimdiye kadar sayılır.
export function taskHours(task, now = Date.now()) {
  const ms = (task?.segments || []).reduce((s, seg) => {
    const a = new Date(seg.start).getTime();
    const b = seg.end ? new Date(seg.end).getTime() : now;
    return s + Math.max(0, b - a);
  }, 0);
  return ms / HOUR;
}
export const taskRunning = (task) => {
  const segs = task?.segments || [];
  return segs.length > 0 && !segs[segs.length - 1].end;
};
export const jobHours = (job, now) => (job?.tasks || []).reduce((s, t) => s + taskHours(t, now), 0);
export const jobFrt = (job) => (job?.tasks || []).reduce((s, t) => s + (Number(t.frt) || 0), 0);
export const jobRunning = (job) => (job?.tasks || []).some(taskRunning);

// Sayaç işlemi: başlat / durdur. Aynı anda bir kişinin tek görevi açık kalır (planlayan çağıran tarafta).
export function applyTimer(job, index, action, { now, staffId }) {
  const tasks = (job.tasks || []).map((t, i) => {
    if (i !== index) return t;
    const segs = [...(t.segments || [])];
    const open = segs.length && !segs[segs.length - 1].end;
    if (action === "start" && !open) segs.push({ start: now, staffId: staffId || null });
    if (action === "stop" && open) segs[segs.length - 1] = { ...segs[segs.length - 1], end: now };
    return { ...t, segments: segs, ...(action === "done" ? { done: true, doneAt: now } : {}), ...(action === "undone" ? { done: false, doneAt: null } : {}) };
  });
  if (action === "done") {
    const t = tasks[index];
    const segs = [...(t.segments || [])];
    if (segs.length && !segs[segs.length - 1].end) segs[segs.length - 1] = { ...segs[segs.length - 1], end: now };
    tasks[index] = { ...t, segments: segs };
  }
  // İlk başlatmada iş "işlemde"ye geçer.
  const status = action === "start" && ["waiting", "parts"].includes(job.status) ? "working" : job.status;
  return { ...job, tasks, status };
}

export function fmtHours(h) {
  if (h === null || h === undefined || Number.isNaN(h)) return "—";
  const total = Math.round(h * 60);
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return hh ? `${hh} sa ${String(mm).padStart(2, "0")} dk` : `${mm} dk`;
}

// ---------------------------------------------------------------- Personel istatistiği
// Verimlilik = FRT (standart saat) ÷ gerçek süre. %100 üstü: standarttan hızlı.
export function staffStats(staff, jobs, { from } = {}) {
  const out = new Map((staff || []).map((s) => [s.id, { id: s.id, name: s.name, role: s.role, jobs: 0, done: 0, hours: 0, frt: 0, comebacks: 0, qcFirst: 0 }]));
  (jobs || []).forEach((j) => {
    if (from && String(j.createdAt).slice(0, 10) < from) return;
    (j.tasks || []).forEach((t) => {
      const by = new Map();
      (t.segments || []).forEach((seg) => {
        const id = seg.staffId || j.assignee;
        if (!id) return;
        const ms = Math.max(0, (seg.end ? new Date(seg.end) : new Date()).getTime() - new Date(seg.start).getTime());
        by.set(id, (by.get(id) || 0) + ms / HOUR);
      });
      const totalH = [...by.values()].reduce((a, b) => a + b, 0);
      by.forEach((h, id) => {
        const r = out.get(id);
        if (!r) return;
        r.hours += h;
        if (t.done && totalH > 0) r.frt += (Number(t.frt) || 0) * (h / totalH);
      });
    });
    const a = out.get(j.assignee);
    if (a) {
      a.jobs += 1;
      if (["ready", "delivered"].includes(j.status)) a.done += 1;
      if (j.qc?.firstPass) a.qcFirst += 1;
    }
    if (j.comeback?.blame && out.get(j.comeback.blame)) out.get(j.comeback.blame).comebacks += 1;
  });
  return [...out.values()].map((r) => ({ ...r, hours: round(r.hours, 2), frt: round(r.frt, 2), efficiency: r.hours > 0.05 && r.frt > 0 ? Math.round((r.frt / r.hours) * 100) : null }));
}

// ---------------------------------------------------------------- Danışman teklif dönüşü
export function quoteConversion(quotes, { from } = {}) {
  const map = new Map();
  (quotes || []).forEach((q) => {
    if (from && String(q.createdAt).slice(0, 10) < from) return;
    const who = q.createdBy || "bilinmiyor";
    const r = map.get(who) || { who, given: 0, accepted: 0, rejected: 0, open: 0, gross: 0, acceptedGross: 0 };
    r.given += 1;
    const g = Number(q.totals?.gross) || 0;
    r.gross += g;
    if (q.status === "accepted") { r.accepted += 1; r.acceptedGross += g; } else if (q.status === "rejected") r.rejected += 1; else r.open += 1;
    map.set(who, r);
  });
  return [...map.values()].map((r) => ({ ...r, gross: round(r.gross), acceptedGross: round(r.acceptedGross), rate: r.accepted + r.rejected ? Math.round((r.accepted / (r.accepted + r.rejected)) * 100) : null })).sort((a, b) => b.given - a.given);
}

// ---------------------------------------------------------------- Çırak
export const SKILL_LEVELS = [
  { v: 0, label: "Öğrenmedi", short: "—" },
  { v: 1, label: "Usta yanında yapar", short: "1" },
  { v: 2, label: "Tek başına yapar", short: "2" },
  { v: 3, label: "Başkasına öğretir", short: "3" },
];

export const APPRENTICE_TASKS = [
  ["c-lift", "Lift altları ve zemin temizlendi, yağ lekesi kalmadı"],
  ["c-takim", "Takım dolabı düzenlendi, eksik takım ustaya bildirildi"],
  ["c-atik", "Atık yağ ve filtreler ayrı kaplara konuldu"],
  ["c-kilif", "Koltuk kılıfı, paspas, direksiyon örtüsü stoğu hazır"],
  ["c-arac", "Teslime hazır araçların içi ve dışı kontrol edildi"],
  ["c-kapanis", "Kapanışta kompresör, ışıklar, lift kapatıldı"],
];

// Çırak genel puanı: matristeki tüm işlerin seviye ortalaması (değerlendirilmemiş = 0),
// 3 üzerinden ve 100'lük olarak. jobNames: işçilik listesi.
export function apprenticeScores(staff, jobNames = []) {
  const list = (staff || []).filter((s) => s.role === "cirak" && !s.archived);
  const rows = list.map((s) => {
    const names = [...new Set([...jobNames, ...Object.keys(s.skills || {})])];
    const levels = names.map((n) => Number(s.skills?.[n]?.level) || 0);
    const avg = levels.length ? levels.reduce((a, b) => a + b, 0) / levels.length : 0;
    return { id: s.id, name: s.name, jobs: names.length, rated: levels.filter((v) => v > 0).length, solo: levels.filter((v) => v >= 2).length, avg: round(avg, 2), score: Math.round((avg / 3) * 100) };
  }).sort((a, b) => b.score - a.score);
  const team = rows.length ? Math.round(rows.reduce((t, r) => t + r.score, 0) / rows.length) : null;
  return { rows, team };
}

// Çırak görev puanı: günlük görev listesinin tamamlanma oranı.
// docs: mgmt kayıtları; günlük kayıt kimliği routine_daily_<YYYY-MM-DD>_c_<staffId>.
const localDay = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export function apprenticeTaskScores(staffId, docs, { now = new Date(), days = 7 } = {}) {
  const byId = new Map((docs || []).map((d) => [d.id, d]));
  const dayScore = (key) => {
    const d = byId.get(`routine_daily_${key}_c_${staffId}`);
    const done = APPRENTICE_TASKS.filter(([id]) => d?.checks?.[id]?.done).length;
    return Math.round((done / APPRENTICE_TASKS.length) * 100);
  };
  const history = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86400000);
    history.push({ key: localDay(d), dow: d.getDay(), score: dayScore(localDay(d)) });
  }
  // Bu hafta: pazartesiden bugüne, pazar hariç.
  const week = [];
  const dow = (now.getDay() + 6) % 7; // pazartesi = 0
  for (let i = dow; i >= 0; i -= 1) {
    const d = new Date(now.getTime() - i * 86400000);
    if (d.getDay() !== 0) week.push(dayScore(localDay(d)));
  }
  return { today: dayScore(localDay(now)), week: week.length ? Math.round(week.reduce((a, b) => a + b, 0) / week.length) : 0, history };
}

export function skillSummary(staff, jobs) {
  const list = (staff || []).filter((s) => s.role === "cirak" && !s.archived);
  return list.map((s) => {
    const levels = Object.values(s.skills || {}).map((x) => Number(x.level) || 0);
    return { id: s.id, name: s.name, total: levels.length, solo: levels.filter((v) => v >= 2).length, avg: levels.length ? round(levels.reduce((a, b) => a + b, 0) / levels.length, 1) : 0 };
  });
}
