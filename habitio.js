/* ATOM Habits - moving data in and out: CSV export (one row per logged day) and HabitKit-style JSON
 * import / export. Habits only (not copied into the other apps).
 *
 * HabitKit's backup format isn't documented; this reads the shape its exports are known to have
 * ({habits: [...], completions: [{habitId, date, amountOfCompletions, timezoneOffsetInMinutes}]})
 * and tolerates missing fields, so an unexpected file is reported, never half-imported. */
(function () {
  "use strict";
  const csvCell = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

  function download(text, name, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const stampName = (base, ext) => `${base}-${Model.dkey(new Date())}.${ext}`;

  /* date,habit,type,value,goal,unit,done,rest,note - every logged or noted day, oldest first */
  function toCSV(doc) {
    const rows = [["date", "habit", "type", "value", "goal", "unit", "done", "rest", "note"]];
    for (const h of Object.values(doc.habits)) {
      if (!h || h.deleted) continue;
      const info = Model.habitInfo(h), days = doc.days[h.id] || {};
      const keys = new Set([...Object.keys(days), ...info.rest]);
      for (const k of keys) {
        rows.push([k, h.name, info.type, Model.value(doc, h, k), info.type === "quit" ? info.limit : info.target, info.unit,
          Model.doneOn(doc, h, k, info) ? 1 : 0, info.rest.has(k) ? 1 : 0, Model.noteOf(doc, h, k)]);
      }
    }
    const head = rows.shift();
    rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1].localeCompare(b[1])));
    return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
  }
  function exportCSV(doc) { download(toCSV(doc), stampName("habits", "csv"), "text/csv"); }

  // ---- HabitKit ---------------------------------------------------------------------------------
  function toHabitKit(doc) {
    const habits = [], completions = [];
    for (const h of Object.values(doc.habits)) {
      if (!h || h.deleted) continue;
      const info = Model.habitInfo(h);
      habits.push({ id: h.id, name: h.name, description: h.description || "", icon: h.icon || "", color: Kit.nearestColor(h.color),
        archived: !!h.archived, orderIndex: h.order || 0, createdAt: new Date(+h.createdAt || Date.now()).toISOString(),
        requiredNumberOfCompletionsPerDay: info.type === "quit" ? 1 : info.target });
      for (const [k, v] of Object.entries(doc.days[h.id] || {})) {
        if (!(+v[0] > 0)) continue;
        completions.push({ id: `${h.id}-${k}`, habitId: h.id, date: `${k}T12:00:00.000Z`, timezoneOffsetInMinutes: 0,
          amountOfCompletions: +v[0], ...(v[2] ? { note: v[2] } : {}) });
      }
    }
    return { exportedBy: "ATOM Habits", habits, completions };
  }
  function exportHabitKit(doc) { download(JSON.stringify(toHabitKit(doc), null, 1), stampName("habitkit", "json"), "application/json"); }

  function dayOf(c) {
    const raw = c.date || c.completedAt || c.day;
    if (typeof raw === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw)) {
      if (c.timezoneOffsetInMinutes == null || !/T/.test(raw)) return raw.slice(0, 10);
      const t = new Date(raw);
      if (isNaN(t)) return raw.slice(0, 10);
      const local = new Date(t.getTime() + +c.timezoneOffsetInMinutes * 60000);
      return local.toISOString().slice(0, 10);
    }
    if (typeof raw === "number") return Model.dkey(new Date(raw));
    return null;
  }
  /* -> {doc, habits, days} (a habits document to merge in), or throws a readable Error */
  function fromHabitKit(data) {
    const hs = Array.isArray(data && data.habits) ? data.habits : null;
    const cs = Array.isArray(data && data.completions) ? data.completions : Array.isArray(data && data.checkins) ? data.checkins : null;
    if (!hs || !cs) throw new Error("That file doesn't look like a HabitKit backup (no habits / completions lists)");
    const now = Date.now(), out = HabitSync.emptyDoc(), ids = new Map();
    hs.forEach((x, i) => {
      if (!x || !x.name) return;
      const id = "hk" + String(x.id || i).replace(/[^\w-]/g, "").slice(0, 24);
      const created = Date.parse(x.createdAt) || now;
      const perDay = Math.max(1, +x.requiredNumberOfCompletionsPerDay || +x.goal || 1);
      ids.set(String(x.id != null ? x.id : i), id);
      out.habits[id] = { id, name: String(x.name).slice(0, 60), description: String(x.description || "").slice(0, 120), icon: "star",
        color: Kit.nearestColor(x.color || "blue"), type: "build", mode: perDay > 1 ? "count" : "check", perDay, sched: "daily",
        goal: { period: "day", count: 1 }, archived: !!x.archived, order: +x.orderIndex || i, createdAt: created,
        createdDay: Model.dkey(new Date(created)), updatedAt: now };
    });
    let n = 0, skipped = 0;
    for (const c of cs) {
      const id = ids.get(String(c && c.habitId)), k = c && dayOf(c);
      if (!id || !k) { skipped++; continue; }
      const amount = +(c.amountOfCompletions != null ? c.amountOfCompletions : c.amount != null ? c.amount : 1) || 1;
      const day = (out.days[id] = out.days[id] || {});
      const prev = day[k] ? +day[k][0] : 0;
      day[k] = [Math.round((prev + amount) * 1000) / 1000, now].concat(c.note ? [String(c.note).slice(0, 500)] : []);
      n++;
    }
    if (!Object.keys(out.habits).length) throw new Error("No habits in that file");
    return { doc: out, habits: Object.keys(out.habits).length, days: n, skipped };
  }

  window.HabitIO = { toCSV, exportCSV, toHabitKit, exportHabitKit, fromHabitKit };
})();
