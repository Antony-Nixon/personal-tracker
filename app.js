const KEY = "my-tracker-v3";
const cfg = window.APP_CONFIG || {};
const DEFAULT_STATE = {
  version: 2,
  tasks: [],
  history: [],
  reflections: {},
  settings: {
    morning: "06:00",
    night: "22:00",
    morningEnabled: true,
    nightEnabled: true,
    taskReminders: false,
    theme: "auto",
    syncCode: ""
  }
};

let state = loadState();
const initialParams = new URLSearchParams(location.search);
const initialDate = initialParams.get("date");
let reviewOpenedFromNotification = initialParams.get("review") === "1";

const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, "0");
const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function today() { return localDate(new Date()); }
let selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(initialDate || "") ? initialDate : today();
let activeTagFilter = "all";
let completedExpanded = false;
let draftSubtasks = [];
let undoRecord = null;
let focusState = { task: null, date: null, targetSec: 25 * 60, elapsedSec: 0, running: false, timerId: null };

function parseDate(s) { return new Date(`${s}T00:00:00`); }
function formatLong(s) { return new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(parseDate(s)); }
function formatTime(x) {
  if (!x) return "Anytime";
  let [h, m] = x.split(":").map(Number);
  const ap = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${h}:${pad(m)} ${ap}`;
}
function uid() { return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`; }
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c])); }
function addDays(date, amount) { const d = parseDate(date); d.setDate(d.getDate() + amount); return localDate(d); }
function weekStart(date) { const d = parseDate(date); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return localDate(d); }
function weekDates(start) { return Array.from({ length: 7 }, (_, i) => addDays(start, i)); }
function monthStart(date) { return `${date.slice(0, 7)}-01`; }

