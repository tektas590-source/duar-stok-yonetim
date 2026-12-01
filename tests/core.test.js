import test from "node:test";
import assert from "node:assert/strict";
import { itemIdFromSku, toNumber, dateKeyFromCell, looseKey } from "../src/core/format.js";
import { planPurchase, planIssue, planAdjust, planCount, planReverse, newItem } from "../src/core/ledger.js";
import { level, summarize, filterItems, usageMap, stockSeries, reorderSuggestions } from "../src/core/stock.js";
import { parseFaturaRaporu, analyzeInvoice, toPurchaseInput, toIssueInput } from "../src/core/edms.js";
import { parseCountSheet, compareCount } from "../src/core/countSheet.js";

const ctx = () => { let n = 0; return { actor: "test@x.com", now: "2026-11-09T10:00:00.000Z", makeId: () => `m${++n}` }; };

// Gerçek eDMS WDMR010 çıktısından alınmış satırlar (başlık satırı tam haliyle).
const HEADER = ["Stok/Hizmet", null, "Kod", null, null, null, null, "Açıklama", null, null, null, null, "İndex", "Birim Fiyat", null, null, "Miktar", null, "İskonto(%)", "Kdv (%)", null, "Toplam", "İskonto", "Kdv", "Fatura Tutarı", null];
const ROWS = [
  ["Tarih/No:", null, "2026-10-23T00:00:00.000", null, null, "/", "DM22026000006913"],
  ["Vade:", null, "2026-10-23T00:00:00.000"],
  ["Firma:", null, "DEMPAR İNŞAAT OTOMOTİV YEDEK PARÇA SANAYİ TİCARET LİMİTED ŞİTKETİ"],
  ["Açıklama:", null, null],
  ["Tip:", null, "Satın Alma"],
  ["Kaynak:", null, "YP Banko"],
  HEADER,
  ["Stok", null, "LTR1610725580OEM", null, null, null, null, "FREN HIDROLIK YAĞI DOT4 500 ML", null, null, null, null, null, "291.67", null, null, "10.0", null, "20.0", "20.0", null, "2916.7", "583.34", "466.67", "2800.0299999999997"],
  [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, "10.0", null, null, null, null, "2916.7", "583.34", "466.67", "2800.0299999999997"],
  ["Tarih/No:", null, "2026-09-16T00:00:00.000", null, null, "/", "5001000012"],
  ["Firma:", null, "DEMİR İNŞ. MİMARLIK AKARYAKIT OTOMOTİV SAN. VE TİC.LDT.ŞTİ."],
  ["Açıklama:", null, "NM0EXXTTREMG61162 / 34EMH581 / E-TRANSIT CUSTOM VAN KM:138700"],
  ["Tip:", null, "Satış"],
  ["Kaynak:", null, "Servis"],
  HEADER,
  ["Hizmet", null, "ERT001", null, null, null, null, "Bakım İşçiliği", null, null, null, null, null, "2750.0", null, null, "1.0", null, null, "20.0", null, "2750.0", "0", "550.0", "3300.0"],
  ["Stok", null, "GDY 301030", null, null, null, null, "MOTOR YAĞI 0W-30 10,50 LİTRE", null, null, null, null, null, "347.82", null, null, "11.5", null, null, "20.0", null, "3999.93", "0", "799.99", "4799.92"],
  [null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, "12.5", null, null, null, null, "6749.93", "0.0", "1349.99", "8099.92"],
];

test("format helpers", () => {
  assert.equal(toNumber("1.234,56"), 1234.56);
  assert.equal(toNumber("2800.0299999999997"), 2800.0299999999997);
  assert.equal(dateKeyFromCell("23.10.2026"), "2026-10-23");
  assert.equal(dateKeyFromCell(new Date(2026, 9, 23)), "2026-10-23");
  assert.equal(itemIdFromSku(" GDY 301030 "), itemIdFromSku("gdy 301030"));
  assert.ok(!itemIdFromSku("a/b.c").includes("/"));
  assert.equal(looseKey("GDY-301 030"), "gdy301030");
});

