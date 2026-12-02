/* ATOM hub - every app holds all three documents (tasks, habits, events), each synced to its own
 * private repo with its own Syncer, so the calendar can show tasks and habits, and the to-do list
 * can show today's habits, without copying a single record: a completion is written straight into
 * the document the item lives in.
 *
 * One GitHub token can cover all three repos. Whichever app it's pasted into, it's offered to the
 * other two as well (each home-screen app on an iPhone keeps its own storage, so the token is stored
 * once per app; in a browser they share it).
 * Copied into each app by web-kit/copy.py. */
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

  function changed(app) { if (app === "todo") rollRepeats(); listeners.forEach((f) => f(app)); }
  function statusChanged(app, s) { status[app] = s; listeners.forEach((f) => f(app, true)); }

  const todo = new DocSync.Syncer({
    storageKey: DEMO ? "todo-demo" : "todo", file: "todos.json", collection: "tasks", settings: {}, device: DEVICE,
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

  /* ATOM on the laptop ticks a repeating task off like any other; here it moves on to its next date */
  let rolling = false;
  function rollRepeats() {
    if (rolling) return;
    const tk = dkey(today());
    const due = todo.items.filter((t) => t.repeat && t.done);
    if (!due.length) return;
    rolling = true;
    try {
      todo.change((d) => {
        for (const t of due) {
          const doneDay = t.doneAt ? dkey(new Date(t.doneAt)) : tk;
          const next = Object.assign({}, t, { done: false, doneAt: 0, lastDone: doneDay, updatedAt: Date.now(),
                                              due: Model.nextAfterCompletion(t, doneDay > tk ? tk : doneDay) });
          d.tasks[t.id] = next;
        }
      }, "Repeat");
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

  // ---- writes (always into the document the item belongs to) -----------------------------------
  function putTask(t, message) {
    t.priority = (t.prio || 4) === 1;              // ATOM reads the old flag
    todo.put(t, message || `Edit ${String(t.title).slice(0, 40)}`);
  }
  /* complete or reopen a task; repeating ones move on instead. Returns an undo function. */
  function completeTask(id, done = true) {
    const t = todo.get(id);
    if (!t) return null;
    const before = JSON.parse(JSON.stringify(t));
    const tk = dkey(today());
    if (done && t.repeat) {
      const next = Model.nextAfterCompletion(t, tk);
      putTask(Object.assign(t, { due: next, lastDone: tk, done: false, doneAt: 0 }), `Complete ${t.title.slice(0, 40)}`);
      return { undo: () => putTask(before, "Undo"), next };
    }
    putTask(Object.assign(t, { done, doneAt: done ? Date.now() : 0 }), `${done ? "Complete" : "Reopen"} ${t.title.slice(0, 40)}`);
    // finishing a parent finishes its open subtasks too
    const kids = done ? todo.items.filter((x) => x.parent === id && !x.done) : [];
    for (const k of kids) putTask(Object.assign(k, { done: true, doneAt: Date.now() }), `Complete ${k.title.slice(0, 40)}`);
    const kidsBefore = kids.map((k) => Object.assign({}, k, { done: false, doneAt: 0 }));
    return { undo: () => { putTask(before, "Undo"); kidsBefore.forEach((k) => putTask(k, "Undo")); } };
  }
  function removeTask(id) {
    const t = todo.get(id);
    if (!t) return null;
    const all = [t, ...todo.items.filter((x) => x.parent === id)];
    const copies = all.map((x) => JSON.parse(JSON.stringify(x)));
    all.forEach((x) => todo.remove(x.id, `Delete ${x.title.slice(0, 40)}`));
    return { undo: () => copies.forEach((c) => todo.put(c, "Undo delete")) };
  }
  function setHabit(h, k, v, note) {
    const prev = ((habits.doc.days[h.id] || {})[k]) || null;
    const keepNote = note === undefined ? (prev && prev[2]) || "" : note;
    habits.change((doc) => {
      doc.days[h.id] = doc.days[h.id] || {};
      const row = [Math.max(0, Math.round(v * 1000) / 1000), Date.now()];
      if (keepNote) row.push(keepNote);
      doc.days[h.id][k] = row;
    }, `${v > 0 ? "Log" : "Clear"} ${h.name} ${k}`);
    return { undo: () => habits.change((doc) => {
      doc.days[h.id] = doc.days[h.id] || {};
      doc.days[h.id][k] = prev ? [prev[0], Date.now()].concat(prev[2] ? [prev[2]] : []) : [0, Date.now()];
    }, "Undo") };
  }
  /* one tap on a habit: check toggles; count steps up (wrapping to 0 when full); timer logs its goal */
  function tapHabit(h, k) {
    const info = Model.habitInfo(h), v = Model.value(habits.doc, h, k);
    let next;
    if (info.mode === "check") next = v >= 1 ? 0 : 1;
    else if (info.mode === "count") next = v >= info.target ? 0 : Math.min(info.target, v + info.step);
    else next = v >= info.target ? 0 : info.target;
    const r = setHabit(h, k, next);
    Kit.haptic(next >= info.target ? 12 : 6);
    return Object.assign(r, { value: next, done: next >= info.target });
  }
  function saveHabit(h, message) {
    h.updatedAt = Date.now();
    habits.change((doc) => { doc.habits[h.id] = h; }, message || `Edit ${h.name}`);
  }

  // dismissing an optional quota habit from today's list is per device and per day
  const DKEY = "atom.dismissed";
  function dismissed() { try { const d = JSON.parse(localStorage.getItem(DKEY) || "{}"); return d.day === dkey(today()) ? d.ids : []; } catch (e) { return []; } }
  function dismiss(id, on = true) {
    const ids = new Set(dismissed());
    on ? ids.add(id) : ids.delete(id);
    try { localStorage.setItem(DKEY, JSON.stringify({ day: dkey(today()), ids: [...ids] })); } catch (e) { /* */ }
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
  function settingsSheet({ title = "Settings", extra = "", mount } = {}) {
    const me = syncers[home], c = me.config;
    const rows = ["todo", "habits", "cal"].map((id) => {
      const st = stateOf(id);
      return `<div class="kv"><span style="display:flex;align-items:center;gap:10px"><span class="dot-state ${st.dot}"></span>${NAMES[id]}${id === home ? ' <span class="faint" style="font-size:12px">this app</span>' : ""}</span><span class="v">${esc(st.text)}</span></div>`;
    }).join("");
    openSheet(title, `
      <div class="stack">
        <div><div class="section-label" style="margin-top:4px">Sync</div><div class="list">${rows}</div>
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
      </div>`, (el) => {
      const sb = $("#s-sync", el);
      if (sb) sb.onclick = async () => { sb.disabled = true; await syncAll(); closeSheet(); toast("Synced"); };
      const db = $("#s-disc", el);
      if (db) db.onclick = () => { for (const s of Object.values(syncers)) s.config = { repo: "", token: "" }; closeSheet(); toast("Disconnected - your data stays in the repos"); syncAll(); };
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
        closeSheet(); toast("Connected");
      };
      if (mount) mount(el);
      $("#s-reload", el).onclick = () => Kit.hardReload();
      $("#s-layout", el).onclick = () => { closeSheet(); setTimeout(Kit.showLayout, 350); };
    });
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
    syncAll();
    poll();
  }

  window.Hub = { DEMO, REPOS, NAMES, todo, habits, cal, syncers, status, init, syncAll, onChange: (f) => listeners.push(f),
    tasks, events, habitList, weekStart, projects, layers, putTask, completeTask, removeTask, setHabit, tapHabit, saveHabit,
    dismissed, dismiss, settingsSheet, stateOf, uid: DocSync.uid };
})();
