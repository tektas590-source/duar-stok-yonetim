import React, { useEffect, useMemo, useState } from "react";
import { Button, Empty, Field, Icon, PageHead } from "../kit.jsx";
import { useApp } from "../context.js";
import { amountText, dateLabel, looseKey, money, qty, round, toAmount } from "../../core/format.js";
import { DEFAULT_POLICY, discountFor, fitToTarget, laborPrice, normalizePolicy, priceFromDiscount, quoteTotals, roundPrice, tierPrices, TIERS } from "../../core/pricePolicy.js";
import { CATEGORY_NAMES } from "../../core/categorize.js";
import { nextPlanNo } from "../../core/plans.js";
import { buildCompat, splitBrandModel } from "../../core/vehicles.js";
import { usePolicy, usePricing } from "../pricing.jsx";
import { DEFAULT_TEMPLATES, GROUP_LABEL } from "../../core/management.js";

const KEY = "duar-quote";
const k = () => Math.random().toString(36).slice(2);
const norm = (s) => String(s || "").replace(/\s+/g, "").toLocaleUpperCase("tr");
const blankHead = { customer: "", plate: "", vehicle: "", phone: "" };

// Tıklayınca tutarı "9.179,835" biçiminde (₺ olmadan) panoya kopyalar.
function Amt({ value, children, className = "", digits = 2 }) {
  const { toast } = useApp();
  const copy = async (e) => {
    e.stopPropagation();
    const text = amountText(value, digits);
    try { await navigator.clipboard.writeText(text); toast(`Kopyalandı: ${text}`); } catch { toast("Kopyalanamadı.", "bad"); }
  };
  return <span role="button" tabIndex={0} className={`amt ${className}`} title="Kopyalamak için tıkla" onClick={copy} onKeyDown={(e) => { if (e.key === "Enter") copy(e); }}>{children ?? money(value)}</span>;
}

function loadDraft() {
  try { return JSON.parse(sessionStorage.getItem(KEY)) || null; } catch { return null; }
}

// Kâr kuralları: fiyat kademeleri, kategori oranları, alt sınır.
function PolicyEditor({ policy, onClose }) {
  const { store, run } = useApp();
  const [p, setP] = useState(() => JSON.parse(JSON.stringify(policy)));
  const setBand = (i, patch) => setP({ ...p, bands: p.bands.map((b, j) => (j === i ? { ...b, ...patch } : b)) });
  const example = (cost) => tierPrices(cost, { policy: p });
  return (
    <section className="panel pad policy">
      <div className="panel-head"><h3>Kâr kuralları</h3><span className="muted">Tüm cihazlarda ortak · KDV hariç</span></div>
      <div className="policy-grid">
        <div>
          <div className="mult-box">
            <label>Dengeli satış fiyatı = KDV hariç alış ×
              <input type="number" min="1" max="4" step="0.01" value={p.bands.length === 1 ? Math.round((1 + Number(p.bands[0].markup) / 100) * 100) / 100 : ""} placeholder="kademeli" onChange={(e) => { const m = Number(String(e.target.value).replace(",", ".")); if (m > 0) setP({ ...p, bands: [{ upTo: null, markup: Math.round((m - 1) * 10000) / 100 }] }); }} aria-label="Kâr çarpanı" />
            </label>
            <small className="muted">Uygun ×{p.bands.length === 1 ? (Math.round((1 + (Number(p.bands[0].markup) - Number(p.spread)) / 100) * 100) / 100).toString().replace(".", ",") : "…"} · Kârlı ×{p.bands.length === 1 ? (Math.round((1 + (Number(p.bands[0].markup) + Number(p.spread)) / 100) * 100) / 100).toString().replace(".", ",") : "…"}. Ucuz/pahalı parçaya farklı oran için aşağıya kademe ekleyin.</small>
          </div>
          <h4>Alış fiyatına göre kâr oranı (Dengeli)</h4>
          <p className="muted">Ucuz parçada oran yüksek, pahalı parçada düşük olmalı; böylece hem kâr edilir hem fiyat makul kalır.</p>
          <table className="table policy-bands">
            <thead><tr><th>Alış fiyatı</th><th className="num">Kâr %</th><th className="num">Örnek</th></tr></thead>
            <tbody>{p.bands.map((b, i) => {
              const from = i ? p.bands[i - 1].upTo : 0;
              const sample = b.upTo ? (Number(from) + Number(b.upTo)) / 2 : Number(from) * 1.5;
              const ex = example(sample);
              return (
                <tr key={i}>
                  <td>{b.upTo === null ? `${money(from)} üstü` : <span className="band-in">{money(from)} – <input type="number" min="1" value={b.upTo} onChange={(e) => setBand(i, { upTo: e.target.value })} aria-label="Üst sınır" /></span>}</td>
                  <td className="num"><input type="number" min="0" max="300" value={b.markup} onChange={(e) => setBand(i, { markup: e.target.value })} aria-label="Kâr oranı" /></td>
                  <td className="num muted">{ex ? `${money(sample)} → ${money(ex.dengeli)}` : "—"}</td>
                </tr>
              );
            })}</tbody>
          </table>
          <div className="chips">
            <Button icon="plus" onClick={() => { const last = p.bands[p.bands.length - 1]; const prevUp = p.bands.length > 1 ? Number(p.bands[p.bands.length - 2].upTo) : 0; setP({ ...p, bands: [...p.bands.slice(0, -1), { upTo: prevUp ? prevUp * 4 : 500, markup: last.markup }, { upTo: null, markup: last.markup }] }); }}>Kademe ekle</Button>
            {p.bands.length > 1 ? <Button icon="close" onClick={() => setP({ ...p, bands: [...p.bands.slice(0, -2), { upTo: null, markup: p.bands[p.bands.length - 1].markup }] })}>Son kademeyi kaldır</Button> : null}
          </div>
        </div>
        <div>
          <h4>Genel ayarlar</h4>
          <div className="form-grid cols-2">
            <Field label="Uygun / Kârlı farkı (puan)" hint="Uygun = Dengeli − fark, Kârlı = Dengeli + fark"><input type="number" min="0" max="80" value={p.spread} onChange={(e) => setP({ ...p, spread: e.target.value })} /></Field>
            <Field label="Parça başı en az kâr (₺)" hint="Çok ucuz parçada bile en az bu kadar kazan"><input type="number" min="0" value={p.minProfit} onChange={(e) => setP({ ...p, minProfit: e.target.value })} /></Field>
            <Field label="Alt sınır (alış + %)" hint="Bunun altı zarar sayılır; uyarı verir"><input type="number" min="0" max="50" value={p.floorPct} onChange={(e) => setP({ ...p, floorPct: e.target.value })} /></Field>
            <Field label="Son satış fiyatını koru" hint="Aralıktaysa müşteriye aynı fiyatı ver"><select value={p.keepLastSale ? "1" : "0"} onChange={(e) => setP({ ...p, keepLastSale: e.target.value === "1" })}><option value="1">Evet</option><option value="0">Hayır</option></select></Field>
          </div>
          <h4>İşçilik</h4>
          <div className="form-grid cols-2">
            <Field label="Saatlik işçilik ücreti (₺, KDV hariç)"><input type="number" min="0" step="10" value={p.laborRate} onChange={(e) => setP({ ...p, laborRate: e.target.value })} /></Field>
          </div>
          <div className="job-edit">
            {p.laborJobs.map((j, i) => (
              <div key={i}>
                <input value={j.name} onChange={(e) => setP({ ...p, laborJobs: p.laborJobs.map((x, y) => (y === i ? { ...x, name: e.target.value } : x)) })} aria-label="İş adı" />
                <input type="number" min="0" step="0.25" value={j.hours} onChange={(e) => setP({ ...p, laborJobs: p.laborJobs.map((x, y) => (y === i ? { ...x, hours: e.target.value } : x)) })} aria-label="Saat" />
                <span className="muted">{money(laborPrice(j.hours, p.laborRate))}</span>
                <button type="button" className="icon-btn sm danger" onClick={() => setP({ ...p, laborJobs: p.laborJobs.filter((_, y) => y !== i) })} aria-label="Sil"><Icon name="close" size={13} /></button>
              </div>
            ))}
            <Button icon="plus" onClick={() => setP({ ...p, laborJobs: [...p.laborJobs, { name: "", hours: 1 }] })}>İş ekle</Button>
          </div>
          <h4>Kategoriye özel kâr % <small className="muted">(boş = kademe)</small></h4>
          <div className="policy-cats">{CATEGORY_NAMES.filter((c) => c !== "Diğer").map((c) => (
            <label key={c}><span>{c}</span><input type="number" min="0" max="300" value={p.categories[c] ?? ""} placeholder="—" onChange={(e) => setP({ ...p, categories: { ...p.categories, [c]: e.target.value } })} /></label>
          ))}</div>
        </div>
      </div>
      <div className="policy-foot">
        <Button onClick={() => setP(JSON.parse(JSON.stringify(DEFAULT_POLICY)))}>Varsayılana dön</Button>
        <Button onClick={onClose}>Kapat</Button>
        <Button variant="primary" icon="check" onClick={async () => { if (await run(() => store.savePricePolicy(normalizePolicy(p)).catch((error) => { if (/permission|insufficient/i.test(error?.message || "")) throw new Error("Kâr kuralları kaydedilemedi: Firebase kuralına \"settings\" izni eklenmeli (Firestore → Kurallar)."); throw error; }), "Kâr kuralları kaydedildi; tüm öneriler güncellendi.")) onClose(); }}>Kaydet</Button>
      </div>
    </section>
  );
}

