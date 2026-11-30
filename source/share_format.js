(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  const format = "mwi-layu-loadouts-cloud";
  const uuid = value => typeof value === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value);
  const time = value => Number.isSafeInteger(value) && value >= 0;
  function scene(row) {
    if (!row || !uuid(row.id) || !uuid(row.revision) || !time(row.createdAt) || !time(row.updatedAt) ||
        !(row.removedAt === null || time(row.removedAt)) || typeof row.name !== "string" ||
        !(row.ancestors === undefined || Array.isArray(row.ancestors) && row.ancestors.every(uuid))) throw Error("分享子方案格式无效。");
    const snapshot = app.Core.validateSnapshot(row.snapshot);
    if (snapshot.raw.id !== row.parentId) throw Error("分享子方案父配装不匹配。");
    return { id: row.id, parentId: row.parentId, name: app.Core.name(row.name), revision: row.revision,
      ...(uuid(row.conflictOf) && row.conflictOf !== row.id ? { conflictOf: row.conflictOf } : {}),
      createdAt: row.createdAt, updatedAt: row.updatedAt, removedAt: row.removedAt, snapshot,
      ancestors: [...new Set(row.ancestors || [])].sort() };
  }
  function memory(row) {
    if (!/^\/action_types\/[a-z0-9_]+$/.test(row?.type) || !/^\/actions\/(?:[a-z0-9_]+\/)*[a-z0-9_]+$/.test(row?.action) ||
        !time(row.loadoutId) || !time(row.updatedAt)) throw Error("行动配装记录无效。");
    return { type: row.type, action: row.action, loadoutId: row.loadoutId, updatedAt: row.updatedAt };
  }
  const occupied = message => Object.assign(Error(message), { code: "BOARD_OCCUPIED" });
  function parse(character, loadoutId, text) {
    if (text === "") return { scenes: [], memories: [], native: null };
    let doc;
    try { if (text.length <= 5000000) doc = JSON.parse(text); } catch (_) { /* Report incompatible share content. */ }
    if (doc?.format !== format || ![2, 3].includes(doc.version) || doc.character !== character || doc.loadoutId !== loadoutId ||
        !Array.isArray(doc.scenes) || !Array.isArray(doc.memories)) throw occupied("剪贴板已有其他内容或版本不兼容。");
    const scenes = doc.scenes.map(scene);
    if (new Set(scenes.map(row => row.id)).size !== scenes.length) throw Error("分享方案编号重复。");
    const memories = doc.memories.map(memory);
    if (scenes.some(row => row.parentId !== loadoutId) || memories.some(row => row.loadoutId !== loadoutId)) {
      throw occupied("剪贴板含其他配装的数据。");
    }
    let native = null;
    if (doc.native != null) {
      if (doc.version !== 3 || !time(doc.native.updatedAt)) throw occupied("分享中的原生配装格式无效。");
      const snapshot = app.Core.validateSnapshot(doc.native.snapshot);
      if (!loadoutId || snapshot.raw.id !== loadoutId) throw occupied("分享中的原生配装编号不匹配。");
      native = { snapshot, updatedAt: doc.native.updatedAt };
    }
    return { scenes, memories, native };
  }
  app.ShareFormat = Object.freeze({ format, parse, scene, memory, time });
})(globalThis);
