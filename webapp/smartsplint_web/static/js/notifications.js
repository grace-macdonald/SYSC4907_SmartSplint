// Participant notifications: the bell in the top bar, its panel, and live alerts.
//
// - Polls /api/me/notifications every 3 s (P9: alerts within 5 s). The server applies the
//   participant's preferences, and safety alerts always come through.
// - New notifications show as a toast and, if the participant turned on "browser"
//   notifications and the page is in the background, as a system notification.
// - Read state is stored on the server, so it follows the participant across devices.
// - Other scripts can listen for the "smartsplint:notifications" window event.
//
// Notifications reach the participant only while a Smart Splint page is open. Push
// notifications to a closed browser would need a Web Push service (VAPID keys and a
// push library on the server); see webapp/README.md.

import { api, clear, fmt, h, icon, toast } from "./core.js";

const bell = document.getElementById("notif-bell");
const panel = document.getElementById("notif-panel");
const countEl = document.getElementById("notif-count");

let lastId = null;
let prefs = null;
let items = [];
let unread = 0;

const statusOf = (n) => (n.severity === "critical" ? "critical" : n.severity === "warning" ? "warning" : n.category === "config" ? "config" : "info");

function setCount(n) {
  unread = n;
  countEl.hidden = n === 0;
  countEl.textContent = n > 9 ? "9+" : String(n);
  bell.setAttribute("aria-label", n ? `Notifications, ${n} unread` : "Notifications");
}

function itemView(n, highlight) {
  const st = statusOf(n);
  return h("li", { class: `notif-item ${st} ${highlight ? "unread" : ""}` },
    h("span", { class: "ev-icon" }, icon(st === "config" ? "config" : st)),
    h("div", {},
      h("div", { class: "ev-title" }, n.title),
      n.message ? h("div", { class: "ev-msg" }, n.message) : null,
      h("div", { class: "ev-meta" }, fmt.ago(n.occurred_at),
        n.session_id ? [" · ", h("a", { href: `/sessions/${n.session_id}` }, "View session")] : null)),
    highlight ? h("span", { class: "dot", "aria-label": "unread" }) : null);
}

function renderPanel(highlightIds = new Set()) {
  clear(panel,
    h("header", {},
      h("h2", {}, "Notifications"),
      h("button", { type: "button", class: "linklike", onclick: markAll, disabled: unread === 0 && !highlightIds.size }, "Mark all read")),
    items.length
      ? h("ul", { class: "events notif-list" }, items.map((n) => itemView(n, highlightIds.has(n.id) || !n.read)))
      : h("p", { class: "empty" }, "No notifications yet."),
    h("footer", {}, h("a", { href: "/me#notifications" }, "Notification settings")));
}

async function refresh() {
  const data = await api("/api/me/notifications?limit=30");
  items = data.items;
  setCount(data.unread_count);
  if (lastId === null) lastId = data.latest_id;
  return data;
}

async function openPanel() {
  await refresh();
  const fresh = new Set(items.filter((n) => !n.read).map((n) => n.id));
  renderPanel(fresh);
  panel.hidden = false;
  bell.setAttribute("aria-expanded", "true");
  if (fresh.size) {
    // Opening the panel counts as seeing these; keep them highlighted until it closes.
    const r = await api("/api/me/notifications/read", { method: "POST", body: { ids: [...fresh] } });
    setCount(r.unread_count);
  }
}

function closePanel() {
  panel.hidden = true;
  bell.setAttribute("aria-expanded", "false");
}

async function markAll() {
  const r = await api("/api/me/notifications/read", { method: "POST", body: { all: true } });
  setCount(r.unread_count);
  await refresh();
  renderPanel();
}

bell.addEventListener("click", (e) => {
  e.stopPropagation();
  if (panel.hidden) openPanel(); else closePanel();
});
document.addEventListener("click", (e) => { if (!panel.hidden && !panel.contains(e.target)) closePanel(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !panel.hidden) { closePanel(); bell.focus(); } });

async function loadPrefs() {
  try { prefs = await api("/api/me/notification-preferences"); } catch { prefs = null; }
}
window.addEventListener("smartsplint:prefs", (e) => { prefs = e.detail; });

async function poll() {
  try {
    if (lastId === null) { await refresh(); return; }
    const data = await api(`/api/me/notifications?after_id=${lastId}&limit=50`);
    setCount(data.unread_count);
    const fresh = data.items.filter((n) => n.id > lastId);
    lastId = Math.max(lastId, data.latest_id);
    if (!fresh.length) return;
    for (const n of fresh.slice().reverse()) {
      const st = statusOf(n);
      toast({ title: n.title, message: n.message, status: st === "config" ? "info" : st });
      if (prefs?.browser && "Notification" in window && Notification.permission === "granted" && document.hidden) {
        new Notification(`Smart Splint: ${n.title}`, { body: n.message, tag: `ev-${n.id}` });
      }
    }
    if (!panel.hidden) { await refresh(); renderPanel(); }
    window.dispatchEvent(new CustomEvent("smartsplint:notifications", { detail: fresh }));
  } catch (err) {
    console.warn("notification poll failed", err);
  }
}

loadPrefs();
poll();
setInterval(poll, 3000);  // keeps running in the background so a system notification can fire
