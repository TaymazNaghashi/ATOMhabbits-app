/* ATOM model - the rules the three apps share, with no DOM: quick-add parsing, recurrence,
 * task views, habit schedules / quotas / streaks / rates, calendar occurrences, and the projection
 * of timed tasks and habits onto the calendar. Runs in the browser (window.Model) and in Node
 * (module.exports) for the tests. Copied into each app by web-kit/copy.py.
 *
 * Every record stays in its own app's document (no copies): the calendar reads tasks and habits
 * from their documents and writes completions back to them.
 *
 * Task  (todos.json, ATOM keeps unknown fields): {id, title, notes, done, doneAt, due, priority (= prio 1, for
 *        ATOM), order, createdAt, updatedAt} + prio 1-4, time "HH:MM", dur (min), project (id), section,
 *        parent (task id), tags [], repeat {freq, n, days, nth, wd, after}, lastDone.
 *        Projects live in settings.projects [{id, name, color, sections: []}].
 * Habit (habits.json): {id, name, icon, color, goal {period, count}, perDay, archived, order, ...} +
 *        mode check|count|timer, unit, step, sched daily|days|quota, days [0-6], time, dur, rest [day keys],
 *        freezes (per month). Days: days[habitId][day] = [value, updatedAt, note?].
 * Event (calendar.json): {id, title, day, start, end, location, notes, repeat, until, skip} + cal (layer id).
 */