function loadState() {
  try {
    const raw = localStorage.getItem(KEY) || localStorage.getItem("my-tracker-v2");
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    const next = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      history: Array.isArray(parsed.history) ? parsed.history : [],
      reflections: parsed.reflections && typeof parsed.reflections === "object" ? parsed.reflections : {},
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) }
    };
    const migrated = next.tasks.map(DaymarkRecurrence.migrateTask);
    if (next.version !== 2 || migrated.some((task, i) => task !== next.tasks[i])) {
      next.version = 2;
      next.tasks = migrated;
      localStorage.setItem(KEY, JSON.stringify(next));
    }
    return next;
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function save() { localStorage.setItem(KEY, JSON.stringify(state)); }
function repeatLabel(x) { return x && typeof x === "object" ? DaymarkRecurrence.label(x) : ({ daily: "every day", weekly: "weekly", monthly: "monthly" })[x] || ""; }
function scheduleType(t) { return t.schedule?.type || (t.repeat === "daily" && Number(t.weeklyTarget) > 0 ? "weekly_quota" : t.repeat === "weekly" ? "weekdays" : t.repeat); }
function occurs(t, date, opts) { return DaymarkRecurrence.occurs(t, date, opts); }
function historyFor(taskId, date, type) { return state.history.find(h => h.taskId === taskId && h.date === date && h.type === type); }
function isDone(t, date) { return !!historyFor(t.id, date, "complete") || (t.repeat === "none" && t.date === date && t.completed); }
function isSkipped(t, date) { return !!historyFor(t.id, date, "skip"); }
function focusMinutesFor(taskId, date) {
  return state.history
    .filter(h => h.type === "focus" && (!taskId || h.taskId === taskId) && (!date || h.date === date))
    .reduce((sum, h) => sum + (Number(h.minutes) || 0), 0);
}
function tasksFor(date) {
  return state.tasks.filter(t => occurs(t, date)).map(t => ({ ...t, done: isDone(t, date), skipped: isSkipped(t, date) }));
}
function sortTasks(a, b) { return (a.time || "99:99").localeCompare(b.time || "99:99") || a.title.localeCompare(b.title); }
function hasNotificationSetup() { return "Notification" in window && Notification.permission === "granted"; }
function getDeviceId() { let x = localStorage.getItem("tracker-device-id"); if (!x) { x = uid(); localStorage.setItem("tracker-device-id", x); } return x; }
function b64ToUint8Array(s) { const p = "=".repeat((4 - s.length % 4) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")), o = new Uint8Array(r.length); for (let i = 0; i < r.length; i++) o[i] = r.charCodeAt(i); return o; }

function applyTheme() {
  const mode = state.settings.theme || "auto";
  const dark = mode === "dark" || (mode === "auto" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const meta = $("themeMeta");
  if (meta) meta.setAttribute("content", dark ? "#11101b" : "#5845df");
  const toggle = $("themeToggle");
  if (toggle) toggle.textContent = dark ? "☀" : "☾";
}
window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if ((state.settings.theme || "auto") === "auto") applyTheme();
});

function toast(msg, allowUndo = false) {
  const el = $("toast");
  el.innerHTML = "";
  const span = document.createElement("span");
  span.textContent = msg;
  el.appendChild(span);
  if (allowUndo && undoRecord) {
    const btn = document.createElement("button");
    btn.className = "toast-undo";
    btn.type = "button";
    btn.textContent = "Undo";
    btn.onclick = performUndo;
    el.appendChild(btn);
  }
  el.style.display = "flex";
  clearTimeout(window.__toast);
  window.__toast = setTimeout(() => { el.style.display = "none"; }, allowUndo ? 4500 : 2100);
}

function captureUndo(message) {
  undoRecord = {
    snapshot: JSON.stringify(state),
    selectedDate,
    message
  };
}

function performUndo() {
  if (!undoRecord) return;
  try {
    state = JSON.parse(undoRecord.snapshot);
    selectedDate = undoRecord.selectedDate;
    undoRecord = null;
    save();
    applyTheme();
    render();
    syncServer();
    toast("Undone");
  } catch {
    undoRecord = null;
  }
}

function setDone(t, date, done = true) {
  captureUndo(done ? "Completed" : "Unchecked");
  state.history = state.history.filter(h => !(h.taskId === t.id && h.date === date && ["complete", "skip"].includes(h.type)));
  if (done) state.history.push({ taskId: t.id, date, type: "complete", at: new Date().toISOString() });
  if (t.repeat === "none" && t.date === date) t.completed = done;
  save(); render(); syncServer();
  toast(done ? "Completed" : "Marked incomplete", true);
}

function skipTask(t, date) {
  captureUndo("Skipped today");
  state.history = state.history.filter(h => !(h.taskId === t.id && h.date === date && ["complete", "skip"].includes(h.type)));
  state.history.push({ taskId: t.id, date, type: "skip", at: new Date().toISOString() });
  if (t.repeat === "none" && t.date === date) t.completed = false;
  save(); render(); syncServer();
  toast("Skipped today", true);
}

function toggleFreezeDate(t, date) {
  const realTask = state.tasks.find(x => x.id === t.id);
  if (!realTask) return;
  const current = Array.isArray(realTask.frozenDates) ? [...realTask.frozenDates] : [];
  const idx = current.indexOf(date);
  if (idx >= 0) current.splice(idx, 1);
  else current.push(date);
  realTask.frozenDates = current;
  save(); render(); syncServer();
  toast(idx >= 0 ? "Freeze removed" : "Streak frozen for this day");
}

function deleteTask(t, skipUndo = false) {
  if (!skipUndo) captureUndo(`Deleted “${t.title}”`);
  state.tasks = state.tasks.filter(x => x.id !== t.id);
  state.history = state.history.filter(h => h.taskId !== t.id);
  save(); render(); syncServer();
  toast(`Deleted “${t.title}”`, !skipUndo);
}

function toggleSubtask(taskId, index) {
  const task = state.tasks.find(x => x.id === taskId);
  if (!task || !Array.isArray(task.subtasks) || !task.subtasks[index]) return;
  task.subtasks[index].done = !task.subtasks[index].done;
  save(); render(); syncServer();
}

function postponeTask(t, oldDate, newDate, newTime) {
  captureUndo("Task postponed");
  if (t.repeat === "none") {
    t.date = newDate;
    t.time = newTime;
    t.completed = false;
  } else {
    state.history = state.history.filter(h => !(h.taskId === t.id && h.date === oldDate && ["complete", "skip"].includes(h.type)));
    state.history.push({ taskId: t.id, date: oldDate, type: "skip", at: new Date().toISOString() });
    const alreadyOccurs = occurs(t, newDate);
    if (!alreadyOccurs) {
      state.tasks.push({
        id: uid(),
        title: t.title,
        date: newDate,
        time: newTime,
        tag: t.tag || "",
        notes: t.notes || "",
        repeat: "none",
        completed: false,
        createdAt: new Date().toISOString(),
        postponedFrom: t.id
      });
    } else if (newTime && newTime !== t.time) {
      state.tasks.push({
        id: uid(),
        title: `${t.title} (rescheduled)`,
        date: newDate,
        time: newTime,
        tag: t.tag || "",
        repeat: "none",
        completed: false,
        createdAt: new Date().toISOString(),
        postponedFrom: t.id
      });
    }
  }
  save(); render(); syncServer();
  toast("Task postponed", true);
}

function openEdit(t = null) {
  $("modalTitle").textContent = t ? "Edit task" : "Add task";
  $("editId").value = t?.id || "";
  $("title").value = t?.title || "";
  $("date").value = t?.date || selectedDate;
  $("time").value = t?.time || "";
  $("taskTag").value = t?.tag || "";
  $("taskNotes").value = t?.notes || "";
  draftSubtasks = Array.isArray(t?.subtasks) ? t.subtasks.map(s => ({ ...s })) : [];
  renderSubtaskEditor();
  const type = t ? scheduleType(t) : "none";
  $("repeat").value = type;
  $("intervalDays").value = t?.schedule?.intervalDays || 2;
  $("weeklyTarget").value = t?.schedule?.targetPerWeek || t?.weeklyTarget || "";
  $("monthDay").value = t?.schedule?.dayOfMonth || (t?.date ? parseDate(t.date).getDate() : "");
  document.querySelectorAll("#weekdayPicker input").forEach(input => {
    input.checked = !!t?.schedule?.weekdays?.includes(Number(input.value));
  });
  $("taskPaused").checked = !!t?.paused;
  $("pauseField").hidden = !t || type === "none";
  updateScheduleFields();
  $("taskDialog").showModal();
}

function renderSubtaskEditor() {
  const list = $("subtaskEditorList");
  list.innerHTML = "";
  draftSubtasks.forEach((st, idx) => {
    const row = document.createElement("div");
    row.className = "subtask-edit-item";
    const span = document.createElement("span");
    span.textContent = st.title;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "icon";
    del.setAttribute("aria-label", `Remove ${st.title}`);
    del.textContent = "×";
    del.onclick = () => { draftSubtasks.splice(idx, 1); renderSubtaskEditor(); };
    row.append(span, del);
    list.append(row);
  });
}

function openPostpone(t, date) {
  $("postponeId").value = t.id;
  $("postponeOldDate").value = date;
  $("postponeDate").value = addDays(date, 1);
  $("postponeTime").value = t.time || "";
  $("postponeDialog").showModal();
}

function closeActionMenu() {
  const menu = $("actionMenu");
  if (menu) menu.hidden = true;
}

function openActionMenu(anchorBtn, t, date) {
  const menu = $("actionMenu");
  const isRecurring = scheduleType(t) !== "none";
  menu.innerHTML = "";

  const items = [
    { label: "▶ Focus timer", fn: () => openFocusTimer(t, date) },
    { label: "↷ Postpone", fn: () => openPostpone(t, date) },
    ...(isRecurring ? [
      { label: "⏭ Skip today", fn: () => skipTask(t, date) },
      { label: DaymarkRecurrence.isFrozen(t, date) ? "🔥 Unfreeze today" : "❄ Freeze streak today", fn: () => toggleFreezeDate(t, date) }
    ] : []),
    { label: "✎ Edit task", fn: () => openEdit(t) },
    { label: "🗑 Delete task", danger: true, fn: () => deleteTask(t) }
  ];

  for (const item of items) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `menu-item${item.danger ? " danger" : ""}`;
    btn.textContent = item.label;
    btn.onclick = () => { closeActionMenu(); item.fn(); };
    menu.appendChild(btn);
  }

  menu.hidden = false;
  const rect = anchorBtn.getBoundingClientRect();
  const mw = menu.offsetWidth || 185;
  const mh = menu.offsetHeight || 180;
  const left = Math.max(8, Math.min(window.innerWidth - mw - 8, rect.right - mw));
  const top = rect.bottom + mh + 8 > window.innerHeight ? Math.max(8, rect.top - mh - 4) : rect.bottom + 4;
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

document.addEventListener("click", event => {
  const menu = $("actionMenu");
  if (menu && !menu.hidden && !event.target.closest("#actionMenu") && !event.target.closest(".menu-trigger")) {
    closeActionMenu();
  }
});

function renderTask(t, date, container) {
  const el = document.createElement("div");
  el.className = "task";
  const status = t.skipped ? "skipped" : t.done ? "done" : "";
  const statusSymbol = t.skipped ? "–" : t.done ? "✓" : "";
  const type = scheduleType(t);
  const recurringLabel = type !== "none" ? repeatLabel(t) : "";
  const quota = type === "weekly_quota" ? DaymarkRecurrence.weeklyQuotaProgress(t, date, isDone) : null;
  const focusMins = focusMinutesFor(t.id, date);

  const checkBtn = document.createElement("button");
  checkBtn.className = "check-wrap";
  checkBtn.type = "button";
  checkBtn.setAttribute("aria-label", t.done ? `Mark ${t.title} incomplete` : `Mark ${t.title} complete`);
  checkBtn.innerHTML = `<span class="check ${status}">${statusSymbol}</span>`;
  checkBtn.onclick = () => setDone(t, date, !t.done);

  const main = document.createElement("div");
  main.className = "task-main";

  const titleRow = document.createElement("div");
  titleRow.className = "task-title-row";
  const titleEl = document.createElement("span");
  titleEl.className = `task-title${t.done ? " done-text" : ""}`;
  titleEl.textContent = t.title;
  titleRow.appendChild(titleEl);

  if (t.tag) {
    const tagEl = document.createElement("span");
    tagEl.className = `tag-pill tag-${t.tag}`;
    tagEl.textContent = t.tag;
    titleRow.appendChild(tagEl);
  }
  if (quota) {
    const qEl = document.createElement("span");
    qEl.className = `quota-pill${quota.met ? " met" : ""}`;
    qEl.textContent = `${quota.done}/${quota.target} this week`;
    titleRow.appendChild(qEl);
  }
  main.appendChild(titleRow);

  const metaParts = [formatTime(t.time)];
  if (recurringLabel) metaParts.push(recurringLabel);
  if (t.skipped) metaParts.push("skipped today");
  if (focusMins > 0) metaParts.push(`🍅 ${focusMins}m`);
  const metaEl = document.createElement("div");
  metaEl.className = "meta";
  metaEl.textContent = metaParts.join(" · ");
  main.appendChild(metaEl);

  if (t.notes) {
    const noteEl = document.createElement("div");
    noteEl.className = "task-note";
    noteEl.textContent = t.notes;
    main.appendChild(noteEl);
  }

  if (Array.isArray(t.subtasks) && t.subtasks.length) {
    const subWrap = document.createElement("div");
    subWrap.className = "task-subtasks";
    t.subtasks.forEach((st, idx) => {
      const label = document.createElement("label");
      label.className = `subtask-row${st.done ? " done" : ""}`;
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !!st.done;
      cb.onchange = () => toggleSubtask(t.id, idx);
      const txt = document.createElement("span");
      txt.textContent = st.title;
      label.append(cb, txt);
      subWrap.appendChild(label);
    });
    main.appendChild(subWrap);
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  const focusBtn = document.createElement("button");
  focusBtn.className = "icon";
  focusBtn.type = "button";
  focusBtn.title = "Focus timer";
  focusBtn.setAttribute("aria-label", `Start focus timer for ${t.title}`);
  focusBtn.textContent = "▶";
  focusBtn.onclick = () => openFocusTimer(t, date);

  const menuBtn = document.createElement("button");
  menuBtn.className = "icon menu-trigger";
  menuBtn.type = "button";
  menuBtn.title = "More actions";
  menuBtn.setAttribute("aria-label", `More actions for ${t.title}`);
  menuBtn.textContent = "⋮";
  menuBtn.onclick = () => openActionMenu(menuBtn, t, date);

  actions.append(focusBtn, menuBtn);
  el.append(checkBtn, main, actions);
  container.appendChild(el);
}

function dayCompletionStatus(date) {
  const dayTasks = tasksFor(date);
  if (!dayTasks.length) return "none";
  const allCleared = dayTasks.every(t => t.done || t.skipped);
  return allCleared ? "done" : "pending";
}

function renderWeekStrip() {
  const strip = $("weekStrip");
  if (!strip) return;
  const start = weekStart(selectedDate);
  const dates = weekDates(start);
  const todayStr = today();
  const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  strip.innerHTML = "";
  dates.forEach((ds, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const status = dayCompletionStatus(ds);
    btn.className = `week-day${ds === selectedDate ? " selected" : ""}${ds === todayStr ? " today" : ""}`;
    btn.setAttribute("aria-label", formatLong(ds));
    btn.innerHTML = `<span class="wd-name">${dayNames[idx]}</span><span class="wd-num">${Number(ds.slice(8, 10))}</span><span class="wd-dot ${status}"></span>`;
    btn.onclick = () => { selectedDate = ds; render(); };
    strip.appendChild(btn);
  });
}

function renderYesterdayBanner() {
  const banner = $("yesterdayBanner");
  if (!banner) return;
  const todayStr = today();
  const yesterday = addDays(todayStr, -1);
  if (selectedDate !== todayStr || sessionStorage.getItem("dismiss-yesterday") === todayStr) {
    banner.hidden = true;
    return;
  }
  const pendingYesterday = state.tasks.filter(t => t.repeat === "none" && t.date === yesterday && !isDone(t, yesterday));
  if (!pendingYesterday.length) {
    banner.hidden = true;
    return;
  }
  $("yesterdayTitle").textContent = `${pendingYesterday.length} unfinished task${pendingYesterday.length === 1 ? "" : "s"} from yesterday`;
  $("yesterdaySub").textContent = pendingYesterday.slice(0, 2).map(t => t.title).join(", ") + (pendingYesterday.length > 2 ? "…" : "");
  banner.hidden = false;
}

function renderCalendar() {
  const d = parseDate(selectedDate);
  const first = new Date(d.getFullYear(), d.getMonth(), 1);
  const start = (first.getDay() + 6) % 7;
  const days = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  $("calendarTitle").textContent = new Intl.DateTimeFormat(undefined, { month: "long", year: "numeric" }).format(first);
  const grid = $("calendarGrid");
  grid.innerHTML = "";
  ["M", "T", "W", "T", "F", "S", "S"].forEach(x => {
    const e = document.createElement("div");
    e.className = "cal-head";
    e.textContent = x;
    grid.appendChild(e);
  });
  for (let i = 0; i < start; i++) {
    const e = document.createElement("div");
    e.className = "cal-empty";
    grid.appendChild(e);
  }
  for (let n = 1; n <= days; n++) {
    const ds = localDate(new Date(d.getFullYear(), d.getMonth(), n));
    const status = dayCompletionStatus(ds);
    const e = document.createElement("button");
    e.type = "button";
    e.className = `cal-day${ds === selectedDate ? " selected" : ""}${ds === today() ? " today" : ""}`;
    e.innerHTML = `<span>${n}</span>${status !== "none" ? `<i class="${status}"></i>` : ""}`;
    e.onclick = () => { selectedDate = ds; render(); };
    grid.appendChild(e);
  }
}

function renderHeatmap30(task) {
  const end = today();
  const start = addDays(end, -29);
  const dates = DaymarkRecurrence.datesBetween(start, end);
  const wrap = document.createElement("div");
  wrap.className = "heatmap-30";
  for (const d of dates) {
    const cell = document.createElement("span");
    const frozen = DaymarkRecurrence.isFrozen(task, d);
    const scheduled = occurs(task, d, { includePaused: true, includeFrozen: true });
    let cls = "hm-cell";
    if (frozen) cls += " frozen";
    else if (!scheduled || task.paused) cls += " off";
    else if (isDone(task, d)) cls += " complete";
    else cls += " missed"; // Skipped days also show as missed intentionally.
    cell.className = cls;
    cell.title = `${d}: ${frozen ? "frozen" : !scheduled ? "not scheduled" : isDone(task, d) ? "completed" : "missed"}`;
    wrap.appendChild(cell);
  }
  return wrap;
}

function renderDashboard() {
  const recurring = state.tasks.filter(t => scheduleType(t) !== "none").sort((a, b) => a.title.localeCompare(b.title));
  const dates = weekDates(weekStart(today()));
  const sessions = recurring.reduce((sum, task) => sum + DaymarkRecurrence.stats(task, dates[0], dates[6], isDone, today()).completed, 0);
  const activeStreaks = recurring.filter(task => !task.paused && DaymarkRecurrence.streaks(task, isDone, today()).current > 0).length;

  $("dashboardSummary").innerHTML = `<div class="dash-stat"><strong>${recurring.length}</strong><span>recurring habits</span></div><div class="dash-stat"><strong>${sessions}</strong><span>sessions this week</span></div><div class="dash-stat"><strong>${activeStreaks}</strong><span>active streaks</span></div>`;
  const list = $("taskProgress");
  list.innerHTML = "";
  if (!recurring.length) {
    list.innerHTML = '<div class="empty dashboard-empty">Your recurring habits will appear here. One-time tasks stay out of progress tracking.</div>';
    return;
  }

  for (const task of recurring) {
    const start = addDays(today(), -29);
    const result = DaymarkRecurrence.stats(task, start, today(), isDone, today());
    const streakInfo = DaymarkRecurrence.streaks(task, isDone, today());
    const streakText = `${streakInfo.current}${streakInfo.unit === "week" ? "w" : "x"} streak`;
    const quota = scheduleType(task) === "weekly_quota" ? DaymarkRecurrence.weeklyQuotaProgress(task, today(), isDone) : null;
    const periodText = `Last 30 days · ${result.completed}/${result.expected} · ${result.percentage}%${quota ? ` · This week ${quota.done}/${quota.target}` : ""}`;
    const ratio = result.expected ? result.completed / result.expected : 0;

    const card = document.createElement("article");
    card.className = "progress-card clickable-card";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `View analytics for ${task.title}`);
    const top = document.createElement("div");
    top.className = "progress-card-top";
    const name = document.createElement("strong");
    name.className = "progress-task-name";
    name.textContent = task.title;
    top.appendChild(name);
    if (task.paused) {
      const paused = document.createElement("span");
      paused.className = "paused-pill";
      paused.textContent = "Paused";
      top.appendChild(paused);
    }
    const streak = document.createElement("span");
    streak.className = "streak-pill";
    streak.textContent = streakText;
    const remove = document.createElement("button");
    remove.className = "icon progress-delete";
    remove.type = "button";
    remove.title = "Delete this recurring task and its history";
    remove.setAttribute("aria-label", `Delete ${task.title} and its history`);
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"></path></svg>';
    remove.onclick = () => deleteTask(task);
    top.append(streak, remove);

    const meta = document.createElement("div");
    meta.className = "progress-meta";
    meta.textContent = periodText;
    const heatmap = renderHeatmap30(task);
    const bar = document.createElement("div");
    bar.className = "progress-track";
    const fill = document.createElement("div");
    fill.className = "progress-fill";
    fill.style.width = `${Math.max(0, Math.min(100, ratio * 100))}%`;
    bar.append(fill);

    card.append(top, meta, heatmap, bar);
    card.onclick = event => { if (!event.target.closest("button")) openAnalytics(task); };
    card.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); openAnalytics(task); } };
    list.append(card);
  }
}