test("purchase: new card, weighted average cost, decimal qty", () => {
  const c = ctx();
  const first = planPurchase({ no: "F1", supplier: "Dempar", date: "2026-11-01", lines: [{ sku: "X1", name: "Yağ", qty: 2, unitPrice: 100 }] }, {}, c);
  assert.equal(first.items[0].stock, 2);
  assert.equal(first.items[0].cost, 100);
  assert.equal(first.invoiceDoc.totals.gross, 240);
  const byId = { [first.items[0].id]: first.items[0] };
  const second = planPurchase({ no: "F2", supplier: "Dempar", date: "2026-11-02", lines: [{ sku: "x1", qty: 1.5, unitPrice: 200, discountPct: 10 }] }, byId, c);
  assert.equal(second.items[0].stock, 3.5);
  assert.equal(second.items[0].lastCost, 180);
  assert.equal(second.items[0].cost, round4((2 * 100 + 1.5 * 180) / 3.5));
  assert.equal(second.movements[0].stockBefore, 2);
  assert.equal(second.movements[0].stockAfter, 3.5);
});
function round4(v) { return Math.round(v * 10000) / 10000; }

test("issue: blocks overselling, computes profit, reverse restores", () => {
  const c = ctx();
  const item = { ...newItem({ sku: "A", name: "Balata", cost: 100, price: 150 }, c.now), stock: 3 };
  assert.throws(() => planIssue({ no: "S1", date: "2026-11-09", lines: [{ itemId: item.id, qty: 4 }] }, { [item.id]: item }, c), /çıkılamaz/);
  const r = planIssue({ no: "S1", date: "2026-11-09", lines: [{ itemId: item.id, qty: 2 }] }, { [item.id]: item }, c);
  assert.equal(r.items[0].stock, 1);
  assert.equal(r.issueDoc.totals.net, 300);
  assert.equal(r.issueDoc.totals.profit, 100);
  assert.equal(r.movements[0].qty, -2);
  const back = planReverse(r.issueDoc, { [item.id]: r.items[0] }, { ...c, date: "2026-11-09" });
  assert.equal(back.items[0].stock, 3);
  assert.ok(back.doc.cancelled);
  assert.throws(() => planReverse(back.doc, {}, c), /zaten/);
});

test("adjust and count", () => {
  const c = ctx();
  const item = { ...newItem({ sku: "B", name: "Filtre" }, c.now), stock: 5 };
  assert.equal(planAdjust(item, -2, { ...c, date: "2026-11-09" }).items[0].stock, 3);
  assert.throws(() => planAdjust(item, -6, { ...c, date: "2026-11-09" }), /eksi/);
  const counted = planCount([{ itemId: item.id, counted: 7 }], { [item.id]: item }, { ...c, date: "2026-11-09", countNo: "SAY-1" });
  assert.equal(counted.movements[0].qty, 2);
  assert.equal(planCount([{ itemId: item.id, counted: 5 }], { [item.id]: item }, { ...c, date: "x", countNo: "S" }).movements.length, 0);
});

test("stock levels, summary, filter, usage, reorder", () => {
  const items = [
    { id: "1", sku: "GDY-301030", name: "Yağ", stock: 0, minimum: 2, cost: 10, price: 20 },
    { id: "2", sku: "B", name: "Balata", stock: 2, minimum: 2, cost: 100, price: null, favorite: true },
    { id: "3", sku: "C", name: "Silecek", stock: 9, minimum: 2, cost: 50, price: 80 },
    { id: "4", sku: "D", name: "Arşiv", stock: 9, minimum: 2, cost: 50, archived: true },
  ];
  assert.equal(level(items[0]), "out");
  const s = summarize(items);
  assert.equal(s.total, 3);
  assert.equal(s.noPrice, 1);
  assert.equal(s.health, 33);
  assert.deepEqual(filterItems(items, { query: "gdy 301030" }).map((i) => i.id), ["1"]);
  assert.deepEqual(filterItems(items, { lvl: "attention" }).map((i) => i.id), ["1", "2"]);
  assert.deepEqual(filterItems(items, { archived: true }).map((i) => i.id), ["4"]);
  const now = Date.parse("2026-11-09T12:00:00Z");
  const moves = [{ itemId: "3", type: "issue", qty: -9, date: "2026-11-01" }];
  const usage = usageMap(items, moves, { now });
  assert.equal(usage.get("3").cover, 90);
  const series = stockSeries(items[2], moves, { days: 10, now });
  assert.equal(series[0].value, 18);
  const sugg = reorderSuggestions(items, usage);
  assert.deepEqual(sugg.map((x) => x.item.id), ["1", "2"]);
  assert.equal(sugg[0].suggest, 4);
});