(function (root) {
  "use strict";

  // ---- dates (local time, no Kit dependency so Node can run this) -----------------------------
  const pad = (n) => String(n).padStart(2, "0");
  const dkey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const addKey = (k, n) => dkey(addDays(parseKey(k), n));
  const todayDate = () => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), n.getDate()); };
  const startOfWeek = (d, ws = 1) => addDays(d, -((d.getDay() - ws + 7) % 7));
  const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
  const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const mins = (t) => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + (m || 0); };
  const hhmm = (m) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;
  const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const WD_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const ORD = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, last: -1 };

  function weekdayIndex(word) {
    const w = word.toLowerCase();
    return WEEKDAYS.findIndex((n) => w.length >= 3 && n.startsWith(w) && (w.length <= n.length));
  }
  function nthWeekday(y, m, nth, wd) {
    if (nth > 0) {
      const first = new Date(y, m, 1), off = (wd - first.getDay() + 7) % 7, day = 1 + off + (nth - 1) * 7;
      return day <= daysIn(y, m) ? new Date(y, m, day) : null;
    }
    const last = new Date(y, m, daysIn(y, m));
    return addDays(last, -((last.getDay() - wd + 7) % 7));
  }

  // ---- recurrence -------------------------------------------------------------------------------
  /* rule: {freq: "day"|"week"|"month"|"year", n: 1, days: [0-6] (week), nth: 1-4|-1 + wd (month),
           after: true = counted from the day it was completed} */
  function nextDue(rule, fromKey) {                 // the first occurrence strictly after fromKey
    const from = parseKey(fromKey), n = Math.max(1, rule.n || 1);
    switch (rule.freq) {
      case "day": return addKey(fromKey, n);
      case "week":
        if (rule.days && rule.days.length) {
          const ws = startOfWeek(from, 1);
          for (let i = 1; i <= 7 * n + 7; i++) {
            const d = addDays(from, i), weeks = Math.floor((startOfWeek(d, 1) - ws) / (7 * 864e5));
            if (rule.days.includes(d.getDay()) && weeks % n === 0) return dkey(d);
          }
        }
        return addKey(fromKey, 7 * n);
      case "month": {
        if (rule.nth) {
          for (let i = 0; i < 24; i++) {
            const month = new Date(from.getFullYear(), from.getMonth() + i, 1);
            const d = nthWeekday(month.getFullYear(), month.getMonth(), rule.nth, rule.wd);
            if (d && d > from && i % n === 0) return dkey(d);
          }
          return addKey(fromKey, 30);
        }
        const dom = rule.dom || from.getDate();
        const t = new Date(from.getFullYear(), from.getMonth() + n, 1);
        return dkey(new Date(t.getFullYear(), t.getMonth(), Math.min(dom, daysIn(t.getFullYear(), t.getMonth()))));
      }
      case "year": {
        const y = from.getFullYear() + n, m = from.getMonth();
        return dkey(new Date(y, m, Math.min(from.getDate(), daysIn(y, m))));
      }
      default: return addKey(fromKey, 1);
    }
  }
  function firstDue(rule, todayKey) {               // on or after today
    if ((rule.freq === "week" && rule.days && rule.days.length) || (rule.freq === "month" && rule.nth)) {
      return nextDue(Object.assign({}, rule, { n: 1 }), addKey(todayKey, -1));
    }
    return todayKey;
  }
  /* completing a repeating task moves it to its next date after today instead of closing it */
  function nextAfterCompletion(task, todayKey) {
    const r = task.repeat;
    let next = nextDue(r, r.after ? todayKey : (task.due || todayKey));
    let guard = 0;
    while (next <= todayKey && guard++ < 1000) next = nextDue(r, next);
    return next;
  }
  function occurrencesBetween(rule, firstKey, fromKey, toKey, max = 400) {   // for the calendar
    const out = [];
    let k = firstKey, guard = 0;
    while (k <= toKey && guard++ < max) {
      if (k >= fromKey) out.push(k);
      k = nextDue(rule, k);
    }
    return out;
  }
  function repeatLabel(r) {
    if (!r) return "";
    const n = Math.max(1, r.n || 1);
    let s;
    if (r.freq === "week" && r.days && r.days.length) {
      const d = [...r.days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      s = d.join() === "1,2,3,4,5" ? "Every weekday" : d.join() === "6,0" || d.join() === "0,6" ? "Every weekend"
        : "Every " + d.map((x) => WD_SHORT[x]).join(", ");
      if (n > 1) s += ` every ${n} weeks`;
    } else if (r.freq === "month" && r.nth) {
      const o = { 1: "First", 2: "Second", 3: "Third", 4: "Fourth", "-1": "Last" }[r.nth];
      s = `${o} ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][r.wd]} of the month`;
    } else {
      const unit = { day: "day", week: "week", month: "month", year: "year" }[r.freq] || "day";
      s = n === 1 ? { day: "Every day", week: "Every week", month: "Every month", year: "Every year" }[r.freq] : `Every ${n} ${unit}s`;
    }
    return r.after ? `${s} after done` : s;
  }

  // ---- quick-add parsing ---------------------------------------------------------------------
  /* "Submit physics lab tomorrow at 5pm #school !high" ->
     {title: "Submit physics lab", due, time: "17:00", project: "school", prio: 1, spans: [{start, end, kind}]}
     spans point into the original text so the field can highlight what was understood. */
  const MON_RE = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
  const DAY_RE = "(monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
  const DAY_ABBR = "(mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)";
  const ORD_RE = "(first|second|third|fourth|last|1st|2nd|3rd|4th)";
  function parseQuick(text, opt = {}) {
    const today = opt.today ? (typeof opt.today === "string" ? parseKey(opt.today) : opt.today) : todayDate();
    const tk = dkey(today);
    let s = text || "";
    const out = { title: "", due: "", time: "", dur: 0, prio: 0, project: "", tags: [], repeat: null, spans: [] };
    // try one pattern; group 1 is the leading space (or start), so the span skips it
    function take(re, kind, fn, last) {     // last: use the final match ("Sunday roast ... on sunday")
      const r = new RegExp("(^|\\s)" + re + "(?=$|[\\s,.!?])", "ig");
      let m = r.exec(s);
      if (!m) return false;
      if (last) { let n; while ((n = r.exec(s))) m = n; }
      const start = m.index + m[1].length, end = m.index + m[0].length;
      if (fn(m.slice(1), m[0].slice(m[1].length)) === false) return false;
      out.spans.push({ start, end, kind });
      s = s.slice(0, start) + " ".repeat(end - start) + s.slice(end);
      return true;
    }
    const setDate = (d) => { if (!out.due) out.due = dkey(d); };

    // priority, project and tags first, so "pay rent fri !" still ends in a weekday
    const P = { high: 1, h: 1, urgent: 1, 1: 1, med: 2, medium: 2, m: 2, 2: 2, low: 3, l: 3, 3: 3, none: 4, 4: 4 };
    take("!(high|h|urgent|med|medium|m|low|l|none|[1-4])", "prio", (g) => { out.prio = P[g[1].toLowerCase()]; })
    || take("p([1-4])", "prio", (g) => { out.prio = +g[1]; })
    || take("!", "prio", () => { out.prio = 1; });
    take("#([a-z][\\w-]*)", "project", (g) => { out.project = g[1]; });
    let guard = 0;
    while (guard++ < 10 && take("[#@]([a-z][\\w-]*)", "tag", (g) => { out.tags.push(g[1].toLowerCase()); }));

    // repeats
    take("every(!)?\\s+(?:(other)\\s+)?(?:(\\d+)\\s+)?(day|days|week|weeks|month|months|year|years)(\\s+after\\s+(?:completion|completing|done|it'?s done))?", "repeat",
      (g) => { const unit = g[4].replace(/s$/, ""); out.repeat = { freq: unit, n: g[2] ? 2 : +(g[3] || 1), after: !!(g[1] || g[5]) }; })
    || take("every\\s+weekdays?|weekdays", "repeat", () => { out.repeat = { freq: "week", n: 1, days: [1, 2, 3, 4, 5] }; })
    || take("every\\s+weekends?|weekends", "repeat", () => { out.repeat = { freq: "week", n: 1, days: [6, 0] }; })
    || take(`(?:every\\s+)?${ORD_RE}\\s+${DAY_RE}(?:\\s+of\\s+(?:the|every|each)\\s+month)?`, "repeat", (g, whole) => {
      if (!/every|month/i.test(whole)) return false;     // "first monday" alone isn't a repeat
      out.repeat = { freq: "month", n: 1, nth: ORD[g[1].toLowerCase()], wd: weekdayIndex(g[2]) };
    })
    || take(`every\\s+((?:${DAY_RE}|${DAY_ABBR})(?:(?:\\s*,\\s*|\\s+and\\s+|\\s+)(?:${DAY_RE}|${DAY_ABBR}))*)`, "repeat", (g) => {
      const days = g[1].split(/\s*,\s*|\s+and\s+|\s+/).map(weekdayIndex).filter((x) => x >= 0);
      out.repeat = { freq: "week", n: 1, days: [...new Set(days)] };
    })
    || take("(daily|weekly|monthly|yearly|annually|every\\s+day)", "repeat", (g) => {
      const w = g[1].toLowerCase();
      out.repeat = { freq: w.startsWith("week") ? "week" : w.startsWith("month") ? "month" : w.startsWith("year") || w.startsWith("annual") ? "year" : "day", n: 1 };
    });

    // dates
    take("in\\s+(\\d+)\\s+(days?|weeks?|months?)", "date", (g) => {
      const n = +g[1], u = g[2][0].toLowerCase();
      setDate(u === "d" ? addDays(today, n) : u === "w" ? addDays(today, 7 * n) : new Date(today.getFullYear(), today.getMonth() + n, today.getDate()));
    });
    take("next\\s+week", "date", () => setDate(addDays(startOfWeek(today, 1), 7)));
    take("next\\s+month", "date", () => setDate(new Date(today.getFullYear(), today.getMonth() + 1, 1)));
    take(`(?:(?:on|by|due)\\s+)?(today|tonight|tomorrow|tmrw|tmr)`, "date", (g) => {
      const w = g[1].toLowerCase();
      setDate(w === "today" || w === "tonight" ? today : addDays(today, 1));
    });
    take(`(?:(?:on|by|due)\\s+)?(next\\s+)?${DAY_RE}`, "date", (g) => {
      const wd = weekdayIndex(g[2]);
      let d = addDays(today, ((wd - today.getDay() + 7) % 7) || 7);
      if (g[1]) d = addDays(d, d - today < 7 * 864e5 ? 7 : 0);
      setDate(d);
    }, true);
    take(`(?:on|by|due)\\s+${DAY_ABBR}`, "date", (g) => {
      const wd = weekdayIndex(g[1]); setDate(addDays(today, ((wd - today.getDay() + 7) % 7) || 7));
    }) || (/\s\S+\s*$/.test(s) && take(`${DAY_ABBR}\\s*$`, "date", (g) => {
      const wd = weekdayIndex(g[1]); setDate(addDays(today, ((wd - today.getDay() + 7) % 7) || 7));
    }));
    take("(?:(?:on|by|due)\\s+)?(\\d{4})-(\\d{2})-(\\d{2})", "date", (g) => setDate(new Date(+g[1], +g[2] - 1, +g[3])));
    const monthDay = (mi, day) => {
      let d = new Date(today.getFullYear(), mi, day);
      if (d < today) d = new Date(today.getFullYear() + 1, mi, day);
      setDate(d);
    };
    take(`(?:(?:on|by|due)\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON_RE}`, "date", (g) => monthDay(MONTHS.findIndex((m) => m.startsWith(g[2].toLowerCase().slice(0, 3))), +g[1]))
    || take(`(?:(?:on|by|due)\\s+)?${MON_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?`, "date", (g) => monthDay(MONTHS.findIndex((m) => m.startsWith(g[1].toLowerCase().slice(0, 3))), +g[2]));

    // time
    const setTime = (h, m) => { if (h >= 0 && h < 24 && m >= 0 && m < 60) { out.time = hhmm(h * 60 + m); return true; } return false; };
    take("(?:at\\s+|@)?(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm|a|p)", "time", (g) => {
      let h = +g[1] % 12; if (/p/i.test(g[3])) h += 12;
      return +g[1] <= 12 && setTime(h, +(g[2] || 0));
    })
    || take("(?:at\\s+)?(noon|midday|midnight)", "time", (g) => setTime(/mid/i.test(g[1]) && !/day/i.test(g[1]) ? 0 : 12, 0))
    || take("(?:at\\s+)?([01]?\\d|2[0-3]):([0-5]\\d)", "time", (g) => setTime(+g[1], +g[2]))
    || take("at\\s+(\\d{1,2})", "time", (g) => { const h = +g[1]; return h <= 23 && setTime(h <= 7 ? h + 12 : h, 0); });
    if (out.time && !out.due && !out.repeat) out.due = tk;      // "call mum at 6pm" means today

    // duration
    take("(?:for\\s+)?(\\d+(?:\\.\\d+)?)\\s?(?:h|hr|hrs|hours?)(?:\\s?(\\d+)\\s?(?:m|min|mins|minutes?))?", "dur",
      (g) => { out.dur = Math.round(+g[1] * 60 + +(g[2] || 0)); return out.dur > 0; })
    || take("(?:for\\s+)?(\\d+)\\s?(?:m|min|mins|minutes?)", "dur", (g) => { out.dur = +g[1]; return out.dur > 0; });

    if (out.repeat && !out.due) out.due = firstDue(out.repeat, tk);
    out.title = s.replace(/\s+/g, " ").trim();
    out.spans.sort((a, b) => a.start - b.start);
    return out;
  }

  // ---- tasks ----------------------------------------------------------------------------------
  const prioOf = (t) => t.prio || (t.priority ? 1 : 4);
  const PRIO_COLOR = { 1: "red", 2: "amber", 3: "blue", 4: "gray" };
  function taskSort(a, b) {
    return (prioOf(a) - prioOf(b)) || ((a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1 : 0)
      || ((mins(a.time) ?? 9999) - (mins(b.time) ?? 9999)) || ((a.order || 0) - (b.order || 0)) || ((a.createdAt || 0) - (b.createdAt || 0));
  }
  /* which open, top-level tasks belong in a view; subtasks are drawn under their parent */
  function taskView(tasks, view, todayKey, projectId) {
    const top = tasks.filter((t) => !t.parent || !tasks.some((p) => p.id === t.parent));
    const end = addKey(todayKey, 6);
    switch (view) {
      case "inbox": return top.filter((t) => !t.done && !t.project).sort(taskSort);
      case "today": return top.filter((t) => !t.done && t.due && t.due <= todayKey).sort(taskSort);
      case "upcoming": return top.filter((t) => !t.done && t.due && t.due >= todayKey && t.due <= end).sort(taskSort);
      case "done": return tasks.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
      case "project": return top.filter((t) => !t.done && t.project === projectId).sort(taskSort);
      default: return top.filter((t) => !t.done).sort(taskSort);
    }
  }
  const childrenOf = (tasks, id) => tasks.filter((t) => t.parent === id).sort((a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0));

  // ---- habits ---------------------------------------------------------------------------------
  function habitInfo(h) {
    const g = h.goal || {};
    const perDay = Math.max(1, +h.perDay || 1);
    const mode = h.mode || (perDay > 1 ? "count" : "check");
    const sched = h.sched || (g.period === "week" || g.period === "month" ? "quota" : "daily");
    return {
      mode, sched, target: mode === "check" ? 1 : perDay, unit: h.unit || (mode === "timer" ? "min" : ""),
      step: +h.step || (mode === "timer" ? 5 : 1), days: Array.isArray(h.days) ? h.days : [],
      period: sched === "quota" ? (g.period === "month" ? "month" : "week") : "day",
      quota: sched === "quota" ? Math.max(1, +g.count || 1) : 1, time: h.time || "", dur: +h.dur || (mode === "timer" ? perDay : 15),
      rest: new Set(h.rest || []), freezes: h.freezes == null ? 1 : +h.freezes,
    };
  }
  const value = (doc, h, k) => { const v = ((doc.days || {})[h.id] || {})[k]; return v ? +v[0] || 0 : 0; };
  const noteOf = (doc, h, k) => { const v = ((doc.days || {})[h.id] || {})[k]; return v && v[2] ? v[2] : ""; };
  function doneOn(doc, h, k, info = habitInfo(h)) { return value(doc, h, k) >= info.target; }
  function scheduledOn(h, d, info = habitInfo(h)) {
    if (info.sched === "days") return info.days.includes(d.getDay());
    return true;
  }
  function periodBounds(d, period, ws) {
    if (period === "month") return [new Date(d.getFullYear(), d.getMonth(), 1), new Date(d.getFullYear(), d.getMonth() + 1, 0)];
    const s = startOfWeek(d, ws); return [s, addDays(s, 6)];
  }
  function firstDay(doc, h) {
    const c = new Date(h.createdAt || Date.now()), created = new Date(c.getFullYear(), c.getMonth(), c.getDate());
    const keys = Object.keys((doc.days || {})[h.id] || {}).filter((k) => value(doc, h, k) > 0).sort();
    return keys.length && parseKey(keys[0]) < created ? parseKey(keys[0]) : created;
  }
  /* a flexible quota this period: how many are done, how many are still needed, how many days are left */
  function quotaState(doc, h, d = todayDate(), ws = 1, info = habitInfo(h)) {
    const [s, e] = periodBounds(d, info.period, ws);
    let done = 0, rest = 0, left = 0;
    for (let x = s; x <= e; x = addDays(x, 1)) {
      const k = dkey(x);
      if (info.rest.has(k)) { rest++; continue; }
      if (x <= d && doneOn(doc, h, k, info)) done++;
      if (x >= d) left++;
    }
    const target = Math.max(0, info.quota - rest);
    const doneToday = doneOn(doc, h, dkey(d), info);
    const needed = Math.max(0, target - done);
    const daysLeft = doneToday ? left - 1 : left;          // today counts as a day left until it's done
    return { done, target, needed, daysLeft, doneToday, urgent: needed > 0 && daysLeft <= needed };
  }
  /* what a habit is doing today, for the To-do list's Today view and the Habits app:
     "due" (daily, scheduled), "urgent" (a quota that now needs today), "optional" (a quota with room),
     "done", or null when it doesn't belong today (rest day, not scheduled, quota already met) */
  function habitToday(doc, h, d = todayDate(), ws = 1) {
    if (!h || h.deleted || h.archived) return null;
    const info = habitInfo(h), k = dkey(d);
    if (info.rest.has(k)) return null;
    if (info.sched === "quota") {
      const q = quotaState(doc, h, d, ws, info);
      if (q.doneToday) return { state: "done", info, q };
      if (q.needed <= 0) return null;
      return { state: q.urgent ? "urgent" : "optional", info, q };
    }
    if (!scheduledOn(h, d, info)) return null;
    return { state: doneOn(doc, h, k, info) ? "done" : "due", info };
  }
  /* each period's outcome, oldest first: kept | missed | neutral (rest, frozen, not scheduled) | open (today) */
  function outcomes(doc, h, t = todayDate(), ws = 1) {
    const info = habitInfo(h), first = firstDay(doc, h), out = [];
    if (info.sched === "quota") {
      let [s] = periodBounds(first, info.period, ws);
      let guard = 0;
      while (s <= t && guard++ < 2000) {
        const [ps, pe] = periodBounds(s, info.period, ws);
        let done = 0, rest = 0;
        for (let x = ps; x <= pe; x = addDays(x, 1)) {
          const k = dkey(x);
          if (info.rest.has(k)) rest++; else if (x <= t && doneOn(doc, h, k, info)) done++;
        }
        const target = info.quota - rest;
        const current = t >= ps && t <= pe;
        out.push({ key: dkey(ps), month: ps.getFullYear() * 12 + ps.getMonth(),
          r: target <= 0 ? "neutral" : done >= target ? "kept" : current ? "open" : "missed" });
        s = addDays(pe, 1);
      }
    } else {
      for (let x = first; x <= t; x = addDays(x, 1)) {
        if (!scheduledOn(h, x, info)) continue;
        const k = dkey(x);
        out.push({ key: k, month: x.getFullYear() * 12 + x.getMonth(),
          r: info.rest.has(k) ? "neutral" : doneOn(doc, h, k, info) ? "kept" : x.getTime() === t.getTime() ? "open" : "missed" });
      }
    }
    // streak freezes: up to info.freezes missed periods a month are forgiven automatically
    const used = {};
    for (const o of out) {
      if (o.r === "missed" && (used[o.month] || 0) < info.freezes) { o.r = "frozen"; used[o.month] = (used[o.month] || 0) + 1; }
    }
    return out;
  }
  function streaks(doc, h, t = todayDate(), ws = 1) {
    const o = outcomes(doc, h, t, ws);
    let best = 0, run = 0;
    for (const x of o) { if (x.r === "kept") best = Math.max(best, ++run); else if (x.r === "missed") run = 0; }
    let cur = 0;
    for (let i = o.length - 1; i >= 0; i--) {
      if (o[i].r === "kept") cur++;
      else if (o[i].r === "missed") break;
    }
    const frozen = o.filter((x) => x.r === "frozen").length;
    return { current: cur, best, frozen, unit: habitInfo(h).sched === "quota" ? habitInfo(h).period : "day" };
  }
  /* completion rate over the last n days (null = since the habit started), 0-1 */
  function rate(doc, h, n, t = todayDate(), ws = 1) {
    const info = habitInfo(h), first = firstDay(doc, h);
    let start = n ? addDays(t, -(n - 1)) : first;
    if (start < first) start = first;
    if (start > t) return 0;
    if (info.sched === "quota") {
      let done = 0, rest = 0;
      for (let x = start; x <= t; x = addDays(x, 1)) {
        const k = dkey(x);
        if (info.rest.has(k)) rest++; else if (doneOn(doc, h, k, info)) done++;
      }
      const days = Math.round((t - start) / 864e5) + 1 - rest;
      const perDay = info.quota / (info.period === "month" ? 30.4 : 7);
      const expected = Math.max(1, days * perDay);
      return Math.min(1, done / expected);
    }
    let done = 0, due = 0;
    for (let x = start; x <= t; x = addDays(x, 1)) {
      const k = dkey(x);
      if (!scheduledOn(h, x, info) || info.rest.has(k)) continue;
      const ok = doneOn(doc, h, k, info);
      if (x.getTime() === t.getTime() && !ok) continue;      // today isn't missed yet
      due++; if (ok) done++;
    }
    return due ? done / due : 0;
  }
  function level(doc, h, k, info = habitInfo(h)) {           // heatmap shade 0-4
    const v = value(doc, h, k);
    if (v <= 0) return 0;
    const f = v / info.target;
    return f >= 1 ? 4 : f >= 0.66 ? 3 : f >= 0.33 ? 2 : 1;
  }
  /* one gentle line instead of a ping per habit: what's still open today, once it's getting late */
  function nudge(doc, habits, now = new Date(), ws = 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate()), m = now.getHours() * 60 + now.getMinutes();
    const late = [];
    for (const h of habits) {
      const st = habitToday(doc, h, d, ws);
      if (!st || st.state === "done" || st.state === "optional") continue;
      const at = mins(st.info.time);
      if ((at != null && m >= at + 30) || (at == null && m >= 20 * 60)) late.push(h);
    }
    if (!late.length) return null;
    const names = late.map((h) => h.name);
    if (late.length === 1) {
      const at = mins(habitInfo(late[0]).time);
      return { text: `You still haven't logged ${names[0]}${at == null ? " today" : ""}${m >= 21 * 60 ? " before bed" : ""}`, habits: late };
    }
    const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
    return { text: `${late.length} habits still open today: ${list}`, habits: late };
  }

  // ---- calendar -------------------------------------------------------------------------------
  const LAYERS = [
    { id: "work", name: "Work / School", color: "blue" },
    { id: "personal", name: "Personal", color: "violet" },
    { id: "birthdays", name: "Birthdays", color: "amber" },
    { id: "shared", name: "Shared", color: "teal" },
  ];
  const eventParsed = new WeakMap();
  function occurs(e, d) {
    let p = eventParsed.get(e);
    if (!p || p.day !== e.day) { p = { day: e.day, start: parseKey(e.day), skip: new Set(e.skip || []) }; eventParsed.set(e, p); }
    const k = dkey(d);
    if (d < p.start || p.skip.has(k)) return false;
    if (e.until && k > e.until) return false;
    const s = p.start;
    switch (e.repeat || "none") {
      case "none": return k === e.day;
      case "daily": return true;
      case "weekly": return Math.round((d - s) / 864e5) % 7 === 0;
      case "monthly": return d.getDate() === Math.min(s.getDate(), daysIn(d.getFullYear(), d.getMonth()));
      case "yearly":
        if (s.getMonth() === 1 && s.getDate() === 29 && !isLeap(d.getFullYear())) return d.getMonth() === 1 && d.getDate() === 28;
        return d.getMonth() === s.getMonth() && d.getDate() === s.getDate();
      default: return false;
    }
  }

  /* everything the calendar shows on one day, from the three documents, without copying anything:
     events, timed tasks (repeating ones on each future date too) and timed habits on the days they apply */
  function itemsOn(d, { events = [], tasks = [], habitsDoc = null, ws = 1, todayKey = dkey(todayDate()) } = {}) {
    const k = dkey(d), out = [];
    for (const e of events) {
      if (e.deleted || !occurs(e, d)) continue;
      const s = mins(e.start), en = mins(e.end);
      out.push({ kind: "event", id: e.id, title: e.title, layer: e.cal || "personal", allDay: s == null,
                 start: s, end: s == null ? null : (en != null && en > s ? en : s + 60), src: e });
    }
    for (const t of tasks) {
      if (t.deleted || !t.time || !t.due) continue;
      let on = t.due === k, future = false;
      if (!on && t.repeat && !t.done && k > t.due) {
        on = occurrencesBetween(t.repeat, t.due, k, k, 800).includes(k); future = on;
      }
      if (!on) continue;
      const s = mins(t.time);
      out.push({ kind: "task", id: t.id, title: t.title, color: PRIO_COLOR[prioOf(t)], start: s, end: s + Math.max(15, t.dur || 30),
                 done: !!t.done && !future, future, overdue: !t.done && k < todayKey, src: t });
    }
    if (habitsDoc) {
      const ws2 = (habitsDoc.settings && habitsDoc.settings.weekStart === 0) ? 0 : ws;
      for (const h of Object.values(habitsDoc.habits || {})) {
        if (!h || h.deleted || h.archived || !h.time) continue;
        const info = habitInfo(h);
        if (info.rest.has(k) || !scheduledOn(h, d, info)) continue;
        const s = mins(info.time);
        let optional = false;
        if (info.sched === "quota" && k >= todayKey) {
          const st = habitToday(habitsDoc, h, d, ws2);
          if (!st) continue;
          optional = st.state === "optional";
        } else if (info.sched === "quota" && !doneOn(habitsDoc, h, k, info)) continue;   // past quota days: only the ones done
        out.push({ kind: "habit", id: h.id, title: h.name, color: h.color, start: s, end: s + Math.max(15, info.dur),
                   done: doneOn(habitsDoc, h, k, info), optional, src: h });
      }
    }
    return out.sort((a, b) => (!!a.allDay === !!b.allDay ? 0 : a.allDay ? -1 : 1) || (a.start ?? -1) - (b.start ?? -1) || a.title.localeCompare(b.title));
  }
  /* side-by-side columns for overlapping timed items in one day */
  function layoutDay(items) {
    const timed = items.filter((x) => x.start != null).sort((a, b) => a.start - b.start || b.end - a.end);
    const groups = [];
    let group = [], end = -1;
    for (const it of timed) {
      if (it.start >= end && group.length) { groups.push(group); group = []; }
      group.push(it); end = Math.max(end, it.end);
    }
    if (group.length) groups.push(group);
    for (const g of groups) {
      const cols = [];
      for (const it of g) {
        let c = cols.findIndex((last) => last <= it.start);
        if (c < 0) { c = cols.length; cols.push(0); }
        cols[c] = it.end; it.col = c;
      }
      for (const it of g) it.cols = cols.length;
    }
    return timed;
  }

  const api = { pad, dkey, parseKey, addDays, addKey, todayDate, startOfWeek, daysIn, mins, hhmm,
    nextDue, firstDue, nextAfterCompletion, occurrencesBetween, repeatLabel, parseQuick,
    prioOf, PRIO_COLOR, taskSort, taskView, childrenOf,
    habitInfo, value, noteOf, doneOn, scheduledOn, periodBounds, firstDay, quotaState, habitToday, outcomes, streaks, rate, level, nudge,
    LAYERS, occurs, itemsOn, layoutDay };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Model = api;
})(typeof window !== "undefined" ? window : globalThis);