function analyticsRange() {
  const preset = $("analyticsPreset").value;
  const end = today();
  if (preset === "custom") return { start: $("analyticsStart").value || addDays(end, -29), end: $("analyticsEnd").value || end };
  if (preset === "month") return { start: monthStart(end), end };
  return { start: addDays(end, -(Number(preset || 30) - 1)), end };
}

function renderAnalytics(task) {
  const liveTask = state.tasks.find(t => t.id === task.id) || task;
  window.analyticsTask = liveTask;
  const range = analyticsRange();
  const result = DaymarkRecurrence.stats(liveTask, range.start, range.end, isDone, today());
  const streak = DaymarkRecurrence.streaks(liveTask, isDone, today());
  $("analyticsTitle").textContent = liveTask.title;
  $("analyticsSchedule").textContent = DaymarkRecurrence.label(liveTask) + (liveTask.paused ? " · Paused" : "");
  $("freezeTodayBtn").textContent = DaymarkRecurrence.isFrozen(liveTask, today()) ? "🔥 Unfreeze today" : "❄ Freeze today";
  $("pauseToggleBtn").textContent = liveTask.paused ? "▶ Resume habit" : "⏸ Pause habit";
  $("analyticsStats").innerHTML = `<div><strong>${result.completed}</strong><span>completed</span></div><div><strong>${result.expected}</strong><span>expected</span></div><div><strong>${result.missed}</strong><span>missed</span></div><div><strong>${result.percentage}%</strong><span>success</span></div><div><strong>${streak.current}${streak.unit === "week" ? "w" : "x"}</strong><span>current streak</span></div><div><strong>${streak.best}${streak.unit === "week" ? "w" : "x"}</strong><span>best streak</span></div>`;
  $("analyticsFill").style.width = `${Math.max(0, Math.min(100, result.percentage))}%`;
  $("analyticsNote").textContent = `${formatLong(range.start)} – ${formatLong(range.end)} · Future dates are not counted yet.`;

  const allWindowDates = DaymarkRecurrence.datesBetween(range.start, today() < range.end ? today() : range.end);
  const pills = allWindowDates
    .filter(date => occurs(liveTask, date, { includePaused: true, includeFrozen: true }))
    .map(date => {
      const frozen = DaymarkRecurrence.isFrozen(liveTask, date);
      const cls = frozen ? "frozen" : isDone(liveTask, date) ? "complete" : "missed";
      const label = `${date.slice(8, 10)} ${new Intl.DateTimeFormat(undefined, { month: "short" }).format(parseDate(date))}${frozen ? " ❄" : ""}`;
      return `<span class="occurrence ${cls}">${label}</span>`;
    });
  $("analyticsOccurrences").innerHTML = pills.length ? pills.join("") : '<div class="empty">No scheduled occurrences in this period.</div>';
}

