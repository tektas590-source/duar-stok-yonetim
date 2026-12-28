// Depo bağımsız stok işlemleri. `runTx(fn)` bir işlem (transaction) açar ve
// fn'e { get(col, id), set(col, id, data) } verir; tüm okumalar yazmalardan
// önce yapılır (Firestore kuralı). Firestore ve bellek deposu bunu sağlar.

import { planAddServices, planAdjust, planCount, planIssue, planPurchase, planReverse, planSettleShortages, newItem, planPurchaseEdit } from "../core/ledger.js";
import { docIdFromNumber, itemIdFromSku, todayKey } from "../core/format.js";
import { toIssueInput, toPurchaseInput } from "../core/edms.js";
import { applyTimer, qcDone, QC_ITEMS } from "../core/workshop.js";
import { allRefused, answerApproval, APPROVAL_DEFAULTS, buildApproval, isCleared, lockReason, needsRefusalSign, needsSign, approvedTotal, pendingApproval, refusedSafety, taskBlock, voidApproval } from "../core/approval.js";

const makeId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

async function readItems(tx, ids) {
  const map = {};
  for (const id of [...new Set(ids)]) {
    const doc = await tx.get("items", id);
    if (doc) map[id] = doc;
  }
  return map;
}

// İptal edilen belgenin numarası yeniden kullanılabilir: p_X iptalse p_X_r2, p_X_r3 …
async function freeDocId(tx, col, prefix, no) {
  const base = docIdFromNumber(prefix, no);
  for (let n = 1; n <= 50; n += 1) {
    const id = n === 1 ? base : `${base}_r${n}`;
    const doc = await tx.get(col, id);
    if (!doc) return id;
    if (!doc.cancelled) throw new Error(`${no} numaralı ${prefix === "p" ? "fatura" : "belge"} zaten kayıtlı.`);
  }
  throw new Error(`${no} numarası çok kez iptal edilmiş.`);
}

function writeResult(tx, { items = [], movements = [] }) {
  items.forEach((item) => tx.set("items", item.id, item));
  movements.forEach((m) => tx.set("movements", m.id, m));
}

