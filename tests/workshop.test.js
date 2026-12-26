import test from "node:test";
import assert from "node:assert/strict";
import { applyTimer, canSee, jobFrt, jobHours, qcDone, QC_ITEMS, quoteConversion, staffStats, taskHours, taskRunning, normRole } from "../src/core/workshop.js";
import { createMemoryStore } from "../src/store/memoryStore.js";

test("roller: usta/çırak yalnız atölye, danışman raporsuz, eski kullanıcı yönetici", () => {
  assert.equal(canSee("usta", "atolye"), true);
  assert.equal(canSee("usta", "teklif"), false);
  assert.equal(canSee("cirak", "stok"), false);
  assert.equal(canSee("danisman", "rapor"), false);
  assert.equal(canSee("danisman", "teklif"), true);
  assert.equal(canSee(undefined, "ayarlar"), true);
  assert.equal(normRole(undefined), "yonetici");
});

test("sayaç: başla / durdur / bitti, süre ve FRT", () => {
  let job = { status: "waiting", tasks: [{ name: "Triger", frt: 3.5, segments: [] }] };
  job = applyTimer(job, 0, "start", { now: "2026-12-18T08:00:00.000Z", staffId: "p1" });
  assert.equal(job.status, "working");
  assert.equal(taskRunning(job.tasks[0]), true);
  job = applyTimer(job, 0, "stop", { now: "2026-12-18T10:00:00.000Z" });
  job = applyTimer(job, 0, "start", { now: "2026-12-18T11:00:00.000Z", staffId: "p1" });
  job = applyTimer(job, 0, "done", { now: "2026-12-18T13:00:00.000Z" });
  assert.equal(taskRunning(job.tasks[0]), false);
  assert.equal(job.tasks[0].done, true);
  assert.equal(taskHours(job.tasks[0]), 4);
  assert.equal(jobHours(job), 4);
  assert.equal(jobFrt(job), 3.5);
});

test("personel: verim, geri dönüş, ilk seferde kalite kontrol", () => {
  const staff = [{ id: "p1", name: "Ali", role: "usta" }, { id: "p2", name: "Veli", role: "usta" }];
  const jobs = [
    { id: "j1", assignee: "p1", status: "ready", createdAt: "2026-12-18T08:00:00Z", qc: { firstPass: true }, tasks: [{ frt: 2, done: true, segments: [{ start: "2026-12-18T08:00:00Z", end: "2026-12-18T09:36:00Z", staffId: "p1" }] }] },
    { id: "j2", assignee: "p2", status: "working", createdAt: "2026-12-18T08:00:00Z", comeback: { reason: "ses", blame: "p1" }, tasks: [{ frt: 1, done: false, segments: [{ start: "2026-12-18T08:00:00Z", end: "2026-12-18T09:00:00Z", staffId: "p2" }] }] },
  ];
  const s = Object.fromEntries(staffStats(staff, jobs).map((x) => [x.id, x]));
  assert.equal(s.p1.hours, 1.6);
  assert.equal(s.p1.frt, 2);
  assert.equal(s.p1.efficiency, 125);
  assert.equal(s.p1.comebacks, 1);
  assert.equal(s.p1.qcFirst, 1);
  assert.equal(s.p2.efficiency, null); // biten iş yok
});

test("teklif dönüşü danışman bazında", () => {
  const r = quoteConversion([
    { createdBy: "a@x", status: "accepted", totals: { gross: 1000 } },
    { createdBy: "a@x", status: "rejected", totals: { gross: 500 } },
    { createdBy: "a@x", status: "given", totals: { gross: 200 } },
    { createdBy: "b@x", status: "accepted", totals: { gross: 300 } },
  ]);
  const a = r.find((x) => x.who === "a@x");
  assert.equal(a.given, 3);
  assert.equal(a.rate, 50);
  assert.equal(a.acceptedGross, 1000);
});