export const QUOTE_STATUS = { given: "Verildi", accepted: "Onaylandı", rejected: "Reddedildi" };

// Kayıtlı teklifler: ara, aç, durumunu değiştir.
function SavedQuotes({ quotes, onOpen, onClose }) {
  const { store, run } = useApp();
  const [q, setQ] = useState("");
  const [st, setSt] = useState("all");
  const list = quotes.filter((x) => (st === "all" || x.status === st) && (!q.trim() || `${x.no} ${x.head?.plate} ${x.head?.customer} ${x.head?.vehicle} ${(x.lines || []).map((l) => `${l.sku} ${l.name}`).join(" ")}`.toLocaleLowerCase("tr").includes(q.trim().toLocaleLowerCase("tr")) || norm(x.head?.plate).includes(norm(q))));
  return (
    <section className="panel pad saved-quotes">
      <div className="panel-head"><h3>Kayıtlı teklifler <small className="muted">{quotes.length}</small></h3><button type="button" className="icon-btn sm" onClick={onClose} aria-label="Kapat"><Icon name="close" size={14} /></button></div>
      <div className="toolbar">
        <div className="plan-seg">{[["all", "Tümü"], ...Object.entries(QUOTE_STATUS)].map(([kk, label]) => <button key={kk} type="button" className={st === kk ? "on" : ""} onClick={() => setSt(kk)}>{label} <b>{kk === "all" ? quotes.length : quotes.filter((x) => x.status === kk).length}</b></button>)}</div>
        <label className="search"><Icon name="search" size={16} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plaka, müşteri, araç, parça veya teklif no…" aria-label="Teklif ara" /></label>
      </div>
      {list.length ? (
        <div className="table-scroll">
          <table className="table">
            <thead><tr><th>TEKLİF</th><th>MÜŞTERİ · ARAÇ</th><th className="num">KALEM</th><th className="num">TOPLAM (KDV DAHİL)</th><th className="num">KÂR</th><th>DURUM</th><th /></tr></thead>
            <tbody>{list.map((x) => (
              <tr key={x.id} className="row" onClick={() => onOpen(x)}>
                <td className="stack"><span className="mono strong">{x.no}</span><small>{dateLabel(String(x.createdAt).slice(0, 10))}</small></td>
                <td className="stack"><span>{x.head?.plate || "—"} · {x.head?.customer || "Müşteri yok"}</span><small>{x.head?.vehicle || ""}</small></td>
                <td className="num">{(x.lines || []).length + (x.labor || []).length}</td>
                <td className="num strong">{money(x.totals?.gross)}</td>
                <td className="num">{money(x.totals?.profit)}</td>
                <td onClick={(e) => e.stopPropagation()}><select className={`qstat is-${x.status}`} value={x.status} onChange={(e) => run(() => store.setQuoteStatus(x.id, e.target.value), `${x.no}: ${QUOTE_STATUS[e.target.value]}`)} aria-label="Teklif durumu">{Object.entries(QUOTE_STATUS).map(([kk, label]) => <option key={kk} value={kk}>{label}</option>)}</select></td>
                <td><Button icon="edit" onClick={(e) => { e.stopPropagation(); onOpen(x); }}>Aç</Button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : <Empty icon="receipt" title={quotes.length ? "Aramaya uyan teklif yok" : "Henüz kayıtlı teklif yok"} text={quotes.length ? null : "Teklifi hazırlayıp sağdaki \"Teklifi kaydet\" ile saklayın."} />}
    </section>
  );
}

const tnorm = (s) => String(s || "").toLocaleLowerCase("tr").replace(/[^a-z0-9çğıöşü]+/g, " ").trim();

function GroupToggle({ value, onChange }) {
  const rec = value === "recommended";
  return <button type="button" className={`grp-toggle ${rec ? "is-rec" : ""}`} onClick={() => onChange(rec ? "required" : "recommended")} title="Zorunlu / önerilen arasında değiştir">{rec ? "Önerilen" : "Zorunlu"}</button>;
}

function TemplatePanel({ templates, onApply, onSaveCurrent, onDelete, onClose, canSave, isOwner }) {
  const [name, setName] = useState("");
  return (
    <section className="panel pad tpl-panel">
      <div className="panel-head"><h3>Hazır teklif şablonları</h3><button type="button" className="icon-btn sm" onClick={onClose} aria-label="Kapat"><Icon name="close" size={14} /></button></div>
      <p className="muted">Şablonu seçince parçalar stokta adına göre bulunur, işçilik saatleri eklenir. Stokta bulunamayan parça "elle parça" olarak gelir; alışını yazman yeterli. Her satırdaki <b>Zorunlu / Önerilen</b> düğmesiyle grubu değiştirebilirsin.</p>
      <div className="tpl-grid">
        {templates.map((t) => (
          <article key={t.id} className="tpl-card">
            <strong>{t.name}</strong>
            {t.note ? <small className="muted">{t.note}</small> : null}
            <ul>
              {(t.lines || []).map((l, i) => <li key={`l${i}`} className={l.group === "recommended" ? "rec" : ""}>{l.sku ? <span className="mono">{l.sku}</span> : null} {l.name}{Number(l.qty) !== 1 ? ` ×${String(l.qty).replace(".", ",")}` : ""}</li>)}
              {(t.labor || []).map((l, i) => <li key={`j${i}`} className={`job ${l.group === "recommended" ? "rec" : ""}`}>{l.name} · {String(l.hours).replace(".", ",")} sa</li>)}
            </ul>
            <div className="tpl-actions">
              <Button variant="primary" icon="plus" onClick={() => onApply(t)}>Teklife ekle</Button>
              {isOwner ? <button type="button" className="link-btn danger" onClick={() => onDelete(t)}>Sil</button> : null}
            </div>
          </article>
        ))}
      </div>
      {isOwner ? <form className="tpl-save" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { onSaveCurrent(name.trim()); setName(""); } }}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Şu anki teklifi şablon olarak kaydet: ad yazın (ör. 1.6 HDi bakım)" disabled={!canSave} aria-label="Şablon adı" />
        <Button type="submit" icon="check" disabled={!canSave || !name.trim()}>Şablon yap</Button>
      </form> : <p className="muted">Yeni şablonu yalnızca yönetici kaydedebilir.</p>}
    </section>
  );
}

export function QuotePage({ params }) {
  const { data, store, run, toast, go, isOwner } = useApp();
  const policy = usePolicy(data);
  const pricing = usePricing(data);
  const items = data.items.filter((i) => !i.archived);
  const draft = loadDraft();
  const [head, setHead] = useState(draft?.head || blankHead);
  const [qid, setQid] = useState(draft?.qid || null); // açık olan kayıtlı teklif
  const [showSaved, setShowSaved] = useState(false);
  const [lines, setLines] = useState(draft?.lines || []);
  const [labor, setLabor] = useState(draft?.labor || []);
  const [pick, setPick] = useState("");
  const [target, setTarget] = useState("");
  const [showPolicy, setShowPolicy] = useState(Boolean(params?.policy));
  const [showTpl, setShowTpl] = useState(false);
  const templates = data.settings?.find((x) => x.id === "templates")?.list || DEFAULT_TEMPLATES;
  const plateModels = useMemo(() => buildCompat(data.issues, [], data.workorders).plateModels, [data.issues, data.workorders]);

  useEffect(() => { try { sessionStorage.setItem(KEY, JSON.stringify({ head, lines, labor, qid })); } catch { /* yoksay */ } }, [head, lines, labor, qid]);

  // Satırın güncel seviyeleri (stok kartından ya da elle girilen alıştan).
  const calc = (l) => {
    const item = l.itemId ? items.find((i) => i.id === l.itemId) : null;
    const pr = item ? pricing.get(item.id) : null;
    const cost = item ? (pr?.lastCost || Number(item.cost) || 0) : toAmount(l.cost);
    const t = tierPrices(cost, { category: item?.category || l.category, lastSale: pr?.lastSale, policy });
    // eDMS liste fiyatı: elle girilen, yoksa son eDMS satışının iskontosuz birim fiyatı, yoksa kartın satış fiyatı.
    const autoList = pr?.history?.sales?.[0]?.list || (item?.price ? Number(item.price) : 0) || 0;
    const list = l.list !== undefined && l.list !== "" ? toAmount(l.list) : autoList;
    const listSource = l.list !== undefined && l.list !== "" ? "elle" : pr?.history?.sales?.[0]?.list ? `son eDMS satışı ${pr.history.sales[0].no}` : item?.price ? "kart satış fiyatı" : "";
    const price = l.tier === "disc" && list ? priceFromDiscount(list, toAmount(l.disc)) : l.tier === "manual" ? toAmount(l.price) : t ? (l.tier === "rec" ? t.recommended : t[l.tier] ?? t.recommended) : toAmount(l.price);
    const disc = list ? discountFor(list, price) : null;
    return { ...l, item, pr, cost, t, price, list, listSource, disc, overList: Boolean(list) && price > list + 0.009, floor: t?.floor || cost, q: toAmount(l.qty) || 1 };
  };
  const rows = lines.map(calc);
  // İşçilik: saat × saatlik ücret. q = saat, price = saat ücreti.
  const laborRows = labor.map((l) => { const price = toAmount(l.rate ?? l.price); return { ...l, q: toAmount(l.hours ?? l.qty) || 0, price, disc: discountFor(policy.laborRate, price) }; });
  const listTotal = rows.reduce((x, r) => x + (r.list || r.price) * r.q, 0) + laborRows.reduce((x, l) => x + policy.laborRate * l.q, 0);
  const totalDisc = listTotal > 0 ? discountFor(listTotal, rows.reduce((x, r) => x + r.price * r.q, 0) + laborRows.reduce((x, l) => x + l.price * l.q, 0)) : null;
  const addJob = (job) => setLabor((ls) => [...ls, { key: k(), name: job?.name || "", hours: job ? String(job.hours) : "1", rate: amountText(policy.laborRate) }]);
  const totals = quoteTotals(rows.map((r) => ({ qty: r.q, price: r.price, cost: r.cost })), laborRows.map((l) => ({ qty: l.q, price: l.price })));
  const below = rows.filter((r) => r.cost > 0 && r.price < r.floor - 0.009);
  const isRec = (x) => x.group === "recommended";
  const hasRec = rows.some(isRec) || laborRows.some(isRec);
  const reqTotals = quoteTotals(rows.filter((r) => !isRec(r)).map((r) => ({ qty: r.q, price: r.price, cost: r.cost })), laborRows.filter((l) => !isRec(l)).map((l) => ({ qty: l.q, price: l.price })));
  const recTotals = quoteTotals(rows.filter(isRec).map((r) => ({ qty: r.q, price: r.price, cost: r.cost })), laborRows.filter(isRec).map((l) => ({ qty: l.q, price: l.price })));

  const findForTemplate = (tl) => {
    if (tl.itemId) { const it = items.find((i) => i.id === tl.itemId); if (it) return it; }
    if (tl.sku) { const it = items.find((i) => looseKey(i.sku) === looseKey(tl.sku)); if (it) return it; }
    const n = tnorm(tl.name);
    if (!n) return null;
    const hits = items.filter((i) => tnorm(i.name).includes(n));
    return hits.sort((a, b) => (Number(b.stock) > 0) - (Number(a.stock) > 0))[0] || null;
  };
  const applyTemplate = (t) => {
    let found = 0;
    const newLines = (t.lines || []).map((tl) => {
      const item = findForTemplate(tl);
      if (item) found += 1;
      // Litre ile yazılmış miktar (ör. 4,5 lt yağ) bidon/adet kartına denk gelirse 1 adet olarak eklenir.
      const q = item && item.unit !== "lt" && !Number.isInteger(Number(tl.qty)) ? 1 : tl.qty ?? 1;
      return item
        ? { key: k(), itemId: item.id, sku: item.sku, name: item.name, qty: String(q).replace(".", ","), tier: "rec", group: tl.group || "required" }
        : { key: k(), itemId: null, sku: tl.sku || "", name: tl.name, brand: "", category: "", cost: "", qty: String(tl.qty ?? 1).replace(".", ","), tier: "dengeli", group: tl.group || "required" };
    });
    const newLabor = (t.labor || []).map((j) => ({ key: k(), name: j.name, hours: String(j.hours).replace(".", ","), rate: amountText(policy.laborRate), group: j.group || "required" }));
    setLines((ls) => [...ls, ...newLines]);
    setLabor((ls) => [...ls, ...newLabor]);
    setShowTpl(false);
    toast(`${t.name} eklendi: ${found}/${newLines.length} parça stokta bulundu${newLines.length - found ? `, ${newLines.length - found} parçanın alışını elle yazın` : ""}.`);
  };
  const saveTemplates = (list) => run(() => store.saveTemplates(list), "Şablonlar kaydedildi.");
  const saveCurrentAsTemplate = (name) => saveTemplates([...templates, {
    id: `tpl-${Date.now().toString(36)}`, name, note: head.vehicle || "",
    lines: rows.map((r) => ({ itemId: r.item?.id || null, sku: r.item?.sku || r.sku || "", name: r.item?.name || r.name || "", qty: r.q, group: r.group || "required" })),
    labor: laborRows.filter((l) => l.name).map((l) => ({ name: l.name, hours: l.q, group: l.group || "required" })),
  }]);
  const deleteTemplate = (t) => saveTemplates(templates.filter((x) => x.id !== t.id));

  const addItem = (text) => {
    const kk = looseKey(text);
    const item = items.find((i) => looseKey(i.sku) === kk) || items.find((i) => `${i.sku} · ${i.name}` === text);
    if (!item) return false;
    setLines((ls) => [...ls, { key: k(), itemId: item.id, sku: item.sku, name: item.name, qty: "1", tier: "rec" }]);
    setPick("");
    return true;
  };
  const addManual = () => setLines((ls) => [...ls, { key: k(), itemId: null, sku: "", name: "", brand: "", category: "", cost: "", qty: "1", tier: "dengeli" }]);
  const setLine = (key, patch) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const setAll = (tier) => { setLines((ls) => ls.map((l) => ({ ...l, tier }))); setTarget(""); };
  const setPlate = (plate) => {
    const known = [...plateModels.entries()].find(([p]) => norm(p) === norm(plate))?.[1];
    const lastDoc = data.issues.find((d) => norm(d.plate) === norm(plate) && d.customer);
    setHead((h) => ({ ...h, plate, vehicle: !h.vehicle && known ? [known.brand, known.model].filter(Boolean).join(" ") : h.vehicle, customer: !h.customer && lastDoc ? lastDoc.customer : h.customer }));
  };
  const applyTarget = () => {
    const tg = toAmount(target);
    if (!tg) return;
    const res = fitToTarget(rows.map((r) => ({ key: r.key, qty: r.q, price: r.price, cost: r.cost, floor: r.floor })), laborRows.map((l) => ({ qty: l.q, price: l.price })), tg);
    // eDMS'te liste fiyatının üstüne çıkılamaz; hedef için fiyat liste fiyatında sınırlanır.
    setLines((ls) => ls.map((l) => { const f = res.lines.find((x) => x.key === l.key); const r = rows.find((x) => x.key === l.key); const p = f && r?.list ? Math.min(f.price, r.list) : f?.price; return f ? { ...l, tier: "manual", price: amountText(p) } : l; }));
    if (!res.reachable) toast(`Bu toplam alt sınırın altında. Zarar etmeden en düşük: ${money(res.minGross)} (KDV dahil).`, "bad");
  };
  const reset = () => { setHead(blankHead); setLines([]); setLabor([]); setTarget(""); setQid(null); };
  const savedQuotes = data.quotes || [];
  const current = qid ? savedQuotes.find((q) => q.id === qid) : null;
  const nextQuoteNo = () => { const n = savedQuotes.map((q) => Number(String(q.no || "").replace(/\D/g, "")) || 0).reduce((a, b) => Math.max(a, b), 0); return `TK-${String(n + 1).padStart(4, "0")}`; };
  // Teklifi kaydet: o anki fiyatlar sabitlenir (sonradan alış değişse de teklif aynı kalır).
  const saveQuote = async () => {
    const payload = {
      id: qid || undefined, no: current?.no || nextQuoteNo(), head,
      lines: rows.map((r) => ({ itemId: r.item?.id || null, sku: r.item?.sku || r.sku || "", name: r.item?.name || r.name || "", brand: r.brand || "", category: r.item?.category || r.category || "", qty: r.q, cost: round(r.cost, 3), list: r.list ? round(r.list, 3) : null, disc: r.disc ?? null, price: round(r.price, 3), group: r.group || "required" })),
      labor: laborRows.filter((l) => l.name || l.price).map((l) => ({ name: l.name || "", hours: l.q, rate: round(l.price, 3), disc: l.disc ?? null, group: l.group || "required" })),
      totals: { ...totals, discount: totalDisc },
    };
    let saved = null;
    const ok = await run(async () => { saved = await store.saveQuote(payload).catch((error) => { if (/permission|insufficient/i.test(error?.message || "")) throw new Error("Teklif kaydedilemedi: Firebase kuralına \"quotes\" izni eklenmeli."); throw error; }); }, qid ? `${payload.no} güncellendi.` : `${payload.no} kaydedildi.`);
    if (ok && saved) setQid(saved.id);
  };
  // Kayıtlı teklifi düzenleyiciye yükle (fiyatlar kaydedildiği gibi gelir).
  const openQuote = (q) => {
    setHead({ ...blankHead, ...(q.head || {}) });
    setLines((q.lines || []).map((l) => { const has = l.itemId && items.some((i) => i.id === l.itemId); return { key: k(), itemId: has ? l.itemId : null, sku: l.sku, name: l.name, brand: l.brand || "", category: l.category || "", cost: has ? undefined : amountText(l.cost), qty: String(l.qty), tier: "manual", price: amountText(l.price), group: l.group || "required", ...(l.list ? { list: amountText(l.list) } : {}) }; }));
    setLabor((q.labor || []).map((l) => ({ key: k(), name: l.name, hours: String(l.hours).replace(".", ","), rate: amountText(l.rate), group: l.group || "required" })));
    setQid(q.id); setTarget(""); setShowSaved(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const text = () => {
    const partLine = (r) => `• ${r.item?.name || r.name}${r.brand ? ` (${r.brand})` : ""}${r.q !== 1 ? ` x${qty(r.q)}` : ""}: ${money(r.price * r.q * 1.2)}${r.disc > 0 && !r.overList ? ` (%${String(r.disc).replace(".", ",")} indirimli)` : ""}`;
    const jobLine = (l) => `• ${l.name}: ${money(l.price * l.q * 1.2)}`;
    const head1 = `*Fiyat teklifi*${head.plate ? ` · ${head.plate}` : ""}${head.vehicle ? ` (${head.vehicle})` : ""}`;
    if (!hasRec) return [head1, ...rows.map(partLine), ...laborRows.filter((l) => l.name).map(jobLine), `*Toplam (KDV dahil): ${money(totals.gross)}*`].join("\n");
    return [
      head1, "", `*${GROUP_LABEL.required}*`,
      ...rows.filter((r) => !isRec(r)).map(partLine), ...laborRows.filter((l) => l.name && !isRec(l)).map(jobLine),
      `Ara toplam: ${money(reqTotals.gross)}`, "", `*${GROUP_LABEL.recommended}*`,
      ...rows.filter(isRec).map(partLine), ...laborRows.filter((l) => l.name && isRec(l)).map(jobLine),
      `Ara toplam: ${money(recTotals.gross)}`, "",
      `*Yalnız zorunlu (KDV dahil): ${money(reqTotals.gross)}*`, `*Önerilenlerle birlikte: ${money(totals.gross)}*`,
    ].join("\n");
  };
  const copy = async () => { try { await navigator.clipboard.writeText(text()); toast("Teklif metni kopyalandı; WhatsApp'a yapıştırabilirsiniz."); } catch { toast("Kopyalanamadı.", "bad"); } };
  const toPlan = async () => {
    const { brand, model } = splitBrandModel(head.vehicle);
    const ok = await run(() => store.savePlan({
      no: nextPlanNo(data.plans), customer: head.customer, phone: head.phone, plate: head.plate, brand, vehicleModel: model, note: "Fiyat teklifinden",
      lines: rows.map((r) => ({ source: r.item ? "stock" : "manual", itemId: r.item?.id || null, sku: r.item?.sku || r.sku, name: r.item?.name || r.name, brand: r.brand || "", qty: r.q, unitPrice: r.price })),
      labor: laborRows.filter((l) => l.name).map((l) => ({ name: l.name, qty: l.q, unitPrice: l.price })),
    }), "Teklif ön tespit olarak kaydedildi.");
    if (ok) { reset(); go("tespit"); }
  };
  const print = () => {
    const w = window.open("", "_blank", "width=800,height=900");
    if (!w) return;
    const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const allRows = [...rows.map((r) => [r.item?.sku || r.sku, [r.item?.name || r.name, r.brand].filter(Boolean).join(" · "), r.q, r.list && !r.overList ? r.list : r.price, r.list && !r.overList ? r.disc : 0, r.price, isRec(r)]), ...laborRows.filter((l) => l.name).map((l) => ["", l.name, l.q, l.price > policy.laborRate ? l.price : policy.laborRate, l.price > policy.laborRate ? 0 : l.disc || 0, l.price, isRec(l)])];
    const tr = ([s, n, q, lp, d, p]) => `<tr><td>${esc(s)}</td><td>${esc(n)}</td><td class="r">${esc(qty(q))}</td><td class="r">${esc(money(lp))}</td><td class="r">${d ? `%${esc(String(d).replace(".", ","))}` : "—"}</td><td class="r">${esc(money(p * q))}</td></tr>`;
    const section = (label, list, sub) => `<tr class="g"><td colspan="5">${esc(label)}</td><td class="r">${esc(money(sub))}</td></tr>${list.map(tr).join("")}`;
    const body = hasRec ? section(GROUP_LABEL.required, allRows.filter((x) => !x[6]), reqTotals.net) + section(GROUP_LABEL.recommended, allRows.filter((x) => x[6]), recTotals.net) : allRows.map(tr).join("");
    w.document.write(`<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>Fiyat teklifi</title><style>body{font:14px system-ui,sans-serif;margin:32px;color:#111}h1{font-size:20px;margin:0 0 6px}table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border-bottom:1px solid #ddd;padding:7px 6px;text-align:left}th{font-size:11px;color:#666;text-transform:uppercase}.r{text-align:right}.tot{margin-top:14px;text-align:right;font-size:15px}.muted{color:#666}tr.g td{background:#f3f3f3;font-weight:700;font-size:12px}</style></head><body>
      <h1>Fiyat teklifi</h1><div class="muted">${esc(new Date().toLocaleDateString("tr-TR"))}</div>
      <p><b>${esc(head.plate)}</b> ${esc(head.vehicle)}<br>${esc(head.customer)} ${esc(head.phone)}</p>
      <table><thead><tr><th>Kod</th><th>Parça / işçilik</th><th class="r">Adet</th><th class="r">Liste fiyatı</th><th class="r">İskonto</th><th class="r">Net tutar</th></tr></thead><tbody>${body}</tbody></table>
      <div class="tot">${totalDisc ? `Toplam iskonto %${esc(String(totalDisc).replace(".", ","))}<br>` : ""}Ara toplam ${esc(money(totals.net))}<br>KDV %20 ${esc(money(totals.vat))}<br><b>Genel toplam ${esc(money(totals.gross))}</b>${hasRec ? `<br><span class="muted">Yalnız zorunlu kalemler: ${esc(money(reqTotals.gross))} (KDV dahil)</span>` : ""}</div>
      <script>setTimeout(()=>print(),300)</script></body></html>`);
    w.document.close();
  };

  return (
    <div className="page">
      <PageHead eyebrow="FİYAT" title="Fiyat teklifi" text="Parçaları ekle; her biri için Uygun, Dengeli ve Kârlı fiyatı gör. Kârını ve zarar sınırını anında takip et, müşteriye söyleyeceğin toplama göre ayarla."
        actions={<><Button icon="clipboard" onClick={() => setShowTpl(!showTpl)}>Şablonlar</Button><Button icon="receipt" onClick={() => setShowSaved(!showSaved)}>Kayıtlı teklifler{savedQuotes.length ? <b className="btn-badge">{savedQuotes.length}</b> : null}</Button>{isOwner ? <Button icon="edit" onClick={() => setShowPolicy(!showPolicy)}>Kâr kuralları</Button> : null}{lines.length || labor.length ? <Button icon="undo" onClick={reset}>Temizle</Button> : null}</>} />
      {showPolicy && isOwner ? <PolicyEditor policy={policy} onClose={() => setShowPolicy(false)} /> : null}
      {showTpl ? <TemplatePanel templates={templates} onApply={applyTemplate} onSaveCurrent={saveCurrentAsTemplate} onDelete={deleteTemplate} onClose={() => setShowTpl(false)} canSave={rows.length > 0 || laborRows.length > 0} isOwner={isOwner} /> : null}
      {showSaved ? <SavedQuotes quotes={savedQuotes} onOpen={openQuote} onClose={() => setShowSaved(false)} /> : null}
      {current ? <p className="quote-editing"><Icon name="receipt" size={15} /><span><b>{current.no}</b> açık · {QUOTE_STATUS[current.status] || current.status} · {dateLabel(String(current.createdAt).slice(0, 10))}. Değişiklikleri "Teklifi güncelle" ile kaydedin.</span><button type="button" className="link-btn" onClick={reset}>Yeni teklif</button></p> : null}

      <div className="quote-layout">
        <div className="quote-main">
          <section className="panel pad">
            <div className="form-grid cols-4">
              <Field label="Plaka"><input value={head.plate} onChange={(e) => setPlate(e.target.value)} placeholder="55 ABC 123" /></Field>
              <Field label="Müşteri"><input value={head.customer} onChange={(e) => setHead({ ...head, customer: e.target.value })} /></Field>
              <Field label="Araç"><input value={head.vehicle} onChange={(e) => setHead({ ...head, vehicle: e.target.value })} placeholder="Marka model" /></Field>
              <Field label="Telefon"><input value={head.phone} onChange={(e) => setHead({ ...head, phone: e.target.value })} inputMode="tel" /></Field>
            </div>
            <form className="quote-add" onSubmit={(e) => { e.preventDefault(); if (!addItem(pick)) toast("Stokta bu kodla parça yok; 'Elle parça' ile ekleyin.", "bad"); }}>
              <Icon name="search" size={16} />
              <input list="quote-skus" value={pick} onChange={(e) => { setPick(e.target.value); if (items.some((i) => `${i.sku} · ${i.name}` === e.target.value)) addItem(e.target.value); }} placeholder="Stoktan parça ekle: kod veya ad yazın, listeden seçin" aria-label="Parça ekle" />
              <datalist id="quote-skus">{items.map((i) => <option key={i.id} value={`${i.sku} · ${i.name}`} />)}</datalist>
              <Button type="submit" icon="plus">Ekle</Button>
              <Button icon="edit" onClick={addManual}>Elle parça</Button>
            </form>
          </section>

          {rows.length ? (
            <div className="quote-lines">
              {rows.map((r) => {
                const profit = r.price - r.cost;
                const pct = r.cost > 0 ? Math.round((profit / r.cost) * 100) : null;
                const low = r.cost > 0 && r.price < r.floor - 0.009;
                return (
                  <article key={r.key} className={`ql ${low ? "is-low" : ""} ${isRec(r) ? "is-rec" : ""}`}>
                    <header>
                      {r.item ? <div className="ql-name"><strong>{r.item.name}</strong><small className="mono">{r.item.sku} · stok {qty(r.item.stock)} · {r.item.category || "kategorisiz"}{r.pr?.lastSale ? ` · son satış ${money(r.pr.lastSale.unit)}` : ""}</small></div>
                        : <div className="ql-manual">
                            <input value={r.name} onChange={(e) => setLine(r.key, { name: e.target.value })} placeholder="Parça adı" aria-label="Parça adı" />
                            <input value={r.brand} onChange={(e) => setLine(r.key, { brand: e.target.value })} placeholder="Marka" aria-label="Marka" />
                            <input type="text" inputMode="decimal" min="0" step="0.01" value={lines.find((x) => x.key === r.key)?.cost ?? ""} onChange={(e) => setLine(r.key, { cost: e.target.value })} onBlur={(e) => e.target.value && setLine(r.key, { cost: amountText(toAmount(e.target.value)) })} placeholder="Alış ₺ (KDV hariç)" aria-label="Alış fiyatı" />
                            <select value={r.category} onChange={(e) => setLine(r.key, { category: e.target.value })} aria-label="Kategori"><option value="">Kategori (isteğe bağlı)</option>{CATEGORY_NAMES.map((c) => <option key={c}>{c}</option>)}</select>
                          </div>}
                      <GroupToggle value={r.group} onChange={(g) => setLine(r.key, { group: g })} />
                      <label className="ql-qty"><span>Adet</span><input type="text" inputMode="decimal" min="0" step="any" value={r.qty} onChange={(e) => setLine(r.key, { qty: e.target.value })} /></label>
                      <button type="button" className="icon-btn sm danger" onClick={() => setLines((ls) => ls.filter((x) => x.key !== r.key))} aria-label="Kaldır"><Icon name="close" size={14} /></button>
                    </header>
                    {r.t ? (
                      <div className="tier-row">
                        {TIERS.map((t) => (
                          <button key={t.id} type="button" className={`tier is-${t.id} ${r.tier === t.id || (r.tier === "rec" && r.t.recommended === r.t[t.id]) ? "on" : ""}`} onClick={() => setLine(r.key, { tier: t.id })} title={t.hint}>
                            <span>{t.label}{r.t.recommended === r.t[t.id] && r.t.reason !== "son satış fiyatı korunuyor" && t.id === "dengeli" ? " ★" : ""}</span><strong>{money(r.t[t.id])}</strong><small>%{r.t.markups[t.id]} kâr{r.list ? (r.t[t.id] > r.list ? " · liste üstü" : ` · isk. %${discountFor(r.list, r.t[t.id])}`) : ` · +${money(r.t[t.id] - r.cost)}`}</small>
                          </button>
                        ))}
                        <label className={`tier is-manual ${r.tier === "manual" || (r.tier === "rec" && ![r.t.uygun, r.t.dengeli, r.t.karli].includes(r.t.recommended)) ? "on" : ""}`}>
                          <span>{r.tier === "rec" && r.t.reason === "son satış fiyatı korunuyor" ? "Son satış ★" : "Kendi fiyatın"}</span>
                          <input type="text" inputMode="decimal" min="0" step="0.01" value={r.tier === "manual" ? lines.find((x) => x.key === r.key)?.price ?? "" : ""} placeholder={money(r.price)} onChange={(e) => setLine(r.key, { tier: "manual", price: e.target.value })} onBlur={(e) => e.target.value && setLine(r.key, { tier: "manual", price: amountText(toAmount(e.target.value)) })} aria-label="Kendi fiyatın" />
                        </label>
                      </div>
                    ) : <p className="muted ql-need">Fiyat önerisi için alış fiyatını girin{!r.item ? "" : " (bu kartta alış kaydı yok)"}.</p>}
                    <div className={`edms-row ${r.overList ? "is-over" : ""}`}>
                      <span className="edms-tag">eDMS</span>
                      <label><span>Liste fiyatı (iş emri)</span><input type="text" inputMode="decimal" min="0" step="0.01" value={lines.find((x) => x.key === r.key)?.list ?? ""} placeholder={r.list ? money(r.list) : "eDMS birim fiyatı"} onChange={(e) => setLine(r.key, { list: e.target.value })} onBlur={(e) => e.target.value && setLine(r.key, { list: amountText(toAmount(e.target.value)) })} aria-label="eDMS liste fiyatı" /></label>
                      <label><span>İskonto %</span><input type="text" inputMode="decimal" min="0" max="100" step="0.01" value={r.tier === "disc" ? lines.find((x) => x.key === r.key)?.disc ?? "" : r.disc === null || r.disc === undefined ? "" : amountText(r.disc, 0)} disabled={!r.list} onChange={(e) => setLine(r.key, { tier: "disc", disc: e.target.value })} aria-label="İskonto yüzdesi" /></label>
                      <p>{!r.list ? "Liste fiyatını girin; iskonto otomatik hesaplanır." : r.overList ? <><Icon name="alert" size={13} /> Teklif liste fiyatının üstünde; eDMS'te iskontoyla verilemez. <button type="button" className="link-btn" onClick={() => setLine(r.key, { tier: "manual", price: amountText(r.list) })}>Liste fiyatına çek</button></> : <>eDMS'te <b>%<Amt value={r.disc} digits={0}>{amountText(r.disc, 0)}</Amt></b> iskonto gir → <Amt value={priceFromDiscount(r.list, r.disc)} /> · liste <Amt value={r.list} />{r.listSource ? <small> · liste: {r.listSource}</small> : null}</>}</p>
                    </div>
                    <footer>
                      <span>Alış <b><Amt value={r.cost} /></b></span>
                      <span>Satış <b><Amt value={r.price} /></b> <small>KDV dahil <Amt value={round(r.price * 1.2, 3)} /></small></span>
                      <span className={profit < 0 ? "bad" : "ok"}>Kâr <b><Amt value={profit * r.q} /></b>{pct !== null ? ` · %${pct}` : ""}</span>
                      {low ? <span className="bad"><Icon name="alert" size={13} /> Alt sınır {money(r.floor)}</span> : null}
                    </footer>
                  </article>
                );
              })}
            </div>
          ) : <section className="panel pad"><Empty icon="receipt" title="Teklife parça ekleyin" text="Yukarıdan stoktaki parçayı seçin ya da sistemde olmayan parçayı alış fiyatıyla elle girin." /></section>}

          <section className="panel pad">
            <div className="panel-head"><h3>İşçilik</h3><span className="muted">Saat ücreti {money(policy.laborRate)} (KDV hariç) · tamamı kâr</span></div>
            {laborRows.length ? <div className="labor-head"><span>İş</span><span>Saat</span><span>Saat ücreti</span><span>İsk. %</span><span>Tutar</span><span /></div> : null}
            {laborRows.map((l) => (
              <div key={l.key} className="labor-row">
                <div className="labor-name"><input value={l.name} onChange={(e) => setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, name: e.target.value } : x)))} placeholder="Yapılacak iş" aria-label="İşçilik adı" list="quote-jobs" /><GroupToggle value={l.group} onChange={(g) => setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, group: g } : x)))} /></div>
                <input type="text" inputMode="decimal" min="0" step="0.25" value={l.hours ?? l.qty ?? ""} onChange={(e) => setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, hours: e.target.value } : x)))} aria-label="Saat" />
                <input type="text" inputMode="decimal" min="0" step="1" value={l.rate ?? l.price ?? ""} onChange={(e) => setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, rate: e.target.value } : x)))} onBlur={(e) => e.target.value && setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, rate: amountText(toAmount(e.target.value)) } : x)))} aria-label="Saat ücreti" />
                <input type="text" inputMode="decimal" min="0" max="100" step="0.01" value={l.disc === null || l.disc === undefined ? "" : amountText(l.disc, 0)} onChange={(e) => setLabor((ls) => ls.map((x) => (x.key === l.key ? { ...x, rate: amountText(priceFromDiscount(policy.laborRate, toAmount(e.target.value))) } : x)))} aria-label="İşçilik iskonto yüzdesi" title={`eDMS saat ücreti ${money(policy.laborRate)} üzerinden iskonto`} className={l.price > policy.laborRate ? "warn" : ""} />
                <strong className="num"><Amt value={laborPrice(l.q, l.price)} /></strong>
                <button type="button" className="icon-btn sm danger" onClick={() => setLabor((ls) => ls.filter((x) => x.key !== l.key))} aria-label="Sil"><Icon name="close" size={14} /></button>
              </div>
            ))}
            <datalist id="quote-jobs">{policy.laborJobs.map((j) => <option key={j.name} value={j.name}>{j.hours} saat</option>)}</datalist>
            <div className="chips job-chips">
              <Button icon="plus" onClick={() => addJob(null)}>İşçilik ekle</Button>
              {policy.laborJobs.map((j) => <button key={j.name} type="button" className="chip" onClick={() => addJob(j)}>+ {j.name}<b>{String(j.hours).replace(".", ",")} sa</b></button>)}
            </div>
          </section>
        </div>

        <aside className="quote-side">
          <section className="panel pad quote-sum">
            <h3>Teklif özeti</h3>
            <div className="qs-big"><span>Müşteriye (KDV dahil) · tıkla kopyala</span><strong><Amt value={totals.gross} /></strong></div>
            {hasRec ? (
              <div className="qs-groups">
                <div><span>{GROUP_LABEL.required}</span><b><Amt value={reqTotals.gross} /></b></div>
                <div className="rec"><span>{GROUP_LABEL.recommended}</span><b><Amt value={recTotals.gross} /></b></div>
              </div>
            ) : null}
            <dl>
              <div><dt>Parça</dt><dd><Amt value={totals.parts} /></dd></div>
              <div><dt>İşçilik</dt><dd><Amt value={totals.labor} /></dd></div>
              <div><dt>KDV %20</dt><dd><Amt value={totals.vat} /></dd></div>
              <div><dt>Parça alış maliyeti</dt><dd><Amt value={totals.cost} /></dd></div>
              <div className="qs-profit"><dt>Toplam kâr</dt><dd className={totals.profit < 0 ? "bad" : "ok"}><Amt value={totals.profit} /> <small>marj %{totals.margin}</small></dd></div>
            </dl>
            {below.length ? <p className="price-warn"><Icon name="alert" size={15} />{below.length} parça alt sınırın altında; zarar riski.</p> : null}
            {rows.length || laborRows.length ? (
              <div className="edms-list">
                <div className="edms-list-head"><b>eDMS iş emrine girilecek iskontolar</b>{totalDisc !== null ? <span>toplam %{String(totalDisc).replace(".", ",")}</span> : null}</div>
                {rows.map((r) => <p key={r.key} className={r.overList ? "bad" : ""}><span className="mono">{r.item?.sku || r.sku || "—"}</span><span>{r.list ? <Amt value={r.list} /> : "liste yok"}</span><b>{r.list ? (r.overList ? "liste üstü!" : <Amt value={r.disc} digits={0}>%{amountText(r.disc, 0)}</Amt>) : "—"}</b></p>)}
                {laborRows.filter((l) => l.name).map((l) => <p key={l.key}><span>{l.name}</span><span>{String(l.q).replace(".", ",")} sa × {money(policy.laborRate)}</span><b>{l.price > policy.laborRate ? "liste üstü!" : <Amt value={l.disc ?? 0} digits={0}>%{amountText(l.disc ?? 0, 0)}</Amt>}</b></p>)}
                <Button icon="clipboard" onClick={async () => { const txt = [...rows.map((r) => `${r.item?.sku || r.sku || r.name}\t${r.list ? amountText(r.list) : ""}\t${r.list ? amountText(r.disc, 0) : "liste yok"}`), ...laborRows.filter((l) => l.name).map((l) => `${l.name}\t${amountText(policy.laborRate * l.q)}\t${amountText(l.disc ?? 0, 0)}`)].join("\n"); try { await navigator.clipboard.writeText(txt); toast("İskonto listesi kopyalandı."); } catch { toast("Kopyalanamadı.", "bad"); } }}>İskonto listesini kopyala</Button>
              </div>
            ) : null}
            <div className="qs-tiers">
              <span>Tümünü:</span>
              {TIERS.map((t) => <button key={t.id} type="button" onClick={() => setAll(t.id)}>{t.label}</button>)}
              <button type="button" onClick={() => setAll("rec")}>Önerilen</button>
            </div>
            <form className="qs-target" onSubmit={(e) => { e.preventDefault(); applyTarget(); }}>
              <label><span>Müşteriye söyleyeceğin toplam (KDV dahil)</span>
                <input type="text" inputMode="decimal" min="0" step="1" value={target} onChange={(e) => setTarget(e.target.value)} placeholder={String(Math.round(totals.gross))} /></label>
              <Button type="submit" disabled={!toAmount(target) || !rows.length}>Fiyatları buna göre ayarla</Button>
              {rows.length ? <small className="muted">Zarar etmeden en düşük toplam: {money(roundPrice(quoteTotals(rows.map((r) => ({ qty: r.q, price: r.floor, cost: r.cost })), laborRows.map((l) => ({ qty: l.q, price: l.price }))).gross))}</small> : null}
            </form>
            <div className="qs-actions">
              <Button variant="primary" icon="check" disabled={!rows.length && !labor.length} onClick={saveQuote}>{qid ? `Teklifi güncelle (${current?.no || ""})` : "Teklifi kaydet"}</Button>
              <Button icon="clipboard" disabled={!rows.length && !labor.length} onClick={toPlan}>Ön tespit olarak kaydet</Button>
              <Button icon="receipt" disabled={!rows.length && !labor.length} onClick={print}>Yazdır</Button>
              <Button icon="out" disabled={!rows.length && !labor.length} onClick={copy}>WhatsApp metni kopyala</Button>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
