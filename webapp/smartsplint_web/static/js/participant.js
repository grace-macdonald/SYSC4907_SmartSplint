// Clinician view of one participant, split into tabs so the default view shows only
// what needs attention: a status strip, open alerts, the latest walk and three key trends.

import { api, badge, clear, eventItem, fmt, h, sessionDuration, toast, watchAlerts } from "./core.js";
import { initEstop } from "./estop.js";
import { renderProgress, windowTotals } from "./progress.js";

const pid = document.body.dataset.pid;
const TORQUE_PER_KG = 0.61; // FR-6; mirrors domain.py for the live preview only (server is authoritative)
const DAY = 86400000;
initEstop();

let participant = null;
let sessions = [];
let openAlerts = [];
let rangeDays = 0;
let logCat = "";
let techCols = false;

async function load() {
  [participant, sessions, openAlerts] = await Promise.all([
    api(`/api/participants/${pid}`),
    api(`/api/participants/${pid}/sessions`),
    api(`/api/participants/${pid}/events?category=safety,anomaly&open=1&limit=100`),
  ]);
  openAlerts.sort((a, b) => (a.category === "safety" ? 0 : 1) - (b.category === "safety" ? 0 : 1));
  renderHead();
  renderStatus();
  renderOpenAlerts();
  renderLatest();
  renderOverviewCharts();
  renderAllProgress();
  renderSessions();
  renderSettings();
  renderTabCounts();
  await loadLog();
}

const walks = () => sessions.filter((s) => s.kind === "walk");

function renderHead() {
  const p = participant;
  const w = walks();
  const bits = [`Enrolled ${fmt.date(p.created_at)}`, `${w.length} walking session${w.length === 1 ? "" : "s"}`];
  document.getElementById("head-sub").textContent = bits.join(" · ");
  clear(document.getElementById("consent-warning"), p.consented ? null : h("div", { class: "notice warning flash" },
    h("div", {}, h("strong", {}, "No consent recorded. "),
      "The brace cannot upload data for this participant until they sign in and give consent (FR-12).")));
}

// ------------------------------------------------------------------ status strip

function tile(label, value, sub, extraClass = "") {
  return h("div", { class: `card tile ${extraClass}` },
    h("div", { class: "label" }, label),
    h("div", { class: "value" }, value),
    sub ? h("div", { class: "delta" }, sub) : null);
}

function alertRateBetween(from, to) {
  const ws = walks().filter((s) => { const t = new Date(s.started_at).getTime(); return t >= from && t < to; });
  const strides = ws.reduce((a, s) => a + (s.strides || 0), 0);
  return strides ? (100 * ws.reduce((a, s) => a + (s.anomaly_count || 0), 0)) / strides : null;
}

function renderStatus() {
  const p = participant;
  const w = walks();
  const last = w[w.length - 1];
  const now = Date.now();
  const safety = openAlerts.filter((e) => e.category === "safety").length;
  const thisWeek = windowTotals(sessions, now - 7 * DAY, now + 1);
  const lastWeek = windowTotals(sessions, now - 14 * DAY, now - 7 * DAY);
  const rateNow = alertRateBetween(now - 7 * DAY, now + 1);
  const ratePrev = alertRateBetween(now - 14 * DAY, now - 7 * DAY);

  let rateSub = "no walks in the last 7 days";
  if (rateNow !== null) {
    rateSub = ratePrev === null ? "last 7 days"
      : Math.abs(rateNow - ratePrev) < 0.05 ? `last 7 days, about the same as the week before`
        : `last 7 days, ${rateNow < ratePrev ? "down" : "up"} from ${fmt.num(ratePrev, 1)}`;
  }

  clear(document.getElementById("status"),
    tile("Support level", h("span", {}, `${p.support_level_pct}%`),
      `max ${p.support_max_pct}%${p.reference_torque_nm !== null ? ` · ${fmt.num(p.reference_torque_nm, 1)} N·m at push-off` : ""}`),
    tile("Open alerts", String(openAlerts.length),
      openAlerts.length ? h("span", {}, safety ? badge(`${safety} safety`, "critical") : badge("gait only", "warning")) : "none to review",
      safety ? "attention" : ""),
    tile("Last walk", last ? fmt.ago(last.started_at) : "—",
      last ? `${sessionDuration(last)} · ${fmt.num(last.strides)} strides` : "no walks yet"),
    tile("Gait alerts per 100 strides", rateNow === null ? "—" : fmt.num(rateNow, 1), rateSub),
    tile("Walks this week", String(thisWeek.sessions), `${fmt.num(thisWeek.minutes)} min · ${lastWeek.sessions} the week before`));
}

function renderTabCounts() {
  const set = (tab, n) => {
    const b = document.querySelector(`[data-tab="${tab}"]`);
    b.querySelector(".count")?.remove();
    if (n) b.append(h("span", { class: "count" }, String(n)));
  };
  set("overview", openAlerts.length);
  set("sessions", sessions.length);
}

