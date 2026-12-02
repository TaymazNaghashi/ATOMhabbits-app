/* ATOM widgets - the task row and the habit row, drawn the same way in every app, and the habit
 * timers (they keep running across reloads and apps: the start time is stored, not a countdown).
 * Copied into each app by web-kit/copy.py. */
(function () {
  "use strict";
  const { $, $$, esc, icon, habitIcon, dkey, today, dayLabel, shortClock, minsLabel, nearestColor, toast } = Kit;

  const PRIO = Model.PRIO_COLOR;
  const fmtNum = (v) => (Math.round(v * 100) / 100).toString();

  // ---- task row ---------------------------------------------------------------------------------
  /* ctx: {todayKey, showProject, projects, selecting, selected:Set, sub: bool, kids: [..]} */
  function taskRow(t, ctx = {}) {
    const tk = ctx.todayKey || dkey(today());
    const p = Model.prioOf(t), color = PRIO[p];
    const meta = [];
    if (t.due) {
      const late = !t.done && t.due < tk;
      meta.push(`<span class="${late ? "red" : t.due === tk ? "acc c-blue" : ""}">${icon("calendar")}${esc(dayLabel(t.due))}${t.time ? " " + esc(shortClock(t.time)) : ""}</span>`);
    } else if (t.time) meta.push(`<span>${icon("clock")}${esc(shortClock(t.time))}</span>`);
    if (t.repeat) meta.push(`<span>${icon("repeat")}${esc(Model.repeatLabel(t.repeat))}</span>`);
    if (t.dur) meta.push(`<span>${icon("hourglass")}${minsLabel(t.dur)}</span>`);
    if (ctx.kids && ctx.kids.length) {
      const d = ctx.kids.filter((k) => k.done).length;
      meta.push(`<span>${icon("sub")}${d}/${ctx.kids.length}</span>`);
    }
    if (ctx.showProject && t.project) {
      const pr = (ctx.projects || []).find((x) => x.id === t.project);
      if (pr) meta.push(`<span class="c-${pr.color || "blue"}"><span style="width:7px;height:7px;border-radius:2px;background:var(--accent)"></span>${esc(pr.name)}${t.section ? " / " + esc(t.section) : ""}</span>`);
    }
    for (const g of t.tags || []) meta.push(`<span>@${esc(g)}</span>`);
    if (t.notes) meta.push(`<span class="faint">${esc(t.notes.split("\n")[0].slice(0, 60))}</span>`);
    const sel = ctx.selecting;
    const on = sel && ctx.selected && ctx.selected.has(t.id);
    const check = sel
      ? `<button class="check sq c-blue ${on ? "on" : ""}" data-sel="${t.id}" aria-label="Select">${icon("check")}</button>`
      : `<button class="check c-${color} ${t.done ? "on" : ""}" data-done="${t.id}" aria-label="${t.done ? "Reopen" : "Complete"}: ${esc(t.title)}">${icon("check")}</button>`;
    return `<div class="swipe" data-id="${t.id}" data-kind="task">
      <div class="under"><button class="del" data-act="delete">${icon("trash")}Delete</button></div>
      <div class="row ${t.done ? "done" : ""} ${ctx.sub ? "sub" : ""} ${on ? "selected" : ""}">
        ${check}
        <div class="row-body" data-open="${t.id}">
          <div class="row-title">${p < 4 ? `<span class="badge c-${color}" style="margin-right:7px;vertical-align:1px">P${p}</span>` : ""}${esc(t.title)}</div>
          ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}
        </div>
        ${sel ? "" : `<div class="tail"><button class="icon-btn hover-del" data-del="${t.id}" aria-label="Delete">${icon("trash", "sm")}</button></div>`}
      </div></div>`;
  }

  // ---- timers -------------------------------------------------------------------------------------
  const TKEY = "atom.timers";                       // {habitId: {day, start (ms) | 0, base (seconds done)}}
  const readTimers = () => { try { return JSON.parse(localStorage.getItem(TKEY) || "{}"); } catch (e) { return {}; } };
  const writeTimers = (t) => { try { localStorage.setItem(TKEY, JSON.stringify(t)); } catch (e) { /* */ } };
  function timerOf(h, k) {
    const t = readTimers()[h.id];
    return t && t.day === k ? t : null;
  }
  function secondsDone(h, k) {
    const t = timerOf(h, k);
    const logged = Model.value(Hub.habits.doc, h, k) * 60;
    if (!t) return logged;
    return t.base + (t.start ? (Date.now() - t.start) / 1000 : 0);
  }
  function toggleTimer(h, k) {
    const all = readTimers(), t = all[h.id] && all[h.id].day === k ? all[h.id] : null;
    const info = Model.habitInfo(h);
    if (t && t.start) {                              // pause: log the whole minutes done so far
      t.base += (Date.now() - t.start) / 1000; t.start = 0;
      all[h.id] = t; writeTimers(all);
      Hub.setHabit(h, k, Math.min(info.target, Math.floor(t.base / 60)));
      return "paused";
    }
    const base = t ? t.base : Model.value(Hub.habits.doc, h, k) * 60;
    if (base >= info.target * 60) return "done";
    all[h.id] = { day: k, start: Date.now(), base };
    writeTimers(all);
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
        if (!h) { delete all[id]; continue; }
        running++;
        const info = Model.habitInfo(h), secs = t.base + (Date.now() - t.start) / 1000, goal = info.target * 60;
        if (secs >= goal) {                          // finished: log it, stop, celebrate a little
          delete all[id]; writeTimers(all);
          Hub.setHabit(h, t.day, info.target);
          toast(`${h.name} done · ${info.target} min`);
          Kit.haptic([10, 40, 10]);
          continue;
        }
        for (const el of $$(`[data-timer="${id}"]`)) el.textContent = clockText(goal - secs);
        for (const el of $$(`[data-timer-ring="${id}"]`)) el.style.setProperty("--p", String(secs / goal));
      }
      if (!running) { clearInterval(tickTimer); tickTimer = null; }
    }, 250);
  }
  const clockText = (s) => { s = Math.max(0, Math.ceil(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  if (Object.values(readTimers()).some((t) => t.start)) setTimeout(ensureTick, 0);

  // ---- habit row ----------------------------------------------------------------------------------
  /* st: Model.habitToday(...) result (or null for a plain row), opts: {k, dismissible, showStreak} */
  function habitRow(h, st, opts = {}) {
    const k = opts.k || dkey(today());
    const doc = Hub.habits.doc, info = st ? st.info : Model.habitInfo(h);
    const color = nearestColor(h.color), v = Model.value(doc, h, k), done = v >= info.target;
    const optional = st && st.state === "optional", urgent = st && st.state === "urgent";
    const meta = [];
    if (info.time) meta.push(`<span>${icon("clock")}${esc(shortClock(info.time))}</span>`);
    if (info.mode === "count") meta.push(`<span class="${done ? "acc" : ""}">${fmtNum(v)} / ${fmtNum(info.target)}${info.unit ? " " + esc(info.unit) : ""}</span>`);
    if (info.sched === "quota" && st && st.q) {
      const q = st.q;
      meta.push(`<span class="${urgent ? "red" : ""}">${icon("target")}${q.done}/${q.target} this ${info.period}${urgent && !q.doneToday ? ` · ${q.daysLeft} day${q.daysLeft === 1 ? "" : "s"} left` : ""}</span>`);
    } else if (info.sched === "days") meta.push(`<span>${icon("repeat")}${info.days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => Kit.WD[d]).join(" ")}</span>`);
    if (opts.showStreak) {
      const s = Model.streaks(doc, h, today(), Hub.weekStart());
      if (s.current) meta.push(`<span class="acc">${icon("flame")}${s.current}${s.unit === "day" ? "d" : s.unit === "week" ? "w" : "mo"}</span>`);
    }
    let control;
    if (info.mode === "timer") {
      const t = timerOf(h, k), running = t && t.start, secs = done ? info.target * 60 : secondsDone(h, k);
      const p = Math.min(1, secs / (info.target * 60));
      control = `<button class="check ring c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" data-timer-ring="${h.id}" style="--p:${p}" aria-label="${running ? "Pause" : "Start"} ${esc(h.name)}">
          ${done ? icon("check") : icon(running ? "pause" : "play", "sm")}</button>`;
      meta.unshift(`<span class="${running ? "acc" : ""}">${icon("timer")}<span data-timer="${h.id}">${done ? `${info.target} min` : running ? clockText(info.target * 60 - secs) : `${Math.floor(secs / 60)}/${info.target} min`}</span></span>`);
    } else if (info.mode === "count") {
      control = `<button class="check ring c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" style="--p:${Math.min(1, v / info.target)}" aria-label="Add ${fmtNum(info.step)} to ${esc(h.name)}">${done ? icon("check") : icon("plus", "sm")}</button>`;
    } else {
      control = `<button class="check c-${color} ${done ? "on" : ""}" data-habit="${h.id}" data-day="${k}" aria-label="${done ? "Undo" : "Check"} ${esc(h.name)}">${icon("check")}</button>`;
    }
    const style = optional ? ' style="opacity:.55"' : "";
    const tail = optional && opts.dismissible
      ? `<div class="tail"><button class="icon-btn" data-dismiss="${h.id}" aria-label="Skip ${esc(h.name)} today" title="Skip today">${icon("x", "sm")}</button></div>`
      : info.mode === "count" && !done && v > 0 ? `<div class="tail"><button class="icon-btn" data-minus="${h.id}" data-day="${k}" aria-label="Take one off">${icon("minus", "sm")}</button></div>` : "";
    return `<div class="${optional ? "" : "swipe"}" data-id="${h.id}" data-kind="habit">
      ${optional ? "" : `<div class="under"><button class="alt" data-act="skip">${icon("moon")}Rest day</button></div>`}
      <div class="row ${done && info.mode === "check" ? "done" : ""} c-${color}"${style}>
        ${control}
        <div class="row-body" data-habit-open="${h.id}">
          <div class="row-title"><span class="c-${color}" style="display:inline-flex;vertical-align:-3px;margin-right:7px;color:var(--accent)">${habitIcon(h.icon, "sm")}</span>${esc(h.name)}${urgent ? ' <span class="badge c-red" style="margin-left:6px;vertical-align:1px">Today</span>' : ""}</div>
          ${meta.length ? `<div class="meta">${meta.join("")}</div>` : ""}
        </div>
        ${tail}
      </div></div>`;
  }

  /* clicks on habit rows anywhere: check / step / timer / minus / skip-today / rest day */
  function bindHabitRows(container, rerender) {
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
      const k = b.dataset.day || dkey(today()), info = Model.habitInfo(h);
      if (b.dataset.minus) { Hub.setHabit(h, k, Math.max(0, Model.value(Hub.habits.doc, h, k) - info.step)); rerender(); return; }
      if (info.mode === "timer" && Model.value(Hub.habits.doc, h, k) < info.target) {
        const r = toggleTimer(h, k);
        if (r === "running") toast(`${h.name}: ${info.target} min timer started`);
        rerender();
        return;
      }
      const r = Hub.tapHabit(h, k);
      rerender();
      if (r.done) toast(`${h.name} done`, () => { r.undo(); rerender(); });
    });
  }
  function restDay(h, k) {
    const before = (h.rest || []).slice();
    h.rest = [...new Set([...(h.rest || []), k])];
    Hub.saveHabit(h, `Rest day ${h.name} ${k}`);
    return { undo: () => { h.rest = before; Hub.saveHabit(h, "Undo rest day"); } };
  }

  /* a habit's quick sheet inside To-do or Calendar: what's logged, the streak, done / undo, rest day */
  function habitSheet(h, k, rerender) {
    if (!h) return;
    const doc = Hub.habits.doc, info = Model.habitInfo(h), v = Model.value(doc, h, k), s = Model.streaks(doc, h, today(), Hub.weekStart());
    const done = v >= info.target, c = nearestColor(h.color);
    Kit.openSheet(h.name, `<div class="stack c-${c}">
      <div class="meta" style="font-size:13px">${info.time ? `<span>${icon("clock")}${esc(shortClock(info.time))}</span>` : ""}<span class="acc">${icon("flame")}${s.current} streak · best ${s.best}</span>
        ${info.mode !== "check" ? `<span>${fmtNum(v)} / ${fmtNum(info.target)} ${esc(info.unit)}</span>` : ""}<span>${esc(dayLabel(k))}</span></div>
      ${h.description ? `<div class="muted">${esc(h.description)}</div>` : ""}
      <div style="display:flex;gap:8px"><button class="btn" id="hq-done" style="flex:1">${done ? "Undo" : "Mark done"}</button>
        <button class="btn ghost" id="hq-rest">${icon("moon", "sm")} Rest day</button></div></div>`, (el) => {
      Kit.$("#hq-done", el).onclick = () => {
        const r = Hub.setHabit(h, k, done ? 0 : info.target); Kit.closeSheet(); rerender();
        toast(done ? `${h.name} unchecked` : `${h.name} done`, () => { r.undo(); rerender(); });
      };
      Kit.$("#hq-rest", el).onclick = () => { const r = restDay(h, k); Kit.closeSheet(); rerender(); toast(`${h.name}: rest day`, () => { r.undo(); rerender(); }); };
    });
  }

  window.Widgets = { taskRow, habitRow, bindHabitRows, restDay, habitSheet, toggleTimer, timerOf, secondsDone, clockText, fmtNum };
})();