export function createOps(runTx, getActor) {
  const meta = () => ({ actor: getActor(), now: new Date().toISOString(), makeId });
  const stopTasks = (tasks, now, which = () => true) => (tasks || []).map((t) => (which(t) ? applyTimer({ tasks: [t] }, 0, "stop", { now }).tasks[0] : t));
  const editJob = (id, fn) => runTx(async (tx) => {
    const job = await tx.get("jobs", id);
    if (!job) throw new Error("İş bulunamadı.");
    if (job.status === "delivered") throw new Error("Teslim edilmiş iş değiştirilemez.");
    const m = meta();
    const next = { ...(await fn(job, m, tx)), updatedAt: m.now, updatedBy: m.actor };
    tx.set("jobs", id, next);
    return next;
  });

  return {
    async saveItem(input, { isNew }) {
      return runTx(async (tx) => {
        const id = input.id || itemIdFromSku(input.sku);
        const existing = await tx.get("items", id);
        const { now } = meta();
        if (isNew && existing) throw new Error(`${input.sku} stok kodu zaten kayıtlı.`);
        const base = existing || newItem(input, now);
        const next = {
          ...base,
          name: String(input.name || base.name).trim(),
          category: String(input.category ?? base.category ?? "").trim(),
          brand: String(input.brand ?? base.brand ?? "").trim(),
          unit: input.unit === "lt" ? "lt" : "adet",
          location: String(input.location ?? base.location ?? "").trim(),
          minimum: Math.max(0, Number(input.minimum) || 0),
          price: input.price === "" || input.price === null || input.price === undefined ? null : Math.max(0, Number(input.price) || 0),
          updatedAt: now,
        };
        if (!existing && Number(input.cost) > 0) { next.cost = Number(input.cost); next.lastCost = Number(input.cost); }
        tx.set("items", id, next);
        return next;
      });
    },

    // Ön tespit: araç gelmeden belirlenen parçalar/işçilik. Stoğa dokunmaz;
    // açık tespitlerdeki parçalar stokta "ayrıldı" görünür. Satışa dönüşünce kapanır.
    async savePlan(input) {
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const id = input.id || `t_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const existing = input.id ? await tx.get("plans", id) : null;
        const clean = (v) => String(v ?? "").trim();
        const lines = (input.lines || []).filter((l) => clean(l.sku) || clean(l.name)).map((l) => {
          const source = l.source === "manual" || (!l.itemId && l.source !== "stock") ? "manual" : "stock";
          return {
            source, itemId: source === "stock" ? l.itemId || null : null, sku: clean(l.sku), name: clean(l.name) || clean(l.sku), brand: clean(l.brand),
            qty: Math.max(0.001, Number(l.qty) || 1), unitPrice: Math.max(0, Number(l.unitPrice) || 0),
            arrived: Boolean(l.arrived), ...(l.arrived ? { arrivedAt: l.arrivedAt || now } : {}),
            invoiced: Boolean(l.invoiced), ...(l.invoiced ? { invoicedAt: l.invoicedAt || now } : {}),
          };
        });
        const labor = (input.labor || []).filter((l) => clean(l.name)).map((l) => ({ name: clean(l.name), qty: Math.max(0.001, Number(l.qty) || 1), unitPrice: Math.max(0, Number(l.unitPrice) || 0) }));
        if (!clean(input.plate) && !clean(input.customer)) throw new Error("Plaka veya müşteri adı girin.");
        if (!lines.length && !labor.length) throw new Error("En az bir parça ekleyin.");
        const next = {
          ...(existing || { createdAt: now, createdBy: actor, status: "open" }),
          id, no: existing?.no || clean(input.no) || id, customer: clean(input.customer), phone: clean(input.phone),
          plate: clean(input.plate).replace(/\s+/g, " ").toLocaleUpperCase("tr"),
          brand: clean(input.brand).toLocaleUpperCase("tr"), vehicleModel: clean(input.vehicleModel).toLocaleUpperCase("tr"),
          expected: clean(input.expected), note: clean(input.note), lines, labor,
          updatedAt: now, updatedBy: actor,
        };
        tx.set("plans", id, next);
        return next;
      });
    },

    // Tespitteki bir parçanın "geldi / gelmedi" işaretini değiştirir.
    // Tespitteki bir parçanın işaretini değiştirir: field "arrived" (parça geldi) veya "invoiced" (faturası geldi).
    async togglePlanLine(id, index, field = "arrived") {
      if (!["arrived", "invoiced"].includes(field)) throw new Error("Geçersiz işaret.");
      return runTx(async (tx) => {
        const doc = await tx.get("plans", id);
        if (!doc || !doc.lines?.[index]) throw new Error("Tespit satırı bulunamadı.");
        const { now, actor } = meta();
        const on = !doc.lines[index][field];
        const lines = doc.lines.map((l, i) => (i === index ? { ...l, [field]: on, [`${field}At`]: on ? now : null, [`${field}By`]: on ? actor : null } : l));
        const next = { ...doc, lines, updatedAt: now };
        tx.set("plans", id, next);
        return next;
      });
    },

    async setPlanStatus(id, status, extra = {}) {
      return runTx(async (tx) => {
        const doc = await tx.get("plans", id);
        if (!doc) throw new Error("Tespit bulunamadı.");
        const { now, actor } = meta();
        const next = { ...doc, ...extra, status, statusAt: now, statusBy: actor, updatedAt: now };
        tx.set("plans", id, next);
        return next;
      });
    },

    // Birden çok kartı tek işlemde günceller (ör. toplu kategori). En fazla 400 kart.
    // Fiyat politikası (kâr kademeleri, kategori oranları) tüm cihazlarda ortak.
    // Teklif şablonları (tüm cihazlarda ortak).
    async saveTemplates(list) {
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const clean = (v) => String(v ?? "").trim();
        const grp = (g) => (g === "recommended" ? "recommended" : "required");
        const next = {
          id: "templates", updatedAt: now, updatedBy: actor,
          list: (list || []).filter((t) => clean(t.name)).slice(0, 60).map((t) => ({
            id: clean(t.id) || `tpl-${Date.now().toString(36)}`, name: clean(t.name), note: clean(t.note),
            lines: (t.lines || []).filter((l) => clean(l.name) || clean(l.sku)).map((l) => ({ itemId: l.itemId || null, sku: clean(l.sku), name: clean(l.name) || clean(l.sku), qty: Math.max(0.001, Number(l.qty) || 1), group: grp(l.group) })),
            labor: (t.labor || []).filter((l) => clean(l.name)).map((l) => ({ name: clean(l.name), hours: Math.max(0, Number(l.hours) || 0), group: grp(l.group) })),
          })),
        };
        tx.set("settings", "templates", next);
        return next;
      });
    },

    // Ön tespitte müşteri onayı: kimden (bireysel/filo/sigorta), nasıl (yazılı/WhatsApp…), not.
    async setPlanApproval(id, approval) {
      return runTx(async (tx) => {
        const doc = await tx.get("plans", id);
        if (!doc) throw new Error("Tespit bulunamadı.");
        const { now, actor } = meta();
        const clean = (v) => String(v ?? "").trim();
        const next = {
          ...doc, updatedAt: now,
          approval: approval ? { from: clean(approval.from), via: clean(approval.via), by: clean(approval.by), ref: clean(approval.ref), note: clean(approval.note), at: now, actor } : null,
        };
        tx.set("plans", id, next);
        return next;
      });
    },

    // Yönetim rutini: bir dönemin (gün/hafta/ay) maddesini işaretler.
    async setRoutineCheck(period, key, itemId, done, note = "") {
      if (!["daily", "weekly", "monthly"].includes(period)) throw new Error("Geçersiz dönem.");
      const id = `routine_${period}_${key}`;
      return runTx(async (tx) => {
        const doc = (await tx.get("mgmt", id)) || { id, kind: "routine", period, key, checks: {} };
        const { now, actor } = meta();
        const checks = { ...(doc.checks || {}), [itemId]: done ? { done: true, at: now, by: actor, note: String(note || "").trim() } : { done: false, at: now, by: actor } };
        const next = { ...doc, checks, updatedAt: now };
        tx.set("mgmt", id, next);
        return next;
      });
    },

    // Alacak / vade ve zimmet kayıtları (kind: "receivable" | "asset").
    async saveMgmt(kind, input) {
      if (!["receivable", "asset", "staff", "note"].includes(kind)) throw new Error("Geçersiz kayıt türü.");
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const id = input.id || `${{ receivable: "a", asset: "z", staff: "p", note: "n" }[kind]}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const existing = input.id ? await tx.get("mgmt", id) : null;
        const clean = (v) => String(v ?? "").trim();
        const body = kind === "staff" ? {
          name: clean(input.name), role: ["usta", "cirak", "danisman", "yonetici"].includes(input.role) ? input.role : "usta",
          email: clean(input.email).toLowerCase(), phone: clean(input.phone), skills: existing?.skills || input.skills || {},
        } : kind === "note" ? {
          title: clean(input.title), body: String(input.body ?? "").trim(), tag: clean(input.tag),
        } : kind === "receivable" ? {
          party: clean(input.party), type: clean(input.type) || "filo", docNo: clean(input.docNo), plate: clean(input.plate).toLocaleUpperCase("tr"),
          amount: Math.max(0, Number(input.amount) || 0), paidAmount: Math.max(0, Number(input.paidAmount) || 0),
          date: clean(input.date), dueDate: clean(input.dueDate), approvalCode: clean(input.approvalCode), note: clean(input.note),
          paid: Boolean(input.paid), ...(input.paid && !existing?.paid ? { paidAt: now, paidBy: actor } : {}),
        } : {
          name: clean(input.name), code: clean(input.code), holder: clean(input.holder), state: clean(input.state) || "ok", note: clean(input.note),
          ...(existing && existing.state !== clean(input.state) ? { stateAt: now, stateBy: actor } : {}),
        };
        if (kind === "receivable" && !body.party) throw new Error("Cari / filo adını girin.");
        if (kind === "receivable" && !body.amount) throw new Error("Tutarı girin.");
        if (kind === "asset" && !body.name) throw new Error("Takım / cihaz adını girin.");
        if (kind === "staff" && !body.name) throw new Error("Personelin adını girin.");
        if (kind === "note" && !body.title) throw new Error("Not başlığını girin.");
        const next = { ...(existing || { createdAt: now, createdBy: actor }), id, kind, ...body, archived: Boolean(input.archived), updatedAt: now, updatedBy: actor };
        tx.set("mgmt", id, next);
        return next;
      });
    },

    // Çırak yetkinliği: bir iş için seviye (0–3), onaylayan kişiyle.
    async setSkill(staffId, jobName, level, note = "") {
      return runTx(async (tx) => {
        const doc = await tx.get("mgmt", staffId);
        if (!doc || doc.kind !== "staff") throw new Error("Personel bulunamadı.");
        const { now, actor } = meta();
        const skills = { ...(doc.skills || {}), [jobName]: { level: Math.max(0, Math.min(3, Number(level) || 0)), at: now, by: actor, note: String(note || "").trim() } };
        const next = { ...doc, skills, updatedAt: now };
        tx.set("mgmt", staffId, next);
        return next;
      });
    },

    // Atölye iş kartı (araç → usta → durum). Görevler: işçilik kalemleri + FRT (standart saat).
    async saveJob(input) {
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const id = input.id || `j_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const existing = input.id ? await tx.get("jobs", id) : null;
        const clean = (v) => String(v ?? "").trim();
        const oldTasks = existing?.tasks || [];
        // Onaydan sonra eklenen veya adı değişen iş yeniden onay ister (yalnız kilitli iş kartlarında).
        const recheck = Boolean(existing?.gate) && isCleared(existing);
        const plan = !existing && input.gate && input.planId ? await tx.get("plans", input.planId) : null;
        const tasks = (input.tasks || []).filter((t) => clean(t.name)).map((t) => {
          const prev = oldTasks.find((o) => o.key && o.key === t.key);
          return { key: t.key || Math.random().toString(36).slice(2, 9), name: clean(t.name), frt: Math.max(0, Number(t.frt) || 0), segments: prev?.segments || t.segments || [], done: prev?.done ?? Boolean(t.done), doneAt: prev?.doneAt || t.doneAt || null,
            ...(t.diag ? { diag: true } : {}), ...(prev?.refused ? { refused: true } : {}),
            ...(!t.diag && (prev?.needsApproval || (recheck && !prev?.done && (!prev || prev.name !== clean(t.name)))) ? { needsApproval: true } : {}) };
        });
        if (!clean(input.plate)) throw new Error("Plakayı girin.");
        const next = {
          ...(existing || { createdAt: now, createdBy: actor, status: "waiting", qc: { checks: {} }, notes: [], ...(input.gate ? { gate: true, approvals: [], ...(plan?.approval ? { planApproval: plan.approval } : {}) } : {}) }),
          id, no: existing?.no || clean(input.no) || id,
          plate: clean(input.plate).replace(/\s+/g, " ").toLocaleUpperCase("tr"), customer: clean(input.customer), phone: clean(input.phone), vehicle: clean(input.vehicle),
          complaint: clean(input.complaint), assignee: clean(input.assignee) || null, helper: clean(input.helper) || null,
          promised: clean(input.promised), planId: input.planId || existing?.planId || null, tasks,
          comeback: input.comeback && clean(input.comeback.reason) ? { reason: clean(input.comeback.reason), blame: clean(input.comeback.blame) || null, of: clean(input.comeback.of) || null } : null,
          updatedAt: now, updatedBy: actor,
        };
        // Kilitlenen kartta çalışan sayaç açık kalmasın.
        if (existing && lockReason(next) && !lockReason(existing)) next.tasks = stopTasks(next.tasks, now, (t) => !t.diag);
        tx.set("jobs", id, next);
        return next;
      });
    },

    // Müşteri onayı: danışman ister, cevabı işlem işlem kaydeder. Kayıt silinmez, geçersiz sayılır.
    async sendJobApproval(id, input) {
      return editJob(id, (job, m) => ({ ...job, gate: true, approvals: [...(job.approvals || []), buildApproval(job, input, m)], tasks: stopTasks(job.tasks, m.now), status: "waiting", statusAt: m.now, statusBy: m.actor }));
    },
    async answerJobApproval(id, approvalId, input) {
      return editJob(id, async (job, m, tx) => {
        const conf = { ...APPROVAL_DEFAULTS, ...((await tx.get("settings", "approval")) || {}) };
        return answerApproval(job, approvalId, input, { ...m, limit: conf.limit });
      });
    },
    async voidJobApproval(id, approvalId, reason) {
      return editJob(id, (job, m) => { const n = voidApproval(job, approvalId, reason, m); return lockReason(n) ? { ...n, tasks: stopTasks(n.tasks, m.now, (t) => !t.diag), status: "waiting" } : n; });
    },
    // Islak imza: "sign" sınırı aşan tutar için, "refusal" yapılmayan güvenlik işi için.
    async signJob(id, kind) {
      return editJob(id, (job, m) => {
        if (kind === "sign") { if (!needsSign(job)) throw new Error("Şu an imza gerekmiyor."); return { ...job, sign: { total: approvedTotal(job), at: m.now, by: m.actor } }; }
        if (!needsRefusalSign(job)) throw new Error("İmza gerektiren reddedilmiş güvenlik işi yok.");
        return { ...job, refusalSign: { count: refusedSafety(job).length, at: m.now, by: m.actor } };
      });
    },
    async saveApprovalSettings(input) {
      const limit = Number(input.limit); const year = Number(input.year); const waitHours = Number(input.waitHours);
      if (!(limit > 0) || !(year >= 2026 && year < 2100) || !(waitHours > 0 && waitHours <= 72)) throw new Error("Değerleri kontrol edin.");
      return runTx(async (tx) => { const { now, actor } = meta(); const next = { id: "approval", limit, year, waitHours, updatedAt: now, updatedBy: actor }; tx.set("settings", "approval", next); return next; });
    },

    // Sayaç: action "start" | "stop" | "done" | "undone". Aynı kişinin başka açık sayacı varsa önce durdurulur.
    async jobTimer(id, index, action, staffId, otherOpen = []) {
      return runTx(async (tx) => {
        const job = await tx.get("jobs", id);
        if (!job || !job.tasks?.[index]) throw new Error("Görev bulunamadı.");
        const block = ["start", "done"].includes(action) ? taskBlock(job, job.tasks[index]) : null;
        if (block) throw new Error(`Araca dokunmayın: ${block}.`);
        const others = [];
        for (const o of otherOpen) { if (o.id !== id) { const d = await tx.get("jobs", o.id); if (d) others.push([d, o.index]); } }
        const { now, actor } = meta();
        others.forEach(([d, i]) => tx.set("jobs", d.id, { ...applyTimer(d, i, "stop", { now }), updatedAt: now }));
        let base = job;
        otherOpen.filter((o) => o.id === id && o.index !== index).forEach((o) => { base = applyTimer(base, o.index, "stop", { now }); });
        const next = { ...applyTimer(base, index, action, { now, staffId }), updatedAt: now, updatedBy: actor };
        tx.set("jobs", id, next);
        return next;
      });
    },

    async setJobStatus(id, status) {
      return runTx(async (tx) => {
        const job = await tx.get("jobs", id);
        if (!job) throw new Error("İş bulunamadı.");
        if (job.gate) {
          const lock = lockReason(job);
          if (lock && ["working", "parts", "qc", "ready"].includes(status)) throw new Error(`Araca dokunmayın: ${lock}.`);
          if (status === "delivered") {
            if (pendingApproval(job)) throw new Error("Cevap bekleyen onay varken araç teslim edilemez.");
            if (job.status !== "ready" && !allRefused(job)) throw new Error("Kalite kontrol tamamlanmadan araç teslim edilemez.");
            if (needsRefusalSign(job)) throw new Error("Müşterinin istemediği güvenlik işi için ıslak imza alınmalı.");
          }
        }
        if (status === "ready" && !qcDone(job)) throw new Error("Kalite kontrol formu tamamlanmadan araç teslime hazır yapılamaz.");
        const { now, actor } = meta();
        const qc = { ...(job.qc || { checks: {} }) };
        if (job.status === "qc" && status === "working") qc.reopened = (qc.reopened || 0) + 1;
        if (status === "ready") { qc.firstPass = !qc.reopened; qc.passedAt = now; qc.passedBy = actor; }
        const running = (job.tasks || []).map((t) => applyTimer({ tasks: [t] }, 0, "stop", { now }).tasks[0]);
        const next = {
          ...job, status, qc, statusAt: now, statusBy: actor, updatedAt: now,
          ...(["waiting", "parts", "qc", "ready", "delivered"].includes(status) ? { tasks: running } : {}),
          ...(status === "delivered" ? { deliveredAt: now } : {}),
        };
        tx.set("jobs", id, next);
        return next;
      });
    },

    // Yönetici: bir görevin süresini elle düzelt (açık unutulan sayaç). Kayıtlar tek parçaya indirilir.
    async setTaskHours(id, index, hours) {
      const h = Number(hours);
      if (!Number.isFinite(h) || h < 0 || h > 200) throw new Error("Geçerli bir süre girin (saat).");
      return runTx(async (tx) => {
        const job = await tx.get("jobs", id);
        if (!job || !job.tasks?.[index]) throw new Error("Görev bulunamadı.");
        const { now, actor } = meta();
        const t = job.tasks[index];
        const first = t.segments?.[0];
        const start = first?.start || now;
        const end = new Date(new Date(start).getTime() + h * 3600000).toISOString();
        const staffId = first?.staffId || job.assignee || null;
        const tasks = job.tasks.map((x, i) => (i === index ? { ...x, segments: h > 0 ? [{ start, end, staffId }] : [], fixedBy: actor, fixedAt: now } : x));
        const next = { ...job, tasks, updatedAt: now };
        tx.set("jobs", id, next);
        return next;
      });
    },

    async setJobQc(id, checkId, on) {
      if (!QC_ITEMS.some(([k]) => k === checkId)) throw new Error("Geçersiz kontrol.");
      return runTx(async (tx) => {
        const job = await tx.get("jobs", id);
        if (!job) throw new Error("İş bulunamadı.");
        const { now, actor } = meta();
        const checks = { ...(job.qc?.checks || {}), [checkId]: on ? { at: now, by: actor } : null };
        const next = { ...job, qc: { ...(job.qc || {}), checks }, updatedAt: now };
        tx.set("jobs", id, next);
        return next;
      });
    },

    async addJobNote(id, text) {
      const body = String(text || "").trim();
      if (!body) throw new Error("Not boş.");
      return runTx(async (tx) => {
        const job = await tx.get("jobs", id);
        if (!job) throw new Error("İş bulunamadı.");
        const { now, actor } = meta();
        const next = { ...job, notes: [...(job.notes || []), { at: now, by: actor, text: body }].slice(-40), updatedAt: now };
        tx.set("jobs", id, next);
        return next;
      });
    },

    async savePricePolicy(policy) {
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const next = { id: "pricing", policy, updatedAt: now, updatedBy: actor };
        tx.set("settings", "pricing", next);
        return next;
      });
    },

    // eDMS iş emirleri (Detay Faaliyet Raporu): araç-parça hafızası için. Aynı iş emri tekrar gelirse güncellenir.
    // Fiyat teklifi kaydı (oluştur / güncelle). Stoğa dokunmaz.
    async saveQuote(input) {
      return runTx(async (tx) => {
        const { now, actor } = meta();
        const id = input.id || `q_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
        const existing = input.id ? await tx.get("quotes", id) : null;
        const next = {
          ...(existing || { createdAt: now, createdBy: actor, status: "given" }),
          id, no: existing?.no || input.no || id,
          head: input.head || {}, lines: input.lines || [], labor: input.labor || [], totals: input.totals || {},
          note: input.note ?? existing?.note ?? "", updatedAt: now, updatedBy: actor,
        };
        tx.set("quotes", id, next);
        return next;
      });
    },

    async setQuoteStatus(id, status) {
      return runTx(async (tx) => {
        const doc = await tx.get("quotes", id);
        if (!doc) throw new Error("Teklif bulunamadı.");
        const { now, actor } = meta();
        const next = { ...doc, status, statusAt: now, statusBy: actor, updatedAt: now };
        tx.set("quotes", id, next);
        return next;
      });
    },

    async importWorkOrders(orders) {
      const list = (orders || []).filter((o) => o.no);
      let done = 0;
      for (let i = 0; i < list.length; i += 300) {
        const chunk = list.slice(i, i + 300);
        done += await runTx(async (tx) => {
          const { now, actor } = meta();
          chunk.forEach((o) => {
            const id = `wo_${String(o.no).replace(/[^A-Za-z0-9_-]/g, "_")}`;
            tx.set("workorders", id, { id, no: o.no, brand: o.brand, body: o.body || "", model: o.model || "", year: o.year || "", plate: o.plate || "", km: o.km ?? null,
              customer: o.customer || "", type: o.type || "", date: o.date || "", closed: o.closed || "", vin: o.vin || "",
              lines: (o.lines || []).map((l) => ({ code: l.code || "", name: l.name || "", qty: Number(l.qty) || 0, kind: l.kind === "job" ? "job" : "part", labor: Number(l.labor) || 0, parts: Number(l.parts) || 0, total: Number(l.total) || 0, discount: Number(l.discount) || 0 })),
              importedAt: now, importedBy: actor });
          });
          return chunk.length;
        });
      }
      return done;
    },

    async patchItems(list) {
      const chunks = [];
      for (let i = 0; i < (list || []).length; i += 400) chunks.push(list.slice(i, i + 400));
      let done = 0;
      for (const chunk of chunks) {
        done += await runTx(async (tx) => {
          const now = new Date().toISOString();
          const docs = await Promise.all(chunk.map((x) => tx.get("items", x.id)));
          docs.forEach((doc, i) => { if (doc) tx.set("items", doc.id || chunk[i].id, { ...doc, ...chunk[i].patch, updatedAt: now }); });
          return docs.filter(Boolean).length;
        });
      }
      return done;
    },

    async patchItem(id, patch) {
      return runTx(async (tx) => {
        const existing = await tx.get("items", id);
        if (!existing) throw new Error("Stok kartı bulunamadı.");
        const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
        tx.set("items", id, next);
        return next;
      });
    },

    async purchase(input) {
      return runTx(async (tx) => {
        const ids = (input.lines || []).filter((l) => Number(l.qty) > 0).map((l) => itemIdFromSku(l.sku));
        const id = await freeDocId(tx, "invoices", "p", input.no);
        const items = await readItems(tx, ids);
        const plan = planPurchase({ ...input, id }, items, meta());
        writeResult(tx, plan);
        tx.set("invoices", plan.invoiceDoc.id, plan.invoiceDoc);
        return plan.invoiceDoc;
      });
    },

    async issue(input, options = {}) {
      return runTx(async (tx) => {
        const ids = (input.lines || []).map((l) => l.itemId || itemIdFromSku(l.sku));
        const id = await freeDocId(tx, "issues", "s", input.no);
        const items = await readItems(tx, ids);
        const plan = planIssue({ ...input, id }, items, { ...meta(), ...options });
        writeResult(tx, plan);
        tx.set("issues", plan.issueDoc.id, plan.issueDoc);
        return plan.issueDoc;
      });
    },

    async adjust(itemId, delta, note) {
      return runTx(async (tx) => {
        const item = await tx.get("items", itemId);
        if (!item) throw new Error("Stok kartı bulunamadı.");
        const plan = planAdjust(item, delta, { ...meta(), note, date: todayKey() });
        writeResult(tx, plan);
        return plan.items[0];
      });
    },

    async count(lines, countNo) {
      return runTx(async (tx) => {
        const items = await readItems(tx, lines.map((l) => l.itemId));
        const m = meta();
        const plan = planCount(lines, items, { ...m, date: todayKey(), countNo });
        writeResult(tx, plan);
        tx.set("counts", countNo, { id: countNo, date: todayKey(), actor: m.actor, createdAt: m.now, lines: plan.movements.map((x) => ({ itemId: x.itemId, sku: x.sku, name: x.name, before: x.stockBefore, after: x.stockAfter, diff: x.qty })) });
        return plan;
      });
    },

    // Alış faturasını düzenle (no, tarih, tedarikçi, not ve/veya kalemler).
    async editPurchase(docId, input) {
      return runTx(async (tx) => {
        const doc = await tx.get("invoices", docId);
        if (!doc) throw new Error("Fatura bulunamadı.");
        const newNo = String(input.no ?? doc.no).trim();
        if (newNo && newNo !== doc.no) {
          const clash = await tx.get("invoices", docIdFromNumber("p", newNo));
          if (clash && clash.id !== docId && !clash.cancelled) throw new Error(`${newNo} numaralı fatura zaten kayıtlı.`);
        }
        const ids = [...(doc.lines || []).map((l) => l.itemId), ...(input.lines || []).filter((l) => Number(l.qty) > 0).map((l) => itemIdFromSku(l.sku))];
        const items = await readItems(tx, ids);
        const plan = planPurchaseEdit(doc, input, items, meta());
        writeResult(tx, plan);
        tx.set("invoices", docId, plan.doc);
        return plan.doc;
      });
    },

    async reverse(col, docId) {
      return runTx(async (tx) => {
        const doc = await tx.get(col, docId);
        if (!doc) throw new Error("Belge bulunamadı.");
        const items = await readItems(tx, doc.lines.map((l) => l.itemId));
        const plan = planReverse(doc, items, { ...meta(), date: todayKey() });
        writeResult(tx, plan);
        tx.set(col, docId, plan.doc);
        return plan.doc;
      });
    },

    // Satış belgesinin araç bilgisini günceller (stok ve tutarlar değişmez).
    async setIssueVehicle(docId, { brand = "", model = "" }) {
      return runTx(async (tx) => {
        const doc = await tx.get("issues", docId);
        if (!doc) throw new Error("Belge bulunamadı.");
        const next = { ...doc, brand: String(brand).trim().toLocaleUpperCase("tr"), vehicleModel: String(model).trim().toLocaleUpperCase("tr"), vehicleSetBy: getActor(), updatedAt: new Date().toISOString() };
        tx.set("issues", docId, next);
        return next;
      });
    },

    async addServices(docId, services, edmsGross = null, vehicle = null) {
      return runTx(async (tx) => {
        const doc = await tx.get("issues", docId);
        if (!doc) throw new Error("Belge bulunamadı.");
        const next = (doc.services || []).length || !(services || []).length ? { ...doc } : planAddServices(doc, services, meta());
        if (edmsGross && (next.edmsGross === null || next.edmsGross === undefined)) next.edmsGross = edmsGross;
        if (vehicle && !next.vehicleModel && !next.vin) {
          next.vin = vehicle.vin || ""; next.brand = vehicle.brand || ""; next.vehicleModel = vehicle.model || "";
          if (!next.plate && vehicle.plate) next.plate = vehicle.plate;
        }
        tx.set("issues", docId, next);
        return next;
      });
    },

    // Stokta olmadığı için ciroya "stokta yoktu" yazılan satış kalemlerini,
    // stok artık varsa stoktan düşer. docIds: açık eksiği olan satış belgeleri.
    async settleShortages(docIds) {
      const settled = [];
      for (const docId of docIds || []) {
        try {
          const res = await runTx(async (tx) => {
            const doc = await tx.get("issues", docId);
            if (!doc || doc.cancelled || !(doc.shortages || []).some((x) => x.missing > 0)) return null;
            const items = await readItems(tx, doc.shortages.map((x) => x.itemId || itemIdFromSku(x.sku)));
            const plan = planSettleShortages(doc, items, { ...meta(), date: todayKey() });
            if (!plan.settled.length) return null;
            writeResult(tx, plan);
            tx.set("issues", docId, plan.doc);
            return { no: doc.no, items: plan.settled };
          });
          if (res) settled.push(res);
        } catch (error) { console.error(error); }
      }
      return settled;
    },

    // Analiz edilmiş eDMS faturalarını sırayla işler; biri hata verse diğerleri devam eder.
    // Daha önce kaydedilmiş satışlar için yalnızca eksik işçilik satırları eklenir.
    async importEdms(analyzedList, { allowNegative = false } = {}) {
      const results = [];
      // Önce alışlar (tarih sırasıyla), sonra satışlar: aynı yüklemede satış, alışı gelmemiş parçaya takılmasın.
      const ordered = [...analyzedList].sort((x, y) => (x.type === y.type ? String(x.date).localeCompare(String(y.date)) : x.type === "purchase" ? -1 : 1));
      for (const a of ordered) {
        try {
          if (a.backfill) {
            const doc = await this.addServices(a.existingId || a.docId, a.needsServices ? a.services : [], a.reportGross ?? a.totals.fullGross, a.needsVehicle ? a.vehicle : null);
            results.push({ no: a.no, ok: true, doc, backfill: true });
            continue;
          }
          const doc = a.type === "purchase" ? await this.purchase(toPurchaseInput(a)) : await this.issue(toIssueInput(a), { allowNegative, clampShort: true });
          results.push({ no: a.no, ok: true, doc });
        } catch (error) {
          results.push({ no: a.no, ok: false, error: error.message || String(error) });
        }
      }
      // Bu yüklemede stokta/kartı olmadığı için eksik kalan satış kalemleri, aynı yüklemedeki alışlarla kapanır.
      const pending = results.filter((x) => x.ok && x.doc?.kind === "issue" && (x.doc.shortages || []).length).map((x) => x.doc.id);
      if (pending.length && results.some((x) => x.ok && x.doc?.kind === "purchase")) await this.settleShortages(pending);
      return results;
    },
  };
}
