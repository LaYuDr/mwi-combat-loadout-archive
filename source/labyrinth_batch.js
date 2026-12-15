(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes = root.MWILoadoutScenes || {};
  const Core = () => app.Core || (typeof require === "function" ? require("./scene_core.js") : null);
  const LABYRINTH_TAG = "【迷宫】";
  const MONSTER_HRID_RE = /^\/monsters\/[a-z0-9_]+$/;
  const MONSTER_META = {
    "/monsters/shadow_archer": { name: "暗影弓手", aliases: ["暗影弓手", "shadow archer", "shadow_archer"] },
    "/monsters/pyre_hunter": { name: "火焰猎手", aliases: ["火焰猎手", "火焰弓手", "pyre hunter", "pyre_hunter"] },
    "/monsters/frost_sniper": { name: "霜冻狙击手", aliases: ["霜冻狙击手", "frost sniper", "frost_sniper"] },
    "/monsters/siren": { name: "海妖", aliases: ["海妖", "siren"] },
    "/monsters/salamander": { name: "火蜥蜴", aliases: ["火蜥蜴", "salamander"] },
    "/monsters/dryad": { name: "树精", aliases: ["树精", "dryad"] },
    "/monsters/giant_scorpion": { name: "巨蝎", aliases: ["巨蝎", "giant scorpion", "giant_scorpion"] },
    "/monsters/giant_mantis": { name: "巨螳螂", aliases: ["巨螳螂", "giant mantis", "giant_mantis"] },
    "/monsters/cyclops": { name: "独眼巨人", aliases: ["独眼巨人", "cyclops"] },
    "/monsters/mimic": { name: "宝箱怪", aliases: ["宝箱怪", "mimic"] }
  };

  function monsterLabel(hrid, fallback = "") {
    if (fallback && typeof fallback === "string" && fallback.trim()) return fallback.trim();
    return MONSTER_META[hrid]?.name || (typeof hrid === "string" ? hrid.split("/").pop() : "") || "";
  }

  function cleanMonsters(list) {
    const out = [], seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const m = typeof item === "string" ? item.trim() : "";
      if (!MONSTER_HRID_RE.test(m) || seen.has(m)) continue;
      seen.add(m);
      out.push(m);
    }
    return out;
  }

  function cleanPositiveIds(list) {
    const out = [], seen = new Set();
    for (const val of Array.isArray(list) ? list : []) {
      const n = Number(val);
      if (!Number.isSafeInteger(n) || n <= 0 || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
    return out;
  }

  function cleanNames(list) {
    const out = [], seen = new Set();
    for (const val of Array.isArray(list) ? list : []) {
      const s = typeof val === "string" ? val.trim() : "";
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s.slice(0, 60));
    }
    return out;
  }

  function normalizeEntryPayload(rawPayload, name) {
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      throw Error(`方案“${name}”缺少有效配装内容。`);
    }
    const payload = {
      ...rawPayload,
      format: "mwi-vue-solo",
      version: 2,
      loadoutTag: LABYRINTH_TAG,
      loadoutName: name
    };
    const choices = Core().parseImportData ? Core().parseImportData(payload) : Core().importChoices(payload);
    if (choices.length !== 1) throw Error(`方案“${name}”配装内容无法识别。`);
    return payload;
  }

  function parseBundle(text) {
    if (typeof text !== "string" || !text.trim()) throw Error("剪贴板或文件内容为空。");
    if (text.length > 5000000) throw Error("导入内容超过 5 MB，未读取。");
    let data;
    try { data = JSON.parse(text); } catch (_) { throw Error("不是有效的 JSON 配装数据。"); }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw Error("无法识别的配装内容。");
    }
    if (data.format === "mwi-layu-loadout-scenes") {
      throw Error("这是单个配装的子方案备份，请在该配装的「子方案 → ⋯ → 导入备份」中导入。");
    }
    if (data.format === "mwi-virtual-loadouts-backup" || data.format === "mwi-virtual-loadout") {
      throw Error("这是虚拟配装格式，请先在规划网站迷宫配装重新点「一键导出」，或在底部「虚拟配装」中导入。");
    }

    if (data.format === "mwi-labyrinth-subplans" && data.version === 1) {
      if (!Array.isArray(data.entries) || !data.entries.length || data.entries.length > 100) {
        throw Error("迷宫子方案包需要包含 1–100 套有效方案。");
      }
      return data.entries.map((entry, idx) => {
        if (!entry || typeof entry !== "object") throw Error(`第 ${idx + 1} 套方案结构无效。`);
        const rawPayload = entry.payload;
        const monsters = cleanMonsters(entry.monsters?.length ? entry.monsters : [rawPayload?.simulationSettings?.labyrinthHrid]);
        const fallbackNames = monsters.map(hrid => monsterLabel(hrid));
        const monsterNames = cleanNames(entry.monsterNames?.length ? entry.monsterNames : fallbackNames);
        const rawName = [entry.name, rawPayload?.loadoutName, monsterNames.length ? `迷宫·${monsterNames.join("/")}` : ""]
          .find(v => typeof v === "string" && v.trim());
        const name = Core().name(rawName);
        const payload = normalizeEntryPayload(rawPayload, name);
        return {
          entryKey: `entry-${idx}`,
          name,
          monsters,
          monsterNames: monsterNames.length ? monsterNames : fallbackNames,
          sourceLoadoutIds: cleanPositiveIds(entry.sourceLoadoutIds),
          sourceLoadoutNames: cleanNames(entry.sourceLoadoutNames),
          payload
        };
      });
    }

    // Also accept single-set Labyrinth `mwi-vue-solo` v2 directly for convenience.
    if (data.format === "mwi-vue-solo" && data.version === 2 && data.player &&
        (data.loadoutTag === LABYRINTH_TAG || data.simulationSettings?.mode === "labyrinth")) {
      const monsters = cleanMonsters([data.simulationSettings?.labyrinthHrid]);
      const monsterNames = monsters.map(hrid => monsterLabel(hrid));
      const rawName = [data.loadoutName, data.name, monsterNames.length ? `迷宫·${monsterNames.join("/")}` : "迷宫配装"]
        .find(v => typeof v === "string" && v.trim());
      const name = Core().name(rawName);
      const payload = normalizeEntryPayload(data, name);
      return [{
        entryKey: "entry-0",
        name,
        monsters,
        monsterNames,
        sourceLoadoutIds: [],
        sourceLoadoutNames: [],
        payload
      }];
    }

    throw Error("未识别到迷宫一键导入包，请在规划网站迷宫配装点击「一键导出」后重试。");
  }

  function findByMonsterName(monsters, combatLoadouts) {
    if (!monsters.length) return [];
    const hits = new Set();
    for (const hrid of monsters) {
      const aliases = (MONSTER_META[hrid]?.aliases || [monsterLabel(hrid)]).map(a => a.toLowerCase());
      const matched = combatLoadouts.filter(lo => {
        const lower = String(lo.name || "").toLowerCase();
        return aliases.some(alias => alias && lower.includes(alias));
      });
      if (matched.length === 1) hits.add(matched[0].id);
    }
    return [...hits];
  }

  function findByExistingSubplanName(name, combatLoadouts, scenesByParent) {
    const hits = [];
    for (const lo of combatLoadouts) {
      const rows = scenesByParent?.get?.(lo.id) || [];
      if (rows.some(row => !row.removedAt && row.name === name)) hits.push(lo.id);
    }
    return hits.length === 1 ? hits : [];
  }

  function evaluateItem(item, targetLoadoutId, { characterId, combatLoadoutById, scenesByParent }) {
    const id = Number(targetLoadoutId);
    const nativeRaw = Number.isSafeInteger(id) && id > 0 ? combatLoadoutById.get(id) || null : null;
    if (!nativeRaw) {
      return {
        targetLoadoutId: null,
        targetLoadoutName: "",
        status: "unmatched",
        statusText: "待选配装",
        defaultChecked: false,
        existing: null,
        snapshot: null,
        diffCount: 0,
        error: ""
      };
    }
    let snapshot;
    try {
      const targetRaw = Core().importSolo(item.payload ?? item.payloadText, nativeRaw, characterId);
      snapshot = Core().snapshot(targetRaw);
    } catch (error) {
      return {
        targetLoadoutId: nativeRaw.id,
        targetLoadoutName: nativeRaw.name,
        status: "error",
        statusText: "数据无效",
        defaultChecked: false,
        existing: null,
        snapshot: null,
        diffCount: 0,
        error: error.message
      };
    }

    const active = (scenesByParent?.get?.(nativeRaw.id) || []).filter(row => !row.removedAt);
    const matches = active.filter(row => row.name === item.name);
    if (matches.length > 1) {
      return {
        targetLoadoutId: nativeRaw.id,
        targetLoadoutName: nativeRaw.name,
        status: "duplicate",
        statusText: "本地重名",
        defaultChecked: false,
        existing: null,
        snapshot,
        diffCount: 0,
        error: `「${nativeRaw.name}」下存在多个同名子方案“${item.name}”`
      };
    }
    if (matches.length === 1) {
      const existing = matches[0];
      let diffCount = 0;
      let identical = Core().stable(existing.snapshot) === Core().stable(snapshot);
      if (!identical) {
        try {
          const changes = Core().diff(existing.snapshot.raw, snapshot);
          diffCount = changes.length;
          if (diffCount === 0 && Core().isLabyrinthLoadout(existing.snapshot.raw)) identical = true;
        } catch (_) {
          diffCount = 1;
        }
      }
      if (identical) {
        return {
          targetLoadoutId: nativeRaw.id,
          targetLoadoutName: nativeRaw.name,
          status: "unchanged",
          statusText: "已一致",
          defaultChecked: false,
          existing,
          snapshot,
          diffCount: 0,
          error: ""
        };
      }
      return {
        targetLoadoutId: nativeRaw.id,
        targetLoadoutName: nativeRaw.name,
        status: "replace",
        statusText: diffCount > 0 ? `将替换 (${diffCount}项)` : "将替换",
        defaultChecked: true,
        existing,
        snapshot,
        diffCount,
        error: ""
      };
    }
    return {
      targetLoadoutId: nativeRaw.id,
      targetLoadoutName: nativeRaw.name,
      status: "create",
      statusText: "将新建",
      defaultChecked: true,
      existing: null,
      snapshot,
      diffCount: 0,
      error: ""
    };
  }

  function planMatches({ entries, characterId, combatLoadouts, bindings = {}, scenesByParent = new Map() }) {
    const combatList = (Array.isArray(combatLoadouts) ? combatLoadouts : [])
      .filter(lo => lo && lo.actionTypeHrid === "/action_types/combat" && Number.isSafeInteger(lo.id) && lo.id > 0);
    const combatLoadoutById = new Map(combatList.map(lo => [lo.id, lo]));
    const items = [];
    let rowSeq = 0;

    for (const entry of entries || []) {
      // 1. Live game labyrinth monster -> native loadout bindings (expand if monsters span multiple loadouts)
      const byLoadout = new Map();
      for (const hrid of entry.monsters || []) {
        const lid = Number(bindings?.[hrid] || 0);
        if (!combatLoadoutById.has(lid)) continue;
        if (!byLoadout.has(lid)) byLoadout.set(lid, []);
        byLoadout.get(lid).push(hrid);
      }

      let targets = [];
      if (byLoadout.size > 0) {
        for (const [lid, matchedMonsters] of byLoadout) {
          targets.push({
            targetLoadoutId: lid,
            matchedMonsters,
            matchedMonsterNames: matchedMonsters.map(h => monsterLabel(h)),
            matchReason: "binding"
          });
        }
      } else {
        // 2. Fallback: snapshot sourceLoadoutIds -> unique existing same-name subplan -> unique loadout name containing monster
        const fromSourceIds = (entry.sourceLoadoutIds || []).filter(lid => combatLoadoutById.has(lid));
        const fallbackIds = fromSourceIds.length
          ? fromSourceIds
          : findByExistingSubplanName(entry.name, combatList, scenesByParent);
        const finalIds = fallbackIds.length ? fallbackIds : findByMonsterName(entry.monsters || [], combatList);
        if (finalIds.length) {
          for (const lid of finalIds) {
            targets.push({
              targetLoadoutId: lid,
              matchedMonsters: entry.monsters || [],
              matchedMonsterNames: entry.monsterNames || [],
              matchReason: fromSourceIds.length ? "snapshot" : fallbackIds.length ? "subplan" : "name"
            });
          }
        } else {
          targets.push({
            targetLoadoutId: null,
            matchedMonsters: entry.monsters || [],
            matchedMonsterNames: entry.monsterNames || [],
            matchReason: "none"
          });
        }
      }

      for (const target of targets) {
        const base = {
          id: `batch-row-${++rowSeq}`,
          entryKey: entry.entryKey,
          name: entry.name,
          monsters: entry.monsters || [],
          monsterNames: target.matchedMonsterNames?.length ? target.matchedMonsterNames : (entry.monsterNames || []),
          payload: entry.payload,
          matchReason: target.matchReason
        };
        const evalResult = evaluateItem(base, target.targetLoadoutId, {
          characterId,
          combatLoadoutById,
          scenesByParent
        });
        items.push({
          ...base,
          ...evalResult,
          checked: evalResult.defaultChecked
        });
      }
    }

    // Prevent two rows from overwriting the exact same (targetLoadoutId, name) in one batch.
    const claimed = new Set();
    for (const item of items) {
      if (!item.checked || !item.targetLoadoutId) continue;
      const key = `${item.targetLoadoutId}\0${item.name}`;
      if (claimed.has(key)) item.checked = false;
      else claimed.add(key);
    }

    return items;
  }

  function findCheckedConflicts(items) {
    const counts = new Map();
    for (const item of items || []) {
      if (!item.checked || !item.targetLoadoutId) continue;
      const key = `${item.targetLoadoutId}\0${item.name}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const conflicted = new Set();
    for (const [key, count] of counts) {
      if (count > 1) conflicted.add(key);
    }
    return conflicted;
  }

  async function applyPlan({ owner, characterId, items, combatLoadoutById }) {
    if (app.Adapter?.characterContext && app.Adapter.characterContext()?.character !== characterId) {
      throw Error("当前角色已变化，请重新打开配装页后再导入。");
    }
    const selected = (items || []).filter(item => item.checked);
    if (!selected.length) throw Error("请至少勾选 1 项要导入的子方案。");
    const conflicts = findCheckedConflicts(selected);
    if (conflicts.size > 0) {
      throw Error("有多个已勾选项指向同一配装的同名子方案，请先改选配装或取消重复勾选。");
    }
    const operations = selected.map(item => {
      const nativeRaw = combatLoadoutById.get(Number(item.targetLoadoutId));
      if (!nativeRaw || nativeRaw.actionTypeHrid !== "/action_types/combat") {
        throw Error(`方案“${item.name}”尚未选择有效的目标战斗配装。`);
      }
      const targetRaw = Core().importSolo(item.payload ?? item.payloadText, nativeRaw, characterId);
      const snapshot = Core().snapshot(targetRaw);
      return {
        raw: nativeRaw,
        name: item.name,
        snapshot,
        expectedExistingId: item.existing?.id || null,
        expectedExistingRevision: item.existing?.revision || null
      };
    });
    const result = await app.Store.importBatch(owner, operations);
    if (typeof BroadcastChannel === "function" && result.touchedScopes?.length) {
      try {
        const ch = new BroadcastChannel("mwi-layu-loadout-scenes");
        for (const scope of result.touchedScopes) ch.postMessage({ scope });
        ch.close();
      } catch (_) { /* BroadcastChannel is optional. */ }
    }
    return result;
  }

  app.LabyrinthBatch = Object.freeze({
    MONSTER_META,
    parseBundle,
    evaluateItem,
    planMatches,
    findCheckedConflicts,
    applyPlan
  });
  if (typeof module !== "undefined" && module.exports) module.exports = app.LabyrinthBatch;
})(globalThis);