test("eDMS WDMR010: parses both invoices with header-detected columns", () => {
  const { invoices, errors } = parseFaturaRaporu(ROWS);
  assert.deepEqual(errors, []);
  assert.equal(invoices.length, 2);
  assert.equal(invoices[0].type, "purchase");
  assert.equal(invoices[0].no, "DM22026000006913");
  assert.equal(invoices[0].date, "2026-10-23");
  assert.equal(invoices[0].lines[0].qty, 10);
  assert.equal(invoices[0].reportGross, 2800.03);
  assert.equal(invoices[1].type, "sale");
  assert.equal(invoices[1].lines.length, 2);
});

test("eDMS purchase analysis matches eDMS amounts one-to-one and imports", () => {
  const [purchase] = parseFaturaRaporu(ROWS).invoices;
  const a = analyzeInvoice(purchase, [], new Set());
  assert.ok(a.match);
  assert.equal(a.totals.net, 2333.36);
  assert.equal(a.totals.gross, 2800.03);
  assert.equal(a.counts.fresh, 1);
  assert.ok(a.importable);
  const plan = planPurchase(toPurchaseInput(a), {}, ctx());
  assert.equal(plan.items[0].stock, 10);
  assert.equal(plan.items[0].cost, 233.336);
  assert.equal(plan.invoiceDoc.id, a.docId);
  const again = analyzeInvoice(purchase, plan.items, new Set([plan.invoiceDoc.id]));
  assert.ok(again.already);
  assert.equal(again.importable, false);
  assert.equal(again.lines[0].match, "exact");
});

test("eDMS sale analysis: loose match, service skipped, shortage flagged, decimal qty", () => {
  const sale = parseFaturaRaporu(ROWS).invoices[1];
  const items = [{ id: itemIdFromSku("GDY-301030"), sku: "GDY-301030", name: "Yağ", stock: 20, cost: 300 }];
  const a = analyzeInvoice(sale, items, new Set());
  assert.ok(a.match);
  assert.equal(a.counts.service, 1);
  assert.equal(a.lines[1].match, "loose");
  assert.equal(a.lines[1].stockAfter, 8.5);
  const input = toIssueInput(a);
  assert.equal(input.plate, "34EMH581");
  const plan = planIssue(input, { [items[0].id]: items[0] }, ctx());
  assert.equal(plan.items[0].stock, 8.5);
  const short = analyzeInvoice(sale, [{ ...items[0], stock: 5 }], new Set());
  assert.equal(short.counts.short, 1);
});

test("count sheet: header detection, merge duplicates, compare", () => {
  const { lines, detected } = parseCountSheet([
    ["DEPO SAYIM LİSTESİ"],
    ["Stok Kodu", "Stok Adı", "Bakiye"],
    ["GDY 301030", "Yağ", "5"],
    ["GDY-301030", "Yağ", "2,5"],
    ["ZZZ", "Yok", 1],
  ]);
  assert.ok(detected);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].qty, 7.5);
  const rows = compareCount(lines, [{ id: "a", sku: "GDY-301030", name: "Yağ", stock: 7.5 }, { id: "b", sku: "Q", name: "Q", stock: 3 }]);
  assert.deepEqual(rows.map((r) => r.status), ["ok", "missing", "notcounted"]);
});

