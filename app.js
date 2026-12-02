/* ATOM Habits - check, amount and timer habits; daily, on set days or a flexible weekly / monthly
 * quota; streaks that rest days and freezes protect; heatmaps and 7-day / 30-day / all-time rates;
 * one quiet nudge for what's still open. Data: habits.json (ATOM reads and writes it too). */
(function () {
  "use strict";
  const { $, $$, esc, icon, habitIcon, dkey, parseKey, today, addDays, startOfWeek, WD, WDL, MON, shortClock, openSheet, closeSheet, toast, haptic, nearestColor } = Kit;

  let view = localStorage.getItem("hk.view") || "today";
  let day = dkey(today());                         // the day Today logs into (back-fill the last week)
  const doc = () => Hub.habits.doc;
  const tk = () => dkey(today());
  const ws = () => Hub.weekStart();
  const allHabits = () => Object.values(doc().habits).filter((h) => h && !h.deleted);
  const live = () => Hub.habitList();
  const pct = (x) => `${Math.round(x * 100)}`;

  // ---- chrome -----------------------------------------------------------------------------------
  const VIEWS = { today: ["Today", "sun"], all: ["Habits", "habits"], insights: ["Insights", "chart"] };
  function renderChrome() {
    const t = today();
    $("#tabbar").innerHTML = Object.entries(VIEWS).map(([id, [n, ic]]) => `<button data-view="${id}" class="${view === id ? "on" : ""}">${icon(ic)}${n}</button>`).join("");
    $("#title").textContent = $("#small").textContent = VIEWS[view][0];
    const left = live().map((h) => Model.habitToday(doc(), h, today(), ws())).filter((s) => s && (s.state === "due" || s.state === "urgent")).length;
    $("#eyebrow").textContent = `${WD[t.getDay()]} ${t.getDate()} ${MON[t.getMonth()]} · ${left ? `${left} to go` : "all done"}`;
  }

  // ---- heatmap ------------------------------------------------------------------------------------
  function heatmap(h, weeks, cell = 11, levelFn) {
    const t = today(), start = addDays(startOfWeek(t, ws()), -7 * (weeks - 1)), k0 = tk();
    const info = h ? Model.habitInfo(h) : null, born = h ? Model.firstDay(doc(), h) : null;
    let cells = "";
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i), k = dkey(d);
      if (d > t) { cells += `<i class="x"></i>`; continue; }
      if (born && d < born) { cells += `<i class="pre"></i>`; continue; }     // before the habit existed: not a miss
      if (info && info.rest.has(k)) { cells += `<i class="rest" title="${k} · rest day"></i>`; continue; }
      const l = levelFn ? levelFn(k, d) : Model.level(doc(), h, k, info);
      cells += `<i class="l${l}${k === k0 ? " today" : ""}" title="${k}"></i>`;
    }
    return `<div class="heat ${h ? "c-" + nearestColor(h.color) : "c-teal"}" style="--cell:${cell}px">${cells}</div>`;
  }
  const weeksFit = (px, cell = 11) => Math.max(8, Math.floor((px + 3) / (cell + 3)));
  const contentWidth = () => Math.min(560, innerWidth) - 32;

  // ---- Today --------------------------------------------------------------------------------------
  function statsStrip() {
    const hs = live(), t = today();
    const st = hs.map((h) => Model.habitToday(doc(), h, t, ws())).filter(Boolean);
    const doneN = st.filter((s) => s.state === "done").length, dueN = st.filter((s) => s.state !== "optional").length;
    const streaks = hs.map((h) => Model.streaks(doc(), h, t, ws()));
    const best = streaks.reduce((m, s) => Math.max(m, s.current), 0);
    const r7 = hs.length ? hs.reduce((s, h) => s + Model.rate(doc(), h, 7, t, ws()), 0) / hs.length : 0;
    const month = t.getFullYear() * 12 + t.getMonth();
    const frozen = hs.reduce((n, h) => n + Model.outcomes(doc(), h, t, ws()).filter((o) => o.r === "frozen" && o.month === month).length, 0);
    return `<div class="stats" style="margin-top:6px">
      <div class="stat c-blue">${icon("done", "glyph")}<div class="k">Done today</div><div class="v">${doneN}<small>/ ${dueN || doneN}</small></div></div>
      <div class="stat c-amber">${icon("flame", "glyph")}<div class="k">Best streak now</div><div class="v">${best}<small>days</small></div></div>
      <div class="stat c-violet">${icon("chart", "glyph")}<div class="k">7-day rate</div><div class="v">${pct(r7)}<small>%</small></div></div>
      <div class="stat c-teal">${icon("snow", "glyph")}<div class="k">Freezes this month</div><div class="v">${frozen}</div></div>
    </div>`;
  }
  function dayStrip() {
    const t = today();
    let html = "";
    for (let i = 6; i >= 0; i--) {
      const d = addDays(t, -i), k = dkey(d);
      const sts = live().map((h) => Model.habitToday(doc(), h, d, ws())).filter((s) => s && s.state !== "optional");
      const all = sts.length, done = sts.filter((s) => s.state === "done").length;
      html += `<button class="daypill ${k === day ? "on" : ""}" data-day="${k}" aria-label="${WDL[d.getDay()]} ${d.getDate()}">
        <span>${WD[d.getDay()][0]}</span><b class="mono">${d.getDate()}</b><i style="--p:${all ? done / all : 0}"></i></button>`;
    }
    return `<div class="days">${html}</div>`;
  }
  function renderToday() {
    const d = parseKey(day), isToday = day === tk(), dis = new Set(isToday ? Hub.dismissed() : []);
    const rows = live().map((h) => ({ h, st: Model.habitToday(doc(), h, d, ws()) })).filter((x) => x.st);
    const due = rows.filter((x) => x.st.state === "due" || x.st.state === "urgent")
      .sort((a, b) => (a.st.state === "urgent" ? -1 : 0) - (b.st.state === "urgent" ? -1 : 0) || (Model.mins(a.st.info.time) ?? 1e4) - (Model.mins(b.st.info.time) ?? 1e4));
    const flex = rows.filter((x) => x.st.state === "optional" && !dis.has(x.h.id));
    const done = rows.filter((x) => x.st.state === "done");
    const row = (x) => Widgets.habitRow(x.h, x.st, { k: day, dismissible: isToday, showStreak: true });
    if (!live().length) return `<div class="empty">${icon("habits")}<h3>No habits yet</h3><p>Start with one small thing you want to do most days.</p>
      <div style="margin-top:18px"><button class="btn" data-new>${icon("plus", "sm")} New habit</button></div></div>`;
    let html = statsStrip() + dayStrip();
    const n = isToday && Model.nudge(doc(), live(), new Date(), ws());
    if (n) html += `<div class="nudge">${icon("bell")}<div>${esc(n.text)}</div></div>`;
    const label = isToday ? "Due today" : `Due ${WDL[d.getDay()]}`;
    if (due.length) html += `<div class="section-label"><span>${label}</span><span class="count">${due.length}</span></div><div class="list">${due.map(row).join("")}</div>`;
    if (flex.length) html += `<div class="section-label"><span>Flexible</span><span class="count">${flex.length}</span><span class="grow"></span><span class="faint" style="font-size:12px">optional today</span></div><div class="list">${flex.map(row).join("")}</div>`;
    if (done.length) html += `<div class="section-label"><span>Done</span><span class="count">${done.length}</span></div><div class="list">${done.map(row).join("")}</div>`;
    if (!due.length && !flex.length && !done.length) html += `<div class="empty">${icon("moon")}<h3>Nothing scheduled</h3><p>A rest day, or everything's on other days.</p></div>`;
    return html;
  }

  // ---- all habits ---------------------------------------------------------------------------------
  function card(h) {
    const t = today(), s = Model.streaks(doc(), h, t, ws()), info = Model.habitInfo(h), c = nearestColor(h.color);
    const freq = info.sched === "quota" ? `${info.quota}× / ${info.period}` : info.sched === "days" ? info.days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => WD[x]).join(" ") : "Daily";
    const what = info.mode === "count" ? `${Widgets.fmtNum(info.target)} ${esc(info.unit || "times")}` : info.mode === "timer" ? `${info.target} min` : "";
    const st = Model.habitToday(doc(), h, t, ws());
    return `<article class="card hcard c-${c}" data-detail="${h.id}">
      <div class="hhead">
        <div class="ibox">${habitIcon(h.icon)}</div>
        <div style="flex:1;min-width:0"><div class="hname">${esc(h.name)}</div>
          <div class="meta"><span>${icon("repeat")}${freq}</span>${what ? `<span>${icon(info.mode === "timer" ? "timer" : "target")}${what}</span>` : ""}${info.time ? `<span>${icon("clock")}${shortClock(info.time)}</span>` : ""}
            <span class="acc">${icon("flame")}${s.current}</span><span>best ${s.best}</span></div></div>
        ${st ? `<div onclick="event.stopPropagation()">${Widgets.habitRow(h, st, {}).match(/<button class="check[\s\S]*?<\/button>/)[0]}</div>` : ""}
      </div>
      <div class="hheat">${heatmap(h, weeksFit(contentWidth() - 30))}</div>
    </article>`;
  }
  function renderAll() {
    const hs = live(), archived = allHabits().filter((h) => h.archived);
    if (!hs.length) return `<div class="empty">${icon("habits")}<h3>No habits yet</h3><p>Tap + to add your first one.</p></div>`;
    return `<div class="cards">${hs.map(card).join("")}</div>` +
      (archived.length ? `<div class="section-label"><span>Archived</span><span class="count">${archived.length}</span></div>
        <div class="list">${archived.map((h) => `<div class="kv tap" data-detail="${h.id}"><span>${esc(h.name)}</span><span class="v">${icon("right", "sm")}</span></div>`).join("")}</div>` : "");
  }

  // ---- insights -----------------------------------------------------------------------------------
  function renderInsights() {
    const hs = live(), t = today();
    if (!hs.length) return `<div class="empty">${icon("chart")}<h3>Nothing to measure yet</h3><p>Insights fill in as you check habits off.</p></div>`;
    const avg = (n) => hs.reduce((s, h) => s + Model.rate(doc(), h, n, t, ws()), 0) / hs.length;
    const combined = (k, d) => {
      const sts = hs.map((h) => ({ h, info: Model.habitInfo(h) })).filter(({ h, info }) => Model.scheduledOn(h, d, info) && !info.rest.has(k) && Model.firstDay(doc(), h) <= d);
      if (!sts.length) return 0;
      const f = sts.filter(({ h, info }) => Model.doneOn(doc(), h, k, info)).length / sts.length;
      return f <= 0 ? 0 : f < 0.34 ? 1 : f < 0.67 ? 2 : f < 1 ? 3 : 4;
    };
    const rows = hs.map((h) => {
      const s = Model.streaks(doc(), h, t, ws());
      return `<div class="irow c-${nearestColor(h.color)}" data-detail="${h.id}"><span class="iname"><span style="color:var(--accent);display:flex">${habitIcon(h.icon, "sm")}</span>${esc(h.name)}</span>
        <span class="mono">${s.current}</span><span class="mono">${s.best}</span>
        <span class="mono">${pct(Model.rate(doc(), h, 7, t, ws()))}%</span><span class="mono">${pct(Model.rate(doc(), h, 30, t, ws()))}%</span><span class="mono">${pct(Model.rate(doc(), h, null, t, ws()))}%</span></div>`;
    }).join("");
    return `<div class="stats" style="margin-top:6px">
        <div class="stat c-blue">${icon("chart", "glyph")}<div class="k">Last 7 days</div><div class="v">${pct(avg(7))}<small>%</small></div></div>
        <div class="stat c-violet">${icon("calendar", "glyph")}<div class="k">Last 30 days</div><div class="v">${pct(avg(30))}<small>%</small></div></div>
        <div class="stat c-amber">${icon("target", "glyph")}<div class="k">All time</div><div class="v">${pct(avg(null))}<small>%</small></div></div>
        <div class="stat c-teal">${icon("flame", "glyph")}<div class="k">Longest streak</div><div class="v">${hs.reduce((m, h) => Math.max(m, Model.streaks(doc(), h, t, ws()).best), 0)}</div></div>
      </div>
      <div class="section-label"><span>Every habit, together</span></div>
      <div class="card" style="padding:14px;overflow:hidden">${heatmap(null, weeksFit(contentWidth() - 30), 11, combined)}
        <div class="legend"><span>Less</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>More</span></div></div>
      <div class="section-label"><span>By habit</span></div>
      <div class="card itable"><div class="irow ihead"><span>Habit</span><span>Streak</span><span>Best</span><span>7d</span><span>30d</span><span>All</span></div>${rows}</div>`;
  }

  function render() {
    renderChrome();
    $("#page").innerHTML = view === "all" ? renderAll() : view === "insights" ? renderInsights() : renderToday();
  }

  // ---- detail -------------------------------------------------------------------------------------
  function detail(id) {
    const h = doc().habits[id];
    if (!h) return;
    const t = today(), s = Model.streaks(doc(), h, t, ws()), info = Model.habitInfo(h), c = nearestColor(h.color);
    const restUpcoming = [...info.rest].filter((k) => k >= tk()).sort();
    openSheet(h.name, `
      <div class="stack c-${c}">
        ${h.description ? `<div class="muted" style="margin-top:-4px">${esc(h.description)}</div>` : ""}
        <div class="stats">
          <div class="stat c-${c}">${icon("flame", "glyph")}<div class="k">Current</div><div class="v">${s.current}<small>${s.unit === "day" ? "days" : s.unit + "s"}</small></div></div>
          <div class="stat c-${c}">${icon("target", "glyph")}<div class="k">Longest</div><div class="v">${s.best}</div></div>
          <div class="stat c-${c}">${icon("chart", "glyph")}<div class="k">Last 7 days</div><div class="v">${pct(Model.rate(doc(), h, 7, t, ws()))}<small>%</small></div></div>
          <div class="stat c-${c}">${icon("calendar", "glyph")}<div class="k">Last 30 days</div><div class="v">${pct(Model.rate(doc(), h, 30, t, ws()))}<small>%</small></div></div>
        </div>
        <div class="card" style="padding:12px;overflow:hidden">${heatmap(h, weeksFit(Math.min(484, innerWidth - 60), 10), 10)}
          <div class="legend"><span class="mono">All time ${pct(Model.rate(doc(), h, null, t, ws()))}%</span></div></div>
        <div class="list">
          <div class="kv"><span style="display:flex;gap:10px;align-items:center">${icon("snow")}Streak freezes</span>
            <span style="display:flex;align-items:center;gap:6px"><button class="icon-btn boxed" style="width:30px;height:30px" data-fz="-1">${icon("minus", "sm")}</button>
              <span class="mono" id="fz">${info.freezes}/mo</span><button class="icon-btn boxed" style="width:30px;height:30px" data-fz="1">${icon("plus", "sm")}</button></span></div>
          <div class="kv"><span style="display:flex;gap:10px;align-items:center">${icon("moon")}Rest days</span>
            <span style="display:flex;align-items:center;gap:8px"><span class="v">${restUpcoming.length ? restUpcoming.slice(0, 3).map((k) => Kit.dayLabel(k)).join(", ") + (restUpcoming.length > 3 ? "…" : "") : "None planned"}</span></span></div>
          <form class="kv" id="rest-form"><input class="input mono" type="date" id="rest-day" min="${tk()}" style="height:36px;flex:1"><button class="btn sm ghost">Plan rest day</button></form>
        </div>
        <div class="help">A rest day doesn't count against the streak (or the week's quota). Freezes forgive a missed ${info.sched === "quota" ? info.period : "day"} automatically, up to the number a month you set.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" data-edit style="flex:1">${icon("edit", "sm")} Edit</button>
          <button class="btn ghost" data-archive>${h.archived ? "Unarchive" : "Archive"}</button>
          <button class="btn danger" data-delete>${icon("trash", "sm")}</button>
        </div>
      </div>`, (el) => {
      el.onclick = (e) => {
        const fz = e.target.closest("[data-fz]");
        if (fz) { h.freezes = Math.max(0, Math.min(8, info.freezes + +fz.dataset.fz)); info.freezes = h.freezes; Hub.saveHabit(h, `Freezes ${h.name}`); $("#fz", el).textContent = `${h.freezes}/mo`; render(); }
        if (e.target.closest("[data-edit]")) edit(h.id);
        if (e.target.closest("[data-archive]")) { h.archived = !h.archived; Hub.saveHabit(h, `${h.archived ? "Archive" : "Unarchive"} ${h.name}`); closeSheet(); render(); }
        const del = e.target.closest("[data-delete]");
        if (del) {
          if (!del.dataset.armed) { del.dataset.armed = "1"; del.textContent = "Delete for good"; return; }
          const copy = JSON.parse(JSON.stringify(h)), days = JSON.parse(JSON.stringify(doc().days[h.id] || {}));
          Hub.habits.change((d) => { d.habits[h.id] = { id: h.id, deleted: true, updatedAt: Date.now() }; }, `Delete ${h.name}`);
          closeSheet(); render();
          toast(`Deleted ${h.name}`, () => { Hub.habits.change((d) => { d.habits[h.id] = Object.assign(copy, { updatedAt: Date.now() }); d.days[h.id] = Object.assign(d.days[h.id] || {}, days); }, "Undo delete"); render(); });
        }
      };
      $("#rest-form", el).onsubmit = (e) => {
        e.preventDefault();
        const k = $("#rest-day", el).value; if (!k) return;
        const r = Widgets.restDay(h, k); closeSheet(); render();
        toast(`Rest day: ${Kit.dayLabel(k)}`, () => { r.undo(); render(); });
      };
    });
  }

  // ---- editor -------------------------------------------------------------------------------------
  function edit(id) {
    const ex = id && doc().habits[id];
    const h = ex ? JSON.parse(JSON.stringify(ex)) : { id: Hub.uid("h"), name: "", description: "", icon: "star", color: "blue", type: "build",
      goal: { period: "none", count: 1 }, perDay: 1, archived: false, order: live().length, createdAt: Date.now() };
    const info = Model.habitInfo(h);
    const f = { mode: info.mode, target: info.target, unit: info.unit, step: info.step, sched: info.sched, days: info.days.length ? info.days.slice() : [1, 3, 5],
                period: info.period === "month" ? "month" : "week", quota: info.quota, time: info.time, color: nearestColor(h.color), icon: h.icon };
    const iconGrid = (q = "") => Kit.habitIconNames().filter((n) => !q || n.includes(q.toLowerCase())).slice(0, 96)
      .map((n) => `<button type="button" class="ipick ${n === f.icon ? "on" : ""}" data-icon="${n}" title="${n}">${habitIcon(n)}</button>`).join("");
    const modeFields = () => f.mode === "count" ? `<div class="row-fields three">
          <label class="field"><span>Goal a day</span><input class="input mono" id="f-target" inputmode="decimal" value="${Widgets.fmtNum(f.target)}"></label>
          <label class="field"><span>Unit</span><input class="input" id="f-unit" value="${esc(f.unit)}" placeholder="e.g. L"></label>
          <label class="field"><span>Each tap adds</span><input class="input mono" id="f-step" inputmode="decimal" value="${Widgets.fmtNum(f.step)}"></label></div>`
      : f.mode === "timer" ? `<label class="field"><span>Minutes a day</span><input class="input mono" id="f-target" inputmode="numeric" value="${f.target}"></label>` : "";
    const schedFields = () => f.sched === "days"
      ? `<div class="chips" id="f-days">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button type="button" class="chip c-${f.color} ${f.days.includes(d) ? "on" : ""}" data-d="${d}">${WD[d]}</button>`).join("")}</div>`
      : f.sched === "quota" ? `<div style="display:flex;align-items:center;gap:10px"><button type="button" class="icon-btn boxed" data-q="-1">${icon("minus", "sm")}</button>
          <span class="mono" style="font-size:16px;min-width:22px;text-align:center" id="f-quota">${f.quota}</span><button type="button" class="icon-btn boxed" data-q="1">${icon("plus", "sm")}</button>
          <span class="muted">times a</span><div class="seg" id="f-period"><button type="button" data-p="week" class="${f.period === "week" ? "on" : ""}">week</button><button type="button" data-p="month" class="${f.period === "month" ? "on" : ""}">month</button></div></div>
          <div class="help" style="margin-top:8px">Any days you like. It shows as optional until the days left only just fit what's left to do - then it's due.</div>` : "";
    openSheet(ex ? "Edit habit" : "New habit", `
      <div class="stack">
        <div style="display:flex;gap:10px;align-items:flex-end">
          <button type="button" class="ibox big c-${f.color}" id="f-iconbtn" aria-label="Choose icon">${habitIcon(f.icon, "lg")}</button>
          <label class="field" style="flex:1"><span>Name</span><input class="input" id="f-name" value="${esc(h.name)}" placeholder="Read, Water, Run…" maxlength="60" autofocus></label>
        </div>
        <div id="f-icons" hidden><input class="input" id="f-isearch" placeholder="Search icons" style="margin-bottom:8px"><div class="igrid" id="f-igrid">${iconGrid()}</div></div>
        <label class="field"><span>Note</span><input class="input" id="f-desc" value="${esc(h.description || "")}" placeholder="Optional" maxlength="120"></label>
        <div class="field"><span>Colour</span><div class="swatches" id="f-color">${Kit.COLORS.map((c) => `<button type="button" class="swatch c-${c} ${f.color === c ? "on" : ""}" data-c="${c}" aria-label="${c}">${icon("check", "sm")}</button>`).join("")}</div></div>
        <div class="field"><span>Track it by</span><div class="seg full" id="f-mode">
          <button type="button" data-m="check" class="${f.mode === "check" ? "on" : ""}">Check off</button><button type="button" data-m="count" class="${f.mode === "count" ? "on" : ""}">Amount</button><button type="button" data-m="timer" class="${f.mode === "timer" ? "on" : ""}">Timer</button></div></div>
        <div id="f-modefields">${modeFields()}</div>
        <div class="field"><span>How often</span><div class="seg full" id="f-sched">
          <button type="button" data-s="daily" class="${f.sched === "daily" ? "on" : ""}">Every day</button><button type="button" data-s="days" class="${f.sched === "days" ? "on" : ""}">Set days</button><button type="button" data-s="quota" class="${f.sched === "quota" ? "on" : ""}">X per week</button></div></div>
        <div id="f-schedfields">${schedFields()}</div>
        <label class="field"><span>Time of day (shows on your calendar)</span><input class="input mono" type="time" id="f-time" value="${esc(f.time)}"></label>
      </div>`, (el) => {
      el.querySelector(".sheet-head h2").insertAdjacentHTML("afterend", `<button class="btn sm" id="f-save">${ex ? "Save" : "Add"}</button>`);

      const refresh = () => { $("#f-modefields", el).innerHTML = modeFields(); $("#f-schedfields", el).innerHTML = schedFields(); };
      const read = () => {
        const tg = $("#f-target", el); if (tg) f.target = Math.max(0.01, parseFloat(tg.value.replace(",", ".")) || 1);
        const u = $("#f-unit", el); if (u) f.unit = u.value.trim();
        const s = $("#f-step", el); if (s) f.step = Math.max(0.01, parseFloat(s.value.replace(",", ".")) || 1);
      };
      el.addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b) return;
        if (b.id === "f-iconbtn") { $("#f-icons", el).hidden = !$("#f-icons", el).hidden; return; }
        if (b.dataset.icon) { f.icon = b.dataset.icon; $("#f-iconbtn", el).innerHTML = habitIcon(f.icon, "lg"); $$(".ipick", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
        if (b.dataset.c) { f.color = b.dataset.c; $$(".swatch", el).forEach((x) => x.classList.toggle("on", x === b)); $("#f-iconbtn", el).className = `ibox big c-${f.color}`; read(); refresh(); return; }
        if (b.dataset.m) { read(); f.mode = b.dataset.m; if (f.mode === "timer" && f.target < 2) f.target = 10; if (f.mode === "count" && f.target < 2) { f.target = 2; f.step = 1; } $$("#f-mode button", el).forEach((x) => x.classList.toggle("on", x === b)); refresh(); return; }
        if (b.dataset.s) { read(); f.sched = b.dataset.s; $$("#f-sched button", el).forEach((x) => x.classList.toggle("on", x === b)); refresh(); return; }
        if (b.dataset.d) { const d = +b.dataset.d; f.days = f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d]; b.classList.toggle("on"); return; }
        if (b.dataset.q) { f.quota = Math.max(1, Math.min(f.period === "week" ? 7 : 31, f.quota + +b.dataset.q)); $("#f-quota", el).textContent = f.quota; return; }
        if (b.dataset.p) { f.period = b.dataset.p; $$("#f-period button", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
      });
      $("#f-isearch", el).oninput = (e) => { $("#f-igrid", el).innerHTML = iconGrid(e.target.value.trim()); };
      $("#f-save", el).onclick = () => {
        read();
        const name = $("#f-name", el).value.trim();
        if (!name) { $("#f-name", el).focus(); return; }
        if (f.sched === "days" && !f.days.length) { toast("Pick at least one day"); return; }
        Object.assign(h, { name, description: $("#f-desc", el).value.trim(), icon: f.icon, color: f.color, mode: f.mode, unit: f.mode === "count" ? f.unit : f.mode === "timer" ? "min" : "",
          step: f.mode === "count" ? f.step : f.mode === "timer" ? 5 : 1, perDay: f.mode === "check" ? 1 : f.target, sched: f.sched, days: f.sched === "days" ? f.days.slice().sort() : [],
          goal: f.sched === "quota" ? { period: f.period, count: f.quota } : { period: f.sched === "daily" ? "day" : "none", count: 1 }, time: $("#f-time", el).value || "",
          dur: f.mode === "timer" ? f.target : h.dur || 15 });
        Hub.saveHabit(h, `${ex ? "Edit" : "Add"} ${name}`);
        closeSheet(); render(); toast(ex ? "Saved" : `Added ${name}`);
      };
    });
  }

  // ---- reminders: one consolidated notification while the app is open (or in a background tab) --
  const RKEY = "hk.remind";
  function remindersOn() { try { return localStorage.getItem(RKEY) === "1" && "Notification" in window && Notification.permission === "granted"; } catch (e) { return false; } }
  function checkReminder() {
    if (!remindersOn()) return;
    const n = Model.nudge(doc(), live(), new Date(), ws());
    if (!n) return;
    const key = `hk.reminded.${tk()}`, seen = localStorage.getItem(key);
    if (seen === n.text) return;
    try { localStorage.setItem(key, n.text); } catch (e) { /* */ }
    const opts = { body: n.text, tag: "atom-habits", icon: "icon-192.png" };
    if (navigator.serviceWorker && navigator.serviceWorker.controller) navigator.serviceWorker.ready.then((r) => r.showNotification("Habits", opts)).catch(() => {});
    else try { new Notification("Habits", opts); } catch (e) { /* */ }
  }

  function settings() {
    const s = doc().settings;
    Hub.settingsSheet({ extra: `
      <div class="stack">
        <div class="section-label" style="margin:6px 2px -4px">Habits</div>
        <div class="kv card" style="padding:10px 12px"><span>Week starts on</span><div class="seg" id="s-ws"><button data-w="1" class="${s.weekStart === 0 ? "" : "on"}">Monday</button><button data-w="0" class="${s.weekStart === 0 ? "on" : ""}">Sunday</button></div></div>
        <div class="kv card" style="padding:10px 12px"><span>Reminders</span><button class="btn sm ${remindersOn() ? "ghost" : ""}" id="s-remind">${remindersOn() ? "On" : "Turn on"}</button></div>
        <div class="help">One note at a time ("You still haven't logged Reading before bed"), half an hour after a habit's time, or in the evening for habits without one. A web app can only show it while it's open or in a background tab.</div>
        <div style="display:flex;gap:8px"><button class="btn ghost sm" id="s-export">${icon("download", "sm")} Export</button><label class="btn ghost sm">${icon("upload", "sm")} Import<input type="file" id="s-import" accept="application/json" hidden></label></div>
      </div>`, mount: (el) => {
      $("#s-ws", el).onclick = (e) => { const b = e.target.closest("[data-w]"); if (!b) return; Hub.habits.change((d) => { d.settings.weekStart = +b.dataset.w; d.settings.updatedAt = Date.now(); }, "Settings"); $$("#s-ws button", el).forEach((x) => x.classList.toggle("on", x === b)); render(); };
      $("#s-remind", el).onclick = async (e) => {
        if (remindersOn()) { localStorage.setItem(RKEY, "0"); e.target.textContent = "Turn on"; e.target.classList.remove("ghost"); return; }
        if (!("Notification" in window)) { toast("This browser can't show notifications"); return; }
        const p = await Notification.requestPermission();
        if (p === "granted") { localStorage.setItem(RKEY, "1"); e.target.textContent = "On"; e.target.classList.add("ghost"); checkReminder(); } else toast("Notifications are blocked for this app");
      };
      $("#s-export", el).onclick = () => Kit.exportJSON(doc(), "habits");
      $("#s-import", el).onchange = async (e) => {
        const file = e.target.files[0]; if (!file) return;
        try { const d = JSON.parse(await file.text()); await Hub.habits.replaceAll(HabitSync.merge(doc(), d)); closeSheet(); render(); toast("Imported and merged"); }
        catch (err) { toast("That file isn't a habits export"); }
      };
    } });
  }

  // ---- wiring -------------------------------------------------------------------------------------
  function setView(v) { view = v; try { localStorage.setItem("hk.view", v); } catch (e) { /* */ } render(); scrollTo({ top: 0 }); }
  function bind() {
    $("#btn-add").innerHTML = icon("plus");
    $("#btn-settings").innerHTML = icon("settings");
    $("#btn-add").onclick = () => edit(null);
    $("#btn-settings").onclick = settings;
    const page = $("#page");
    Widgets.bindHabitRows(page, render);
    Kit.bindSwipes(page, (id, act) => {
      const h = doc().habits[id];
      if (!h) return;
      const r = Widgets.restDay(h, day);
      render(); toast(`${h.name}: rest day`, () => { r.undo(); render(); });
    });
    document.addEventListener("click", (e) => {
      const v = e.target.closest("[data-view]"); if (v) return setView(v.dataset.view);
      if (e.target.closest("[data-new]")) return edit(null);
      const dp = e.target.closest(".daypill"); if (dp) { day = dp.dataset.day; return render(); }
      const d = e.target.closest("[data-detail], [data-habit-open]");
      if (d && !e.target.closest("[data-habit]")) return detail(d.dataset.detail || d.dataset.habitOpen);
    });
    let lastW = innerWidth;
    addEventListener("resize", () => { if (Math.abs(innerWidth - lastW) > 40) { lastW = innerWidth; if (view !== "today") render(); } });
    let today0 = tk();
    setInterval(() => { if (tk() !== today0) { today0 = tk(); day = today0; render(); } checkReminder(); }, 60000);
  }

  bind();
  Hub.init("habits", (app, statusOnly) => { if (statusOnly) { renderChrome(); return; } if (app === "habits" && !Kit.sheetOpen) render(); });
  render();
  Kit.loadHabitIcons();
  Kit.onHabitIcons(render);
  Kit.registerSW();
  setTimeout(checkReminder, 3000);
  if (/[?&]open=/.test(location.search)) { const id = new URLSearchParams(location.search).get("open"); setTimeout(() => detail(id), 300); }
})();
