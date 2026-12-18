import test from "node:test";
import assert from "node:assert/strict";
import { leakScan, weeklyKpis, abcTurnover, receivableState, receivableSummary, weekKey, periodKey, routineProgress, daysLate } from "../src/core/management.js";
import { createMemoryStore } from "../src/store/memoryStore.js";

const issue = (id, date, lines, totals, extra = {}) => ({ id, no: id, date, lines, totals, plate: "55 A 1", ...extra });

test("leakScan: kuralın altı, zararına, yüksek iskonto, işçiliksiz, iptal", () => {
  const issues = [
    issue("s1", "2026-12-10", [
      { sku: "A", name: "Balata", qty: 1, cost: 100, net: 142, unitPrice: 142, discountPct: 0 }, // kuralda
      { sku: "B", name: "Disk", qty: 2, cost: 200, net: 240, unitPrice: 150, discountPct: 20 }, // altında + yüksek isk.
      { sku: "C", name: "Filtre", qty: 1, cost: 100, net: 90, unitPrice: 90, discountPct: 0 }, // zararına
    ], { partsNet: 472, laborNet: 0, net: 472 }),
    issue("s2", "2026-12-11", [{ sku: "A", qty: 1, cost: 100, net: 150 }], { partsNet: 150, laborNet: 500, net: 650 }),
    issue("s3", "2026-12-11", [], { net: 900 }, { cancelled: true }),
    issue("s0", "2026-10-01", [{ sku: "Z", qty: 1, cost: 100, net: 50 }], { partsNet: 50, laborNet: 0, net: 50 }),
  ];
  const r = leakScan(issues, { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(r.underPriced.map((x) => x.sku), ["B"]);
  assert.equal(r.underPriced[0].lost, 44); // 284 − 240
  assert.deepEqual(r.belowCost.map((x) => x.sku), ["C"]);
  assert.deepEqual(r.highDiscount.map((x) => x.sku), ["B"]);
  assert.equal(r.highDiscount[0].given, 60);
  assert.deepEqual(r.noLabor.map((x) => x.no), ["s1"]);
  assert.equal(r.totals.cancelled, 900);
  assert.equal(r.totals.docs, 2);
});

test("weeklyKpis: haftalara böler, parça marjı ve bekleme süresi", () => {
  const now = new Date("2026-12-18T10:00:00");
  const issues = [
    issue("s1", "2026-12-16", [], { net: 1000, laborNet: 400, cost: 400, profit: 600 }),
    issue("s2", "2026-12-09", [], { net: 500, laborNet: 0, cost: 400, profit: 100 }),
  ];
  const plans = [{ createdAt: "2026-12-14T08:00:00.000Z", lines: [{ arrivedAt: "2026-12-16T08:00:00.000Z" }] }];
  const rows = weeklyKpis(issues, plans, { weeks: 3, now });
  assert.equal(rows.length, 3);
  const last = rows[2];
  assert.equal(last.week, weekKey(now));
  assert.equal(last.sales, 1000);
  assert.equal(last.partSales, 600);
  assert.equal(last.partProfit, 200);
  assert.equal(last.partMargin, 33.3);
  assert.equal(last.waitDays, 2);
  assert.equal(rows[1].sales, 500);
  assert.equal(rows[0].sales, 0);
});

test("abcTurnover: satışa göre A/B/C, ölü stok ve öneri", () => {
  const items = [
    { id: "a", sku: "A", name: "Yağ", stock: 2, cost: 100 },
    { id: "b", sku: "B", name: "Balata", stock: 5, cost: 100 },
    { id: "c", sku: "C", name: "Ayna", stock: 3, cost: 300 },
  ];
  const now = new Date("2026-12-18T10:00:00");
  const issues = [
    issue("s1", "2026-12-01", [{ itemId: "a", qty: 30, net: 9000, cost: 3000 }, { itemId: "b", qty: 1, net: 150, cost: 100 }], {}),
  ];
  const r = abcTurnover(items, issues, { days: 90, now });
  const by = Object.fromEntries(r.rows.map((x) => [x.id, x]));
  assert.equal(by.a.cls, "A");
  assert.equal(by.c.cls, "C");
  assert.equal(by.a.advice.text, "Hızlı dönüyor · stoğu artır");
  assert.equal(by.c.advice.text, "Hiç satılmadı · iade / kampanya");
  assert.equal(r.deadValue, 900);
});

test("alacak durumu ve özet", () => {
  const today = "2026-12-18";
  const list = [
    { amount: 1000, dueDate: "2026-12-10" },
    { amount: 500, paidAmount: 100, dueDate: "2026-12-20" },
    { amount: 300, dueDate: "2027-02-01" },
    { amount: 900, paid: true, dueDate: "2026-12-01" },
  ];
  assert.equal(receivableState(list[0], today), "overdue");
  assert.equal(receivableState(list[1], today), "soon");
  assert.equal(receivableState(list[2], today), "open");
  assert.equal(receivableState(list[3], today), "paid");
  assert.equal(daysLate(list[0], today), 8);
  const s = receivableSummary(list, today);
  assert.equal(s.open, 1700);
  assert.equal(s.overdue, 1000);
  assert.equal(s.soon, 400);
});

test("dönem anahtarları", () => {
  assert.equal(weekKey(new Date("2026-12-18T10:00:00")), "2026-W51");
  assert.equal(weekKey(new Date("2027-01-01T10:00:00")), "2026-W53");
  assert.equal(periodKey("monthly", new Date("2026-12-18T10:00:00")), "2026-12");
});

test("store: rutin işaretleme, alacak/zimmet, şablon, onay", async () => {
  const store = createMemoryStore({ plans: [{ id: "t1", plate: "55 A 1", lines: [], status: "open" }] });
  let s; store.subscribe((x) => { s = x; });
  await store.setRoutineCheck("daily", "2026-12-18", "d-onay", true);
  await store.setRoutineCheck("daily", "2026-12-18", "d-pos", true);
  await store.setRoutineCheck("daily", "2026-12-18", "d-pos", false);
  const doc = s.mgmt.find((x) => x.id === "routine_daily_2026-12-18");
  assert.equal(routineProgress("daily", doc).done, 1);
  const a = await store.saveMgmt("receivable", { party: "ABC Filo", amount: 1200, dueDate: "2026-12-30" });
  await store.saveMgmt("receivable", { ...a, paid: true });
  assert.equal(s.mgmt.find((x) => x.id === a.id).paid, true);
  await assert.rejects(() => store.saveMgmt("receivable", { party: "", amount: 5 }));
  await store.saveMgmt("asset", { name: "Tork anahtarı", holder: "Ali", state: "broken" });
  assert.equal(s.mgmt.filter((x) => x.kind === "asset").length, 1);
  await store.saveTemplates([{ name: "Bakım", lines: [{ name: "Yağ filtresi", qty: 1, group: "recommended" }], labor: [{ name: "Bakım", hours: 1 }] }]);
  const tpl = s.settings.find((x) => x.id === "templates").list[0];
  assert.equal(tpl.lines[0].group, "recommended");
  assert.equal(tpl.labor[0].group, "required");
  await store.setPlanApproval("t1", { from: "fleet", via: "whatsapp", by: "Ahmet" });
  assert.equal(s.plans[0].approval.via, "whatsapp");
});