test("sale with labor: labor goes to revenue and profit, not stock; totals match eDMS invoice total", () => {
  const sale = parseFaturaRaporu(ROWS).invoices[1];
  const items = [{ id: itemIdFromSku("GDY-301030"), sku: "GDY-301030", name: "Yağ", stock: 20, cost: 300 }];
  const a = analyzeInvoice(sale, items, new Set());
  assert.ok(a.match);
  assert.equal(a.totals.laborNet, 2750);
  assert.equal(a.services.length, 1);
  assert.equal(a.totals.fullGross, 8099.92);
  const plan = planIssue(toIssueInput(a), { [items[0].id]: items[0] }, ctx());
  assert.equal(plan.items[0].stock, 8.5);
  assert.equal(plan.issueDoc.totals.partsNet, 3999.93);
  assert.equal(plan.issueDoc.totals.laborNet, 2750);
  assert.equal(plan.issueDoc.totals.net, 6749.93);
  assert.equal(plan.issueDoc.totals.gross, 8099.92);
  assert.equal(plan.issueDoc.totals.profit, round2(3999.93 - 11.5 * 300 + 2750));
});
function round2(v) { return Math.round(v * 100) / 100; }

test("labor-only sale and backfill of labor onto an already imported sale", async () => {
  const { createMemoryStore } = await import("../src/store/memoryStore.js");
  const store = createMemoryStore();
  const labor = planIssue({ no: "S-9", date: "2026-11-09", services: [{ name: "Fren bakım işçiliği", unitPrice: 1000 }] }, {}, ctx());
  assert.equal(labor.issueDoc.totals.net, 1000);
  assert.equal(labor.issueDoc.totals.profit, 1000);
  assert.equal(labor.movements.length, 0);
  // Eski kayıt: işçiliksiz satış
  const sale = parseFaturaRaporu(ROWS).invoices[1];
  await store.purchase({ no: "P1", supplier: "x", date: "2026-09-01", lines: [{ sku: "GDY-301030", qty: 20, unitPrice: 300 }] });
  let st; store.subscribe((x) => { st = x; })();
  const a0 = analyzeInvoice(sale, st.items, new Set());
  await store.issue({ ...toIssueInput(a0), services: [] });
  store.subscribe((x) => { st = x; })();
  const existing = new Map(st.issues.map((d) => [d.id, d]));
  const a1 = analyzeInvoice(sale, st.items, existing);
  assert.ok(a1.already);
  assert.ok(a1.backfill);
  const res = await store.importEdms([a1]);
  assert.ok(res[0].ok && res[0].backfill, res[0].error);
  store.subscribe((x) => { st = x; })();
  assert.equal(st.issues[0].totals.laborNet, 2750);
  assert.equal(st.items[0].stock, 8.5);
  const a2 = analyzeInvoice(sale, st.items, new Map(st.issues.map((d) => [d.id, d])));
  assert.equal(a2.backfill, false);
});

test("eDMS sale with short stock is kept: available qty from stock, rest as uncarded revenue", () => {
  const sale = parseFaturaRaporu(ROWS).invoices[1];
  const items = [{ id: itemIdFromSku("GDY-301030"), sku: "GDY-301030", name: "Yağ", stock: 4, cost: 300 }];
  const a = analyzeInvoice(sale, items, new Set());
  const input = toIssueInput(a);
  assert.throws(() => planIssue(input, { [items[0].id]: items[0] }, ctx()), /çıkılamaz/);
  const plan = planIssue(input, { [items[0].id]: items[0] }, { ...ctx(), clampShort: true });
  assert.equal(plan.items[0].stock, 0);
  assert.equal(plan.movements[0].qty, -4);
  assert.equal(plan.issueDoc.shortages[0].missing, 7.5);
  assert.equal(plan.issueDoc.totals.net, 6749.93);
  assert.equal(plan.issueDoc.totals.gross, 8099.92);
  assert.equal(plan.issueDoc.edmsGross, 8099.92);
});

test("count sheet: eDMS WDMR002 Stok Mevcut Raporu columns", () => {
  const { lines, detected } = parseCountSheet([
    ["DEMİR İNŞ. MİMARLIK"], ["STOK MEVCUT RAPORU"],
    ["Stok Kodu", "Stok Adı", "Stok Grubu", "Ambar", "İşyeri", "Fiili Miktar", "Birim", "Min.Stok", "Maks.Stok", "Lokasyon"],
    ["GDY 301030", "MOTOR YAĞI", "YAĞ", "YEDEK PARÇA AMBARI", "DEMİR", "48,50", "LİTRE", null, null, null],
    ["0164.88ALT", "CONTA", "SARF", "YEDEK PARÇA AMBARI", "DEMİR", "90,00", "ADET", null, null, null],
  ]);
  assert.ok(detected);
  assert.deepEqual(lines.map((l) => [l.sku, l.qty]), [["GDY 301030", 48.5], ["0164.88ALT", 90]]);
});

