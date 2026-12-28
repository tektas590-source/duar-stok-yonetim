// Atölye: iş panosu (araç → usta → durum), iş kartı (sayaç, kalite kontrol,
// geri dönüş, notlar), danışmanın "Bugün" ekranı, personel performansı ve çırak gelişimi.
// Telefonda rahat kullanılacak şekilde: büyük düğmeler, tek sütun.
import React, { useEffect, useMemo, useState } from "react";
import { Button, Empty, Field, Icon, Modal, PageHead, Stat } from "../kit.jsx";
import { useApp } from "../context.js";
import { dateLabel, money, moneyShort, todayKey } from "../../core/format.js";
import { partReady, planReadiness, reservedMap } from "../../core/plans.js";
import { usePolicy } from "../pricing.jsx";
import { allowUser, db } from "../../firebase.js";
import { collection, getDocs } from "firebase/firestore";
import { disablePush, enablePush, isIOS, isStandalone, notify, pushServer, pushState, whatsappLink } from "../../push.js";
import {
  APPRENTICE_TASKS, apprenticeScores, apprenticeTaskScores, BOARD_COLUMNS, JOB_STATUS, QC_ITEMS, ROLES, SKILL_LEVELS,
  fmtHours, isFloor, jobFrt, jobHours, jobRunning, qcCount, qcDone, quoteConversion, staffStats, taskHours, taskRunning,
} from "../../core/workshop.js";
import { allRefused, approvalSettings, DIAG_RE, lockReason, needsSign, pendingApproval, taskBlock, waitingHours } from "../../core/approval.js";
import { JobApproval } from "./JobApproval.jsx";