// ------------------------------------------------------------------ overview

async function acknowledge(ev) {
  await api(`/api/events/${ev.id}/acknowledge`, { method: "POST" });
  await load();
}

function renderOpenAlerts() {
  const ul = document.getElementById("open-alerts");
  ul.parentElement.classList.toggle("card-scroll", openAlerts.length > 4);
  clear(ul, openAlerts.length ? openAlerts.map((e) => eventItem(e, { onAck: acknowledge }))
    : h("li", { class: "empty" }, "Nothing to review."));
  const ackAll = document.getElementById("ack-all");
  ackAll.hidden = openAlerts.length < 2;
  ackAll.onclick = async () => {
    ackAll.disabled = true;
    for (const e of openAlerts) await api(`/api/events/${e.id}/acknowledge`, { method: "POST" });
    ackAll.disabled = false;
    await load();
  };
}

function renderLatest() {
  const w = walks();
  const s = w[w.length - 1];
  const box = document.getElementById("latest");
  const link = document.getElementById("latest-link");
  if (!s) {
    link.hidden = true;
    clear(box, h("p", { class: "empty" }, "No walking sessions yet."));
    return;
  }
  link.hidden = false;
  link.href = `/sessions/${s.id}`;
  const row = (k, v) => h("div", { class: "kv" }, h("dt", {}, k), h("dd", {}, v));
  const alerts = [];
  if (s.safety_count) alerts.push(badge(`${s.safety_count} safety`, "critical"));
  if (s.anomaly_count) alerts.push(badge(`${s.anomaly_count} gait`, "warning"));
  clear(box,
    h("p", { class: "latest-when" }, fmt.dateTime(s.started_at), h("span", { class: "muted" }, ` · ${sessionDuration(s)}`)),
    h("dl", { class: "kv-grid" },
      row("Support", `${s.support_level_pct ?? 0}%`),
      row("Strides", fmt.num(s.strides)),
      row("Cadence", s.cadence_spm === null ? "—" : `${fmt.num(s.cadence_spm)} steps/min`),
      row("Stride variation", s.stride_time_cv_pct === null ? "—" : `${fmt.num(s.stride_time_cv_pct, 1)}%`),
      row("Peak foot load", s.peak_plantar_load_kg === null ? "—" : `${fmt.num(s.peak_plantar_load_kg, 1)} kg`),
      row("Alerts", alerts.length ? h("span", { class: "badges" }, alerts) : "none")));
}

function renderOverviewCharts() {
  renderProgress(document.getElementById("overview-charts"), sessions, participant,
    { mode: "clinician", keys: ["support", "alerts", "cv"] });
}

// ------------------------------------------------------------------ progress tab

function renderAllProgress() {
  const opts = { mode: "clinician", sinceDays: rangeDays };
  renderProgress(document.getElementById("progress-recovery"), sessions, participant,
    { ...opts, keys: ["alerts", "cv", "emg", "rom", "cadence"] });
  renderProgress(document.getElementById("progress-brace"), sessions, participant,
    { ...opts, keys: ["support", "torque", "load", "assist"] });
}

for (const b of document.querySelectorAll("#range button")) {
  b.addEventListener("click", () => {
    rangeDays = Number(b.dataset.days);
    for (const o of document.querySelectorAll("#range button")) o.setAttribute("aria-pressed", String(o === b));
    renderAllProgress();
  });
}

// ------------------------------------------------------------------ sessions tab