test("vehicle memory: parse note, auto-link parts, plate fallback, manual fits", async () => {
  const { parseVehicleNote, buildCompat, searchVehicles, vehicleParts, partVehicles } = await import("../src/core/vehicles.js");
  assert.deepEqual(parseVehicleNote("VF3MCYHZRKS123456 / 55 ABC 123 / 3008 1.6 HDI"), { vin: "VF3MCYHZRKS123456", plate: "55 ABC 123", brand: "PEUGEOT", model: "3008 1.6 HDI" });
  assert.equal(parseVehicleNote("55 DE 77 / Fiat Egea").brand, "FIAT");
  assert.equal(parseVehicleNote("55 DE 77 / Fiat Egea").model, "EGEA");
  const items = [{ id: "a", sku: "1609414480", name: "Yağ filtresi", stock: 3, minimum: 1 }, { id: "b", sku: "B-1", name: "Balata", stock: 0, minimum: 1, fits: [{ brand: "PEUGEOT", model: "208" }] }];
  const issues = [
    { id: "s1", date: "2026-11-01", plate: "55 ABC 123", vin: "VF3MCYHZRKS123456", brand: "PEUGEOT", vehicleModel: "3008 1.6 HDI", customer: "Ali", lines: [{ itemId: "a", sku: "1609414480", name: "Yağ filtresi", qty: 1, unitPrice: 300 }], services: [] },
    { id: "s2", date: "2026-11-05", plate: "55 abc 123", lines: [{ itemId: "a", sku: "1609414480", name: "Yağ filtresi", qty: 1, unitPrice: 320 }], services: [{ kind: "part", code: "X9", name: "Silecek", qty: 2, unitPrice: 100 }] },
    { id: "s3", date: "2026-11-06", plate: "55 ZZ 9", lines: [{ itemId: "a", sku: "1609414480", name: "Yağ filtresi", qty: 1 }], services: [] },
    { id: "s4", date: "2026-11-07", plate: "55 ABC 123", cancelled: true, lines: [{ itemId: "b", sku: "B-1", name: "Balata", qty: 1 }], services: [] },
  ];
  const c = buildCompat(issues, items);
  const v = c.vehicles.get("PEUGEOT|3008 1.6 HDI");
  assert.equal(v.services, 2);
  const parts = vehicleParts(v, c.itemsById);
  assert.equal(parts[0].sku, "1609414480");
  assert.equal(parts[0].times, 2);
  assert.equal(parts[0].lastPrice, 320);
  assert.ok(parts.some((p) => p.sku === "X9"));
  assert.ok(!parts.some((p) => p.sku === "B-1"));
  assert.ok(c.vehicles.has("PLAKA|55 ZZ 9"));
  assert.equal(searchVehicles(c, "3008")[0].key, "PEUGEOT|3008 1.6 HDI");
  assert.equal(searchVehicles(c, "55abc123")[0].key, "PEUGEOT|3008 1.6 HDI");
  assert.equal(partVehicles(c, "b")[0].key, "PEUGEOT|208");
});