function openAnalytics(task) {
  window.analyticsTask = task;
  $("analyticsPreset").value = "30";
  $("analyticsCustomRange").hidden = true;
  renderAnalytics(task);
  $("analyticsDialog").showModal();
}

function renderPastTasks() {
  const list = $("pastTasksList");
  const past = state.tasks
    .filter(task => task.repeat === "none" && task.date < today())
    .sort((a, b) => b.date.localeCompare(a.date) || sortTasks(a, b));
  list.innerHTML = "";
  if (!past.length) {
    list.innerHTML = '<div class="empty">No past one-time tasks.</div>';
    return;
  }
  for (const task of past) {
    const row = document.createElement("article");
    row.className = "past-task";
    const detail = document.createElement("div");
    detail.className = "past-task-detail";
    const title = document.createElement("strong");
    title.textContent = task.title;
    const date = document.createElement("span");
    const done = isDone(task, task.date);
    date.textContent = `${formatLong(task.date)} · ${done ? "Completed" : "Not completed"}`;
    detail.append(title, date);

    const acts = document.createElement("div");
    acts.className = "past-task-actions";
    if (!done) {
      const moveBtn = document.createElement("button");
      moveBtn.className = "btn small";
      moveBtn.type = "button";
      moveBtn.textContent = "To today";
      moveBtn.onclick = () => {
        postponeTask(task, task.date, today(), task.time || "");
        renderPastTasks();
      };
      acts.appendChild(moveBtn);
    }
    const remove = document.createElement("button");
    remove.className = "icon delete-task";
    remove.type = "button";
    remove.title = "Delete past task permanently";
    remove.setAttribute("aria-label", `Delete ${task.title} permanently`);
    remove.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3"></path></svg>';
    remove.onclick = () => { deleteTask(task); renderPastTasks(); };
    acts.appendChild(remove);
    row.append(detail, acts);
    list.append(row);
  }
}

