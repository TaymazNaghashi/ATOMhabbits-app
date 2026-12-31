/* ATOM Habits - data model, merge and GitHub sync.
 *
 * Everything lives in one JSON file (habits.json) on the `data` branch of your private
 * repo, read and written through the GitHub contents API with a token you paste into
 * Settings on each device. The token is kept only in this device's storage - it is never
 * part of the app's code.
 *
 * Document:
 *   { v: 1,
 *     habits:   { <id>: { id, name, description, icon, color, type: "build"|"quit",
 *                         goal: { period: "none"|"day"|"week"|"month", count },
 *                         perDay, archived, order, createdAt, updatedAt, deleted? } },
 *     days:     { <habit id>: { "YYYY-MM-DD": [count, updatedAt, note?] } },
 *     settings: { weekStart: 1 (Mon) | 0 (Sun), updatedAt } }
 *
 * Merging two copies never loses a change: each (habit, day) keeps the copy with the newer
 * updatedAt, and each habit (and the settings) merges field by field: an editor stamps the fields
 * it changed in _t {field: ms, _u: updatedAt}, so a rest day added on the phone and a new time
 * set on the laptop both survive. A record whose updatedAt moved past its _t._u was edited by a
 * copy that doesn't stamp fields, so all of its fields count as edited then. Deleting a habit
 * leaves a { deleted: true } tombstone that wins over an older copy, and its days are dropped
 * (they used to come back from every other device). atom_habits.py merges the same way.
 */
