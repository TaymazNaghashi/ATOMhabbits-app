/* ATOM hub - every app holds all three documents (tasks, habits, events), each synced to its own
 * private repo with its own Syncer, so the calendar can show tasks and habits, and the to-do list
 * can show today's habits, without copying a single record: a completion is written straight into
 * the document the item lives in.
 *
 * One GitHub token can cover all three repos. Whichever app it's pasted into, it's offered to the
 * other two as well (each home-screen app on an iPhone keeps its own storage, so the token is stored
 * once per app; in a browser they share it).
 * Built into each app by web/tools/publish.py. */
(function () {
  "use strict";
  const { $, esc, icon, openSheet, closeSheet, toast, dkey, today } = Kit;

  const DEMO = /[?&]demo\b/.test(location.search);
  const REPOS = { todo: "TaymazNaghashi/ATOMtodolist", habits: "TaymazNaghashi/ATOMhabbits", cal: "TaymazNaghashi/ATOMcalender" };
  const NAMES = { todo: "To-do", habits: "Habits", cal: "Calendar" };
  const DEVICE = /iPhone|iPad|Android/.test(navigator.userAgent) ? "phone" : "browser";

  const listeners = [];
  const status = { todo: { state: "idle", text: "" }, habits: { state: "idle", text: "" }, cal: { state: "idle", text: "" } };
  let home = "todo";

  function changed(app) {
    if (app === "todo") rollRepeats();
    if (app === "habits") habitsChanged();
    listeners.forEach((f) => f(app));
  }
  function statusChanged(app, s) { status[app] = s; listeners.forEach((f) => f(app, true)); }

  // todos.json merges field by field, projects / saved filters per id, and forgets month-old
  // tombstones - atom_todos.py opens it with the same options (atom_sync.DocStore fields=True)
  const todo = new DocSync.Syncer({
    storageKey: DEMO ? "todo-demo" : "todo", file: "todos.json", collection: "tasks", settings: {}, device: DEVICE,
    fields: true, keyed: ["projects", "filters"], pruneDays: 30,
    onChange: () => changed("todo"), onStatus: (s) => statusChanged("todo", s),
  });
  const cal = new DocSync.Syncer({
    storageKey: DEMO ? "cal-demo" : "cal", file: "calendar.json", collection: "events", settings: {}, device: DEVICE,
    onChange: () => changed("cal"), onStatus: (s) => statusChanged("cal", s),
  });
  const habits = new HabitSync.Syncer({
    storageKey: DEMO ? "hk-demo" : "hk", device: DEVICE,
    onChange: () => changed("habits"), onStatus: (s) => statusChanged("habits", s),
  });
  const syncers = { todo, habits, cal };

  /* a repo with no token of its own borrows this app's one (same owner, the known repo name) */
  function lend() {
    if (DEMO) return;
    const mine = syncers[home].config;
    if (!mine.token) return;
    for (const [id, s] of Object.entries(syncers)) {
      if (id === home) continue;
      const c = s.config;
      if (!c.token || (c.borrowed && c.token !== mine.token)) s.config = { repo: c.repo || REPOS[id], token: mine.token, borrowed: true };
    }
  }

  /* an older ATOM (or another app) ticked a repeating task off like any other; here it moves on to its
     next date, its subtasks open again and its reminders re-arm. (atom_todos.py now does this itself.) */
  let rolling = false;
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const kidsOf = (id) => todo.items.filter((x) => x.parent === id);
  const rearm = (rs) => (rs || []).filter((r) => r && r.offsetMin != null).map((r) => ({ offsetMin: r.offsetMin }));
  /* the task after a repeating round is done: next date, open, offset reminders armed again */
  function nextRound(t, doneDay, tk) {
    const next = Object.assign(clone(t), { done: false, doneAt: 0, lastDone: doneDay, repeat: Model.anchorRepeat(t.repeat, t.due),
                                           due: Model.nextAfterCompletion(t, doneDay > tk ? tk : doneDay) });
    if (Array.isArray(t.reminders)) next.reminders = rearm(t.reminders);
    if (t.partial) next.progress = 0;                  // a partial task starts its next round empty
    return next;
  }
  function rollRepeats() {
    if (rolling) return;
    const tk = dkey(today());
    const due = todo.items.filter((t) => t.repeat && t.done);
    if (!due.length) return;
    rolling = true;
    try {
      for (const t of due) {
        todo.put(nextRound(t, t.doneAt ? dkey(new Date(t.doneAt)) : tk, tk), "Repeat");
        for (const k of kidsOf(t.id)) if (k.done) todo.put(Object.assign(clone(k), { done: false, doneAt: 0 }), "Repeat");
      }
    } finally { rolling = false; }
  }

  function syncAll() {
    lend();
    return Promise.all(Object.values(syncers).map((s) => s.sync()));
  }
  let pollTimer = null;
  function poll(ms = 15000) {
    clearInterval(pollTimer);
    const run = () => { if (document.visibilityState === "visible") syncAll(); };
    pollTimer = setInterval(run, ms);
    document.addEventListener("visibilitychange", run);
    addEventListener("online", run);
    addEventListener("focus", run);
  }

  // ---- reads ------------------------------------------------------------------------------------
  const tasks = () => todo.items;
  const events = () => cal.items;
  const habitList = () => Object.values(habits.doc.habits).filter((h) => h && !h.deleted && !h.archived)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt || 0) - (b.createdAt || 0));
  const weekStart = () => (habits.doc.settings.weekStart === 0 ? 0 : 1);
  const projects = () => (todo.doc.settings.projects || []).filter((p) => !p.deleted);
  const layers = () => {
    const custom = cal.doc.settings.layers;
    return Array.isArray(custom) && custom.length ? custom : Model.LAYERS;
  };

  // ---- task history: every task / project write goes through batch(), so any of it can be undone ----
  /* an entry: {label, tasks: {id: [before, after]}, settings: {key: [before, after]}}; before/after are
     copies (null = didn't exist / deleted). The last 50 are kept on this device (todo.history). */
  const HKEY = (DEMO ? "todo-demo" : "todo") + ".history", HMAX = 50;
  let hist = { undo: [], redo: [] }, open = null;
  try { const h = JSON.parse(localStorage.getItem(HKEY) || "null"); if (h && Array.isArray(h.undo)) hist = { undo: h.undo, redo: h.redo || [] }; } catch (e) { /* */ }
  const saveHist = () => { try { localStorage.setItem(HKEY, JSON.stringify(hist)); } catch (e) { hist.undo.splice(0, Math.ceil(hist.undo.length / 2)); } };
  const live = (id) => { const x = todo.doc.tasks[id]; return x && !x.deleted ? clone(x) : null; };
  function remember(id) { if (open && !(id in open.tasks)) open.tasks[id] = [live(id), null]; }
  /* run fn as one undoable step; nested calls join the outer one. Returns fn's result, with undo() added
     when it's an object (the toasts call it). */
  function batch(label, fn) {
    if (open) return fn();
    open = { label, tasks: {}, settings: {} };
    let out, pushed = null;
    try { out = fn(); } finally {
      const e = open; open = null;
      for (const id of Object.keys(e.tasks)) e.tasks[id][1] = live(id);
      for (const k of Object.keys(e.settings)) e.settings[k][1] = clone(todo.doc.settings[k] ?? null);
      const changedAny = Object.values(e.tasks).some(([a, b]) => JSON.stringify(a) !== JSON.stringify(b)) || Object.keys(e.settings).length;
      if (changedAny) { hist.undo.push(e); if (hist.undo.length > HMAX) hist.undo.shift(); hist.redo = []; saveHist(); pushed = e; }
    }
    // a toast's Undo undoes this step only (and only while it's still the last one)
    if (out && typeof out === "object") out.undo = () => { if (pushed && hist.undo[hist.undo.length - 1] === pushed) undo(); };
    return out;
  }
  function apply(e, side) {               // side 0 = before (undo), 1 = after (redo)
    open = null;
    for (const [id, pair] of Object.entries(e.tasks)) {
      const want = pair[side];
      if (want) { const t = clone(want); t.priority = (t.prio || 4) === 1; todo.put(t, side ? "Redo" : "Undo"); }
      else if (todo.get(id)) todo.remove(id, side ? "Redo" : "Undo");
    }
    for (const [k, pair] of Object.entries(e.settings)) todo.setSetting(k, restoreKeyed(k, clone(pair[side])), side ? "Redo" : "Undo");
  }
  /* projects / filters merge per id by updatedAt: a restored record must be newer than what's there
     now (or the tombstone it replaces wins again on the next sync), and one that shouldn't exist gets
     a tombstone */
  function restoreKeyed(key, want) {
    if (key !== "projects" && key !== "filters") return want;
    const cur = new Map((todo.doc.settings[key] || []).filter(Boolean).map((x) => [x.id, x]));
    const out = (want || []).filter(Boolean).map((x) => {
      const c = cur.get(x.id);
      return c && JSON.stringify(c) === JSON.stringify(x) ? x : Object.assign({}, x, { updatedAt: DocSync.stampAfter(c && c.updatedAt) });
    });
    const keep = new Set(out.map((x) => x.id));
    for (const [id, c] of cur) if (!keep.has(id) && !c.deleted) out.push({ id, deleted: true, updatedAt: DocSync.stampAfter(c.updatedAt) });
    return out;
  }
  /* undo / redo the last step; returns its label (or "" when there's nothing) */
  function undo() { const e = hist.undo.pop(); if (!e) return ""; apply(e, 0); hist.redo.push(e); saveHist(); listeners.forEach((f) => f("todo")); return e.label; }
  function redo() { const e = hist.redo.pop(); if (!e) return ""; apply(e, 1); hist.undo.push(e); saveHist(); listeners.forEach((f) => f("todo")); return e.label; }
  const canUndo = () => hist.undo.length > 0, canRedo = () => hist.redo.length > 0;

  // ---- writes (always into the document the item belongs to) -----------------------------------
  /* one task write. Pass an edited copy (not the stored object) so only the changed fields are stamped */
  function writeTask(t, message) {
    remember(t.id);
    t.priority = (t.prio || 4) === 1;              // ATOM reads the old flag
    if (t.repeat) t.repeat = Model.anchorRepeat(t.repeat, t.due);
    todo.put(t, message || `Edit ${String(t.title).slice(0, 40)}`);
  }
  /* save a task; a parent's subtasks follow it into its project / section */
  function putTask(t, message) {
    return batch(message || `Edit ${String(t.title).slice(0, 40)}`, () => {
      writeTask(t, message);
      if (!t.parent) {
        for (const k of kidsOf(t.id)) {
          if ((k.project || "") !== (t.project || "") || (k.section || "") !== (t.section || "")) {
            writeTask(Object.assign(clone(k), { project: t.project || "", section: t.section || "" }), `Move ${String(k.title).slice(0, 40)}`);
          }
        }
      }
      return {};
    });
  }
  /* complete or reopen a task; repeating ones move on instead (and their subtasks open again).
     Returns {undo(), next?} - the undo covers the task and every subtask it touched. */
  function completeTask(id, done = true) {
    const stored = todo.get(id);
    if (!stored) return null;
    return batch(`${done ? "Complete" : "Reopen"} ${String(stored.title).slice(0, 40)}`, () => {
      const t = clone(stored);
      const tk = dkey(today());
      const linked = done && !bridging ? linkedHabit(id) : null;     // To-do <-> Habits: ticking either ticks both
      if (linked) bridge(() => { const info = Model.habitInfo(linked); if (Model.value(habits.doc, linked, hk()) < info.target) setHabit(linked, hk(), info.target); });
      if (done && t.repeat) {
        const next = nextRound(t, tk, tk);
        writeTask(next, `Complete ${t.title.slice(0, 40)}`);
        for (const k of kidsOf(id)) if (k.done) writeTask(Object.assign(clone(k), { done: false, doneAt: 0 }), `Reset ${k.title.slice(0, 40)}`);
        return { next: next.due };
      }
      writeTask(Object.assign(t, { done, doneAt: done ? Date.now() : 0 }, done && t.partial ? { progress: 100 } : {}), `${done ? "Complete" : "Reopen"} ${t.title.slice(0, 40)}`);
      // finishing a parent finishes its open subtasks too
      if (done) for (const k of kidsOf(id)) if (!k.done) writeTask(Object.assign(clone(k), { done: true, doneAt: Date.now() }), `Complete ${k.title.slice(0, 40)}`);
      return {};
    });
  }
  /* delete a task with its subtasks (one undo brings all of them back) */
  function removeTask(id) {
    const t = todo.get(id);
    if (!t) return null;
    return batch(`Delete ${String(t.title).slice(0, 40)}`, () => {
      const gone = [t];
      for (let i = 0; i < gone.length && i < 500; i++) gone.push(...kidsOf(gone[i].id).filter((k) => !gone.includes(k)));
      for (const x of gone) { remember(x.id); todo.remove(x.id, `Delete ${String(x.title).slice(0, 40)}`); }
      return { count: gone.length };
    });
  }
  /* a to-do setting (projects, filters, sort...) as one undoable step */
  function setTodoSetting(key, value, label = "Settings") {
    return batch(label, () => {
      if (open && !(key in open.settings)) open.settings[key] = [clone(todo.doc.settings[key] ?? null), null];
      todo.setSetting(key, value, label);
      return {};
    });
  }
  /* projects (and saved filters) merge per id, so edits stamp the one record and deletes leave a tombstone */
  function saveKeyed(key, rec, label) {
    const list = (todo.doc.settings[key] || []).filter((x) => x && x.id !== rec.id);
    const prev = (todo.doc.settings[key] || []).find((x) => x && x.id === rec.id);
    rec.updatedAt = DocSync.stampAfter(prev && prev.updatedAt);
    return setTodoSetting(key, [...list, rec], label);
  }
  const saveProject = (p) => saveKeyed("projects", p, `Project ${p.name}`);
  const deleteKeyed = (key, id, label) => {
    const prev = (todo.doc.settings[key] || []).find((x) => x && x.id === id);
    return saveKeyed(key, { id, deleted: true, updatedAt: prev && prev.updatedAt }, label);
  };
  /* delete a project: its tasks go to the Inbox, in the same undo step */
  function deleteProject(id) {
    return batch("Delete project", () => {
      for (const t of todo.items.filter((x) => x.project === id)) writeTask(Object.assign(clone(t), { project: "", section: "" }), "Move to Inbox");
      deleteKeyed("projects", id, "Delete project");
      return {};
    });
  }
  const filters = () => (todo.doc.settings.filters || []).filter((f) => f && !f.deleted);
  const saveFilter = (f) => saveKeyed("filters", f, `Filter ${f.name}`);
  const deleteFilter = (id) => deleteKeyed("filters", id, "Delete filter");
  /* the habits' today: Model.todayDate honours the night-owl cutoff (settings.dayCutoffHour) in Habits */
  const hk = () => Model.dkey(Model.todayDate());
  const dayRow = (k, v, note, prev) => {
    const row = [Math.max(0, Math.round(v * 1000) / 1000), HabitSync.stampAfter(prev && prev[1])];
    if (note) row.push(note);
    return row;
  };
  /* log a value (and optionally a note) for a habit on a day. A day after today is refused - the calendar
     and the quick sheets can show future days, but a future log would corrupt quotas and streaks. */
  function setHabit(h, k, v, note) {
    if (!h || k > hk()) return { undo() {}, refused: true, value: 0, done: false };
    const prev = ((habits.doc.days[h.id] || {})[k]) || null;
    const keepNote = note === undefined ? (prev && prev[2]) || "" : note;
    habits.change((doc) => {
      doc.days[h.id] = doc.days[h.id] || {};
      doc.days[h.id][k] = dayRow(k, v, keepNote, doc.days[h.id][k]);
    }, `${v > 0 ? "Log" : "Clear"} ${h.name} ${k}`);
    const info = Model.habitInfo(h);
    if (h.linkedTaskId && !bridging && info.type !== "quit" && k === hk() && v >= info.target && !(prev && +prev[0] >= info.target)) {
      const t = todo.get(h.linkedTaskId);
      if (t && !t.done && (!t.due || t.due <= dkey(today()))) bridge(() => completeTask(t.id, true));
    }
    return { undo: () => habits.change((doc) => {
      doc.days[h.id] = doc.days[h.id] || {};
      const cur = doc.days[h.id][k];
      doc.days[h.id][k] = prev ? dayRow(k, +prev[0] || 0, prev[2] || "", cur) : dayRow(k, 0, "", cur);
    }, "Undo") };
  }
  function noteHabit(h, k, note) {
    if (!h || k > hk()) return null;
    return setHabit(h, k, Model.value(habits.doc, h, k), String(note || "").slice(0, 500));
  }
  /* one tap on a habit: check toggles; count steps up (wrapping to 0 when full); timer logs its goal;
     a quit habit logs one slip */
  function tapHabit(h, k) {
    const info = Model.habitInfo(h), v = Model.value(habits.doc, h, k);
    let next;
    if (info.type === "quit") next = v + 1;
    else if (info.mode === "check") next = v >= 1 ? 0 : 1;
    else if (info.mode === "count") next = v >= info.target ? 0 : Math.min(info.target, v + info.step);
    else next = v >= info.target ? 0 : info.target;
    const r = setHabit(h, k, next);
    if (r.refused) return Object.assign(r, { value: v, done: false });
    Kit.haptic(info.type === "quit" ? [8, 30, 8] : next >= info.target ? 12 : 6);
    return Object.assign(r, { value: next, done: info.type !== "quit" && next >= info.target, slipped: info.type === "quit" });
  }
  /* save an edited habit. Pass a copy (JSON clone) you changed: the fields that differ from the stored
     record are stamped so other devices' edits to other fields survive the merge. An object that IS the
     stored record (edited in place) can't be compared, so it counts as all-fields-edited. */
  function saveHabit(h, message) {
    const stored = habits.doc.habits[h.id];
    if (stored && stored !== h) HabitSync.stampFields(stored, h);
    else { h.updatedAt = HabitSync.stampAfter(h.updatedAt); delete h._t; }
    if (!stored && !h.createdDay) h.createdDay = hk();
    habits.change((doc) => { doc.habits[h.id] = h; }, message || `Edit ${h.name}`);
    return h;
  }
  /* edit some fields of a habit (a fresh copy each time, so the stamps are right) */
  function patchHabit(id, fields, message) {
    const cur = habits.doc.habits[id];
    if (!cur || cur.deleted) return null;
    const before = JSON.parse(JSON.stringify(cur));
    const next = Object.assign(JSON.parse(JSON.stringify(cur)), typeof fields === "function" ? fields(JSON.parse(JSON.stringify(cur))) : fields);
    saveHabit(next, message || `Edit ${cur.name}`);
    return { habit: next, undo: () => { const back = Object.assign(JSON.parse(JSON.stringify(habits.doc.habits[id] || before)), before); delete back._t; saveHabit(back, "Undo"); } };
  }

  // ---- To-do <-> Habits bridge ---------------------------------------------------------------------
  let bridging = false;
  function bridge(fn) { bridging = true; try { fn(); } finally { bridging = false; } }
  const linkedHabit = (taskId) => Object.values(habits.doc.habits).find((h) => h && !h.deleted && !h.archived && h.linkedTaskId === taskId) || null;
  /* "Track as habit": a habit made from a (repeating) task, linked both ways */
  function trackTaskAsHabit(taskId) {
    const t = todo.get(taskId);
    if (!t) return null;
    const ex = linkedHabit(taskId);
    if (ex) return ex;
    const r = t.repeat || { freq: "day", n: 1 };
    let sched = "daily", days = [], goal = { period: "day", count: 1 };
    if (r.freq === "week" && r.days && r.days.length) { sched = "days"; days = r.days.slice().sort(); goal = { period: "none", count: 1 }; }
    else if (r.freq === "week") { sched = "quota"; goal = { period: "week", count: 1 }; }
    else if (r.freq === "month" || r.freq === "year") { sched = "quota"; goal = { period: "month", count: 1 }; }
    const now = Date.now();
    const h = { id: DocSync.uid("h"), name: String(t.title).slice(0, 60), description: "", icon: "repeat", color: "blue", type: "build",
      mode: "check", perDay: 1, sched, days, goal, time: t.time || "", dur: t.dur || 15, archived: false,
      order: habitList().length, createdAt: now, createdDay: hk(), linkedTaskId: taskId };
    saveHabit(h, `Track ${h.name} as a habit`);
    return h;
  }
  function unlinkTask(habitId) { return patchHabit(habitId, { linkedTaskId: "" }, "Unlink task"); }

  // ---- habit timers, synced: settings["timer.<habitId>"] = {day, start (ms) | 0, base (seconds)} | null ----
  const TIMER = "timer.";
  function timers() {
    const s = habits.doc.settings, out = {};
    for (const k of Object.keys(s)) if (k.startsWith(TIMER) && s[k] && s[k].day) out[k.slice(TIMER.length)] = s[k];
    return out;
  }
  function setTimer(id, t) {
    habits.change((doc) => {
      const before = JSON.parse(JSON.stringify(doc.settings));
      doc.settings[TIMER + id] = t || null;
      HabitSync.stampFields(before, doc.settings);
    }, t ? (t.start ? "Timer start" : "Timer pause") : "Timer stop");
  }

  /* change one habits setting (stamped, so it merges with other devices' settings field by field) */
  function setSetting(key, v, message = "Settings") {
    habits.change((doc) => {
      const before = JSON.parse(JSON.stringify(doc.settings));
      doc.settings[key] = v;
      HabitSync.stampFields(before, doc.settings);
    }, message);
    if (key === "dayCutoffHour") { Model.setDayCutoff(v); settledOn = ""; }
  }

  // ---- habits housekeeping, once the doc changes (Habits app only) ----------------------------------
  let settledOn = "";
  function habitsChanged() {
    if (home !== "habits") return;
    Model.setDayCutoff(habits.doc.settings.dayCutoffHour || 0);
    settleFreezes();
  }
  /* freezes that kept a streak alive go into each habit's ledger once their day / week has closed */
  function settleFreezes() {
    const k = hk();
    if (settledOn === k) return;
    settledOn = k;
    const t = Model.todayDate(), ws = weekStart();
    for (const h of habitList()) {
      const r = Model.settleFreezes(habits.doc, h, t, ws);
      if (r) patchHabit(h.id, r, `Freezes ${h.name}`);
    }
  }
  /* the app was asleep (phone PWA in the background): has the day rolled over? */
  function rolledOver() { const k = hk(); if (settledOn && settledOn !== k) { settleFreezes(); return true; } return false; }

  // dismissing an optional quota habit from today's list is per device and per day
  // (synced in habits.json settings.dismissed, so a skip in To-do shows in Habits on the same phone too)
  const DKEY = "atom.dismissed";
  function dismissed() {
    const s = habits.doc.settings.dismissed;
    if (s && s.day === hk()) return s.ids || [];
    try { const d = JSON.parse(localStorage.getItem(DKEY) || "{}"); return d.day === hk() ? d.ids : []; } catch (e) { return []; }
  }
  function dismiss(id, on = true) {
    const ids = new Set(dismissed());
    on ? ids.add(id) : ids.delete(id);
    const v = { day: hk(), ids: [...ids] };
    try { localStorage.setItem(DKEY, JSON.stringify(v)); } catch (e) { /* */ }
    habits.change((doc) => {
      const before = JSON.parse(JSON.stringify(doc.settings));
      doc.settings.dismissed = v;
      HabitSync.stampFields(before, doc.settings);
    }, on ? "Skip today" : "Unskip");
  }

  // ---- settings: the connection for all three --------------------------------------------------
  function stateOf(id) {
    const s = syncers[id];
    if (DEMO) return { dot: "", text: "Demo data" };
    if (!s.connected) return { dot: "", text: "Not connected" };
    const st = status[id].state;
    return { dot: st === "ok" ? "ok" : st === "syncing" ? "syncing" : st === "error" ? "error" : st === "offline" ? "offline" : "",
             text: st === "ok" ? (s.lastSync ? "Synced " + new Date(s.lastSync).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "Synced") : status[id].text || "Idle" };
  }
  const syncRows = () => ["todo", "habits", "cal"].map((id) => {
    const st = stateOf(id);
    return `<div class="kv"><span style="display:flex;align-items:center;gap:10px"><span class="dot-state ${st.dot}"></span>${NAMES[id]}${id === home ? ' <span class="faint" style="font-size:12px">this app</span>' : ""}</span><span class="v">${esc(st.text)}</span></div>`;
  }).join("");
  /* Settings as a pop-up (default), or drawn into a page: pass `host` (an element) and `done` (what to do
     after Connect / Sync / Disconnect - a page usually redraws itself; the pop-up closes). */
  function settingsSheet({ title = "Settings", extra = "", mount, host, done } = {}) {
    const me = syncers[home], c = me.config;
    const html = `
      <div class="stack">
        <div><div class="section-label" style="margin-top:4px">Sync</div><div class="list" id="s-syncrows">${syncRows()}</div>
          <div class="help" style="margin:8px 2px 0">Each app keeps its own private repo. The other two are read so tasks and habits show up here, and anything you tick off is written back where it lives.</div></div>
        ${DEMO ? "" : `
        <div class="stack">
          <div class="section-label" style="margin:6px 2px -4px">GitHub</div>
          <label class="field"><span>Repo for ${NAMES[home]}</span><input class="input mono" id="s-repo" value="${esc(c.repo || REPOS[home])}" autocapitalize="off" spellcheck="false"></label>
          <label class="field"><span>Token</span><input class="input mono" id="s-token" type="password" placeholder="${me.connected ? "Saved on this device" : "github_pat_…"}" autocapitalize="off" spellcheck="false"></label>
          <div class="help">Make one fine-grained token (GitHub → Settings → Developer settings) with <b>Contents: read and write</b> on ATOMtodolist, ATOMhabbits and ATOMcalender. It stays on this device and is used for all three.</div>
          <div class="err" id="s-err"></div>
          <div style="display:flex;gap:8px"><button class="btn" id="s-connect" style="flex:1">${me.connected ? "Save" : "Connect"}</button>
            ${me.connected ? `<button class="btn ghost" id="s-sync">${icon("repeat", "sm")} Sync now</button>` : ""}</div>
        </div>`}
        ${extra}
        ${me.connected && !DEMO ? `<button class="btn danger block" id="s-disc">Disconnect this device</button>` : ""}
        <div style="display:flex;gap:8px"><button class="btn ghost sm" id="s-reload" style="flex:1">${icon("repeat", "sm")} Reload app</button>
          <button class="btn ghost sm" id="s-layout" style="flex:1">Layout numbers</button></div>
        <div class="help" style="text-align:center">${esc(Kit.appVersion())}</div>
      </div>`;
    const finish = done || (() => closeSheet());
    const wire = (el) => {
      const sb = $("#s-sync", el);
      if (sb) sb.onclick = async () => { sb.disabled = true; await syncAll(); finish(); toast("Synced"); };
      const db = $("#s-disc", el);
      if (db) db.onclick = () => { for (const s of Object.values(syncers)) s.config = { repo: "", token: "" }; finish(); toast("Disconnected - your data stays in the repos"); syncAll(); };
      const cb = $("#s-connect", el);
      if (cb) cb.onclick = async () => {
        const repo = $("#s-repo", el).value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "");
        const token = $("#s-token", el).value.trim() || c.token;
        const err = $("#s-err", el);
        if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { err.textContent = "The repo looks like owner/name."; return; }
        if (!token) { err.textContent = "Paste a token to connect."; return; }
        err.textContent = ""; cb.disabled = true; cb.textContent = "Connecting…";
        const prev = me.config;
        me.config = { repo, token };
        await me.sync();
        if (me.status.state === "error") { me.config = prev; err.textContent = me.status.text; cb.disabled = false; cb.textContent = "Connect"; return; }
        for (const [id, s] of Object.entries(syncers)) if (id !== home && (!s.config.token || s.config.borrowed)) s.config = { repo: REPOS[id], token, borrowed: true };
        syncAll();
        finish(); toast("Connected");
      };
      if (mount) mount(el);
      $("#s-reload", el).onclick = () => Kit.hardReload();
      $("#s-layout", el).onclick = () => { if (host) Kit.showLayout(); else { closeSheet(); setTimeout(Kit.showLayout, 350); } };
    };
    if (host) { host.innerHTML = html; wire(host); return host; }
    return openSheet(title, html, wire);
  }
  // ---- demo data (?demo): the same small life in all three apps, reset on every load ------------
  function seedDemo() {
    const now = Date.now(), t = today(), k = (n) => dkey(Kit.addDays(t, n)), ws = 1;
    const P = [{ id: "pschool", name: "School", color: "blue", sections: ["Physics", "Essays"] },
               { id: "phome", name: "Home", color: "teal", sections: [] }, { id: "pwork", name: "Side project", color: "violet", sections: [] }];
    const T = (id, title, o = {}) => Object.assign({ id, title, notes: "", done: false, doneAt: 0, due: "", prio: 4, order: 0, createdAt: now - 864e5, updatedAt: 1 }, o);
    const tasksDoc = { v: 1, tasks: {}, settings: { updatedAt: 1, projects: P } };
    [T("t1", "Submit physics lab", { due: k(1), time: "17:00", prio: 1, project: "pschool", section: "Physics", tags: ["school"] }),
     T("t1a", "Write up results", { parent: "t1", project: "pschool", due: k(1) }), T("t1b", "Make the graphs", { parent: "t1", project: "pschool", done: true, doneAt: now - 3e6 }),
     T("t2", "Pay rent", { due: k(-1), prio: 1 }), T("t3", "Email Prof. Hall about the essay", { due: k(0), prio: 2, project: "pschool", section: "Essays", dur: 15 }),
     T("t4", "Standup", { due: k(0), time: "09:30", dur: 15, prio: 3, project: "pwork", repeat: { freq: "week", n: 1, days: [1, 2, 3, 4, 5] } }),
     T("t5", "Water the plants", { due: k(2), project: "phome", repeat: { freq: "day", n: 3, after: true } }),
     T("t6", "Buy a birthday present for Sam", { due: k(3), prio: 2 }), T("t7", "Book dentist", { prio: 3 }),
     T("t8", "Review budget", { due: k(5), project: "phome", repeat: { freq: "month", n: 1, nth: 1, wd: 1 } }),
     T("t9", "Read chapter 4", { due: k(0), time: "20:00", dur: 45, project: "pschool", section: "Essays" }),
     T("t10", "Clean the desk", { done: true, doneAt: now - 864e5, project: "phome" })]
      .forEach((x) => { x.priority = x.prio === 1; tasksDoc.tasks[x.id] = x; });

    const H = (id, name, o) => Object.assign({ id, name, description: "", icon: "star", color: "blue", type: "build", goal: { period: "none", count: 1 },
                                               perDay: 1, archived: false, order: 0, createdAt: now - 90 * 864e5, updatedAt: 1 }, o);
    const hs = [H("h1", "Water", { icon: "droplet", color: "teal", mode: "count", perDay: 2, unit: "L", step: 0.25, order: 0, description: "Two litres, a glass at a time" }),
                H("h2", "Meditate", { icon: "yoga", color: "violet", mode: "timer", perDay: 10, time: "07:00", order: 1 }),
                H("h3", "Run", { icon: "run", color: "red", sched: "quota", goal: { period: "week", count: 4 }, time: "18:00", dur: 40, order: 2 }),
                H("h4", "Read before bed", { icon: "book", color: "amber", mode: "count", perDay: 20, unit: "pages", step: 5, time: "21:30", order: 3 }),
                H("h5", "Gym", { icon: "barbell", color: "blue", sched: "days", days: [1, 3, 5], order: 4, rest: [k(7)] })];
    const habitsDoc = { v: 1, habits: {}, days: {}, settings: { weekStart: ws, updatedAt: 1 } };
    let seed = 11;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const h of hs) {
      habitsDoc.habits[h.id] = h; habitsDoc.days[h.id] = {};
      const info = Model.habitInfo(h);
      for (let n = 1; n < 90; n++) {
        const d = Kit.addDays(t, -n);
        if (!Model.scheduledOn(h, d, info)) continue;
        const p = h.id === "h3" ? 0.55 : 0.82;
        if (rnd() < p) habitsDoc.days[h.id][dkey(d)] = [info.mode === "check" ? 1 : rnd() < 0.8 ? info.target : Math.round(info.target * 0.6), 1];
      }
    }
    habitsDoc.days.h1[k(0)] = [1.25, 1];
    delete habitsDoc.days.h3[k(0)];

    const E = (id, title, o) => Object.assign({ id, title, day: k(0), start: "", end: "", location: "", notes: "", repeat: "none", until: "", skip: [], createdAt: now, updatedAt: 1 }, o);
    const calDoc = { v: 1, events: {}, settings: { updatedAt: 1 } };
    [E("e1", "Physics lecture", { day: k(-((t.getDay() + 6) % 7) + 1), start: "10:00", end: "11:30", repeat: "weekly", cal: "work", location: "Room 204" }),
     E("e2", "Physics lecture", { day: k(-((t.getDay() + 6) % 7) + 3), start: "10:00", end: "11:30", repeat: "weekly", cal: "work", location: "Room 204" }),
     E("e3", "Lunch with Maya", { day: k(0), start: "12:30", end: "13:30", cal: "personal", location: "Café Nord" }),
     E("e4", "Dentist", { day: k(2), start: "15:00", end: "15:45", cal: "personal" }),
     E("e5", "Sam's birthday", { day: k(3), repeat: "yearly", cal: "birthdays" }),
     E("e6", "Family dinner", { day: k(4), start: "19:00", end: "21:00", cal: "shared" }),
     E("e7", "Project review", { day: k(1), start: "14:00", end: "15:00", cal: "work" }),
     E("e8", "Study group", { day: k(0), start: "16:00", end: "17:30", cal: "work" })]
      .forEach((e) => { calDoc.events[e.id] = e; });

    todo.doc = todo.normalize(tasksDoc); habits.doc = HabitSync.normalize(habitsDoc); cal.doc = cal.normalize(calDoc);
    for (const s of [todo, cal]) { s._write("doc", s.doc); s.sync = () => Promise.resolve(); }
    habits._write("doc", habits.doc); habits.sync = () => Promise.resolve();
  }

  function init(app, onChange) {
    home = app;
    if (onChange) listeners.push(onChange);
    if (DEMO) seedDemo();
    rollRepeats();
    habitsChanged();
    syncAll();
    poll();
  }

  window.Hub = { DEMO, REPOS, NAMES, todo, habits, cal, syncers, status, init, syncAll, onChange: (f) => listeners.push(f),
    batch, undo, redo, canUndo, canRedo, setTodoSetting, saveProject, deleteProject, filters, saveFilter, deleteFilter,
    tasks, events, habitList, weekStart, projects, layers, putTask, completeTask, removeTask, setHabit, tapHabit, saveHabit,
    patchHabit, noteHabit, habitDay: hk, rolledOver, settleFreezes, refresh: changed,
    trackTaskAsHabit, unlinkTask, linkedHabit, timers, setTimer, setSetting,
    dismissed, dismiss, settingsSheet, syncRows, stateOf, uid: DocSync.uid };
})();
