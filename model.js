/* ATOM model - the rules the three apps share, with no DOM: quick-add parsing, recurrence,
 * task views, habit schedules / quotas / streaks / rates, calendar occurrences, and the projection
 * of timed tasks and habits onto the calendar. Runs in the browser (window.Model) and in Node
 * (module.exports) for the tests. Built into each app by web/tools/publish.py.
 *
 * Every record stays in its own app's document (no copies): the calendar reads tasks and habits
 * from their documents and writes completions back to them.
 *
 * Task  (todos.json, ATOM keeps unknown fields): {id, title, notes, done, doneAt, due, priority (= prio 1, for
 *        ATOM), order, createdAt, updatedAt} + prio 1-4, time "HH:MM", dur (min), project (id), section,
 *        parent (task id), tags [], repeat {freq, n, days, nth, wd, dom, after}, lastDone,
 *        deadline "YYYY-MM-DD" (hard deadline; due is the day you plan to do it), blockedBy [task ids],
 *        partial (true: finished by progress 0-100 reaching 100, never a tick), progress,
 *        habitId (completing it logs that habit), reminders [{at (ms) | offsetMin (before due+time), firedAt}],
 *        _f {field: ms} (per-field edit times, docsync.js / atom_sync.py).
 *        Projects live in settings.projects [{id, name, color, sections: [], order, updatedAt, deleted?}],
 *        merged per project; saved filters in settings.filters [{id, name, query, updatedAt}].
 * Habit (habits.json): {id, name, icon, color, goal {period, count}, perDay, archived, order, ...} +
 *        mode check|count|timer, unit, step, sched daily|days|quota, days [0-6], time, dur, rest [day keys],
 *        freezes (per month), frozen [period keys] + frozenThrough (the freeze ledger), type build|quit,
 *        limit (quit: slips allowed a day), createdDay, resetAt, bucket morning|afternoon|evening|anytime,
 *        stack (routine name), linkedTaskId, _t {field: ms} (per-field edit times, habitsync.js).
 *        Days: days[habitId][day] = [value, updatedAt, note?].
 *        settings: weekStart, dayCutoffHour, timers {habitId: {day, start, base, at}}, dismissed {day, ids}.
 * Event (calendar.json): {id, title, day, start, end, location, notes, repeat, until, skip} + cal (layer id).
 */
