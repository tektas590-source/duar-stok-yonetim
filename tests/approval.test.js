import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/store/memoryStore.js";
import { approvalMessage, lockReason, needsSign, waitingHours } from "../src/core/approval.js";
import { QC_ITEMS } from "../src/core/workshop.js";

const setup = async (extra = {}, seed = {}) => {
  const store = createMemoryStore(seed, "d@x"); let s; store.subscribe((x) => { s = x; });
  const { id } = await store.saveJob({ plate: "55 abc 1", customer: "A", gate: true, tasks: [{ key: "t0", name: "Teşhis", frt: 0.5, diag: true }, { key: "t1", name: "Ön balata", frt: 1 }, { key: "t2", name: "Polen", frt: 0.3 }], ...extra });
  return { store, id, job: () => s.jobs.find((j) => j.id === id) };
};
const items = [{ name: "Ön balata", taskKey: "t1", parts: 1000, labor: 500, safety: true }, { name: "Polen", taskKey: "t2", parts: 100, labor: 0 }];
const say = (j, ...v) => Object.fromEntries(j.approvals.at(-1).items.map((x, i) => [x.id, v[i]]));
const ans = (j, v, o = {}) => [j.id, j.approvals.at(-1).id, { decisions: say(j, ...v), via: "whatsapp", by: "A", text: "Onaylıyorum", ...o }];

test("onaysız iş başlamaz, teşhis başlar; eski kartlar kilitlenmez", async () => {
  const { store, id, job } = await setup();
  await assert.rejects(store.jobTimer(id, 1, "start", "u"), /Araca dokunmayın/);
  await assert.rejects(store.jobTimer(id, 1, "done", "u"), /Araca dokunmayın/);
  for (const st of ["working", "parts", "qc", "ready"]) await assert.rejects(store.setJobStatus(id, st), /Araca dokunmayın/);
  await assert.rejects(store.setJobStatus(id, "delivered"), /Kalite kontrol/);
  await store.jobTimer(id, 0, "start", "u"); await store.sendJobApproval(id, { items });
  assert.ok(job().tasks[0].segments[0].end); assert.equal(job().status, "waiting");
  const old = await store.saveJob({ plate: "55 E 1", tasks: [{ name: "x" }] });
  await store.jobTimer(old.id, 0, "start", "u"); assert.equal(lockReason(old), null);
});
test("kısmi onay, reddedilen iş, ek işte yeniden kilit, güvenlik reddi imzası", async () => {
  const { store, id, job } = await setup();
  await store.sendJobApproval(id, { items });
  await assert.rejects(store.sendJobApproval(id, { items }), /Cevap bekleyen/);
  await assert.rejects(store.answerJobApproval(...ans(job(), [true])), /Her işlem/);
  await assert.rejects(store.answerJobApproval(...ans(job(), [true, true], { text: "" })), /yazdığı cevabı/);
  await assert.rejects(store.answerJobApproval(...ans(job(), [true, true], { via: "phone" })), /Telefon/);
  await store.answerJobApproval(...ans(job(), [true, false]));
  assert.equal(job().approvals[0].status, "partial"); assert.equal(job().approvals[0].answer.total, 1800); assert.equal(lockReason(job()), null);
  await assert.rejects(store.jobTimer(id, 2, "start", "u"), /istemedi/);
  await store.jobTimer(id, 1, "start", "u");
  await store.saveJob({ ...job(), tasks: [...job().tasks, { key: "t3", name: "Rot başı", frt: 1 }] });
  assert.match(lockReason(job()), /Rot başı/); assert.ok(job().tasks[1].segments.at(-1).end);
  await store.saveJob({ ...job(), assignee: "u2" }); assert.match(lockReason(job()), /Rot başı/);
  await store.sendJobApproval(id, { items: [{ name: "Rot başı", taskKey: "t3", parts: 500, safety: true }] });
  await store.answerJobApproval(...ans(job(), [false])); assert.equal(lockReason(job()), null);
  await store.setJobStatus(id, "working"); await store.setJobStatus(id, "qc"); for (const [q] of QC_ITEMS) await store.setJobQc(id, q, true); await store.setJobStatus(id, "ready");
  await assert.rejects(store.setJobStatus(id, "delivered"), /ıslak imza/);
  await store.signJob(id, "refusal"); await store.setJobStatus(id, "delivered");
  await assert.rejects(store.sendJobApproval(id, { items }), /Teslim edilmiş/);
});
test("imza sınırı toplam onaya göre; yanlış kayıt geçersiz sayılınca yeniden kilitlenir", async () => {
  const { store, id, job } = await setup();
  const big = (n) => ({ items: [{ name: "Zincir", taskKey: "t1", parts: n }] });
  await store.sendJobApproval(id, big(30000)); await store.answerJobApproval(...ans(job(), [true])); assert.equal(lockReason(job()), null); // 36.000
  await store.sendJobApproval(id, big(5000)); await store.answerJobApproval(...ans(job(), [true])); assert.equal(needsSign(job()), true); assert.match(lockReason(job()), /Islak imza/); // 42.000
  await store.signJob(id, "sign"); assert.equal(lockReason(job()), null);
  await assert.rejects(store.voidJobApproval(id, job().approvals[0].id, ""), /Neden/);
  await store.voidJobApproval(id, job().approvals[0].id, "yanlış"); await store.voidJobApproval(id, job().approvals[1].id, "yanlış");
  assert.equal(lockReason(job()), "Müşteri onayı alınmadı"); assert.equal(job().approvals.length, 2);
  await store.saveApprovalSettings({ limit: 1000, year: 2027, waitHours: 1 }); await store.sendJobApproval(id, big(1000)); await store.answerJobApproval(...ans(job(), [true], { via: "written", text: "" })); assert.equal(lockReason(job()), null);
});
test("hepsi reddedilirse onarımsız teslim; ön tespit onayı; mesaj ve bekleme", async () => {
  const a = await setup(); await a.store.sendJobApproval(a.id, { items: [items[1]] });
  assert.match(approvalMessage(a.job(), a.job().approvals[0], (n) => `${n} TL`), /55 ABC 1[\s\S]*1\) Polen: 120 TL/);
  assert.ok(waitingHours(a.job(), Date.now() + 3 * 3600000) >= 3);
  await a.store.answerJobApproval(...ans(a.job(), [false])); await a.store.setJobStatus(a.id, "delivered");
  const plan = (via) => ({ plans: [{ id: "p1", approval: { from: "fleet", via, by: "X" } }] });
  assert.equal(lockReason((await setup({ planId: "p1" }, plan("whatsapp"))).job()), null);
  assert.match(lockReason((await setup({ planId: "p1" }, plan("phone"))).job()), /telefon/);
  await assert.rejects(a.store.saveApprovalSettings({ limit: 0, year: 2026, waitHours: 2 }), /kontrol/);
});