function render() {
  const all = tasksFor(selectedDate).sort(sortTasks);
  const filtered = activeTagFilter === "all" ? all : all.filter(t => t.tag === activeTagFilter);
  const activeList = filtered.filter(t => !t.done);
  const completedList = filtered.filter(t => t.done);
  const doneCountAll = all.filter(t => t.done).length;
  const pct = all.length ? Math.round((doneCountAll / all.length) * 100) : 0;
  const focusToday = focusMinutesFor(null, selectedDate);

  $("today").textContent = formatLong(selectedDate);
  $("viewTitle").textContent = selectedDate === today() ? "Today's tasks" : selectedDate === addDays(today(), 1) ? "Tomorrow's tasks" : selectedDate === addDays(today(), -1) ? "Yesterday's tasks" : "Tasks for this day";
  $("progressText").textContent = `${doneCountAll} / ${all.length} completed`;
  $("progressPct").textContent = `${pct}%`;
  $("progress").style.width = `${pct}%`;
  const focusBadge = $("focusSummaryBadge");
  if (focusBadge) {
    focusBadge.hidden = focusToday <= 0;
    focusBadge.textContent = `🍅 ${focusToday}m`;
  }

  $("tasks").innerHTML = "";
  if (!activeList.length && !completedList.length) {
    $("tasks").innerHTML = `<div class="empty">${activeTagFilter === "all" ? "No tasks for this day. Add one above!" : `No ${activeTagFilter} tasks for this day.`}</div>`;
  } else if (!activeList.length && completedList.length) {
    $("tasks").innerHTML = '<div class="empty">All tasks for this view are completed. Nice work!</div>';
  }
  activeList.forEach(t => renderTask(t, selectedDate, $("tasks")));

  const compWrap = $("completedWrap");
  const compList = $("completedTasks");
  const compToggle = $("completedToggle");
  if (completedList.length) {
    compWrap.hidden = false;
    $("completedToggleLabel").textContent = `Completed (${completedList.length})`;
    compToggle.setAttribute("aria-expanded", String(completedExpanded));
    compList.hidden = !completedExpanded;
    compList.innerHTML = "";
    if (completedExpanded) completedList.forEach(t => renderTask(t, selectedDate, compList));
  } else {
    compWrap.hidden = true;
    compList.innerHTML = "";
  }

  renderWeekStrip();
  renderYesterdayBanner();

  const synced = state.settings.syncCode ? `Sync: ${state.settings.syncCode}` : hasNotificationSetup() ? "Notifications on" : "Local only";
  $("syncStatus").textContent = synced;
  $("notifyBtn").textContent = hasNotificationSetup() ? "Notifications enabled" : "Enable notifications";

  const calendarPanel = $("calendarPanel");
  const desktopWide = window.matchMedia?.("(min-width: 920px)").matches;
  if (calendarPanel && (desktopWide || !calendarPanel.hidden)) renderCalendar();
  renderDashboard();
  renderReviewIfNeeded();
}

function renderReviewIfNeeded() {
  const params = new URLSearchParams(location.search);
  const date = params.get("review") === "1" ? (params.get("date") || today()) : null;
  if (date) showReview(date);
}

