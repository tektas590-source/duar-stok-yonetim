// İş kartındaki "Müşteri onayı" bölümü ve Ayarlar'daki onay kuralları.
import React, { useState } from "react";
import { Button, Field, Icon, Modal } from "../kit.jsx";
import { useApp } from "../context.js";
import { money, VAT_RATE } from "../../core/format.js";
import { APPROVAL_FROM } from "../../core/management.js";
import { APPROVAL_STATUS, approvalMessage, approvalSettings, approvedTotal, isCleared, JOB_APPROVAL_VIA, lockReason, needsRefusalSign, needsSign, pendingApproval, refusedSafety } from "../../core/approval.js";
import { whatsappLink } from "../../push.js";
import { usePolicy } from "../pricing.jsx";

const when = (iso) => (iso ? new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const who = (email) => String(email || "").split("@")[0];
const plateKey = (p) => String(p || "").replace(/\s+/g, "");
// "12.500,50", "12500.50" ve "12500" aynı okunur.
export const parseAmount = (v) => {
  let s = String(v ?? "").trim().replace(/[\s₺]/g, "");
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", "."); else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  return s === "" ? 0 : Number(s);
};
const text = (n) => (n ? String(Math.round(n * 100) / 100).replace(".", ",") : "");
let seq = 0;
const key = () => `r${(seq += 1)}`;

export function JobApproval({ job, floor }) {
  const { store, run } = useApp();
  const [dialog, setDialog] = useState(null);
  const delivered = job.status === "delivered";
  const list = [...(job.approvals || [])].reverse();
  const lock = lockReason(job);
  const pending = pendingApproval(job);
  if (!job.gate) return floor || delivered ? null : (
    <><div className="wa-row"><Button icon="check" onClick={() => setDialog({ type: "send" })}>Bu araç için müşteri onayı iste</Button></div>{dialog ? <SendDialog job={job} onClose={() => setDialog(null)} onSent={(a) => setDialog({ type: "message", id: a })} /> : null}</>
  );
  const sign = (kind, q) => setDialog({ type: "sign", kind, q });
  const saveSign = async () => { if (await run(() => store.signJob(job.id, dialog.kind), "İmza kaydedildi.")) setDialog(null); };
  const shown = dialog?.id ? (job.approvals || []).find((a) => a.id === dialog.id) : null;
  return (
    <section className="approval-box">
      {!delivered ? (lock
        ? <div className="go-light is-stop" role="status"><b>Araca dokunmayın</b><span>{lock}</span></div>
        : <div className="go-light is-go" role="status"><b>İşe başlanabilir</b><span>Yalnız onaylanan işleri yapın{!floor && approvedTotal(job) ? ` · onaylanan ${money(approvedTotal(job))}` : ""}</span></div>) : null}
      {job.planApproval ? <p className="muted">Ön tespitte onay: {APPROVAL_FROM[job.planApproval.from] || ""} · {job.planApproval.by || "—"} · {when(job.planApproval.at)}</p> : null}
      {!floor && !delivered ? (
        <div className="approval-actions">
          {!pending ? <Button variant={lock && !needsSign(job) ? "primary" : "ghost"} icon="send" onClick={() => setDialog({ type: "send" })}>{isCleared(job) ? "Ek iş için onay iste" : "Müşteriden onay iste"}</Button> : null}
          {pending ? <><Button variant="primary" icon="check" onClick={() => setDialog({ type: "answer", id: pending.id })}>Cevabı kaydet</Button><Button icon="send" onClick={() => setDialog({ type: "message", id: pending.id })}>Mesajı göster</Button></> : null}
          {!pending && needsSign(job) ? <Button variant="primary" icon="edit" onClick={() => sign("sign", `${money(approvedTotal(job))} tutarındaki teklif kâğıt üzerinde imzalatıldı ve dosyalandı mı?`)}>Islak imza alındı</Button> : null}
          {!pending && needsRefusalSign(job) ? <Button icon="alert" onClick={() => sign("refusal", `Müşteri şunları istemedi: ${refusedSafety(job).map((x) => x.name).join(", ")}. Riski anlatıldı ve ıslak imzası alındı mı?`)}>Güvenlik reddi imzası alındı</Button> : null}
        </div>
      ) : null}
      {list.map((a) => (
        <article key={a.id} className={`approval ${a.status}`}>
          <header><strong>{a.no > 1 ? `Ek iş onayı ${a.no}` : "Onay istemi"}</strong><span className={`pill ${["approved", "partial"].includes(a.status) ? "is-ok" : a.status === "pending" ? "is-warn" : "is-bad"}`}>{APPROVAL_STATUS[a.status]}</span></header>
          <ul>{a.items.map((x) => { const d = a.answer?.decisions?.[x.id]; return <li key={x.id} className={d === false ? "no" : ""}><span>{d === true ? <Icon name="check" size={13} /> : d === false ? <Icon name="close" size={13} /> : null}{x.name}{x.safety ? <em> güvenlik</em> : null}</span>{!floor ? <b>{money(x.total)}</b> : null}</li>; })}</ul>
          <small className="muted">İsteyen {who(a.sentBy)}, {when(a.sentAt)}{a.answer ? ` · Cevap: ${a.answer.by}, ${JOB_APPROVAL_VIA[a.answer.via]}, ${when(a.answer.at)} (kaydeden ${who(a.answer.actor)})` : ""}{a.voided ? ` · Geçersiz: ${a.voided.reason} (${who(a.voided.by)})` : ""}</small>
          {!floor && a.answer?.text ? <q>{a.answer.text}</q> : null}
          {!floor && !delivered && a.status !== "cancelled" ? <button type="button" className="link-btn danger" onClick={() => setDialog({ type: "void", id: a.id })}>{a.status === "pending" ? "İstemi geri çek" : "Yanlış kaydedildi, geçersiz say"}</button> : null}
        </article>
      ))}
      {dialog?.type === "send" ? <SendDialog job={job} onClose={() => setDialog(null)} onSent={(id) => setDialog({ type: "message", id })} /> : null}
      {dialog?.type === "message" && shown ? <MessageDialog job={job} approval={shown} onClose={() => setDialog(null)} /> : null}
      {dialog?.type === "answer" && shown ? <AnswerDialog job={job} approval={shown} onClose={() => setDialog(null)} /> : null}
      {dialog?.type === "sign" ? <Modal title="Islak imza" subtitle={job.plate} onClose={() => setDialog(null)} footer={<><Button onClick={() => setDialog(null)}>Vazgeç</Button><Button variant="primary" icon="check" onClick={saveSign}>Evet, imza alındı</Button></>}><p>{dialog.q}</p></Modal> : null}
      {dialog?.type === "void" && shown ? <VoidDialog job={job} approval={shown} onClose={() => setDialog(null)} /> : null}
    </section>
  );
}

function SendDialog({ job, onClose, onSent }) {
  const { data, store, run } = useApp();
  const policy = usePolicy(data);
  const cleared = isCleared(job);
  const [rows, setRows] = useState(() => {
    const t = (job.tasks || []).filter((x) => !x.diag && !x.done && !x.refused && (!cleared || x.needsApproval)).map((x) => ({ key: key(), taskKey: x.key, name: x.name, parts: "", labor: text((Number(x.frt) || 0) * (Number(policy.laborRate) || 0)), safety: /fren|balata|disk|rot|direksiyon|lastik|salıncak|amortis/i.test(x.name) }));
    return t.length ? t : [{ key: key(), name: "", parts: "", labor: "", safety: false }];
  });
  const [note, setNote] = useState("");
  const [free, setFree] = useState(false);
  const quotes = (data.quotes || []).filter((q) => plateKey(q.head?.plate) && plateKey(q.head?.plate).toLocaleUpperCase("tr") === plateKey(job.plate)).slice(0, 5);
  const loadQuote = (q) => q && setRows([
    ...(q.lines || []).map((l) => ({ key: key(), name: l.name || l.sku, parts: text((Number(l.price) || 0) * (Number(l.qty) || 1)), labor: "", safety: /fren|balata|disk|rot|lastik/i.test(l.name || "") })),
    ...(q.labor || []).map((l) => ({ key: key(), taskKey: (job.tasks || []).find((t) => t.name.toLocaleLowerCase("tr") === String(l.name).toLocaleLowerCase("tr"))?.key, name: `${l.name} işçiliği`, parts: "", labor: text((Number(l.hours) || 0) * (Number(l.rate) || 0)), safety: false })),
  ]);
  const set = (k, p) => setRows(rows.map((r) => (r.key === k ? { ...r, ...p } : r)));
  const total = rows.reduce((s, r) => s + Math.round(((parseAmount(r.parts) || 0) + (parseAmount(r.labor) || 0)) * (1 + VAT_RATE) * 100) / 100, 0);
  const conf = approvalSettings(data.settings);
  const missing = rows.some((r) => r.name.trim() && !parseAmount(r.parts) && !parseAmount(r.labor));
  const send = async () => {
    let next;
    const ok = await run(async () => { next = await store.sendJobApproval(job.id, { items: rows.map((r) => ({ ...r, parts: parseAmount(r.parts), labor: parseAmount(r.labor) })), note, allowFree: free }); }, "Onay istemi hazırlandı.");
    if (ok) onSent(next.approvals.at(-1).id);
  };
  return (
    <Modal wide title={cleared ? "Ek iş için onay iste" : "Müşteriden onay iste"} subtitle={`${job.plate} ${job.customer || ""} · tutarlar KDV hariç girilir`} onClose={onClose} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" icon="send" onClick={send}>Mesajı hazırla</Button></>}>
      {quotes.length ? <div className="chips">{quotes.map((q) => <button key={q.id} type="button" className="chip" onClick={() => loadQuote(q)}>{q.no} teklifinden al<b>{money(q.totals?.gross)}</b></button>)}</div> : null}
      {rows.map((r) => (
        <div key={r.key} className="approval-row">
          <Field label="İşlem" className="name"><input value={r.name} onChange={(e) => set(r.key, { name: e.target.value })} /></Field>
          <Field label="Parça ₺"><input value={r.parts} inputMode="decimal" onChange={(e) => set(r.key, { parts: e.target.value })} /></Field>
          <Field label="İşçilik ₺"><input value={r.labor} inputMode="decimal" onChange={(e) => set(r.key, { labor: e.target.value })} /></Field>
          <label className="diag-check"><input type="checkbox" checked={r.safety} onChange={(e) => set(r.key, { safety: e.target.checked })} />Güvenlik</label>
          <button type="button" className="icon-btn sm danger" onClick={() => setRows(rows.filter((x) => x.key !== r.key))} aria-label="İşlemi çıkar"><Icon name="close" size={14} /></button>
        </div>
      ))}
      <Button icon="plus" onClick={() => setRows([...rows, { key: key(), name: "", parts: "", labor: "", safety: false }])}>İşlem ekle</Button>
      {missing ? <label className="diag-check"><input type="checkbox" checked={free} onChange={(e) => setFree(e.target.checked)} />Tutarı boş olan işlemler ücretsiz yapılacak</label> : null}
      <Field label="Müşteriye not (isteğe bağlı)"><input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      <p className="approval-total"><span>KDV dahil toplam</span><b>{money(total)}</b></p>
      {total + approvedTotal(job) > conf.limit ? <p className="price-warn"><Icon name="alert" size={15} />Toplam {money(conf.limit)} sınırını aşıyor. WhatsApp cevabına ek olarak ıslak imza istenecek.</p> : null}
    </Modal>
  );
}

function MessageDialog({ job, approval, onClose }) {
  const { toast } = useApp();
  const msg = approvalMessage(job, approval, money);
  const copy = async () => { try { await navigator.clipboard.writeText(msg); toast("Mesaj kopyalandı."); } catch { toast("Kopyalanamadı; metni elle seçin.", "bad"); } };
  return (
    <Modal title="Müşteriye gönder" subtitle="Müşteri WhatsApp'tan yazılı cevap versin; telefon onayı yeterli değildir." onClose={onClose} footer={<><Button icon="clipboard" onClick={copy}>Kopyala</Button>{job.phone ? <a className="wa-btn" href={whatsappLink(job.phone, msg)} target="_blank" rel="noreferrer"><Icon name="send" size={14} />WhatsApp'ta aç</a> : null}</>}>
      <pre className="approval-msg">{msg}</pre>
      {!job.phone ? <p className="price-warn"><Icon name="alert" size={15} />İş kartında telefon yok. Düzenle ile ekleyin veya mesajı kopyalayın.</p> : null}
    </Modal>
  );
}

function AnswerDialog({ job, approval, onClose }) {
  const { store, run } = useApp();
  const [f, setF] = useState({ decisions: {}, via: "whatsapp", from: "individual", by: job.customer || "", text: "" });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const total = approval.items.reduce((s, x) => s + (f.decisions[x.id] ? x.total : 0), 0);
  const save = async () => { if (await run(() => store.answerJobApproval(job.id, approval.id, f), "Müşterinin cevabı kaydedildi.")) onClose(); };
  return (
    <Modal title="Müşterinin cevabı" subtitle={`${job.plate} · her işlem için seçim yapın`} onClose={onClose} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" icon="check" onClick={save}>Kaydet</Button></>}>
      {approval.items.map((x, i) => (
        <div key={x.id} className="decision"><span>{i + 1}) {x.name} <b>{money(x.total)}</b></span>
          <div>{[[true, "Onayladı"], [false, "İstemedi"]].map(([v, l]) => <button key={l} type="button" className={`tbtn ${f.decisions[x.id] === v ? (v ? "start" : "refuse") : ""}`} aria-pressed={f.decisions[x.id] === v} onClick={() => setF({ ...f, decisions: { ...f.decisions, [x.id]: v } })}>{l}</button>)}</div></div>
      ))}
      <p className="approval-total"><span>Onaylanan, KDV dahil</span><b>{money(total)}</b></p>
      <div className="form-grid">
        <Field label="Cevap nasıl geldi?"><select value={f.via} onChange={set("via")}>{Object.entries(JOB_APPROVAL_VIA).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Onay veren taraf"><select value={f.from} onChange={set("from")}>{Object.entries(APPROVAL_FROM).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label="Onaylayan kişi"><input value={f.by} onChange={set("by")} /></Field>
      </div>
      {f.via !== "written" ? <Field label={f.via === "system" ? "Onay kodu / dosya no" : "Müşterinin yazdığı cevap"} hint="Konuşmayı silmeyin, ekran görüntüsünü de saklayın."><textarea value={f.text} onChange={set("text")} /></Field> : <p className="muted">İmzalı kâğıdı araç dosyasında saklayın.</p>}
    </Modal>
  );
}

function VoidDialog({ job, approval, onClose }) {
  const { store, run } = useApp();
  const [reason, setReason] = useState("");
  const save = async () => { if (await run(() => store.voidJobApproval(job.id, approval.id, reason), "Kayıt geçersiz sayıldı.")) onClose(); };
  return <Modal title="Kaydı geçersiz say" subtitle="Kayıt silinmez, geçmişte görünür. Onay eksik kalırsa araç yeniden kilitlenir." onClose={onClose} footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" onClick={save}>Geçersiz say</Button></>}><Field label="Neden"><input value={reason} onChange={(e) => setReason(e.target.value)} /></Field></Modal>;
}

export function ApprovalSettings() {
  const { data, store, run } = useApp();
  const conf = approvalSettings(data.settings);
  const [f, setF] = useState({ limit: text(conf.limit), year: String(conf.year), waitHours: text(conf.waitHours) });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <section className="panel pad">
      <h3>Müşteri onayı kuralları</h3>
      <p className="muted">Onaylanan toplam bu sınırı geçerse ıslak imza istenir. Sınır her yıl değişir, ocak ayında güncelleyin.</p>
      <div className="form-grid cols-4">
        <Field label="Islak imza sınırı (₺)"><input value={f.limit} inputMode="decimal" onChange={set("limit")} /></Field>
        <Field label="Sınır hangi yılın?"><input value={f.year} inputMode="numeric" onChange={set("year")} /></Field>
        <Field label="Kaç saat sonra kırmızı olsun?"><input value={f.waitHours} inputMode="decimal" onChange={set("waitHours")} /></Field>
      </div>
      <Button variant="primary" icon="check" onClick={() => run(() => store.saveApprovalSettings({ limit: parseAmount(f.limit), year: f.year, waitHours: parseAmount(f.waitHours) }), "Onay kuralları kaydedildi.")}>Kaydet</Button>
    </section>
  );
}
