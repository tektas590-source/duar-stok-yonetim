// İş kartında müşteri onayı: onay istemi, işlem işlem cevap, ek işte yeniden kilit,
// ıslak imza sınırı ve reddedilen güvenlik işi. Saf fonksiyonlar.
// Kilit yalnız job.gate === true olan (yeni açılan) iş kartlarında çalışır.
import { round, VAT_RATE } from "./format.js";

export const APPROVAL_DEFAULTS = { limit: 41000, year: 2026, waitHours: 2 };
export const JOB_APPROVAL_VIA = { whatsapp: "WhatsApp yazısı", written: "Islak imza", email: "E-posta", system: "Filo / sigorta sistemi" };
export const APPROVAL_STATUS = { pending: "Cevap bekleniyor", approved: "Onaylandı", partial: "Kısmi onay", rejected: "Reddedildi", cancelled: "Geçersiz" };
export const DIAG_RE = /teşhis|teshis|arıza tespit|ariza tespit|diagno/i;

export const approvalSettings = (settings) => ({ ...APPROVAL_DEFAULTS, ...((settings || []).find((s) => s.id === "approval") || {}) });

const valid = (job) => (job?.approvals || []).filter((a) => ["approved", "partial"].includes(a.status));
export const pendingApproval = (job) => (job?.approvals || []).find((a) => a.status === "pending") || null;
export const approvedTotal = (job) => round(valid(job).reduce((s, a) => s + (Number(a.answer?.total) || 0), 0));
// Telefonla verilen ön tespit onayı kilidi açmaz; yazılı kayıt gerekir.
const planOk = (job) => Boolean(job?.planApproval && job.planApproval.via !== "phone");
export const isCleared = (job) => planOk(job) || valid(job).length > 0;
export const allRefused = (job) => Boolean(job?.gate) && !pendingApproval(job) && !isCleared(job) && (job.approvals || []).some((a) => a.status === "rejected");
export const needsSign = (job) => Number(job?.signLimit) > 0 && approvedTotal(job) > Number(job.signLimit) && !(Number(job.sign?.total) >= approvedTotal(job));
export const refusedSafety = (job) => (job?.approvals || []).filter((a) => ["partial", "rejected"].includes(a.status)).flatMap((a) => a.items.filter((x) => x.safety && a.answer?.decisions?.[x.id] === false));
export const needsRefusalSign = (job) => refusedSafety(job).length > Number(job?.refusalSign?.count || 0);

// null: çalışılabilir. Metin: araca neden dokunulmaması gerektiği.
export function lockReason(job) {
  if (!job?.gate || job.status === "delivered") return null;
  if (pendingApproval(job)) return "Müşterinin cevabı bekleniyor";
  if (!isCleared(job)) {
    if (allRefused(job)) return "Müşteri işlemleri onaylamadı";
    return job.planApproval ? "Yalnız telefon onayı var; yazılı onay alınmalı" : "Müşteri onayı alınmadı";
  }
  const extra = (job.tasks || []).filter((t) => t.needsApproval && !t.done && !t.refused);
  if (extra.length) return `Ek iş onaylanmadı: ${extra.map((t) => t.name).join(", ")}`;
  if (needsSign(job)) return "Islak imza alınmalı";
  return null;
}
export function taskBlock(job, task) {
  if (task?.refused) return "Müşteri bu işi istemedi";
  if (task?.diag) return null;
  return lockReason(job);
}
export const waitingHours = (job, now = Date.now()) => { const p = pendingApproval(job); return p ? Math.max(0, (now - new Date(p.sentAt).getTime()) / 3600000) : 0; };

