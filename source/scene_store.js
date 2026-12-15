(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes = root.MWILoadoutScenes || {};
  let opening;
  const listeners = new Set();
  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function notifyLocal(scope) {
    for (const fn of listeners) {
      try { fn(scope); } catch (_) { /* Listener errors must not affect storage commits. */ }
    }
  }
  function open() {
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("mwi-layu-loadout-scenes", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        const store = db.objectStoreNames.contains("scenes")
          ? request.transaction.objectStore("scenes")
          : db.createObjectStore("scenes", { keyPath: "id" });
        if (!store.indexNames.contains("scope")) store.createIndex("scope", "scope", { unique: false });
        if (!store.indexNames.contains("owner")) store.createIndex("owner", "owner", { unique: false });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => { opening = null; reject(Error("无法打开子方案数据库，请检查浏览器存储权限后重试。")); };
      request.onblocked = () => { opening = null; reject(Error("数据库被其他标签页占用，请关闭旧标签页后重试。")); };
    });
    return opening;
  }
  const getAllByOwner = (store, owner) =>
    store.indexNames?.contains?.("owner") ? store.index("owner").getAll(owner) : store.getAll();
  async function transaction(scope, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("scenes", mode), store = tx.objectStore("scenes");
      const request = store.index("scope").getAll(scope);
      let result, error;
      request.onsuccess = () => {
        try { result = work(request.result, store); }
        catch (e) { error = e; tx.abort(); }
      };
      tx.oncomplete = () => {
        if (mode === "readwrite") notifyLocal(scope);
        resolve(result);
      };
      tx.onabort = tx.onerror = () => reject(error || Error("子方案未能保存，原有记录保持不变；请检查存储空间后重试。"));
    });
  }
  function unique(rows, title, except) {
    if (rows.some(row => row.id !== except && !row.removedAt && row.name === title))
      throw Error("已有同名子方案，请改名或选择“更新”。");
  }
  const Core = () => app.Core;
  function record(ctx, title, raw) {
    return { id: crypto.randomUUID(), scope: ctx.scope, owner: ctx.owner, parentId: raw.id,
      name: Core().name(title), snapshot: Core().snapshot(raw), revision: crypto.randomUUID(), createdAt: Date.now(), updatedAt: Date.now(), removedAt: null };
  }
  async function create(ctx, title, expected = null) {
    const row = record(ctx, title, ctx.raw);
    return transaction(ctx.scope, "readwrite", (rows, store) => {
      const matches = rows.filter(old => !old.removedAt && old.name === row.name);
      if (matches.length > 1) throw Error("有多个同名子方案，请先改名后再保存。");
      const before = matches[0];
      if (before) {
        if (!expected || expected.id !== before.id || expected.revision !== before.revision)
          throw Object.assign(Error(`再次点击将覆盖“${row.name}”。`), { code: "NAME_EXISTS", existing: before });
        const updated = { ...revise(before), snapshot: row.snapshot };
        store.put(updated); return updated;
      }
      if (expected) throw Error("待覆盖的子方案已变化，请重新保存。");
      store.add(row); return row;
    });
  }
  function revise(before) {
    return { ...before, updatedAt: Math.max(Date.now(), before.updatedAt + 1), revision: crypto.randomUUID() };
  }
  async function mutate(ctx, expected, action, value) {
    return transaction(ctx.scope, "readwrite", (rows, store) => {
      const before = rows.find(row => row.id === expected.id);
      if (!before || before.revision !== expected.revision) throw Error("这个子方案已在其他标签页更新，请重新读取后再操作。");
      const row = revise(before);
      if (action === "rename") { row.name = Core().name(value); unique(rows, row.name, row.id); }
      else if (action === "snapshot") {
        const raw = Core().isLabyrinthLoadout(before.snapshot.raw)
          ? { ...ctx.raw, loadoutTag: before.snapshot.raw.loadoutTag } : ctx.raw;
        if (Core().inheritsLabyrinthCape(before.snapshot.raw)) raw.keepCurrentCape = true;
        row.snapshot = Core().snapshot(raw);
      }
      else if (action === "remove") { row.removedAt = Date.now(); delete row.conflictOf; }
      else if (action === "restore") { unique(rows, row.name, row.id); row.removedAt = null; }
      else throw Error("无法识别的子方案操作。");
      store.put(row); return row;
    });
  }
  function parseBackup(text, ctx) {
    if (typeof text !== "string" || text.length > 5000000) throw Error("备份超过 5 MB，未导入。");
    let data;
    try { data = JSON.parse(text); } catch (_) { throw Error("备份不是有效 JSON，未导入。"); }
    if (data?.format !== "mwi-layu-loadout-scenes" || data.schemaVersion !== 1 || data.scope !== ctx.scope ||
        !Array.isArray(data.scenes) || data.scenes.length > 200) throw Error("备份格式或所属角色、父配装不匹配，未导入。");
    return data.scenes.map(row => {
      const snapshot = Core().validateSnapshot(row.snapshot);
      if (snapshot.raw.id !== ctx.raw.id || (snapshot.raw.actionTypeHrid || "") !== (ctx.raw.actionTypeHrid || ""))
        throw Error("备份包含其他父配装或配装类型，未导入。");
      return record(ctx, row.name, snapshot.raw);
    });
  }
  async function importBackup(ctx, text, expected = []) {
    const incoming = parseBackup(text, ctx);
    return transaction(ctx.scope, "readwrite", (rows, store) => {
      const byName = new Map();
      for (const row of rows) {
        if (row.removedAt) continue;
        let list = byName.get(row.name);
        if (!list) { list = []; byName.set(row.name, list); }
        list.push(row);
      }
      const added = [], updated = [], conflicts = [], names = new Set();
      for (const row of incoming) {
        if (names.has(row.name)) throw Error("备份中有重复名称，请先区分名称再导入。");
        names.add(row.name);
        const matches = byName.get(row.name) || [];
        if (matches.length) {
          const rowStable = Core().stable(row.snapshot);
          if (matches.some(old => Core().stable(old.snapshot) === rowStable)) continue;
        }
        if (matches.length > 1) throw Error("本地有多个同名子方案，请先改名再导入。");
        if (matches.length) {
          conflicts.push(matches[0]);
          updated.push({ ...revise(matches[0]), snapshot: row.snapshot });
        } else added.push(row);
      }
      const signature = list => Core().stable(list.map(row => [row.id, row.revision]).sort());
      if (signature(conflicts) !== signature(expected)) {
        if (!conflicts.length) throw Error("待覆盖的子方案已变化，请重新选择备份。");
        throw Object.assign(Error("再次点击将覆盖备份中的同名子方案。"), { code: "NAME_EXISTS", existing: conflicts });
      }
      for (const row of added) store.add(row);
      for (const row of updated) store.put(row);
      return added.length + updated.length;
    });
  }
  async function counts(owner) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("scenes", "readonly"), store = tx.objectStore("scenes");
      const request = getAllByOwner(store, owner);
      const result = new Map();
      request.onsuccess = () => {
        for (const row of request.result) {
          if (row.owner === owner && !row.removedAt) {
            result.set(row.parentId, (result.get(row.parentId) || 0) + 1);
          }
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(Error("无法读取子方案数量。"));
    });
  }
  async function listByOwner(owner) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("scenes", "readonly"), store = tx.objectStore("scenes");
      const request = getAllByOwner(store, owner);
      const result = new Map();
      request.onsuccess = () => {
        for (const row of request.result) {
          if (row.owner === owner && !row.removedAt) {
            if (!result.has(row.parentId)) result.set(row.parentId, []);
            result.get(row.parentId).push(row);
          }
        }
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(Error("无法读取已保存的子方案。"));
    });
  }
  async function importBatch(owner, operations) {
    if (!Array.isArray(operations) || !operations.length) {
      return { replaced: 0, created: 0, skipped: 0, touchedScopes: [] };
    }
    const prepared = operations.map(op => {
      const raw = Core().validate(op.raw);
      const snapshot = Core().validateSnapshot(op.snapshot);
      const title = Core().name(op.name);
      if (snapshot.raw.id !== raw.id || (snapshot.raw.actionTypeHrid || "") !== (raw.actionTypeHrid || "")) {
        throw Error(`配装「${raw.name}」与目标子方案类型不匹配，未导入。`);
      }
      return {
        raw,
        parentId: raw.id,
        scope: `${owner}|${raw.id}`,
        name: title,
        snapshot,
        expectedExistingId: op.expectedExistingId || null,
        expectedExistingRevision: op.expectedExistingRevision || null
      };
    });
    const seenKeys = new Set();
    for (const op of prepared) {
      const key = `${op.parentId}\0${op.name}`;
      if (seenKeys.has(key)) throw Error(`同一配装「${op.raw.name}」下存在重复的子方案名称“${op.name}”，请先取消其中一项。`);
      seenKeys.add(key);
    }
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("scenes", "readwrite"), store = tx.objectStore("scenes");
      const request = getAllByOwner(store, owner);
      let summary, error;
      request.onsuccess = () => {
        try {
          const activeByParent = new Map();
          for (const row of request.result) {
            if (row.owner !== owner || row.removedAt) continue;
            if (!activeByParent.has(row.parentId)) activeByParent.set(row.parentId, []);
            activeByParent.get(row.parentId).push(row);
          }
          let replaced = 0, created = 0, skipped = 0;
          const touchedScopes = new Set();
          for (const op of prepared) {
            const active = activeByParent.get(op.parentId) || [];
            const matches = active.filter(row => row.name === op.name);
            if (matches.length > 1) {
              throw Error(`「${op.raw.name}」下有多个同名子方案“${op.name}”，请先改名后再导入。`);
            }
            const before = matches[0] || null;
            if (before) {
              if (op.expectedExistingId && (before.id !== op.expectedExistingId || before.revision !== op.expectedExistingRevision)) {
                throw Error(`「${op.raw.name}」下的子方案“${op.name}”已变化，请重新预览后再导入。`);
              }
              if (Core().stable(before.snapshot) === Core().stable(op.snapshot)) {
                skipped++;
                continue;
              }
              const updated = { ...revise(before), snapshot: op.snapshot };
              store.put(updated);
              replaced++;
              touchedScopes.add(op.scope);
            } else {
              if (op.expectedExistingId) {
                throw Error(`「${op.raw.name}」下待替换的子方案“${op.name}”已变化，请重新预览后再导入。`);
              }
              const added = record({ owner, scope: op.scope, raw: op.raw }, op.name, op.snapshot.raw);
              store.add(added);
              created++;
              touchedScopes.add(op.scope);
            }
          }
          summary = { replaced, created, skipped, touchedScopes: [...touchedScopes] };
        } catch (e) {
          error = e;
          tx.abort();
        }
      };
      tx.oncomplete = () => {
        for (const scope of summary.touchedScopes) notifyLocal(scope);
        resolve(summary);
      };
      tx.onabort = tx.onerror = () => reject(error || Error("一键导入未能保存，原有子方案保持不变；请检查存储空间后重试。"));
    });
  }
  app.Store = Object.freeze({ counts, listByOwner, importBatch, subscribe, list: scope => transaction(scope, "readonly", rows => rows), create, mutate, importBackup,
    exportBackup: (ctx, rows) => JSON.stringify({ format: "mwi-layu-loadout-scenes", schemaVersion: 1, scope: ctx.scope,
      scenes: rows.filter(row => !row.removedAt).map(({ name, snapshot }) => ({ name, snapshot })) }, null, 2) });
})(globalThis);