function showReview(date = today()) {
  const all = tasksFor(date);
  const unfinished = all.filter(t => !t.done && !t.skipped);
  $("reviewDate").textContent = formatLong(date);
  $("reviewSummary").textContent = `${all.filter(t => t.done).length} completed · ${unfinished.length} need a decision`;
  $("reviewMoveAllBtn").hidden = unfinished.length < 2;
  $("reviewMoveAllBtn").onclick = () => {
    const tomorrow = addDays(date, 1);
    unfinished.forEach(t => postponeTask(t, date, tomorrow, t.time || ""));
    showReview(date);
  };
  $("reviewNote").value = state.reflections[date] || "";
  $("reviewNote").oninput = () => {
    state.reflections[date] = $("reviewNote").value;
    save();
  };

  const box = $("reviewTasks");
  box.innerHTML = "";
  if (!unfinished.length) {
    box.innerHTML = '<div class="empty">Everything is cleared for this day. Nice work.</div>';
    if (!$("reviewDialog").open) $("reviewDialog").showModal();
    return;
  }
  unfinished.sort(sortTasks).forEach(t => {
    const row = document.createElement("div");
    row.className = "review-item";
    const isRec = scheduleType(t) !== "none";
    row.innerHTML = `<div><strong>${esc(t.title)}</strong><small>${formatTime(t.time)}${isRec ? " · " + esc(repeatLabel(t)) : ""}</small></div><div class="review-actions"><button class="btn small complete" type="button">Done</button><button class="btn small postpone" type="button">Tomorrow</button><button class="btn small choose" type="button">Choose date</button>${isRec ? '<button class="btn small skip" type="button">Skip</button>' : ""}<button class="btn small danger delete" type="button">Delete</button></div>`;
    row.querySelector(".complete").onclick = () => { setDone(t, date, true); showReview(date); };
    row.querySelector(".postpone").onclick = () => { postponeTask(t, date, addDays(date, 1), t.time || ""); showReview(date); };
    row.querySelector(".choose").onclick = () => { openPostpone(t, date); };
    if (isRec) row.querySelector(".skip").onclick = () => { skipTask(t, date); showReview(date); };
    row.querySelector(".delete").onclick = () => { deleteTask(t); showReview(date); };
    box.appendChild(row);
  });
  if (!$("reviewDialog").open) $("reviewDialog").showModal();
}

function playFocusChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.62);
  } catch {}
}

function formatFocusClock(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${pad(m)}:${pad(s)}`;
}

function updateFocusUI() {
  const remaining = focusState.targetSec > 0 ? Math.max(0, focusState.targetSec - focusState.elapsedSec) : focusState.elapsedSec;
  $("focusClock").textContent = formatFocusClock(remaining);
  $("focusStartPause").textContent = focusState.running ? "Pause" : focusState.elapsedSec > 0 ? "Resume" : "Start";
}

function stopFocusInterval() {
  if (focusState.timerId) {
    clearInterval(focusState.timerId);
    focusState.timerId = null;
  }
  focusState.running = false;
}

function openFocusTimer(task, date) {
  stopFocusInterval();
  focusState = { task, date, targetSec: 25 * 60, elapsedSec: 0, running: false, timerId: null };
  $("focusTaskTitle").textContent = task.title;
  $("focusSubtitle").textContent = "Focus session · logs minutes to today";
  document.querySelectorAll("#focusPresets .filter-chip").forEach(btn => {
    btn.classList.toggle("active", Number(btn.dataset.mins) === 25);
  });
  updateFocusUI();
  $("focusDialog").showModal();
}

function logFocusSession(markDone = false) {
  stopFocusInterval();
  const mins = Math.max(1, Math.round(focusState.elapsedSec / 60) || Math.round(focusState.targetSec / 60) || 1);
  if (focusState.task) {
    state.history.push({
      taskId: focusState.task.id,
      date: focusState.date || selectedDate,
      type: "focus",
      minutes: mins,
      at: new Date().toISOString()
    });
    if (markDone) setDone(focusState.task, focusState.date || selectedDate, true);
    else { save(); render(); syncServer(); }
    toast(`Logged ${mins}m focus`);
  }
  $("focusDialog").close();
}

async function ensurePushSubscription() {
  if (!cfg.API_URL || !cfg.VAPID_PUBLIC_KEY) throw Error("Notifications are not configured on this build.");
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw Error("Push notifications are not supported here.");
  if (!("Notification" in window)) throw Error("Notifications are not supported here.");
  if (Notification.permission === "denied") throw Error("Notifications are blocked in browser settings.");
  if (Notification.permission !== "granted") {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") throw Error("Notification permission was not granted.");
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToUint8Array(cfg.VAPID_PUBLIC_KEY) });
  const payload = {
    deviceId: getDeviceId(),
    syncCode: state.settings.syncCode || "",
    subscription: sub.toJSON(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
    settings: state.settings,
    tasks: state.tasks,
    history: state.history
  };
  const r = await fetch(`${cfg.API_URL.replace(/\/$/, "")}/subscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!r.ok) throw Error(await r.text());
  localStorage.setItem("tracker-notifications-enabled", "1");
  return true;
}

async function enableNotifications() {
  try { await ensurePushSubscription(); render(); toast("Notifications enabled"); }
  catch (e) { toast(e.message || "Notification setup failed"); }
}

async function syncServer(explicit = false) {
  const pushOn = localStorage.getItem("tracker-notifications-enabled") === "1";
  const hasCode = (state.settings.syncCode || "").length >= 6;
  if (!cfg.API_URL || (!pushOn && !hasCode && !explicit)) return false;
  try {
    const r = await fetch(`${cfg.API_URL.replace(/\/$/, "")}/sync`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        deviceId: getDeviceId(),
        syncCode: state.settings.syncCode || "",
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata",
        settings: state.settings,
        tasks: state.tasks,
        history: state.history
      })
    });
    if (!r.ok) throw Error();
    $("syncStatus").textContent = state.settings.syncCode ? `Synced (${state.settings.syncCode})` : "Synced";
    return true;
  } catch {
    $("syncStatus").textContent = "Offline · local copy";
    return false;
  }
}