test("pricing: last buy/sale, cost change, suggestion from historical markup", async () => {
  const { buildPricing, roundPrice } = await import("../src/core/pricing.js");
  assert.equal(roundPrice(123.2), 124);
  assert.equal(roundPrice(1234.2), 1235);
  assert.equal(roundPrice(12.1), 12.5);
  const items = [{ id: "a", sku: "A", name: "Filtre", cost: 110, lastCost: 120, price: null }, { id: "b", sku: "B", name: "Yeni", cost: 200, lastCost: 200, price: 210 }];
  const invoices = [
    { id: "p1", date: "2026-10-01", supplier: "X", lines: [{ itemId: "a", qty: 2, net: 200 }] },
    { id: "p2", date: "2026-11-10", supplier: "Y", lines: [{ itemId: "a", qty: 1, net: 120 }, { itemId: "b", qty: 1, net: 200 }] },
    { id: "p3", date: "2026-11-11", supplier: "Y", cancelled: true, lines: [{ itemId: "a", qty: 1, net: 999 }] },
  ];
  const issues = [{ id: "s1", date: "2026-10-05", customer: "Ali", plate: "55 A 1", lines: [{ itemId: "a", qty: 1, net: 150, cost: 50 }] }];
  const p = buildPricing(items, invoices, issues, 35);
  const a = p.get("a");
  assert.equal(a.lastCost, 120);
  assert.equal(a.costChangePct, 20);
  assert.equal(a.lastSale.unit, 150);
  assert.equal(a.markup, 50);
  assert.equal(a.suggested, 180);
  assert.equal(a.suggestedGross, 216);
  assert.equal(a.costRiseSinceSale, 20);
  assert.ok(a.needsUpdate);
  const b = p.get("b");
  assert.equal(b.markup, 35);
  assert.equal(b.suggested, 270);
  assert.ok(b.priceLow);
});

test("categorize: part names map to categories", async () => {
  const { suggestCategory, isUncategorized } = await import("../src/core/categorize.js");
  const cases = {
    "BALATA SPREYİ 500 ML": "Bakım kimyasalları & katkılar", "E:4 FR BR PADS": "Fren sistemi", "2Lİ FR DİS KİTİ": "Fren sistemi",
    "HAVA F?LTRES?": "Filtreler", "E:FILTRE GAZOL": "Filtreler", "DİZEL KATKI PARTİKÜL FİLTRE TEMİZLEYİCİ": "Bakım kimyasalları & katkılar",
    "PREMIUM C3 5W-30 5LT": "Motor yağları & sıvılar", "OPAR OLIO 0W-20": "Motor yağları & sıvılar", "9802840180 BUJİ EP6": "Ateşleme",
    "ALTERNATOR KAYIS KIT ERUPAR": "Triger, zincir & kayışlar", "ALTERNATOR RULMAN KIA": "Elektrik & aydınlatma", "MOTORL FAN GRUBU KUM ELEK KUTU": "Soğutma sistemi",
    "DEBRIYAJ RULMANI VWSKODA": "Debriyaj & aktarma", "SAĞ ROTBAŞI 308": "Süspansiyon & direksiyon", "KRANK KEÇE ARKA": "Motor parçaları",
    "CAMURLUK DAVLUMBAZI ON SAG": "Kaporta & dış aksam", "RADYATÖR TEMİZLEYİCİ 300 ML": "Bakım kimyasalları & katkılar", "XYZ 123": "Diğer",
  };
  Object.entries(cases).forEach(([name, cat]) => assert.equal(suggestCategory(name), cat, name));
  assert.ok(isUncategorized("YPARCA") && isUncategorized("") && !isUncategorized("Filtreler"));
});

