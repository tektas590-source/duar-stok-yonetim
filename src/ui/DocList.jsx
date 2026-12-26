import React, { useMemo, useState } from "react";
import { Button, Empty, Field, Icon, Modal } from "./kit.jsx";
import { useApp } from "./context.js";
import { amountText, dateLabel, money, qty, round, toAmount } from "../core/format.js";

// Alış faturaları ve satış/çıkış belgeleri için ortak liste.
export function DocList({ docs, kind, emptyAction }) {
  const { store, run, isOwner } = useApp();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(null);
  const [showCancelled, setShowCancelled] = useState(false);
  const [editing, setEditing] = useState(null);
  const col = kind === "purchase" ? "invoices" : "issues";
  const list = useMemo(() => {
    const n = query.trim().toLocaleLowerCase("tr");
    return docs.filter((d) => (showCancelled || !d.cancelled) && (!n || `${d.no} ${d.supplier || ""} ${d.customer || ""} ${d.plate || ""} ${d.lines.map((l) => `${l.sku} ${l.name}`).join(" ")} ${(d.services || []).map((l) => l.name).join(" ")}`.toLocaleLowerCase("tr").includes(n)));
  }, [docs, query, showCancelled]);

  const cancel = (d) => {
    const what = kind === "purchase" ? "Faturadaki miktarlar stoktan düşülecek." : "Çıkan miktarlar stoğa geri eklenecek.";
    if (!window.confirm(`${d.no} iptal edilsin mi? ${what} Belge silinmez, "iptal" olarak kalır.`)) return;
    run(() => store.reverse(col, d.id), `${d.no} iptal edildi, stok düzeltildi.`);
  };

  return (
    <div className="doclist">
      <div className="toolbar">
        <label className="search"><Icon name="search" size={16} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={kind === "purchase" ? "Fatura no, tedarikçi, stok kodu ara…" : "Belge no, müşteri, plaka, stok kodu ara…"} aria-label="Belge ara" /></label>
        <button type="button" className={`toggle ${showCancelled ? "on" : ""}`} aria-pressed={showCancelled} onClick={() => setShowCancelled(!showCancelled)}>İptalleri göster</button>
        {(() => {
          const live = docs.filter((d) => !d.cancelled && d.source === "eDMS");
          const stamped = live.filter((d) => d.edmsGross !== null && d.edmsGross !== undefined);
          const ok = stamped.filter((d) => Math.abs(d.edmsGross - d.totals.gross) < 0.1).length;
          return live.length ? <span className={`pill ${ok === live.length ? "is-ok" : stamped.length < live.length ? "is-warn" : "is-bad"}`}>eDMS birebir {ok}/{live.length}{stamped.length < live.length ? ` · ${live.length - stamped.length} doğrulanmadı` : ""}</span> : null;
        })()}
        <span className="count"><b>{list.length}</b> belge</span>
      </div>
      {list.length ? (
        <div className="invlist">
          {list.map((d, i) => {
            const isOpen = open === d.id;
            return (
              <article key={d.id} className={`inv ${isOpen ? "is-open" : ""} ${d.cancelled ? "is-cancelled" : ""}`} style={{ "--i": Math.min(i, 14) }}>
                <header>
                  <button type="button" className="inv-toggle" onClick={() => setOpen(isOpen ? null : d.id)} aria-expanded={isOpen}>
                    <div className="inv-id"><strong className="mono">{d.no}</strong><small>{dateLabel(d.date)} · {kind === "purchase" ? d.supplier : [d.customer, d.plate].filter(Boolean).join(" · ") || "Tezgah"}</small></div>
                    <div className="inv-meta">
                      {d.source === "eDMS" ? <span className="pill is-info">eDMS</span> : <span className="pill">Elle</span>}
                      {d.cancelled ? <span className="pill is-bad">İptal</span> : null}
                      {d.edmsGross !== null && d.edmsGross !== undefined && !d.cancelled ? (Math.abs(d.edmsGross - d.totals.gross) < 0.1 ? <span className="pill is-ok">eDMS ✓</span> : <span className="pill is-bad">eDMS farkı {money(d.totals.gross - d.edmsGross)}</span>) : null}
                      {(d.shortages || []).length ? <span className="pill is-warn" title={d.shortages.map((x) => `${x.sku}: ${x.missing} stokta yoktu`).join("\n")}>{d.shortages.length} kalem stokta yoktu</span> : null}
                      {kind === "issue" && d.totals.laborNet ? <span className="pill is-violet">İşçilik {money(d.totals.laborNet)}</span> : null}
                      {kind === "issue" && !d.cancelled ? <span className={`pill ${d.totals.profit >= 0 ? "is-ok" : "is-bad"}`}>Kâr {money(d.totals.profit)}</span> : null}
                      <span className="inv-total"><strong>{money(d.totals.gross)}</strong><small>{d.lines.length} parça{(d.services || []).length ? ` · ${d.services.length} işçilik` : ""} · {qty(d.totals.qty)} birim</small></span>
                      <span className="chev"><Icon name="chevron" /></span>
                    </div>
                  </button>
                </header>
                {isOpen ? (
                  <div className="inv-body">
                    <div className="table-scroll">
                      <table className="table compact">
                        <thead><tr><th>KOD</th><th>PARÇA</th><th className="num">MİKTAR</th><th className="num">BİRİM FİYAT</th><th className="num">İSK.</th><th className="num">NET</th>{kind === "issue" ? <th className="num">MALİYET</th> : null}</tr></thead>
                        <tbody>{d.lines.map((l, k) => (
                          <tr key={k}><td className="mono strong">{l.sku}</td><td>{l.name}{l.isNew ? <span className="pill is-warn sm">yeni kart</span> : null}</td><td className="num">{qty(l.qty)}</td><td className="num">{money(l.unitPrice)}</td><td className="num">{l.discountPct ? `%${qty(l.discountPct)}` : "—"}</td><td className="num strong">{money(l.net)}</td>{kind === "issue" ? <td className="num">{money(l.cost)}</td> : null}</tr>
                        ))}{(d.services || []).map((l, k) => (
                          <tr key={`s${k}`} className="is-labor"><td className="mono strong">{l.code || "—"}</td><td>{l.name}<span className={`pill sm ${l.kind === "labor" ? "is-violet" : "is-warn"}`}>{l.kind === "labor" ? "işçilik" : "kartsız parça"}</span></td><td className="num">{qty(l.qty)}</td><td className="num">{money(l.unitPrice)}</td><td className="num">{l.discountPct ? `%${qty(l.discountPct)}` : "—"}</td><td className="num strong">{money(l.net)}</td><td className="num muted">—</td></tr>
                        ))}</tbody>
                      </table>
                    </div>
                    {(d.edits || []).length ? <p className="inv-edits muted"><Icon name="edit" size={12} />Düzeltildi: {d.edits.slice(-3).map((e) => `${dateLabel(String(e.at).slice(0, 10))} ${String(e.by || "").split("@")[0]} (önceki: ${e.before?.no}${e.before?.gross !== null && e.before?.gross !== undefined ? `, ${money(e.before.gross)}` : ""})`).join(" · ")}</p> : null}
                    <footer className="inv-foot">
                      {d.note ? <span className="grow">{d.note}</span> : <span className="grow muted">{d.actor}</span>}
                      {kind === "issue" && d.totals.laborNet ? <><span>Parça <strong>{money(d.totals.partsNet + (d.totals.otherNet || 0))}</strong></span><span>İşçilik <strong>{money(d.totals.laborNet)}</strong></span></> : null}
                      <span>Net <strong>{money(d.totals.net)}</strong></span>
                      <span>KDV <strong>{money(d.totals.vat)}</strong></span>
                      <span>Toplam <strong>{money(d.totals.gross)}</strong></span>
                      {d.edmsGross ? <span className={Math.abs(d.edmsGross - d.totals.gross) < 0.1 ? "ok" : "bad"}>eDMS <strong>{money(d.edmsGross)}</strong></span> : null}
                      {!d.cancelled && isOwner && kind === "purchase" ? <Button icon="edit" onClick={() => setEditing(d)}>Düzenle</Button> : null}
                      {!d.cancelled && isOwner ? <Button icon="undo" className="danger" onClick={() => cancel(d)}>İptal et</Button> : null}
                    </footer>
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : <Empty icon={kind === "purchase" ? "inbox" : "out"} title={docs.length ? "Aramayla eşleşen belge yok" : kind === "purchase" ? "Henüz alış faturası yok" : "Henüz satış / çıkış yok"} action={docs.length ? null : emptyAction} />}
      {editing ? <EditPurchase doc={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

// ------------------------------------------------------------------ Alış faturası düzenleme
const num = (v) => toAmount(v) || 0;
const fmt = (v) => (v === null || v === undefined || v === "" ? "" : amountText(v));

function EditPurchase({ doc, onClose }) {
  const { data, store, run } = useApp();
  const [head, setHead] = useState({ no: doc.no, supplier: doc.supplier, date: doc.date, note: doc.note || "" });
  const [lines, setLines] = useState(() => doc.lines.map((l, i) => ({ key: i, sku: l.sku, name: l.name, qty: String(l.qty).replace(".", ","), unitPrice: fmt(l.unitPrice), discountPct: l.discountPct ? String(l.discountPct).replace(".", ",") : "", net: fmt(l.net), netTouched: false })));
  const items = data.items || [];
  const suppliers = useMemo(() => [...new Set((data.invoices || []).map((d) => d.supplier).filter(Boolean))], [data.invoices]);
  const setLine = (key, patch) => setLines((ls) => ls.map((l) => {
    if (l.key !== key) return l;
    const n = { ...l, ...patch };
    if (patch.sku !== undefined) { const it = items.find((i) => i.sku.toUpperCase() === String(patch.sku).trim().toUpperCase()); if (it && !l.name) n.name = it.name; }
    // Miktar / fiyat / iskonto değişince net yeniden hesaplanır (net elle yazılmadıysa).
    if (!("net" in patch) && ("qty" in patch || "unitPrice" in patch || "discountPct" in patch)) n.net = fmt(round(num(n.unitPrice) * num(n.qty) * (1 - num(n.discountPct) / 100), 2)), n.netTouched = false;
    if ("net" in patch) n.netTouched = true;
    return n;
  }));
  const clean = lines.filter((l) => l.sku.trim() && num(l.qty) > 0);
  const net = round(clean.reduce((s, l) => s + num(l.net), 0), 2);
  const vat = round(clean.reduce((s, l) => s + round(num(l.net) * 0.2, 2), 0), 2);
  const changedLines = JSON.stringify(clean.map((l) => [l.sku.trim().toUpperCase(), num(l.qty), round(num(l.unitPrice), 4), num(l.discountPct), round(num(l.net), 2)]).sort()) !== JSON.stringify(doc.lines.map((l) => [l.sku.toUpperCase(), l.qty, round(l.unitPrice, 4), l.discountPct || 0, round(l.net, 2)]).sort());
  const save = async () => {
    const ok = await run(() => store.editPurchase(doc.id, {
      ...head,
      lines: changedLines ? clean.map((l) => ({ sku: l.sku.trim().toUpperCase(), name: l.name.trim() || l.sku.trim(), qty: num(l.qty), unitPrice: num(l.unitPrice), discountPct: num(l.discountPct), net: round(num(l.net), 2) })) : undefined,
    }), changedLines ? `${head.no} düzeltildi; stok ve maliyet güncellendi.` : `${head.no} güncellendi.`);
    if (ok) onClose();
  };
  return (
    <Modal wide title={`Alış faturasını düzenle · ${doc.no}`} subtitle={doc.source === "eDMS" ? "eDMS'ten gelen fatura. Kalemleri değiştirirsen eDMS tutarıyla karşılaştırma farkı gösterebilir." : "Elle girilmiş fatura"} onClose={onClose}
      footer={<><span className="muted">{changedLines ? "Kalemler değişti: eski kalemler stoktan geri alınır, yenileri işlenir; ortalama maliyet yeniden hesaplanır." : "Sadece başlık değişiyor; stok etkilenmez."}</span><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" icon="check" onClick={save}>Kaydet</Button></>}>
      <div className="form-grid cols-4">
        <Field label="Fatura no"><input value={head.no} onChange={(e) => setHead({ ...head, no: e.target.value })} /></Field>
        <Field label="Tarih"><input type="date" value={head.date} onChange={(e) => setHead({ ...head, date: e.target.value })} /></Field>
        <Field label="Tedarikçi" className="span-2"><input value={head.supplier} onChange={(e) => setHead({ ...head, supplier: e.target.value })} list="ep-suppliers" /></Field>
        <datalist id="ep-suppliers">{suppliers.map((x) => <option key={x} value={x} />)}</datalist>
        <Field label="Not" className="span-4"><input value={head.note} onChange={(e) => setHead({ ...head, note: e.target.value })} placeholder="ör. miktar yanlış girilmişti" /></Field>
      </div>
      <div className="table-scroll">
        <table className="table compact edit-lines">
          <thead><tr><th>KOD</th><th>PARÇA</th><th className="num">MİKTAR</th><th className="num">BİRİM FİYAT</th><th className="num">İSK. %</th><th className="num">NET (KDV HARİÇ)</th><th /></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.key}>
                <td><input className="mono" value={l.sku} onChange={(e) => setLine(l.key, { sku: e.target.value })} list="ep-skus" aria-label="Stok kodu" /></td>
                <td><input value={l.name} onChange={(e) => setLine(l.key, { name: e.target.value })} aria-label="Parça adı" /></td>
                <td><input className="num" inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} aria-label="Miktar" /></td>
                <td><input className="num" inputMode="decimal" value={l.unitPrice} onChange={(e) => setLine(l.key, { unitPrice: e.target.value })} onBlur={(e) => e.target.value && setLine(l.key, { unitPrice: fmt(num(e.target.value)) })} aria-label="Birim fiyat" /></td>
                <td><input className="num" inputMode="decimal" value={l.discountPct} onChange={(e) => setLine(l.key, { discountPct: e.target.value })} aria-label="İskonto" /></td>
                <td><input className="num strong" inputMode="decimal" value={l.net} onChange={(e) => setLine(l.key, { net: e.target.value })} onBlur={(e) => e.target.value && setLine(l.key, { net: fmt(num(e.target.value)) })} aria-label="Net tutar" /></td>
                <td><button type="button" className="icon-btn sm danger" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} aria-label="Kalemi sil"><Icon name="close" size={14} /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <datalist id="ep-skus">{items.slice(0, 800).map((i) => <option key={i.id} value={i.sku}>{i.name}</option>)}</datalist>
      <div className="edit-foot">
        <Button icon="plus" onClick={() => setLines((ls) => [...ls, { key: Date.now(), sku: "", name: "", qty: "1", unitPrice: "", discountPct: "", net: "", netTouched: false }])}>Kalem ekle</Button>
        <span>Net <b>{money(net)}</b></span><span>KDV <b>{money(vat)}</b></span><span>Toplam <b>{money(round(net + vat, 2))}</b></span>
        <span className="muted">Önce: {money(doc.totals.gross)}</span>
      </div>
    </Modal>
  );
}
