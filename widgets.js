/* ATOM widgets - the task row and the habit row, drawn the same way in every app, and the habit
 * timers (they keep running across reloads and apps: the start time is stored, not a countdown).
 * Built into each app by web/tools/publish.py. */
(function () {
  "use strict";
  const { $$, esc, icon, habitIcon, dkey, today, dayLabel, shortClock, minsLabel, nearestColor, toast } = Kit;

  const PRIO = Model.PRIO_COLOR;
  const fmtNum = (v) => (Math.round(v * 100) / 100).toString();
  const inRing = (v) => { const s = v >= 1000 ? `${Math.floor(v / 1000)}k` : fmtNum(v); return `<span class="mono${s.length > 2 ? " long" : ""}">${s}</span>`; };

  // ---- task row ---------------------------------------------------------------------------------
  /* ctx: {todayKey, showProject, projects, selecting, selected:Set, sub: bool, kids: [..], day: the day its list is under} */
  function taskRow(t, ctx = {}) {
    const tk = ctx.todayKey || dkey(today());
    const p = Model.prioOf(t), color = PRIO[p] || "gray";
    const id = esc(t.id);                       // ids come from synced data: never trust them in markup
    const meta = [];
    if (p < 4) meta.push(`<span class="prio">P${p}</span>`);
    if (t.due && t.due === ctx.day) {                 // under a heading that already names the day: only the time
      if (t.time) meta.push(`<span>${icon("clock")}${esc(shortClock(t.time))}</span>`);
    } else if (t.due) {
      const late = !t.done && t.due < tk;
      meta.push(`<span class="${late ? "red" : t.due === tk ? "acc c-blue" : ""}">${icon("calendar")}${esc(dayLabel(t.due))}${t.time ? " " + esc(shortClock(t.time)) : ""}</span>`);
    } else if (t.time) meta.push(`<span>${icon("clock")}${esc(shortClock(t.time))}</span>`);
    if (t.deadline) {
      const near = !t.done && t.deadline <= tk;
      meta.push(`<span class="${near ? "red" : ""}" title="Deadline">${icon("target")}${near && t.deadline < tk ? "Missed " : "By "}${esc(dayLabel(t.deadline))}${t.deadlineTime ? " " + esc(shortClock(t.deadlineTime)) : ""}</span>`);
    }
    if (ctx.blocked) meta.push(`<span class="acc c-amber">${icon("link")}Blocked</span>`);
    if (t.repeat) meta.push(`<span>${icon("repeat")}${esc(Model.repeatLabel(t.repeat))}</span>`);
    // a parent shows its subtasks' progress and the minutes still left in them
    const kids = ctx.kids || [];
    const kidsLeft = kids.reduce((n, k) => n + (k.done ? 0 : +k.dur || 0), 0);
    const dur = (+t.dur || 0) || kidsLeft;
    if (dur) meta.push(`<span>${icon("hourglass")}${minsLabel(dur)}</span>`);
    if (kids.length) meta.push(`<span>${icon("sub")}${kids.filter((k) => k.done).length}/${kids.length}</span>`);
    // a partial task is finished by its progress reaching 100%, not by a tick: its check is a progress ring
    const pct = Math.max(0, Math.min(100, Math.round(+t.progress || 0)));
    const partial = t.partial && !t.done;
    const pcolor = p < 4 ? color : "teal";
    if (partial) meta.push(`<span class="acc c-${pcolor}">${icon("chart")}${pct}%</span>`);
    if (!t.done && Array.isArray(t.reminders) && t.reminders.some((r) => r && !r.firedAt)) meta.push(`<span aria-label="Reminder set">${icon("bell")}</span>`);
    if (ctx.showProject && t.project) {
      const pr = (ctx.projects || []).find((x) => x.id === t.project);
      if (pr) meta.push(`<span>${icon("folder")}${esc(pr.name)}${t.section ? " / " + esc(t.section) : ""}</span>`);
    }
    for (const g of t.tags || []) meta.push(`<span>@${esc(g)}</span>`);
    if (t.notes) meta.push(`<span class="faint">${esc(String(t.notes).split("\n")[0].slice(0, 60))}</span>`);
    const sel = ctx.selecting;
    const on = sel && ctx.selected && ctx.selected.has(t.id);
    const check = sel
      ? `<button class="check sq c-blue ${on ? "on" : ""}" data-sel="${id}" aria-label="Select">${icon("check")}</button>`
      : partial
      ? `<button class="check ring prog c-${pcolor}" data-prog="${id}" style="--p:${pct / 100}" aria-label="Progress ${pct}%: ${esc(t.title)}"><svg class="pr" viewBox="0 0 28 28" aria-hidden="true"><circle class="pt" cx="14" cy="14" r="12.25" pathLength="100"/><circle class="pa" cx="14" cy="14" r="12.25" pathLength="100"/></svg><b class="pn" aria-hidden="true">${pct}</b>${icon("check")}</button>`
      : `<button class="check p${p} c-${color} ${t.done ? "on" : ""}" data-done="${id}" aria-label="${t.done ? "Reopen" : "Complete"}: ${esc(t.title)}">${icon("check")}</button>`;
    const grip = ctx.manual && !sel && !t.done
      ? `<button class="icon-btn" data-grip="${id}" aria-label="Move ${esc(t.title)} (drag, or arrow keys)" title="Drag to reorder">${icon("grip", "sm")}</button>` : "";
    return `<div class="swipe" data-id="${id}" data-kind="task">
      <div class="under"><button class="del" data-act="delete" data-full aria-label="Delete"><span class="lbl">${icon("trash")}<span>Delete</span></span></button></div>
      <div class="row ${t.done ? "done" : ""} ${ctx.sub ? "sub" : ""} ${on ? "selected" : ""}">
        ${check}
        <div class="row-body" data-open="${id}">
          <div class="row-title">${esc(t.title)}</div>
          ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}
        </div>
        ${sel ? "" : `<div class="tail">${grip}<button class="icon-btn hover-del" data-del="${id}" aria-label="Delete">${icon("trash", "sm")}</button></div>`}
      </div></div>`;
  }

  // ---- timers -------------------------------------------------------------------------------------
  /* {habitId: {day, start (ms) | 0, base (seconds done)}} - synced in habits.json (Hub.timers), so a timer
     started in To-do keeps running in Habits, on the other phone app and on the laptop. A timer still
     running after midnight stays on today's row (marked with the day it belongs to) and logs into that day. */
  const OLD_TKEY = "atom.timers";
  (function migrate() {                              // this device's timers from before they were synced
    try {
      const old = JSON.parse(localStorage.getItem(OLD_TKEY) || "{}");
      localStorage.removeItem(OLD_TKEY);
      setTimeout(() => { for (const [id, t] of Object.entries(old)) if (t && t.day && !Hub.timers()[id]) Hub.setTimer(id, t); }, 0);
    } catch (e) { /* */ }
  })();
  const readTimers = () => Hub.timers();
  function timerOf(h, k) {
    const t = readTimers()[h.id];
    if (!t) return null;
    if (t.day === k) return t;
    return t.start && t.day < k && k === Hub.habitDay() ? t : null;     // started before midnight, still running
  }
  function secondsDone(h, k) {
    const t = timerOf(h, k);
    const logged = Model.value(Hub.habits.doc, h, t ? t.day : k) * 60;
    if (!t) return logged;
    return t.base + (t.start ? (Date.now() - t.start) / 1000 : 0);
  }
  function toggleTimer(h, k) {
    const t = timerOf(h, k), info = Model.habitInfo(h);
    if (k > Hub.habitDay()) return "future";
    if (t && t.start) {                              // pause: log the whole minutes done so far
      const base = t.base + (Date.now() - t.start) / 1000;
      Hub.setTimer(h.id, { day: t.day, start: 0, base });
      Hub.setHabit(h, t.day, Math.min(info.target, Math.floor(base / 60)));
      return "paused";
    }
    const base = t ? t.base : Model.value(Hub.habits.doc, h, k) * 60;
    if (base >= info.target * 60) return "done";
    Hub.setTimer(h.id, { day: t ? t.day : k, start: Date.now(), base });
    ensureTick();
    Kit.haptic(6);
    return "running";
  }
  let tickTimer = null;
  function ensureTick() {
    if (tickTimer) return;
    tickTimer = setInterval(() => {
      const all = readTimers();
      let running = 0;
      for (const [id, t] of Object.entries(all)) {
        if (!t.start) continue;
        const h = Hub.habits.doc.habits[id];
        if (!h || h.deleted) { Hub.setTimer(id, null); continue; }
        running++;
        const info = Model.habitInfo(h), secs = t.base + (Date.now() - t.start) / 1000, goal = info.target * 60;
        if (secs >= goal) {                          // finished: log it, stop, celebrate a little, redraw
          Hub.setTimer(id, null);
          Hub.setHabit(h, t.day, info.target);
          toast(`${h.name} done · ${info.target} min`);
          Kit.haptic([10, 40, 10]);
          Hub.refresh("habits");
          continue;
        }
        for (const el of $$(`[data-timer="${id}"][data-timer-day="${t.day}"]`)) el.textContent = clockText(goal - secs);
        for (const el of $$(`[data-timer-ring="${id}"][data-timer-day="${t.day}"]`)) el.style.setProperty("--p", String(secs / goal));
      }
      if (!running) { clearInterval(tickTimer); tickTimer = null; }
    }, 250);
  }
  const clockText = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  setTimeout(() => { if (Object.values(readTimers()).some((t) => t.start)) ensureTick(); }, 0);
  if (Hub.onChange) Hub.onChange((app, statusOnly) => { if (app === "habits" && !statusOnly && Object.values(readTimers()).some((t) => t.start)) ensureTick(); });

  // ---- habit row ----------------------------------------------------------------------------------
  /* the round control on a habit: check / amount ring / timer ring / slip counter (quit habits).
     Used by habitRow and on the Habits cards (a helper, so nothing has to scrape the row's markup). */
  function habitCheckButton(h, st, opts = {}) {
    const k = opts.k || Hub.habitDay();
    const doc = Hub.habits.doc, info = st ? st.info : Model.habitInfo(h);
    const color = nearestColor(h.color), v = Model.value(doc, h, k);
    if (info.type === "quit") {
      const ok = v <= info.limit;
      return `<button class="check ring c-${ok ? color : "red"} ${v === 0 ? "on" : ""}" data-habit="${h.id}" data-day="${k}" style="--p:${info.limit ? Math.min(1, v / (info.limit + 1)) : v ? 1 : 0}" aria-label="Log a slip: ${esc(h.name)}">${v === 0 ? icon("check") : inRing(v)}</button>`;
    }
    const done = v >= info.target;
    if (info.mode === "timer") {
      const t = timerOf(h, k), running = t && t.start, secs = done ? info.target * 60 : secondsDone(h, k);
      const p = Math.min(1, secs / (info.target * 60));
      return `<button class="check ring c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" data-timer-ring="${h.id}" data-timer-day="${t ? t.day : k}" style="--p:${p}" aria-label="${running ? "Pause" : "Start"} ${esc(h.name)}">
          ${done ? icon("check") : icon(running ? "pause" : "play", "sm")}</button>`;
    }
    if (info.mode === "count") {
      return `<button class="check ring c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" style="--p:${Math.min(1, v / info.target)}" aria-label="Add ${fmtNum(info.step)} to ${esc(h.name)}">${done ? icon("check") : icon("plus", "sm")}</button>`;
    }
    return `<button class="check c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" aria-label="${done ? "Undo" : "Check"} ${esc(h.name)}">${icon("check")}</button>`;
  }
  const streakText = (s, quit) => `${s.current}${s.unit === "day" ? "d" : s.unit === "week" ? "w" : "mo"}${quit ? " clean" : ""}`;
  /* st: Model.habitToday(...) result (or null for a plain row), opts: {k, dismissible, showStreak, fullSwipe}
     fullSwipe: dragging the row all the way left takes the rest day by itself (Habits asks for it) */
  function habitRow(h, st, opts = {}) {
    const k = opts.k || Hub.habitDay();
    const doc = Hub.habits.doc, info = st ? st.info : Model.habitInfo(h);
    const color = nearestColor(h.color), v = Model.value(doc, h, k), quit = info.type === "quit";
    const done = quit ? v <= info.limit : v >= info.target;
    const optional = st && st.state === "optional", urgent = st && st.state === "urgent";
    const meta = [];
    if (info.time) meta.push(`<span>${icon("clock")}${esc(shortClock(info.time))}</span>`);
    if (quit) meta.push(`<span class="${done ? "acc" : "red"}">${v ? `${fmtNum(v)} slip${v === 1 ? "" : "s"}${info.limit ? ` · limit ${fmtNum(info.limit)}` : ""}` : "Clean today"}</span>`);
    else if (info.mode === "count") meta.push(`<span class="${done ? "acc" : ""}">${fmtNum(v)} / ${fmtNum(info.target)}${info.unit ? " " + esc(info.unit) : ""}</span>`);
    if (info.sched === "quota" && st && st.q) {
      const q = st.q;
      meta.push(`<span class="${urgent ? "red" : ""}">${icon("target")}${q.done}/${q.target} this ${info.period}${urgent && !q.doneToday ? ` · ${q.daysLeft} day${q.daysLeft === 1 ? "" : "s"} left` : ""}</span>`);
    } else if (info.sched === "days") meta.push(`<span>${icon("repeat")}${info.days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => Kit.WD[d]).join(" ")}</span>`);
    if (opts.showStreak) {
      const s = Model.streaks(doc, h, Model.todayDate(), Hub.weekStart());
      if (s.current) meta.push(`<span class="acc">${icon("flame")}${streakText(s, quit)}</span>`);
    }
    if (info.mode === "timer" && !quit) {
      const t = timerOf(h, k), running = t && t.start, secs = done ? info.target * 60 : secondsDone(h, k);
      const late = t && t.day !== k ? ` <span class="badge c-amber">${esc(dayLabel(t.day))}</span>` : "";
      meta.unshift(`<span class="${running ? "acc" : ""}">${icon("timer")}<span data-timer="${h.id}" data-timer-day="${t ? t.day : k}">${done ? `${info.target} min` : running ? clockText(info.target * 60 - secs) : `${Math.floor(secs / 60)}/${info.target} min`}</span>${late}</span>`);
    }
    if (Model.noteOf(doc, h, k)) meta.push(`<span class="faint">${icon("edit")}${esc(Model.noteOf(doc, h, k).split("\n")[0].slice(0, 40))}</span>`);
    const control = habitCheckButton(h, st, { k });
    const style = optional ? ' style="opacity:.55"' : "";
    const tail = optional && opts.dismissible
      ? `<div class="tail"><button class="icon-btn" data-dismiss="${h.id}" aria-label="Skip ${esc(h.name)} today" title="Skip today">${icon("x", "sm")}</button></div>`
      : (info.mode === "count" || quit) && !(quit ? v === 0 : done) && v > 0 ? `<div class="tail"><button class="icon-btn" data-minus="${h.id}" data-day="${k}" aria-label="Take one off">${icon("minus", "sm")}</button></div>` : "";
    return `<div class="${optional ? "" : "swipe"}" data-id="${h.id}" data-kind="habit">
      ${optional ? "" : `<div class="under"><button class="alt" data-act="skip"${opts.fullSwipe ? " data-full" : ""}><span class="lbl">${icon("moon")}<span>Rest day</span></span></button></div>`}
      <div class="row ${done && info.mode === "check" && !quit ? "done" : ""} c-${color}"${style}>
        ${control}
        <div class="row-body" data-habit-open="${h.id}" data-day="${k}">
          <div class="row-title"><span class="c-${color} hicon">${habitIcon(h.icon, "sm")}</span>${esc(h.name)}${urgent ? ' <span class="badge after c-red">Today</span>' : ""}${st && st.state === "slipped" ? ' <span class="badge after c-red">Over limit</span>' : ""}</div>
          ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}
        </div>
        ${tail}
      </div></div>`;
  }

  /* clicks on habit rows anywhere: check / step / timer / minus / skip-today / rest day */
  function bindHabitRows(container, rerender, after) {
    container.addEventListener("click", (e) => {
      const b = e.target.closest("[data-habit],[data-minus],[data-dismiss]");
      if (!b) return;
      e.stopPropagation();
      if (b.dataset.dismiss) {
        const id = b.dataset.dismiss;
        Hub.dismiss(id); rerender();
        toast("Skipped for today", () => { Hub.dismiss(id, false); rerender(); });
        return;
      }
      const h = Hub.habits.doc.habits[b.dataset.habit || b.dataset.minus];
      if (!h) return;
      const k = b.dataset.day || Hub.habitDay(), info = Model.habitInfo(h);
      if (k > Hub.habitDay()) { toast("That day hasn't come yet"); return; }
      if (b.dataset.minus) { Hub.setHabit(h, k, Math.max(0, Model.value(Hub.habits.doc, h, k) - (info.type === "quit" ? 1 : info.step))); rerender(); return; }
      if (info.type !== "quit" && info.mode === "timer" && Model.value(Hub.habits.doc, h, k) < info.target) {
        const r = toggleTimer(h, k);
        if (r === "running") toast(`${h.name}: ${info.target} min timer started`);
        rerender();
        if (after) after(h, k, r);
        return;
      }
      const r = Hub.tapHabit(h, k);
      rerender();
      if (r.slipped) toast(`${h.name}: slip logged`, () => { r.undo(); rerender(); });
      else if (r.done) toast(`${h.name} done`, () => { r.undo(); rerender(); });
      if (after) after(h, k, r);
    });
  }
  /* plan a rest day (a fresh copy is saved, so other devices' edits to the habit survive) */
  function restDay(h, k) {
    const r = Hub.patchHabit(h.id, (cur) => ({ rest: [...new Set([...(cur.rest || []), k])].sort() }), `Rest day ${h.name} ${k}`);
    if (!r) return { undo() {} };
    // undo takes back this day itself: patchHabit's undo restores old fields but can't remove one the habit
    // didn't have, so on a habit with no rest days yet the new list (and the rest day) used to stay
    const had = (h.rest || []).includes(k);
    return { habit: r.habit, undo: () => { const cur = Hub.habits.doc.habits[h.id]; if (cur && !had) removeRestDay(cur, k); } };
  }
  function removeRestDay(h, k) {
    const r = Hub.patchHabit(h.id, (cur) => ({ rest: (cur.rest || []).filter((x) => x !== k) }), `Remove rest day ${h.name} ${k}`);
    return r || { undo() {} };
  }

  /* a habit's quick sheet inside To-do or Calendar: what's logged, the streak, log / undo, rest day.
     Future days only offer a rest day; amounts and timers step by their own size instead of jumping. */
  function habitSheet(h, k, rerender) {
    if (!h) return;
    const doc = Hub.habits.doc, info = Model.habitInfo(h), v = Model.value(doc, h, k), s = Model.streaks(doc, h, Model.todayDate(), Hub.weekStart());
    const quit = info.type === "quit", done = quit ? v <= info.limit : v >= info.target, c = nearestColor(h.color);
    const future = k > Hub.habitDay();
    const stepper = !quit && info.mode !== "check";
    const actions = future
      ? `<div class="muted" style="flex:1">This day hasn't come yet - you can log it then.</div>`
      : quit
        ? `<button class="btn" id="hq-slip" style="flex:1">Log a slip</button>${v ? `<button class="btn ghost" id="hq-minus">${icon("minus", "sm")}</button>` : ""}`
        : stepper
          ? `<button class="btn ghost" id="hq-minus" ${v <= 0 ? "disabled" : ""}>${icon("minus", "sm")}</button><button class="btn" id="hq-step" style="flex:1">${icon("plus", "sm")} ${fmtNum(info.step)} ${esc(info.unit)}</button><button class="btn ghost" id="hq-done">${done ? "Clear" : "Full"}</button>`
          : `<button class="btn" id="hq-done" style="flex:1">${done ? "Undo" : "Mark done"}</button>`;
    Kit.openSheet(h.name, `<div class="stack c-${c}">
      <div class="meta" style="font-size:13px">${info.time ? `<span>${icon("clock")}${esc(shortClock(info.time))}</span>` : ""}<span class="acc">${icon("flame")}${streakText(s, quit)} streak · best ${s.best}</span>
        ${info.mode !== "check" && !quit ? `<span>${fmtNum(v)} / ${fmtNum(info.target)} ${esc(info.unit)}</span>` : ""}<span>${esc(dayLabel(k))}</span></div>
      ${h.description ? `<div class="muted">${esc(h.description)}</div>` : ""}
      <div style="display:flex;gap:8px">${actions}
        <button class="btn ghost" id="hq-rest">${icon("moon", "sm")} Rest day</button></div></div>`, (el) => {
      const after = (r, msg) => { Kit.closeSheet(); rerender(); if (r && !r.refused) toast(msg, () => { r.undo(); rerender(); }); };
      const on = (id, fn) => { const b = Kit.$(id, el); if (b) b.onclick = fn; };
      on("#hq-done", () => after(Hub.setHabit(h, k, done ? 0 : info.target), done ? `${h.name} cleared` : `${h.name} done`));
      on("#hq-step", () => after(Hub.setHabit(h, k, Math.min(info.target, v + info.step)), `${h.name}: ${fmtNum(Math.min(info.target, v + info.step))} ${info.unit}`));
      on("#hq-minus", () => after(Hub.setHabit(h, k, Math.max(0, v - (quit ? 1 : info.step))), `${h.name}: one off`));
      on("#hq-slip", () => after(Hub.setHabit(h, k, v + 1), `${h.name}: slip logged`));
      on("#hq-rest", () => { const r = restDay(h, k); Kit.closeSheet(); rerender(); toast(`${h.name}: rest day`, () => { r.undo(); rerender(); }); });
    });
  }

  window.Widgets = { taskRow, habitRow, habitCheckButton, bindHabitRows, restDay, removeRestDay, habitSheet, toggleTimer, timerOf, secondsDone, clockText, fmtNum };
})();