test("price policy: bands, category override, floor, last sale kept, fit to target", async () => {
  const { tierPrices, quoteTotals, fitToTarget, DEFAULT_POLICY } = await import("../src/core/pricePolicy.js");
  // Varsayılan: KDV hariç alış × 1,42; Uygun ×1,32, Kârlı ×1,52.
  const chain = tierPrices(6416.66, { policy: DEFAULT_POLICY });
  assert.equal(chain.markup, 42);
  assert.equal(chain.dengeli, 9112);
  assert.equal(chain.uygun, 8470);
  assert.equal(chain.karli, 9754);
  assert.ok(chain.uygun > 6416.66 * 1.2, "uygun fiyat KDV dahil alışın üstünde");
  const cheap = tierPrices(50, { policy: DEFAULT_POLICY });
  assert.ok(cheap.uygun < cheap.dengeli && cheap.dengeli < cheap.karli);
  assert.ok(cheap.dengeli - 50 >= 40, "min profit applies to cheap parts");
  const banded = { ...DEFAULT_POLICY, bands: [{ upTo: 2000, markup: 50 }, { upTo: null, markup: 25 }] };
  const dear = tierPrices(8000, { policy: banded });
  assert.equal(dear.markup, 25);
  assert.equal(dear.dengeli, 10000);
  assert.equal(dear.floor, 8640);
  const cat = tierPrices(1000, { category: "Motor yağları & sıvılar", policy: { ...DEFAULT_POLICY, categories: { "Motor yağları & sıvılar": 20 } } });
  assert.equal(cat.markup, 20);
  assert.equal(cat.dengeli, 1200);
  const kept = tierPrices(1000, { lastSale: { unit: 1400 }, policy: DEFAULT_POLICY });
  assert.equal(kept.recommended, 1400);
  assert.equal(kept.reason, "son satış fiyatı korunuyor");
  const notKept = tierPrices(1000, { lastSale: { unit: 1050 }, policy: DEFAULT_POLICY });
  assert.equal(notKept.recommended, notKept.dengeli);
  assert.equal(tierPrices(0, { policy: DEFAULT_POLICY }), null);
  const lines = [{ key: "a", qty: 1, price: 1350, cost: 1000, floor: 1080 }, { key: "b", qty: 2, price: 150, cost: 100, floor: 108 }];
  const labor = [{ qty: 1, price: 500 }];
  const t = quoteTotals(lines, labor);
  assert.equal(t.net, 2150);
  assert.equal(t.profit, 950);
  const fit = fitToTarget(lines, labor, 2400);
  const after = quoteTotals(fit.lines, labor);
  assert.ok(fit.reachable);
  assert.ok(Math.abs(after.gross - 2400) < 1, String(after.gross));
  const tooLow = fitToTarget(lines, labor, 1500);
  assert.equal(tooLow.reachable, false);
  assert.ok(tooLow.lines.every((l) => l.price >= l.floor));
  assert.equal(tooLow.minGross, 2155.2);
});

test("labor: default rate 2750/h and job hours", async () => {
  const { normalizePolicy, laborPrice } = await import("../src/core/pricePolicy.js");
  const p = normalizePolicy(undefined);
  assert.equal(p.laborRate, 2750);
  const triger = p.laborJobs.find((j) => j.name === "Triger seti değişimi");
  assert.equal(laborPrice(triger.hours, p.laborRate), 9625);
  assert.equal(laborPrice(0.75, 2750), 2062.5);
  assert.equal(normalizePolicy({ laborRate: 3000, laborJobs: [{ name: " Yağ değişimi ", hours: "0.5" }, { name: "" }] }).laborJobs.length, 1);
});

test("eDMS discount: list → discount % and back; history keeps list price", async () => {
  const { discountFor, priceFromDiscount } = await import("../src/core/pricePolicy.js");
  const { priceHistory } = await import("../src/core/pricing.js");
  assert.equal(discountFor(1000, 850), 15);
  assert.equal(discountFor(1643.08, 1500), 8.71);
  assert.equal(priceFromDiscount(1643.08, 8.71), 1499.97);
  assert.equal(discountFor(1000, 1100), -10);
  assert.equal(discountFor(0, 100), null);
  const h = priceHistory([], [{ id: "s", date: "2026-11-01", no: "S1", lines: [{ itemId: "a", qty: 2, unitPrice: 500, discountPct: 10, net: 900, cost: 600 }] }]);
  const sale = h.get("a").sales[0];
  assert.equal(sale.list, 500);
  assert.equal(sale.unit, 450);
  assert.equal(sale.disc, 10);
});