const DAY = 86400000;
const k = () => Math.random().toString(36).slice(2, 9);
const shortTime = (iso) => (iso ? new Date(iso).toLocaleString("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const who = (email) => String(email || "").split("@")[0];

function useTick(ms = 30000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

function useStaff() {
  const { data, user } = useApp();
  const staff = (data.mgmt || []).filter((x) => x.kind === "staff" && !x.archived).sort((a, b) => a.name.localeCompare(b.name, "tr"));
  const me = staff.find((s) => s.email && s.email === String(user?.email || "").toLowerCase()) || null;
  const byId = new Map(staff.map((s) => [s.id, s]));
  return { staff, me, byId, name: (id) => byId.get(id)?.name || "Atanmadı" };
}

export function WorkshopPage({ params: rawParams }) {
  const { role } = useApp();
  // Bildirime dokunulunca gelen /?job=<id>#/atolye adresi: iş kartını aç, adresi temizle.
  const [params] = useState(() => {
    const job = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("job") : null;
    if (job) { try { window.history.replaceState(null, "", `/${window.location.hash}`); } catch { /* yoksay */ } }
    return job ? { ...(rawParams || {}), jobId: job } : rawParams;
  });
  const floor = isFloor(role);
  const tabs = [
    ["pano", "İş panosu", "grid"],
    ["teslim", "Teslim edilenler", "check"],
    ...(!floor ? [["bugun", "Bugün", "clipboard"]] : []),
    ["personel", floor ? "Performansım" : "Personel", "users"],
    ["cirak", "Çırak gelişimi", "star"],
  ];
  const [tab, setTab] = useState(params?.fromPlan || params?.jobId ? "pano" : params?.tab || (() => { try { const t = sessionStorage.getItem("duar-ws-tab"); return tabs.some(([id]) => id === t) ? t : "pano"; } catch { return "pano"; } }));
  const pick = (t) => { setTab(t); try { sessionStorage.setItem("duar-ws-tab", t); } catch { /* yoksay */ } };
  return (
    <div className="page">
      <PageHead eyebrow="ATÖLYE" title="Atölye" text={floor ? "Sana atanan araçlar, iş süresi ve teslim öncesi kontrol." : "Araçları ustalara ata, durumunu ve süresini izle; teslimden önce kalite kontrol yapılsın."} />
      <nav className="tabs" role="tablist">
        {tabs.map(([id, label, icon]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={`tab ${tab === id ? "active" : ""}`} onClick={() => pick(id)}><Icon name={icon} size={15} />{label}</button>)}
      </nav>
      <div className="stage" key={tab}>
        {tab === "pano" ? <Board openId={params?.jobId} newFrom={params?.fromPlan} /> : null}
        {tab === "teslim" ? <Delivered /> : null}
        {tab === "bugun" ? <Today /> : null}
        {tab === "personel" ? <StaffTab /> : null}
        {tab === "cirak" ? <ApprenticeTab /> : null}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Pano
function Board({ openId, newFrom }) {
  const { data, role } = useApp();
  const { me, name } = useStaff();
  useTick();
  const floor = isFloor(role);
  const [mine, setMine] = useState(floor);
  const [col, setCol] = useState("all");
  const [open, setOpen] = useState(openId || null);
  const [editing, setEditing] = useState(newFrom ? { fromPlan: newFrom } : null);
  const jobs = (data.jobs || []).filter((j) => j.status !== "delivered");
  const shown = jobs.filter((j) => !mine || !me || j.assignee === me.id || j.helper === me.id);
  const delivered = (data.jobs || []).filter((j) => j.status === "delivered").slice(0, 8);
  const openJob = (data.jobs || []).find((j) => j.id === open);
  return (
    <>
      <section className="panel pad board-head">
        <div className="chips board-cols">
          <button type="button" className={`chip ${col === "all" ? "on" : ""}`} onClick={() => setCol("all")}>Tümü<b>{shown.length}</b></button>
          {BOARD_COLUMNS.map((c) => <button key={c} type="button" className={`chip st-${c} ${col === c ? "on" : ""}`} onClick={() => setCol(c)}>{JOB_STATUS[c].label}<b>{shown.filter((j) => j.status === c).length}</b></button>)}
        </div>
        <div className="joined-btns">
          {me ? <button type="button" className={`toggle ${mine ? "on" : ""}`} onClick={() => setMine(!mine)}>Sadece benim işlerim</button> : null}
          {!floor ? <Button variant="primary" icon="plus" onClick={() => setEditing({})}>Araç al</Button> : null}
        </div>
      </section>
      <PushPanel />
      {floor && !me ? <p className="price-warn"><Icon name="alert" size={15} />Personel listesinde e-postan kayıtlı değil; sayaç süreleri adına yazılmaz. Yöneticiden Atölye → Personel'de e-postanı eklemesini iste.</p> : null}
      {shown.length ? (
        <div className={`board ${col !== "all" ? "one" : ""}`}>
          {BOARD_COLUMNS.filter((c) => col === "all" || c === col).map((c) => {
            const list = shown.filter((j) => j.status === c);
            return (
              <section key={c} className={`board-col st-${c}`}>
                <h3>{JOB_STATUS[c].label}<b>{list.length}</b></h3>
                {list.map((j) => <JobCard key={j.id} job={j} name={name} onOpen={() => setOpen(j.id)} />)}
                {!list.length ? <p className="muted board-empty">—</p> : null}
              </section>
            );
          })}
        </div>
      ) : <section className="panel pad"><Empty icon="car" title={mine ? "Sana atanmış araç yok" : "Atölyede araç yok"} text={floor ? "Danışman sana araç atadığında burada görünür." : "Ön tespitteki bir aracı \"Atölyeye al\" ile ya da \"Araç al\" ile ekleyin."} action={!floor ? <Button variant="primary" icon="plus" onClick={() => setEditing({})}>Araç al</Button> : null} /></section>}
      {!floor && delivered.length ? (
        <section className="panel pad">
          <div className="panel-head"><h3>Son teslim edilenler</h3><span className="muted">Tümü "Teslim edilenler" sekmesinde</span></div>
          <ul className="mini-list">{delivered.map((j) => <li key={j.id}><button type="button" className="link-btn" onClick={() => setOpen(j.id)}><b>{j.plate}</b> {j.vehicle} · {name(j.assignee)} · {fmtHours(jobHours(j))} / FRT {fmtHours(jobFrt(j))}</button><small>{shortTime(j.deliveredAt)}</small></li>)}</ul>
        </section>
      ) : null}
      {openJob ? <JobDetail job={openJob} onClose={() => setOpen(null)} onEdit={() => { setEditing(openJob); setOpen(null); }} /> : null}
      {editing ? <JobForm initial={editing} onClose={() => setEditing(null)} onSaved={(j) => { setEditing(null); setOpen(j.id); }} /> : null}
    </>
  );
}

function JobCard({ job, name, onOpen }) {
  const h = jobHours(job);
  const frt = jobFrt(job);
  const over = frt > 0 && h > frt * 1.15;
  const running = jobRunning(job);
  const longRun = (job.tasks || []).some((t) => taskRunning(t) && Date.now() - new Date(t.segments.at(-1).start).getTime() > 8 * 3600000);
  const doneTasks = (job.tasks || []).filter((t) => t.done).length;
  const { data } = useApp();
  const lock = lockReason(job);
  const waited = waitingHours(job);
  const waitLate = waited > approvalSettings(data.settings).waitHours;
  const late = job.promised && job.promised < new Date().toISOString().slice(0, 16) && !["ready", "delivered"].includes(job.status);
  return (
    <button type="button" className={`job-card ${running ? "is-running" : ""} ${waitLate ? "is-late" : ""}`} onClick={onOpen}>
      <header><span className="plate">{job.plate}</span>{running ? <span className="live-dot" title="Sayaç çalışıyor" /> : null}{job.comeback ? <span className="pill is-bad">Geri dönüş</span> : null}</header>
      <strong>{job.vehicle || "Araç"}</strong>
      {lock ? <small className={waitLate ? "bad" : "warn"}><Icon name="alert" size={12} /> {pendingApproval(job) ? `Onay bekliyor · ${fmtHours(waited)}${waitLate ? " · müşteriyi arayın" : ""}` : lock}</small> : null}
      {job.complaint ? <small className="job-complaint">{job.complaint}</small> : null}
      <div className="job-meta">
        <span><Icon name="users" size={12} />{name(job.assignee)}</span>
        <span className={over ? "bad" : ""}>{fmtHours(h)}{frt ? ` / ${fmtHours(frt)}` : ""}</span>
      </div>
      {(job.tasks || []).length ? <div className="job-progress"><i style={{ width: `${(doneTasks / job.tasks.length) * 100}%` }} /></div> : null}
      {job.status === "qc" ? <small className="muted">Kontrol {qcCount(job)}/{QC_ITEMS.length}</small> : null}
      {late ? <small className="bad">Söz verilen saat geçti</small> : null}
      {longRun ? <small className="bad">Sayaç 8 saatten uzun süredir açık; durdurmayı unutmayın</small> : null}
    </button>
  );
}

// ------------------------------------------------------------------ İş kartı formu
function JobForm({ initial, onClose, onSaved }) {
  const { data, store, run, toast } = useApp();
  const policy = usePolicy(data);
  const { staff } = useStaff();
  const plan = initial.fromPlan ? (data.plans || []).find((p) => p.id === initial.fromPlan) : null;
  const frtOf = (n) => policy.laborJobs.find((j) => j.name.toLocaleLowerCase("tr") === String(n).toLocaleLowerCase("tr"))?.hours ?? "";
  const [f, setF] = useState(() => (initial.id ? { ...initial, tasks: (initial.tasks || []).map((t) => ({ ...t, frt: String(t.frt).replace(".", ",") })) } : {
    plate: plan?.plate || "", customer: plan?.customer || "", phone: plan?.phone || "", vehicle: [plan?.brand, plan?.vehicleModel].filter(Boolean).join(" "),
    complaint: plan?.note || "", assignee: "", helper: "", promised: "", planId: plan?.id || null,
    tasks: (plan?.labor || []).map((l) => ({ key: k(), name: l.name, frt: String(l.qty ?? frtOf(l.name) ?? "").replace(".", ",") })),
    comeback: null, gate: true,
  }));
  const set = (key) => (e) => setF({ ...f, [key]: e.target.value });
  const setTask = (key, patch) => setF({ ...f, tasks: f.tasks.map((t) => (t.key === key ? { ...t, ...patch } : t)) });
  const ustas = staff.filter((s) => s.role === "usta" || s.role === "yonetici");
  const ciraks = staff.filter((s) => s.role === "cirak");
  const prior = (data.jobs || []).filter((j) => j.id !== f.id && j.plate && f.plate && j.plate.replace(/\s+/g, "") === f.plate.replace(/\s+/g, "").toLocaleUpperCase("tr")).slice(0, 3);
  const nextNo = () => `İK-${String((data.jobs || []).reduce((m, j) => Math.max(m, Number(String(j.no).replace(/\D/g, "")) || 0), 0) + 1).padStart(4, "0")}`;
  const save = async () => {
    let saved = null;
    const ok = await run(async () => {
      saved = await store.saveJob({ ...f, no: f.no || nextNo(), tasks: f.tasks.map((t) => ({ ...t, diag: t.diag ?? DIAG_RE.test(t.name), frt: Number(String(t.frt).replace(",", ".")) || 0 })) }).catch((e) => { if (/permission|insufficient/i.test(e?.message || "")) throw new Error("Kaydedilemedi: Firebase kuralına \"jobs\" izni eklenmeli."); throw e; });
    }, f.id ? "İş kartı güncellendi." : "Araç atölyeye alındı.");
    if (ok && saved) {
      const changed = saved.assignee && (saved.assignee !== initial.assignee || (saved.helper && saved.helper !== initial.helper));
      if (changed) notify("assign", saved.id).then((r) => { if (r?.sent) toast(`Bildirim gönderildi (${r.sent} telefon).`); });
      onSaved(saved, changed);
    }
  };
  return (
    <Modal wide title={f.id ? `İş kartı ${f.no}` : "Araç atölyeye alınıyor"} subtitle={plan ? `Ön tespitten: ${plan.no}` : "İşleri ve standart sürelerini (FRT) yaz, ustaya ata."} onClose={onClose}
      footer={<><Button onClick={onClose}>Vazgeç</Button><Button variant="primary" icon="check" onClick={save}>Kaydet</Button></>}>
      <div className="form-grid cols-4">
        <Field label="Plaka"><input value={f.plate} onChange={set("plate")} autoFocus={!f.plate} /></Field>
        <Field label="Araç"><input value={f.vehicle} onChange={set("vehicle")} placeholder="Marka model / motor" /></Field>
        <Field label="Müşteri"><input value={f.customer} onChange={set("customer")} /></Field>
        <Field label="Telefon"><input value={f.phone} onChange={set("phone")} inputMode="tel" /></Field>
        <Field label="Usta"><select value={f.assignee || ""} onChange={set("assignee")}><option value="">Atanmadı</option>{ustas.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Yardımcı çırak"><select value={f.helper || ""} onChange={set("helper")}><option value="">—</option>{ciraks.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Söz verilen teslim" className="span-2"><input type="datetime-local" value={f.promised || ""} onChange={set("promised")} /></Field>
        <Field label="Şikâyet / yapılacak" className="span-4"><input value={f.complaint} onChange={set("complaint")} placeholder="ör. ön takımdan ses, periyodik bakım" /></Field>
      </div>
      {!staff.length ? <p className="muted">Usta seçebilmek için önce Atölye → Personel'den ustaları ekleyin.</p> : null}
      <h4 className="plan-h">İşler <small>FRT: işin standart süresi (saat). Teşhis dışındaki işler müşteri onayından sonra başlar.</small></h4>
      {f.tasks.map((t) => (
        <div key={t.key} className="task-edit">
          <input value={t.name} onChange={(e) => setTask(t.key, { name: e.target.value, ...(t.frt === "" ? { frt: String(frtOf(e.target.value)).replace(".", ",") } : {}) })} list="ws-jobs" placeholder="İş adı" aria-label="İş adı" />
          <input value={t.frt} onChange={(e) => setTask(t.key, { frt: e.target.value })} inputMode="decimal" placeholder="FRT sa" aria-label="FRT saat" />
          <label className="diag-check" title="Teşhis işi müşteri onayı beklemeden başlatılabilir"><input type="checkbox" checked={t.diag ?? DIAG_RE.test(t.name)} onChange={(e) => setTask(t.key, { diag: e.target.checked })} />Teşhis</label>
          <button type="button" className="icon-btn sm danger" onClick={() => setF({ ...f, tasks: f.tasks.filter((x) => x.key !== t.key) })} aria-label="Sil"><Icon name="close" size={14} /></button>
        </div>
      ))}
      <datalist id="ws-jobs">{policy.laborJobs.map((j) => <option key={j.name} value={j.name}>{j.hours} sa</option>)}</datalist>
      <div className="chips job-chips">
        <Button icon="plus" onClick={() => setF({ ...f, tasks: [...f.tasks, { key: k(), name: "", frt: "" }] })}>İş ekle</Button>
        {policy.laborJobs.slice(0, 8).map((j) => <button key={j.name} type="button" className="chip" onClick={() => setF({ ...f, tasks: [...f.tasks, { key: k(), name: j.name, frt: String(j.hours).replace(".", ",") }] })}>+ {j.name}<b>{String(j.hours).replace(".", ",")} sa</b></button>)}
      </div>
      <h4 className="plan-h">Geri dönüş <small>Araç önceki bir işten aynı şikâyetle geldiyse işaretle.</small></h4>
      {prior.length ? <p className="muted">Bu plakanın önceki işleri: {prior.map((j) => `${j.no} (${dateLabel(String(j.createdAt).slice(0, 10))}, ${j.complaint || "—"})`).join(" · ")}</p> : null}
      <div className="form-grid cols-4">
        <Field label="Geri dönüş sebebi" className="span-2"><input value={f.comeback?.reason || ""} onChange={(e) => setF({ ...f, comeback: { ...(f.comeback || {}), reason: e.target.value } })} placeholder="boş = geri dönüş değil" /></Field>
        <Field label="Önceki işi yapan"><select value={f.comeback?.blame || ""} onChange={(e) => setF({ ...f, comeback: { ...(f.comeback || {}), blame: e.target.value } })}><option value="">—</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        <Field label="Önceki iş"><select value={f.comeback?.of || ""} onChange={(e) => setF({ ...f, comeback: { ...(f.comeback || {}), of: e.target.value } })}><option value="">—</option>{prior.map((j) => <option key={j.id} value={j.id}>{j.no}</option>)}</select></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ İş kartı detayı (telefon)
function JobDetail({ job, onClose, onEdit }) {
  const { data, store, run, role, toast, isOwner } = useApp();
  const fixHours = (i, t) => {
    const cur = String(Math.round(taskHours(t) * 100) / 100).replace(".", ",");
    const v = window.prompt(`"${t.name}" için gerçek çalışılan süre kaç saat? (ör. 1,5)`, cur);
    if (v === null) return;
    run(() => store.setTaskHours(job.id, i, Number(String(v).replace(",", "."))), "Süre düzeltildi.");
  };
  const { me, name } = useStaff();
  useTick(15000);
  const [note, setNote] = useState("");
  const floor = isFloor(role);
  const h = jobHours(job);
  const frt = jobFrt(job);
  const myOpen = me ? (data.jobs || []).flatMap((j) => (j.tasks || []).map((t, i) => ({ id: j.id, index: i, t }))).filter((x) => taskRunning(x.t) && (x.t.segments.at(-1).staffId === me.id)) : [];
  const timer = (index, action) => run(() => store.jobTimer(job.id, index, action, me?.id || job.assignee || null, action === "start" ? myOpen.map(({ id, index: i }) => ({ id, index: i })) : []));
  const status = (s) => run(() => store.setJobStatus(job.id, s), `${job.plate}: ${JOB_STATUS[s].label}`).then((ok) => { if (ok && s === "ready") notify("ready", job.id); });
  const { byId } = useStaff();
  const waFor = (person) => whatsappLink(person.phone, `Merhaba ${person.name}, sana yeni araç atandı:\n*${job.plate}* ${job.vehicle || ""}\n${job.complaint || (job.tasks || []).map((t) => t.name).join(", ")}${job.promised ? `\nSöz verilen teslim: ${shortTime(job.promised)}` : ""}\nİş kartı: ${window.location.origin}/?job=${job.id}#/atolye`);
  const waPeople = [job.assignee, job.helper].map((id) => byId.get(id)).filter((p) => p?.phone);
  const wanted = (job.tasks || []).filter((t) => !t.refused);
  const allDone = wanted.length > 0 && wanted.every((t) => t.done) && !lockReason(job);
  const canTake = floor && me && job.assignee !== me.id && me.role === "usta";
  return (
    <Modal wide title={`${job.plate} · ${job.vehicle || "Araç"}`} subtitle={`${job.no} · ${name(job.assignee)}${job.helper ? ` + ${name(job.helper)}` : ""}${job.promised ? ` · söz: ${shortTime(job.promised)}` : ""}`} onClose={onClose}
      footer={<>{!floor ? <Button icon="edit" onClick={onEdit}>Düzenle</Button> : <span />}{canTake ? <Button icon="users" onClick={() => run(() => store.saveJob({ ...job, assignee: me.id }), "İş sana alındı.")}>İşi üstlen</Button> : null}</>}>
      <div className="job-status-bar">
        {BOARD_COLUMNS.map((s) => <button key={s} type="button" className={`st-btn st-${s} ${job.status === s ? "on" : ""}`} onClick={() => (s === "ready" && !qcDone(job) ? toast("Önce kalite kontrol formunu tamamlayın.", "bad") : status(s))}>{JOB_STATUS[s].label}</button>)}
        {!floor ? <button type="button" className={`st-btn ${job.status === "delivered" ? "on" : ""}`} disabled={job.status !== "ready" && !allRefused(job)} onClick={() => status("delivered")}>{allRefused(job) ? "Onarımsız teslim et" : "Teslim edildi"}</button> : null}
      </div>
      <JobApproval job={job} floor={floor} />
      {!floor && waPeople.length ? <div className="wa-row">{waPeople.map((p) => <a key={p.id} className="wa-btn" href={waFor(p)} target="_blank" rel="noreferrer"><Icon name="send" size={14} />{p.name}'a WhatsApp'tan haber ver</a>)}</div> : null}
      {job.complaint ? <p className="job-complaint big"><Icon name="alert" size={14} />{job.complaint}</p> : null}
      {job.comeback ? <p className="price-warn"><Icon name="alert" size={15} />Geri dönüş: {job.comeback.reason}{job.comeback.blame ? ` · önceki işi yapan ${name(job.comeback.blame)}` : ""}</p> : null}
      <div className="job-sum"><span>Çalışılan <b>{fmtHours(h)}</b></span><span>Standart (FRT) <b>{fmtHours(frt)}</b></span>{frt && h > 0.02 ? <span className={h > frt * 1.15 ? "bad" : "ok"}>Verim <b>%{Math.round((frt / h) * 100)}</b></span> : null}</div>
      <ul className="task-list">
        {(job.tasks || []).map((t, i) => {
          const run1 = taskRunning(t);
          const th = taskHours(t);
          const block = taskBlock(job, t);
          return (
            <li key={t.key || i} className={`${t.done ? "done" : ""} ${run1 ? "running" : ""}`}>
              <div className="task-info"><strong>{t.name}</strong><small>{fmtHours(th)}{t.frt ? ` / FRT ${fmtHours(t.frt)}` : ""}{run1 ? ` · ${name(t.segments.at(-1).staffId)} çalışıyor` : ""}{t.done ? ` · bitti ${shortTime(t.doneAt)}` : ""}{t.fixedAt ? " · süre düzeltildi" : ""}{t.diag ? " · teşhis" : ""}{t.refused ? " · müşteri istemedi" : ""}{t.needsApproval ? " · onay bekliyor" : ""}</small>{isOwner && !run1 ? <button type="button" className="link-btn" onClick={() => fixHours(i, t)}>Süreyi düzelt</button> : null}</div>
              <div className="task-btns">
                {job.status === "delivered" || t.refused ? null : t.done ? <button type="button" className="tbtn" onClick={() => timer(i, "undone")}>Geri al</button> : <>
                  {run1 ? <button type="button" className="tbtn pause" onClick={() => timer(i, "stop")}>Durdur</button> : <button type="button" className="tbtn start" disabled={Boolean(block)} title={block || ""} onClick={() => timer(i, "start")}>Başla</button>}
                  <button type="button" className="tbtn done" disabled={Boolean(block)} title={block || ""} onClick={() => timer(i, "done")}><Icon name="check" size={14} />Bitti</button>
                </>}
              </div>
            </li>
          );
        })}
        {!(job.tasks || []).length ? <li className="muted">Bu iş kartında iş kalemi yok{!floor ? "; Düzenle ile ekleyin." : "."}</li> : null}
      </ul>
      {allDone && job.status === "working" ? <Button variant="primary" icon="check" onClick={() => status("qc")}>Tüm işler bitti → kalite kontrole gönder</Button> : null}
      {["qc", "ready", "delivered"].includes(job.status) || allDone ? (
        <section className="qc-box">
          <h4>Teslim öncesi kalite kontrol <small>{qcCount(job)}/{QC_ITEMS.length}</small></h4>
          <ul className="checklist">
            {QC_ITEMS.map(([id, text]) => {
              const c = job.qc?.checks?.[id];
              return <li key={id} className={c ? "done" : ""}><button type="button" className="check-box" disabled={job.status === "delivered"} onClick={() => run(() => store.setJobQc(job.id, id, !c))} aria-pressed={Boolean(c)} aria-label={text}>{c ? <Icon name="check" size={14} /> : null}</button><span>{text}{c ? <small>{who(c.by)} · {shortTime(c.at)}</small> : null}</span></li>;
            })}
          </ul>
          {job.status === "qc" ? <Button variant="primary" icon="check" disabled={!qcDone(job)} onClick={() => status("ready")}>Kontrol tamam → teslime hazır</Button> : null}
          {job.qc?.reopened ? <small className="warn">Kontrolden {job.qc.reopened} kez işe geri gönderildi.</small> : null}
        </section>
      ) : null}
      <section className="job-notes">
        <h4>Notlar</h4>
        {(job.notes || []).map((n, i) => <p key={i}><b>{who(n.by)}</b> {n.text}<small>{shortTime(n.at)}</small></p>)}
        <form onSubmit={(e) => { e.preventDefault(); run(() => store.addJobNote(job.id, note)).then((ok) => ok && setNote("")); }}>
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="ör. arka balata da bitmek üzere, müşteriye söyleyin" aria-label="Not" />
          <Button type="submit" icon="plus" disabled={!note.trim()}>Ekle</Button>
        </form>
      </section>
    </Modal>
  );
}

// ------------------------------------------------------------------ Bugün (danışman)
function Today() {
  const { data, go } = useApp();
  const { name } = useStaff();
  const [days, setDays] = useState(30);
  const today = todayKey();
  const plans = data.plans || [];
  const reserved = useMemo(() => reservedMap(plans, data.items), [plans, data.items]);
  const jobs = data.jobs || [];
  const inShop = new Set(jobs.filter((j) => j.planId && j.status !== "delivered").map((j) => j.planId));
  const open = plans.filter((p) => p.status === "open");
  const ready = open.filter((p) => !inShop.has(p.id) && (p.lines || []).length && planReadiness(p, data.items, reserved).every(partReady));
  const due = open.filter((p) => p.expected && p.expected <= today && !inShop.has(p.id));
  const noApproval = open.filter((p) => !p.approval);
  const toCall = jobs.filter((j) => j.status === "ready");
  const conf = approvalSettings(data.settings);
  const active = jobs.filter((j) => j.gate && j.status !== "delivered");
  const waiting = active.filter(pendingApproval).sort((a, b) => waitingHours(b) - waitingHours(a));
  const toSign = active.filter((j) => !pendingApproval(j) && needsSign(j));
  const toAsk = active.filter((j) => lockReason(j) && !pendingApproval(j) && !needsSign(j) && !allRefused(j));
  const anyLate = waiting.some((j) => waitingHours(j) > conf.waitHours);
  const conv = quoteConversion(data.quotes, { from: new Date(Date.now() - days * DAY).toISOString().slice(0, 10) });
  const counts = Object.fromEntries(BOARD_COLUMNS.map((c) => [c, jobs.filter((j) => j.status === c).length]));
  const List = ({ title, items, render, empty, tone }) => (
    <section className={`panel pad today-box ${tone || ""}`}>
      <div className="panel-head"><h3>{title} <small className="muted">{items.length}</small></h3></div>
      {items.length ? <ul className="mini-list">{items.slice(0, 12).map(render)}</ul> : <p className="muted">{empty}</p>}
    </section>
  );
  return (
    <>
      <div className="stats-row">
        {BOARD_COLUMNS.map((c, i) => <Stat key={c} label={JOB_STATUS[c].label} value={counts[c]} tone={c === "ready" && counts[c] ? "ok" : c === "parts" && counts[c] ? "warn" : ""} style={{ "--i": i }} />)}
      </div>
      {new Date().getFullYear() > conf.year ? <p className="price-warn"><Icon name="alert" size={15} />Islak imza sınırı {conf.year} yılına ait. Yönetici, Ayarlar'dan yeni yılın rakamını girmeli.</p> : null}
      <div className="today-grid">
        <List title="Müşteri cevabı bekleniyor" tone={anyLate ? "is-bad" : "is-warn"} items={waiting} empty="Cevap bekleyen araç yok." render={(j) => <li key={j.id}><button type="button" className="link-btn" onClick={() => go("atolye", { jobId: j.id })}><b>{j.plate}</b> {j.customer} · <span className={waitingHours(j) > conf.waitHours ? "bad" : ""}>{fmtHours(waitingHours(j))}</span></button>{j.phone ? <a className="call-btn" href={`tel:${j.phone.replace(/\s+/g, "")}`}>Ara</a> : null}</li>} />
        <List title="Onay istenecek araçlar" tone="is-warn" items={toAsk} empty="Onayı eksik araç yok." render={(j) => <li key={j.id}><button type="button" className="link-btn" onClick={() => go("atolye", { jobId: j.id })}><b>{j.plate}</b> {lockReason(j)} →</button></li>} />
        <List title="Islak imza alınacak" tone="is-bad" items={toSign} empty="Eksik imza yok." render={(j) => <li key={j.id}><button type="button" className="link-btn" onClick={() => go("atolye", { jobId: j.id })}><b>{j.plate}</b> {j.customer} →</button></li>} />
        <List title="Teslime hazır · müşteriyi ara" tone="is-ok" items={toCall} empty="Teslime hazır araç yok." render={(j) => <li key={j.id}><span><b>{j.plate}</b> {j.vehicle} · {j.customer || "—"}</span>{j.phone ? <a className="call-btn" href={`tel:${j.phone.replace(/\s+/g, "")}`}>Ara {j.phone}</a> : <small className="muted">telefon yok</small>}</li>} />
        <List title="Parçası tamam · atölyeye alınabilir" items={ready} empty="Parçası tamamlanan bekleyen tespit yok." render={(p) => <li key={p.id}><span><b>{p.plate}</b> {[p.brand, p.vehicleModel].filter(Boolean).join(" ")} · {p.customer}</span><button type="button" className="link-btn" onClick={() => go("atolye", { fromPlan: p.id })}>Atölyeye al →</button></li>} />
        <List title="Bugün gelecek / gecikmiş" tone="is-warn" items={due} empty="Bugüne planlı araç yok." render={(p) => <li key={p.id}><span><b>{p.plate}</b> {p.customer} · {dateLabel(p.expected)}</span>{p.phone ? <a className="call-btn" href={`tel:${p.phone.replace(/\s+/g, "")}`}>Ara</a> : null}</li>} />
        <List title="Müşteri onayı alınmamış" tone="is-bad" items={noApproval} empty="Onaysız tespit yok." render={(p) => <li key={p.id}><span><b>{p.plate}</b> {p.customer} · {p.no}</span><button type="button" className="link-btn" onClick={() => go("tespit", { q: p.plate })}>Onay gir →</button></li>} />
        <List title="Atölyede şu an" items={jobs.filter((j) => ["working", "parts", "qc"].includes(j.status))} empty="Atölyede çalışılan araç yok." render={(j) => <li key={j.id}><span><b>{j.plate}</b> {JOB_STATUS[j.status].label} · {name(j.assignee)}</span><small>{fmtHours(jobHours(j))} / {fmtHours(jobFrt(j))}</small></li>} />
      </div>
      <section className="panel table-panel">
        <div className="panel-head pad-x"><h3>Teklif dönüşü (danışman bazında)</h3><select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Dönem"><option value={7}>Son 7 gün</option><option value={30}>Son 30 gün</option><option value={90}>Son 90 gün</option></select></div>
        {conv.length ? (
          <div className="table-scroll">
            <table className="table compact">
              <thead><tr><th>DANIŞMAN</th><th className="num">TEKLİF</th><th className="num">ONAY</th><th className="num">RED</th><th className="num">AÇIK</th><th className="num">DÖNÜŞ</th><th className="num">TEKLİF TUTARI</th><th className="num">ONAYLANAN</th></tr></thead>
              <tbody>{conv.map((r) => <tr key={r.who}><td><strong>{who(r.who)}</strong></td><td className="num">{r.given}</td><td className="num ok">{r.accepted}</td><td className="num bad">{r.rejected}</td><td className="num">{r.open}</td><td className="num strong">{r.rate === null ? "—" : `%${r.rate}`}</td><td className="num">{money(r.gross)}</td><td className="num">{money(r.acceptedGross)}</td></tr>)}</tbody>
            </table>
          </div>
        ) : <p className="muted pad-x">Bu dönemde kayıtlı teklif yok.</p>}
        <p className="muted kpi-note pad-x">Dönüş = onaylanan ÷ (onaylanan + reddedilen). Kayıtlı tekliflerin durumunu Fiyat teklifi → Kayıtlı teklifler'den "onaylandı / reddedildi" yapın.</p>
      </section>
    </>
  );
}

// ------------------------------------------------------------------ Personel
function StaffTab() {
  const { data, store, run, role, isOwner, user, toast } = useApp();
  const { staff, me } = useStaff();
  const [days, setDays] = useState(30);
  const [edit, setEdit] = useState(null);
  const floor = isFloor(role);
  const from = new Date(Date.now() - days * DAY).toISOString().slice(0, 10);
  const stats = staffStats(staff, data.jobs, { from }).filter((s) => !floor || s.id === me?.id);
  const save = async (form) => {
    const ok = await run(async () => {
      const saved = await store.saveMgmt("staff", form);
      if (form.email && isOwner && store.kind === "firestore") await allowUser(form.email, user.email, form.role, form.name);
      return saved;
    }, form.email && isOwner ? `${form.name} kaydedildi; ${form.email} ${ROLES[form.role].label} olarak giriş yapabilir.` : `${form.name} kaydedildi.`);
    if (ok) setEdit(null);
  };
  return (
    <>
      <section className="panel table-panel">
        <div className="panel-head pad-x">
          <h3>{floor ? "Performansım" : "Usta performansı"}</h3>
          <div className="joined-btns">
            <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Dönem"><option value={7}>Son 7 gün</option><option value={30}>Son 30 gün</option><option value={90}>Son 90 gün</option></select>
            {isOwner ? <Button variant="primary" icon="plus" onClick={() => setEdit({ name: "", role: "usta", email: "", phone: "" })}>Personel ekle</Button> : null}
          </div>
        </div>
        {stats.length ? (
          <div className="table-scroll">
            <table className="table compact">
              <thead><tr><th>PERSONEL</th><th className="num">İŞ</th><th className="num">BİTEN</th><th className="num">ÇALIŞILAN</th><th className="num">FRT (STANDART)</th><th className="num">VERİM</th><th className="num">GERİ DÖNÜŞ</th><th className="num">KK İLK SEFERDE</th>{isOwner ? <th /> : null}</tr></thead>
              <tbody>
                {stats.map((s) => {
                  const st = staff.find((x) => x.id === s.id);
                  return (
                    <tr key={s.id}>
                      <td><span className="leak-doc"><strong>{s.name}</strong><small>{ROLES[s.role]?.label || s.role}{st?.email ? ` · ${st.email}` : " · giriş yok"}</small></span></td>
                      <td className="num">{s.jobs}</td>
                      <td className="num">{s.done}</td>
                      <td className="num">{fmtHours(s.hours)}</td>
                      <td className="num">{fmtHours(s.frt)}</td>
                      <td className={`num strong ${s.efficiency === null ? "" : s.efficiency < 80 ? "bad" : s.efficiency >= 100 ? "ok" : ""}`}>{s.efficiency === null ? "—" : `%${s.efficiency}`}</td>
                      <td className={`num ${s.comebacks ? "bad" : ""}`}>{s.comebacks}</td>
                      <td className="num">{s.done ? `${s.qcFirst}/${s.done}` : "—"}</td>
                      {isOwner ? <td className="row-actions"><button type="button" className="icon-btn sm" onClick={() => setEdit(st)} aria-label="Düzenle"><Icon name="edit" size={14} /></button></td> : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty icon="users" title={floor ? "Henüz kaydın yok" : "Personel eklenmemiş"} text={floor ? "Yönetici seni personel listesine e-postanla eklediğinde burada görünür." : "Ustaları, danışmanları ve çırakları ekleyin. E-posta yazarsanız o kişi kendi telefonundan rolüne göre girer."} action={isOwner ? <Button variant="primary" icon="plus" onClick={() => setEdit({ name: "", role: "usta", email: "", phone: "" })}>Personel ekle</Button> : null} />}
        <p className="muted kpi-note pad-x">Verim = bitirilen işlerin standart süresi (FRT) ÷ sayaçla çalışılan süre. %100 üstü standarttan hızlı, %80 altı kırmızı. Geri dönüş: aynı şikâyetle geri gelen araçta bu kişi sorumlu seçilmiş. KK ilk seferde: kalite kontrolden işe geri gönderilmeden geçen araç.</p>
      </section>
      {!isOwner && !floor ? <p className="muted">Personel eklemek ve rol değiştirmek yalnızca yöneticidedir.</p> : null}
      {isOwner ? <PushAdmin staff={staff} /> : null}
      {edit ? (
        <Modal title={edit.id ? "Personeli düzenle" : "Yeni personel"} subtitle="E-posta yazarsan o kişi kendi hesabıyla, rolüne göre girer" onClose={() => setEdit(null)}
          footer={<>{edit.id ? <button type="button" className="link-btn danger" onClick={() => run(() => store.saveMgmt("staff", { ...edit, archived: true }), "Personel listeden çıkarıldı.").then((ok) => ok && setEdit(null))}>Listeden çıkar</button> : <span />}<Button variant="primary" icon="check" onClick={() => (edit.name ? save(edit) : toast("Adı girin.", "bad"))}>Kaydet</Button></>}>
          <div className="form-grid cols-2">
            <Field label="Ad soyad"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} autoFocus /></Field>
            <Field label="Rol"><select value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>{Object.entries(ROLES).map(([id, r]) => <option key={id} value={id}>{r.label} · {r.hint}</option>)}</select></Field>
            <Field label="E-posta (giriş için)" hint="boş: sisteme girmez"><input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></Field>
            <Field label="Telefon"><input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} inputMode="tel" /></Field>
          </div>
          <p className="muted">Usta ve çırak sadece Atölye sayfasını görür; fiyat, alış ve kâr görmez. Danışman Raporlar ve Ayarlar dışındaki her şeyi görür. Kâr kuralları, fiyatlar, stok kartı, fatura iptali ve personel yalnız sende kalır.</p>
        </Modal>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ Çırak gelişimi
function ApprenticeTab() {
  const { data, store, run, role, isOwner } = useApp();
  const policy = usePolicy(data);
  const { staff, me } = useStaff();
  const ciraks = staff.filter((s) => s.role === "cirak");
  const [sel, setSel] = useState(() => (me?.role === "cirak" ? me.id : ciraks[0]?.id || ""));
  const cur = ciraks.find((c) => c.id === sel) || null;
  const canRate = isOwner || role === "usta" || role === "yonetici";
  const canWriteNote = role !== "cirak";
  const jobsList = [...new Set([...policy.laborJobs.map((j) => j.name), ...Object.keys(cur?.skills || {})])];
  const today = todayKey();
  const taskKey = cur ? `${today}_c_${cur.id}` : null;
  const taskDoc = cur ? (data.mgmt || []).find((x) => x.id === `routine_daily_${taskKey}`) : null;
  const notes = (data.mgmt || []).filter((x) => x.kind === "note" && !x.archived).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const [q, setQ] = useState("");
  const [noteEdit, setNoteEdit] = useState(null);
  const ql = q.trim().toLocaleLowerCase("tr");
  const shownNotes = notes.filter((n) => !ql || `${n.title} ${n.body} ${n.tag}`.toLocaleLowerCase("tr").includes(ql));
  const [scoreBy, setScoreBy] = useState("hafta");
  const base = apprenticeScores(me?.role === "cirak" ? ciraks.filter((c) => c.id === me.id) : ciraks, policy.laborJobs.map((j) => j.name));
  // Genel puan = (yetkinlik puanı + görev puanı) / 2; görev puanı seçilen döneme göre (bugün / bu hafta).
  const scored = base.rows.map((r) => {
    const t = apprenticeTaskScores(r.id, data.mgmt);
    const task = scoreBy === "gun" ? t.today : t.week;
    return { ...r, task, t, overall: Math.round((r.score + task) / 2) };
  }).sort((a, b) => b.overall - a.overall);
  const scores = { rows: scored, team: scored.length ? Math.round(scored.reduce((x, r) => x + r.overall, 0) / scored.length) : null };
  return (
    <>
      {scores.rows.length ? (
        <section className="panel pad">
          <div className="panel-head">
            <h3>Genel puan</h3>
            <div className="joined-btns">
              {scores.rows.length > 1 ? <span className="score-team">Çırak ortalaması <b>{scores.team}</b>/100</span> : null}
              <button type="button" className={`toggle ${scoreBy === "gun" ? "on" : ""}`} onClick={() => setScoreBy("gun")}>Bugün</button>
              <button type="button" className={`toggle ${scoreBy === "hafta" ? "on" : ""}`} onClick={() => setScoreBy("hafta")}>Bu hafta</button>
            </div>
          </div>
          <div className="score-grid">
            {scores.rows.map((r) => (
              <button key={r.id} type="button" className={`score-card ${r.id === sel ? "on" : ""}`} onClick={() => setSel(r.id)}>
                <span className="score-num" style={{ "--p": `${r.overall}%` }}><b>{r.overall}</b><small>/100</small></span>
                <span className="score-info">
                  <strong>{r.name}</strong>
                  <small>Yetkinlik <b>{r.score}</b> · Görev ({scoreBy === "gun" ? "bugün" : "bu hafta"}) <b>{r.task}</b></small>
                  <small>{r.solo} işi tek başına yapıyor · {r.rated}/{r.jobs} iş değerlendirildi</small>
                  <span className="score-days" title="Son 7 günün görev puanı">{r.t.history.map((h) => <i key={h.key} title={`${h.key}: ${h.score}`} className={h.dow === 0 ? "sun" : ""} style={{ "--h": `${Math.max(6, h.score)}%` }} />)}</span>
                </span>
              </button>
            ))}
          </div>
          <p className="muted kpi-note">Genel puan = (yetkinlik + görev) ÷ 2. <b>Yetkinlik</b>: matristeki işlerin seviye ortalaması (0–3) 100'lük; değerlendirilmemiş iş 0. <b>Görev</b>: günlük görev listesinden yapılanların oranı; "Bu hafta" pazartesiden bugüne (pazar hariç) günlerin ortalaması. Küçük çubuklar son 7 günün görev puanı.</p>
        </section>
      ) : null}
      {ciraks.length ? (
        <section className="panel pad">
          <div className="panel-head">
            <h3>Yetkinlik matrisi</h3>
            {me?.role !== "cirak" ? <select value={sel} onChange={(e) => setSel(e.target.value)} aria-label="Çırak">{ciraks.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select> : <strong>{cur?.name}</strong>}
          </div>
          <p className="muted kpi-note">{SKILL_LEVELS.map((l) => `${l.short} = ${l.label}`).join(" · ")}. {canRate ? "Seviyeye dokunarak usta onayıyla güncelle." : "Seviyeni usta onaylar."}</p>
          <ul className="skill-list">
            {jobsList.map((name) => {
              const sk = cur?.skills?.[name];
              const lv = Number(sk?.level) || 0;
              return (
                <li key={name}>
                  <span><strong>{name}</strong>{sk ? <small>{who(sk.by)} · {shortTime(sk.at)}</small> : null}</span>
                  <div className="skill-btns">
                    {SKILL_LEVELS.map((l) => <button key={l.v} type="button" className={`lv lv-${l.v} ${lv === l.v ? "on" : ""}`} disabled={!canRate || !cur} title={l.label} onClick={() => run(() => store.setSkill(cur.id, name, l.v), `${cur.name} · ${name}: ${l.label}`)}>{l.short}</button>)}
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ) : <section className="panel pad"><Empty icon="star" title="Çırak eklenmemiş" text={isOwner ? "Atölye → Personel'den rolü \"Çırak\" olan personel ekleyin." : "Yönetici çırak eklediğinde burada görünür."} /></section>}
      {cur ? (
        <section className="panel pad">
          <div className="panel-head"><h3>Bugünkü görevler · {cur.name}</h3><small className="muted">{APPRENTICE_TASKS.filter(([id]) => taskDoc?.checks?.[id]?.done).length}/{APPRENTICE_TASKS.length}</small></div>
          <ul className="checklist">
            {APPRENTICE_TASKS.map(([id, text]) => {
              const c = taskDoc?.checks?.[id];
              return <li key={id} className={c?.done ? "done" : ""}><button type="button" className="check-box" onClick={() => run(() => store.setRoutineCheck("daily", taskKey, id, !c?.done))} aria-pressed={Boolean(c?.done)} aria-label={text}>{c?.done ? <Icon name="check" size={14} /> : null}</button><span>{text}{c?.done ? <small>{who(c.by)} · {shortTime(c.at)}</small> : null}</span></li>;
            })}
          </ul>
        </section>
      ) : null}
      <section className="panel pad">
        <div className="panel-head">
          <h3>İş notları <small className="muted">ustaların yazdığı püf noktaları</small></h3>
          <div className="joined-btns"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ara: PureTech, balata…" aria-label="Not ara" />{canWriteNote ? <Button variant="primary" icon="plus" onClick={() => setNoteEdit({ title: "", body: "", tag: "" })}>Not yaz</Button> : null}</div>
        </div>
        {shownNotes.length ? (
          <div className="note-grid">
            {shownNotes.map((n) => (
              <article key={n.id} className="note-card">
                <header><strong>{n.title}</strong>{n.tag ? <span className="pill">{n.tag}</span> : null}</header>
                <p>{n.body}</p>
                <footer><small className="muted">{who(n.updatedBy || n.createdBy)} · {dateLabel(String(n.updatedAt).slice(0, 10))}</small>{canWriteNote ? <button type="button" className="link-btn" onClick={() => setNoteEdit(n)}>Düzenle</button> : null}</footer>
              </article>
            ))}
          </div>
        ) : <p className="muted">{notes.length ? "Aramaya uyan not yok." : "Henüz not yok. Ustalar sık yapılan işlerin adımlarını, dikkat edilecekleri ve araç bazlı püf noktalarını buraya yazar; çırak telefondan okur."}</p>}
      </section>
      {noteEdit ? (
        <Modal title={noteEdit.id ? "Notu düzenle" : "Yeni iş notu"} onClose={() => setNoteEdit(null)}
          footer={<>{noteEdit.id ? <button type="button" className="link-btn danger" onClick={() => run(() => store.saveMgmt("note", { ...noteEdit, archived: true }), "Not kaldırıldı.").then((ok) => ok && setNoteEdit(null))}>Notu kaldır</button> : <span />}<Button variant="primary" icon="check" onClick={() => run(() => store.saveMgmt("note", noteEdit), "Not kaydedildi.").then((ok) => ok && setNoteEdit(null))}>Kaydet</Button></>}>
          <div className="form-grid cols-2">
            <Field label="Başlık"><input value={noteEdit.title} onChange={(e) => setNoteEdit({ ...noteEdit, title: e.target.value })} placeholder="ör. 1.2 PureTech triger değişimi" autoFocus /></Field>
            <Field label="Etiket"><input value={noteEdit.tag} onChange={(e) => setNoteEdit({ ...noteEdit, tag: e.target.value })} placeholder="ör. motor, fren, bakım" /></Field>
            <Field label="Not" className="span-2"><textarea rows={8} value={noteEdit.body} onChange={(e) => setNoteEdit({ ...noteEdit, body: e.target.value })} placeholder="Adımlar, dikkat edilecekler, gereken özel takım…" /></Field>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ Bildirimler
const PUSH_TEXT = {
  "ios-install": "iPhone'da bildirim için: Safari'de Paylaş → \"Ana Ekrana Ekle\", sonra uygulamayı ana ekrandaki Duar simgesinden açıp buraya dön.",
  unsupported: "Bu tarayıcı bildirim desteklemiyor. Android'de Chrome, iPhone'da ana ekrana eklenmiş uygulama kullanın.",
  denied: "Bildirim izni kapalı. Telefon ayarları → bildirimler → bu uygulama (veya Chrome → site ayarları) → İzin ver.",
  off: "Sana araç atandığında telefonuna bildirim gelsin.",
  "server-missing": "Uygulama açıkken uyarı çalışıyor. Kapalıyken bildirim için yöneticinin sunucu kurulumunu tamamlaması gerekiyor.",
};

function PushPanel() {
  const { toast } = useApp();
  const { me } = useStaff();
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { pushState().then(setState); }, []);
  if (!state || state === "on" || (state === "unsupported" && !isIOS())) return state === "on" ? <p className="push-on"><Icon name="check" size={14} />Bu telefonda bildirimler açık.<button type="button" className="link-btn" onClick={async () => { await disablePush(); setState(await pushState()); toast("Bildirimler bu telefonda kapatıldı."); }}>Kapat</button></p> : null;
  const enable = async () => {
    setBusy(true);
    try {
      const r = await enablePush(me);
      toast(r.token ? "Bildirimler açıldı. Sana araç atanınca telefonun titreyecek." : r.note);
      setState(await pushState());
    } catch (e) { toast(e.message, "bad"); setState(await pushState()); } finally { setBusy(false); }
  };
  return (
    <section className="panel pad push-panel">
      <Icon name="bell" size={20} />
      <div><strong>Telefon bildirimleri</strong><p className="muted">{PUSH_TEXT[state] || PUSH_TEXT.off}</p></div>
      {["off", "server-missing"].includes(state) || (state === "unsupported" && isIOS() && isStandalone()) ? <Button variant="primary" icon="bell" onClick={enable} disabled={busy}>{busy ? "Açılıyor…" : "Bildirimleri aç"}</Button> : null}
    </section>
  );
}

function PushAdmin({ staff }) {
  const { toast } = useApp();
  const [info, setInfo] = useState(null);
  const [devices, setDevices] = useState(null);
  useEffect(() => {
    pushServer().then(setInfo);
    if (db) getDocs(collection(db, "pushTokens")).then((snap) => setDevices(snap.docs.map((d) => d.data()))).catch(() => setDevices([]));
  }, []);
  const test = async () => {
    const r = await notify("test");
    if (r.error) toast(r.error, "bad"); else if (r.skipped) toast("Sunucu kurulmadı.", "bad"); else toast(r.sent ? `Deneme bildirimi gönderildi (${r.sent} telefon).` : "Bu hesapta bildirim açılmış telefon yok. Önce İş panosu'nda \"Bildirimleri aç\"a basın.", r.sent ? "ok" : "bad");
  };
  const byEmail = new Map();
  (devices || []).forEach((d) => byEmail.set(d.email, (byEmail.get(d.email) || 0) + 1));
  return (
    <section className="panel pad">
      <div className="panel-head"><h3>Telefon bildirimleri</h3>{info?.configured ? <Button icon="bell" onClick={test}>Kendime deneme gönder</Button> : null}</div>
      {info === null ? <p className="muted">Kontrol ediliyor…</p> : info.configured
        ? <p className="push-on"><Icon name="check" size={14} />Bildirim sunucusu hazır. Araç atanınca ustaya, iş teslime hazır olunca işi açan danışmana bildirim gider.</p>
        : <p className="price-warn"><Icon name="alert" size={15} />Sunucu kurulumu eksik: Vercel'e FIREBASE_SERVICE_ACCOUNT (Firebase hizmet hesabı anahtarı) eklenmeli. Kurulana kadar uyarı sadece uygulama açıkken çalışır; WhatsApp düğmesi her zaman çalışır.</p>}
      <ul className="mini-list">
        {staff.filter((p) => p.role !== "yonetici").map((p) => <li key={p.id}><span><b>{p.name}</b> {ROLES[p.role]?.label}{!p.email ? " · e-posta yok" : ""}{!p.phone ? " · telefon yok (WhatsApp için gerekli)" : ""}</span><small className={byEmail.get(p.email) ? "ok" : "warn"}>{p.email ? (byEmail.get(p.email) ? `${byEmail.get(p.email)} telefonda açık` : "bildirim açılmamış") : "—"}</small></li>)}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ Teslim edilenler
function Delivered() {
  const { data, role } = useApp();
  const { me, name, staff } = useStaff();
  const floor = isFloor(role);
  const [period, setPeriod] = useState("7");
  const [who, setWho] = useState(floor && me ? me.id : "all");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const from = period === "all" ? "" : new Date(Date.now() - (Number(period) - 1) * DAY).toISOString().slice(0, 10);
  const ql = q.trim().toLocaleLowerCase("tr").replace(/\s+/g, "");
  const list = (data.jobs || [])
    .filter((j) => j.status === "delivered")
    .filter((j) => !from || String(j.deliveredAt || j.statusAt || "").slice(0, 10) >= from)
    .filter((j) => who === "all" || j.assignee === who || j.helper === who)
    .filter((j) => !ql || `${j.plate}${j.vehicle}${j.customer}${j.complaint}`.toLocaleLowerCase("tr").replace(/\s+/g, "").includes(ql))
    .sort((a, b) => String(b.deliveredAt || b.statusAt).localeCompare(String(a.deliveredAt || a.statusAt)));
  const ready = (data.jobs || []).filter((j) => j.status === "ready" && (who === "all" || j.assignee === who || j.helper === who));
  const totH = list.reduce((s, j) => s + jobHours(j), 0);
  const totF = list.reduce((s, j) => s + jobFrt(j), 0);
  const openJob = (data.jobs || []).find((j) => j.id === open);
  return (
    <>
      <div className="stats-row">
        <Stat label="Teslim edilen araç" value={list.length} sub={period === "all" ? "tümü" : period === "1" ? "bugün" : `son ${period} gün`} style={{ "--i": 0 }} />
        <Stat label="Teslime hazır bekleyen" value={ready.length} sub={ready.slice(0, 3).map((j) => j.plate).join(", ") || "yok"} tone={ready.length ? "ok" : ""} style={{ "--i": 1 }} />
        <Stat label="Toplam çalışılan" value={fmtHours(totH)} sub={`standart ${fmtHours(totF)}`} style={{ "--i": 2 }} />
        <Stat label="İlk seferde kalite kontrol" value={list.length ? `${list.filter((j) => j.qc?.firstPass).length}/${list.length}` : "—"} style={{ "--i": 3 }} />
      </div>
      <section className="panel table-panel">
        <div className="panel-head pad-x abc-filter">
          <div className="chips">{[["1", "Bugün"], ["7", "7 gün"], ["30", "30 gün"], ["all", "Tümü"]].map(([id, l]) => <button key={id} type="button" className={`chip ${period === id ? "on" : ""}`} onClick={() => setPeriod(id)}>{l}</button>)}</div>
          <div className="joined-btns">
            <select value={who} onChange={(e) => setWho(e.target.value)} aria-label="Personel"><option value="all">Tüm ustalar</option>{staff.filter((p) => p.role === "usta" || p.role === "cirak").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Plaka, araç, müşteri ara" aria-label="Ara" />
          </div>
        </div>
        {list.length ? (
          <div className="table-scroll">
            <table className="table compact">
              <thead><tr><th>TESLİM</th><th>ARAÇ</th><th>USTA</th><th>YAPILAN İŞ</th><th className="num">ÇALIŞILAN</th><th className="num">STANDART</th><th>KK</th></tr></thead>
              <tbody>
                {list.map((j) => {
                  const h = jobHours(j);
                  const f = jobFrt(j);
                  return (
                    <tr key={j.id} className="clickable" onClick={() => setOpen(j.id)}>
                      <td>{shortTime(j.deliveredAt || j.statusAt)}</td>
                      <td><span className="leak-doc"><strong className="mono">{j.plate}</strong><small>{j.vehicle}{!floor && j.customer ? ` · ${j.customer}` : ""}</small></span></td>
                      <td>{name(j.assignee)}{j.helper ? <small className="muted"> + {name(j.helper)}</small> : null}</td>
                      <td><small>{(j.tasks || []).map((t) => t.name).join(", ") || j.complaint || "—"}</small></td>
                      <td className={`num ${f && h > f * 3 ? "bad" : ""}`}>{fmtHours(h)}</td>
                      <td className="num">{f ? fmtHours(f) : "—"}</td>
                      <td>{j.qc?.firstPass ? <span className="pill is-ok">ilk seferde</span> : j.qc?.reopened ? <span className="pill is-warn">{j.qc.reopened} kez geri</span> : <span className="pill">tamam</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <Empty icon="check" title="Bu dönemde teslim edilen araç yok" text={period !== "all" ? "Dönemi \"Tümü\" yapıp tekrar bakın." : "Teslime hazır araçlar danışman \"Teslim edildi\" dediğinde burada listelenir."} />}
        {list.some((j) => jobFrt(j) && jobHours(j) > jobFrt(j) * 3) ? <p className="muted kpi-note pad-x">Kırmızı süreler standart sürenin 3 katından fazla: büyük ihtimalle sayaç açık unutulmuş. Araca tıklayıp "Süreyi düzelt" ile gerçek süreyi yazabilirsin (yalnız yönetici).</p> : null}
      </section>
      {openJob ? <JobDetail job={openJob} onClose={() => setOpen(null)} onEdit={() => setOpen(null)} /> : null}
    </>
  );
}