test("store: iş kartı, sayaç, kalite kontrol zorunlu, beceri", async () => {
  const store = createMemoryStore();
  let s; store.subscribe((x) => { s = x; });
  const p = await store.saveMgmt("staff", { name: "Ali", role: "usta", email: "ALI@x.com" });
  assert.equal(p.email, "ali@x.com");
  const c = await store.saveMgmt("staff", { name: "Can", role: "cirak" });
  await store.setSkill(c.id, "Periyodik bakım", 2);
  assert.equal(s.mgmt.find((x) => x.id === c.id).skills["Periyodik bakım"].level, 2);
  const job = await store.saveJob({ plate: "55 abc 1", assignee: p.id, tasks: [{ name: "Bakım", frt: 1 }, { name: "Balata", frt: 0.75 }] });
  assert.equal(job.plate, "55 ABC 1");
  await store.jobTimer(job.id, 0, "start", p.id);
  // Aynı kişi ikinci göreve geçince ilk sayaç durur.
  await store.jobTimer(job.id, 1, "start", p.id, [{ id: job.id, index: 0 }]);
  let j = s.jobs.find((x) => x.id === job.id);
  assert.equal(taskRunning(j.tasks[0]), false);
  assert.equal(taskRunning(j.tasks[1]), true);
  assert.equal(j.status, "working");
  // Görev düzenlenince sayaç kayıtları korunur.
  await store.saveJob({ ...j, tasks: j.tasks.map((t) => ({ ...t })) });
  j = s.jobs.find((x) => x.id === job.id);
  assert.equal(j.tasks[0].segments.length, 1);
  await store.setJobStatus(job.id, "qc");
  await assert.rejects(() => store.setJobStatus(job.id, "ready"), /Kalite kontrol/);
  await store.setJobStatus(job.id, "working");
  await store.setJobStatus(job.id, "qc");
  for (const [id] of QC_ITEMS) await store.setJobQc(job.id, id, true);
  j = s.jobs.find((x) => x.id === job.id);
  assert.equal(qcDone(j), true);
  await store.setJobStatus(job.id, "ready");
  j = s.jobs.find((x) => x.id === job.id);
  assert.equal(j.qc.firstPass, false); // bir kez işe geri gönderildi
  assert.equal(j.qc.reopened, 1);
  await store.addJobNote(job.id, "arka balata da bitmek üzere");
  assert.equal(s.jobs[0].notes.length, 1);
});

test("çırak genel puanı: değerlendirilmeyen 0, 100'lük, ekip ortalaması", async () => {
  const { apprenticeScores } = await import("../src/core/workshop.js");
  const r = apprenticeScores([
    { id: "c1", name: "Can", role: "cirak", skills: { "Bakım": { level: 3 }, "Balata": { level: 2 } } },
    { id: "c2", name: "Kerem", role: "cirak", skills: {} },
    { id: "u1", name: "Ali", role: "usta" },
  ], ["Bakım", "Balata", "Triger"]);
  assert.equal(r.rows.length, 2);
  assert.equal(r.rows[0].name, "Can");
  assert.equal(r.rows[0].score, 56); // (3+2+0)/3 = 1,67 → %56
  assert.equal(r.rows[0].solo, 2);
  assert.equal(r.rows[1].score, 0);
  assert.equal(r.team, 28);
});

test("çırak görev puanı: bugün ve hafta (pazartesiden, pazar hariç)", async () => {
  const { apprenticeTaskScores, APPRENTICE_TASKS } = await import("../src/core/workshop.js");
  const all = Object.fromEntries(APPRENTICE_TASKS.map(([id]) => [id, { done: true }]));
  const half = Object.fromEntries(APPRENTICE_TASKS.slice(0, 3).map(([id]) => [id, { done: true }]));
  const now = new Date("2026-12-23T15:00:00"); // çarşamba
  const docs = [
    { id: "routine_daily_2026-12-21_c_c1", checks: all },  // pazartesi 100
    { id: "routine_daily_2026-12-22_c_c1", checks: half }, // salı 50
    // çarşamba (bugün) 0
  ];
  const r = apprenticeTaskScores("c1", docs, { now });
  assert.equal(r.today, 0);
  assert.equal(r.week, 50); // (100 + 50 + 0) / 3
  assert.equal(r.history.length, 7);
});