(function () {
  "use strict";

  const BRANCH = "data";
  const FILE = "habits.json";

  // The last copy of each file this page read, as text (the app may change the objects it was parsed
  // into). Re-reads send its ETag: an unchanged file comes back as a 304 with no body, which GitHub
  // doesn't count against the rate limit, instead of the whole document every poll.
  const lastRead = new Map();

  // SYNC-3: `v` is the document's format. An app knows formats up to its SCHEMA: an older document is
  // migrated when read (MIGRATE[v] turns format v into v + 1), and one saved by a newer app is never
  // written back by this one - it would drop what it doesn't understand. Python: atom.suite.sync.
  const SCHEMA = 1;
  const MIGRATE = {};
  function version(d) { const v = Math.floor(Number(d && d.v)); return v >= 1 ? v : 1; }
  function migrated(d, schema, steps) {
    for (let v = version(d); v < schema && steps[v]; v++) d = Object.assign(steps[v](d), { v: v + 1 });
    return d;
  }

  function emptyDoc() {
    return { v: SCHEMA, habits: {}, days: {}, settings: { weekStart: 1, updatedAt: 0 } };
  }

  function normalize(doc) {
    let d = doc && typeof doc === "object" ? doc : {};
    const v = Math.max(version(d), SCHEMA);
    d = migrated(d, SCHEMA, MIGRATE);
    return {
      v,
      habits: d.habits && typeof d.habits === "object" ? d.habits : {},
      days: d.days && typeof d.days === "object" ? d.days : {},
      settings: Object.assign({ weekStart: 1, updatedAt: 0 }, d.settings || {}),
    };
  }

  function newer(a, b, stamp) {
    if (!a) return b;
    if (!b) return a;
    const ta = stamp(a), tb = stamp(b);
    if (ta !== tb) return ta > tb ? a : b;
    // same timestamp: pick deterministically so every device ends up identical
    return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
  }

  /* a field's edit time in a record (see the header) */
  function fieldStamp(r, f) {
    const t = r._t, u = r.updatedAt || 0;
    return t && t._u === u ? (t[f] || 0) : u;
  }
  /* one habit (or the settings): tombstones win or lose whole; otherwise field by field */
  function mergeRecord(a, b) {
    if (!a) return b;
    if (!b) return a;
    const base = newer(a, b, (h) => h.updatedAt || 0);
    if (a.deleted || b.deleted || (!a._t && !b._t) || same(a, b)) return base;
    const out = Object.assign({}, base), t = {};
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => f !== "_t" && f !== "updatedAt").sort();
    for (const f of keys) {
      const ta = fieldStamp(a, f), tb = fieldStamp(b, f);
      const src = ta > tb ? a : tb > ta ? b : null;
      if (src) { if (f in src) out[f] = src[f]; else delete out[f]; }
      if (Math.max(ta, tb)) t[f] = Math.max(ta, tb);
    }
    out.updatedAt = Math.max(a.updatedAt || 0, b.updatedAt || 0);
    t._u = out.updatedAt;
    out._t = t;
    return out;
  }
  /* a write's updatedAt: now, but always after the copy it replaces (a phone whose clock runs
     behind would otherwise lose its newer edit to the older one) */
  const stampAfter = (prev) => Math.max(Date.now(), (+prev || 0) + 1);
  /* a habit edited from `before` to `after`: stamp the changed fields (Hub.saveHabit, Widgets) */
  function stampFields(before, after) {
    const now = stampAfter(before && before.updatedAt);
    const t = Object.assign({}, before && before._t && before._t._u === before.updatedAt ? before._t : {});
    const keys = new Set([...Object.keys(after), ...Object.keys(before || {})]);
    for (const f of keys) {
      if (f === "_t" || f === "updatedAt") continue;
      if (!before || JSON.stringify(before[f]) !== JSON.stringify(after[f])) t[f] = now;
    }
    after.updatedAt = now;
    t._u = now;
    after._t = t;
    return after;
  }

  function merge(a, b) {
    a = normalize(a);
    b = normalize(b);
    const out = emptyDoc();
    for (const id of new Set([...Object.keys(a.habits), ...Object.keys(b.habits)])) {
      out.habits[id] = mergeRecord(a.habits[id], b.habits[id]);
    }
    for (const id of new Set([...Object.keys(a.days), ...Object.keys(b.days)])) {
      if (out.habits[id] && out.habits[id].deleted) continue;          // a deleted habit's history goes with it
      const da = a.days[id] || {}, db = b.days[id] || {}, m = {};
      for (const day of new Set([...Object.keys(da), ...Object.keys(db)])) {
        m[day] = newer(da[day], db[day], (v) => v[1] || 0);
      }
      out.days[id] = m;
    }
    out.settings = mergeRecord(a.settings, b.settings);
    out.v = Math.max(a.v, b.v);
    return out;
  }

  function same(a, b) {
    return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  }

  function canon(v) {                       // key-sorted copy, for comparisons
    if (Array.isArray(v)) return v.map(canon);
    if (v && typeof v === "object") {
      const o = {};
      for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
      return o;
    }
    return v;
  }

  // ---- base64 <-> UTF-8 ----------------------------------------------------------------
  function b64decode(s) {
    const bin = atob(s.replace(/\s/g, ""));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  // ---- GitHub ------------------------------------------------------------------------
  class SyncError extends Error {
    constructor(message, kind) {
      super(message);
      this.kind = kind;                       // "auth" | "missing" | "network" | "conflict" | "other"
    }
  }

  class GitHubStore {
    constructor(repo, token) {
      this.repo = repo;                       // "owner/name"
      this.token = token;
    }

    async _req(method, body, etag) {
      const url = `https://api.github.com/repos/${this.repo}/contents/${FILE}` +
        (method === "GET" ? `?ref=${BRANCH}` : "");
      let res;
      try {
        res = await fetch(url, {
          method,
          cache: "no-store",
          headers: {
            Authorization: `Bearer ${this.token}`,
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            ...(body ? { "Content-Type": "application/json" } : {}),
            ...(etag ? { "If-None-Match": etag } : {}),
          },
          body: body ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        throw new SyncError("Offline - changes are saved on this device", "network");
      }
      if (res.status === 401) throw new SyncError("Token rejected - paste a new one in Settings", "auth");
      if (res.status === 403) {
        const t = await res.text();
        if (/rate limit/i.test(t)) throw new SyncError("GitHub rate limit - retrying soon", "network");
        throw new SyncError("Token can't access the repo (needs Contents: read & write)", "auth");
      }
      if (res.status === 404) throw new SyncError("Repo or data branch not found - check Settings", "missing");
      if (res.status === 409 || res.status === 422) throw new SyncError("conflict", "conflict");
      if (res.status === 304) return res;
      if (!res.ok) throw new SyncError(`GitHub error ${res.status}`, "other");
      return res;
    }

    /* -> { doc, sha, text }: text is the doc's canonical JSON, worked out once per version of the file */
    async load() {
      const key = `${this.repo}/${FILE}`;
      let last = lastRead.get(key);
      const res = await this._req("GET", null, last && last.etag);
      if (res.status !== 304 || !last) {
        const r = await res.json();
        let text = "{}";
        if (r.content) text = b64decode(r.content);
        else if (r.git_url) {                 // files over 1 MB come without inline content
          const raw = await fetch(r.git_url, { cache: "no-store", headers: {
            Authorization: `Bearer ${this.token}`, Accept: "application/vnd.github.raw+json" } });
          if (!raw.ok) throw new SyncError(`GitHub error ${raw.status}`, "other");
          text = await raw.text();
        }
        last = { etag: res.headers.get("ETag"), raw: text, sha: r.sha, text: null };
        lastRead.set(key, last);
      }
      const doc = normalize(JSON.parse(last.raw || "{}"));
      if (last.text === null) last.text = JSON.stringify(canon(doc));
      return { doc, sha: last.sha, text: last.text };
    }

    async save(doc, sha, message) {
      const body = { message, branch: BRANCH, sha,
                     content: b64encode(JSON.stringify(canon(doc), null, 1) + "\n") };
      let res;
      try {
        res = await this._req("PUT", body);
      } catch (e) {
        if (e.kind === "conflict") lastRead.delete(`${this.repo}/${FILE}`);   // re-read it in full
        throw e;
      }
      return (await res.json()).content.sha;
    }
  }

  /* Keeps a local copy (works offline), pushes your changes, and pulls everyone else's.
   * onChange(doc) fires whenever the local copy changes because of a pull. */
  class Syncer {
    constructor({ storageKey, onChange, onStatus, device }) {
      this.key = storageKey;
      this.onChange = onChange;
      this.onStatus = onStatus;
      this.device = device;
      this.doc = this._read("doc") ? normalize(this._read("doc")) : emptyDoc();
      this.dirty = !!this._read("dirty");
      this.lastSync = this._read("lastSync") || 0;
      this.busy = null;
      this.pushTimer = null;
      this.pendingMsg = [];
      this.status = { state: "idle", text: "" };
      this.rev = 0;                           // bumped on every local edit
    }

    _read(k) {
      try { return JSON.parse(localStorage.getItem(`${this.key}.${k}`)); } catch (e) { return null; }
    }
    _write(k, v) {
      try {
        localStorage.setItem(`${this.key}.${k}`, JSON.stringify(v));
        if (k === "doc" && this.storageFull) { this.storageFull = false; this._setStatus(this.status.state, this.status.text); }
      } catch (e) {
        // full (Safari keeps ~5 MB per app) or private mode: say so instead of losing offline check-ins quietly
        if (k === "doc" && !this.storageFull) {
          this.storageFull = true;
          this._setStatus("error", "This device's storage is full - new changes only live until the app closes. Sync or export a backup.");
        }
      }
    }

    get config() {
      return this._read("config") || { repo: "", token: "" };
    }
    set config(c) {
      this._write("config", c);
    }
    get connected() {
      const c = this.config;
      return !!(c.repo && c.token);
    }

    _setStatus(state, text) {
      this.status = { state, text };
      if (this.onStatus) this.onStatus(this.status);
    }

    /* this.doc as canonical JSON, kept until the next local edit (every edit bumps rev) */
    _text() {
      if (!this.canonText || this.canonText.rev !== this.rev) {
        this.canonText = { rev: this.rev, text: JSON.stringify(canon(this.doc)) };
      }
      return this.canonText.text;
    }

    /* Apply a local edit: mutate(doc) changes the document; we save it and schedule a push. */
    change(mutate, message) {
      mutate(this.doc);
      this.rev++;
      this.dirty = true;
      this._write("doc", this.doc);
      this._write("dirty", true);
      if (message) this.pendingMsg.push(message);
      clearTimeout(this.pushTimer);
      this.pushTimer = setTimeout(() => this.sync(), 700);
    }

    replaceAll(doc) {                         // import
      this.doc = normalize(doc);
      this.rev++;
      this.dirty = true;
      this._write("doc", this.doc);
      this._write("dirty", true);
      return this.sync();
    }

    /* Pull, merge, and push if we have anything the server doesn't. Never runs twice at once. */
    sync() {
      if (!this.connected) {
        this._setStatus("local", "Not connected - saved on this device only");
        return Promise.resolve();
      }
      if (this.busy) {
        this.again = true;
        return this.busy;
      }
      this.busy = this._sync().finally(() => {
        this.busy = null;
        if (this.again) {
          this.again = false;
          this.sync();
        }
      });
      return this.busy;
    }

    async _sync() {
      const { repo, token } = this.config;
      const store = new GitHubStore(repo, token);
      this._setStatus("syncing", "Syncing…");
      try {
        for (let attempt = 0; attempt < 5; attempt++) {
          const remote = await store.load();
          if (remote.doc.v > SCHEMA) throw new SyncError("Saved by a newer version of Habits - reload it to update", "newer");
          const rev = this.rev;
          const before = this._text();
          const merged = merge(remote.doc, this.doc);
          const mergedText = JSON.stringify(canon(merged));
          const needPush = mergedText !== remote.text;
          if (needPush) {
            const msgs = this.pendingMsg.splice(0);
            const msg = (msgs.length ? msgs.slice(0, 3).join(", ") + (msgs.length > 3 ? "…" : "")
                         : "Sync") + ` · ${this.device}`;
            try {
              await store.save(merged, remote.sha, msg);
            } catch (e) {
              if (e.kind === "conflict") {           // someone saved in between: merge again
                this.pendingMsg.unshift(...msgs);
                continue;
              }
              this.pendingMsg.unshift(...msgs);
              throw e;
            }
          }
          // edits made while we were talking to GitHub stay dirty for the next round
          const editedMeanwhile = this.rev !== rev;
          // with no edits in between, merged already is this.doc merged with the remote copy
          this.doc = editedMeanwhile ? merge(this.doc, merged) : merged;
          if (!editedMeanwhile) this.canonText = { rev: this.rev, text: mergedText };
          const changed = before !== this._text();
          this.dirty = editedMeanwhile;
          if (changed || editedMeanwhile) this._write("doc", this.doc);
          this._write("dirty", this.dirty);
          this.lastSync = Date.now();
          this._write("lastSync", this.lastSync);
          if (changed && this.onChange) this.onChange(this.doc);
          this._setStatus("ok", "Synced");
          if (editedMeanwhile) this.again = true;
          return;
        }
        throw new SyncError("Kept colliding with another device - will retry", "network");
      } catch (e) {
        this._setStatus(["auth", "missing", "newer"].includes(e.kind) ? "error" : "offline", e.message);
      }
    }
  }

  window.HabitSync = { SCHEMA, merge, mergeRecord, fieldStamp, stampAfter, stampFields, normalize, emptyDoc, same, Syncer, GitHubStore, SyncError };
})();
