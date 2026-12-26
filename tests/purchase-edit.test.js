import test from "node:test";
import assert from "node:assert/strict";
import { createMemoryStore } from "../src/store/memoryStore.js";
import { itemIdFromSku } from "../src/core/format.js";

function setup() {
  const store = createMemoryStore();
  let s;
  store.subscribe((x) => { s = x; });
  return { store, get: () => s };
}
const item = (s, sku) => s.items.find((i) => i.id === itemIdFromSku(sku));

test("alış düzenleme: yalnız başlık → stok ve hareket değişmez", async () => {
  const { store, get } = setup();
  const inv = await store.purchase({ no: "A-1", supplier: "DEMPAR", date: "2026-12-01", lines: [{ sku: "K1", name: "Balata", qty: 4, unitPrice: 100 }] });
  const moves = get().movements.length;
  const next = await store.editPurchase(inv.id, { no: "A-1X", supplier: "MERCANLAR", date: "2026-12-02", note: "numara düzeltildi" });
  assert.equal(next.no, "A-1X");
  assert.equal(next.supplier, "MERCANLAR");
  assert.equal(next.edits.length, 1);
  assert.equal(next.edits[0].before.no, "A-1");
  assert.equal(get().movements.length, moves);
  assert.equal(item(get(), "K1").stock, 4);
  assert.equal(get().invoices.length, 1);
});

test("alış düzenleme: miktar ve fiyat değişince stok ve ortalama maliyet düzelir", async () => {
  const { store, get } = setup();
  await store.purchase({ no: "A-0", supplier: "X", date: "2026-11-30", lines: [{ sku: "K1", name: "Balata", qty: 2, unitPrice: 80 }] });
  const inv = await store.purchase({ no: "A-1", supplier: "X", date: "2026-12-01", lines: [{ sku: "K1", name: "Balata", qty: 4, unitPrice: 100 }] });
  // 2×80 + 4×100 = 560 / 6
  assert.equal(item(get(), "K1").stock, 6);
  // Yanlış girilmiş: aslında 3 adet × 90 ve bir de K2 var.
  await store.editPurchase(inv.id, { lines: [{ sku: "K1", name: "Balata", qty: 3, unitPrice: 90 }, { sku: "K2", name: "Disk", qty: 1, unitPrice: 500 }] });
  const k1 = item(get(), "K1");
  assert.equal(k1.stock, 5);
  assert.equal(Math.round(k1.cost * 100) / 100, Math.round(((2 * 80 + 3 * 90) / 5) * 100) / 100);
  assert.equal(item(get(), "K2").stock, 1);
  const doc = get().invoices.find((d) => d.id === inv.id);
  assert.equal(doc.lines.length, 2);
  assert.equal(doc.totals.net, 770);
  assert.equal(doc.cancelled, false);
  assert.ok(get().movements.some((m) => m.type === "reversal" && /düzeltme/.test(m.note)));
});

test("alış düzenleme: satılmış adedin altına düşürülemez, çakışan numara reddedilir", async () => {
  const { store } = setup();
  const inv = await store.purchase({ no: "A-1", supplier: "X", date: "2026-12-01", lines: [{ sku: "K1", name: "Balata", qty: 4, unitPrice: 100 }] });
  await store.purchase({ no: "A-2", supplier: "X", date: "2026-12-01", lines: [{ sku: "K9", name: "Filtre", qty: 1, unitPrice: 10 }] });
  await store.issue({ no: "S-1", date: "2026-12-02", lines: [{ sku: "K1", qty: 3, unitPrice: 150 }] });
  await assert.rejects(() => store.editPurchase(inv.id, { lines: [{ sku: "K1", name: "Balata", qty: 2, unitPrice: 100 }] }), /satılmış/);
  await assert.rejects(() => store.editPurchase(inv.id, { no: "A-2" }), /zaten kayıtlı/);
});
