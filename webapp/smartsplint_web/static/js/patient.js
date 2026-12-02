// Patient view: own progress, activity, milestones, alerts, sessions, notification
// settings and privacy controls. Live alerts come from notifications.js (the bell).

import { api, clear, eventItem, fmt, h, sessionDuration, toast } from "./core.js";
import { barChart } from "./charts.js";
import { initEstop } from "./estop.js";
import { renderProgress, windowTotals } from "./progress.js";

const pid = document.body.dataset.pid;
initEstop();

async function load() {
  const [p, sessions, events, changes] = await Promise.all([
    api(`/api/participants/${pid}`),
    api(`/api/participants/${pid}/sessions`),
    api(`/api/participants/${pid}/events?category=anomaly,safety&limit=5`),
    api(`/api/participants/${pid}/events?category=config&limit=200`),
  ]);
  renderHero(p, sessions);
  renderTiles(sessions);
  renderActivity(sessions);
  renderMilestones(sessions, changes);
  renderAlerts(events);
  renderProgress(document.getElementById("progress"), sessions, p, { mode: "patient" });
  renderSessions(sessions);
  document.getElementById("consent-line").textContent =
    `You gave consent on ${fmt.date(p.consent_given_at)}. Your data is stored under ${p.id} only, and is deleted automatically after 12 months.`;
}

function renderHero(p, sessions) {
  const walks = sessions.filter((s) => s.kind === "walk");
  const first = walks[0];
  const last = walks[walks.length - 1];
  let story;
  if (!walks.length) story = "Your care team will set your support level. Your first walk will appear here.";
  else if (first.support_level_pct > p.support_level_pct) {
    story = `Down from ${first.support_level_pct}% when you started on ${fmt.date(first.started_at)}. Less support means your calf is doing more of the work.`;
  } else story = "Your care team sets your support level and lowers it as your ankle gets stronger.";

  const meter = h("div", { class: "meter", role: "img", "aria-label": `Support ${p.support_level_pct}% of maximum` });
  const fill = h("span");
  fill.style.width = `${p.support_level_pct}%`;
  meter.append(fill);

  clear(document.getElementById("hero"),
    h("div", { class: "hero" },
      h("div", {},
        h("div", { class: "secondary small" }, "Brace support"),
        h("div", { class: "hero-figure" }, String(p.support_level_pct), h("small", {}, "%"))),
      h("div", { class: "hero-text" },
        meter,
        h("p", {}, story),
        last ? h("p", { class: "muted small" }, `Last walk ${fmt.ago(last.started_at)}, ${sessionDuration(last)}.`) : null)));
}

function renderTiles(sessions) {
  const now = Date.now();
  const WEEK = 7 * 86400000;
  const cur = windowTotals(sessions, now - WEEK, now + 1);
  const prev = windowTotals(sessions, now - 2 * WEEK, now - WEEK);
  const tile = (label, value, unit, prevValue, lowerIsBetter = false) => {
    let delta = null;
    if (prevValue !== undefined) {
      const d = value - prevValue;
      const cls = d === 0 ? "" : (d < 0) === lowerIsBetter ? "good" : "";
      delta = h("div", { class: `delta ${cls}` }, d === 0 ? "same as last week" : `${d > 0 ? "+" : "−"}${fmt.num(Math.abs(d))} vs last week`);
    }
    return h("div", { class: "card tile" },
      h("div", { class: "label" }, label),
      h("div", { class: "value" }, fmt.num(value), unit ? h("small", {}, unit) : null),
      delta);
  };
  clear(document.getElementById("tiles"),
    tile("Walking sessions", cur.sessions, "", prev.sessions),
    tile("Time walking", cur.minutes, "min", prev.minutes),
    tile("Strides", cur.strides, "", prev.strides),
    tile("Walking alerts", cur.alerts, "", prev.alerts, true));
}

function renderAlerts(events) {
  const ul = document.getElementById("alerts");
  if (!events.length) {
    clear(ul, h("li", { class: "empty" }, "No alerts. Nice walking."));
    return;
  }
  clear(ul, events.map((e) => eventItem(e, { patient: true })));
}

function renderSessions(sessions) {
  const rows = sessions.slice().reverse().slice(0, 10);
  clear(document.getElementById("sessions"),
    h("thead", {}, h("tr", {}, h("th", {}, "Date"), h("th", { class: "hide-sm" }, "Type"), h("th", { class: "num" }, "Length"),
      h("th", { class: "num" }, "Support"), h("th", { class: "num hide-sm" }, "Strides"), h("th", { class: "num" }, "Alerts"))),
    h("tbody", {}, rows.map((s) => h("tr", { class: "clickable", onclick: () => (location.href = `/sessions/${s.id}`) },
      h("td", {}, h("a", { href: `/sessions/${s.id}` }, fmt.dateTime(s.started_at))),
      h("td", { class: "hide-sm" }, s.kind === "calibration" ? "Calibration walk" : "Walk"),
      h("td", { class: "num" }, sessionDuration(s)),
      h("td", { class: "num" }, `${s.support_level_pct ?? 0}%`),
      h("td", { class: "num hide-sm" }, fmt.num(s.strides)),
      h("td", { class: "num" }, s.kind === "walk" ? fmt.num(s.anomaly_count) : "—")))));
}

// ------------------------------------------------------------------ activity & milestones

const DAY = 86400000;