async function pullFromCloud(code) {
  if (!cfg.API_URL) return toast("Worker URL not configured");
  const clean = String(code || "").trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (clean.length < 6) return toast("Enter a sync code (at least 6 chars)");
  try {
    const r = await fetch(`${cfg.API_URL.replace(/\/$/, "")}/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ syncCode: clean, deviceId: getDeviceId() })
    });
    if (!r.ok) {
      const err = await r.json().catch(() => ({}));
      throw Error(err.error || `Pull failed (${r.status})`);
    }
    const data = await r.json();
    if (!data?.state) throw Error("No cloud state returned");
    captureUndo("Pulled cloud state");
    state.tasks = (Array.isArray(data.state.tasks) ? data.state.tasks : []).map(DaymarkRecurrence.migrateTask);
    state.history = Array.isArray(data.state.history) ? data.state.history : [];
    state.settings = { ...state.settings, ...(data.state.settings || {}), syncCode: clean };
    save(); applyTheme(); render();
    toast("Pulled latest state from cloud", true);
  } catch (e) {
    toast(e.message || "Cloud pull failed (deploy Worker first if /pull is new)");
  }
}

function openSettings() {
  $("themeSelect").value = state.settings.theme || "auto";
  $("morningEnabled").checked = state.settings.morningEnabled !== false;
  $("nightEnabled").checked = state.settings.nightEnabled !== false;
  $("taskRemindersEnabled").checked = !!state.settings.taskReminders;
  $("morningTime").value = state.settings.morning || "06:00";
  $("nightTime").value = state.settings.night || "22:00";
  $("syncCodeInput").value = state.settings.syncCode || "";
  $("settingsDialog").showModal();
}

function updateScheduleFields() {
  const type = $("repeat").value;
  $("intervalField").hidden = type !== "interval";
  $("weekdayField").hidden = type !== "weekdays";
  $("weeklyGoalField").hidden = type !== "weekly_quota";
  $("monthlyField").hidden = type !== "monthly";
  $("pauseField").hidden = !$("editId").value || type === "none";
  const start = $("date").value || today();
  const preview = {
    none: "One-time task",
    daily: "Runs every day",
    interval: `Runs every ${Math.max(1, Number($("intervalDays").value) || 2)} days starting ${start}`,
    weekdays: "Runs on the selected weekdays",
    weekly_quota: `${Math.max(1, Number($("weeklyTarget").value) || 1)} sessions per week`,
    monthly: `Runs monthly on day ${$("monthDay").value || parseDate(start).getDate()}`
  }[type];
  $("schedulePreview").textContent = preview || "";
}

function clearReviewUrl() {
  if (reviewOpenedFromNotification || new URLSearchParams(location.search).get("review") === "1") {
    const u = new URL(location.href);
    u.searchParams.delete("review");
    u.searchParams.delete("date");
    history.replaceState({}, "", u.href);
    reviewOpenedFromNotification = false;
  }
}

$("addBtn").onclick = () => openEdit();
$("notifyBtn").onclick = () => enableNotifications();
$("reviewOpenBtn").onclick = () => showReview(selectedDate);
$("settingsBtn").onclick = () => openSettings();
$("closeSettings").onclick = () => $("settingsDialog").close();
$("themeToggle").onclick = () => {
  const currDark = document.documentElement.dataset.theme === "dark";
  state.settings.theme = currDark ? "light" : "dark";
  save(); applyTheme();
};
$("todayBtn").onclick = () => { selectedDate = today(); render(); };
$("prevWeek").onclick = () => { selectedDate = addDays(selectedDate, -7); render(); };
$("nextWeek").onclick = () => { selectedDate = addDays(selectedDate, 7); render(); };
$("pastTasksBtn").onclick = () => { renderPastTasks(); $("pastTasksDialog").showModal(); };
$("closePastTasks").onclick = () => $("pastTasksDialog").close();
$("completedToggle").onclick = () => { completedExpanded = !completedExpanded; render(); };

$("yesterdayReviewBtn").onclick = () => showReview(addDays(today(), -1));
$("yesterdayMoveBtn").onclick = () => {
  const todayStr = today();
  const yesterday = addDays(todayStr, -1);
  const pending = state.tasks.filter(t => t.repeat === "none" && t.date === yesterday && !isDone(t, yesterday));
  if (!pending.length) return;
  captureUndo("Moved yesterday's tasks");
  pending.forEach(t => { t.date = todayStr; t.completed = false; });
  save(); render(); syncServer();
  toast(`Moved ${pending.length} task${pending.length === 1 ? "" : "s"} to today`, true);
};
$("yesterdayDismissBtn").onclick = () => {
  sessionStorage.setItem("dismiss-yesterday", today());
  $("yesterdayBanner").hidden = true;
};

$("quickAddForm").onsubmit = e => {
  e.preventDefault();
  const title = $("quickAddInput").value.trim();
  if (!title) return;
  const tag = $("quickAddTag").value || "";
  state.tasks.push({
    id: uid(),
    title,
    date: selectedDate,
    time: "",
    tag,
    repeat: "none",
    schedule: null,
    completed: false,
    createdAt: new Date().toISOString()
  });
  $("quickAddInput").value = "";
  save(); render(); syncServer();
  toast("Task added");
};

$("tagFilters").onclick = e => {
  const btn = e.target.closest("[data-tag]");
  if (!btn) return;
  activeTagFilter = btn.dataset.tag;
  document.querySelectorAll("#tagFilters .filter-chip").forEach(el => {
    el.classList.toggle("active", el.dataset.tag === activeTagFilter);
  });
  render();
};

const calendarToggle = $("calendarToggle");
if (calendarToggle) {
  calendarToggle.onclick = () => {
    const panel = $("calendarPanel");
    if (!panel) return;
    const open = panel.hidden;
    panel.hidden = !open;
    calendarToggle.setAttribute("aria-expanded", String(open));
    if (open) renderCalendar();
  };
}
$("prevMonth").onclick = () => { const d = parseDate(selectedDate); d.setMonth(d.getMonth() - 1); selectedDate = localDate(new Date(d.getFullYear(), d.getMonth(), 1)); render(); };
$("nextMonth").onclick = () => { const d = parseDate(selectedDate); d.setMonth(d.getMonth() + 1); selectedDate = localDate(new Date(d.getFullYear(), d.getMonth(), 1)); render(); };
$("closeReview").onclick = () => $("reviewDialog").close();
$("reviewDialog").addEventListener("close", clearReviewUrl);
$("closeAnalytics").onclick = () => $("analyticsDialog").close();
$("freezeTodayBtn").onclick = () => {
  if (!window.analyticsTask) return;
  toggleFreezeDate(window.analyticsTask, today());
  renderAnalytics(window.analyticsTask);
};
$("pauseToggleBtn").onclick = () => {
  if (!window.analyticsTask) return;
  const t = state.tasks.find(x => x.id === window.analyticsTask.id);
  if (!t) return;
  t.paused = !t.paused;
  save(); render(); syncServer(); renderAnalytics(t);
  toast(t.paused ? "Habit paused" : "Habit resumed");
};

$("cancelBtn").onclick = () => $("taskDialog").close();
$("postponeCancel").onclick = () => $("postponeDialog").close();

$("addSubtaskBtn").onclick = () => {
  const val = $("newSubtaskInput").value.trim();
  if (!val) return;
  draftSubtasks.push({ id: uid(), title: val, done: false });
  $("newSubtaskInput").value = "";
  renderSubtaskEditor();
};
$("newSubtaskInput").addEventListener("keydown", e => {
  if (e.key === "Enter") { e.preventDefault(); $("addSubtaskBtn").click(); }
});

$("repeat").onchange = updateScheduleFields;
["intervalDays", "weeklyTarget", "monthDay", "date"].forEach(id => $(id).addEventListener("input", updateScheduleFields));

$("taskForm").onsubmit = e => {
  e.preventDefault();
  const id = $("editId").value;
  const type = $("repeat").value;
  const date = $("date").value;
  const schedule = type === "none" ? null
    : type === "interval" ? { type, intervalDays: Math.max(1, Math.min(365, Number($("intervalDays").value) || 2)) }
    : type === "weekdays" ? { type, weekdays: [...document.querySelectorAll("#weekdayPicker input:checked")].map(x => Number(x.value)) }
    : type === "weekly_quota" ? { type, targetPerWeek: Math.max(1, Math.min(7, Number($("weeklyTarget").value) || 1)) }
    : type === "monthly" ? { type, dayOfMonth: Math.max(1, Math.min(31, Number($("monthDay").value) || parseDate(date).getDate())) }
    : { type };
  if (type === "weekdays" && !schedule.weekdays.length) return toast("Choose at least one weekday");
  const d = {
    title: $("title").value.trim(),
    date,
    time: $("time").value,
    tag: $("taskTag").value || "",
    notes: $("taskNotes").value.trim(),
    subtasks: draftSubtasks.map(s => ({ ...s })),
    paused: type !== "none" ? $("taskPaused").checked : false,
    repeat: type === "none" ? "none" : type,
    schedule
  };
  if (!d.title || !date) return;
  if (id) Object.assign(state.tasks.find(t => t.id === id), d);
  else state.tasks.push({ id: uid(), ...d, completed: false, createdAt: new Date().toISOString() });
  save(); $("taskDialog").close(); selectedDate = d.date; render(); syncServer();
  toast(id ? "Task updated" : "Task added");
};

$("postponeForm").onsubmit = e => {
  e.preventDefault();
  const id = $("postponeId").value, old = $("postponeOldDate").value, t = state.tasks.find(x => x.id === id);
  if (!t) return;
  postponeTask(t, old, $("postponeDate").value, $("postponeTime").value);
  $("postponeDialog").close();
  if (new URLSearchParams(location.search).get("review") === "1") showReview(old);
};

$("analyticsPreset").onchange = () => {
  $("analyticsCustomRange").hidden = $("analyticsPreset").value !== "custom";
  if (window.analyticsTask) renderAnalytics(window.analyticsTask);
};
["analyticsStart", "analyticsEnd"].forEach(id => $(id).addEventListener("change", () => { if (window.analyticsTask) renderAnalytics(window.analyticsTask); }));

$("closeFocus").onclick = () => { stopFocusInterval(); $("focusDialog").close(); };
$("focusDialog").addEventListener("close", stopFocusInterval);
$("focusPresets").onclick = e => {
  const btn = e.target.closest("[data-mins]");
  if (!btn) return;
  stopFocusInterval();
  const mins = Number(btn.dataset.mins);
  focusState.targetSec = mins * 60;
  focusState.elapsedSec = 0;
  document.querySelectorAll("#focusPresets .filter-chip").forEach(el => el.classList.toggle("active", el === btn));
  updateFocusUI();
};
$("focusStartPause").onclick = () => {
  if (focusState.running) {
    stopFocusInterval();
    updateFocusUI();
    return;
  }
  focusState.running = true;
  focusState.timerId = setInterval(() => {
    focusState.elapsedSec++;
    if (focusState.targetSec > 0 && focusState.elapsedSec >= focusState.targetSec) {
      playFocusChime();
      logFocusSession(false);
      return;
    }
    updateFocusUI();
  }, 1000);
  updateFocusUI();
};
$("focusReset").onclick = () => { stopFocusInterval(); focusState.elapsedSec = 0; updateFocusUI(); };
$("focusLogComplete").onclick = () => logFocusSession(true);

$("genSyncCodeBtn").onclick = () => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "DAY-";
  for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
  $("syncCodeInput").value = out;
};

$("saveSettingsBtn").onclick = async () => {
  state.settings.theme = $("themeSelect").value || "auto";
  state.settings.morningEnabled = $("morningEnabled").checked;
  state.settings.nightEnabled = $("nightEnabled").checked;
  state.settings.taskReminders = $("taskRemindersEnabled").checked;
  state.settings.morning = $("morningTime").value || "06:00";
  state.settings.night = $("nightTime").value || "22:00";
  state.settings.syncCode = $("syncCodeInput").value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  save(); applyTheme(); render();
  await syncServer(true);
  $("settingsDialog").close();
  toast("Settings saved");
};

$("pushSyncBtn").onclick = async () => {
  state.settings.syncCode = $("syncCodeInput").value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
  if (state.settings.syncCode.length < 6) return toast("Generate or enter a 6+ char sync code first");
  save();
  const ok = await syncServer(true);
  toast(ok ? `Pushed to ${state.settings.syncCode}` : "Sync failed (offline)");
};
$("pullSyncBtn").onclick = () => pullFromCloud($("syncCodeInput").value);

$("exportBackupBtn").onclick = () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `daymark-backup-${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  toast("Backup downloaded");
};

$("importBackupBtn").onclick = () => $("importFileInput").click();
$("importFileInput").onchange = async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!Array.isArray(parsed.tasks) || !Array.isArray(parsed.history)) throw Error("Invalid backup file");
    captureUndo("Imported backup");
    state = {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      tasks: parsed.tasks.map(DaymarkRecurrence.migrateTask),
      history: parsed.history,
      reflections: parsed.reflections && typeof parsed.reflections === "object" ? parsed.reflections : {},
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) }
    };
    save(); applyTheme(); render(); syncServer();
    $("settingsDialog").close();
    toast("Backup restored", true);
  } catch (err) {
    toast(err.message || "Could not import backup");
  } finally {
    e.target.value = "";
  }
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("./service-worker.js").catch(console.error);
if (hasNotificationSetup() && localStorage.getItem("tracker-notifications-enabled") === "1") syncServer();
if (initialParams.get("add") === "1") setTimeout(() => openEdit(), 50);

applyTheme();
render();