test("eDMS Detay Faaliyet Raporu → work orders → vehicle memory", async () => {
  const { parseDetailReport, woDate } = await import("../src/core/workorders.js");
  const { buildCompat, searchVehicles, vehicleParts } = await import("../src/core/vehicles.js");
  assert.equal(woDate("01/10/26"), "2026-10-01");
  const H = ["Marka","Govde","Model","Model Yılı","Plaka","Geliş Km","Müşteri","Tel 1","İş Emri","İş Emri Türü","Açılış Tarihi","Tahsil Tipi","Miktar/Katsayı","İşçilik Tutarı","Yedek Parça Tutar","Harici Tutar","Toplam Tutar","İskonto Tutar","Kdv Dahil","İşçilik İsk.","YP İsk.","Harici İsk.","Müşteri","Finansal Müşteri","Şasi No","Kasko","Trf","Sorumlu","Kapanış Tarihi","Fat. Tar"];
  const e6 = ["","","","","",""];
  const rows = [
    ["DEMİR İNŞ. DETAY FALİYET RAPORU"], H,
    ["OPEL","COMBO","COMBO EDITION 1.5 DIZEL MT6 130 FL","2026","55AVG474","30.500","ALTAN KARATAŞ","0541","2026-1001001","MEKANIK","01/10/26","MÜŞTERİ","","1.700,00","6.237,88","0,00","7.937,88","674,47","8.716,10","0,00","674,47","0,00","ALTAN","335","ALTAN","335","W0VEDYHZ3SJ983805","","","BURHAN","01/10/26","01/10/26"],
    [...e6,"GRT-605305","MOTOR YAĞI 5W30","4","0,00","1.060,00","0,00","1.060,00","0,00","1.272,00"],
    [...e6,"1609988980","MQP POLEN FİLTRESİ","1","0,00","707,81","0,00","707,81","70,78","764,43"],
    [...e6,"ERT001","Bakım İşçiliği","1","1.700,00","0,00","0,00","1.700,00","0,00","2.040,00"],
    H,
    ["OPEL","COMBO","COMBO EDITION 1.5 DIZEL MT6 130 FL","2025","55XYZ01","12.000","AHMET","0","2026-1002005","MEKANIK","05/11/26","MÜŞTERİ","","0,00","707,81","0,00","707,81","0,00","849,37","","","","AHMET","1","AHMET","1","W0VEDYHZ3SJ111111","","","","05/11/26",""],
    [...e6,"1609988980","MQP POLEN FİLTRESİ","1","0,00","707,81","0,00","707,81","0,00","849,37"],
  ];
  const orders = parseDetailReport(rows);
  assert.equal(orders.length, 2);
  assert.equal(orders[0].vin, "W0VEDYHZ3SJ983805");
  assert.equal(orders[0].date, "2026-10-01");
  assert.equal(orders[0].closed, "2026-10-01");
  assert.equal(orders[1].vin, "W0VEDYHZ3SJ111111");
  assert.equal(orders[0].lines.length, 3);
  assert.equal(orders[0].lines[2].kind, "job");
  assert.equal(orders[0].lines[0].qty, 4);
  const items = [{ id: "pf", sku: "1609988980", name: "Polen filtresi", stock: 2, minimum: 0 }];
  const sale = { id: "s", date: "2026-10-03", plate: "55AVG474", customer: "ALTAN", lines: [{ itemId: "pf", sku: "1609988980", name: "Polen", qty: 1, unitPrice: 707.81 }], services: [] };
  const c = buildCompat([sale], items, orders);
  const v = searchVehicles(c, "combo")[0];
  assert.equal(v.key, "OPEL|COMBO EDITION 1.5 DIZEL MT6 130 FL");
  assert.equal(v.services, 2, "sale covered by work order is not double counted");
  const parts = vehicleParts(v, c.itemsById);
  assert.equal(parts[0].sku, "1609988980");
  assert.equal(parts[0].times, 2);
  assert.ok(parts.some((p) => p.sku === "GRT-605305"));
  assert.ok(!parts.some((p) => p.sku === "ERT001"));
  assert.equal(v.jobs.get("Bakım İşçiliği").times, 1);
  assert.equal(searchVehicles(c, "W0VEDYHZ3SJ111111")[0].key, v.key);
  assert.throws(() => parseDetailReport([["x"]]));
});

test("TR amount parsing and copy format", async () => {
  const { toAmount, amountText } = await import("../src/core/format.js");
  assert.equal(toAmount("9.179,835"), 9179.835);
  assert.equal(toAmount("9.179"), 9179);
  assert.equal(toAmount("1.234.567,5"), 1234567.5);
  assert.equal(toAmount("9179,83"), 9179.83);
  assert.equal(toAmount("9179.83"), 9179.83);
  assert.equal(toAmount("₺ 7.260,00"), 7260);
  assert.equal(amountText(9179.835), "9.179,835");
  assert.equal(amountText(9112), "9.112,00");
  assert.equal(amountText(8.55, 0), "8,55");
  assert.equal(amountText(5, 0), "5");
});