function renderActivity(sessions) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getTime() - i * DAY);
    days.push({ start: d.getTime(), end: d.getTime() + DAY, minutes: 0, walks: 0, date: d });
  }
  for (const s of sessions) {
    if (s.kind !== "walk") continue;
    const t = new Date(s.started_at).getTime();
    const day = days.find((d) => t >= d.start && t < d.end);
    if (day) { day.minutes += fmt.minutes(s.started_at, s.ended_at) || 0; day.walks += 1; }
  }
  const wd = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const full = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" });
  const box = document.getElementById("activity");
  const active = days.filter((d) => d.walks).length;
  barChart(box, {
    title: "Minutes walked per day, last 14 days",
    unit: "min",
    height: 170,
    bars: days.map((d) => ({
      label: wd.format(d.date), value: d.minutes,
      title: `${full.format(d.date)} · ${d.walks} walk${d.walks === 1 ? "" : "s"}`,
    })),
  });
  box.append(h("p", { class: "muted small" }, `You walked with the brace on ${active} of the last 14 days.`));
}

function renderMilestones(sessions, changes) {
  const walks = sessions.filter((s) => s.kind === "walk");
  const first = sessions[0];
  const items = [];
  if (first) items.push({ at: first.started_at, title: "Started with the brace", meta: fmt.date(first.started_at) });
  for (const ev of changes) {
    const d = ev.detail || {};
    if (ev.type === "support_level_changed" && d.from !== undefined && d.to < d.from && d.from > 0) {
      items.push({ at: ev.occurred_at, title: `Support lowered to ${d.to}%`, meta: `${fmt.date(ev.occurred_at)} · from ${d.from}%` });
    }
  }
  const marks = [1, 10, 25, 50, 100, 200];
  for (const n of marks) {
    if (walks.length >= n) {
      items.push({ at: walks[n - 1].started_at, title: n === 1 ? "First walk" : `${n} walks`, meta: fmt.date(walks[n - 1].started_at) });
    }
  }
  items.sort((a, b) => new Date(a.at) - new Date(b.at));
  const next = marks.find((n) => n > walks.length);
  const ol = document.getElementById("milestones");
  if (!items.length) {
    clear(ol, h("li", { class: "next" }, h("div", { class: "m-title" }, "Your first walk"), h("div", { class: "m-meta" }, "Coming up")));
    return;
  }
  // Newest first, at most six, with the next walk count as the upcoming step.
  const shown = items.slice(-6).reverse();
  clear(ol,
    next ? h("li", { class: "next" }, h("div", { class: "m-title" }, `${next} walks`),
      h("div", { class: "m-meta" }, `${next - walks.length} to go`)) : null,
    shown.map((m) => h("li", { class: "done" }, h("div", { class: "m-title" }, m.title), h("div", { class: "m-meta" }, m.meta))));
}

// ------------------------------------------------------------------ notification settings

const PREFS = [
  { key: "safety_alerts", title: "Safety alerts", text: "When the brace stops assisting, for example a low battery or a sensor problem. These are always on.", locked: true },
  { key: "gait_alerts", title: "Walking alerts", text: "Toe walking, toe dragging, uneven steps or a weak push-off, with a tip on what to do." },
  { key: "care_team_updates", title: "Updates from your care team", text: "When your care team changes your support level or your limits." },
  { key: "browser", title: "Show on my phone or computer", text: "Also show alerts as a system notification while this page is open in the background." },
];

async function renderPrefs() {
  const box = document.getElementById("prefs");
  const note = document.getElementById("pref-note");
  let prefs;
  try { prefs = await api("/api/me/notification-preferences"); } catch { return; }
  clear(box, PREFS.map((pr) => {
    const input = h("input", { type: "checkbox", checked: !!prefs[pr.key], disabled: !!pr.locked });
    input.addEventListener("change", async () => {
      let value = input.checked;
      if (pr.key === "browser" && value && "Notification" in window && Notification.permission !== "granted") {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          input.checked = false;
          note.textContent = "Your browser blocked notifications. You can allow them in its site settings and try again.";
          return;
        }
      }
      try {
        const saved = await api("/api/me/notification-preferences", { method: "PUT", body: { [pr.key]: value } });
        window.dispatchEvent(new CustomEvent("smartsplint:prefs", { detail: saved }));
        note.textContent = "";
        toast({ title: "Saved", message: `${pr.title} ${value ? "on" : "off"}.`, status: "good", timeout: 2500 });
      } catch (e) {
        input.checked = !value;
        note.textContent = e.message;
      }
    });
    return h("label", { class: `pref ${pr.locked ? "locked" : ""}` }, input, h("div", {}, h("b", {}, pr.title), h("span", {}, pr.text)));
  }));
  note.textContent = "browser" in prefs && !("Notification" in window)
    ? "This browser can't show system notifications; alerts still appear on the page." : "";
}

// New notifications (from the bell's poller) refresh the page's numbers.
window.addEventListener("smartsplint:notifications", () => load());

// ------------------------------------------------------------------ delete my data

const dialog = document.getElementById("delete-dialog");
const confirmInput = document.getElementById("delete-confirm");
const goBtn = document.getElementById("delete-go");
document.getElementById("delete-btn").addEventListener("click", () => {
  confirmInput.value = "";
  goBtn.disabled = true;
  dialog.showModal();
});
confirmInput.addEventListener("input", () => { goBtn.disabled = confirmInput.value.trim().toUpperCase() !== pid; });
dialog.addEventListener("close", async () => {
  if (dialog.returnValue !== "confirm") return;
  await api(`/api/participants/${pid}/data`, { method: "DELETE" });
  location.href = "/consent";
});

load().catch((e) => console.error(e));
renderPrefs();