const amount = (v, label) => {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n < 0 || n > 1e7) throw new Error(`${label} geçersiz.`);
  return round(n);
};
export function buildApproval(job, input, { now, actor, makeId }) {
  if (pendingApproval(job)) throw new Error("Cevap bekleyen onay var. Önce onu kaydedin veya geçersiz sayın.");
  const items = (input.items || []).filter((x) => String(x.name || "").trim()).map((x) => {
    const parts = amount(x.parts, "Parça tutarı");
    const labor = amount(x.labor, "İşçilik tutarı");
    return { id: makeId(), name: String(x.name).trim(), taskKey: x.taskKey || null, parts, labor, total: round((parts + labor) * (1 + VAT_RATE)), safety: Boolean(x.safety) };
  });
  if (!items.length) throw new Error("En az bir işlem ekleyin.");
  if (items.some((x) => x.total <= 0) && !input.allowFree) throw new Error("Tutarı 0 olan işlem var. Tutarı girin veya ücretsiz olduğunu işaretleyin.");
  return { id: makeId(), no: (job.approvals || []).length + 1, items, vatRate: VAT_RATE, total: round(items.reduce((s, x) => s + x.total, 0)), note: String(input.note || "").trim(), promised: job.promised || "", status: "pending", sentAt: now, sentBy: actor, answer: null };
}
export function answerApproval(job, approvalId, input, { now, actor, limit }) {
  const a = (job.approvals || []).find((x) => x.id === approvalId);
  if (!a || a.status !== "pending") throw new Error("Bu onay istemi artık cevaba açık değil.");
  if (!JOB_APPROVAL_VIA[input.via]) throw new Error("Cevabın nasıl alındığını seçin. Telefon onayı yeterli değildir.");
  const text = String(input.text || "").trim();
  if (input.via !== "written" && !text) throw new Error(input.via === "system" ? "Onay kodu veya dosya numarasını yazın." : "Müşterinin yazdığı cevabı aynen girin.");
  if (!String(input.by || "").trim()) throw new Error("Onaylayan kişiyi yazın.");
  const decisions = {};
  a.items.forEach((x) => { if (typeof input.decisions?.[x.id] !== "boolean") throw new Error("Her işlem için onay veya ret seçin."); decisions[x.id] = input.decisions[x.id]; });
  const yes = a.items.filter((x) => decisions[x.id]);
  const status = !yes.length ? "rejected" : yes.length === a.items.length ? "approved" : "partial";
  const approvals = job.approvals.map((x) => (x.id === a.id ? { ...x, status, answer: { decisions, total: round(yes.reduce((s, i) => s + i.total, 0)), via: input.via, from: input.from || "individual", by: String(input.by).trim(), text, at: now, actor } } : x));
  const tasks = (job.tasks || []).map((t) => { const x = a.items.find((i) => i.taskKey && i.taskKey === t.key); return x ? { ...t, needsApproval: false, refused: !decisions[x.id] } : t; });
  const next = { ...job, approvals, tasks, signLimit: limit };
  // Imza da cevabın kendisiyse ayrıca istenmez.
  return input.via === "written" ? { ...next, sign: { total: approvedTotal(next), at: now, by: actor } } : next;
}
export function voidApproval(job, approvalId, reason, { now, actor }) {
  const a = (job.approvals || []).find((x) => x.id === approvalId);
  if (!a || a.status === "cancelled") throw new Error("Onay kaydı bulunamadı.");
  if (!String(reason || "").trim()) throw new Error("Neden geçersiz sayıldığını yazın.");
  const approvals = job.approvals.map((x) => (x.id === a.id ? { ...x, status: "cancelled", voided: { was: a.status, reason: String(reason).trim(), at: now, by: actor } } : x));
  const next = { ...job, approvals };
  const cleared = isCleared(next);
  return { ...next, tasks: (job.tasks || []).map((t) => (a.answer && a.items.some((i) => i.taskKey && i.taskKey === t.key) ? { ...t, refused: false, needsApproval: cleared && !t.done } : t)) };
}
export function approvalMessage(job, a, fmt) {
  const lines = a.items.map((x, i) => `${i + 1}) ${x.name}: ${fmt(x.total)}${x.safety ? " (güvenlikle ilgili)" : ""}`);
  return [
    `Merhaba${job.customer ? ` ${job.customer}` : ""}, ${job.plate} plakalı aracınız için ${a.no > 1 ? "ek işlem" : "onarım"} teklifimiz:`, "",
    ...lines, "", `KDV dahil toplam: ${fmt(a.total)}`, ...(a.note ? ["", a.note] : []), "",
    a.items.length > 1 ? "Hepsini onaylıyorsanız \"Onaylıyorum\" yazın. İstemediğiniz işlem varsa numarasını belirtin (örnek: \"2 hariç onaylıyorum\")." : "Onaylıyorsanız \"Onaylıyorum\" yazmanızı rica ederiz.",
    "Yazılı onayınız olmadan işleme başlamayacağız.", "Demir Eurorepar Car Service",
  ].join("\n");
}
