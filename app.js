/* ATOM Habits - check, amount and timer habits, and habits to quit; daily, on set days or a flexible
 * weekly / monthly quota; streaks that rest days and a freeze ledger protect; a year of heatmap you can
 * tap to back-fill any day, plan rest, use a freeze or write a note; routines (stacks) that run their
 * habits in order; insights by weekday, trend and habit pairs. Data: habits.json (ATOM reads and writes
 * it too). The rules live in model.js (web/kit), so To-do, Calendar and ATOM agree with this app. */
(function () {
/* app.js 1/3: progress and today - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  "use strict";
  const { $, $$, esc, icon, habitIcon, dkey, parseKey, addDays, startOfWeek, WD, WDL, MON, shortClock, openSheet, closeSheet, toast, nearestColor } = Kit;

  const today = () => Model.todayDate();                 // night-owl aware (Settings -> Day ends at)
  const tk = () => dkey(today());
  let view = localStorage.getItem("hk.view") || "today";
  if (view === "settings") view = "today";               // older builds could save Settings as the view
  let day = tk();                                         // the day Today logs into (back-fill the last week)
  let reorder = false;                                    // Habits tab: move cards up / down
  let sheetPaint = null;                                  // an open sheet that redraws when the data changes
  const doc = () => Hub.habits.doc;
  const ws = () => Hub.weekStart();
  const allHabits = () => Object.values(doc().habits).filter((h) => h && !h.deleted);
  const live = () => Hub.habitList();
  const pct = (x) => (x == null ? "–" : `${Math.round(x * 100)}`);
  const pctSuffix = (x) => (x == null ? "" : "<small>%</small>");
  const BUCKET = { morning: "Morning", afternoon: "Afternoon", evening: "Evening", anytime: "Any time" };
  const fmt = (v) => Widgets.fmtNum(v);

  // ---- progress layer: XP, the daily goal, streak tiers, celebrations - drawn in the kit's Apple style ----------
  /* Derived from the log at render time, never stored in habits.json, so ATOM, To-do and Calendar read exactly the
     data they always did. */
  const HEX = { blue: "#8692D6", violet: "#9B86D6", amber: "#C8AE6E", teal: "#78B8A8", red: "#D46A6A" };
  const ALL5 = [HEX.red, HEX.teal, HEX.violet, HEX.amber, HEX.blue];
  const XP_PER = 10;
  const FLAME = (cls = "") => icon("flame", cls);
  const TROPHY = `<svg class="i trophy" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10v5a5 5 0 0 1-10 0zM7 5.5H4v1.5a3 3 0 0 0 3 3M17 5.5h3v1.5a3 3 0 0 1-3 3M12 13.5v3.5M8 20.5h8l-1-3.5H9z"/></svg>`;
  const unitShort = (s) => (s.unit === "day" ? "" : s.unit === "week" ? "w" : "mo");
  /* did a freeze (or one used by hand) keep this streak alive in the last week? */
  function frozeRecently(h, t) {
    const edge = dkey(addDays(t, -7));
    return Model.outcomes(doc(), h, t, ws()).some((o) => o.r === "frozen" && o.key >= edge);
  }
  /* the streak badge by a name: gold 1-6, coral from 7, coral and bold from 30; a snowflake when a freeze saved it */
  function streakBadge(h, s, t = today()) {
    if (!s.current) return "";
    const tier = s.current >= 30 ? "crown" : s.current >= 7 ? "blaze" : "warm";
    const ice = frozeRecently(h, t) ? `<span class="sb-ice" title="A freeze kept this streak">${icon("snow")}</span>` : "";
    return `<span class="sbadge ${tier}" title="${s.current} ${Model.unitLabel(s.unit, s.current)} streak">${FLAME()}<b class="mono">${s.current}${unitShort(s)}</b>${ice}</span>`;
  }
  /* the flame evolves with the streak: Spark 1, Flame 3, Blaze 7, Inferno 30, Legend 100 */
  const TIERS = [[1, "Spark"], [3, "Flame"], [7, "Blaze"], [30, "Inferno"], [100, "Legend"]];
  const flameTier = (n) => TIERS.reduce((t, [min], i) => (n >= min ? i + 1 : t), 0);
  const bestStreak = () => {
    let best = 0, unit = "day";
    for (const h of live()) { const st = Model.streaks(doc(), h, today(), ws()); if (st.current > best) { best = st.current; unit = st.unit; } }
    return { n: best, unit };
  };
  /* today's quest: the due (not optional, not quit) habits and how many are done */
  function questToday() {
    const t = today();
    const st = live().map((h) => Model.habitToday(doc(), h, t, ws())).filter((s) => s && !s.quit);
    const doneN = st.filter((s) => s.state === "done").length, dueN = st.filter((s) => s.state !== "optional").length;
    return { doneN, dueN, full: dueN > 0 && doneN >= dueN };
  }
  const dueLeft = () => live().map((h) => Model.habitToday(doc(), h, today(), ws())).filter((s) => s && (s.state === "due" || s.state === "urgent")).length;

  // ---- sound: two or four short notes from oscillators (no audio files ship); Settings can mute them ----
  const sfxOn = () => { try { return localStorage.getItem("hk.sfx") !== "0"; } catch (e) { return true; } };
  let actx = null;
  function chime(notes, gap = 0.075) {
    if (!sfxOn()) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state === "suspended") actx.resume();
      const t0 = actx.currentTime + 0.01;
      notes.forEach((f, i) => {
        const o = actx.createOscillator(), g = actx.createGain(), at = t0 + i * gap;
        o.type = i === notes.length - 1 ? "sine" : "triangle";
        o.frequency.setValueAtTime(f, at);
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.11, at + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, at + (i === notes.length - 1 ? 0.42 : 0.2));
        o.connect(g).connect(actx.destination);
        o.start(at); o.stop(at + 0.45);
      });
    } catch (e) { /* blocked or unsupported: stay silent */ }
  }
  const SND = { step: [659.25, 987.77], done: [523.25, 659.25, 783.99, 1046.5], goal: [523.25, 659.25, 783.99, 1046.5, 1318.5], slip: [329.63, 261.63] };

  // ---- particles: a fixed layer outside #page, so a re-render never wipes a burst mid-flight ----------
  const FX = (() => {
    let layer = null;
    const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
    const host = () => {
      if (layer && layer.isConnected) return layer;
      layer = document.createElement("div"); layer.id = "fx-layer"; layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer); return layer;
    };
    const add = (cls, x, y, css = "") => { const n = document.createElement("i"); n.className = cls; n.style.cssText = `left:${x}px;top:${y}px;${css}`; host().appendChild(n); return n; };
    /* confetti pills, four-point sparkles and dots, thrown out with drag and pulled down by gravity */
    function burst(x, y, colors, n = 12, power = 1, ms = 620) {
      if (calm()) return;
      for (let i = 0; i < n; i++) {
        const shape = ["pill", "spark", "dot"][i % 3], c = colors[i % colors.length];
        const a = (i / n) * Math.PI * 2 + Math.random() * 0.5, v = (70 + Math.random() * 70) * power;
        const vx = Math.cos(a) * v, vy = Math.sin(a) * v - 60 * power, spin = (Math.random() - 0.5) * 540;
        const p = add(`fx-p ${shape}`, x, y, `background:${c}`);
        const frames = [];
        for (let s = 0; s <= 6; s++) {
          const f = s / 6, drag = 1 - Math.pow(1 - f, 2.2);
          frames.push({ transform: `translate(${vx * drag}px, ${vy * drag + 140 * power * f * f}px) rotate(${spin * f}deg) scale(${1 - f * 0.55})`, opacity: f < 0.6 ? 1 : 1 - (f - 0.6) / 0.4 });
        }
        p.animate(frames, { duration: ms + Math.random() * 160, easing: "linear", fill: "forwards" }).onfinish = () => p.remove();
      }
    }
    function ring(x, y, color) {
      if (calm()) return;
      const r = add("fx-ring", x, y, `border-color:${color}`);
      r.animate([{ transform: "translate(-50%,-50%) scale(.4)", opacity: 0.9 }, { transform: "translate(-50%,-50%) scale(2.1)", opacity: 0 }],
        { duration: 520, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" }).onfinish = () => r.remove();
    }
    function float(x, y, text, cls = "") {
      const f = add(`fx-xp ${cls}`, x, y); f.textContent = text;
      f.animate([{ transform: "translate(-50%,-50%) translateY(0) scale(.6)", opacity: 0 }, { transform: "translate(-50%,-50%) translateY(-14px) scale(1.08)", opacity: 1, offset: 0.25 },
        { transform: "translate(-50%,-50%) translateY(-28px) scale(1)", opacity: 0 }], { duration: calm() ? 900 : 1000, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }).onfinish = () => f.remove();
    }
    return { burst, ring, float, host, calm };
  })();
  const centre = (el) => { const r = el.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  /* a check-in landed: pop, ring, +XP (or the streak at a milestone), a chime */
  function celebrate(el, h, r) {
    if (!el || !h) return;
    const [x, y] = centre(el), c = HEX[nearestColor(h.color)] || HEX.teal;
    if (r && r.slipped) { chime(SND.slip, 0.09); return; }
    if (r && r.done) {
      const s = Model.streaks(doc(), h, today(), ws());
      FX.burst(x, y, [c, HEX.amber, HEX.teal], 13);
      FX.ring(x, y, c);
      const mile = s.current >= 3 && (s.current % 7 === 0 || [3, 5, 10, 30, 50, 100, 365].includes(s.current));
      FX.float(x, y - 24, mile ? `STREAK ${s.current}!` : `+${XP_PER} XP`, mile ? "streak" : "");
      Kit.haptic([10, 30, 14]); chime(SND.done, 0.07);
      bumpIcon(h.id);
    } else if (r && typeof r === "object" && r.value > 0) {
      FX.burst(x, y, [c, HEX.amber], 6, 0.6, 480); chime(SND.step, 0.08);
    } else if (r === "running") { FX.ring(x, y, HEX.blue); chime([659.25], 0); }
  }
  function bumpIcon(id) {
    for (const el of $$(`[data-detail="${id}"] .ibox, [data-id="${id}"] .hicon`)) { el.classList.remove("fx-bump"); void el.offsetWidth; el.classList.add("fx-bump"); }
  }
  /* ---- full-screen celebrations: a plain black page, one at a time, Continue moves on ---- */
  const fullQ = [];
  function showFull(build) { fullQ.push(build); if (fullQ.length === 1) nextFull(); }
  function nextFull() {
    const build = fullQ[0]; if (!build) return;
    const el = document.createElement("div");
    el.className = "celebrate"; el.setAttribute("role", "dialog"); el.setAttribute("aria-modal", "true");
    const opts = build(el) || {};
    if (opts.id) el.id = opts.id;
    el.insertAdjacentHTML("beforeend", `<div class="cel-foot"><button class="btn block accent" data-full-go>Continue</button></div>`);
    document.body.appendChild(el);
    const btn = el.querySelector("[data-full-go]");
    let gone = false;
    const close = () => {
      if (gone) return; gone = true; removeEventListener("keydown", key);
      el.classList.remove("on"); el.classList.add("off");
      setTimeout(() => { el.remove(); fullQ.shift(); nextFull(); }, FX.calm() ? 0 : 260);
    };
    const key = (e) => { if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); close(); } };
    btn.onclick = close; addEventListener("keydown", key);
    requestAnimationFrame(() => { el.classList.add("on"); btn.focus({ preventScroll: true }); if (opts.play) opts.play(el); });
  }
  /* a number that rolls from a to b, with a bump on each step */
  function countUp(node, a, b, ms = 700, suffix = "") {
    if (!node) return;
    if (FX.calm() || a === b) { node.textContent = b + suffix; return; }
    const t0 = performance.now();
    const tick = (now) => {
      const f = Math.min(1, (now - t0) / ms), v = Math.round(a + (b - a) * (1 - Math.pow(1 - f, 3)));
      if (node.textContent !== v + suffix) { node.textContent = v + suffix; node.animate([{ transform: "scale(1.12)" }, { transform: "none" }], { duration: 160, easing: "ease-out" }); }
      if (f < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  /* the day's last due habit went in: lesson-complete screen with a trophy and three tiles that count up */
  function grandCelebration() {
    let seen = ""; try { seen = localStorage.getItem("hk.goal") || ""; } catch (e) { /* */ }
    if (seen === tk()) return;
    try { localStorage.setItem("hk.goal", tk()); } catch (e) { /* */ }
    const q = questToday(), b = bestStreak(), t = today();
    const r7 = Model.avgRate(live().map((h) => Model.rate(doc(), h, 7, t, ws())));
    showFull((el) => {
      el.innerHTML = `<div class="cel-body c-amber">
        <div class="cel-icon">${TROPHY}</div>
        <h2 class="cel-h">Daily goal complete</h2>
        <p class="cel-p">Every habit due today is in.</p>
        <div class="stats three">
          <div class="stat c-amber"><div class="k">XP today</div><div class="v"><b data-n="${q.doneN * XP_PER}">0</b></div></div>
          <div class="stat c-red"><div class="k">Streak</div><div class="v"><b data-n="${b.n}">0</b></div></div>
          <div class="stat c-teal"><div class="k">7 days</div><div class="v"><b data-n="${r7 == null ? 0 : Math.round(r7 * 100)}" data-s="%">0</b></div></div>
        </div></div>`;
      return {
        id: "cel-goal",
        play: (e) => {
          const w = innerWidth, h0 = innerHeight;
          [[w * 0.15, h0 * 0.3], [w * 0.5, h0 * 0.2], [w * 0.85, h0 * 0.3]].forEach(([x, y], i) => setTimeout(() => FX.burst(x, y, ALL5, 18, 1.5, 900), i * 110));
          chime(SND.goal, 0.09); Kit.haptic([14, 40, 14, 40, 24]);
          e.querySelectorAll(".stat b[data-n]").forEach((n, i) => setTimeout(() => countUp(n, 0, +n.dataset.n, 650, n.dataset.s || ""), 420 + i * 140));
        },
      };
    });
  }
  /* the streak grew today: the big flame, the number rolling up, the week filling in - and if it crossed a
     tier, the flame evolves on screen. Once a day. */
  function streakCelebration(from, to, unit) {
    let seen = ""; try { seen = localStorage.getItem("hk.streak") || ""; } catch (e) { /* */ }
    if (seen === tk()) return;
    try { localStorage.setItem("hk.streak", tk()); } catch (e) { /* */ }
    const t0 = flameTier(from), t1 = flameTier(to), evolved = t1 > t0 && t0 > 0;
    const days = [];
    for (let i = 6; i >= 0; i--) { const d = addDays(today(), -i); days.push({ d, lit: unit === "day" ? i < to : i === 0, today: i === 0 }); }
    showFull((el) => {
      el.innerHTML = `<div class="cel-body c-red">
        <div class="cel-icon tier t${evolved ? t0 : t1}">${FLAME()}</div>
        <div class="cel-num"><b>${from}</b></div>
        <h2 class="cel-h">${Model.unitLabel(unit, 1)} streak</h2>
        <p class="cel-p cel-evo ${evolved ? "pending" : ""}">${evolved ? `Your flame evolved into <b>${TIERS[t1 - 1][1]}</b>` : TIERS[t1 - 1] ? `${TIERS[t1 - 1][1]}${t1 < TIERS.length ? ` · ${TIERS[t1][0] - to} more to <b>${TIERS[t1][1]}</b>` : ""}` : ""}</p>
        <div class="days cel-days">${days.map((x) => `<div class="daypill ${x.lit ? "lit" : ""} ${x.today ? "today" : ""}"><span>${WD[x.d.getDay()].slice(0, 2)}</span><b>${x.lit ? FLAME() : x.d.getDate()}</b></div>`).join("")}</div>
        </div>`;
      return {
        play: (e) => {
          const hero = e.querySelector(".cel-icon"), num = e.querySelector(".cel-num b");
          chime([392, 523.25, 659.25], 0.09); Kit.haptic([10, 30, 18]);
          setTimeout(() => { countUp(num, from, to, 420); const [x, y] = centre(num); FX.burst(x, y, [HEX.red, HEX.red, "#FFFFFF"], 14, 1.1, 700); }, 650);
          if (evolved) setTimeout(() => {
            hero.classList.remove("t" + t0); hero.classList.add("t" + t1, "evolve");
            const [x, y] = centre(hero); FX.ring(x, y, HEX.red); FX.burst(x, y, [HEX.red, "#FFFFFF", HEX.amber], 22, 1.6, 900);
            chime([523.25, 783.99, 1046.5, 1318.5], 0.08); Kit.haptic([20, 40, 30]);
            e.querySelector(".cel-evo").classList.add("on");
          }, 1300);
        },
      };
    });
  }
  /* after any completion: did the overall streak just grow? */
  function streakCheck(before) {
  }


  // ---- chrome -----------------------------------------------------------------------------------
  const VIEWS = { today: ["Today", "sun"], all: ["Habits", "habits"], insights: ["Insights", "chart"] };
  /* The tab bar is built once (as in To-do); switching only moves .on, so the kit's tab motion - the
     indicator springing in, the icon's pop - plays on the tab you pressed instead of a redrawn bar. */
  function renderTabs() {
    const bar = $("#tabbar"), tabs = Object.entries(VIEWS);
    if (bar.children.length !== tabs.length) bar.innerHTML = tabs.map(([id, [n, ic]]) => `<button data-view="${id}">${icon(ic)}${n}</button>`).join("");
    for (const b of bar.children) {
      const on = b.dataset.view === view;
      b.classList.toggle("on", on);
      if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    }
  }
  function renderChrome() {
    const t = today();
    renderTabs();
    $("#title").textContent = $("#small").textContent = VIEWS[view][0];
    const left = live().map((h) => Model.habitToday(doc(), h, t, ws())).filter((s) => s && (s.state === "due" || s.state === "urgent")).length;
    $("#eyebrow").textContent = `${WD[t.getDay()]} ${t.getDate()} ${MON[t.getMonth()]} · ${left ? `${left} to go` : "all done"}`;
  }

  // ---- heatmap ------------------------------------------------------------------------------------
  /* cells carry data-k / data-h: tapping one opens the day inspector (back-fill, rest, freeze, note) */
  function heatmap(h, weeks, cell = 11, levelFn) {
    const t = today(), start = addDays(startOfWeek(t, ws()), -7 * (weeks - 1)), k0 = tk();
    const info = h ? Model.habitInfo(h) : null, born = h ? Model.firstDay(doc(), h, t) : null;    // once, not per cell
    const hid = h ? ` data-h="${h.id}"` : "";
    // missed days a freeze forgave (by hand or automatically) turn icy
    const frozen = h ? new Set(Model.outcomes(doc(), h, t, ws()).filter((o) => o.r === "frozen").map((o) => o.key)) : null;
    let cells = "";
    for (let i = 0; i < weeks * 7; i++) {
      const d = addDays(start, i), k = dkey(d);
      if (d > t) { cells += `<i class="x"></i>`; continue; }
      if (born && d < born) { cells += `<i class="pre"${hid} data-k="${k}" title="${k}"></i>`; continue; }   // before the habit existed: not a miss
      if (info && info.rest.has(k)) { cells += `<i class="rest"${hid} data-k="${k}" title="${k} · rest day"></i>`; continue; }
      const l = levelFn ? levelFn(k, d) : Model.level(doc(), h, k, info);
      const slip = info && info.type === "quit" && !Model.doneOn(doc(), h, k, info);
      const note = h && Model.noteOf(doc(), h, k) ? " noted" : "";
      const ice = frozen && frozen.has(k) && !l ? " frozen" : "";
      cells += `<i class="l${l}${slip ? " slip" : ""}${ice}${note}${k === k0 ? " today" : ""}"${hid}${h ? ` data-k="${k}"` : ""} title="${k}${ice ? " · frozen" : ""}"></i>`;
    }
    return `<div class="heat ${h ? "c-" + nearestColor(h.color) : "c-teal"}" style="--cell:${cell}px">${cells}</div>`;
  }
  const weeksFit = (px, cell = 11) => Math.max(8, Math.floor((px + 3) / (cell + 3)));
  const hasFrozen = (h) => Model.outcomes(doc(), h, today(), ws()).some((o) => o.r === "frozen");
  const contentWidth = () => Math.min(560, innerWidth) - 32;

  // ---- Today --------------------------------------------------------------------------------------
  function statsStrip() {
    const hs = live(), t = today();
    const st = hs.map((h) => Model.habitToday(doc(), h, t, ws())).filter((s) => s && !s.quit);
    const doneN = st.filter((s) => s.state === "done").length, dueN = st.filter((s) => s.state !== "optional").length;
    let best = 0, unit = "day";
    for (const h of hs) { const s = Model.streaks(doc(), h, t, ws()); if (s.current > best) { best = s.current; unit = s.unit; } }
    const r7 = Model.avgRate(hs.map((h) => Model.rate(doc(), h, 7, t, ws())));
    const month = t.getFullYear() * 12 + t.getMonth();
    // freezes still in hand this month, across habits that allow any
    const left = hs.reduce((n, h) => {
      const info = Model.habitInfo(h); if (!info.freezes) return n;
      const used = Model.outcomes(doc(), h, t, ws()).filter((o) => o.r === "frozen" && o.month === month).length;
      return n + Math.max(0, info.freezes - used);
    }, 0);
    const q = questToday(), p = q.dueN ? Math.min(1, q.doneN / q.dueN) : 0, risk = !q.full && hs.some((h) => Model.atRisk(doc(), h, t, ws()));
    return `<div class="stats" style="margin-top:6px">
      <div class="stat c-teal">${icon("done", "glyph")}<div class="k">Done today</div><div class="v">${doneN}<small>/ ${dueN || doneN}</small></div></div>
      <div class="stat c-red">${icon("flame", "glyph")}<div class="k">Best streak now${risk ? ` <span class="risk-dot" title="A streak is at risk today"></span>` : ""}</div><div class="v">${best}<small>${Model.unitLabel(unit, best)}</small></div>${best ? `<div class="tier-name">${TIERS[flameTier(best) - 1][1]}</div>` : ""}</div>
      <div class="stat c-violet">${icon("chart", "glyph")}<div class="k">7-day rate</div><div class="v">${pct(r7)}${pctSuffix(r7)}</div></div>
      <div class="stat c-blue">${icon("snow", "glyph")}<div class="k">Freezes left</div><div class="v">${left}<small>this month</small></div></div>
    </div>
    <div class="card goalcard c-amber${q.full ? " met" : ""}">
      <div class="gc-head"><div class="grow"><div class="gc-t">${q.full ? "Daily goal complete" : q.dueN ? "Daily goal" : "Nothing due today"}</div></div>
        <span class="gc-n mono">${q.doneN}/${q.dueN} · ${q.doneN * XP_PER} XP</span></div>
      <div class="pbar" role="progressbar" aria-label="Today's goal" aria-valuemin="0" aria-valuemax="${q.dueN}" aria-valuenow="${q.doneN}"><i style="--p:${p}"></i></div>
    </div>`;
  }
  function dayStrip() {
    const t = today();
    let html = "";
    for (let i = 6; i >= 0; i--) {
      const d = addDays(t, -i), k = dkey(d);
      const sts = live().map((h) => Model.habitToday(doc(), h, d, ws())).filter((s) => s && !s.quit && s.state !== "optional");
      const all = sts.length, done = sts.filter((s) => s.state === "done").length;
      const perfect = all > 0 && done === all;
      html += `<button class="daypill ${k === day ? "on" : ""} ${i === 0 ? "today" : ""} ${perfect ? "perfect" : ""}" data-day="${k}" aria-label="${i === 0 ? "Today, " : ""}${WDL[d.getDay()]} ${d.getDate()}${perfect ? ", all done" : ""}">
        <span>${WD[d.getDay()][0]}</span><b class="mono">${d.getDate()}</b><i style="--p:${all ? done / all : 0}"></i></button>`;
    }
    return `<div class="days">${html}</div>`;
  }
  /* routines: habits that share a stack name, done in order (see routine()) */
  function stacks() {
    const by = new Map();
    for (const h of live()) { const s = Model.habitInfo(h).stack; if (s) { if (!by.has(s)) by.set(s, []); by.get(s).push(h); } }
    return by;
  }
  function routineChips(isToday) {
    if (!isToday) return "";
    const chips = [];
    for (const [name, hs] of stacks()) {
      const sts = hs.map((h) => Model.habitToday(doc(), h, today(), ws())).filter(Boolean);
      if (!sts.length) continue;
      const done = sts.filter((s) => s.state === "done").length;
      chips.push(`<button class="chip ${done === sts.length ? "on" : ""}" data-routine="${esc(name)}">${icon(done === sts.length ? "check" : "play", "sm")}${esc(name)} <span class="mono faint">${done}/${sts.length}</span></button>`);
    }
    return chips.length ? `<div class="section-label"><span>Routines</span></div><div class="chips">${chips.join("")}</div>` : "";
  }
  /* a habit row from the shared widget, plus the streak badge by the name and a thin bar for amounts under way;
     the data-* hooks the widget wrote stay as they are, so its click handling and the kit's swipes work unchanged */
  function questRow(h, st, opts, extra = "") {
    const info = st ? st.info : Model.habitInfo(h), k = opts.k, v = Model.value(doc(), h, k);
    const quit = info.type === "quit", done = quit ? v <= info.limit : v >= info.target;
    let html = Widgets.habitRow(h, st, Object.assign({}, opts, { showStreak: false }));
    const badge = opts.showStreak ? streakBadge(h, Model.streaks(doc(), h, today(), ws())) : "";
    const mini = !quit && info.mode === "count" && v > 0 && !done ? `<div class="minibar c-${nearestColor(h.color)}" style="--p:${Math.min(1, v / info.target)}"><i></i></div>` : "";
    html = html.replace(/(<div class="row-title">[\s\S]*?)<\/div>/, (m, a) => `${a}${badge}</div>${mini}`);
    return extra ? html.replace(/^\s*<div class="([^"]*)"/, (m, cls) => `<div class="${extra} ${cls}"`) : html;
  }
  function renderToday() {
    const d = parseKey(day), isToday = day === tk(), dis = new Set(isToday ? Hub.dismissed() : []);
    const rows = live().map((h) => ({ h, st: Model.habitToday(doc(), h, d, ws()) })).filter((x) => x.st);
    const byTime = (a, b) => (a.st.state === "urgent" ? -1 : 0) - (b.st.state === "urgent" ? -1 : 0) || (Model.mins(a.st.info.time) ?? 1e4) - (Model.mins(b.st.info.time) ?? 1e4) || (a.h.order ?? 0) - (b.h.order ?? 0);
    const due = rows.filter((x) => x.st.state === "due" || x.st.state === "urgent").sort(byTime);
    const flex = rows.filter((x) => x.st.state === "optional" && !dis.has(x.h.id));
    const quit = rows.filter((x) => x.st.quit);
    const done = rows.filter((x) => x.st.state === "done" && !x.st.quit);
    const row = (x) => questRow(x.h, x.st, { k: day, dismissible: isToday, showStreak: true, fullSwipe: true });
    if (!live().length) return `<div class="empty">${icon("habits")}<h3>No habits yet</h3><p>Start with one small thing you want to do most days.</p>
      <div style="margin-top:18px"><button class="btn" data-new>${icon("plus", "sm")} New habit</button></div></div>`;
    let html = storageBanner() + statsStrip() + dayStrip();
    const n = isToday && Model.nudge(doc(), live(), new Date(), ws());
    if (n) html += `<div class="nudge">${icon("bell")}<div>${esc(n.text)}</div></div>`;
    const q = questToday();
    if (isToday && q.full) html += `<div class="card allset c-amber">${TROPHY}<div><b>All done for today</b><span>${q.doneN * XP_PER} XP today. Come back tomorrow to keep the streak going.</span></div></div>`;
    html += routineChips(isToday);
    const section = (label, list, extra = "") => `<div class="section-label"><span>${label}</span><span class="count">${list.length}</span>${extra}</div><div class="list">${list.map(row).join("")}</div>`;
    if (due.length) {
      const buckets = [...new Set(due.map((x) => x.st.info.bucket))];
      if (buckets.length > 1) {                 // morning / afternoon / evening when the day has more than one
        for (const b of Model.BUCKETS) { const list = due.filter((x) => x.st.info.bucket === b); if (list.length) html += section(BUCKET[b], list); }
      } else html += section(isToday ? "Due today" : `Due ${WDL[d.getDay()]}`, due);
    }
    if (flex.length) html += section("Flexible", flex, `<span class="grow"></span><span class="faint" style="font-size:12px">optional today</span>`);
    if (quit.length) html += section("Staying off", quit);
    if (done.length) html += section("Done", done);
    if (!due.length && !flex.length && !done.length && !quit.length) html += `<div class="empty">${icon("moon")}<h3>Nothing scheduled</h3><p>A rest day, or everything's on other days.</p></div>`;
    return html;
  }
  /* ?widget: the card beside ATOM's island - today's habits and nothing else (the big view has the rest) */
  function renderWidget() {
    const t = today(), k = tk(), dis = new Set(Hub.dismissed());
    const rank = (st) => (st.quit ? 3 : { urgent: 0, due: 1, optional: 2, done: 4 }[st.state] ?? 2);
    const rows = live().map((h) => ({ h, st: Model.habitToday(doc(), h, t, ws()) }))
      .filter((x) => x.st && !(x.st.state === "optional" && dis.has(x.h.id)))
      .sort((a, b) => rank(a.st) - rank(b.st) || (Model.mins(a.st.info.time) ?? 1e4) - (Model.mins(b.st.info.time) ?? 1e4) || (a.h.order ?? 0) - (b.h.order ?? 0));
    const left = rows.filter((x) => !x.st.quit && (x.st.state === "due" || x.st.state === "urgent")).length;
    const head = Kit.widgetHead("Habits", left ? `${left} to go` : rows.length ? "all done" : "", Kit.widgetButton({ stage: true }, "expand", "Open Habits"));
    if (!rows.length) return head + `<div class="w-empty">${live().length ? "Nothing scheduled today" : "No habits yet"}</div>`;
    return head + `<div class="list">${rows.map((x) => questRow(x.h, x.st, { k, dismissible: true, showStreak: true, fullSwipe: true })).join("")}</div>`;
  }
  function storageBanner() {
    return Hub.habits.storageFull ? `<div class="nudge c-red">${icon("bell")}<div>This device's storage is full - new check-ins only last until the app closes. Sync, or export a backup in Settings.</div></div>` : "";
  }

  // ---- all habits ---------------------------------------------------------------------------------
  function freqText(info) {
    if (info.sched === "quota") return `${info.quota}× / ${info.period}`;
    if (info.sched === "days") return info.days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((x) => WD[x]).join(" ");
    return "Daily";
  }
  function card(h, i, n) {
    const t = today(), s = Model.streaks(doc(), h, t, ws()), info = Model.habitInfo(h), c = nearestColor(h.color);
    const what = info.type === "quit" ? (info.limit ? `≤ ${fmt(info.limit)} a day` : "none at all")
      : info.mode === "count" ? `${fmt(info.target)} ${esc(info.unit || "times")}` : info.mode === "timer" ? `${info.target} min` : "";
    const st = Model.habitToday(doc(), h, t, ws());
    const side = reorder
      ? `<div style="display:flex;flex-direction:column"><button class="icon-btn" data-move="-1" data-id="${h.id}" aria-label="Move up" ${i === 0 ? "disabled" : ""}>${icon("up", "sm")}</button>
           <button class="icon-btn" data-move="1" data-id="${h.id}" aria-label="Move down" ${i === n - 1 ? "disabled" : ""}>${icon("down", "sm")}</button></div>`
      : st ? `<div data-stop>${Widgets.habitCheckButton(h, st, { k: tk() })}</div>` : "";
    return `<article class="card hcard c-${c}" data-detail="${esc(h.id)}">
      <div class="hhead">
        <div class="ibox">${habitIcon(h.icon)}</div>
        <div style="flex:1;min-width:0"><div class="hname">${esc(h.name)}${streakBadge(h, s, t)}</div>
          <div class="meta"><span>${icon(info.type === "quit" ? "x" : "repeat")}${info.type === "quit" ? "Quit" : freqText(info)}</span>${what ? `<span>${icon(info.mode === "timer" ? "timer" : "target")}${what}</span>` : ""}${info.time ? `<span>${icon("clock")}${shortClock(info.time)}</span>` : ""}${info.stack ? `<span>${icon("list")}${esc(info.stack)}</span>` : ""}
            <span>best ${s.best}</span></div></div>
        ${side}
      </div>
      <div class="hheat">${heatmap(h, weeksFit(contentWidth() - 30))}</div>
    </article>`;
  }
  function renderAll() {
    const hs = live(), archived = allHabits().filter((h) => h.archived);
    if (!hs.length && !archived.length) return `<div class="empty">${icon("habits")}<h3>No habits yet</h3><p>Tap + to add your first one.</p></div>`;
    return `<div class="section-label"><span>${hs.length} habit${hs.length === 1 ? "" : "s"}</span><span class="grow"></span>
        ${hs.length > 1 ? `<button class="btn sm ${reorder ? "" : "ghost"}" data-reorder>${reorder ? "Done" : `${icon("grip", "sm")} Reorder`}</button>` : ""}</div>
      <div class="cards">${hs.map((h, i) => card(h, i, hs.length)).join("")}</div>` +
      (archived.length ? `<div class="section-label"><span>Archived</span><span class="count">${archived.length}</span></div>
        <div class="list">${archived.map((h) => `<div class="kv tap" data-detail="${h.id}"><span>${esc(h.name)}</span><span class="v">${icon("right", "sm")}</span></div>`).join("")}</div>` : "");
  }
  function move(id, dir) {
    const hs = live(), i = hs.findIndex((h) => h.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= hs.length) return;
    [hs[i], hs[j]] = [hs[j], hs[i]];
    hs.forEach((h, n) => { if ((h.order ?? -1) !== n) Hub.patchHabit(h.id, { order: n }, "Reorder"); });
  }

/* app.js 2/3: insights and detail - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- insights -----------------------------------------------------------------------------------
  function weekdayBars(hs, t) {
    const due = [0, 0, 0, 0, 0, 0, 0], done = [0, 0, 0, 0, 0, 0, 0];
    for (const h of hs) { const w = Model.weekdayStats(doc(), h, t, 91, ws()); for (let i = 0; i < 7; i++) { due[i] += w.due[i]; done[i] += w.done[i]; } }
    const order = ws() === 0 ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 0];
    const rates = order.map((i) => (due[i] ? done[i] / due[i] : null));
    const known = rates.filter((r) => r != null);
    if (known.length < 3) return "";
    const low = Math.min(...known), weakest = order[rates.indexOf(low)];
    const bars = order.map((i, n) => `<div class="${rates[n] === low ? "low" : ""}"><span class="mono">${pct(rates[n])}</span><i style="--p:${rates[n] || 0}"></i><b>${WD[i][0]}</b></div>`).join("");
    return `<div class="section-label"><span>By weekday</span><span class="grow"></span><span class="faint" style="font-size:12px">last 13 weeks</span></div>
      <div class="card c-violet" style="padding:14px"><div class="wdbars">${bars}</div>
        <div class="help weakest" style="margin-top:10px"><span class="badge c-red">Weakest</span>${WDL[weakest]}s, ${pct(low)}%.</div></div>`;
  }
  function renderInsights() {
    const hs = live(), t = today();
    if (!hs.length) return `<div class="empty">${icon("chart")}<h3>Nothing to measure yet</h3><p>Insights fill in as you check habits off.</p></div>`;
    const avg = (n) => Model.avgRate(hs.map((h) => Model.rate(doc(), h, n, t, ws())));
    const prepared = hs.map((h) => ({ h, info: Model.habitInfo(h), born: Model.firstDay(doc(), h, t) }));     // once, not per cell
    const combined = (k, d) => {
      const sts = prepared.filter(({ h, info, born }) => born <= d && Model.scheduledOn(h, d, info) && !info.rest.has(k));
      if (!sts.length) return 0;
      const f = sts.filter(({ h, info }) => Model.doneOn(doc(), h, k, info)).length / sts.length;
      return f <= 0 ? 0 : f < 0.34 ? 1 : f < 0.67 ? 2 : f < 1 ? 3 : 4;
    };
    const rated = (x) => (x == null ? "" : x >= 0.8 ? "c-teal" : x >= 0.5 ? "c-amber" : "c-red");
    // the leaderboard: longest-running streak first
    const ranked = hs.map((h) => ({ h, s: Model.streaks(doc(), h, t, ws()) })).sort((a, b) => b.s.current - a.s.current || b.s.best - a.s.best);
    const rows = ranked.map(({ h, s }) => {
      const r7 = Model.rate(doc(), h, 7, t, ws()), r30 = Model.rate(doc(), h, 30, t, ws()), rA = Model.rate(doc(), h, null, t, ws());
      return `<div class="irow c-${nearestColor(h.color)}" data-detail="${esc(h.id)}"><span class="iname"><span style="color:var(--accent);display:flex">${habitIcon(h.icon, "sm")}</span>${esc(h.name)}</span>
        <span class="mono">${s.current ? streakBadge(h, s, t) : "0"}</span><span class="mono">${s.best}</span>
        <span class="mono rate ${rated(r7)}">${pct(r7)}</span><span class="mono rate ${rated(r30)}">${pct(r30)}</span><span class="mono">${pct(rA)}</span></div>`;
    }).join("");
    const a7 = avg(7), a30 = avg(30), aAll = avg(null);
    let html = `<div class="stats" style="margin-top:6px">
        <div class="stat c-blue">${icon("chart", "glyph")}<div class="k">Last 7 days</div><div class="v">${pct(a7)}${pctSuffix(a7)}</div></div>
        <div class="stat c-violet">${icon("calendar", "glyph")}<div class="k">Last 30 days</div><div class="v">${pct(a30)}${pctSuffix(a30)}</div></div>
        <div class="stat c-amber">${icon("target", "glyph")}<div class="k">All time</div><div class="v">${pct(aAll)}${pctSuffix(aAll)}</div></div>
        <div class="stat c-teal">${icon("flame", "glyph")}<div class="k">Longest streak</div><div class="v">${hs.reduce((m, h) => Math.max(m, Model.streaks(doc(), h, t, ws()).best), 0)}</div></div>
      </div>`;
    // streaks that today could still break
    const risk = hs.map((h) => Model.atRisk(doc(), h, t, ws())).filter(Boolean).sort((a, b) => b.streak - a.streak);
    if (risk.length) html += `<div class="section-label"><span>Streaks at risk today</span><span class="count">${risk.length}</span></div>
      <div class="list">${risk.map((r) => `<div class="kv tap c-${nearestColor(r.habit.color)}" data-detail="${esc(r.habit.id)}"><span>${esc(r.habit.name)}</span>${streakBadge(r.habit, Model.streaks(doc(), r.habit, t, ws()), t)}</div>`).join("")}</div>
      <div class="help">Log ${risk.length === 1 ? "it" : "them"} before the day ends to keep the streak.</div>`;
    html += `<div class="section-label"><span>Every habit, together</span></div>
      <div class="card" style="padding:14px;overflow:hidden">${heatmap(null, weeksFit(contentWidth() - 30), 11, combined)}
        <div class="legend"><span>Less</span><i class="l0"></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><i class="l4"></i><span>More</span></div></div>`;
    html += weekdayBars(hs, t);
    // month over month
    const moves = hs.map((h) => ({ h, tr: Model.trend(doc(), h, t, ws()) })).filter((x) => x.tr.delta != null && Math.abs(x.tr.delta) >= 0.1)
      .sort((a, b) => Math.abs(b.tr.delta) - Math.abs(a.tr.delta)).slice(0, 5);
    if (moves.length) html += `<div class="section-label"><span>Last 30 days vs the 30 before</span></div>
      <div class="list">${moves.map(({ h, tr }) => `<div class="kv tap" data-detail="${h.id}"><span>${esc(h.name)}</span><span class="v ${tr.delta > 0 ? "acc c-teal" : "red"}">${icon(tr.delta > 0 ? "up" : "down", "sm")}${Math.abs(Math.round(tr.delta * 100))}% <span class="faint">· now ${pct(tr.cur)}%</span></span></div>`).join("")}</div>`;
    // habit pairs
    const cor = Model.correlations(doc(), hs, t, 90, ws()).slice(0, 3);
    if (cor.length) html += `<div class="section-label"><span>Habits that go together</span></div>
      <div class="list">${cor.map((c) => `<div class="kv"><span class="muted" style="white-space:normal">On days you do <b>${esc(c.a.name)}</b>, you do <b>${esc(c.b.name)}</b> ${pct(c.withA)}% of the time - ${pct(c.withoutA)}% otherwise.</span></div>`).join("")}</div>`;
    html += `<div class="section-label"><span>Leaderboard</span><span class="grow"></span><span class="faint" style="font-size:12px">by streak</span></div>
      <div class="card itable"><div class="irow ihead"><span>Habit</span><span>Streak</span><span>Best</span><span>7d %</span><span>30d %</span><span>All %</span></div>${rows}</div>`;
    return html;
  }

  // ---- update the page in place ------------------------------------------------------------------
  /* A tap used to replace the whole page (innerHTML), so every box was new and the kit had to draw its
     rounded outline again - on the iPhone that outline missed a frame and flashed black (the plain separator
     lines never did). patch() makes the page match the new HTML while keeping every element that's still
     there, so the stats box, the lists and the day pills keep their drawn outlines. Elements are matched by
     a key (data-id, data-detail, data-habit + data-day, data-day) or else by position and tag; what the kit
     adds itself is kept: sq-on, kit-* classes, the clip-path and --sq-ring. */
  const KEEP_CLASS = /^(sq-on|kit-[\w-]+)$/;
  // an element is only reused for the same kind of thing: same tag and same first class (a heading's div
  // never becomes a list's div - the kit would never shape it)
  const kind = (n) => n.nodeType === 1 ? `${n.nodeName}.${(n.getAttribute("class") || "").trim().split(/\s+/)[0]}` : n.nodeName;
  const keyOf = (n) => n.nodeType === 1 && (n.getAttribute("data-id") || n.getAttribute("data-detail") ||
    (n.hasAttribute("data-habit") ? `h:${n.getAttribute("data-habit")}:${n.getAttribute("data-day") || ""}` : null) ||
    (n.hasAttribute("data-day") ? `d:${n.getAttribute("data-day")}` : null)) || null;
  function syncAttrs(a, b) {
    for (const { name, value } of [...b.attributes]) if (name !== "class" && name !== "style" && a.getAttribute(name) !== value) a.setAttribute(name, value);
    for (const { name } of [...a.attributes]) if (name !== "class" && name !== "style" && !b.hasAttribute(name)) a.removeAttribute(name);
    const kept = [...a.classList].filter((c) => KEEP_CLASS.test(c));
    const cls = [...new Set([...(b.getAttribute("class") || "").split(/\s+/).filter(Boolean), ...kept])].join(" ");
    if ((a.getAttribute("class") || "") !== cls) { if (cls) a.setAttribute("class", cls); else a.removeAttribute("class"); }
    const st = b.getAttribute("style") || "";
    if (a._appStyle !== st) {
      const clip = a.style.clipPath, ring = a.style.getPropertyValue("--sq-ring"), pos = a.classList.contains("sq-on") && a.style.position;
      if (st) a.setAttribute("style", st); else a.removeAttribute("style");
      if (clip) a.style.clipPath = clip;
      if (ring) a.style.setProperty("--sq-ring", ring);
      if (pos && !a.style.position) a.style.position = pos;
      a._appStyle = st;
    }
  }
  function patchChildren(a, b) {
    const olds = [...a.childNodes], keyed = new Map(), used = new Set();
    for (const n of olds) { const k = keyOf(n) && `${kind(n)}|${keyOf(n)}`; if (k && !keyed.has(k)) keyed.set(k, n); }
    let i = 0;
    [...b.childNodes].forEach((nb, at) => {
      let na = null;
      const k = keyOf(nb);
      if (k) { const c = keyed.get(`${kind(nb)}|${k}`); if (c && !used.has(c)) na = c; }
      else {
        while (i < olds.length && (used.has(olds[i]) || keyOf(olds[i]))) i++;
        if (olds[i] && kind(olds[i]) === kind(nb)) na = olds[i++];
      }
      if (na) {
        used.add(na);
        if (na.nodeType !== 1) { if (na.nodeValue !== nb.nodeValue) na.nodeValue = nb.nodeValue; }
        else { syncAttrs(na, nb); patchChildren(na, nb); }
      } else na = document.importNode(nb, true);
      if (a.childNodes[at] !== na) a.insertBefore(na, a.childNodes[at] || null);
    });
    for (const n of olds) if (!used.has(n) && n.parentNode === a) a.removeChild(n);
  }
  function patch(el, html) {
    const t = document.createElement("template");
    t.innerHTML = html;
    patchChildren(el, t.content);
  }

  function render() {
    Model.useCache(doc(), `${Hub.habits.rev}|${tk()}|${ws()}`);
    Kit.closeSwipes();                                    // the rows are about to be replaced
    renderChrome();
    patch($("#page"), Kit.widget ? renderWidget() : view === "all" ? renderAll() : view === "insights" ? renderInsights() : renderToday());
  }

  // ---- day inspector: any past day of one habit ------------------------------------------------------
  function inspect(id, k) {
    const h0 = doc().habits[id];
    if (!h0 || h0.deleted || k > tk()) return;
    const info = Model.habitInfo(h0), quit = info.type === "quit";
    let v = Model.value(doc(), h0, k);
    const note0 = Model.noteOf(doc(), h0, k);
    const periodKey = info.sched === "quota" ? dkey(Model.periodBounds(parseKey(k), info.period, ws())[0]) : k;
    const outcome = Model.outcomes(doc(), h0, today(), ws()).find((o) => o.key === periodKey);
    const c = nearestColor(h0.color);
    const valueCtl = () => quit || info.mode !== "check"
      ? `<div style="display:flex;align-items:center;gap:10px"><button type="button" class="icon-btn boxed" data-step="-1" aria-label="Less">${icon("minus", "sm")}</button>
          <input class="input mono" id="di-v" inputmode="decimal" value="${fmt(v)}" style="flex:1;text-align:center">
          <button type="button" class="icon-btn boxed" data-step="1" aria-label="More">${icon("plus", "sm")}</button>
          <span class="muted">${quit ? "slips" : esc(info.unit || "times")}${quit ? "" : ` / ${fmt(info.target)}`}</span></div>`
      : `<div class="seg full" id="di-check"><button type="button" data-v="0" class="${v >= 1 ? "" : "on"}">Not done</button><button type="button" data-v="1" class="${v >= 1 ? "on" : ""}">Done</button></div>`;
    const frozenHere = info.frozen.has(periodKey);
    const freezeBtn = outcome && (outcome.r === "missed" || frozenHere)
      ? `<button type="button" class="btn ghost sm" id="di-freeze">${icon("snow", "sm")} ${frozenHere ? "Remove freeze" : "Use a streak freeze"}</button>` : "";
    openSheet(`${h0.name} · ${Kit.dayLabel(k)}`, `
      <div class="stack c-${c}">
        <div class="meta"><span>${esc(WDL[parseKey(k).getDay()])} ${k}</span>${outcome ? `<span class="${outcome.r === "missed" ? "red" : outcome.r === "kept" ? "acc" : ""}">${outcome.r === "frozen" ? "frozen" : outcome.r}</span>` : ""}${info.rest.has(k) ? `<span>${icon("moon")}rest day</span>` : ""}</div>
        <div class="field"><span>${quit ? "Slips that day" : "Logged"}</span>${valueCtl()}</div>
        <label class="field"><span>Note</span><textarea class="input" id="di-note" maxlength="500" placeholder="How did it go?">${esc(note0)}</textarea></label>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button type="button" class="btn ghost sm" id="di-rest">${icon("moon", "sm")} ${info.rest.has(k) ? "Not a rest day" : "Make it a rest day"}</button>${freezeBtn}
        </div>
      </div>`, (el) => {
      el.querySelector(".sheet-head h2").insertAdjacentHTML("afterend", `<button class="btn sm" id="di-save">Save</button>`);
      const readV = () => { const i = $("#di-v", el); if (i) v = Math.max(0, parseFloat(i.value.replace(",", ".")) || 0); return v; };
      $(".sheet-body", el).addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b) return;
        if (b.dataset.step) { readV(); v = Math.max(0, Math.round((v + +b.dataset.step * (quit ? 1 : info.step)) * 1000) / 1000); $("#di-v", el).value = fmt(v); return; }
        if (b.dataset.v) { v = +b.dataset.v; $$("#di-check button", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
      });
      $("#di-save", el).onclick = () => {
        readV();
        const h = doc().habits[id]; if (!h) return closeSheet();
        const note = $("#di-note", el).value.trim();
        const r = Hub.setHabit(h, k, v, note);
        closeSheet(); render();
        if (!r.refused) toast(`${h.name} · ${Kit.dayLabel(k)} saved`, () => { r.undo(); render(); });
      };
      $("#di-rest", el).onclick = () => {
        const h = doc().habits[id]; if (!h) return;
        const on = Model.habitInfo(h).rest.has(k);
        const r = on ? Widgets.removeRestDay(h, k) : Widgets.restDay(h, k);
        closeSheet(); render(); toast(on ? "Rest day removed" : `Rest day: ${Kit.dayLabel(k)}`, () => { r.undo(); render(); });
      };
      const fz = $("#di-freeze", el);
      if (fz) fz.onclick = () => {
        const r = Hub.patchHabit(id, (cur) => ({ frozen: frozenHere ? (cur.frozen || []).filter((x) => x !== periodKey) : [...new Set([...(cur.frozen || []), periodKey])].sort() }),
          frozenHere ? "Remove freeze" : "Use freeze");
        closeSheet(); render(); if (r) toast(frozenHere ? "Freeze removed" : "Freeze used - the streak holds", () => { r.undo(); render(); });
      };
    });
  }

  // ---- detail -------------------------------------------------------------------------------------
  function detail(id) {
    const h = doc().habits[id];
    if (!h || h.deleted) return;
    const t = today(), s = Model.streaks(doc(), h, t, ws()), info = Model.habitInfo(h), c = nearestColor(h.color);
    const rests = [...info.rest].sort().reverse();
    const upcoming = rests.filter((k) => k >= tk()), past = rests.filter((k) => k < tk()).slice(0, 6);
    const tr = Model.trend(doc(), h, t, ws());
    const wd = Model.weekdayStats(doc(), h, t, 91, ws());
    const order = ws() === 0 ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6, 0];
    const known = order.map((i) => wd.rate[i]).filter((r) => r != null);
    const low = known.length >= 3 ? Math.min(...known) : null;
    const bars = known.length >= 3 ? `<div class="wdbars">${order.map((i) => `<div class="${wd.rate[i] === low ? "low" : ""}"><span class="mono">${pct(wd.rate[i])}</span><i style="--p:${wd.rate[i] || 0}"></i><b>${WD[i][0]}</b></div>`).join("")}</div>` : "";
    const task = h.linkedTaskId && Hub.todo.get(h.linkedTaskId);
    const r7 = Model.rate(doc(), h, 7, t, ws()), r30 = Model.rate(doc(), h, 30, t, ws()), rAll = Model.rate(doc(), h, null, t, ws());
    const chip = (k) => `<span class="chip">${esc(Kit.dayLabel(k))}<button type="button" class="icon-btn" data-unrest="${k}" aria-label="Remove rest day ${k}">${icon("x", "sm")}</button></span>`;
    openSheet(h.name, `
      <div class="stack c-${c}">
        ${h.description ? `<div class="muted" style="margin-top:-4px">${esc(h.description)}</div>` : ""}
        <div class="stats">
          <div class="stat c-${c}">${icon("flame", "glyph")}<div class="k">${info.type === "quit" ? "Clean" : "Current"}</div><div class="v">${s.current}<small>${Model.unitLabel(s.unit, s.current)}</small></div></div>
          <div class="stat c-${c}">${icon("target", "glyph")}<div class="k">Longest</div><div class="v">${s.best}<small>${Model.unitLabel(s.unit, s.best)}</small></div></div>
          <div class="stat c-${c}">${icon("chart", "glyph")}<div class="k">Last 7 days</div><div class="v">${pct(r7)}${pctSuffix(r7)}</div></div>
          <div class="stat c-${c}">${icon("calendar", "glyph")}<div class="k">Last 30 days</div><div class="v">${pct(r30)}${pctSuffix(r30)}</div></div>
        </div>
        <div class="card yearcard" style="padding:12px">
          <div class="yearwrap">${heatmap(h, 53, 12)}</div>
          <div class="legend"><span class="mono">All time ${pct(rAll)}${rAll == null ? "" : "%"}</span>${tr.delta != null ? `<span class="mono ${tr.delta >= 0 ? "acc" : "red"}">${tr.delta >= 0 ? "+" : "−"}${Math.abs(Math.round(tr.delta * 100))}% vs last month</span>` : ""}<span class="grow"></span>${hasFrozen(h) ? `<span class="frozen-key"><i class="frozen"></i>Frozen</span>` : ""}<span class="faint">Tap a day to edit it</span></div></div>
        ${bars ? `<div class="card" style="padding:14px">${bars}</div>` : ""}
        <div class="list">
          <div class="kv"><span style="display:flex;gap:10px;align-items:center">${icon("snow")}Streak freezes</span>
            <span style="display:flex;align-items:center;gap:6px"><button class="icon-btn boxed" data-fz="-1" aria-label="Fewer freezes">${icon("minus", "sm")}</button>
              <span class="mono" id="fz">${info.freezes}/mo</span><button class="icon-btn boxed" data-fz="1" aria-label="More freezes">${icon("plus", "sm")}</button></span></div>
          <div class="kv"><span style="display:flex;gap:10px;align-items:center">${icon("moon")}Rest days</span><span class="v">${upcoming.length ? `${upcoming.length} planned` : "None planned"}</span></div>
          ${upcoming.length || past.length ? `<div class="kv" style="display:block"><div class="chips">${upcoming.map(chip).join("")}${past.map(chip).join("")}</div></div>` : ""}
          <form class="kv" id="rest-form"><input class="input mono" type="date" id="rest-day" min="${tk()}" style="flex:1"><button class="btn sm ghost">Plan rest day</button></form>
          ${task ? `<div class="kv"><span style="display:flex;gap:10px;align-items:center">${icon("link")}Linked task</span><span class="v">${esc(task.title)} <button class="btn sm ghost" data-unlink>Unlink</button></span></div>` : ""}
        </div>
        <div class="help">A rest day doesn't count against the streak (and makes the ${info.sched === "quota" ? info.period + "'s quota smaller" : "day neutral"}). A freeze forgives a missed ${info.sched === "quota" ? info.period : "day"} while a streak is running, up to the number a month you set; once used it stays used. Tap any heatmap day to back-fill it, add a note, or use a freeze.</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" data-edit style="flex:1">${icon("edit", "sm")} Edit</button>
          <button class="btn ghost" data-reset>${icon("undo", "sm")} Start over</button>
          <button class="btn ghost" data-archive>${h.archived ? "Unarchive" : "Archive"}</button>
        </div>
        <button class="btn danger block" data-delete aria-label="Delete">${icon("trash", "sm")}</button>
      </div>`, (el) => {
      const yw = $(".yearwrap", el); if (yw) yw.scrollLeft = yw.scrollWidth;       // this week at the right edge
      const body = $(".sheet-body", el);
      body.classList.add("stretch");                     // this one rubber-bands past its ends, like To-do's Settings page
      body.addEventListener("click", (e) => { const c2 = e.target.closest("[data-k][data-h]"); if (c2) { e.stopPropagation(); inspect(c2.dataset.h, c2.dataset.k); } }, true);
      body.onclick = (e) => {
        const cur = doc().habits[id];                         // always the current record, never the one we opened with
        if (!cur || cur.deleted) return closeSheet();
        const fz = e.target.closest("[data-fz]");
        if (fz) {
          const n = Math.max(0, Math.min(8, Model.habitInfo(cur).freezes + +fz.dataset.fz));
          Hub.patchHabit(id, { freezes: n }, `Freezes ${cur.name}`); $("#fz", el).textContent = `${n}/mo`; render(); return;
        }
        const un = e.target.closest("[data-unrest]");
        if (un) { const r = Widgets.removeRestDay(cur, un.dataset.unrest); un.closest(".chip").remove(); render(); toast("Rest day removed", () => { r.undo(); render(); }); return; }
        if (e.target.closest("[data-unlink]")) { Hub.unlinkTask(id); closeSheet(); render(); toast("Unlinked"); return; }
        if (e.target.closest("[data-edit]")) return edit(id);
        if (e.target.closest("[data-archive]")) { Hub.patchHabit(id, { archived: !cur.archived }, `${cur.archived ? "Unarchive" : "Archive"} ${cur.name}`); closeSheet(); render(); return; }
        const rs = e.target.closest("[data-reset]");
        if (rs) {
          if (!rs.dataset.armed) { rs.dataset.armed = "1"; rs.textContent = "Restart the streak today?"; return; }
          const r = Hub.patchHabit(id, { resetAt: tk(), frozen: [], frozenThrough: "" }, `Start over ${cur.name}`);
          closeSheet(); render(); toast(`${cur.name} starts fresh - history kept`, () => { r.undo(); render(); }); return;
        }
        const del = e.target.closest("[data-delete]");
        if (del) {
          if (!del.dataset.armed) { del.dataset.armed = "1"; del.textContent = "Delete for good"; return; }
          const copy = JSON.parse(JSON.stringify(cur)), days = JSON.parse(JSON.stringify(doc().days[id] || {}));
          Hub.habits.change((d) => { d.habits[id] = { id, deleted: true, updatedAt: HabitSync.stampAfter(cur.updatedAt) }; delete d.days[id]; }, `Delete ${cur.name}`);
          closeSheet(); render();
          toast(`Deleted ${cur.name}`, () => {
            Hub.habits.change((d) => { delete copy._t; d.habits[id] = Object.assign(copy, { updatedAt: HabitSync.stampAfter(d.habits[id] && d.habits[id].updatedAt) }); d.days[id] = Object.assign(d.days[id] || {}, days); }, "Undo delete");
            render();
          });
        }
      };
      $("#rest-form", el).onsubmit = (e) => {
        e.preventDefault();
        const k = $("#rest-day", el).value, cur = doc().habits[id]; if (!k || !cur) return;
        const r = Widgets.restDay(cur, k); closeSheet(); render();
        toast(`Rest day: ${Kit.dayLabel(k)}`, () => { r.undo(); render(); });
      };
    });
  }

  // ---- editor -------------------------------------------------------------------------------------
  function edit(id) {
    const ex = id && doc().habits[id];
    const h = ex ? JSON.parse(JSON.stringify(ex)) : { id: Hub.uid("h"), name: "", description: "", icon: "star", color: "blue", type: "build",
      goal: { period: "none", count: 1 }, perDay: 1, archived: false, order: live().length, createdAt: Date.now(), createdDay: tk() };
    const info = Model.habitInfo(h);
    const f = { type: info.type, limit: info.limit || 0, mode: info.mode, target: info.target, unit: info.unit, step: info.step, sched: info.sched, days: info.days.length ? info.days.slice() : [1, 3, 5],
                period: info.period === "month" ? "month" : "week", quota: info.quota, time: info.time, color: nearestColor(h.color), icon: h.icon,
                bucket: Model.BUCKETS.includes(h.bucket) ? h.bucket : "", stack: h.stack || "" };
    const stackNames = [...new Set(live().map((x) => x.stack).filter(Boolean))];
    const iconGrid = (q = "") => Kit.habitIconNames().filter((n) => !q || n.includes(q.toLowerCase())).slice(0, 96)
      .map((n) => `<button type="button" class="ipick ${n === f.icon ? "on" : ""}" data-icon="${n}" title="${n}">${habitIcon(n)}</button>`).join("");
    const modeFields = () => f.type === "quit"
      ? `<label class="field"><span>Slips allowed a day (0 = none at all)</span><input class="input mono" id="f-limit" inputmode="decimal" value="${fmt(f.limit)}"></label>`
      : f.mode === "count" ? `<div class="row-fields three">
          <label class="field"><span>Goal a day</span><input class="input mono" id="f-target" inputmode="decimal" value="${fmt(f.target)}"></label>
          <label class="field"><span>Unit</span><input class="input" id="f-unit" value="${esc(f.unit)}" placeholder="e.g. L"></label>
          <label class="field"><span>Each tap adds</span><input class="input mono" id="f-step" inputmode="decimal" value="${fmt(f.step)}"></label></div>`
      : f.mode === "timer" ? `<label class="field"><span>Minutes a day</span><input class="input mono" id="f-target" inputmode="numeric" value="${f.target}"></label>` : "";
    const schedFields = () => f.sched === "days"
      ? `<div class="chips" id="f-days">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<button type="button" class="chip c-${f.color} ${f.days.includes(d) ? "on" : ""}" data-d="${d}">${WD[d]}</button>`).join("")}</div>`
      : f.sched === "quota" ? `<div style="display:flex;align-items:center;gap:10px"><button type="button" class="icon-btn boxed" data-q="-1">${icon("minus", "sm")}</button>
          <span class="mono" style="font-size:16px;min-width:22px;text-align:center" id="f-quota">${f.quota}</span><button type="button" class="icon-btn boxed" data-q="1">${icon("plus", "sm")}</button>
          <span class="muted">times a</span><div class="seg" id="f-period"><button type="button" data-p="week" class="${f.period === "week" ? "on" : ""}">week</button><button type="button" data-p="month" class="${f.period === "month" ? "on" : ""}">month</button></div></div>
          <div class="help" style="margin-top:8px">Any days you like. It shows as optional until the days left only just fit what's left to do - then it's due. A week that starts after the habit (or has rest days) asks for proportionally fewer.</div>` : "";
    const schedSeg = () => `<button type="button" data-s="daily" class="${f.sched === "daily" ? "on" : ""}">Every day</button><button type="button" data-s="days" class="${f.sched === "days" ? "on" : ""}">Set days</button>${f.type === "quit" ? "" : `<button type="button" data-s="quota" class="${f.sched === "quota" ? "on" : ""}">X per week</button>`}`;
    openSheet(ex ? "Edit habit" : "New habit", `
      <div class="stack">
        <div style="display:flex;gap:10px;align-items:flex-end">
          <button type="button" class="ibox big c-${f.color}" id="f-iconbtn" aria-label="Choose icon">${habitIcon(f.icon, "lg")}</button>
          <label class="field" style="flex:1"><span>Name</span><input class="input" id="f-name" value="${esc(h.name)}" placeholder="Read, Water, No sugar…" maxlength="60" autofocus></label>
        </div>
        <div id="f-icons" hidden><input class="input" id="f-isearch" placeholder="Search icons" style="margin-bottom:8px"><div class="igrid" id="f-igrid">${iconGrid()}</div></div>
        <label class="field"><span>Note</span><input class="input" id="f-desc" value="${esc(h.description || "")}" placeholder="Optional" maxlength="120"></label>
        <div class="field"><span>Colour</span><div class="swatches" id="f-color">${Kit.COLORS.map((c) => `<button type="button" class="swatch c-${c} ${f.color === c ? "on" : ""}" data-c="${c}" aria-label="${c}">${icon("check", "sm")}</button>`).join("")}</div></div>
        <div class="field"><span>This is a habit to</span><div class="seg full" id="f-type">
          <button type="button" data-t="build" class="${f.type === "build" ? "on" : ""}">Build</button><button type="button" data-t="quit" class="${f.type === "quit" ? "on" : ""}">Quit</button></div></div>
        <div class="field" id="f-modewrap" ${f.type === "quit" ? "hidden" : ""}><span>Track it by</span><div class="seg full" id="f-mode">
          <button type="button" data-m="check" class="${f.mode === "check" ? "on" : ""}">Check off</button><button type="button" data-m="count" class="${f.mode === "count" ? "on" : ""}">Amount</button><button type="button" data-m="timer" class="${f.mode === "timer" ? "on" : ""}">Timer</button></div></div>
        <div id="f-modefields">${modeFields()}</div>
        <div class="field"><span>How often</span><div class="seg full" id="f-sched">${schedSeg()}</div></div>
        <div id="f-schedfields">${schedFields()}</div>
        <label class="field"><span>Time of day (shows on your calendar)</span><input class="input mono" type="time" id="f-time" value="${esc(f.time)}"></label>
        <div class="field"><span>Part of the day</span><div class="seg full" id="f-bucket">
          ${["", ...Model.BUCKETS].map((b) => `<button type="button" data-b="${b}" class="${f.bucket === b ? "on" : ""}">${b ? BUCKET[b] : "Auto"}</button>`).join("")}</div></div>
        <label class="field"><span>Routine (habits with the same routine run one after another)</span><input class="input" id="f-stack" list="f-stacks" value="${esc(f.stack)}" placeholder="e.g. Morning" maxlength="30">
          <datalist id="f-stacks">${stackNames.map((n) => `<option value="${esc(n)}">`).join("")}</datalist></label>
      </div>`, (el) => {
      el.querySelector(".sheet-head h2").insertAdjacentHTML("afterend", `<button class="btn sm" id="f-save">${ex ? "Save" : "Add"}</button>`);

      const refresh = () => { $("#f-modefields", el).innerHTML = modeFields(); $("#f-schedfields", el).innerHTML = schedFields(); $("#f-sched", el).innerHTML = schedSeg(); $("#f-modewrap", el).hidden = f.type === "quit"; };
      const num = (id, min, dflt) => { const x = $(id, el); return x ? Math.max(min, parseFloat(x.value.replace(",", ".")) || dflt) : null; };
      const read = () => {
        const tg = num("#f-target", 0.01, 1); if (tg != null) f.target = tg;
        const u = $("#f-unit", el); if (u) f.unit = u.value.trim();
        const s = num("#f-step", 0.01, 1); if (s != null) f.step = s;
        const l = $("#f-limit", el); if (l) f.limit = Math.max(0, parseFloat(l.value.replace(",", ".")) || 0);
      };
      $(".sheet-body", el).addEventListener("click", (e) => {
        const b = e.target.closest("button"); if (!b) return;
        if (b.id === "f-iconbtn") { $("#f-icons", el).hidden = !$("#f-icons", el).hidden; return; }
        if (b.dataset.icon) { f.icon = b.dataset.icon; $("#f-iconbtn", el).innerHTML = habitIcon(f.icon, "lg"); $$(".ipick", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
        if (b.dataset.c) { f.color = b.dataset.c; $$(".swatch", el).forEach((x) => x.classList.toggle("on", x === b)); $("#f-iconbtn", el).className = `ibox big c-${f.color}`; read(); refresh(); return; }
        if (b.dataset.t) { read(); f.type = b.dataset.t; if (f.type === "quit" && f.sched === "quota") f.sched = "daily"; $$("#f-type button", el).forEach((x) => x.classList.toggle("on", x === b)); refresh(); return; }
        if (b.dataset.m) { read(); f.mode = b.dataset.m; if (f.mode === "timer" && f.target < 2) f.target = 10; if (f.mode === "count" && f.target < 2) { f.target = 2; f.step = 1; } $$("#f-mode button", el).forEach((x) => x.classList.toggle("on", x === b)); refresh(); return; }
        if (b.dataset.s) { read(); f.sched = b.dataset.s; refresh(); return; }
        if (b.dataset.d) { const d = +b.dataset.d; f.days = f.days.includes(d) ? f.days.filter((x) => x !== d) : [...f.days, d]; b.classList.toggle("on"); return; }
        if (b.dataset.q) { f.quota = Math.max(1, Math.min(f.period === "week" ? 7 : 31, f.quota + +b.dataset.q)); $("#f-quota", el).textContent = f.quota; return; }
        if (b.dataset.p) { f.period = b.dataset.p; $$("#f-period button", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
        if (b.dataset.b !== undefined) { f.bucket = b.dataset.b; $$("#f-bucket button", el).forEach((x) => x.classList.toggle("on", x === b)); return; }
      });
      $("#f-isearch", el).oninput = (e) => { $("#f-igrid", el).innerHTML = iconGrid(e.target.value.trim()); };
      $("#f-save", el).onclick = () => {
        read();
        const name = $("#f-name", el).value.trim();
        if (!name) { $("#f-name", el).focus(); return; }
        // one habit per name: ATOM finds habits by name when you speak to it
        if (allHabits().some((x) => x.id !== h.id && x.name.trim().toLowerCase() === name.toLowerCase())) { toast(`You already have a habit called ${name}`); $("#f-name", el).focus(); return; }
        if (f.sched === "days" && !f.days.length) { toast("Pick at least one day"); return; }
        const quit = f.type === "quit";
        const mode = quit ? "count" : f.mode;
        Object.assign(h, { name, description: $("#f-desc", el).value.trim(), icon: f.icon, color: f.color, type: f.type, mode,
          unit: quit ? "" : mode === "count" ? f.unit : mode === "timer" ? "min" : "",
          step: quit ? 1 : mode === "count" ? f.step : mode === "timer" ? 5 : 1, perDay: quit || mode === "check" ? 1 : f.target,
          sched: f.sched, days: f.sched === "days" ? f.days.slice().sort() : [],
          goal: f.sched === "quota" ? { period: f.period, count: f.quota } : { period: f.sched === "daily" ? "day" : "none", count: 1 }, time: $("#f-time", el).value || "",
          dur: mode === "timer" ? f.target : h.dur || 15, stack: $("#f-stack", el).value.trim() });
        if (quit) h.limit = f.limit; else delete h.limit;
        if (f.bucket) h.bucket = f.bucket; else delete h.bucket;
        Hub.saveHabit(h, `${ex ? "Edit" : "Add"} ${name}`);
        closeSheet(); render(); toast(ex ? "Saved" : `Added ${name}`);
      };
    });
  }

  // ---- after a check-in: the burst, and the full-screen one when it was the day's last due habit ------------
  let lastTap = null;
  function afterTap(h, k, r) {
    const tap = lastTap; lastTap = null;
    if (!tap || !h) return;
    const probe = { getBoundingClientRect: () => ({ left: tap.at[0], top: tap.at[1], width: 0, height: 0 }) };
    celebrate(probe, h, r);
    if (k === tk() && r && r.done && tap.left > 0 && dueLeft() === 0) setTimeout(grandCelebration, 420);
    if (k === tk() && r && r.done) streakCheck(tap.best);
  }

  // ---- routine: a stack's habits, one after another; timers start themselves --------------------------
  function routine(name) {
    let auto = false, wasOpen = null;
    const steps = () => (stacks().get(name) || []).map((h) => ({ h, st: Model.habitToday(doc(), h, today(), ws()) })).filter((x) => x.st && !x.st.quit);
    const current = () => steps().find((x) => x.st.state !== "done");
    const paint = (el) => {
      const list = steps(), cur = current(), body = $(".sheet-body", el);
      if (!body) return;
      if (cur && auto && cur.st.info.mode === "timer") {
        const t = Widgets.timerOf(cur.h, tk());
        if (!t || !t.start) Widgets.toggleTimer(cur.h, tk());
      }
      const fin = list.filter((x) => x.st.state === "done").length, p = list.length ? fin / list.length : 0;
      body.innerHTML = `<div class="stack">
        <div class="rt-prog c-teal"><div class="pbar"><i style="--p:${p}"></i></div><b class="mono">${fin}/${list.length}</b></div>
        <div class="list">${list.map((x) => questRow(x.h, x.st, { k: tk() }, cur && x.h.id === cur.h.id && auto ? "spot" : "")).join("")}</div>
        ${cur ? `<div style="display:flex;gap:8px"><button class="btn" id="rt-next" style="flex:1">${icon(auto ? "check" : "play", "sm")} ${auto ? `Done: ${esc(cur.h.name)}` : `Start with ${esc(cur.h.name)}`}</button>
          ${auto ? `<button class="btn ghost" id="rt-skip">${icon("skip", "sm")} Skip</button>` : ""}</div>`
          : `<div class="card allset rt-done c-amber">${TROPHY}<div><b>${esc(name)} done</b><span class="mono">+${fin * XP_PER} XP</span></div></div>`}
        <div class="help">Timers start on their own and move on when they finish.</div></div>`;
      // the last step went in while this sheet was open: the card gets its confetti
      if (wasOpen && !cur) { const tc = $(".rt-done", el); if (tc) { const [x, y] = centre(tc); FX.burst(x, y, ALL5, 18, 1.2, 820); chime(SND.goal, 0.09); Kit.haptic([12, 40, 18]); } }
      wasOpen = !!cur;
      const nx = $("#rt-next", el);
      if (nx) nx.onclick = () => {
        const c = current(); if (!c) return;
        if (!auto) { auto = true; return paint(el); }
        if (c.st.info.mode === "timer") { const t = Widgets.timerOf(c.h, tk()); if (t && t.start) Widgets.toggleTimer(c.h, tk()); }
        const [x, y] = centre(nx), before = dueLeft(), sBefore = bestStreak().n;
        Hub.setHabit(c.h, tk(), c.st.info.target); render(); paint(el);
        FX.burst(x, y, [HEX[nearestColor(c.h.color)] || HEX.teal, HEX.amber, HEX.teal], 12); FX.float(x, y - 30, `+${XP_PER} XP`);
        if (current()) chime(SND.done, 0.07);
        if (before > 0 && dueLeft() === 0) setTimeout(grandCelebration, 500);
        streakCheck(sBefore);
      };
      const sk = $("#rt-skip", el);
      if (sk) sk.onclick = () => { const c = current(); if (!c) return; const r = Widgets.restDay(c.h, tk()); render(); paint(el); toast(`${c.h.name}: skipped (rest day)`, () => { r.undo(); render(); paint(el); }); };
    };
    openSheet(`Routine · ${name}`, "", (el) => {
      Widgets.bindHabitRows($(".sheet-body", el), () => { render(); paint(el); }, afterTap);
      paint(el);
      sheetPaint = () => paint(el);
    }, { onClose: () => { sheetPaint = null; } });
  }

/* app.js 3/3: reminders and wiring - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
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

  /* Settings is its own full-screen page, as in To-do: it slides up over everything and the X (top right,
     beside the title) closes it. Data changes behind it never redraw it, so a sync can't wipe a token
     you're half-way through pasting. */
  let settingsOpen = false;
  function closeSettings() {
    const pg = $("#settings-page");
    if (!settingsOpen) return;
    settingsOpen = false;
    if (pg.contains(document.activeElement)) document.activeElement.blur();
    pg.classList.remove("on");
    pg.setAttribute("aria-hidden", "true");
    clearTimeout(pg._t); pg._t = setTimeout(() => { if (!settingsOpen) { pg.hidden = true; $("#settings-body").innerHTML = ""; } }, 420);
    document.documentElement.classList.remove("page-open");
    $("#btn-settings").focus({ preventScroll: true });
  }
  function settings() {
    const pg = $("#settings-page");
    clearTimeout(pg._t);
    pg.hidden = false; pg.setAttribute("aria-hidden", "false"); pg.scrollTop = 0;
    settingsOpen = true;
    void pg.offsetWidth; pg.classList.add("on");
    document.documentElement.classList.add("page-open");
    const s = doc().settings, cut = +s.dayCutoffHour || 0;
    Hub.settingsSheet({ host: $("#settings-body"), done: closeSettings, extra: `
      <div class="stack">
        <div class="section-label" style="margin:6px 2px -4px">Habits</div>
        <div class="kv card" style="padding:10px 12px"><span>Week starts on</span><div class="seg" id="s-ws"><button data-w="1" class="${s.weekStart === 0 ? "" : "on"}">Monday</button><button data-w="0" class="${s.weekStart === 0 ? "on" : ""}">Sunday</button></div></div>
        <div class="kv card" style="padding:10px 12px"><span>Day ends at</span><div class="seg" id="s-cut">${[0, 2, 3, 4].map((hh) => `<button data-h="${hh}" class="${cut === hh ? "on" : ""}">${hh ? `${hh} AM` : "Midnight"}</button>`).join("")}</div></div>
        <div class="help">Night owl? Until this hour, "today" is still yesterday - "Read before bed" at 00:40 counts for the night you meant.</div>
        <div class="kv card" style="padding:10px 12px"><span>Reminders</span><button class="btn sm ${remindersOn() ? "ghost" : ""}" id="s-remind">${remindersOn() ? "On" : "Turn on"}</button></div>
        <div class="help">One note at a time ("You still haven't logged Reading before bed"), half an hour after a habit's time, or in the evening for habits without one. A web app can only show it while it's open or in a background tab.</div>
        <div class="kv card" style="padding:10px 12px"><span>Sound effects</span><button class="btn sm ${sfxOn() ? "ghost" : ""}" id="s-sfx" aria-pressed="${sfxOn()}">${sfxOn() ? "On" : "Turn on"}</button></div>
        <div class="help">A short chime when you check a habit in, and a bigger one when the day's goal is done.</div>
        <div class="section-label" style="margin:6px 2px -4px">Your data</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost sm" id="s-export">${icon("download", "sm")} Backup (JSON)</button><button class="btn ghost sm" id="s-csv">${icon("download", "sm")} CSV</button>
          <button class="btn ghost sm" id="s-hkout">${icon("download", "sm")} HabitKit</button></div>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><label class="btn ghost sm">${icon("upload", "sm")} Import backup<input type="file" id="s-import" accept="application/json" hidden></label>
          <label class="btn ghost sm">${icon("upload", "sm")} Import from HabitKit<input type="file" id="s-hkin" accept="application/json" hidden></label></div>
        <div class="help">Imports are merged in - nothing you have is overwritten. HabitKit's format isn't published, so its import reads the usual habits + completions lists and tells you how many it took.</div>
      </div>`, mount: (el) => {
      $("#s-ws", el).onclick = (e) => { const b = e.target.closest("[data-w]"); if (!b) return; Hub.setSetting("weekStart", +b.dataset.w); $$("#s-ws button", el).forEach((x) => x.classList.toggle("on", x === b)); render(); };
      $("#s-cut", el).onclick = (e) => { const b = e.target.closest("[data-h]"); if (!b) return; Hub.setSetting("dayCutoffHour", +b.dataset.h); $$("#s-cut button", el).forEach((x) => x.classList.toggle("on", x === b)); day = tk(); render(); };
      $("#s-sfx", el).onclick = (e) => {
        const on = !sfxOn();
        try { localStorage.setItem("hk.sfx", on ? "1" : "0"); } catch (err) { /* */ }
        e.target.textContent = on ? "On" : "Turn on"; e.target.classList.toggle("ghost", on); e.target.setAttribute("aria-pressed", String(on));
        if (on) chime(SND.step, 0.08);
      };
      $("#s-remind", el).onclick = async (e) => {
        if (remindersOn()) { localStorage.setItem(RKEY, "0"); e.target.textContent = "Turn on"; e.target.classList.remove("ghost"); return; }
        if (!("Notification" in window)) { toast("This browser can't show notifications"); return; }
        const p = await Notification.requestPermission();
        if (p === "granted") { localStorage.setItem(RKEY, "1"); e.target.textContent = "On"; e.target.classList.add("ghost"); checkReminder(); } else toast("Notifications are blocked for this app");
      };
      $("#s-export", el).onclick = () => Kit.exportJSON(doc(), "habits");
      $("#s-csv", el).onclick = () => HabitIO.exportCSV(doc());
      $("#s-hkout", el).onclick = () => HabitIO.exportHabitKit(doc());
      $("#s-import", el).onchange = async (e) => {
        const file = e.target.files[0]; if (!file) return;
        try { const d = JSON.parse(await file.text()); await Hub.habits.replaceAll(HabitSync.merge(doc(), d)); closeSheet(); render(); toast("Imported and merged"); }
        catch (err) { toast("That file isn't a habits export"); }
      };
      $("#s-hkin", el).onchange = async (e) => {
        const file = e.target.files[0]; if (!file) return;
        try {
          const r = HabitIO.fromHabitKit(JSON.parse(await file.text()));
          await Hub.habits.replaceAll(HabitSync.merge(doc(), r.doc)); closeSheet(); render();
          toast(`Imported ${r.habits} habit${r.habits === 1 ? "" : "s"}, ${r.days} days${r.skipped ? ` (${r.skipped} skipped)` : ""}`);
        } catch (err) { toast(err.message || "That file isn't a HabitKit backup"); }
      };
    } });
  }

  // ---- wiring -------------------------------------------------------------------------------------
  function setView(v) {
    if (v === view) { scrollTo({ top: 0, behavior: "smooth" }); return; }      // tapping the current tab goes back to the top, like iOS
    view = v; reorder = false;
    try { localStorage.setItem("hk.view", v); } catch (e) { /* */ }
    scrollTo({ top: 0 }); render();
  }
  let today0 = tk();
  /* the app was in the background (a phone PWA's timers don't run there): catch up with the date first */
  function wake() {
    const rolled = Hub.rolledOver();
    if (rolled || tk() !== today0) { today0 = tk(); day = today0; if (!Kit.sheetOpen) render(); }
  }
  function bind() {
    $("#btn-add").innerHTML = icon("plus");
    $("#btn-settings").innerHTML = icon("settings");
    $("#btn-add").onclick = () => edit(null);
    $("#btn-settings").onclick = settings;
    $("#settings-close").innerHTML = icon("x");
    $("#settings-close").onclick = closeSettings;
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && settingsOpen && !Kit.sheetOpen) closeSettings(); });
    const page = $("#page");
    // before the widget handles a tap: where the button is and how many due habits are left (to spot the last one)
    document.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("[data-habit]");
      lastTap = b ? { at: centre(b), el: b, left: dueLeft(), best: bestStreak().n } : null;
    }, true);
    // a finished habit in a routine offers the next one
    Widgets.bindHabitRows(page, render, (h, k, r) => {
      afterTap(h, k, r);
      const stack = Model.habitInfo(h).stack;
      if (!stack || !r || !r.done || k !== tk()) return;
      const next = (stacks().get(stack) || []).find((x) => { const st = Model.habitToday(doc(), x, today(), ws()); return st && !st.quit && st.state !== "done"; });
      if (next) setTimeout(() => toast(`Next in ${stack}: ${next.name}`, () => routine(stack)), 900);
    });
    Kit.bindSwipes(page, (id, act, s) => {
      // a full swipe slid this row out and folded it away: drop it, so the page draws it fresh if it stays
      // (an Undo brings it back) - patching the folded one would leave it hidden
      if (s && s._going) s.remove();
      const h = doc().habits[id];
      if (!h) return;
      const r = Widgets.restDay(h, day);
      render(); toast(`${h.name}: rest day`, () => { r.undo(); render(); });
    });
    document.addEventListener("click", (e) => {
      const v = e.target.closest("[data-view]"); if (v) return setView(v.dataset.view);
      if (e.target.closest("[data-new]")) return edit(null);
      if (e.target.closest("[data-reorder]")) { reorder = !reorder; return render(); }
      const mv = e.target.closest("[data-move]"); if (mv) { e.stopPropagation(); move(mv.dataset.id, +mv.dataset.move); return render(); }
      const rt = e.target.closest("[data-routine]"); if (rt) return routine(rt.dataset.routine);
      if (Kit.sheetOpen) return;
      const cell = e.target.closest(".heat [data-k][data-h]"); if (cell) return inspect(cell.dataset.h, cell.dataset.k);
      if (e.target.closest("[data-stop]")) return;
      const dp = e.target.closest(".daypill"); if (dp) { day = dp.dataset.day; return render(); }
      const d = e.target.closest("[data-detail], [data-habit-open]");
      if (d && !e.target.closest("[data-habit]")) return detail(d.dataset.detail || d.dataset.habitOpen);
    });
    let lastW = innerWidth;
    addEventListener("resize", () => { if (Math.abs(innerWidth - lastW) > 40) { lastW = innerWidth; if (view !== "today") render(); } });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") wake(); });
    addEventListener("focus", wake);
    addEventListener("pageshow", wake);
    setInterval(() => { wake(); checkReminder(); }, 60000);
  }

  bind();
  Hub.init("habits", (app, statusOnly) => {
    if (statusOnly) { renderChrome(); const r = $("#s-syncrows"); if (r) r.innerHTML = Hub.syncRows(); return; }
    if (app !== "habits") return;
    if (!Kit.sheetOpen) render(); else if (sheetPaint) sheetPaint();
  });
  day = today0 = tk();                       // Hub.init applied the night-owl cutoff
  render();
  Kit.loadHabitIcons();
  Kit.onHabitIcons(render);
  Kit.registerSW();
  setTimeout(checkReminder, 3000);
  if (/[?&]open=/.test(location.search)) { const id = new URLSearchParams(location.search).get("open"); setTimeout(() => detail(id), 300); }
})();