function renderSessions() {
  const rows = sessions.slice().reverse();
  const torqueErr = (s) => (s.push_off_torque_nm && s.reference_torque_nm
    ? (100 * (s.push_off_torque_nm - s.reference_torque_nm)) / s.reference_torque_nm : null);
  const cols = [
    { label: "Date", cell: (s) => h("a", { href: `/sessions/${s.id}` }, fmt.dateTime(s.started_at)) },
    { label: "Type", cell: (s) => (s.kind === "walk" ? "Walk" : s.kind === "calibration" ? "Calibration" : "Bench") },
    { label: "Length", num: true, cell: (s) => sessionDuration(s) },
    { label: "Support", num: true, cell: (s) => `${s.support_level_pct ?? 0}%` },
    { label: "Strides", num: true, cell: (s) => fmt.num(s.strides) },
    { label: "Alerts", cell: (s) => [
      s.safety_count ? badge(`${s.safety_count} safety`, "critical") : null,
      s.anomaly_count ? badge(`${s.anomaly_count} gait`, "warning") : null,
      !s.safety_count && !s.anomaly_count ? h("span", { class: "muted" }, s.kind === "walk" ? "none" : "—") : null] },
  ];
  if (techCols) {
    cols.push(
      { label: "Stride CV", num: true, cell: (s) => (s.stride_time_cv_pct === null ? "—" : `${fmt.num(s.stride_time_cv_pct, 1)}%`) },
      { label: "Torque error", num: true, cell: (s) => { const te = torqueErr(s); return te === null ? "—" : `${te > 0 ? "+" : ""}${fmt.num(te, 1)}%`; } },
      { label: "Peak load", num: true, cell: (s) => (s.peak_plantar_load_kg === null ? "—" : `${fmt.num(s.peak_plantar_load_kg, 1)} kg`) },
      { label: "Model conf.", num: true, cell: (s) => (s.model_confidence_mean === null ? "—" : fmt.num(s.model_confidence_mean, 2)) },
      { label: "Raw data", cell: (s) => (s.has_samples ? h("a", { href: `/api/sessions/${s.id}/export.csv` }, "CSV") : h("span", { class: "muted small" }, "summary only")) },
    );
  }
  clear(document.getElementById("sessions"),
    h("thead", {}, h("tr", {}, cols.map((c) => h("th", { class: c.num ? "num" : "" }, c.label)))),
    h("tbody", {}, rows.length ? rows.map((s) => h("tr", {
      class: "clickable", onclick: (e) => { if (e.target.tagName !== "A") location.href = `/sessions/${s.id}`; },
    }, cols.map((c) => h("td", { class: c.num ? "num" : "" }, c.cell(s)))))
      : h("tr", {}, h("td", { colspan: cols.length, class: "empty" }, "No sessions yet."))));
}

document.getElementById("tech-cols").addEventListener("change", (e) => { techCols = e.target.checked; renderSessions(); });

// ------------------------------------------------------------------ settings tab

function numberField(name, label, value, { min, max, step = 0.1, hint, placeholder } = {}) {
  return h("label", { class: "field" }, label,
    h("input", { type: "number", name, value: value ?? "", min, max, step, placeholder, inputmode: "decimal" }),
    hint ? h("span", { class: "hint" }, hint) : null);
}

function levelSelect(name, label, value, maxAllowed = 100, hint) {
  const sel = h("select", { name });
  for (let v = 0; v <= 100; v += 5) sel.append(h("option", { value: v, disabled: v > maxAllowed, selected: v === value }, `${v}%`));
  return h("label", { class: "field" }, label, sel, hint ? h("span", { class: "hint" }, hint) : null);
}

function renderSettings() {
  const p = participant;
  const form = document.getElementById("settings");
  const preview = h("div", { class: "notice" });
  const errBox = h("div");
  const saveBtn = h("button", { class: "primary", type: "submit" }, "Save changes");
  const resetBtn = h("button", { type: "button", onclick: () => renderSettings() }, "Discard");

  clear(form,
    h("div", { class: "card settings-group" },
      h("h2", {}, "Assistance"),
      h("p", { class: "muted small" }, "Changes are logged with your username, shown to the participant, and sent to the brace at its next sync."),
      h("div", { class: "form-grid" },
        levelSelect("support_level_pct", "Support level", p.support_level_pct, p.support_max_pct, "At push-off, % of 100% torque"),
        levelSelect("support_max_pct", "Maximum level", p.support_max_pct, 100, "The level can't be set above this"),
        numberField("body_mass_kg", "Body mass (kg)", p.body_mass_kg, { min: 20, max: 250, hint: "Sets 100% torque (FR-6)" })),
      preview,
      p.motor_safe_torque_verified ? null : h("div", { class: "notice warning" },
        h("div", {}, h("strong", {}, "Motor safe torque not yet verified. "),
          `Torque is capped at a placeholder of ${p.motor_safe_torque_nm} N·m until the bench test (P8) sets the real value.`))),
    h("div", { class: "card settings-group" },
      h("h2", {}, "Post-operative limits"),
      h("p", { class: "muted small" }, "Set by the surgeon or physiotherapist. Range-of-motion limits can only tighten the brace’s hard stops."),
      h("div", { class: "form-grid" },
        numberField("weight_bearing_limit_kg", "Weight-bearing limit (kg)", p.weight_bearing_limit_kg,
          { min: 0, max: 250, placeholder: "No limit", hint: "Assistance pauses above this" }),
        numberField("rom_plantar_limit_deg", "Plantarflexion limit (°)", p.rom_plantar_limit_deg, { min: 0, max: 25, step: 1, hint: "Hard stop is 25°" }),
        numberField("rom_dorsi_limit_deg", "Dorsiflexion limit (°)", p.rom_dorsi_limit_deg, { min: 0, max: 15, step: 1, hint: "Hard stop is 15°" }))),
    errBox,
    h("div", { class: "form-actions" }, saveBtn, resetBtn));

  const f = form.elements;
  const levelOpts = f.support_level_pct;

  function updatePreview() {
    const mass = parseFloat(f.body_mass_kg.value);
    const level = Number(levelOpts.value);
    const max = Number(f.support_max_pct.value);
    for (const o of levelOpts.options) o.disabled = Number(o.value) > max;
    if (!Number.isFinite(mass)) {
      clear(preview, h("div", {}, "Enter body mass to calculate the support torque."));
      return;
    }
    const raw = mass * TORQUE_PER_KG;
    const full = Math.min(raw, p.motor_safe_torque_nm);
    const capped = raw > p.motor_safe_torque_nm;
    clear(preview, h("div", {},
      h("div", {}, h("strong", {}, `${fmt.num((full * level) / 100, 1)} N·m`), ` requested at push-off at ${level}%.`),
      h("div", { class: "small" }, `100% = ${fmt.num(mass, 1)} kg × ${TORQUE_PER_KG} N·m/kg = ${fmt.num(raw, 1)} N·m`,
        capped ? `, capped at the motor's safe torque of ${p.motor_safe_torque_nm} N·m.` : ".",
        " Swing assistance uses a small fixed dorsiflexion torque.")));
  }
  form.oninput = updatePreview;
  updatePreview();

  form.onsubmit = async (e) => {
    e.preventDefault();
    const num = (v) => (v === "" ? null : Number(v));
    const next = {
      support_level_pct: Number(f.support_level_pct.value),
      support_max_pct: Number(f.support_max_pct.value),
      body_mass_kg: num(f.body_mass_kg.value),
      weight_bearing_limit_kg: num(f.weight_bearing_limit_kg.value),
      rom_plantar_limit_deg: num(f.rom_plantar_limit_deg.value),
      rom_dorsi_limit_deg: num(f.rom_dorsi_limit_deg.value),
    };
    const changes = Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== p[k]));
    if (!Object.keys(changes).length) { clear(errBox); return; }
    saveBtn.disabled = true;
    try {
      participant = await api(`/api/participants/${pid}`, { method: "PATCH", body: changes });
      toast({ title: "Settings saved", message: "The brace picks them up at its next sync.", status: "good", timeout: 4000 });
      await load();
    } catch (err) {
      clear(errBox, h("div", { class: "notice critical", role: "alert" }, err.message));
    } finally {
      saveBtn.disabled = false;
    }
  };
}