(function (root) {
/* model.js 1/3: dates recurrence tasks - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  "use strict";

  // ---- dates (local time, no Kit dependency so Node can run this) -----------------------------
  let cutoffHour = 0;                               // habits' night-owl mode, see setDayCutoff
  const pad = (n) => String(n).padStart(2, "0");
  const dkey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
  const addKey = (k, n) => dkey(addDays(parseKey(k), n));
  // today, honouring the habits' night-owl cutoff (setDayCutoff; 0 = midnight, the default everywhere else)
  const todayDate = (now = new Date()) => {
    const n = cutoffHour ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - cutoffHour, now.getMinutes()) : now;
    return new Date(n.getFullYear(), n.getMonth(), n.getDate());
  };
  const startOfWeek = (d, ws = 1) => addDays(d, -((d.getDay() - ws + 7) % 7));
  const daysIn = (y, m) => new Date(y, m + 1, 0).getDate();
  // whole days since 1970 for a local date, counted in UTC so a 23- or 25-hour DST day never skews it
  const dayNum = (d) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
  // a real calendar date or null ("feb 31" must not roll over into March)
  const validDate = (y, m, d) => { const x = new Date(y, m, d); return x.getFullYear() === y && x.getMonth() === m && x.getDate() === d ? x : null; };
  // n months on, the day clamped to the month's length (Jan 31 + 1 month = Feb 28/29)
  const addMonths = (d, n, dom = d.getDate()) => { const t = new Date(d.getFullYear(), d.getMonth() + n, 1); return new Date(t.getFullYear(), t.getMonth(), Math.min(dom, daysIn(t.getFullYear(), t.getMonth()))); };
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
           dom: 1-31 (month/year: the day it's anchored to, so Jan 31 -> Feb 28 -> Mar 31),
           after: true = counted from the day it was completed}
     atom_todos.py implements the same rules; tests/todo_cases.json holds the shared test vectors. */
  function nextDue(rule, fromKey) {                 // the first occurrence strictly after fromKey
    const from = parseKey(fromKey), n = Math.max(1, rule.n || 1);
    switch (rule.freq) {
      case "day": return addKey(fromKey, n);
      case "week":
        if (rule.days && rule.days.length) {
          const ws = dayNum(startOfWeek(from, 1));
          for (let i = 1; i <= 7 * n + 7; i++) {
            const d = addDays(from, i), weeks = Math.round((dayNum(startOfWeek(d, 1)) - ws) / 7);
            if (rule.days.includes(d.getDay()) && weeks % n === 0) return dkey(d);
          }
        }
        return addKey(fromKey, 7 * n);
      case "month": {
        if (rule.nth) {
          for (let i = 0; i < 24 * n; i++) {
            const month = new Date(from.getFullYear(), from.getMonth() + i, 1);
            const d = nthWeekday(month.getFullYear(), month.getMonth(), rule.nth, rule.wd);
            if (d && d > from && i % n === 0) return dkey(d);
          }
          return addKey(fromKey, 30);
        }
        return dkey(addMonths(from, n, rule.dom || from.getDate()));
      }
      case "year": return dkey(addMonths(from, 12 * n, rule.dom || from.getDate()));
      default: return addKey(fromKey, 1);
    }
  }
  /* a month/year repeat remembers the day of the month it started on (dom), so a short month can't
     drag it to the 28th for good. Returns the rule unchanged when there's nothing to anchor. */
  function anchorRepeat(rule, dueKey) {
    if (!rule || !dueKey || rule.nth || (rule.freq !== "month" && rule.freq !== "year")) return rule;
    if (rule.dom) return rule;
    return Object.assign({}, rule, { dom: parseKey(dueKey).getDate() });
  }
  function firstDue(rule, todayKey) {               // on or after today
    if ((rule.freq === "week" && rule.days && rule.days.length) || (rule.freq === "month" && rule.nth)) {
      return nextDue(Object.assign({}, rule, { n: 1 }), addKey(todayKey, -1));
    }
    return todayKey;
  }
  /* completing a repeating task moves it to its next date after today instead of closing it */
  function nextAfterCompletion(task, todayKey) {
    const r = anchorRepeat(task.repeat, task.due);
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
      s = `${o} ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][r.wd]} of ${n > 1 ? `every ${n} months` : "the month"}`;
    } else {
      const unit = { day: "day", week: "week", month: "month", year: "year" }[r.freq] || "day";
      s = n === 1 ? { day: "Every day", week: "Every week", month: "Every month", year: "Every year" }[r.freq] : `Every ${n} ${unit}s`;
    }
    return r.after ? `${s} after done` : s;
  }
  /* the text form of a rule that parseQuick reads back into the same rule (the repeat field in the
     task editor shows this, so saving without touching it can't change the rule) */
  const WD_ABBR = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const ORD_WORD = { 1: "first", 2: "second", 3: "third", 4: "fourth", "-1": "last" };
  function repeatToInput(r) {
    if (!r) return "";
    const n = Math.max(1, r.n || 1);
    const every = (unit) => (n === 1 ? `every ${unit}` : `every ${n} ${unit}s`);
    if (r.freq === "week" && r.days && r.days.length) {
      const d = [...new Set(r.days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      if (n === 1 && d.join() === "1,2,3,4,5") return "every weekday";
      if (n === 1 && d.join() === "6,0") return "every weekend";
      const names = d.map((x) => WD_ABBR[x]).join(", ");
      return n === 1 ? `every ${names}` : `every ${n} weeks on ${names}`;
    }
    if (r.freq === "month" && r.nth) {
      const what = `${ORD_WORD[r.nth]} ${WEEKDAYS[r.wd]}`;
      return n === 1 ? `every ${what} of the month` : `every ${n} months on the ${what}`;
    }
    const s = every({ day: "day", week: "week", month: "month", year: "year" }[r.freq] || "day");
    return r.after ? `${s} after completion` : s;
  }

  // ---- quick-add parsing ---------------------------------------------------------------------
  /* "Submit physics lab tomorrow at 5pm #school !high" ->
     {title: "Submit physics lab", due, time: "17:00", project: "school", prio: 1, spans: [{start, end, kind}]}
     spans point into the original text so the field can highlight what was understood.

     Rules (atom_todos.parse_quick follows the same ones; tests/todo_cases.json checks both):
     - Clear phrases are read anywhere: !high/!1-4, p1-p4 (any case), a lone "!", #project (the first one),
       @tag, every ..., today/tomorrow, on|by <day>, next <weekday>, in N days/weeks/months, dec 3 / 3 dec /
       dec3 (2027), 2026-12-03, 5pm / 5:30pm / 5p, 17:30, noon, for 30m / for 1h.
     - A date / time is when you plan to do it (due, time). "due <date> [time]" (or {fri 5pm}) is the
       deadline instead (deadline, deadlineTime): "hello jan12 12am due jan 15 12am".
     - "par" makes a partial task (partial: true): it is finished by dragging its progress to 100%.
     - Words that are often just words are read only at the very start or end of what's left:
       a bare weekday, a short weekday (end only, not after "the", never "sat"/"sun" at the start),
       "at 5", 30m / 1.5h.
     - A date that isn't on the calendar (feb 31) stays in the title. Only the first date, time,
       duration, priority, project and repeat are taken; a second one stays in the title.
     - Text in "quotes" is never read (the quotes are dropped from the title); opt.off lists kinds to
       leave alone (the quick-add field's "don't read this" taps). */
  const MON_RE = "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)\\.?";
  const DAY_RE = "(monday|tuesday|wednesday|thursday|friday|saturday|sunday)";
  const DAY_ABBR = "(mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)";
  const DAY_ANY = "(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues|tue|wed|thurs|thur|thu|fri|sat|sun)";
  const DAY_LIST = `(${DAY_ANY}(?:(?:\\s*,\\s*|\\s+and\\s+|\\s+)${DAY_ANY})*)`;
  const ORD_RE = "(first|second|third|fourth|last|1st|2nd|3rd|4th)";
  const PRIO_WORD = { high: 1, h: 1, urgent: 1, 1: 1, med: 2, medium: 2, m: 2, 2: 2, low: 3, l: 3, 3: 3, none: 4, 4: 4 };
  const ARTICLE = /(?:^|\s)(the|a|an|my|your|our|their|his|her|this|that|in|at|of|to)\s*$/i;
  const FIELD_OF = { date: "due", time: "time", dur: "dur", prio: "prio", project: "project", repeat: "repeat", deadline: "deadline", partial: "partial" };
  // what may follow "due": a date, a time, or both (either order) - read again by an inner parse
  const DUE_DATE = `(?:today|tonight|tomorrow|tmrw|tmr|next\\s+week|next\\s+month|in\\s+\\d+\\s+(?:days?|weeks?|months?|years?)|(?:next\\s+)?${DAY_ANY}` +
    `|\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}(?:st|nd|rd|th)?\\s*${MON_RE}(?:,?\\s+\\d{4})?|${MON_RE}\\s*\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?)`;
  const DUE_TIME = "(?:\\d{1,2}(?::\\d{2})?\\s?(?:am|pm|a|p)|noon|midday|midnight|(?:[01]?\\d|2[0-3]):[0-5]\\d)";
  const DUE_RE = `due\\s+(${DUE_DATE}(?:,?\\s+(?:at\\s+)?${DUE_TIME})?|(?:at\\s+)?${DUE_TIME}(?:,?\\s+(?:on\\s+)?${DUE_DATE})?)`;
  const HIDE = "\u0001";
  const monthIndex = (w) => MONTHS.findIndex((m) => m.startsWith(w.toLowerCase().replace(".", "").slice(0, 3)));
  const parseDays = (str) => [...new Set(str.split(/\s*,\s*|\s+and\s+|\s+/).map(weekdayIndex).filter((x) => x >= 0))];

  function parseQuick(text, opt = {}) {
    const today = opt.today ? (typeof opt.today === "string" ? parseKey(opt.today) : opt.today) : todayDate();
    const tk = dkey(today);
    const off = new Set(opt.off || []);
    const src = text || "";
    // "quoted" text is hidden from every pattern; its quote marks are dropped from the title
    const dropped = new Set();
    let s = src.replace(/["“”]([^"“”]*)["“”]/g, (m, inner, at) => {
      dropped.add(at); dropped.add(at + m.length - 1);
      return " " + HIDE.repeat(inner.length) + " ";
    });
    const out = { title: "", due: "", time: "", dur: 0, prio: 0, project: "", tags: [], repeat: null, deadline: "", deadlineTime: "", partial: false, spans: [] };
    const restBefore = (i) => s.slice(0, i);
    const restAfter = (i) => s.slice(i);
    /* one pattern; group 1 is the leading space (or start), so the span skips it.
       o.last: the final match ("Sunday roast ... on sunday"); o.cs: case-sensitive;
       o.edge: "start" | "end" | "either" - only where nothing else is left on that side;
       o.notAfter: a regex the text before the match must not end with */
    function take(re, kind, fn, o = {}) {
      if (off.has(kind) || (FIELD_OF[kind] && out[FIELD_OF[kind]])) return false;
      const r = new RegExp("(^|\\s)" + re + "(?=$|[\\s,.!?])", o.cs ? "g" : "ig");
      let m, found = null;
      while ((m = r.exec(s))) {
        const start = m.index + m[1].length, end = m.index + m[0].length;
        const before = restBefore(start), after = restAfter(end);
        const atStart = !before.trim(), atEnd = !after.replace(/[\s,.!?]/g, "") && !!before.trim();
        const okEdge = !o.edge || (o.edge === "start" ? atStart : o.edge === "end" ? atEnd : atStart || atEnd);
        if (okEdge && !(o.notAfter && o.notAfter.test(before))) { found = { m, start, end }; if (!o.last) break; }
        if (r.lastIndex <= m.index) r.lastIndex = m.index + 1;
      }
      if (!found) return false;
      const { m: hit, start, end } = found;
      if (fn(hit.slice(1), hit[0].slice(hit[1].length)) === false) return false;
      out.spans.push({ start, end, kind });
      s = s.slice(0, start) + " ".repeat(end - start) + s.slice(end);
      return true;
    }
    const setDate = (d) => { if (!d) return false; out.due = dkey(d); return true; };
    const setTime = (h, m) => { if (h >= 0 && h < 24 && m >= 0 && m < 60) { out.time = hhmm(h * 60 + m); return true; } return false; };
    const weekdayAfter = (wd) => addDays(today, ((wd - today.getDay() + 7) % 7) || 7);
    const monthDay = (mi, day, year) => {
      if (mi < 0) return false;
      if (year) return setDate(validDate(+year, mi, day));
      let d = validDate(today.getFullYear(), mi, day);
      if (!d || d < today) d = validDate(today.getFullYear() + 1, mi, day);
      return setDate(d);
    };

    // ---- clear phrases, read anywhere
    take("!(high|h|urgent|med|medium|m|low|l|none|[1-4])", "prio", (g) => { out.prio = PRIO_WORD[g[1].toLowerCase()]; })
    || take("!", "prio", () => { out.prio = 1; })
    || take("p([1-4])", "prio", (g) => { out.prio = +g[1]; });
    take("#([a-z][\\w-]*)", "project", (g) => { out.project = g[1]; });
    take("par", "partial", () => { out.partial = true; });    // a partial task: done by progress, not a tick
    let guard = 0;
    while (guard++ < 10 && take("@(?!(?:noon|midday|midnight)(?![\\w-]))([a-z][\\w-]*)", "tag", (g) => { out.tags.push(g[1].toLowerCase()); }));
    const setDeadline = (g) => {
      const r = parseQuick(g[1], { today, inner: true });
      if (!r.due && !r.time) return false;
      out.deadline = r.due || tk;                  // "due 5pm" is today at 5pm
      out.deadlineTime = r.time;
    };
    take("\\{([^{}]+)\\}", "deadline", setDeadline) || take(DUE_RE, "deadline", setDeadline);

    // repeats
    take(`every\\s+(?:(other)\\s+|(\\d+)\\s+)?weeks?\\s+on\\s+${DAY_LIST}`, "repeat", (g) => {
      out.repeat = { freq: "week", n: g[1] ? 2 : Math.max(1, +(g[2] || 1)), days: parseDays(g[3]) };
    })
    || take(`every\\s+(?:(other)\\s+|(\\d+)\\s+)?months?\\s+on\\s+the\\s+${ORD_RE}\\s+${DAY_RE}`, "repeat", (g) => {
      out.repeat = { freq: "month", n: g[1] ? 2 : Math.max(1, +(g[2] || 1)), nth: ORD[g[3].toLowerCase()], wd: weekdayIndex(g[4]) };
    })
    || take("every(!)?\\s+(?:(other)\\s+)?(?:(\\d+)\\s+)?(day|days|week|weeks|month|months|year|years)(\\s+after\\s+(?:completion|completing|done|it'?s done))?", "repeat",
      (g) => { const unit = g[4].toLowerCase().replace(/s$/, ""); out.repeat = { freq: unit, n: g[2] ? 2 : Math.max(1, +(g[3] || 1)), after: !!(g[1] || g[5]) }; })
    || take("every\\s+weekdays?|weekdays", "repeat", () => { out.repeat = { freq: "week", n: 1, days: [1, 2, 3, 4, 5] }; })
    || take("every\\s+weekends?|weekends", "repeat", () => { out.repeat = { freq: "week", n: 1, days: [6, 0] }; })
    || take(`(?:every\\s+)?${ORD_RE}\\s+${DAY_RE}(?:\\s+of\\s+(?:the|every|each)\\s+month)?`, "repeat", (g, whole) => {
      if (!/every|month/i.test(whole)) return false;     // "first monday" alone isn't a repeat
      out.repeat = { freq: "month", n: 1, nth: ORD[g[1].toLowerCase()], wd: weekdayIndex(g[2]) };
    })
    || take(`every\\s+${DAY_LIST}`, "repeat", (g) => { out.repeat = { freq: "week", n: 1, days: parseDays(g[1]) }; })
    || take("(daily|weekly|monthly|yearly|annually|every\\s+day)", "repeat", (g) => {
      const w = g[1].toLowerCase();
      out.repeat = { freq: w.startsWith("week") ? "week" : w.startsWith("month") ? "month" : w.startsWith("year") || w.startsWith("annual") ? "year" : "day", n: 1 };
    });

    // dates
    take("in\\s+(\\d+)\\s+(days?|weeks?|months?|years?)", "date", (g) => {
      const n = +g[1], u = g[2][0].toLowerCase();
      return setDate(u === "d" ? addDays(today, n) : u === "w" ? addDays(today, 7 * n) : addMonths(today, u === "m" ? n : 12 * n));
    });
    take("next\\s+week", "date", () => setDate(addDays(startOfWeek(today, 1), 7)));
    take("next\\s+month", "date", () => setDate(new Date(today.getFullYear(), today.getMonth() + 1, 1)));
    take("(?:(?:on|by)\\s+)?(today|tonight|tomorrow|tmrw|tmr)", "date", (g) => {
      const w = g[1].toLowerCase();
      return setDate(w === "today" || w === "tonight" ? today : addDays(today, 1));
    });
    take(`(?:(?:on|by)\\s+(next\\s+)?|(next)\\s+)${DAY_RE}`, "date", (g) => {
      let d = weekdayAfter(weekdayIndex(g[3]));
      if ((g[1] || g[2]) && dayNum(d) - dayNum(today) < 7) d = addDays(d, 7);
      return setDate(d);
    }, { last: true });
    take(`(?:on|by)\\s+${DAY_ABBR}`, "date", (g) => setDate(weekdayAfter(weekdayIndex(g[1]))));
    take("(?:(?:on|by)\\s+)?(\\d{4})-(\\d{1,2})-(\\d{1,2})", "date", (g) => setDate(validDate(+g[1], +g[2] - 1, +g[3])));
    take(`(?:(?:on|by)\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s*${MON_RE}(?:,?\\s+(\\d{4}))?`, "date", (g) => monthDay(monthIndex(g[2]), +g[1], g[3]))
    || take(`(?:(?:on|by)\\s+)?${MON_RE}\\s*(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "date", (g) => monthDay(monthIndex(g[1]), +g[2], g[3]));

    // times
    take("(?:at\\s+|@)?(\\d{1,2})(?::(\\d{2}))?(?:\\s?(am|pm)|(a|p))", "time", (g) => {
      const ap = (g[3] || g[4]).toLowerCase();
      if (+g[1] < 1 || +g[1] > 12) return false;
      return setTime(+g[1] % 12 + (ap[0] === "p" ? 12 : 0), +(g[2] || 0));
    })
    || take("(?:at\\s+|@)?(noon|midday|midnight)", "time", (g) => setTime(g[1].toLowerCase() === "midnight" ? 0 : 12, 0))
    || take("(?:at\\s+|@)?([01]?\\d|2[0-3]):([0-5]\\d)", "time", (g) => setTime(+g[1], +g[2]));

    // durations with "for"
    const hours = "(\\d+(?:\\.\\d+)?)\\s?(?:h|hr|hrs|hours?)(?:\\s?(\\d+)\\s?(?:m|min|mins|minutes?))?";
    const minutes = "(\\d+)\\s?(?:m|min|mins|minutes?)";
    const setDur = (m) => { out.dur = Math.round(m); return out.dur > 0 && out.dur <= 24 * 60; };
    take("for\\s+" + hours, "dur", (g) => setDur(+g[1] * 60 + +(g[2] || 0)))
    || take("for\\s+" + minutes, "dur", (g) => setDur(+g[1]));

    // ---- words that are often just words: only at the start or end of what's left. Repeated so
    // "call mum p1 tomorrow" works once "tomorrow" is gone.
    for (let pass = 0; pass < 4; pass++) {
      let got = false;
      got = take(DAY_RE, "date", (g) => setDate(weekdayAfter(weekdayIndex(g[1]))), { edge: "either" }) || got;
      got = take(DAY_ABBR, "date", (g) => setDate(weekdayAfter(weekdayIndex(g[1]))), { edge: "end", notAfter: ARTICLE }) || got;
      got = take("(mon|tues|tue|wed|thurs|thur|thu|fri)", "date", (g) => setDate(weekdayAfter(weekdayIndex(g[1]))), { edge: "start" }) || got;
      got = take("at\\s+(\\d{1,2})", "time", (g) => { const h = +g[1]; return h <= 23 && setTime(h >= 1 && h <= 7 ? h + 12 : h, 0); }, { edge: "end" }) || got;
      got = take(hours, "dur", (g) => setDur(+g[1] * 60 + +(g[2] || 0)), { edge: "end" })
         || take(minutes, "dur", (g) => setDur(+g[1]), { edge: "end" }) || got;
      if (!got) break;
    }

    if (out.time && !out.due && !out.repeat) out.due = tk;      // "call mum at 6pm" means today
    if (out.repeat && !out.due) out.due = firstDue(out.repeat, tk);
    if (out.repeat) out.repeat = anchorRepeat(out.repeat, out.due);
    let title = "";
    for (let i = 0; i < s.length; i++) title += dropped.has(i) ? " " : s[i] === HIDE ? src[i] : s[i];
    out.title = title.replace(/\s+/g, " ").trim();
    if (!out.title && src.trim() && !out.repeat && !opt.inner) {  // "today" alone is a task called "today"
      return { title: src.replace(/["“”]/g, "").replace(/\s+/g, " ").trim(), due: "", time: "", dur: 0, prio: 0, project: "", tags: [], repeat: null, deadline: "", deadlineTime: "", partial: false, spans: [] };
    }
    out.spans.sort((a, b) => a.start - b.start);
    return out;
  }

  // ---- tasks ----------------------------------------------------------------------------------
  const prioOf = (t) => t.prio || (t.priority ? 1 : 4);
  const PRIO_COLOR = { 1: "red", 2: "amber", 3: "blue", 4: "gray" };
  const byDue = (a, b) => ((a.due || "9999") < (b.due || "9999") ? -1 : (a.due || "9999") > (b.due || "9999") ? 1 : 0)
    || ((mins(a.time) ?? 9999) - (mins(b.time) ?? 9999));
  const byOrder = (a, b) => ((a.order || 0) - (b.order || 0)) || ((a.createdAt || 0) - (b.createdAt || 0)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  function taskSort(a, b) { return (prioOf(a) - prioOf(b)) || byDue(a, b) || byOrder(a, b); }
  /* the sort a view can be switched to: smart (priority, date, time, then your order), manual (your
     order only, as dragged), due, prio, title */
  const SORTS = {
    smart: taskSort, manual: byOrder,
    due: (a, b) => byDue(a, b) || (prioOf(a) - prioOf(b)) || byOrder(a, b),
    prio: (a, b) => (prioOf(a) - prioOf(b)) || byOrder(a, b),
    title: (a, b) => String(a.title || "").localeCompare(String(b.title || ""), undefined, { sensitivity: "base", numeric: true }) || byOrder(a, b),
  };
  /* tasks with an unfinished task in blockedBy wait: they leave Today/Upcoming until it's done */
  function isBlocked(t, byId) {
    return (t.blockedBy || []).some((id) => { const b = byId.get(id); return b && !b.done && !b.deleted; });
  }
  const indexTasks = (tasks) => new Map(tasks.map((t) => [t.id, t]));
  /* shown at the top level of a list: not a subtask, or a subtask whose parent is gone, or an open
     subtask under a finished parent (it would be hidden everywhere otherwise) */
  function isTop(t, byId) {
    if (!t.parent) return true;
    const p = byId.get(t.parent);
    return !p || p.deleted || (!!p.done && !t.done);
  }
  /* which open, top-level tasks belong in a view; subtasks are drawn under their parent.
     opt: {sort: SORTS key, days: 7 (upcoming length), showBlocked} */
  function taskView(tasks, view, todayKey, projectId, opt = {}) {
    const byId = opt.byId || indexTasks(tasks);
    const top = tasks.filter((t) => isTop(t, byId));
    const end = addKey(todayKey, (opt.days || 7) - 1);
    const sort = SORTS[opt.sort] || taskSort;
    const ready = (t) => opt.showBlocked || !isBlocked(t, byId);
    switch (view) {
      case "inbox": return top.filter((t) => !t.done && !t.project).sort(sort);
      case "today": return top.filter((t) => !t.done && ((t.due && t.due <= todayKey) || (t.deadline && t.deadline <= todayKey)) && ready(t)).sort(sort);
      case "upcoming": return top.filter((t) => !t.done && t.due && t.due >= todayKey && t.due <= end && ready(t)).sort(sort);
      case "later": return top.filter((t) => !t.done && t.due && t.due > end).sort(SORTS.due);
      case "done": return tasks.filter((t) => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
      case "project": return top.filter((t) => !t.done && t.project === projectId).sort(sort);
      default: return top.filter((t) => !t.done).sort(sort);
    }
  }
  const childrenOf = (tasks, id) => tasks.filter((t) => t.parent === id).sort(byOrder);
  /* a parent's subtasks rolled up: how many, how many done, minutes left, 0-1 progress */
  function rollup(tasks, id) {
    const kids = childrenOf(tasks, id);
    const done = kids.filter((k) => k.done).length;
    const left = kids.reduce((n, k) => n + (k.done ? 0 : +k.dur || 0), 0);
    return { kids, total: kids.length, done, minsLeft: left, progress: kids.length ? done / kids.length : 0 };
  }
  /* a new order value between two neighbours (fractional indexing: one write per move, no renumbering).
     null means "no neighbour on that side". */
  function orderBetween(before, after) {
    const a = before == null ? null : +before, b = after == null ? null : +after;
    if (a == null && b == null) return Date.now();
    if (a == null) return b - 1024;
    if (b == null) return a + 1024;
    return a + (b - a) / 2;
  }

/* model.js 2/3: habits - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
  // ---- habits ---------------------------------------------------------------------------------
  /* Engine rules (atom_habits.py ports them one-for-one; web/kit/habit_vectors.json checks both):
     - a habit starts on its createdDay ("YYYY-MM-DD", timezone-proof), else the local day of createdAt,
       or on its first logged day if earlier; resetAt (a day key) restarts it without deleting history;
       the start is clamped to 2000-01-01 and at most MAX_DAYS back, so a bad import can't lock the tab
     - type "quit": a day is kept while its slips stay <= limit (0 = none at all)
     - quotas are prorated by the days the period really has (creation week, rest days):
       target = ceil(quota * available / periodDays), never more than the available days;
       logs on a rest day still count
     - freezes: h.frozen is the ledger of forgiven periods; after h.frozenThrough, a missed period is
       forgiven automatically only while it protects a running streak, up to h.freezes a month
       (the month the period ends in). settleFreezes() writes those into the ledger once they close. */
  const MAX_DAYS = 5000;
  const MIN_DAY = new Date(2000, 0, 1);
  const BUCKETS = ["morning", "afternoon", "evening", "anytime"];
  const KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

  /* night-owl mode: before this hour the day hasn't rolled over yet (settings.dayCutoffHour, 0-6) */
  function setDayCutoff(h) { cutoffHour = Math.max(0, Math.min(6, Math.floor(+h || 0))); return cutoffHour; }
  const dayCutoff = () => cutoffHour;

  /* per-render memo: Model.useCache(doc, stamp) once per render (stamp = doc revision + today);
     outcomes / streaks / rates / first days are then worked out once per habit, not once per cell */
  let memoCtx = null;
  function useCache(doc, stamp) {
    if (!memoCtx || memoCtx.doc !== doc || memoCtx.stamp !== stamp) memoCtx = { doc, stamp, map: new Map() };
  }
  function memo(doc, key, fn) {
    if (!memoCtx || memoCtx.doc !== doc) return fn();
    if (memoCtx.map.has(key)) return memoCtx.map.get(key);
    const v = fn(); memoCtx.map.set(key, v); return v;
  }

  const sigOf = (h) => [h.updatedAt, h.perDay, h.mode, h.sched, h.type, h.limit, h.step, h.unit, h.time, h.dur, h.freezes,
    h.resetAt, h.createdDay, h.createdAt, h.frozenThrough, h.bucket, (h.days || []).join(","), (h.rest || []).join(","),
    (h.frozen || []).join(","), h.goal ? `${h.goal.period}${h.goal.count}` : ""].join("|");
  const infoCache = typeof WeakMap !== "undefined" ? new WeakMap() : null;
  function habitInfo(h) {
    const sig = sigOf(h), c = infoCache && infoCache.get(h);
    if (c && c.sig === sig) return c.info;
    const g = h.goal || {};
    const quit = h.type === "quit";
    const perDay = +h.perDay > 0 ? +h.perDay : 1;
    const mode = h.mode || (perDay > 1 ? "count" : "check");
    let sched = h.sched || (g.period === "week" || g.period === "month" ? "quota" : "daily");
    if (quit && sched === "quota") sched = "daily";              // "avoid it 3 times a week" isn't a thing
    const info = {
      mode, sched, target: mode === "check" ? 1 : perDay, unit: h.unit || (mode === "timer" ? "min" : ""),
      step: +h.step || (mode === "timer" ? 5 : 1), days: Array.isArray(h.days) ? h.days : [],
      period: sched === "quota" ? (g.period === "month" ? "month" : "week") : "day",
      quota: sched === "quota" ? Math.max(1, +g.count || 1) : 1, time: h.time || "", dur: +h.dur || (mode === "timer" ? perDay : 15),
      rest: new Set(h.rest || []), freezes: h.freezes == null ? 1 : Math.max(0, +h.freezes || 0),
      type: quit ? "quit" : "build", limit: quit ? Math.max(0, +h.limit || 0) : null,
      bucket: BUCKETS.includes(h.bucket) ? h.bucket : bucketOf(h.time),
      stack: h.stack || "", frozen: new Set(h.frozen || []), frozenThrough: h.frozenThrough || "",
      resetAt: KEY_RE.test(h.resetAt || "") ? h.resetAt : "",
    };
    if (infoCache) infoCache.set(h, { sig, info });
    return info;
  }
  function bucketOf(time) {
    const m = mins(time);
    if (m == null) return "anytime";
    return m < 12 * 60 ? "morning" : m < 17 * 60 ? "afternoon" : "evening";
  }
  const value = (doc, h, k) => { const v = ((doc.days || {})[h.id] || {})[k]; return v ? +v[0] || 0 : 0; };
  const noteOf = (doc, h, k) => { const v = ((doc.days || {})[h.id] || {})[k]; return v && v[2] ? v[2] : ""; };
  /* kept that day: reached the goal, or (quit habits) stayed within the limit */
  function doneOn(doc, h, k, info = habitInfo(h)) {
    const v = value(doc, h, k);
    return info.type === "quit" ? v <= info.limit : v >= info.target;
  }
  function scheduledOn(h, d, info = habitInfo(h)) {
    if (info.sched === "days") return info.days.includes(d.getDay());
    return true;
  }
  function periodBounds(d, period, ws) {
    if (period === "month") return [new Date(d.getFullYear(), d.getMonth(), 1), new Date(d.getFullYear(), d.getMonth() + 1, 0)];
    if (period === "day") return [d, d];
    const s = startOfWeek(d, ws); return [s, addDays(s, 6)];
  }
  function createdDayOf(h) {
    if (KEY_RE.test(h.createdDay || "")) return parseKey(h.createdDay);
    const c = new Date(+h.createdAt || Date.now());
    return new Date(c.getFullYear(), c.getMonth(), c.getDate());
  }
  function firstDay(doc, h, t = todayDate()) {
    return memo(doc, `first|${h.id}|${sigOf(h)}|${dkey(t)}`, () => {
      let first = createdDayOf(h);
      let min = null;
      for (const k of Object.keys((doc.days || {})[h.id] || {})) {
        if (KEY_RE.test(k) && (min === null || k < min) && value(doc, h, k) > 0) min = k;
      }
      if (min !== null && parseKey(min) < first) first = parseKey(min);
      const info = habitInfo(h);
      if (info.resetAt && parseKey(info.resetAt) > first) first = parseKey(info.resetAt);
      const floor = addDays(t, -MAX_DAYS);
      if (first < MIN_DAY) first = MIN_DAY;
      if (first < floor) first = floor;
      return first;
    });
  }
  const prorate = (quota, avail, total) => (avail >= total ? quota : Math.min(avail, Math.ceil((quota * avail) / total)));

  /* a flexible quota this period: done (the whole period, up to today), target (prorated), needed, days left from d */
  function quotaState(doc, h, d = todayDate(), ws = 1, info = habitInfo(h), t = todayDate()) {
    const [s, e] = periodBounds(d, info.period, ws), first = firstDay(doc, h, t > d ? t : d);
    let done = 0, avail = 0, left = 0, total = 0;
    for (let x = s; x <= e; x = addDays(x, 1)) {
      const k = dkey(x);
      total++;
      if (x <= t && doneOn(doc, h, k, info)) done++;            // a log on a rest day still counts
      if (info.rest.has(k) || x < first) continue;
      avail++;
      if (x >= d) left++;
    }
    const target = prorate(info.quota, avail, total);
    const doneToday = doneOn(doc, h, dkey(d), info);
    const needed = Math.max(0, target - done);
    const daysLeft = Math.max(0, doneToday && left > 0 ? left - 1 : left);    // today counts as a day left until it's done
    return { done, target, needed, daysLeft, doneToday, urgent: needed > 0 && daysLeft <= needed };
  }
  /* what a habit is doing on a day, for the To-do list's Today view and the Habits app:
     "due" (daily, scheduled), "urgent" (a quota that now needs today), "optional" (a quota with room),
     "done", "slipped" (a quit habit over its limit), or null when it doesn't belong (rest day, not
     scheduled, quota already met, before it started) */
  function habitToday(doc, h, d = todayDate(), ws = 1) {
    if (!h || h.deleted || h.archived) return null;
    const info = habitInfo(h), k = dkey(d);
    if (info.rest.has(k)) return null;
    if (info.type === "quit") {
      if (!scheduledOn(h, d, info)) return null;
      return { state: doneOn(doc, h, k, info) ? "done" : "slipped", info, quit: true };
    }
    if (info.sched === "quota") {
      const q = quotaState(doc, h, d, ws, info);
      if (q.doneToday) return { state: "done", info, q };
      if (q.needed <= 0) return null;
      return { state: q.urgent ? "urgent" : "optional", info, q };
    }
    if (!scheduledOn(h, d, info)) return null;
    return { state: doneOn(doc, h, k, info) ? "done" : "due", info };
  }
  /* each period's outcome, oldest first: kept | missed | frozen | neutral (rest) | open (today / this period).
     cur marks the period still under way. */
  function outcomes(doc, h, t = todayDate(), ws = 1) {
    return memo(doc, `out|${h.id}|${sigOf(h)}|${dkey(t)}|${ws}`, () => outcomesRaw(doc, h, t, ws));
  }
  function outcomesRaw(doc, h, t, ws) {
    const info = habitInfo(h), first = firstDay(doc, h, t), out = [];
    if (first > t) return out;
    if (info.sched === "quota") {
      let [s] = periodBounds(first, info.period, ws), guard = 0;
      while (s <= t && guard++ < MAX_DAYS) {
        const [ps, pe] = periodBounds(s, info.period, ws);
        let done = 0, avail = 0, total = 0;
        for (let x = ps; x <= pe; x = addDays(x, 1)) {
          const k = dkey(x);
          total++;
          if (x <= t && doneOn(doc, h, k, info)) done++;
          if (!info.rest.has(k) && x >= first) avail++;
        }
        const target = prorate(info.quota, avail, total);
        const cur = t <= pe, end = cur ? t : pe;
        out.push({ key: dkey(ps), month: end.getFullYear() * 12 + end.getMonth(), cur,
          r: target <= 0 ? "neutral" : done >= target ? "kept" : cur ? "open" : "missed" });
        s = addDays(pe, 1);
      }
    } else {
      let guard = 0;
      for (let x = first; x <= t && guard++ <= MAX_DAYS; x = addDays(x, 1)) {
        if (!scheduledOn(h, x, info)) continue;
        const k = dkey(x), cur = x.getTime() === t.getTime(), ok = doneOn(doc, h, k, info);
        let r;
        if (info.rest.has(k)) r = "neutral";
        else if (info.type === "quit") r = !ok ? "missed" : cur ? "open" : "kept";   // a slip today breaks it now
        else r = ok ? "kept" : cur ? "open" : "missed";
        out.push({ key: k, month: x.getFullYear() * 12 + x.getMonth(), cur, r });
      }
    }
    applyFreezes(out, info);
    return out;
  }
  function applyFreezes(out, info) {
    const used = {};
    for (const o of out) {
      if (!info.frozen.has(o.key) || o.r !== "missed") continue;
      o.r = "frozen"; used[o.month] = (used[o.month] || 0) + 1;
    }
    let run = 0;
    for (const o of out) {
      if (o.r === "kept") run++;
      else if (o.r === "missed") {
        const open = !info.frozenThrough || o.key > info.frozenThrough;
        if (open && !o.cur && run > 0 && (used[o.month] || 0) < info.freezes) {
          o.r = "frozen"; o.auto = true; used[o.month] = (used[o.month] || 0) + 1;
        } else run = 0;
      }
    }
  }
  /* freezes that protected a streak and whose period has closed -> into the ledger, so changing the
     allowance later never rewrites the past. Returns {frozen, frozenThrough} to save, or null. */
  function settleFreezes(doc, h, t = todayDate(), ws = 1) {
    const info = habitInfo(h), o = outcomes(doc, h, t, ws).filter((x) => !x.cur);
    if (!o.length) return null;
    const through = o[o.length - 1].key;
    if (info.frozenThrough && through <= info.frozenThrough) return null;
    const add = o.filter((x) => x.auto).map((x) => x.key);
    const lag = !info.frozenThrough || Math.round((parseKey(through) - parseKey(info.frozenThrough)) / 864e5) >= 7;
    if (!add.length && !lag) return null;
    return { frozen: [...new Set([...(h.frozen || []), ...add])].sort(), frozenThrough: through };
  }
  function streaks(doc, h, t = todayDate(), ws = 1) {
    return memo(doc, `streak|${h.id}|${sigOf(h)}|${dkey(t)}|${ws}`, () => {
      const o = outcomes(doc, h, t, ws), info = habitInfo(h);
      let best = 0, run = 0;
      for (const x of o) { if (x.r === "kept") best = Math.max(best, ++run); else if (x.r === "missed") run = 0; }
      let cur = 0;
      for (let i = o.length - 1; i >= 0; i--) {
        if (o[i].r === "kept") cur++;
        else if (o[i].r === "missed") break;
      }
      const frozen = o.filter((x) => x.r === "frozen").length;
      return { current: cur, best, frozen, unit: info.sched === "quota" ? info.period : "day" };
    });
  }
  const unitLabel = (unit, n) => (unit === "day" ? (n === 1 ? "day" : "days") : unit === "week" ? (n === 1 ? "week" : "weeks") : n === 1 ? "month" : "months");

  /* completion rate between two days (inclusive), 0-1, or null when nothing was due */
  function rateRange(doc, h, start, t, ws = 1, now = t) {
    const info = habitInfo(h), first = firstDay(doc, h, now);
    if (start < first) start = first;
    if (start > t) return null;
    if (info.sched === "quota") {
      let done = 0, expected = 0, guard = 0;
      let [s] = periodBounds(start, info.period, ws);
      while (s <= t && guard++ < MAX_DAYS) {
        const [ps, pe] = periodBounds(s, info.period, ws);
        let total = 0, avail = 0, win = 0, dWin = 0, after = 0;
        for (let x = ps; x <= pe; x = addDays(x, 1)) {
          const k = dkey(x), rest = info.rest.has(k), inWin = x >= start && x <= t;
          total++;
          if (!rest && x >= first) { avail++; if (inWin) win++; if (x > now) after++; }
          if (inWin && x <= now && doneOn(doc, h, k, info)) dWin++;
        }
        const target = prorate(info.quota, avail, total);
        if (avail && target) {
          if (pe >= now) {                                  // the period under way: only what can't still be made up
            const c = Math.min(dWin, target);
            expected += Math.max(c, target - after); done += c;
          } else {
            const share = (target * win) / avail;
            expected += share; done += Math.min(dWin, share);
          }
        }
        s = addDays(pe, 1);
      }
      return expected > 0 ? Math.min(1, done / expected) : null;
    }
    let done = 0, due = 0;
    for (let x = start; x <= t; x = addDays(x, 1)) {
      const k = dkey(x);
      if (!scheduledOn(h, x, info) || info.rest.has(k)) continue;
      const ok = doneOn(doc, h, k, info);
      if (x.getTime() === now.getTime() && (info.type === "quit" ? ok : !ok)) continue;   // today isn't decided yet
      due++; if (ok) done++;
    }
    return due ? done / due : null;
  }
  /* completion rate over the last n days (null n = since the habit started); null = nothing was due */
  function rate(doc, h, n, t = todayDate(), ws = 1) {
    return memo(doc, `rate|${h.id}|${sigOf(h)}|${n}|${dkey(t)}|${ws}`, () => {
      const start = n ? addDays(t, -(n - 1)) : firstDay(doc, h, t);
      return rateRange(doc, h, start, t, ws, t);
    });
  }
  /* average of the rates that exist (null ones - nothing due - are left out); null if none */
  function avgRate(list) {
    const xs = list.filter((x) => x != null);
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
  }
  function level(doc, h, k, info = habitInfo(h)) {           // heatmap shade 0-4
    const v = value(doc, h, k);
    if (info.type === "quit") return v <= 0 ? 4 : v <= info.limit ? 2 : 0;
    if (v <= 0) return 0;
    const f = v / info.target;
    return f >= 1 ? 4 : f >= 0.66 ? 3 : f >= 0.33 ? 2 : 1;
  }
  /* one gentle line instead of a ping per habit: what's still open today, once it's getting late */
  function nudge(doc, habits, now = new Date(), ws = 1) {
    const d = todayDate(now), m = now.getHours() * 60 + now.getMinutes() + (now.getDate() !== d.getDate() ? 24 * 60 : 0);
    const late = [];
    for (const h of habits) {
      const st = habitToday(doc, h, d, ws);
      if (!st || st.quit || st.state === "done" || st.state === "optional") continue;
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

  // ---- habit analytics (Insights) ---------------------------------------------------------------
  /* per weekday (0 = Sunday) over the last n days: how often it was due and kept. Quotas: how often done. */
  function weekdayStats(doc, h, t = todayDate(), n = 91, ws = 1) {
    return memo(doc, `wd|${h.id}|${sigOf(h)}|${dkey(t)}|${n}|${ws}`, () => {
      const info = habitInfo(h), first = firstDay(doc, h, t), due = [0, 0, 0, 0, 0, 0, 0], done = [0, 0, 0, 0, 0, 0, 0];
      let start = addDays(t, -(n - 1)); if (start < first) start = first;
      for (let x = start; x < t; x = addDays(x, 1)) {            // today isn't decided yet
        const k = dkey(x), wd = x.getDay();
        if (info.rest.has(k)) continue;
        if (info.sched === "quota") { due[wd]++; if (doneOn(doc, h, k, info)) done[wd]++; continue; }
        if (!scheduledOn(h, x, info)) continue;
        due[wd]++; if (doneOn(doc, h, k, info)) done[wd]++;
      }
      return { due, done, rate: due.map((x, i) => (x ? done[i] / x : null)) };
    });
  }
  /* the last 30 days against the 30 before them */
  function trend(doc, h, t = todayDate(), ws = 1, n = 30) {
    const cur = rateRange(doc, h, addDays(t, -(n - 1)), t, ws, t);
    const prev = rateRange(doc, h, addDays(t, -(2 * n - 1)), addDays(t, -n), ws, t);
    return { cur, prev, delta: cur != null && prev != null ? cur - prev : null };
  }
  /* a streak worth keeping that today could still break */
  function atRisk(doc, h, t = todayDate(), ws = 1) {
    const st = habitToday(doc, h, t, ws);
    if (!st || st.quit || !(st.state === "due" || st.state === "urgent")) return null;
    const s = streaks(doc, h, t, ws);
    return s.current >= 3 ? { habit: h, streak: s.current, unit: s.unit } : null;
  }
  /* pairs of day-based habits: how much more often B is kept on days A is kept than on days it isn't */
  function correlations(doc, habits, t = todayDate(), n = 90, ws = 1, minDays = 7) {
    const day = habits.filter((h) => habitInfo(h).sched !== "quota");
    const start = addDays(t, -n), series = new Map();
    for (const h of day) {
      const info = habitInfo(h), first = firstDay(doc, h, t), m = new Map();
      for (let x = start < first ? first : start; x < t; x = addDays(x, 1)) {
        const k = dkey(x);
        if (!scheduledOn(h, x, info) || info.rest.has(k)) continue;
        m.set(k, doneOn(doc, h, k, info));
      }
      series.set(h.id, m);
    }
    const out = [];
    for (const a of day) for (const b of day) {
      if (a.id === b.id) continue;
      const ma = series.get(a.id), mb = series.get(b.id);
      let yes = 0, yesB = 0, no = 0, noB = 0;
      for (const [k, okA] of ma) {
        if (!mb.has(k)) continue;
        if (okA) { yes++; if (mb.get(k)) yesB++; } else { no++; if (mb.get(k)) noB++; }
      }
      if (yes < minDays || no < minDays) continue;
      const lift = yesB / yes - noB / no;
      if (Math.abs(lift) >= 0.15) out.push({ a, b, lift, withA: yesB / yes, withoutA: noB / no, days: yes + no });
    }
    return out.sort((x, y) => Math.abs(y.lift) - Math.abs(x.lift));
  }
  /* day-based habits due on each of the next n days (the To-do list's Upcoming, the calendar's all-day row) */
  function upcomingHabits(doc, fromKey, n = 7, ws = 1) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const d = addDays(parseKey(fromKey), i), k = dkey(d);
      for (const h of Object.values(doc.habits || {})) {
        if (!h || h.deleted || h.archived) continue;
        const info = habitInfo(h);
        if (info.type === "quit" || info.sched === "quota" || info.rest.has(k) || !scheduledOn(h, d, info)) continue;
        out.push({ k, h, info });
      }
    }
    return out;
  }
  /* open gaps of at least dur minutes between from and to (minutes) on a day's items (Model.itemsOn) */
  function freeSlots(items, dur = 30, from = 7 * 60, to = 22 * 60) {
    const busy = items.filter((x) => x.start != null && !x.allDay).map((x) => [x.start, x.end]).sort((a, b) => a[0] - b[0]);
    const out = [];
    let at = from;
    for (const [s, e] of busy) {
      if (s - at >= dur && s > at) out.push({ start: at, end: Math.min(s, to) });
      at = Math.max(at, e);
      if (at >= to) break;
    }
    if (to - at >= dur) out.push({ start: at, end: to });
    return out.filter((x) => x.end - x.start >= dur);
  }

/* model.js 3/3: calendar - one closure with the other parts in this folder (parts.json; built by web/tools/publish.py) */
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
  /* does a repeating task fall on day k? Occurrences are worked out once per task version and kept
     (a month view asks this for 42 days per task) */
  const repeatCache = new Map();
  function repeatsOn(t, k) {
    const key = t.id + "|" + t.due + "|" + JSON.stringify(t.repeat);
    let c = repeatCache.get(key);
    if (!c || k > c.to) {
      if (repeatCache.size > 2000) repeatCache.clear();
      const to = addKey(k > t.due ? k : t.due, 120);
      c = { to, days: new Set(occurrencesBetween(t.repeat, t.due, t.due, to, 5000)) };
      repeatCache.set(key, c);
    }
    return c.days.has(k);
  }
  function itemsOn(d, { events = [], tasks = [], habitsDoc = null, ws = 1, todayKey = dkey(todayDate()), untimedHabits = false, untimedTasks = false } = {}) {
    const k = dkey(d), out = [];
    for (const e of events) {
      if (e.deleted || !occurs(e, d)) continue;
      const s = mins(e.start), en = mins(e.end);
      out.push({ kind: "event", id: e.id, title: e.title, layer: e.cal || "personal", allDay: s == null,
                 start: s, end: s == null ? null : (en != null && en > s ? en : s + 60), src: e });
    }
    for (const t of tasks) {
      // untimedTasks: tasks with a date but no time go in the all-day row (opt-in, so a view that
      // doesn't draw them keeps working)
      if (t.deleted || !t.due || (!t.time && !untimedTasks)) continue;
      let on = t.due === k, future = false;
      // "every 3 days after done" has no fixed future dates - only its next one is shown
      if (!on && t.repeat && !t.repeat.after && !t.done && k > t.due) { on = repeatsOn(t, k); future = on; }
      if (!on) continue;
      const s = mins(t.time);
      out.push({ kind: "task", id: t.id, title: t.title, color: PRIO_COLOR[prioOf(t)], allDay: s == null, start: s,
                 end: s == null ? null : s + Math.max(15, t.dur || 30),
                 done: !!t.done && !future, future, overdue: !t.done && k < todayKey, src: t });
    }
    if (habitsDoc) {
      const ws2 = (habitsDoc.settings && habitsDoc.settings.weekStart === 0) ? 0 : ws;
      for (const h of Object.values(habitsDoc.habits || {})) {
        if (!h || h.deleted || h.archived || (!h.time && !untimedHabits)) continue;
        const info = habitInfo(h);
        if (info.type === "quit" || info.rest.has(k) || !scheduledOn(h, d, info)) continue;
        const s = mins(info.time);
        let optional = false;
        if (info.sched === "quota" && k >= todayKey) {
          const st = habitToday(habitsDoc, h, d, ws2);
          if (!st) continue;
          optional = st.state === "optional";
        } else if (info.sched === "quota" && !doneOn(habitsDoc, h, k, info)) continue;   // past quota days: only the ones done
        out.push({ kind: "habit", id: h.id, title: h.name, color: h.color, allDay: s == null, start: s, end: s == null ? null : s + Math.max(15, info.dur),
                   done: doneOn(habitsDoc, h, k, info), optional, future: k > todayKey, src: h });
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
    nextDue, firstDue, nextAfterCompletion, occurrencesBetween, repeatLabel, repeatToInput, anchorRepeat, parseQuick,
    validDate, addMonths, dayNum,
    prioOf, PRIO_COLOR, taskSort, SORTS, taskView, childrenOf, isBlocked, isTop, indexTasks, rollup, orderBetween,
    habitInfo, value, noteOf, doneOn, scheduledOn, periodBounds, firstDay, quotaState, habitToday, outcomes, streaks, rate, level, nudge,
    BUCKETS, bucketOf, setDayCutoff, dayCutoff, useCache, settleFreezes, unitLabel, rateRange, avgRate, prorate,
    weekdayStats, trend, atRisk, correlations, upcomingHabits, freeSlots,
    LAYERS, occurs, itemsOn, layoutDay };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Model = api;
})(typeof window !== "undefined" ? window : globalThis);