for (const b of document.querySelectorAll("[data-delete]")) {
  b.addEventListener("click", async () => {
    const whole = b.dataset.delete === "participant";
    const typed = prompt(whole
      ? `Remove ${pid} completely (login, paired braces and all data)? Type ${pid} to confirm.`
      : `Delete all sessions, recordings and events for ${pid} and withdraw consent? Type ${pid} to confirm.`);
    if (typed?.trim().toUpperCase() !== pid) return;
    await api(whole ? `/api/participants/${pid}` : `/api/participants/${pid}/data`, { method: "DELETE" });
    if (whole) location.href = "/clinician";
    else load();
  });
}

// ------------------------------------------------------------------ activity tab

async function loadLog() {
  const q = logCat ? `&category=${logCat}` : "";
  const evs = await api(`/api/participants/${pid}/events?limit=100${q}`);
  const ul = document.getElementById("log");
  clear(ul, evs.length ? evs.map((e) => eventItem(e, { onAck: acknowledge })) : h("li", { class: "empty" }, "Nothing logged."));
}

for (const b of document.querySelectorAll("#log-filter button")) {
  b.addEventListener("click", () => {
    logCat = b.dataset.cat;
    for (const o of document.querySelectorAll("#log-filter button")) o.setAttribute("aria-pressed", String(o === b));
    loadLog();
  });
}

// ------------------------------------------------------------------ tabs

const TABS = ["overview", "progress", "sessions", "settings", "activity"];

function showTab(name, { focus = false } = {}) {
  if (!TABS.includes(name)) name = "overview";
  for (const t of TABS) {
    const btn = document.getElementById(`tab-${t}`);
    const on = t === name;
    btn.setAttribute("aria-selected", String(on));
    btn.tabIndex = on ? 0 : -1;
    document.getElementById(`panel-${t}`).hidden = !on;
    if (on && focus) btn.focus();
  }
  if (location.hash !== `#${name}`) history.replaceState(null, "", `#${name}`);
}

for (const btn of document.querySelectorAll("#tabs [role=tab]")) {
  btn.addEventListener("click", () => showTab(btn.dataset.tab));
  btn.addEventListener("keydown", (e) => {
    const i = TABS.indexOf(btn.dataset.tab);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      showTab(TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length], { focus: true });
    }
  });
}
for (const b of document.querySelectorAll("[data-goto]")) b.addEventListener("click", () => showTab(b.dataset.goto));
window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));
showTab(location.hash.slice(1));

watchAlerts(pid, { onNew: () => load() });
load().catch((e) => console.error(e));
