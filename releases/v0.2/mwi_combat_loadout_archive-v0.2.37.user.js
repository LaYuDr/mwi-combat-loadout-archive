// ==UserScript==
// @name         配装助手
// @namespace    https://mwi-combatsi-mulator.pages.dev/loadout-archive
// @version      0.2.37
// @author       柆雨
// @homepageURL  https://github.com/LaYuDr/mwi-combat-loadout-archive
// @supportURL   https://github.com/LaYuDr/mwi-combat-loadout-archive/issues
// @updateURL    https://update.greasyfork.org/scripts/602254/mwi_combat_loadout_archive.meta.js
// @downloadURL  https://update.greasyfork.org/scripts/602254/mwi_combat_loadout_archive.user.js
// @description  银河奶牛配装助手：总览并编辑原生配装，保存场景子方案、高亮切换差异，记住生活与战斗项目的配装选择，支持子方案备份。
// @match        https://www.milkywayidle.com/game*
// @match        https://milkywayidle.com/game*
// @match        https://www.milkywayidlecn.com/game*
// @match        https://milkywayidlecn.com/game*
// @run-at       document-start
// @grant        GM_addElement
// @grant        unsafeWindow
// @sandbox      raw
// @noframes
// @license      MIT
// ==/UserScript==
// MWI_COMBAT_LOADOUT_ARCHIVE_RUNTIME
// ---- scene_core.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes = root.MWILoadoutScenes || {};
  const EQUIPMENT = {
    back: "背部", head: "头部", trinket: "徽章", main_hand: "主手", off_hand: "副手",
    body: "身体", hands: "手部", legs: "腿部", pouch: "食物袋", feet: "脚部", belt: "腰带",
    neck: "项链", earrings: "耳环", ring: "戒指", charm: "护符",
    milking_tool: "挤奶工具", foraging_tool: "采摘工具", woodcutting_tool: "伐木工具",
    cheesesmithing_tool: "奶酪锻造工具", crafting_tool: "制作工具", tailoring_tool: "缝纫工具",
    cooking_tool: "烹饪工具", brewing_tool: "冲泡工具", alchemy_tool: "炼金工具", enhancing_tool: "强化工具"
  };
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const HRID_RE = Object.freeze({
    action_types: /^\/action_types\/[a-z0-9_]+$/,
    item_locations: /^\/item_locations\/[a-z0-9_]+$/,
    abilities: /^\/abilities\/[a-z0-9_]+$/,
    items: /^\/items\/[a-z0-9_]+$/,
    combat_trigger_dependencies: /^\/combat_trigger_dependencies\/[a-z0-9_]+$/,
    combat_trigger_conditions: /^\/combat_trigger_conditions\/[a-z0-9_]+$/,
    combat_trigger_comparators: /^\/combat_trigger_comparators\/[a-z0-9_]+$/
  });
  const hrid = (value, kind) => {
    if (typeof value !== "string") return false;
    const re = HRID_RE[kind] || new RegExp(`^/${kind}/[a-z0-9_]+$`);
    return re.test(value);
  };
  function copy(value) {
    let nodes = 0;
    function check(v, depth) {
      if (++nodes > 30000 || depth > 24) throw Error("配置结构过于复杂，未保存。 ");
      if (v === null || typeof v === "boolean" || typeof v === "string") return;
      if (typeof v === "number" && Number.isFinite(v)) return;
      if (typeof v !== "object" || !v) throw Error("配置含不可保存的字段，请等待网页数据完整后重试。");
      for (const key of Object.keys(v)) {
        if (["__proto__", "prototype", "constructor"].includes(key)) throw Error("配置包含不安全字段，未保存。");
        check(v[key], depth + 1);
      }
    }
    check(value, 0);
    const text = JSON.stringify(value);
    if (text.length > 300000) throw Error("单份配置超过大小限制，未保存。");
    return JSON.parse(text);
  }
  function stable(value) {
    if (Array.isArray(value)) return "[" + value.map(stable).join(",") + "]";
    if (object(value)) return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + stable(value[key])).join(",") + "}";
    return JSON.stringify(value);
  }
  function item(hash) {
    if (!hash) return null;
    const match = /^(\d+)::\/item_locations\/[a-z0-9_]+::(\/items\/[a-z0-9_]+)::(\d+)$/.exec(hash);
    if (!match) throw Error("装备标识无法识别，请等待网页数据完整后重试。");
    const level = Number(match[3]);
    if (!Number.isSafeInteger(level) || level > 1000) throw Error("装备强化等级无法识别。");
    return { itemHrid: match[2], enhancementLevel: level };
  }
  // Match planner-game-reader's limits. IDs and pending rolls aren't portable.
  function talismanRoll(value) {
    if (!hrid(value?.talismanTypeHrid, "talisman_types") || !Array.isArray(value.modifiers) ||
        !value.modifiers.length || value.modifiers.length > 8) return null;
    const modifiers = [];
    for (const mod of value.modifiers) {
      if (!hrid(mod?.hrid, "talisman_modifiers") || !Number.isInteger(mod.grade) ||
          mod.grade < 1 || mod.grade > 6) return null;
      modifiers.push({ hrid: mod.hrid, grade: mod.grade });
    }
    modifiers.sort((a, b) => a.hrid === b.hrid ? a.grade - b.grade : a.hrid < b.hrid ? -1 : 1);
    return { talismanTypeHrid: value.talismanTypeHrid, modifiers };
  }
  function talismanTargets(slots) {
    if (!Array.isArray(slots) || slots.length > 6) throw Error("符石列表格式无法识别。");
    const seen = new Set();
    return slots.map(slot => {
      const index = slot?.slotIndex, roll = talismanRoll(slot);
      if (!Number.isInteger(index) || index < 1 || index > 6 || seen.has(index) || !roll)
        throw Error("符石槽位重复或词条、等级无效。请检查配装文件。");
      seen.add(index);
      return { slotIndex: index, ...roll };
    }).sort((a, b) => a.slotIndex - b.slotIndex);
  }
  function validate(raw) {
    if (!object(raw) || !Number.isSafeInteger(raw.id) || raw.id <= 0 || typeof raw.name !== "string" ||
        !(raw.actionTypeHrid === "" || raw.actionTypeHrid === null || hrid(raw.actionTypeHrid, "action_types")) ||
        !object(raw.wearableMap) || typeof raw.useExactEnhancement !== "boolean")
      throw Error("未能完整读取原生配装，请重新打开配装详情后重试。");
    const combat = raw.actionTypeHrid === "/action_types/combat";
    // Native life/all-skills loadouts do not render combat slots. Keep absent
    // inactive fields unchanged; active fields must still be complete before saving.
    if ((combat || raw.abilityMap != null) && !object(raw.abilityMap) ||
        (combat || raw.foodItemHrids != null) && !Array.isArray(raw.foodItemHrids) ||
        (raw.actionTypeHrid || raw.drinkItemHrids != null) && !Array.isArray(raw.drinkItemHrids))
      throw Error("未能完整读取原生配装，请重新打开配装详情后重试。");
    for (const [key, value] of Object.entries(raw.wearableMap)) {
      if (!hrid(key, "item_locations") || !(value === null || typeof value === "string")) throw Error("装备槽位数据无法识别。");
      item(value);
    }
    for (const [key, value] of Object.entries(raw.abilityMap || {})) {
      if (!/^[1-5]$/.test(key) || !(value === null || value === "" || hrid(value, "abilities"))) throw Error("技能槽位数据无法识别。");
    }
    for (const list of [raw.foodItemHrids || [], raw.drinkItemHrids || []]) {
      if (list.length > 3 || list.some(v => !(v === null || v === "" || hrid(v, "items")))) throw Error("消耗品槽位数据无法识别。");
    }
    for (const key of ["abilityCombatTriggersMap", "consumableCombatTriggersMap"]) {
      // The verified native renderer treats an absent or null map/entry as an empty trigger list.
      if (raw[key] === undefined || raw[key] === null) continue;
      if (!object(raw[key])) throw Error("触发条件数据不完整，未保存。");
      for (const [id, triggers] of Object.entries(raw[key])) {
        if (!hrid(id, key === "abilityCombatTriggersMap" ? "abilities" : "items"))
          throw Error("触发条件格式无法识别，未保存。");
        if (triggers === null) continue;
        if (!Array.isArray(triggers) || triggers.length > 100)
          throw Error("触发条件格式无法识别，未保存。");
        for (const trigger of triggers) {
          if (!object(trigger) || !hrid(trigger.dependencyHrid, "combat_trigger_dependencies") ||
              !hrid(trigger.conditionHrid, "combat_trigger_conditions") || !hrid(trigger.comparatorHrid, "combat_trigger_comparators") ||
              typeof trigger.value !== "number" || !Number.isFinite(trigger.value)) throw Error("触发条件尚未完整设置，未保存。");
        }
      }
    }
    if (raw.talismanIdMap instanceof Map) raw = { ...raw, talismanIdMap: Object.fromEntries(raw.talismanIdMap) };
    const result = copy(raw);
    if (Object.hasOwn(result, "sceneTalismanTargets"))
      result.sceneTalismanTargets = talismanTargets(result.sceneTalismanTargets);
    return result;
  }
  function name(value) {
    const result = String(value || "").trim();
    if (!result || result.length > 60) throw Error("请输入 1–60 字的子方案名称。");
    return result;
  }
  function snapshot(raw) { return { schemaVersion: 1, raw: validate(raw) }; }
  function validateSnapshot(value) {
    if (!object(value) || value.schemaVersion !== 1) throw Error("子方案版本无法识别，请使用兼容版本。");
    return snapshot(value.raw);
  }
  const LABYRINTH_TAG = "【迷宫】";
  const isLabyrinthLoadout = raw => raw.actionTypeHrid === "/action_types/combat" && raw.loadoutTag === LABYRINTH_TAG;
  const inheritsLabyrinthCape = raw => isLabyrinthLoadout(raw) &&
    (raw.keepCurrentCape === true || !raw.wearableMap["/item_locations/back"]);
  const labyrinthPersonalSlots = ["trinket", "charm"];
  // These slots belong to the native loadout, even after the player changes them again.
  function preserveLabyrinthSlots(target, current) {
    if (!isLabyrinthLoadout(target) || current.actionTypeHrid !== target.actionTypeHrid) return target;
    const wearableMap = { ...target.wearableMap };
    const inheritCape = inheritsLabyrinthCape(target);
    const slots = inheritCape ? [...labyrinthPersonalSlots, "back"] : labyrinthPersonalSlots;
    for (const slot of slots) {
      const location = "/item_locations/" + slot;
      if (Object.hasOwn(current.wearableMap, location)) wearableMap[location] = current.wearableMap[location];
      else delete wearableMap[location];
    }
    // A copied cape remains optional when the scene is compared or shared again.
    return { ...target, wearableMap, ...(inheritCape && wearableMap["/item_locations/back"] ? { keepCurrentCape: true } : {}),
      foodItemHrids: copy(current.foodItemHrids), drinkItemHrids: copy(current.drinkItemHrids),
      consumableCombatTriggersMap: copy(current.consumableCombatTriggersMap || {}) };
  }
  function pickSuggestedName(...candidates) {
    for (const value of candidates) {
      if (typeof value !== "string") continue;
      const trimmed = value.trim();
      if (trimmed) return trimmed.slice(0, 60);
    }
    return "";
  }
  function parseImportData(data) {
    const modern = (players, prefix = "", title = "", fallbackNames = []) => {
      if (!Array.isArray(players) || !players.length || players.length > 5 || players.some(player => !object(player)))
        throw Error("角色列表需要包含 1–5 个有效角色。");
      return players.map((player, index) => ({ key: `${prefix}${index + 1}`,
        label: `${title}${String(player.name || `角色 ${index + 1}`).slice(0, 60)} · ${index + 1}`, player,
        suggestedName: pickSuggestedName(player.loadoutName, ...fallbackNames) }));
    };
    if (data?.format === "mwi-vue-solo" && data.version === 2 && object(data.player))
      return [{ key: "solo", label: "当前角色", player: data.player,
        keepCurrentCape: data.keepCurrentCape === true,
        labyrinth: data.loadoutTag === LABYRINTH_TAG || data.simulationSettings?.mode === "labyrinth",
        suggestedName: pickSuggestedName(data.loadoutName, data.name, data.title, data.meta?.loadoutName) }];
    if (data?.version === 2 && data.format === "mwi-vue-group")
      return modern(data.players, "", "", [data.loadoutName, data.name, data.title, data.meta?.loadoutName]);
    if (data?.schemaVersion === 1 && data.kind === "combat-party-builds") {
      if (!Array.isArray(data.builds) || !data.builds.length || data.builds.length > 100)
        throw Error("整队方案文件需要包含 1–100 个方案。");
      return data.builds.flatMap((build, index) => {
        if (!object(build)) throw Error("整队方案结构不完整。");
        return modern(build.players, `build-${index + 1}:`, `${String(build.name || `方案 ${index + 1}`).slice(0, 60)} / `,
          [build.loadoutName, build.name, data.loadoutName]);
      });
    }
    // mwisim full simulation exports carry players together with results and targets.
    if (object(data) && Array.isArray(data.players) && Array.isArray(data.rows) &&
        Array.isArray(data.targets) && object(data.simulationSettings))
      return modern(data.players, "", "", [data.loadoutName, data.meta?.loadoutName]);
    if (object(data?.levels) && object(data.equipment) && Array.isArray(data.abilities))
      return modern([data], "", "", [data.loadoutName, data.meta?.loadoutName]);
    const legacy = (value, key) => {
      if (typeof value === "string") {
        try { value = JSON.parse(value); } catch (_) { throw Error(`角色 ${key} 的内容不是有效 JSON。`); }
      }
      if (!object(value?.player) || !Array.isArray(value.player.equipment) || value.player.equipment.length > Object.keys(EQUIPMENT).length)
        throw Error(`角色 ${key} 的装备格式无法识别。`);
      const equipment = {};
      for (const gear of value.player.equipment) {
        if (!object(gear) || !hrid(gear.itemLocationHrid, "item_locations")) throw Error(`角色 ${key} 的装备槽位无法识别。`);
        const slot = gear.itemLocationHrid.split("/").pop();
        if ((!Object.hasOwn(EQUIPMENT, slot) && slot !== "two_hand") || Object.hasOwn(equipment, slot))
          throw Error(`角色 ${key} 的装备槽位未知或重复。`);
        equipment[slot] = { itemHrid: gear.itemHrid, enhancementLevel: gear.enhancementLevel };
      }
      const consumables = kind => {
        const slots = value[kind]?.["/action_types/combat"];
        if (!Array.isArray(slots) || slots.length > 3) throw Error(`角色 ${key} 的战斗消耗品不完整。`);
        return slots.map(slot => {
          if (slot === null) return null;
          if (!object(slot) || !(slot.itemHrid === "" || hrid(slot.itemHrid, "items"))) throw Error(`角色 ${key} 的消耗品无法识别。`);
          return slot.itemHrid;
        });
      };
      let abilities = value.abilities;
      if (object(abilities)) {
        const keys = Object.keys(abilities), start = Object.hasOwn(abilities, "0") ? 0 : 1;
        if (![4, 5].includes(keys.length) || keys.some(key => !/^\d$/.test(key)) ||
            !Array.from({ length: keys.length }, (_, index) => String(index + start)).every(key => Object.hasOwn(abilities, key)))
          throw Error(`角色 ${key} 的技能槽位不完整。`);
        abilities = Array.from({ length: keys.length }, (_, index) => abilities[index + start]);
      }
      if (Array.isArray(abilities) && abilities.length === 4) abilities = [null, ...abilities];
      const nickname = typeof value.player.name === "string" ? value.player.name :
        typeof value.player.characterName === "string" ? value.player.characterName : "";
      return { key, label: nickname ? `${nickname.slice(0, 60)} · ${key}` : `角色 ${key}`, player: { name: nickname, equipment, abilities,
        food: consumables("food"), drinks: consumables("drinks"), triggerMap: value.triggerMap },
        suggestedName: pickSuggestedName(value.loadoutName, value.meta?.loadoutName, value.player.loadoutName) };
    };
    if (object(data?.player) && Array.isArray(data.player.equipment)) return [legacy(data, "1")];
    const keys = object(data) ? Object.keys(data) : [];
    if (!keys.length || keys.length > 5 || keys.some(key => !/^[1-5]$/.test(key)))
      throw Error("无法识别配装格式，请选择单人配装或编号角色配装文件。");
    return keys.sort().map(key => legacy(data[key], key));
  }
  function parseImport(text) {
    if (typeof text !== "string" || text.length > 5000000) throw Error("配装内容超过 5 MB，未导入。");
    let data;
    try { data = JSON.parse(text); } catch (_) { throw Error("配装内容不是有效 JSON，请重新粘贴或选择文件。"); }
    return parseImportData(data);
  }
  function importChoices(input) {
    const choices = typeof input === "string" ? parseImport(input) : parseImportData(input);
    return choices.map(({ key, label, player, suggestedName = "" }) => ({ key, label,
      nickname: typeof player.name === "string" ? player.name : "", suggestedName }));
  }
  function matchImportNickname(choices, nickname) {
    const normalize = value => typeof value === "string" ? value.trim().normalize("NFC") : "";
    const name = normalize(nickname);
    if (!name) return null;
    const matches = choices.filter(choice => normalize(choice.nickname) === name);
    return matches.length === 1 ? matches[0].key : null;
  }
  function importSolo(input, current, characterId, choice) {
    const choices = typeof input === "string" ? parseImport(input) : parseImportData(input);
    const selected = choice ? choices.find(entry => entry.key === choice) : choices.length === 1 ? choices[0] : null;
    if (!selected) throw Error("请选择要导入的角色。");
    const raw = validate(current), player = selected.player;
    if (raw.actionTypeHrid !== "/action_types/combat") throw Error("请先打开一套战斗配装，再导入为子方案。");
    if (!Number.isSafeInteger(characterId) || characterId <= 0) throw Error("无法确认当前角色，未导入。");
    // Copy only the active combat configuration, never simulation settings, identity or saved loadouts.
    if (!object(player.equipment) ||
        !Array.isArray(player.abilities) || player.abilities.length > 5 ||
        !Array.isArray(player.food) || !Array.isArray(player.drinks) || !object(player.triggerMap))
      throw Error("配装中的装备、技能、消耗品或触发条件不完整，未导入。");
    delete raw.sceneTalismanTargets;
    const targets = talismanTargets(player.slottedTalismans ?? []);
    if (targets.length) {
      delete raw.talismanIdMap;
      raw.sceneTalismanTargets = targets;
    }
    raw.wearableMap = {};
    const slots = new Set();
    for (const [key, gear] of Object.entries(player.equipment)) {
      // Scene comparison normalizes both one-handed and two-handed weapons to main_hand.
      const slot = key === "weapon" || key === "two_hand" ? "main_hand" : key;
      if (!Object.hasOwn(EQUIPMENT, slot) || slot.endsWith("_tool") || slots.has(slot))
        throw Error("配装包含无法识别或重复的装备槽位，未导入。");
      slots.add(slot);
      if (gear === null) { raw.wearableMap[`/item_locations/${slot}`] = null; continue; }
      const emptyGear = object(gear) && gear.itemHrid === "";
      const enhLevel = emptyGear && gear.enhancementLevel == null ? 0 : gear.enhancementLevel;
      if (!object(gear) || !(emptyGear || hrid(gear.itemHrid, "items")) ||
          !Number.isSafeInteger(enhLevel) || enhLevel < 0 || enhLevel > 1000)
        throw Error(`“${EQUIPMENT[slot]}”的装备或强化等级无法识别，未导入。`);
      raw.wearableMap[`/item_locations/${slot}`] = gear.itemHrid
        ? `${characterId}::/item_locations/inventory::${gear.itemHrid}::${enhLevel}` : null;
    }
    raw.useExactEnhancement = true;
    raw.abilityMap = {};
    player.abilities.forEach((ability, index) => {
      if (ability !== null && (!object(ability) || !(ability.abilityHrid === "" || hrid(ability.abilityHrid, "abilities"))))
        throw Error(`技能 ${index + 1} 无法识别，未导入。`);
      raw.abilityMap[index + 1] = ability?.abilityHrid || null;
    });
    raw.foodItemHrids = copy(player.food);
    raw.drinkItemHrids = copy(player.drinks);
    raw.abilityCombatTriggersMap = {};
    raw.consumableCombatTriggersMap = {};
    // Only triggers for selected skills and consumables belong to this scene.
    for (const id of Object.values(raw.abilityMap).filter(Boolean)) {
      raw.abilityCombatTriggersMap[id] = Object.hasOwn(player.triggerMap, id) ? copy(player.triggerMap[id]) : [];
    }
    for (const id of [...raw.foodItemHrids, ...raw.drinkItemHrids].filter(Boolean)) {
      if (!hrid(id, "items")) throw Error("消耗品槽位数据无法识别，未导入。");
      raw.consumableCombatTriggersMap[id] = Object.hasOwn(player.triggerMap, id) ? copy(player.triggerMap[id]) : [];
    }
    delete raw.keepCurrentCape;
    if (selected.labyrinth && selected.keepCurrentCape) raw.keepCurrentCape = true;
    if (selected.labyrinth) raw.loadoutTag = LABYRINTH_TAG;
    else delete raw.loadoutTag;
    return preserveLabyrinthSlots(validate(raw), current);
  }
  function exportSimulator(source, title, target, props) {
    const raw = validate(source);
    if (raw.actionTypeHrid !== "/action_types/combat") throw Error("模拟器只支持导出战斗配装。");
    if (!["shykai", "mwisim", "vue"].includes(target)) throw Error("请选择目标模拟器。");
    const warnings = [], levels = {}, skillExperience = {};
    for (const skill of ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]) {
      const entry = props?.characterSkillMap?.get?.(`/skills/${skill}`);
      if (!Number.isFinite(entry?.level) || entry.level < 1) throw Error("无法完整读取当前角色等级，请刷新游戏后再导出。");
      levels[skill] = Math.floor(entry.level);
      skillExperience[skill] = Number.isFinite(entry.experience) && entry.experience >= 0 ? entry.experience : null;
    }
    const gear = equipment(raw), modernEquipment = {};
    for (const [slot, value] of Object.entries(gear)) {
      if (slot.endsWith("_tool")) continue;
      if (value && value.enhancementLevel > 20) throw Error("模拟器不支持超过 +20 的装备，未导出。");
      modernEquipment[slot === "main_hand" ? "weapon" : slot] = value || { itemHrid: "", enhancementLevel: 0 };
    }
    const triggerMap = {}, abilityLevels = {};
    let unknownAbilities = 0;
    const abilities = Array.from({ length: 5 }, (_, index) => {
      const abilityHrid = raw.abilityMap[index + 1] || "";
      const known = props?.characterAbilityMap?.get?.(abilityHrid)?.level;
      const level = Number.isFinite(known) && known >= 1 ? Math.floor(known) : 1;
      if (abilityHrid) {
        if (!(Number.isFinite(known) && known >= 1)) unknownAbilities++;
        abilityLevels[abilityHrid] = level;
        triggerMap[abilityHrid] = copy(raw.abilityCombatTriggersMap?.[abilityHrid] || []);
      }
      return { abilityHrid, level };
    });
    const food = Array.from({ length: 3 }, (_, i) => raw.foodItemHrids[i] || "");
    const drinks = Array.from({ length: 3 }, (_, i) => raw.drinkItemHrids[i] || "");
    for (const id of [...food, ...drinks].filter(Boolean)) triggerMap[id] = copy(raw.consumableCombatTriggersMap?.[id] || []);
    if (unknownAbilities) warnings.push(`${unknownAbilities} 个未读取到等级的技能按 1 级导出`);
    if (!raw.useExactEnhancement) warnings.push("最高强化已转为快照内的具体等级");
    if (gear.trinket) warnings.push("目标模拟器不支持的徽章槽可能被忽略");
    warnings.push("角色等级取当前角色；房屋、公会增益、成就和模拟参数请在目标站核对");
    const player = { id: "1", name: String(props?.characterInfo?.name || title), selected: true,
      levels, skillExperience, equipment: modernEquipment, food, drinks, abilities, triggerMap,
      abilityLevels, abilityLevelMap: abilityLevels, houseRooms: {}, guildBuffs: {}, achievements: {}, combatScrolls: {} };
    if (raw.sceneTalismanTargets?.length) {
      if (target === "vue") player.slottedTalismans = raw.sceneTalismanTargets;
      else warnings.push("此格式未导出符石，请在目标站核对");
    }
    let payload;
    if (target === "shykai") {
      const equipmentList = Object.entries(gear).filter(([, value]) => value).map(([slot, value]) => ({
        itemLocationHrid: `/item_locations/${slot}`, ...value
      }));
      const legacySlots = values => ({ "/action_types/combat": values.map(itemHrid => itemHrid ? { itemHrid } : null) });
      payload = { player: { ...Object.fromEntries(Object.entries(levels).map(([key, value]) => [key + "Level", value])), equipment: equipmentList },
        food: legacySlots(food), drinks: legacySlots(drinks), abilities, triggerMap };
    } else if (target === "mwisim") {
      payload = { schemaVersion: 1, kind: "combat-party-builds", builds: [{ name: name(title),
        players: [player], settings: {}, gameDataVersion: "loadout-assistant", savedAt: Date.now() }] };
    } else payload = { version: 2, format: "mwi-vue-solo", ...(isLabyrinthLoadout(raw) ? { loadoutTag: LABYRINTH_TAG } : {}),
      ...(inheritsLabyrinthCape(raw) ? { keepCurrentCape: true } : {}), simulationSettings: {}, player };
    return { text: JSON.stringify(payload, null, 2), warnings };
  }
  function equipment(raw) {
    const result = {}, combat = raw.actionTypeHrid === "/action_types/combat";
    const available = key => !combat || !key.endsWith("_tool");
    for (const key of Object.keys(EQUIPMENT)) if (available(key)) result[key] = null;
    for (const [location, hash] of Object.entries(raw.wearableMap)) {
      const key = location.split("/").pop();
      if (hash && available(key)) result[key === "two_hand" ? "main_hand" : key] = item(hash);
    }
    return result;
  }
  const LIFE_SKILLS = new Set(["milking", "foraging", "woodcutting", "cheesesmithing", "crafting", "tailoring", "cooking", "brewing", "alchemy", "enhancing"]);
  const GATHERING_SKILLS = new Set(["milking", "foraging", "woodcutting"]);
  const UNIVERSAL_LIFE_STATS = new Set(["skillingSpeed", "skillingEfficiency", "skillingEssenceFind", "skillingRareFind", "skillingExperience", "taskSpeed"]);
  const ABILITY_SLOT_LEVELS = { 1: 1, 2: 1, 3: 20, 4: 50, 5: 90 };
  const NO_VALUE_COMPARATORS = new Set(["/combat_trigger_comparators/is_active", "/combat_trigger_comparators/is_inactive"]);
  const EQUIPMENT_ORDER = Object.keys(EQUIPMENT);

  function isEquipLocation(loc) {
    if (typeof loc !== "string" || !loc.startsWith("/item_locations/")) return false;
    const slot = loc.slice("/item_locations/".length);
    return slot === "two_hand" || Object.hasOwn(EQUIPMENT, slot);
  }
  function indexOwnedItems(characterItemMap) {
    if (!(characterItemMap instanceof Map)) return null;
    const equipmentByHrid = new Map(), maxEnhancement = new Map(), inventoryHrids = new Set();
    for (const [hash, entry] of characterItemMap) {
      if (!entry || typeof entry.itemHrid !== "string") continue;
      const loc = entry.itemLocationHrid;
      const inInventory = loc === "/item_locations/inventory";
      const count = inInventory ? Number(entry.count || 0) : (entry.count === undefined ? 1 : Number(entry.count));
      if (count <= 0) continue;
      if (inInventory) inventoryHrids.add(entry.itemHrid);
      if (inInventory || isEquipLocation(loc)) {
        const enh = Number.isSafeInteger(entry.enhancementLevel) ? entry.enhancementLevel : 0;
        const list = equipmentByHrid.get(entry.itemHrid) || [];
        list.push({ hash: typeof entry.hash === "string" && entry.hash ? entry.hash : hash, item: entry, enhancementLevel: enh, inInventory });
        equipmentByHrid.set(entry.itemHrid, list);
        if (!maxEnhancement.has(entry.itemHrid) || enh > maxEnhancement.get(entry.itemHrid)) {
          maxEnhancement.set(entry.itemHrid, enh);
        }
      }
    }
    return { equipmentByHrid, maxEnhancement, inventoryHrids };
  }
  function pouchCaps(pouch, itemDetails) {
    if (!pouch || !itemDetails) return { food: 1, drink: 1 };
    const stats = itemDetails[pouch.itemHrid]?.equipmentDetail?.combatStats;
    if (!object(stats)) return { food: 1, drink: 1 };
    return {
      food: Math.min(3, 1 + (Number(stats.foodSlots) || 0)),
      drink: Math.min(3, 1 + (Number(stats.drinkSlots) || 0))
    };
  }
  function comparatorAllowsValue(comparatorHrid, comparatorDetails) {
    if (object(comparatorDetails) && object(comparatorDetails[comparatorHrid])) {
      return Boolean(comparatorDetails[comparatorHrid].allowValue);
    }
    return !NO_VALUE_COMPARATORS.has(comparatorHrid);
  }
  function normalizeTriggerEntry(trigger, comparatorDetails) {
    const out = { ...trigger };
    if (!comparatorAllowsValue(out.comparatorHrid, comparatorDetails)) out.value = 0;
    else out.value = Number(out.value) || 0;
    return out;
  }
  function triggersEqual(fromList, toList, ignoreEmpty, comparatorDetails) {
    const a = Array.isArray(fromList) ? fromList : [];
    const b = Array.isArray(toList) ? toList : [];
    if (!ignoreEmpty) return stable(a) === stable(b);
    if (a.length !== b.length) return false;
    if (!a.length) return true;
    const normA = a.map(t => stable(normalizeTriggerEntry(t, comparatorDetails))).sort();
    const normB = b.map(t => stable(normalizeTriggerEntry(t, comparatorDetails))).sort();
    return stable(normA) === stable(normB);
  }
  function isSlotUnlockedByIntel(slot, characterSkillMap) {
    if (!(characterSkillMap instanceof Map)) return true;
    const intel = characterSkillMap.get("/skills/intelligence")?.level;
    if (!Number.isFinite(intel)) return true;
    return intel >= (ABILITY_SLOT_LEVELS[slot] || 1);
  }
  function talismanChanges(current, targets, inventory) {
    if (!targets?.length) return [];
    const rolls = new Map(), matches = new Map();
    for (const [key, value] of inventory instanceof Map ? inventory : Object.entries(inventory || {})) {
      const id = Number(value?.id ?? key), roll = talismanRoll(value);
      if (Number.isSafeInteger(id) && id > 0 && roll) rolls.set(id, roll);
    }
    for (const [id, roll] of rolls) {
      const signature = stable(roll);
      if (!matches.has(signature)) matches.set(signature, []);
      matches.get(signature).push(id);
    }
    const changes = [];
    for (const { slotIndex: slot, ...to } of targets) {
      // Compare the native preset, not the stone equipped on the character right now.
      const id = current.talismanIdMap?.[slot];
      const empty = current.talismanIdMap && (id == null || Number(id) === 0);
      const from = empty ? null : rolls.get(Number(id)) || { unavailable: true };
      const signature = stable(to);
      if (stable(from) === signature) continue;
      const ids = matches.get(signature) || [];
      const hint = !inventory ? "未读取到符石列表" : ids.length === 1 ? `匹配 #${ids[0]}` :
        ids.length ? `有 ${ids.length} 颗匹配` : "未找到相同词条";
      changes.push({ kind: "talisman", slot, label: `符石 ${slot}`, from, to, manualHint: `${hint}，请手动选择` });
    }
    return changes;
  }
  function diffValidated(a, b, options = null, preindexedOwned = undefined) {
    const changes = [];
    if (a.id !== b.id || (a.actionTypeHrid || "") !== (b.actionTypeHrid || ""))
      throw Error("子方案与当前父配装不匹配，请重新选择。");
    const combat = b.actionTypeHrid === "/action_types/combat";
    const labyrinth = isLabyrinthLoadout(b);
    const ignoreEmpty = Boolean(options?.ignoreHarmlessEmpty);
    const itemDetails = object(options?.itemDetails) ? options.itemDetails : null;
    const comparatorDetails = object(options?.comparatorDetails) ? options.comparatorDetails : null;
    const characterSkillMap = options?.characterSkillMap instanceof Map ? options.characterSkillMap : null;
    const owned = ignoreEmpty ? (preindexedOwned !== undefined ? preindexedOwned : indexOwnedItems(options?.characterItemMap)) : null;
    const actionSkill = typeof b.actionTypeHrid === "string" && b.actionTypeHrid.startsWith("/action_types/")
      ? b.actionTypeHrid.slice("/action_types/".length) : "";
    const isSingleLife = LIFE_SKILLS.has(actionSkill);
    const targetHasDrinks = Boolean(b.drinkItemHrids?.some(Boolean));
    const targetHasFood = Boolean(b.foodItemHrids?.some(Boolean));
    const add = (kind, slot, label, from, to) => {
      if (stable(from) !== stable(to)) changes.push({ kind, slot, label, from, to });
    };
    const addTrigger = (kind, slot, label, from, to) => {
      if (!triggersEqual(from, to, ignoreEmpty, comparatorDetails)) changes.push({ kind, slot, label, from, to });
    };
    const ae = equipment(a), be = equipment(b);
    const isSkippedEquipment = key =>
      (labyrinth && labyrinthPersonalSlots.includes(key)) ||
      (key === "back" && inheritsLabyrinthCape(b)) ||
      (ignoreEmpty && labyrinth && key === "pouch" && !be.pouch);
    const isTwoHandTarget = Boolean(
      b.wearableMap["/item_locations/two_hand"] ||
      (be.main_hand && itemDetails?.[be.main_hand.itemHrid]?.equipmentDetail?.type === "/equipment_types/two_hand")
    );
    const effectivePouchStats = (gear, useHighest) => {
      const detail = itemDetails?.[gear.itemHrid]?.equipmentDetail;
      if (!detail) return null;
      const enh = (useHighest && owned?.maxEnhancement.has(gear.itemHrid)
        ? owned.maxEnhancement.get(gear.itemHrid) : gear.enhancementLevel) || 0;
      const out = {};
      const collect = (base, bonus, prefix) => {
        if (!object(base) && !object(bonus)) return;
        const keys = new Set([...(object(base) ? Object.keys(base) : []), ...(enh > 0 && object(bonus) ? Object.keys(bonus) : [])]);
        for (const stat of keys) {
          if (stat === "foodSlots" || stat === "drinkSlots") continue;
          if (stat === "drinkConcentration" && !targetHasDrinks) continue;
          if (stat === "foodHaste" && (!combat || !targetHasFood)) continue;
          const bVal = object(base) ? base[stat] : 0;
          const eVal = enh > 0 && object(bonus) ? bonus[stat] : 0;
          if ((typeof bVal === "number" && bVal !== 0) || (typeof eVal === "number" && eVal !== 0)) {
            out[`${prefix}:${stat}`] = [Number(bVal) || 0, enh > 0 ? Number(eVal) || 0 : 0, enh];
          } else if (typeof bVal !== "number" && bVal) {
            out[`${prefix}:${stat}`] = bVal;
          }
        }
      };
      collect(detail.combatStats, detail.combatEnhancementBonuses, "c");
      if (!combat) collect(detail.noncombatStats, detail.noncombatEnhancementBonuses, "n");
      return out;
    };
    const isHarmlessEmptyPouch = currentPouch => {
      if (!currentPouch) return true;
      if (!itemDetails?.[currentPouch.itemHrid]?.equipmentDetail) return true;
      const stats = effectivePouchStats(currentPouch, !a.useExactEnhancement);
      return Boolean(stats && Object.keys(stats).length === 0);
    };
    const isCompatiblePouch = (currentPouch, targetPouch) => {
      if (!currentPouch || !targetPouch || !itemDetails) return false;
      if (!itemDetails[currentPouch.itemHrid]?.equipmentDetail || !itemDetails[targetPouch.itemHrid]?.equipmentDetail) return false;
      const curStats = effectivePouchStats(currentPouch, !a.useExactEnhancement), tgtStats = effectivePouchStats(targetPouch, !b.useExactEnhancement);
      if (!curStats || !tgtStats || stable(curStats) !== stable(tgtStats)) return false;
      const curCaps = pouchCaps(currentPouch, itemDetails);
      const maxUsed = list => {
        if (!Array.isArray(list)) return 0;
        let last = -1;
        list.forEach((v, idx) => { if (v) last = idx; });
        return last + 1;
      };
      const needFood = combat ? maxUsed(b.foodItemHrids) : 0;
      const needDrink = b.actionTypeHrid ? maxUsed(b.drinkItemHrids) : 0;
      return curCaps.food >= needFood && curCaps.drink >= needDrink;
    };
    const pouchIgnored = ignoreEmpty && !be.pouch && (labyrinth || isHarmlessEmptyPouch(ae.pouch));
    const pouchCompatible = ignoreEmpty && Boolean(ae.pouch && be.pouch && ae.pouch.itemHrid !== be.pouch.itemHrid && isCompatiblePouch(ae.pouch, be.pouch));
    // Simulator imports force useExactEnhancement=true; if the player uses "highest enhancement"
    // and their highest owned level of every target item already equals the target level, switching
    // the checkbox changes nothing in practice.
    const keepHighestEnhancement = Boolean(
      ignoreEmpty && !a.useExactEnhancement && b.useExactEnhancement && owned &&
      Object.entries(be).every(([key, gear]) => {
        if (!gear || isSkippedEquipment(key) || (key === "pouch" && pouchCompatible)) return true;
        return owned.maxEnhancement.get(gear.itemHrid) === gear.enhancementLevel;
      })
    );
    const effectiveExact = b.useExactEnhancement && !keepHighestEnhancement;
    if (!keepHighestEnhancement) add("setting", "enhancement", "强化选择", a.useExactEnhancement, b.useExactEnhancement);
    const isZeroCombatItem = gear => {
      if (!gear || !itemDetails) return false;
      const detail = itemDetails[gear.itemHrid]?.equipmentDetail;
      if (!detail) return false;
      const enh = gear.enhancementLevel || 0;
      const checkMap = map => {
        if (!object(map)) return true;
        for (const [stat, val] of Object.entries(map)) {
          if (!val || stat === "foodSlots" || stat === "drinkSlots") continue;
          if (stat === "drinkConcentration" && !targetHasDrinks) continue;
          if (stat === "foodHaste" && !targetHasFood) continue;
          if (Array.isArray(val) && !val.length) continue;
          return false;
        }
        return true;
      };
      return checkMap(detail.combatStats) && (enh <= 0 || checkMap(detail.combatEnhancementBonuses));
    };
    const affectsLifeSkill = (gear, skill) => {
      const detail = itemDetails?.[gear.itemHrid];
      if (!detail) return true;
      const enh = gear.enhancementLevel || 0;
      const checkStats = stats => {
        if (!object(stats)) return false;
        for (const [stat, val] of Object.entries(stats)) {
          if (!val) continue;
          if (UNIVERSAL_LIFE_STATS.has(stat)) return true;
          if (stat === "drinkConcentration" && targetHasDrinks) return true;
          if (stat === "gatheringQuantity" && GATHERING_SKILLS.has(skill)) return true;
          if (stat === "enhancingSuccess" && skill === "enhancing") return true;
          if (stat.startsWith(skill)) return true;
        }
        return false;
      };
      return checkStats(detail.equipmentDetail?.noncombatStats) ||
        (enh > 0 && checkStats(detail.equipmentDetail?.noncombatEnhancementBonuses));
    };
    for (const key of new Set([...Object.keys(ae), ...Object.keys(be)])) {
      if (isSkippedEquipment(key)) continue;
      if (key === "pouch" && pouchCompatible) continue;
      const normalize = v => v ? { itemHrid: v.itemHrid, ...(effectiveExact ? { enhancementLevel: v.enhancementLevel } : {}) } : null;
      const from = normalize(ae[key]), to = normalize(be[key]);
      if (ignoreEmpty && to === null && from !== null) {
        if (key === "off_hand" && isTwoHandTarget) continue;
        if (key === "trinket") continue;
        if (key === "pouch" && pouchIgnored) continue;
        if (combat && itemDetails && isZeroCombatItem(ae[key])) continue;
        if (isSingleLife && key.endsWith("_tool") && key !== `${actionSkill}_tool`) continue;
        if (isSingleLife && itemDetails && !affectsLifeSkill(ae[key], actionSkill)) continue;
      }
      add("equipment", key, EQUIPMENT[key] || key, from, to);
    }
    if (combat) {
      changes.push(...talismanChanges(a, b.sceneTalismanTargets, options?.characterTalismanMap));
      const a1 = a.abilityMap[1] || null, b1 = b.abilityMap[1] || null;
      add("ability", 1, "技能 1", a1, b1);
      addTrigger("ability_trigger", 1, "技能 1 · 触发条件", a1 ? a.abilityCombatTriggersMap?.[a1] || [] : [], b1 ? b.abilityCombatTriggersMap?.[b1] || [] : []);
      const normalSlots = [2, 3, 4, 5];
      const normalSameOrder = ignoreEmpty && (() => {
        const aEntries = [], bList = [];
        for (const slot of normalSlots) {
          const av = a.abilityMap[slot] || null, bv = b.abilityMap[slot] || null;
          if (av) {
            if (!isSlotUnlockedByIntel(slot, characterSkillMap)) return false;
            aEntries.push({ slot, id: av });
          }
          if (bv) bList.push(bv);
        }
        return aEntries.length === bList.length && aEntries.every((entry, idx) => entry.id === bList[idx]);
      })();
      if (normalSameOrder) {
        for (const slot of normalSlots) {
          const id = a.abilityMap[slot] || null;
          if (!id) continue;
          addTrigger("ability_trigger", slot, `技能 ${slot} · 触发条件`, a.abilityCombatTriggersMap?.[id] || [], b.abilityCombatTriggersMap?.[id] || []);
        }
      } else {
        for (const slot of normalSlots) {
          const from = a.abilityMap[slot] || null, to = b.abilityMap[slot] || null;
          if (ignoreEmpty && to === null && !isSlotUnlockedByIntel(slot, characterSkillMap)) continue;
          add("ability", slot, `技能 ${slot}`, from, to);
          addTrigger("ability_trigger", slot, `技能 ${slot} · 触发条件`, from ? a.abilityCombatTriggersMap?.[from] || [] : [], to ? b.abilityCombatTriggersMap?.[to] || [] : []);
        }
      }
    }
    if (labyrinth) return changes;
    let caps = { food: 3, drink: 3 };
    if (ignoreEmpty && itemDetails) {
      const effectivePouch = pouchCompatible || pouchIgnored ? ae.pouch : be.pouch;
      caps = effectivePouch ? pouchCaps(effectivePouch, itemDetails) : { food: 1, drink: 1 };
    }
    for (const kind of combat ? ["food", "drink"] : b.actionTypeHrid ? ["drink"] : []) {
      const aList = a[`${kind}ItemHrids`] || [], bList = b[`${kind}ItemHrids`] || [];
      const activeCap = caps[kind];
      const sameConsumables = ignoreEmpty && (() => {
        const aActive = [], bActive = [];
        for (let slot = 0; slot < 3; slot++) {
          const av = aList[slot] || null, bv = bList[slot] || null;
          if (slot < activeCap) {
            if (av) aActive.push(av);
            if (bv) bActive.push(bv);
          } else if (bv) {
            return false;
          }
        }
        if (aActive.length !== bActive.length) return false;
        if (!combat && kind === "drink") return stable([...aActive].sort()) === stable([...bActive].sort());
        return stable(aActive) === stable(bActive);
      })();
      if (sameConsumables) {
        if (combat) {
          for (let slot = 0; slot < activeCap; slot++) {
            const id = aList[slot] || null;
            if (!id) continue;
            const label = `${kind === "food" ? "食物" : "饮料"} ${slot + 1}`;
            addTrigger(`${kind}_trigger`, slot, `${label} · 触发条件`, a.consumableCombatTriggersMap?.[id] || [], b.consumableCombatTriggersMap?.[id] || []);
          }
        }
        continue;
      }
      for (let slot = 0; slot < 3; slot++) {
        const from = aList[slot] || null, to = bList[slot] || null;
        if (ignoreEmpty && to === null && slot >= activeCap) continue;
        const label = `${kind === "food" ? "食物" : "饮料"} ${slot + 1}`;
        add(kind, slot, label, from, to);
        if (combat) addTrigger(`${kind}_trigger`, slot, `${label} · 触发条件`, from ? a.consumableCombatTriggersMap?.[from] || [] : [], to ? b.consumableCombatTriggersMap?.[to] || [] : []);
      }
    }
    return changes;
  }
  function diff(current, target, options = null) {
    return diffValidated(validate(current), validateSnapshot(target).raw, options);
  }

  function sanitizeTriggers(triggers) {
    return (Array.isArray(triggers) ? triggers : []).map(t => ({
      dependencyHrid: t.dependencyHrid,
      conditionHrid: t.conditionHrid,
      comparatorHrid: t.comparatorHrid,
      value: Number.isFinite(Number(t.value)) ? Math.trunc(Number(t.value)) : 0
    }));
  }
  function planApply(current, target, options = null) {
    const a = validate(current), b = validateSnapshot(target).raw;
    const itemDetails = object(options?.itemDetails) ? options.itemDetails : null;
    const abilityDetails = object(options?.abilityDetails) ? options.abilityDetails : null;
    const comparatorDetails = object(options?.comparatorDetails) ? options.comparatorDetails : null;
    const characterItemMap = options?.characterItemMap instanceof Map ? options.characterItemMap : null;
    const characterAbilityMap = options?.characterAbilityMap instanceof Map ? options.characterAbilityMap : null;
    const characterSkillMap = options?.characterSkillMap instanceof Map ? options.characterSkillMap : null;
    const canUpdateSlot = options?.canUpdateSlot !== false;
    const canUpdateOptions = options?.canUpdateOptions !== false;
    const owned = indexOwnedItems(characterItemMap);
    const changes = diffValidated(a, b, {
      ignoreHarmlessEmpty: true,
      itemDetails,
      comparatorDetails,
      characterItemMap,
      characterTalismanMap: options?.characterTalismanMap,
      characterSkillMap
    }, owned);
    const ae = equipment(a);
    const curCaps = itemDetails ? pouchCaps(ae.pouch, itemDetails) : { food: 3, drink: 3 };
    const currentIsTwoHand = Boolean(
      a.wearableMap["/item_locations/two_hand"] ||
      (ae.main_hand && itemDetails?.[ae.main_hand.itemHrid]?.equipmentDetail?.type === "/equipment_types/two_hand")
    );
    const targetHasOffHand = Boolean(equipment(b).off_hand);
    const rawSteps = [];

    const checkLevelReqs = itemHrid => {
      if (!characterSkillMap || !itemDetails) return "";
      const reqs = itemDetails[itemHrid]?.equipmentDetail?.levelRequirements;
      if (!Array.isArray(reqs)) return "";
      for (const req of reqs) {
        const cur = characterSkillMap.get(req.skillHrid)?.level;
        if (Number.isFinite(cur) && cur < req.level) return "未满足装备等级要求";
      }
      return "";
    };

    for (const change of changes) {
      if (change.kind === "talisman") {
        rawSteps.push({ key: `talisman:${change.slot}`, kind: change.kind, slot: change.slot,
          label: change.label, change, priority: 90, status: "blocked", blockedReason: change.manualHint });
        continue;
      }
      if (change.kind === "setting") {
        const blockedReason = !canUpdateOptions ? "当前页面暂不支持修改配装选项" : "";
        rawSteps.push({
          key: "setting:enhancement",
          kind: change.kind,
          slot: change.slot,
          label: change.label,
          change,
          priority: 10,
          status: blockedReason ? "blocked" : "ready",
          blockedReason,
          call: "updateLoadout",
          payload: {
            id: a.id,
            name: a.name,
            isDefault: Boolean(a.isDefault),
            suppressValidation: Boolean(a.suppressValidation),
            useExactEnhancement: Boolean(change.to)
          }
        });
        continue;
      }

      if (change.kind === "equipment") {
        let blockedReason = !canUpdateSlot ? "当前页面暂不支持修改配装槽位" : "";
        let slotKey = `/item_locations/${change.slot}`;
        let itemIdentifier = "";
        if (change.to === null) {
          if (change.slot === "main_hand" && currentIsTwoHand) slotKey = "/item_locations/two_hand";
        } else {
          const itemHrid = change.to.itemHrid;
          const isTwoHandItem = itemDetails?.[itemHrid]?.equipmentDetail?.type === "/equipment_types/two_hand" ||
            (change.slot === "main_hand" && Boolean(b.wearableMap["/item_locations/two_hand"]));
          if (change.slot === "main_hand" && isTwoHandItem) slotKey = "/item_locations/two_hand";
          if (!blockedReason) blockedReason = checkLevelReqs(itemHrid);
          if (!blockedReason && owned) {
            const list = owned.equipmentByHrid.get(itemHrid) || [];
            let picked = null;
            if (Object.hasOwn(change.to, "enhancementLevel")) {
              picked = list.find(entry => entry.enhancementLevel === change.to.enhancementLevel) || null;
              if (!picked) blockedReason = list.length ? `缺少 +${change.to.enhancementLevel} 强化等级装备` : "背包与已装备中缺少该装备";
            } else {
              for (const entry of list) {
                if (!picked || entry.enhancementLevel > picked.enhancementLevel) picked = entry;
              }
              if (!picked) blockedReason = "背包与已装备中缺少该装备";
            }
            if (picked) itemIdentifier = picked.hash;
          } else if (!blockedReason) {
            const rawHash = b.wearableMap[slotKey] || (change.slot === "main_hand" ? b.wearableMap["/item_locations/main_hand"] : "");
            itemIdentifier = rawHash || "";
            if (!itemIdentifier) blockedReason = "无法确定目标装备标识";
          }
        }
        const orderIndex = EQUIPMENT_ORDER.indexOf(change.slot);
        let priority = 30 + (orderIndex >= 0 ? orderIndex * 0.01 : 0.99);
        if (change.slot === "pouch") priority = change.to ? 20 : 55;
        else if (change.slot === "main_hand" && currentIsTwoHand && targetHasOffHand) priority = 25;
        rawSteps.push({
          key: `equipment:${change.slot}`,
          kind: change.kind,
          slot: change.slot,
          label: change.label,
          change,
          priority,
          status: blockedReason ? "blocked" : "ready",
          blockedReason,
          call: "updateLoadoutSlot",
          payload: { id: a.id, slotType: "equipment", slotKey, itemIdentifier }
        });
        continue;
      }

      if (change.kind === "ability") {
        let blockedReason = !canUpdateSlot ? "当前页面暂不支持修改配装槽位" : "";
        if (!blockedReason && !isSlotUnlockedByIntel(change.slot, characterSkillMap)) {
          blockedReason = `需要智力 Lv.${ABILITY_SLOT_LEVELS[change.slot]} 解锁槽位`;
        }
        if (!blockedReason && change.to) {
          if (characterAbilityMap && !characterAbilityMap.has(change.to)) {
            blockedReason = "尚未学习该技能";
          } else if (abilityDetails?.[change.to] && Boolean(abilityDetails[change.to].isSpecialAbility) !== (change.slot === 1)) {
            blockedReason = "技能类型与槽位不匹配";
          }
        }
        rawSteps.push({
          key: `ability:${change.slot}`,
          kind: change.kind,
          slot: change.slot,
          label: change.label,
          change,
          priority: (change.to === null ? 38 : 40) + change.slot * 0.01,
          status: blockedReason ? "blocked" : "ready",
          blockedReason,
          call: "updateLoadoutSlot",
          payload: { id: a.id, slotType: "ability", slotKey: String(change.slot), itemIdentifier: change.to || "" }
        });
        continue;
      }

      if (change.kind === "food" || change.kind === "drink") {
        let blockedReason = !canUpdateSlot ? "当前页面暂不支持修改配装槽位" : "";
        let needsPouch = false;
        if (!blockedReason && change.to) {
          if (change.slot >= curCaps[change.kind]) needsPouch = true;
          if (owned && !owned.inventoryHrids.has(change.to)) {
            blockedReason = "背包中缺少该消耗品";
          } else if (itemDetails?.[change.to]?.consumableDetail?.usableInActionTypeMap && a.actionTypeHrid &&
              !itemDetails[change.to].consumableDetail.usableInActionTypeMap[a.actionTypeHrid]) {
            blockedReason = "该消耗品不适用于当前配装类型";
          }
        }
        rawSteps.push({
          key: `${change.kind}:${change.slot}`,
          kind: change.kind,
          slot: change.slot,
          label: change.label,
          change,
          priority: (change.to === null ? 45 : 48) + (change.kind === "drink" ? 0.5 : 0) + change.slot * 0.01,
          status: blockedReason ? "blocked" : needsPouch ? "waiting" : "ready",
          blockedReason,
          needsPouch,
          call: "updateLoadoutSlot",
          payload: { id: a.id, slotType: change.kind, slotKey: String(change.slot), itemIdentifier: change.to || "" }
        });
        continue;
      }

      if (change.kind.endsWith("_trigger")) {
        rawSteps.push({
          key: `${change.kind}:${change.slot}`,
          kind: change.kind,
          slot: change.slot,
          label: change.label,
          change,
          priority: 60 + (change.kind === "food_trigger" ? 1 : change.kind === "drink_trigger" ? 2 : 0) + change.slot * 0.01,
          status: "ready",
          blockedReason: !canUpdateSlot ? "当前页面暂不支持修改配装槽位" : "",
          call: "updateLoadoutSlot",
          payload: null
        });
      }
    }

    const byKey = new Map(rawSteps.map(step => [step.key, step]));
    const pouchStep = byKey.get("equipment:pouch");
    const pouchUpgradesCaps = Boolean(pouchStep && pouchStep.status === "ready" && pouchStep.change.to);
    const futureCaps = pouchUpgradesCaps ? pouchCaps(pouchStep.change.to, itemDetails) : curCaps;

    const steps = [];
    const seenTriggerKeys = new Set();
    for (const step of rawSteps) {
      if ((step.kind === "food" || step.kind === "drink") && step.needsPouch && step.status !== "blocked") {
        if (pouchUpgradesCaps && step.slot < futureCaps[step.kind]) {
          step.status = "waiting";
          step.dependsOn = "equipment:pouch";
        } else {
          step.status = "blocked";
          step.blockedReason = "当前食物袋槽位不足，需先装备更大的食物袋";
        }
      }
      if (step.kind.endsWith("_trigger")) {
        const baseKind = step.kind.slice(0, -"_trigger".length);
        const curId = baseKind === "ability" ? (a.abilityMap?.[step.slot] || null) : (a[`${baseKind}ItemHrids`]?.[step.slot] || null);
        const baseStep = byKey.get(`${baseKind}:${step.slot}`);
        const tgtId = baseStep ? (baseStep.change.to || null) : curId;
        // Clearing an outgoing slot automatically resolves its trigger difference.
        if (!tgtId) continue;
        const trigDedupKey = `${step.kind}:${tgtId}`;
        if (seenTriggerKeys.has(trigDedupKey)) continue;
        seenTriggerKeys.add(trigDedupKey);
        const curMap = baseKind === "ability" ? a.abilityCombatTriggersMap : a.consumableCombatTriggersMap;
        // If the target item/ability already carries matching triggers on this loadout, equipping it resolves both.
        if (curId !== tgtId && triggersEqual(curMap?.[tgtId] || [], step.change.to, true, comparatorDetails)) continue;
        step.payload = {
          id: a.id,
          slotType: step.kind,
          slotKey: tgtId,
          itemIdentifier: "",
          combatTriggers: sanitizeTriggers(step.change.to)
        };
        if (step.blockedReason) {
          step.status = "blocked";
        } else if (curId !== tgtId) {
          if (!baseStep || baseStep.status === "blocked") {
            step.status = "blocked";
            step.blockedReason = baseStep?.blockedReason ? `需先完成${baseStep.label}（${baseStep.blockedReason}）` : "需先更换对应槽位";
          } else {
            step.status = "waiting";
            step.dependsOn = baseStep.key;
          }
        }
      }
      steps.push(step);
    }

    steps.sort((x, y) => x.priority - y.priority);
    const nextStep = steps.find(step => step.status === "ready") || null;
    const actionableCount = steps.filter(step => step.status === "ready" || step.status === "waiting").length;
    const blockedSteps = steps.filter(step => step.status === "blocked");
    return { changes, steps, nextStep, actionableCount, blockedSteps };
  }
  app.Core = Object.freeze({ copy, stable, item, validate, name, snapshot, validateSnapshot, parseImportData, importChoices, matchImportNickname, importSolo, exportSimulator, diff, planApply, isLabyrinthLoadout, inheritsLabyrinthCape, preserveLabyrinthSlots, EQUIPMENT });
  if (typeof module !== "undefined" && module.exports) module.exports = app.Core;
})(globalThis);

// ---- game_adapter.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes = root.MWILoadoutScenes || {};
  const selector = part => `[class*="LoadoutsPanel_${part}__"]`;
  // Popup libraries hide the background from assistive technology while it
  // remains on screen. That must not detach the active scene and its highlights.
  const visible = element => Boolean(element?.isConnected && element.getClientRects().length && !element.closest('[hidden]'));
  function isCommitted(fiber) {
    if (!fiber) return false;
    let node = fiber;
    const seen = new Set();
    for (let depth = 0; node && depth < 240 && !seen.has(node); depth++) {
      seen.add(node);
      if (!node.return) return Boolean(node.stateNode && node.stateNode.current === node);
      node = node.return;
    }
    return false;
  }
  function hostFiber(element, portalRoot = null, committedOnly = false) {
    const key = Object.getOwnPropertyNames(element).find(key => /^__react(?:Fiber|InternalInstance)\$/.test(key));
    if (key && element[key]) {
      if (!committedOnly) return element[key];
      if (isCommitted(element[key])) return element[key];
      if (isCommitted(element[key].alternate)) return element[key].alternate;
    }
    // Some live pages expose no host expandos. Read only the committed tree,
    // locating this exact DOM node instead of choosing an unrelated controller.
    const container = document.getElementById("root");
    if (!container) return null;
    const roots = [container._reactRootContainer];
    for (const key of Object.getOwnPropertyNames(container)) {
      if (/^__reactContainer\$/.test(key)) roots.push(container[key]);
    }
    const pending = portalRoot ? [portalRoot] : roots.map(root => root?.current || root?._internalRoot?.current || root?.stateNode?.current).filter(Boolean);
    const seen = new Set();
    for (let scanned = 0; pending.length && scanned < 4000; scanned++) {
      const fiber = pending.pop();
      if (!fiber || seen.has(fiber)) continue;
      seen.add(fiber);
      if (fiber.stateNode === element) return fiber;
      if (fiber.sibling) pending.push(fiber.sibling);
      const node = fiber.stateNode;
      // Skip chat, inventory and other DOM branches, even on very large pages.
      if (!portalRoot && node?.nodeType === 1 && !node.contains(element)) continue;
      if (fiber.child) pending.push(fiber.child);
    }
    return null;
  }
  function visibleLoadoutPanel() {
    const panels = [...document.querySelectorAll(selector("loadoutsPanel"))].filter(visible);
    return panels.length === 1 ? panels[0] : null;
  }
  function loadoutController(panel) {
    let fiber = hostFiber(panel), controller = null;
    if (!fiber) throw Error("无法读取游戏配装数据；请重新打开配装详情，若仍失败请反馈页面版本。");
    const seen = new Set();
    for (let i = 0; fiber && i < 80 && !seen.has(fiber); i++, fiber = fiber.return) {
      seen.add(fiber);
      const instance = fiber.stateNode;
      if (instance?.state && Object.hasOwn(instance.state, "selectedCharacterLoadoutId") && instance.props?.characterLoadoutDict) {
        if (controller && controller !== instance) throw Error("检测到多个配装上下文，已停止读取。");
        controller = instance;
      }
    }
    return controller;
  }
  function current() {
    const overview = app.Overview?.currentScene?.();
    if (overview) return overview;
    const panel = visibleLoadoutPanel();
    if (!panel) return null;
    const details = panel.querySelector(selector("details")), setup = panel.querySelector(selector("setup"));
    if (!visible(details) || !visible(setup) || details.closest("[data-mwi-loadout-overview]")) return null;
    const controller = loadoutController(panel);
    if (!controller) throw Error("原生配装数据尚未就绪，请重新打开配装。");
    const props = controller.props, id = controller.state.selectedCharacterLoadoutId;
    const characterId = props.characterInfo?.characterID;
    if (!Number.isSafeInteger(characterId) || characterId <= 0) throw Error("无法确认当前角色，已停止保存。");
    const rawRef = props.characterLoadoutDict[id];
    const raw = app.Core.validate(rawRef);
    if (raw.id !== id) throw Error("原生配装选择尚未同步，请稍后重试。");
    const owner = `${location.origin}|${characterId}`, scope = `${owner}|${raw.id}`;
    return { raw, rawRef, controller, characterId, owner, scope, panel, details, setup, props };
  }
  function translate(ctx, group, hrid) {
    if (!hrid) return "空槽";
    const key = `${group}.${hrid}`;
    try {
      const translated = ctx?.props?.t?.(key);
      if (typeof translated === "string" && translated !== key) return translated;
    } catch (_) { /* A missing translation must not prevent comparison. */ }
    return hrid.split("/").pop();
  }
  function triggersText(ctx, triggers) {
    if (!triggers.length) return "冷却结束即使用（无附加条件）";
    return triggers.map(t => [translate(ctx, "combatTriggerDependencyNames", t.dependencyHrid),
      translate(ctx, "combatTriggerConditionNames", t.conditionHrid),
      translate(ctx, "combatTriggerComparatorNames", t.comparatorHrid), String(t.value)].join(" ")).join("；并且 ");
  }
  function describe(ctx, change, value) {
    if (change.kind === "setting") return value ? "指定强化等级" : "使用最高强化等级";
    if (change.kind.endsWith("_trigger")) return triggersText(ctx, value);
    if (!value) return "空槽";
    if (change.kind === "talisman") {
      if (value.unavailable) return "当前符石未知";
      const skilling = value.talismanTypeHrid === "/talisman_types/skilling";
      const type = value.talismanTypeHrid === "/talisman_types/combat" ? "战斗" :
        skilling ? "生活" : value.talismanTypeHrid.split("/").pop();
      const labels = value.modifiers.map(mod => {
        const tail = mod.hrid.split("/").pop();
        let label = translate(ctx, "talismanModifierNames", mod.hrid);
        if (label === tail) {
          const stat = tail.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
          label = translate(ctx, skilling ? "noncombatStats" : "combatStats", stat);
          if (label === stat) label = tail;
        }
        return `${label} G${mod.grade}`;
      });
      return `${type} · ${labels.join("、")}`;
    }
    if (typeof value === "string") return translate(ctx, change.kind === "ability" ? "abilityNames" : "itemNames", value);
    return translate(ctx, "itemNames", value.itemHrid) + (Object.hasOwn(value, "enhancementLevel") ? ` +${value.enhancementLevel}` : "（最高强化）");
  }
  function fibers(element, select) {
    let fiber = hostFiber(element);
    for (let depth = 0; fiber && depth < 20; depth++, fiber = fiber.return) {
      for (const props of [fiber.stateNode?.props, fiber.memoizedProps]) {
        if (props && select(props)) return true;
      }
    }
    return false;
  }
  function target(ctx, change) {
    if (change.kind === "setting") return [...ctx.details.querySelectorAll('input[type="checkbox"]')].find(input =>
      fibers(input, props => props.checked === !ctx.raw.useExactEnhancement &&
        typeof props.label === "string" && /最高|Highest/i.test(props.label)))?.closest("label") || ctx.details.querySelectorAll(selector("metadata"))[3] || ctx.setup;
    const kind = change.kind.replace(/_trigger$/, "");
    if (kind === "talisman") {
      const containers = [...ctx.setup.querySelectorAll(`${selector("abilities")}, ${selector("talismans")}, ${selector("playerModel")}`)];
      const hits = containers.flatMap(container => [...container.children]).filter(el => fibers(el, props =>
        props.slotIndex === change.slot && Object.hasOwn(props, "currentTalisman")));
      return hits.length === 1 ? hits[0] : null;
    }
    if (kind === "equipment") {
      const slots = ctx.setup.querySelector(selector("playerModel"));
      if (!slots) return null;
      const position = { back: [1,1], head: [1,2], trinket: [1,3], main_hand: [2,1], off_hand: [2,3], body: [2,2],
        hands: [3,1], legs: [3,2], pouch: [3,3], feet: [4,2], belt: [4,3], neck: [1,5], earrings: [2,5], ring: [3,5], charm: [4,5],
        milking_tool: [7,1], foraging_tool: [7,2], woodcutting_tool: [7,3], cheesesmithing_tool: [7,4], crafting_tool: [7,5],
        tailoring_tool: [8,1], cooking_tool: [8,2], brewing_tool: [8,3], alchemy_tool: [8,4], enhancing_tool: [8,5] }[change.slot];
      if (!position) return null;
      const row = position[0] - (ctx.overview && change.slot.endsWith("_tool") ? 1 : 0);
      return [...slots.children].find(el => el.style.gridRowStart === String(row) && el.style.gridColumnStart === String(position[1])) || null;
    }
    const containers = [...ctx.setup.querySelectorAll(selector(kind === "ability" ? "abilities" : "consumables"))];
    if (!containers.length) return null;
    const candidates = containers.flatMap(container => [...container.children]).filter(el => fibers(el, props => kind === "ability"
      ? props.slotNumber === change.slot
      : props.slotIndex === change.slot && props.consumableSlotTypeHrid === `/consumable_slot_types/${kind}`));
    if (candidates.length !== 1) return null;
    if (change.kind.endsWith("_trigger")) {
      return candidates[0].querySelector('[class*="CombatTriggersSetting_settingButton__"]') ||
        candidates[0].querySelector('[class*="CombatTriggersSetting_combatTriggersSetting__"]') ||
        candidates[0];
    }
    return candidates[0];
  }
  // Match only choices in a visible picker belonging to the changed native slot.
  // Item identity comes from component props, never translated labels or icon URLs.
  let lastPickerMatches = [];
  const prefilledTriggerRows = new WeakMap();
  const triggerFieldOrder = ["dependencyHrid", "conditionHrid", "comparatorHrid"];
  function pickerPath(scopeFiber, list) {
    const pending = scopeFiber ? [{ fiber: scopeFiber, parent: null }] : [], seen = new Set();
    for (let count = 0; pending.length && count < 30000; count++) {
      const entry = pending.pop(), { fiber, parent } = entry;
      if (seen.has(fiber)) continue;
      seen.add(fiber);
      if (fiber.stateNode === list) {
        const path = [];
        for (let node = entry; node; node = node.parent) path.push(node.fiber);
        return path;
      }
      // Do not leave this setup via its siblings. Record the downward path:
      // reused React children can have return pointers into an old alternate.
      if (fiber !== scopeFiber && fiber.sibling) pending.push({ fiber: fiber.sibling, parent });
      if (fiber.child && fiber.stateNode?.namespaceURI !== "http://www.w3.org/2000/svg") {
        pending.push({ fiber: fiber.child, parent: entry });
      }
    }
    return null;
  }
  function matchesChoice(props, ability, change, itemTarget) {
    if (!props) return false;
    if (ability) {
      const id = props.abilityHrid || props.ability?.abilityHrid;
      return id === change.to;
    }
    const item = props.itemHrid ? props : (props.item?.itemHrid ? props.item : props.characterItem?.itemHrid ? props.characterItem : null);
    if (!item || item.itemHrid !== itemTarget.itemHrid) return false;
    return !Object.hasOwn(itemTarget, "enhancementLevel") || (item.enhancementLevel ?? 0) === itemTarget.enhancementLevel;
  }
  function resolveScope(ctx) {
    let scope = ctx.setup || ctx.panel;
    if (!visible(scope)) return null;
    let scopeFiber = hostFiber(scope, null, true);
    if (!scopeFiber && !ctx.overview && scope !== ctx.panel) {
      scope = ctx.panel;
      scopeFiber = hostFiber(scope, null, true);
    }
    return { scope, scopeFiber };
  }
  function triggerRowText(ctx, trigger, includeValue = true) {
    const parts = [
      translate(ctx, "combatTriggerDependencyNames", trigger.dependencyHrid),
      translate(ctx, "combatTriggerConditionNames", trigger.conditionHrid),
      translate(ctx, "combatTriggerComparatorNames", trigger.comparatorHrid)
    ];
    if (includeValue) parts.push(String(trigger.value));
    return parts.join(" · ");
  }
  function findOptionByValue(listbox, targetValue) {
    const options = [...listbox.children].filter(node => node.matches('[role="option"], li'));
    for (const option of options) {
      if (option.dataset?.value === targetValue || option.getAttribute("data-value") === targetValue) return option;
      const fiber = hostFiber(option);
      let node = fiber;
      for (let depth = 0; node && depth < 8; depth++, node = node.return) {
        const props = node.memoizedProps || node.stateNode?.props;
        if (props?.value === targetValue) return option;
      }
    }
    return null;
  }
  function inspectTriggerMenus(ctx, changes, scope, scopeFiber, targets, prefilled, filters, guides) {
    const menus = [...document.querySelectorAll('[class*="CombatTriggersSetting_combatTriggersEditMenu__"]')].filter(visible);
    if (!menus.length) return;
    let listboxes = null;
    for (const editMenu of menus) {
      const path = pickerPath(scopeFiber, editMenu);
      if (!path) continue;
      const editMenuFiber = path[0];
      const ancestors = new Set();
      let controller = null, ownerSlot = null;
      for (const owner of path) {
        ancestors.add(owner.stateNode);
        if (!controller && owner.stateNode && Array.isArray(owner.stateNode.state?.combatTriggers) &&
            typeof owner.stateNode.setState === "function") {
          controller = owner.stateNode;
        }
        const props = owner.memoizedProps || owner.stateNode?.props;
        if (!ownerSlot && props) {
          if (Number.isInteger(props.slotNumber)) {
            ownerSlot = { kind: "ability_trigger", baseKind: "ability", slot: props.slotNumber };
          } else if (Number.isInteger(props.slotIndex) &&
              ["/consumable_slot_types/food", "/consumable_slot_types/drink"].includes(props.consumableSlotTypeHrid)) {
            const baseKind = props.consumableSlotTypeHrid.split("/").pop();
            ownerSlot = { kind: `${baseKind}_trigger`, baseKind, slot: props.slotIndex };
          }
        }
      }
      if (!ancestors.has(scope) || !controller || !ownerSlot) continue;
      const labelNode = editMenu.querySelector('[class*="CombatTriggersSetting_label__"]');
      const baseChange = changes.find(change => change.kind === ownerSlot.baseKind && change.slot === ownerSlot.slot);
      const triggerChange = changes.find(change => change.kind === ownerSlot.kind && change.slot === ownerSlot.slot);
      if (baseChange) {
        const goalName = describe(ctx, baseChange, baseChange.to);
        guides.push({
          host: editMenu, after: labelNode, kind: "trigger", state: "warn",
          key: `base:${baseChange.kind}:${baseChange.slot}:${goalName}`,
          title: `请先将槽位更换为「${goalName}」，再设置触发条件`
        });
        continue;
      }
      if (!triggerChange) continue;
      const targetTriggers = Array.isArray(triggerChange.to) ? triggerChange.to : [];
      const currentTriggers = controller.state.combatTriggers;
      const rowEls = [...editMenu.querySelectorAll('[class*="CombatTriggersSetting_combatTrigger__"]')];
      let rowMap = prefilledTriggerRows.get(editMenu);
      if (!rowMap) { rowMap = new Map(); prefilledTriggerRows.set(editMenu, rowMap); }
      const prefills = [], activePrefillRows = new Set();
      for (let i = 0; i < Math.min(currentTriggers.length, targetTriggers.length); i++) {
        const cur = currentTriggers[i], tgt = targetTriggers[i], rowEl = rowEls[i];
        if (!cur || !tgt || !rowEl) continue;
        if (cur.dependencyHrid !== tgt.dependencyHrid || cur.conditionHrid !== tgt.conditionHrid ||
            cur.comparatorHrid !== tgt.comparatorHrid) continue;
        const valInput = rowEl.querySelector('[class*="CombatTriggersSetting_valueInputContainer__"] input');
        if (!valInput) continue;
        const sig = `${ctx.scope}|${triggerChange.kind}|${triggerChange.slot}|${cur.dependencyHrid}|${cur.conditionHrid}|${cur.comparatorHrid}|${tgt.value}`;
        const curEmpty = cur.value === "" || cur.value === null || cur.value === undefined;
        const curMatches = !curEmpty && Number(cur.value) === Number(tgt.value);
        if (!curMatches && rowMap.get(i) !== sig) {
          rowMap.set(i, sig);
          prefills.push({ index: i, value: tgt.value });
          activePrefillRows.add(i);
        } else if (curMatches && rowMap.get(i) === sig) {
          activePrefillRows.add(i);
        }
      }
      let effectiveTriggers = currentTriggers;
      if (prefills.length) {
        effectiveTriggers = currentTriggers.map((item, idx) => {
          const hit = prefills.find(entry => entry.index === idx);
          return hit ? { ...item, value: hit.value } : { ...item };
        });
        controller.setState({ combatTriggers: effectiveTriggers });
      }
      const guideRows = [];
      let allRowsDone = effectiveTriggers.length === targetTriggers.length;
      const openSelectTarget = { row: -1, field: null, controls: null };
      for (let i = 0; i < Math.max(effectiveTriggers.length, targetTriggers.length); i++) {
        const rowEl = rowEls[i];
        const inputsWrap = rowEl?.querySelector('[class*="CombatTriggersSetting_inputs__"]');
        const controls = inputsWrap ? [...inputsWrap.children] : [];
        if (i < targetTriggers.length) {
          const cur = effectiveTriggers[i], tgt = targetTriggers[i];
          const valBox = rowEl?.querySelector('[class*="CombatTriggersSetting_valueInputContainer__"]');
          const hasValInput = Boolean(valBox?.querySelector("input"));
          const depOk = Boolean(cur && cur.dependencyHrid === tgt.dependencyHrid);
          const condOk = depOk && cur.conditionHrid === tgt.conditionHrid;
          const compOk = condOk && cur.comparatorHrid === tgt.comparatorHrid;
          const curEmpty = !cur || cur.value === "" || cur.value === null || cur.value === undefined;
          const valOk = compOk && (!hasValInput || (!curEmpty && Number(cur.value) === Number(tgt.value)));
          const rowDone = depOk && condOk && compOk && valOk;
          if (!rowDone) allRowsDone = false;
          const showVal = !compOk || hasValInput;
          guideRows.push({
            text: `${i + 1}. ${triggerRowText(ctx, tgt, showVal)}`,
            done: rowDone,
            prefilled: Boolean(rowDone && hasValInput && activePrefillRows.has(i))
          });
          if (rowEl && !rowDone) {
            if (!depOk && controls[0]) targets.push(controls[0]);
            else if (!condOk && controls[1]) targets.push(controls[1]);
            else if (!compOk && controls[2]) targets.push(controls[2]);
            else if (!valOk && valBox) targets.push(valBox);
          } else if (rowDone && hasValInput && activePrefillRows.has(i) && valBox) {
            prefilled.push(valBox);
          }
          for (let cIdx = 0; cIdx < 3; cIdx++) {
            const expanded = controls[cIdx]?.querySelector('[aria-expanded="true"]');
            if (expanded) {
              openSelectTarget.row = i;
              openSelectTarget.field = triggerFieldOrder[cIdx];
              openSelectTarget.controls = expanded.getAttribute("aria-controls") || "";
            }
          }
        } else if (rowEl) {
          allRowsDone = false;
          const removeBtn = rowEl.querySelector('[class*="CombatTriggersSetting_removeButtonContainer__"] button') ||
            rowEl.querySelector('[class*="CombatTriggersSetting_removeButtonContainer__"]');
          if (removeBtn) targets.push(removeBtn);
        }
      }
      if (effectiveTriggers.length < targetTriggers.length && effectiveTriggers.length < 4) {
        const addBtn = editMenu.querySelector('[class*="CombatTriggersSetting_buttonContainer__"] button');
        if (addBtn && !addBtn.disabled) targets.push(addBtn);
      }
      if (allRowsDone) {
        const saveBtn = [...editMenu.children].find(node => node.tagName === "BUTTON" && !node.disabled);
        if (saveBtn) targets.push(saveBtn);
      }
      if (openSelectTarget.row >= 0) {
        if (!listboxes) listboxes = [...document.querySelectorAll('ul[role="listbox"]')].filter(visible);
        for (const listbox of listboxes) {
          let rowIdx = -1, field = null;
          if (openSelectTarget.field &&
              openSelectTarget.controls?.split(/\s+/).some(id => id && (listbox.id === id || document.getElementById(id)?.contains(listbox)))) {
            rowIdx = openSelectTarget.row;
            field = openSelectTarget.field;
          } else {
            const lbPath = pickerPath(editMenuFiber, listbox);
            if (lbPath) {
              const lbAncestors = new Set(lbPath.map(f => f.stateNode));
              for (let i = 0; i < rowEls.length && rowIdx < 0; i++) {
                const inputsWrap = rowEls[i]?.querySelector('[class*="CombatTriggersSetting_inputs__"]');
                const controls = inputsWrap ? [...inputsWrap.children] : [];
                for (let cIdx = 0; cIdx < 3; cIdx++) {
                  if (controls[cIdx] && lbAncestors.has(controls[cIdx])) {
                    rowIdx = i;
                    field = triggerFieldOrder[cIdx];
                    break;
                  }
                }
              }
            }
          }
          if (rowIdx >= 0 && field && targetTriggers[rowIdx]?.[field] &&
              effectiveTriggers[rowIdx]?.[field] !== targetTriggers[rowIdx][field]) {
            const tgtVal = targetTriggers[rowIdx][field];
            const option = findOptionByValue(listbox, tgtVal);
            filters.set(listbox, option ? [option] : []);
          }
        }
      }
      guides.push({
        host: editMenu, after: labelNode, kind: "trigger",
        state: allRowsDone ? "ready" : "guide",
        key: JSON.stringify([allRowsDone, targetTriggers.length, guideRows]),
        title: allRowsDone
          ? "已与子方案一致，点击下方「保存」生效"
          : targetTriggers.length ? "子方案目标触发条件" : "目标：冷却结束即使用（移除下方条件后保存）",
        rows: guideRows
      });
    }
  }
  function pickerGuidance(ctx, changes) {
    const targets = [], prefilled = [], filters = new Map(), guides = [], matches = [];
    const desired = changes.filter(change => ["equipment", "ability", "food", "drink"].includes(change.kind));
    const lists = [...document.querySelectorAll('[class*="AbilitySlot_availableAbilities__"], [class*="ItemSelector_itemList__"]')].filter(visible);
    const hasTriggerMenus = Boolean(document.querySelector('[class*="CombatTriggersSetting_combatTriggersEditMenu__"]'));
    if ((!desired.length || !lists.length) && !hasTriggerMenus) {
      lastPickerMatches = [];
      return { targets, prefilled, filters, guides };
    }
    // Host expandos may retain an alternate from before a popup opened or its
    // filter changed. Traverse only the committed tree of this card's setup.
    const resolved = resolveScope(ctx);
    if (!resolved) {
      lastPickerMatches = [];
      return { targets, prefilled, filters, guides };
    }
    const { scope, scopeFiber } = resolved;
    const changeKeys = new Set(desired.map(change => app.Core.stable(change)));
    for (const list of lists) {
      const ability = list.className.includes("AbilitySlot_");
      const path = pickerPath(scopeFiber, list);
      if (!path) {
        // A commit can briefly expose the DOM before its readable tree. Keep
        // only previously verified, unchanged choices in this same open list.
        // Changed targets, replaced/reused content and closed lists never survive.
        for (const prior of lastPickerMatches) {
          if (prior.list === list && prior.scope === ctx.scope && prior.setup === scope && visible(scope) &&
              changeKeys.has(prior.changeKey) && prior.node.parentElement === list && visible(prior.node) &&
              prior.node.className === prior.className && prior.node.innerHTML === prior.html) {
            if (!filters.has(list)) filters.set(list, []);
            filters.get(list).push(prior.node);
            matches.push(prior);
          }
        }
        continue;
      }
      const listFiber = path[0];
      const ancestors = new Set(); let ownerSlot = null;
      for (const owner of path) {
        ancestors.add(owner.stateNode);
        const props = owner.memoizedProps || owner.stateNode?.props;
        // Read the slot owner from the same committed portal branch. Searching
        // the background slot's DOM expando can still return an old alternate.
        if (!ownerSlot && props) {
          if (ability && Number.isInteger(props.slotNumber)) ownerSlot = { kind: "ability", slot: props.slotNumber };
          if (!ability && Number.isInteger(props.slotIndex) &&
              ["/consumable_slot_types/food", "/consumable_slot_types/drink"].includes(props.consumableSlotTypeHrid))
            ownerSlot = { kind: props.consumableSlotTypeHrid.split("/").pop(), slot: props.slotIndex };
        }
      }
      if (!ancestors.has(scope)) continue;
      const matching = changes.filter(change =>
        (ability ? change.kind === "ability" : ["equipment", "food", "drink"].includes(change.kind)) &&
        (ownerSlot ? change.kind === ownerSlot.kind && change.slot === ownerSlot.slot : ancestors.has(target(ctx, change))));
      if (matching.length !== 1) continue;
      const change = matching[0];
      const changeKey = app.Core.stable(change);
      const choices = [];
      let matchedAny = false, blockedMatch = false;
      if (change.to === null) {
        for (const choice of list.children) {
          if (/removeButton/.test(choice.className)) {
            matchedAny = true;
            choices.push(choice);
            matches.push({ node: choice, list, scope: ctx.scope, setup: scope,
              changeKey, className: choice.className, html: choice.innerHTML });
          }
        }
      } else {
        const itemTarget = change.kind === "equipment" ? change.to : { itemHrid: change.to };
        // Index direct choice elements without descending into their subtrees so
        // large pickers (100+ items) never starve early options, and retain each
        // choice's exclusive component wrappers strictly below listFiber.
        const choiceSet = new Set(list.children), hosts = new Map(), wrapperUse = new Map();
        const queue = listFiber?.child ? [{ fiber: listFiber.child, wrappers: null }] : [], visited = new Set();
        for (let count = 0; queue.length && count < 30000; count++) {
          const { fiber, wrappers } = queue.pop(); if (!fiber || visited.has(fiber)) continue; visited.add(fiber);
          if (fiber.sibling) queue.push({ fiber: fiber.sibling, wrappers });
          if (fiber.stateNode?.nodeType === 1) {
            if (choiceSet.has(fiber.stateNode)) {
              hosts.set(fiber.stateNode, { fiber, wrappers });
              for (let node = wrappers; node; node = node.prev) {
                wrapperUse.set(node.fiber, (wrapperUse.get(node.fiber) || 0) + 1);
              }
              continue;
            }
            if (fiber.stateNode.namespaceURI === "http://www.w3.org/2000/svg") continue;
          }
          if (fiber.child) {
            const nextWrappers = fiber.stateNode?.nodeType === 1 ? wrappers : { fiber, prev: wrappers };
            queue.push({ fiber: fiber.child, wrappers: nextWrappers });
          }
        }
        const multi = list.children.length > 1;
        for (const choice of list.children) {
          const disabledChoice = /insufficient|requirementsNotMet/.test(choice.className);
          const entry = hosts.get(choice);
          let match = false;
          if (entry) {
            for (let node = entry.wrappers; node; node = node.prev) {
              const wrapper = node.fiber;
              if (multi && (wrapperUse.get(wrapper) || 0) > 1) continue;
              if (matchesChoice(wrapper.memoizedProps || wrapper.stateNode?.props, ability, change, itemTarget)) {
                match = true; break;
              }
            }
            if (!match) {
              const first = entry.fiber, pending = [first], seen = new Set();
              for (let count = 0; pending.length && count < 400; count++) {
                const fiber = pending.pop(); if (!fiber || seen.has(fiber)) continue; seen.add(fiber);
                if (matchesChoice(fiber.memoizedProps || fiber.stateNode?.props, ability, change, itemTarget)) {
                  match = true; break;
                }
                if (fiber.child && fiber.stateNode?.namespaceURI !== "http://www.w3.org/2000/svg") pending.push(fiber.child);
                if (fiber !== first && fiber.sibling) pending.push(fiber.sibling);
              }
            }
          }
          if (match) {
            choices.push(choice);
            if (disabledChoice) { blockedMatch = true; continue; }
            matchedAny = true;
            matches.push({ node: choice, list, scope: ctx.scope, setup: scope,
              changeKey, className: choice.className, html: choice.innerHTML });
          }
        }
      }
      filters.set(list, choices);
      const menuHost = list.closest('[class*="ItemSelector_menu__"], [class*="AbilitySlot_abilitySelector__"]');
      if (menuHost) {
        const goalLabel = change.to === null ? "清空槽位（点「移除」）" : describe(ctx, change, change.to);
        const title = matchedAny
          ? `目标：${goalLabel}`
          : `目标：${goalLabel}（${blockedMatch ? "数量不足或未满足等级要求" : "当前列表暂无可选项"}）`;
        guides.push({
          host: menuHost, after: null, kind: "picker",
          state: matchedAny ? "guide" : "warn",
          key: `${changeKey}:${matchedAny}:${blockedMatch}:${title}`,
          title
        });
      }
    }
    lastPickerMatches = matches;
    if (hasTriggerMenus) inspectTriggerMenus(ctx, changes, scope, scopeFiber, targets, prefilled, filters, guides);
    return { targets, prefilled, filters, guides };
  }
  function pickerTargets(ctx, changes) {
    const { targets, filters } = pickerGuidance(ctx, changes);
    return targets.concat(...filters.values());
  }
  function actionContexts() {
    const contexts = [];
    for (const panel of document.querySelectorAll('[class*="SkillActionDetail_skillActionDetail__"]')) {
      // MUI temporarily sets aria-hidden on the background while its menu is open.
      if (!panel.isConnected || !panel.getClientRects().length || panel.closest('[hidden]')) continue;
      const dropdown = panel.querySelector('[class*="SkillActionDetail_loadoutDropdown__"]');
      if (!dropdown?.getClientRects().length) continue;
      let fiber = hostFiber(panel);
      const seen = new Set();
      for (let depth = 0; fiber && depth < 80 && !seen.has(fiber); depth++, fiber = fiber.return) {
        seen.add(fiber);
        const controller = fiber.stateNode;
        if (controller?.props?.actionDetail && Array.isArray(controller.state?.loadoutOptions) &&
            typeof controller.loadoutSelected === "function" && typeof controller.setState === "function") {
          contexts.push({ panel, dropdown, controller }); break;
        }
      }
    }
    return contexts;
  }
  function findGamePageState() {
    const host = document.querySelector('[class*="GamePage_gamePage"]');
    let fiber = host && hostFiber(host);
    for (let depth = 0; fiber && depth < 80; depth++, fiber = fiber.return) {
      const state = fiber.stateNode?.state;
      if (state?.characterItemMap && state.character) return state;
    }
    return null;
  }
  function characterContext() {
    let character;
    const state = findGamePageState();
    if (state) {
      if (state.isLoading || state.isFullDisconnected) return null;
      character = state.character.id;
    }
    if (!character) {
      const panel = visibleLoadoutPanel();
      const props = (panel ? loadoutController(panel) : actionContexts()[0]?.controller)?.props;
      character = props?.characterInfo?.characterID;
    }
    return Number.isSafeInteger(character) && character > 0 ? { character } : null;
  }
  function gamePageState(expected) {
    if (!Number.isSafeInteger(expected) || expected <= 0) return null;
    const state = findGamePageState();
    if (!state || state.isLoading || state.isFullDisconnected || state.character.id !== expected) return null;
    return state;
  }
  function currentCharacterName(ctx) {
    const state = gamePageState(ctx?.props?.characterInfo?.characterID);
    return typeof state?.character?.name === "string" ? state.character.name : "";
  }
  const LABYRINTH_MONSTER_TAILS = [
    "shadow_archer", "pyre_hunter", "frost_sniper", "siren", "salamander",
    "dryad", "giant_scorpion", "giant_mantis", "cyclops", "mimic"
  ];
  function labyrinthLoadoutBindings(expectedCharacterId) {
    const state = gamePageState(expectedCharacterId);
    const setting = state?.characterSetting;
    const bindings = {};
    if (!setting || typeof setting !== "object") return bindings;
    for (const tail of LABYRINTH_MONSTER_TAILS) {
      const suffix = tail.split("_").map(part => part ? part[0].toUpperCase() + part.slice(1) : "").join("");
      const id = Number(setting["labyrinthLoadout" + suffix] || 0);
      if (Number.isSafeInteger(id) && id > 0) bindings["/monsters/" + tail] = id;
    }
    return bindings;
  }
  app.Adapter = Object.freeze({ currentCharacterName, characterContext, labyrinthLoadoutBindings, current, describe, target, pickerTargets, pickerGuidance, actionContexts, visibleLoadoutPanel, loadoutController });
})(globalThis);

// ---- scene_store.js ----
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

// ---- labyrinth_batch.js ----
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

// ---- action_memory.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes = root.MWILoadoutScenes || {};
  const prefix = "mwi-layu:action-loadouts:v1:";
  const field = "selectedCharacterLoadoutId";
  const sessions = new Map();
  const id = value => Number.isSafeInteger(value) && value >= 0;
  let cachedOrigin = "", cachedChar = 0, cachedType = "", cachedHrid = "", cachedScopeKey = "";
  function scope(props, state) {
    const action = props?.actionDetail, character = props?.characterInfo?.characterID;
    if (!Number.isSafeInteger(character) || character <= 0 ||
        typeof action?.hrid !== "string" || !action.hrid.startsWith("/actions/") ||
        typeof action.type !== "string" || !action.type.startsWith("/action_types/") ||
        state?.actionDetail?.hrid !== action.hrid || !Array.isArray(state.loadoutOptions)) return null;
    const origin = location.origin;
    if (origin === cachedOrigin && character === cachedChar && action.type === cachedType && action.hrid === cachedHrid) {
      return cachedScopeKey;
    }
    cachedOrigin = origin;
    cachedChar = character;
    cachedType = action.type;
    cachedHrid = action.hrid;
    cachedScopeKey = prefix + JSON.stringify([origin, character, action.type, action.hrid]);
    return cachedScopeKey;
  }
  function available(props, state, value) {
    if (!id(value) || !state.loadoutOptions.some(option => option.value === value && !option.disabled)) return false;
    if (value === 0) return true;
    const loadout = props.characterLoadoutDict?.[value];
    return loadout?.id === value && (loadout.actionTypeHrid === "" || loadout.actionTypeHrid === props.actionDetail.type);
  }
  function notice(session, text) {
    if (!session.panel.isConnected) return;
    if (!session.notice) {
      session.notice = document.createElement("small");
      session.notice.setAttribute("role", "status");
      session.notice.setAttribute("data-mwi-action-memory-status", "");
      session.panel.append(session.notice);
    }
    session.notice.textContent = text;
  }
  function clearNotice(session) { session.notice?.remove(); session.notice = null; }
  function read(key) {
    const text = localStorage.getItem(key);
    if (text === null) return null;
    const row = JSON.parse(text);
    if (row?.version !== 1 || !id(row.loadoutId)) throw Error("invalid record");
    return row;
  }
  function remember(session, key, value) {
    try {
      let previous;
      try { previous = read(key); } catch (_) { /* An explicit choice repairs a malformed local preference. */ }
      const updatedAt = Math.max(Date.now(), (previous?.updatedAt || 0) + 1);
      localStorage.setItem(key, JSON.stringify({ version: 1, loadoutId: value, updatedAt }));
      clearNotice(session);
    } catch (_) { notice(session, "没能记住这次配装。当前选择仍可使用，请检查浏览器存储权限或空间后重新选择。"); }
  }
  function detach(session) {
    session.active = false;
    const controller = session.controller;
    if (controller.setState === session.wrapper) {
      if (session.descriptor) Object.defineProperty(controller, "setState", session.descriptor);
      else delete controller.setState;
    }
    clearNotice(session);
    sessions.delete(controller);
  }
  function attach(ctx) {
    const controller = ctx.controller;
    const session = { ...ctx, active: true, key: null, revision: 0,
      original: controller.setState, descriptor: Object.getOwnPropertyDescriptor(controller, "setState") };
    // The native selection handler writes exactly this one field. Full initial
    // states/default recomputations must never replace an explicit preference.
    session.wrapper = function (patch, callback) {
      const key = session.active && scope(this.props, this.state);
      const selection = this === controller && key && patch && typeof patch === "object" &&
        Object.keys(patch).length === 1 && Object.hasOwn(patch, field) && available(this.props, this.state, patch[field]);
      if (selection) { session.key = key; session.revision++; }
      const result = session.original.call(this, patch, callback);
      if (selection) remember(session, key, patch[field]);
      return result;
    };
    controller.setState = session.wrapper;
    sessions.set(controller, session);
    return session;
  }
  function restore(session) {
    const controller = session.controller, key = scope(controller.props, controller.state);
    if (!key || !controller.state.loadoutOptions.length) return;
    if (session.key === key) return;
    session.key = key;
    clearNotice(session);
    let row;
    try { row = read(key); }
    catch (_) { notice(session, "没能读取记住的配装，请手动选择；重新选择后会尝试保存。"); return; }
    if (!row) return;
    if (!available(controller.props, controller.state, row.loadoutId)) {
      notice(session, "上次选择的配装已不可用，请重新选择。"); return;
    }
    const revision = session.revision;
    // Use the original state setter, not a game action handler. Revalidate when
    // React processes the queued update so a later user selection always wins.
    session.original.call(controller, (state, props) => {
      if (!session.active || session.revision !== revision || scope(props, state) !== key ||
          !session.panel.isConnected || !session.panel.getClientRects().length ||
          !available(props, state, row.loadoutId) || state[field] === row.loadoutId) return null;
      return { [field]: row.loadoutId };
    });
  }
  function tick() {
    if (document.hidden) return;
    const contexts = app.Adapter.actionContexts();
    const byController = new Map(contexts.map(ctx => [ctx.controller, ctx]));
    for (const session of sessions.values()) {
      const ctx = byController.get(session.controller);
      if (!ctx || ctx.panel !== session.panel) detach(session);
    }
    for (const ctx of contexts) {
      try {
        const session = sessions.get(ctx.controller) || attach(ctx);
        session.dropdown = ctx.dropdown;
        restore(session);
      }
      catch (_) { /* An incompatible/frozen native component must remain usable. */ }
    }
  }
  function reselect(event) {
    // MUI does not emit onChange when the already-selected option is chosen.
    // Bind its portal to this exact dropdown; never infer from translated text.
    if (!event.isTrusted) return;
    if (event.type === "keydown" && event.key !== "Enter" && event.key !== " ") return;
    const option = event.target.closest?.('[role="option"]');
    const menu = option?.closest('[role="listbox"]');
    const value = option?.getAttribute("data-value");
    if (!menu?.id || !/^\d+$/.test(value || "") || option.getAttribute("aria-disabled") === "true") return;
    tick();
    for (const session of sessions.values()) {
      const controls = [...session.dropdown.querySelectorAll('[aria-controls], [aria-owns]')];
      if (!controls.some(node => [node.getAttribute("aria-controls"), node.getAttribute("aria-owns")]
        .some(ids => ids?.split(/\s+/).includes(menu.id)))) continue;
      const { props, state } = session.controller, key = scope(props, state), selected = Number(value);
      if (key && selected === state[field] && available(props, state, selected)) {
        session.key = key; session.revision++;
        remember(session, key, selected);
      }
    }
  }
  let started = false;
  function start() {
    if (started) return;
    started = true;
    const actionSelector = '[class*="SkillActionDetail_skillActionDetail__"]';
    const interactiveSelector = `${actionSelector}, [role="listbox"], [role="option"]`;
    let lastTickAt = 0, scheduledTimer = null, scheduledFrame = 0;
    const fire = () => {
      scheduledTimer = null;
      scheduledFrame = 0;
      lastTickAt = Date.now();
      tick();
    };
    const schedule = () => {
      if (document.hidden || scheduledTimer || scheduledFrame) return;
      const elapsed = Date.now() - lastTickAt;
      if (elapsed >= 100) {
        if (typeof requestAnimationFrame === "function") scheduledFrame = requestAnimationFrame(fire);
        else scheduledTimer = setTimeout(fire, 16);
      } else {
        scheduledTimer = setTimeout(() => {
          scheduledTimer = null;
          if (typeof requestAnimationFrame === "function") scheduledFrame = requestAnimationFrame(fire);
          else fire();
        }, 100 - elapsed);
      }
    };
    const containsActiveSession = node => {
      for (const session of sessions.values()) {
        if (!session.panel.isConnected || node.contains(session.panel)) return true;
      }
      return false;
    };
    const isRelevantRecord = record => {
      const target = record.target;
      if (target.nodeType !== 1 || target.hasAttribute?.("data-mwi-action-memory-status")) return false;
      if (record.type === "attributes") {
        if (target.closest(actionSelector)) return true;
        if (sessions.size > 0 && containsActiveSession(target)) return true;
        return record.attributeName === "hidden" && Boolean(target.querySelector(actionSelector));
      }
      if (target.closest(actionSelector)) {
        for (const list of [record.addedNodes, record.removedNodes]) {
          for (const node of list) {
            if (node.nodeType !== 1 || !node.hasAttribute("data-mwi-action-memory-status")) return true;
          }
        }
        return false;
      }
      if (sessions.size > 0 && containsActiveSession(target)) return true;
      for (const node of record.addedNodes) {
        if (node.nodeType === 1 && !node.hasAttribute("data-mwi-action-memory-status") &&
            (node.matches(actionSelector) || node.querySelector(actionSelector))) return true;
      }
      for (const node of record.removedNodes) {
        if (node.nodeType === 1 && !node.hasAttribute("data-mwi-action-memory-status") &&
            (node.matches(actionSelector) || node.querySelector(actionSelector))) return true;
      }
      return false;
    };
    new MutationObserver(records => {
      if (document.hidden) return;
      if (records.some(isRelevantRecord)) schedule();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    const onInteraction = event => {
      if (document.hidden) return;
      if (sessions.size === 0 && !event.target?.closest?.(interactiveSelector)) return;
      tick();
    };
    // Capture before the first menu interaction, including portals and keyboard use.
    document.addEventListener("pointerdown", onInteraction, { capture: true, passive: true });
    document.addEventListener("keydown", onInteraction, true);
    document.addEventListener("keydown", reselect, true);
    document.addEventListener("click", reselect, true);
    document.addEventListener("visibilitychange", tick);
    tick(); setInterval(tick, 650);
  }
  app.ActionMemory = Object.freeze({ start, tick });
})(globalThis);

// ---- virtual_loadouts.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  let opening;
  const listeners = new Set();
  let channel = null;
  if (typeof BroadcastChannel === "function") {
    try { channel = new BroadcastChannel("mwi-layu-virtual-loadouts"); } catch (_) { channel = null; }
  }
  channel?.addEventListener("message", event => emitChange(event.data));
  function watch(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }
  function emitChange(scope) {
    for (const fn of listeners) {
      try { fn(scope); } catch (_) { /* Listener errors must not affect storage commits. */ }
    }
  }
  // Historical backups use this identifier to group cached snapshots.
  function cachedBoardId(value) {
    const match = typeof value === "string" && /^([1-9]\d*)loadout([1-9]\d*)$/.exec(value);
    if (!match || !match.slice(1).every(id => Number.isSafeInteger(Number(id))))
      throw Error("备份中的快照来源编号无效。");
    return value;
  }
  function open() {
    if (!opening) opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("mwi-layu-virtual-loadouts", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("entries", { keyPath: "key" })
        .createIndex("owner", "owner", { unique: false });
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = request.onblocked = () => { opening = null; reject(Error("无法打开虚拟配装存储，请检查浏览器存储权限。")); };
    });
    return opening;
  }
  async function transaction(owner, mode, work) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("entries", mode), store = tx.objectStore("entries");
      const request = store.index("owner").getAll(owner);
      let result, failure;
      request.onsuccess = () => {
        try { result = work(request.result, store); }
        catch (error) { failure = error; tx.abort(); }
      };
      tx.oncomplete = () => {
        if (mode === "readwrite") {
          emitChange(owner);
          channel?.postMessage(owner);
        }
        resolve(result);
      };
      tx.onabort = tx.onerror = () => reject(failure || Error("虚拟配装保存失败，请检查存储空间后重试。"));
    });
  }
  const owner = character => location.origin + "|" + character;
  const list = character => transaction(owner(character), "readonly", rows => rows);
  function save(character, title, snapshot, expected, { fromShare = false } = {}) {
    const validated = app.Core.validateSnapshot(snapshot), scope = owner(character);
    const row = { key: scope + "|" + crypto.randomUUID(), token: crypto.randomUUID(), owner: scope,
      board: null, scenes: [{ id: crypto.randomUUID(), name: app.Core.name(title), snapshot: validated }],
      checked: Date.now(), error: "" };
    return transaction(scope, "readwrite", (rows, store) => {
      // Only the interactive create flow opts into same-name replacement.
      if (expected !== undefined) {
        const matches = rows.filter(old => !old.board && old.scenes[0]?.name === row.scenes[0].name);
        if (matches.length > 1) throw Error("有多个同名虚拟配装，请换个名称或打开指定配装编辑。");
        const before = matches[0];
        if (before) {
          if (!expected || expected.key !== before.key || expected.token !== before.token ||
              app.Core.stable(expected.scenes) !== app.Core.stable(before.scenes))
            throw Object.assign(Error(`再次点击将覆盖“${row.scenes[0].name}”。`), { code: "NAME_EXISTS", existing: before });
          const saved = fromShare ? mergeImportedSnapshot(validated, before.scenes[0]) : validated;
          const updated = { ...before, checked: Date.now(), scenes: [{ ...before.scenes[0], snapshot: saved }] };
          store.put(updated); return updated;
        }
        if (expected) throw Error("待覆盖的虚拟配装已变化，请重新保存。");
      }
      store.add(row); return row;
    });
  }
  function remove(character, entry) {
    return transaction(owner(character), "readwrite", (rows, store) => {
      const current = rows.find(row => row.key === entry.key && row.token === entry.token);
      if (current) store.delete(current.key);
      return current || null;
    });
  }
  function restore(character, entry) {
    if (app.Adapter.characterContext()?.character !== character) throw Error("角色已变化，请重新打开配装总览。");
    if (!entry || typeof entry.key !== "string" || typeof entry.token !== "string" || !Array.isArray(entry.scenes))
      throw Error("无法恢复这项虚拟配装。");
    const scope = owner(character);
    const validatedScenes = entry.scenes.map(row => ({
      ...row,
      name: app.Core.name(row.name),
      snapshot: app.Core.validateSnapshot(row.snapshot)
    }));
    const board = entry.board ? cachedBoardId(entry.board) : null;
    const restored = {
      key: entry.key, token: entry.token, owner: scope, board,
      scenes: validatedScenes,
      checked: Number.isSafeInteger(entry.checked) ? entry.checked : Date.now(),
      error: typeof entry.error === "string" ? entry.error : "",
      ...(Number.isSafeInteger(entry.attempted) ? { attempted: entry.attempted } : {})
    };
    return transaction(scope, "readwrite", (rows, store) => {
      const existing = rows.find(row => row.key === restored.key || (board && row.board === board));
      if (existing) return existing;
      store.add(restored);
      return restored;
    });
  }
  function exportBackup(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const portableSnapshot = (snapshot, title) => app.VirtualDraft?.portable
      ? app.VirtualDraft.portable(snapshot, title)
      : app.Core.validateSnapshot(snapshot);
    return JSON.stringify({
      format: "mwi-virtual-loadouts-backup",
      version: 1,
      entries: list.map(entry => entry.board ? {
        board: cachedBoardId(entry.board),
        checked: Number.isSafeInteger(entry.checked) ? entry.checked : Date.now(),
        scenes: (entry.scenes || []).map(row => ({
          id: String(row.id || crypto.randomUUID()),
          name: app.Core.name(row.name),
          ...(row.native ? { native: true } : {}),
          snapshot: app.Core.validateSnapshot(row.snapshot)
        }))
      } : {
        board: null,
        name: app.Core.name(entry.scenes?.[0]?.name),
        snapshot: portableSnapshot(entry.scenes?.[0]?.snapshot, entry.scenes?.[0]?.name)
      })
    }, null, 2);
  }
  function mergeImportedSnapshot(snapshot, existing) {
    return { ...snapshot, raw: app.Core.preserveLabyrinthSlots(snapshot.raw, existing.snapshot.raw) };
  }
  async function importBackup(character, text, expected = []) {
    if (app.Adapter.characterContext()?.character !== character) throw Error("角色已变化，请重新打开配装总览。");
    if (typeof text !== "string" || text.length > 5000000) throw Error("备份超过 5 MB，未导入。");
    let data;
    try { data = JSON.parse(text); } catch (_) { throw Error("备份不是有效 JSON，未导入。"); }
    if (data?.format !== "mwi-virtual-loadouts-backup" || data.version !== 1 || !Array.isArray(data.entries) || data.entries.length > 200)
      throw Error("虚拟配装备份格式无法识别，未导入。");
    const scope = owner(character);
    const portableSnapshot = (snapshot, title) => app.VirtualDraft?.portable
      ? app.VirtualDraft.portable(snapshot, title)
      : app.Core.validateSnapshot(snapshot);
    const parsed = data.entries.map(item => {
      if (!item || typeof item !== "object") throw Error("备份包含无效条目，未导入。");
      if (item.board) {
        const board = cachedBoardId(item.board);
        if (!Array.isArray(item.scenes)) throw Error("备份中的快照条目格式无效，未导入。");
        return {
          key: scope + "|" + board, token: crypto.randomUUID(), owner: scope, board,
          scenes: item.scenes.map(row => ({
            id: String(row.id || crypto.randomUUID()),
            name: app.Core.name(row.name),
            ...(row.native ? { native: true } : {}),
            snapshot: app.Core.validateSnapshot(row.snapshot)
          })),
          checked: Number.isSafeInteger(item.checked) ? item.checked : Date.now(),
          attempted: 0, error: ""
        };
      }
      const rawTitle = [item.name, item.loadoutName, item.snapshot?.raw?.name].find(v => typeof v === "string" && v.trim());
      const title = app.Core.name(rawTitle);
      const snapshot = portableSnapshot(item.snapshot, title);
      return {
        key: scope + "|" + crypto.randomUUID(), token: crypto.randomUUID(), owner: scope, board: null,
        scenes: [{ id: crypto.randomUUID(), name: title, snapshot }],
        checked: Date.now(), error: ""
      };
    });
    const normalizeKey = scene => {
      try { return app.Core.stable(portableSnapshot(scene.snapshot, scene.name)); }
      catch (_) { return app.Core.stable(scene.snapshot); }
    };
    return transaction(scope, "readwrite", (rows, store) => {
      const boards = new Set(), byName = new Map();
      for (const row of rows) {
        if (row.board) boards.add(row.board);
        else {
          const rowName = row.scenes[0]?.name;
          if (rowName !== undefined) {
            let list = byName.get(rowName);
            if (!list) { list = []; byName.set(rowName, list); }
            list.push(row);
          }
        }
      }
      const additions = [], updates = [], conflicts = [], names = new Set();
      let added = 0, skipped = 0;
      for (const item of parsed) {
        if (item.board) {
          if (boards.has(item.board)) { skipped++; continue; }
          boards.add(item.board);
        } else {
          const name = item.scenes[0].name;
          if (names.has(name)) throw Error("备份中有重复名称，请先区分名称再导入。");
          names.add(name);
          const matches = byName.get(name) || [];
          const replacements = matches.map(row => ({
            ...row.scenes[0], snapshot: mergeImportedSnapshot(item.scenes[0].snapshot, row.scenes[0])
          }));
          if (matches.some((row, index) => normalizeKey(row.scenes[0]) === normalizeKey(replacements[index]))) {
            skipped++; continue;
          }
          if (matches.length > 1) throw Error("本地有多个同名虚拟配装，请先区分名称再导入。");
          if (matches.length) {
            conflicts.push(matches[0]);
            updates.push({ ...matches[0], checked: Date.now(), scenes: replacements });
            continue;
          }
        }
        additions.push(item);
        added++;
      }
      const signature = list => app.Core.stable(list.map(row => [row.key, row.token, row.scenes]).sort((a, b) => a[0].localeCompare(b[0])));
      if (signature(conflicts) !== signature(expected)) {
        if (!conflicts.length) throw Error("待覆盖的虚拟配装已变化，请重新导入。");
        throw Object.assign(Error("再次点击将覆盖备份中的同名虚拟配装。"), { code: "NAME_EXISTS", existing: conflicts });
      }
      for (const row of additions) store.add(row);
      for (const row of updates) store.put(row);
      return { added, skipped, ...(updates.length ? { overwritten: updates.length } : {}) };
    });
  }
  function update(character, entry, title, snapshot) {
    if (app.Adapter.characterContext()?.character !== character) throw Error("角色已变化，请重新打开配装总览。");
    const validated = app.Core.validateSnapshot(snapshot), name = app.Core.name(title);
    return transaction(owner(character), "readwrite", (rows, store) => {
      const current = rows.find(row => row.key === entry.key && row.token === entry.token);
      if (!current) throw Error("这份虚拟配装已被移除，请另存为新配装。");
      if (current.board) throw Error("快照内容只读，请先另存为本地副本。");
      if (app.Core.stable(current.scenes) !== app.Core.stable(entry.scenes)) throw Error("配装已在其他页面修改，请保留草稿并另存为新配装。");
      const row = { ...current, checked: Date.now(), scenes: [{ ...current.scenes[0], name, snapshot: validated }] };
      store.put(row); return row;
    });
  }
  async function adopt(character, scene, raw, title) {
    if (app.Adapter.characterContext()?.character !== character) throw Error("角色已变化，请重新打开配装总览。");
    const snapshot = app.Core.validateSnapshot(scene.snapshot);
    if ((snapshot.raw.actionTypeHrid || "") !== (raw.actionTypeHrid || ""))
      throw Error("请选择相同类型的原生配装。");
    const scopeOwner = owner(character);
    const rebound = { ...snapshot.raw, id: raw.id };
    for (const [location, hash] of Object.entries(rebound.wearableMap)) {
      const item = app.Core.item(hash);
      if (item) rebound.wearableMap[location] = `${character}::${location}::${item.itemHrid}::${item.enhancementLevel}`;
    }
    const ctx = { owner: scopeOwner, scope: scopeOwner + "|" + raw.id, raw: app.Core.preserveLabyrinthSlots(rebound, raw) };
    const row = await app.Store.create(ctx, title);
    if (typeof BroadcastChannel === "function") {
      try {
        const ch = new BroadcastChannel("mwi-layu-loadout-scenes");
        ch.postMessage({ scope: ctx.scope }); ch.close();
      } catch (_) { /* BroadcastChannel is optional. */ }
    }
    return row;
  }
  app.Virtual = Object.freeze({ list, save, update, remove, restore, exportBackup, importBackup, adopt, watch });
})(globalThis);

// ---- virtual_preview.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  app.makeVirtualPreview = function (React, NativePanel) {
    const h = React.createElement, noop = () => {};
    const children = node => React.Children.toArray(node?.props?.children);
    const part = (node, name) => node?.props?.className?.includes(`LoadoutsPanel_${name}__`);
    const child = (node, name) => children(node).find(node => part(node, name));
    function preview(snapshot, nativeProps, getCatalog) {
      const raw = { ...app.Core.validateSnapshot(snapshot).raw, missingItemLocationHridSet: {},
        missingFoodIndexSet: {}, missingDrinkIndexSet: {} };
      // Build a separate display model. Never replace the game's loadout dictionary or handlers.
      const props = { ...nativeProps };
      for (const key of Object.keys(props)) if (typeof props[key] === "function" && key !== "t") props[key] = noop;
      props.characterLoadoutDict = { [raw.id]: raw };
      props.characterAbilityMap = new Map(Object.values(raw.abilityMap || {}).filter(Boolean)
        .map(abilityHrid => [abilityHrid, { abilityHrid, level: 1, experience: 0 }]));
      props.characterSkillMap = new Map(nativeProps.characterSkillMap || []);
      // A viewer's locked slots must not hide skills in the shared configuration.
      props.characterSkillMap.set("/skills/intelligence", { level: 999, experience: 0 });
      props.characterItemMap = new Map();
      props.characterTalismanMap = new Map();
      props.loadLoadoutHandler = noop;
      const renderer = new NativePanel(props);
      renderer.state = { ...renderer.state, selectedCharacterLoadoutId: raw.id };
      // This renderer is never mounted: it only produces the native slot tree.
      const shell = renderer.renderLoadout(), details = child(shell, "details"), setup = child(details, "setup");
      if (!setup) throw Error("原生配装布局暂不可用");
      const showTip = (event, kind, id, enhancement = 0) => {
        if (!id || !event?.currentTarget || !app.VirtualTooltip || typeof getCatalog !== "function") return;
        try {
          app.VirtualTooltip.show(event.currentTarget, { kind, id, enhancement, catalog: getCatalog(), nativeProps });
        } catch (_) { /* Catalog unavailable: fall back to native title attribute. */ }
      };
      const hideTip = event => { app.VirtualTooltip?.hide?.(event?.currentTarget); };
      function decorate(node) {
        if (!node || typeof node !== "object" || !node.props) return node;
        const p = node.props;
        let label, tipKind, tipId, tipEnh = 0;
        if ("currentItem" in p) {
          label = p.name + (p.currentItem ? "：" + app.Adapter.describe({ props: nativeProps },
            { kind: "equipment" }, { itemHrid: p.currentItem.itemHrid,
              ...(raw.useExactEnhancement ? { enhancementLevel: p.currentItem.enhancementLevel } : {}) }) : "：空槽");
          if (p.currentItem?.itemHrid) {
            tipKind = "equipment"; tipId = p.currentItem.itemHrid;
            tipEnh = raw.useExactEnhancement ? (p.currentItem.enhancementLevel || 0) : 0;
          }
        } else if ("slotNumber" in p && "currentAbility" in p) {
          label = "技能 " + p.slotNumber + "：" + app.Adapter.describe({ props: nativeProps }, { kind: "ability" }, p.currentAbility?.abilityHrid || null);
          if (p.currentAbility?.abilityHrid) { tipKind = "ability"; tipId = p.currentAbility.abilityHrid; }
        } else if ("consumableSlotTypeHrid" in p) {
          const isFood = p.consumableSlotTypeHrid.endsWith("food");
          label = (isFood ? "食物 " : "饮料 ") + (p.slotIndex + 1) + "：" +
            app.Adapter.describe({ props: nativeProps }, { kind: "food" }, p.itemHrid || null);
          if (p.itemHrid) { tipKind = isFood ? "food" : "drink"; tipId = p.itemHrid; }
        } else if ("slotIndex" in p && "currentTalisman" in p) {
          label = "符石 " + p.slotIndex + (p.currentTalisman ? "：已装配" : "：空槽");
        }
        if (label) {
          const safe = {};
          for (const [key, value] of Object.entries(p)) if (typeof value === "function") safe[key] = key === "getItemSelectionsFunc" ? () => [] : noop;
          safe.shouldCheckLevelRequirements = false;
          safe.shouldHideSelectedItemCount = true;
          const hoverProps = tipId ? {
            onMouseEnter: e => showTip(e, tipKind, tipId, tipEnh),
            onMouseLeave: hideTip,
            onFocus: e => showTip(e, tipKind, tipId, tipEnh),
            onBlur: hideTip
          } : {};
          return h("div", { key: node.key, className: "mwi-virtual-slot" },
            h("div", { title: label, "aria-label": label, role: "img", tabIndex: 0, ...hoverProps },
              h("div", { inert: "", "aria-hidden": true }, React.cloneElement(node, safe))));
        }
        const kept = children(node).filter(entry => !part(entry, "buttonsContainer")).map(decorate);
        if (part(node, "setup")) {
          kept.push(h("div", {
            key: "mwi-buttons-anchor",
            className: "mwi-overview-buttons-anchor LoadoutsPanel_buttonsContainer__mwiAnchor",
            hidden: true,
            "aria-hidden": true
          }));
        }
        return React.cloneElement(node, null, ...kept);
      }
      // Preserve the native CSS ancestry: its grid rules are scoped through these wrappers.
      return React.cloneElement(shell, null, React.cloneElement(details, null, decorate(setup)));
    }
    return class NativePreview extends React.Component {
      state = { failed: false };
      static getDerivedStateFromError() { return { failed: true }; }
      shouldComponentUpdate(nextProps, nextState) {
        return this.state.failed !== nextState.failed ||
          this.props.snapshot !== nextProps.snapshot ||
          this.props.nativeProps?.t !== nextProps.nativeProps?.t ||
          this.props.getCatalog !== nextProps.getCatalog;
      }
      componentDidUpdate(previous) {
        if (this.state.failed && previous.snapshot !== this.props.snapshot) this.setState({ failed: false });
      }
      render() {
        if (this.state.failed) return h("p", null, "图标预览暂不可用，请刷新游戏后重试。");
        let slots;
        try { slots = preview(this.props.snapshot, this.props.nativeProps, this.props.getCatalog); }
        catch (_) { return h("p", null, "图标预览暂不可用，请刷新游戏后重试。"); }
        return h("div", { className: "mwi-virtual-native" }, slots);
      }
    };
  };
})(globalThis);

// ---- virtual_editor.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes, Core = app.Core;
  const types = [["combat", "战斗"], ["", "通用"], ...Object.entries(Core.EQUIPMENT)
    .filter(([key]) => key.endsWith("_tool")).map(([key, name]) => [key.slice(0, -5), name.replace(/工具$/, "")])];
  const gearEntries = Object.entries(Core.EQUIPMENT).filter(([key]) => !key.endsWith("_tool"));
  const toolEntries = Object.entries(Core.EQUIPMENT).filter(([key]) => key.endsWith("_tool"));
  const ENHANCEMENT_PRESETS = [0, 5, 7, 10, 12];
  const DEFAULT_MULTIPLIERS = [0, 1, 2.1, 3.3, 4.6, 6, 7.5, 9.1, 10.8, 12.6, 14.5, 16.7, 19.2, 22, 25.1, 28.5, 32.2, 36.2, 40.5, 45.1, 50];
  // Native player model: three body columns, one spacer, accessories on the right.
  const gearPositions = {
    back: [1, 1], head: [1, 2], trinket: [1, 3], neck: [1, 5],
    main_hand: [2, 1], body: [2, 2], off_hand: [2, 3], earrings: [2, 5],
    hands: [3, 1], legs: [3, 2], pouch: [3, 3], ring: [3, 5],
    feet: [4, 2], belt: [4, 3], charm: [4, 5]
  };

  let cachedParsed = null, cachedBaseCatalog = null;
  const cachedSprites = {};
  if (typeof root.addEventListener === "function") {
    root.addEventListener("storage", event => {
      if (!event || event.key === null || event.key === "initClientData") {
        cachedParsed = null;
        cachedBaseCatalog = null;
      }
    });
  }
  function readClientData(codec) {
    if (cachedParsed) return cachedParsed;
    const cached = root.localStorage.getItem("initClientData");
    if (!cached) throw Error("物品目录尚未加载，请刷新游戏后重试。");
    let data;
    try { data = JSON.parse(cached.trimStart().startsWith("{") ? cached : codec?.decompressFromUTF16(cached)); }
    catch (_) { throw Error("物品目录无法读取，请刷新游戏后重试。"); }
    if (!data?.itemDetailMap || !data.abilityDetailMap) throw Error("物品目录不完整，请刷新游戏后重试。");
    cachedParsed = data;
    return data;
  }

  function catalogData(codec) {
    const data = readClientData(codec);
    if (cachedBaseCatalog && cachedBaseCatalog.items === data.itemDetailMap) return cachedBaseCatalog;
    const multTable = data.enhancementLevelTotalBonusMultiplierTable || {};
    const levels = Object.keys(multTable).map(Number).filter(Number.isSafeInteger);
    cachedBaseCatalog = {
      items: data.itemDetailMap,
      abilities: data.abilityDetailMap,
      comparators: data.combatTriggerComparatorDetailMap || {},
      buffTypes: data.buffTypeDetailMap || {},
      skills: data.skillDetailMap || {},
      actionTypes: data.actionTypeDetailMap || {},
      combatStyles: data.combatStyleDetailMap || {},
      damageTypes: data.damageTypeDetailMap || {},
      multipliers: multTable,
      maxLevel: levels.length ? Math.max(...levels) : 20
    };
    return cachedBaseCatalog;
  }

  function resolveSprites(loadedSprites = {}) {
    for (const key of ["items", "abilities", "skills"]) {
      if (!cachedSprites[key] && loadedSprites?.[key]) cachedSprites[key] = loadedSprites[key];
    }
    if ((!cachedSprites.items || !cachedSprites.abilities || !cachedSprites.skills) && typeof document !== "undefined") {
      // Reuse the page's own versioned assets, on either game domain. No fixed hashes.
      for (const use of document.querySelectorAll("svg use")) {
        const href = use.getAttribute("href") || use.getAttribute("xlink:href") || "";
        const match = /(?:^|\/)(items|abilities|skills)_sprite\.[^/#]+\.svg#/.exec(href);
        if (match && !cachedSprites[match[1]]) {
          cachedSprites[match[1]] = href.split("#")[0];
          if (cachedSprites.items && cachedSprites.abilities && cachedSprites.skills) break;
        }
      }
    }
    return { ...cachedSprites };
  }

  function catalog(codec, loadedSprites = {}) {
    return { ...catalogData(codec), sprites: resolveSprites(loadedSprites) };
  }
  const enhanceable = detail => Array.isArray(detail?.enhancementCosts) && detail.enhancementCosts.length > 0;
  function empty() {
    return Core.snapshot({ id: 1, name: "新虚拟配装", actionTypeHrid: "/action_types/combat",
      useExactEnhancement: true, isDefault: false, suppressValidation: false,
      wearableMap: {}, abilityMap: {}, foodItemHrids: [null, null, null], drinkItemHrids: [null, null, null],
      abilityCombatTriggersMap: {}, consumableCombatTriggersMap: {} });
  }
  function portable(snapshot, title) {
    const source = Core.validateSnapshot(snapshot).raw, raw = empty().raw;
    raw.name = Core.name(title); raw.actionTypeHrid = source.actionTypeHrid || "";
    raw.useExactEnhancement = source.useExactEnhancement;
    if (Core.isLabyrinthLoadout(source)) raw.loadoutTag = source.loadoutTag;
    if (source.keepCurrentCape === true && Core.isLabyrinthLoadout(source)) raw.keepCurrentCape = true;
    for (const [loc, hash] of Object.entries(source.wearableMap)) {
      const slot = loc.split("/").pop();
      const targetSlot = slot === "two_hand" ? "main_hand" : slot;
      if (!Object.hasOwn(Core.EQUIPMENT, targetSlot)) throw Error("存在无法识别的装备槽位。");
      const item = Core.item(hash);
      const targetLoc = location(targetSlot);
      if (!item && raw.wearableMap[targetLoc]) continue;
      raw.wearableMap[targetLoc] = item ? `0::${targetLoc}::${item.itemHrid}::${item.enhancementLevel}` : null;
    }
    for (const key of ["abilityMap", "foodItemHrids", "drinkItemHrids", "abilityCombatTriggersMap", "consumableCombatTriggersMap"])
      if (source[key] != null) raw[key] = Core.copy(source[key]);
    return Core.snapshot(raw);
  }
  function share(scene) {
    return JSON.stringify({ format: "mwi-virtual-loadout", version: 1,
      name: Core.name(scene.name), snapshot: portable(scene.snapshot, scene.name) });
  }
  function parse(text) {
    if (typeof text !== "string" || text.length > 300000) throw Error("分享内容超过大小限制。");
    let data;
    try { data = JSON.parse(text); } catch (_) { throw Error("分享内容不是有效 JSON。"); }
    if (data?.format !== "mwi-virtual-loadout" || data.version !== 1) throw Error("请选择虚拟配装分享文件或粘贴分享内容。");
    const rawName = [data.name, data.loadoutName, data.snapshot?.raw?.name].find(v => typeof v === "string" && v.trim());
    const title = Core.name(rawName);
    return { name: title, snapshot: portable(data.snapshot, title) };
  }
  function level(value, max) {
    if (String(value).trim() === "" || !Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > max)
      throw Error(`强化等级需为 0–${max} 的整数。`);
    return Number(value);
  }
  const location = slot => "/item_locations/" + slot;
  function equip(raw, slot, hrid, enhancement, data) {
    if (!Object.hasOwn(Core.EQUIPMENT, slot)) throw Error("无法识别装备槽位。");
    if (!hrid) { raw.wearableMap[location(slot)] = null; return; }
    const detail = data.items[hrid], type = detail?.equipmentDetail?.type?.split("/").pop();
    if (type !== slot && !(slot === "main_hand" && type === "two_hand")) throw Error("这件装备不适合当前槽位。");
    const n = enhanceable(detail) ? level(enhancement, data.maxLevel) : 0;
    if (slot === "back") delete raw.keepCurrentCape;
    raw.wearableMap[location(slot)] = `0::${location(slot)}::${hrid}::${n}`;
    if (type === "two_hand") raw.wearableMap[location("off_hand")] = null;
    if (slot === "off_hand") {
      const main = Core.item(raw.wearableMap[location("main_hand")]);
      if (data.items[main?.itemHrid]?.equipmentDetail?.type === "/equipment_types/two_hand") raw.wearableMap[location("main_hand")] = null;
    }
    raw.useExactEnhancement = true;
  }
  function validateDraft(raw, data) {
    for (const [key, hash] of Object.entries(raw.wearableMap)) {
      const item = Core.item(hash);
      if (!item) continue;
      const slot = key.split("/").pop(), detail = data.items[item.itemHrid];
      const type = detail?.equipmentDetail?.type?.split("/").pop();
      if (type !== slot && !(slot === "main_hand" && type === "two_hand")) throw Error(`${Core.EQUIPMENT[slot] || slot}的装备已不可用，请重新选择。`);
      level(item.enhancementLevel, enhanceable(detail) ? data.maxLevel : 0);
      if (type === "two_hand" && raw.wearableMap[location("off_hand")]) throw Error("双手武器不能同时配置副手。");
    }
    const combat = raw.actionTypeHrid === "/action_types/combat";
    if (combat) for (const [slot, id] of Object.entries(raw.abilityMap || {})) {
      if (id && (!data.abilities[id] || Boolean(data.abilities[id].isSpecialAbility) !== (slot === "1"))) throw Error("技能与槽位不匹配，请重新选择。");
    }
    for (const kind of combat ? ["food", "drink"] : ["drink"]) {
      for (const id of raw[kind === "food" ? "foodItemHrids" : "drinkItemHrids"] || []) {
        if (!id) continue;
        const detail = data.items[id];
        if (detail?.categoryHrid !== "/item_categories/" + kind || !detail.consumableDetail ||
            raw.actionTypeHrid && !detail.consumableDetail.usableInActionTypeMap?.[raw.actionTypeHrid])
          throw Error("有消耗品不适用于当前配装类型，请更换或清空对应槽位。");
      }
    }
  }
  const draftKey = owner => `mwi-layu:virtual-draft:v1:${root.location?.origin || ""}|${owner}`;
  function readDraft(owner) {
    try {
      const text = root.localStorage?.getItem(draftKey(owner));
      if (!text) return null;
      const data = JSON.parse(text);
      if (!data || typeof data !== "object") return null;
      const snapshot = Core.validateSnapshot(data.snapshot);
      return {
        entryKey: typeof data.entryKey === "string" ? data.entryKey : null,
        entryToken: typeof data.entryToken === "string" ? data.entryToken : null,
        title: typeof data.title === "string" ? data.title.slice(0, 60) : "",
        slot: typeof data.slot === "string" ? data.slot : "head",
        kind: ["equipment", "ability", "food", "drink"].includes(data.kind) ? data.kind : "equipment",
        snapshot,
        updatedAt: Number.isSafeInteger(data.updatedAt) ? data.updatedAt : Date.now()
      };
    } catch (_) { return null; }
  }
  function saveDraft(owner, draft) {
    try {
      const safeTitle = String(draft.title || "").trim().slice(0, 60);
      const snapshot = portable(Core.snapshot(draft.raw), safeTitle || "未命名草稿");
      root.localStorage?.setItem(draftKey(owner), JSON.stringify({
        entryKey: draft.entryKey || null,
        entryToken: draft.entryToken || null,
        title: String(draft.title || "").slice(0, 60),
        slot: draft.slot || "head",
        kind: draft.kind || "equipment",
        snapshot,
        updatedAt: Date.now()
      }));
    } catch (_) { /* Draft persistence failure must never interrupt editing. */ }
  }
  function clearDraft(owner) {
    try { root.localStorage?.removeItem(draftKey(owner)); } catch (_) { /* Ignore storage errors. */ }
  }
  app.VirtualDraft = Object.freeze({ readClientData, catalogData, catalog, empty, portable, share, parse, equip, enhanceable, readDraft, saveDraft, clearDraft });

  // Native-style hover detail tooltip for equipment, tools, abilities, food & drinks.
  const SKILL_ZH = {
    stamina: "耐力", intelligence: "智力", attack: "攻击", melee: "近战", defense: "防御",
    ranged: "远程", magic: "魔法", milking: "挤奶", foraging: "采摘", woodcutting: "伐木",
    cheesesmithing: "奶酪锻造", crafting: "制作", tailoring: "缝纫", cooking: "烹饪",
    brewing: "冲泡", alchemy: "炼金", enhancing: "强化", combat: "战斗"
  };
  const STYLE_ZH = { stab: "刺击", slash: "斩击", smash: "钝击", ranged: "远程", magic: "魔法" };
  const DAMAGE_ZH = { physical: "物理", water: "水系", nature: "自然", fire: "火系", true: "真实" };
  const SLOT_ZH = { ...Core.EQUIPMENT, two_hand: "双手" };
  const STAT_ZH = {
    stabAccuracy: "刺击精准", slashAccuracy: "斩击精准", smashAccuracy: "钝击精准", rangedAccuracy: "远程精准", magicAccuracy: "魔法精准",
    stabDamage: "刺击伤害", slashDamage: "斩击伤害", smashDamage: "钝击伤害", rangedDamage: "远程伤害", magicDamage: "魔法伤害",
    stabEvasion: "刺击闪避", slashEvasion: "斩击闪避", smashEvasion: "钝击闪避", rangedEvasion: "远程闪避", magicEvasion: "魔法闪避",
    armor: "护甲", waterResistance: "水系抗性", natureResistance: "自然抗性", fireResistance: "火系抗性",
    maxHitpoints: "最大生命", maxManapoints: "最大魔法", hpRegenPer10: "生命恢复/10秒", mpRegenPer10: "魔法恢复/10秒",
    attackSpeed: "攻击速度", castSpeed: "施法速度", criticalRate: "暴击率", criticalDamage: "暴击伤害", abilityHaste: "技能急速",
    lifeSteal: "生命偷取", manaLeech: "魔法吸取", physicalAmplify: "物理增伤", waterAmplify: "水系增伤",
    natureAmplify: "自然增伤", fireAmplify: "火系增伤", healingAmplify: "治疗增益",
    physicalThorns: "物理反伤", elementalThorns: "元素反伤", parry: "招架", mayhem: "狂暴", pierce: "穿透",
    curse: "诅咒", fury: "怒火", weeping: "哀泣", untargetable: "不可选中", threat: "仇恨", tenacity: "韧性",
    autoAttackDamage: "普攻伤害", damageTaken: "受到伤害", taskDamage: "任务伤害",
    combatDropRate: "战斗掉落率", combatDropQuantity: "战斗掉落数量", combatRareFind: "战斗稀有发现", combatExperience: "战斗经验",
    skillingSpeed: "生活速度", skillingEfficiency: "生活效率", skillingRareFind: "生活稀有发现", skillingExperience: "生活经验",
    skillingEssenceFind: "精华发现", skillingDropRate: "生活掉落率", gatheringQuantity: "采集数量",
    drinkConcentration: "饮品浓度", foodHaste: "食物急速", drinkHaste: "饮料急速",
    taskSpeed: "任务速度", enhancingSuccess: "强化成功率", alchemySuccess: "炼金成功率", wisdom: "智慧"
  };
  const FLAT_STATS = new Set([
    "stabAccuracy", "slashAccuracy", "smashAccuracy", "rangedAccuracy", "magicAccuracy",
    "stabDamage", "slashDamage", "smashDamage", "rangedDamage", "magicDamage",
    "stabEvasion", "slashEvasion", "smashEvasion", "rangedEvasion", "magicEvasion",
    "armor", "waterResistance", "natureResistance", "fireResistance",
    "maxHitpoints", "maxManapoints", "hpRegenPer10", "mpRegenPer10",
    "physicalThorns", "elementalThorns", "autoAttackDamage", "abilityHaste", "threat", "tenacity"
  ]);
  const BUFF_ZH = {
    efficiency: "效率", action_speed: "行动速度", wisdom: "经验", gathering: "采集数量",
    gourmet: "双倍产出", artisan: "节省材料", processing: "加工概率", rare_find: "稀有发现",
    essence_find: "精华发现", blessed: "双倍强化", enhancing_speed: "强化速度", enhancing_success: "强化成功率",
    alchemy_speed: "炼金速度", alchemy_success: "炼金成功率", catalytic: "催化",
    attack_speed: "攻击速度", cast_speed: "施法速度", critical_rate: "暴击率", critical_damage: "暴击伤害",
    armor: "护甲", water_resistance: "水系抗性", nature_resistance: "自然抗性", fire_resistance: "火系抗性",
    damage: "伤害", accuracy: "精准", evasion: "闪避", hp_regen: "生命恢复", mp_regen: "魔法恢复",
    stamina_level: "耐力等级", intelligence_level: "智力等级", attack_level: "攻击等级",
    melee_level: "近战等级", defense_level: "防御等级", ranged_level: "远程等级", magic_level: "魔法等级"
  };

  function tr(t, key, fallback) {
    if (typeof t === "function") {
      try {
        const value = t(key);
        if (typeof value === "string" && value && value !== key && value !== key.split(".").pop()) return value;
      } catch (_) { /* Use fallback label. */ }
    }
    return fallback;
  }
  const slug = hrid => String(hrid || "").split("/").pop();
  const fmtNum = n => {
    const rounded = Math.round(n * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/\.?0+$/, "");
  };
  const fmtSigned = (n, pct) => {
    const sign = n >= 0 ? "+" : "";
    return pct ? `${sign}${fmtNum(n * 100)}%` : `${sign}${fmtNum(n)}`;
  };
  const fmtSeconds = value => {
    const sec = value >= 1e5 ? value / 1e9 : value;
    if (sec >= 60 && sec % 60 === 0) return `${sec / 60} 分钟`;
    return `${fmtNum(sec)} 秒`;
  };
  function statLabel(t, key) {
    const translated = tr(t, "combatStats." + key, "") || tr(t, "noncombatStats." + key, "");
    if (translated) return translated;
    if (STAT_ZH[key]) return STAT_ZH[key];
    const match = /^([a-z]+)(Speed|Efficiency|RareFind|Experience|Success|Level)$/.exec(key);
    if (match && SKILL_ZH[match[1]]) {
      const suffix = { Speed: "速度", Efficiency: "效率", RareFind: "稀有发现", Experience: "经验", Success: "成功率", Level: "等级" }[match[2]];
      return SKILL_ZH[match[1]] + suffix;
    }
    return key.replace(/([A-Z])/g, " $1").trim();
  }
  function isPercentStat(key, value) {
    if (FLAT_STATS.has(key) || /Level$/.test(key) || /Per10$/.test(key)) return false;
    if (/(Speed|Efficiency|Rate|Ratio|Amplify|Find|Experience|Concentration|Success|Steal|Leech|Chance|Quantity|Damage|Haste|Parry|Pierce|Mayhem|Curse|Fury|Weeping|Taken|Wisdom)$/i.test(key)) return true;
    return Math.abs(value) > 0 && Math.abs(value) < 1;
  }
  function skillName(t, data, hrid) {
    const id = slug(hrid);
    return tr(t, "skillNames." + hrid, SKILL_ZH[id] || data?.skills?.[hrid]?.name || id);
  }
  function actionTypeName(t, data, hrid) {
    const id = slug(hrid);
    return tr(t, "actionTypeNames." + hrid, SKILL_ZH[id] || data?.actionTypes?.[hrid]?.name || id);
  }
  function buffName(t, data, hrid) {
    const id = slug(hrid);
    if (id.endsWith("_level")) {
      const skill = id.slice(0, -6);
      if (SKILL_ZH[skill]) return SKILL_ZH[skill] + "等级";
    }
    return tr(t, "buffTypeNames." + hrid, BUFF_ZH[id] || data?.buffTypes?.[hrid]?.name || id.replace(/_/g, " "));
  }
  function formatBuffLine(t, data, buff, abilityLevel = 1) {
    if (!buff) return null;
    const name = buffName(t, data, buff.typeHrid);
    const flat = (Number(buff.flatBoost) || 0) + (abilityLevel - 1) * (Number(buff.flatBoostLevelBonus) || 0);
    const ratio = (Number(buff.ratioBoost) || 0) + (abilityLevel - 1) * (Number(buff.ratioBoostLevelBonus) || 0);
    const parts = [];
    if (flat) {
      const isFlatPct = !/_level$|armor|resistance|regen|threat|haste/i.test(slug(buff.typeHrid)) && Math.abs(flat) < 1;
      parts.push(fmtSigned(flat, isFlatPct));
    }
    if (ratio) parts.push(fmtSigned(ratio, true));
    const duration = Number(buff.duration) > 0 ? `（${fmtSeconds(buff.duration)}）` : "";
    return { label: name, value: (parts.join(" / ") || "生效") + duration };
  }
  function buildTooltipModel(spec) {
    const { kind, id, catalog: data, nativeProps } = spec || {};
    if (!id || !data) return null;
    const t = nativeProps?.t;
    const isAbility = kind === "ability";
    const detail = isAbility ? data.abilities?.[id] : data.items?.[id];
    if (!detail) return null;
    const title = app.Adapter.describe({ props: nativeProps }, { kind: isAbility ? "ability" : "food" }, id);
    const iconPath = data.sprites?.[isAbility ? "abilities" : "items"];
    const iconHref = iconPath ? `${iconPath}#${slug(id)}` : "";
    const sections = [];
    const meta = [];
    let enhancementTag = "";
    let subtitle = "";

    if (isAbility) {
      const owned = nativeProps?.characterAbilityMap?.get?.(id);
      const lvl = Math.max(1, Number(owned?.level) || 1);
      subtitle = (detail.isSpecialAbility ? "特殊技能" : "技能") + (owned ? ` · Lv.${lvl}` : ` · Lv.${lvl} 预览`);
      if (detail.manaCost) meta.push(`消耗 ${detail.manaCost} 魔法`);
      if (detail.cooldownDuration) meta.push(`冷却 ${fmtSeconds(detail.cooldownDuration)}`);
      if (detail.castDuration) meta.push(`施法 ${fmtSeconds(detail.castDuration)}`);
      const effectRows = [];
      for (const eff of detail.abilityEffects || []) {
        const flat = (Number(eff.baseDamageFlat) || 0) + (lvl - 1) * (Number(eff.baseDamageFlatLevelBonus) || 0);
        const ratio = (Number(eff.baseDamageRatio) || 0) + (lvl - 1) * (Number(eff.baseDamageRatioLevelBonus) || 0);
        const type = slug(eff.effectType);
        const targetText = eff.targetType === "/ability_effect_target_types/self" ? "自身"
          : eff.targetType === "/ability_effect_target_types/all_allies" ? "全体友方"
          : eff.targetType === "/ability_effect_target_types/lowest_hp_ally" ? "最低血量友方"
          : eff.targetType === "/ability_effect_target_types/all_enemies" ? "全体敌人"
          : eff.targetType === "/ability_effect_target_types/enemy" ? "单体敌人" : "";
        if (type === "damage" || flat > 0 || ratio > 0) {
          const isHeal = type === "heal";
          const dmgKind = DAMAGE_ZH[slug(eff.damageType)] || STYLE_ZH[slug(eff.combatStyleHrid)] || "";
          const nums = [flat ? fmtNum(flat) : "", ratio ? `${fmtNum(ratio * 100)}%` : ""].filter(Boolean).join(" + ");
          if (nums) effectRows.push({
            label: (targetText ? targetText + " · " : "") + (isHeal ? "治疗" : (dmgKind ? dmgKind + "伤害" : "伤害")),
            value: nums
          });
        }
        if (eff.bonusAccuracyRatio) effectRows.push({ label: "附加命中", value: fmtSigned(eff.bonusAccuracyRatio, true) });
        if (eff.pierceChance) effectRows.push({ label: "穿透几率", value: `${fmtNum(eff.pierceChance * 100)}%` });
        if (eff.stunChance) effectRows.push({ label: "眩晕几率", value: `${fmtNum(eff.stunChance * 100)}%` });
        if (eff.blindChance) effectRows.push({ label: "致盲几率", value: `${fmtNum(eff.blindChance * 100)}%` });
        if (eff.silenceChance) effectRows.push({ label: "沉默几率", value: `${fmtNum(eff.silenceChance * 100)}%` });
        for (const buff of eff.buffs || []) {
          const line = formatBuffLine(t, data, buff, lvl);
          if (line) effectRows.push({ label: (targetText ? targetText + " · " : "") + line.label, value: line.value });
        }
      }
      if (effectRows.length) sections.push({ heading: "技能效果", rows: effectRows });
      const desc = tr(t, "abilityDescriptions." + id, detail.description || "");
      if (desc && desc !== title) sections.push({ text: desc });
    } else if (detail.equipmentDetail) {
      const eq = detail.equipmentDetail;
      const eqType = slug(eq.type);
      const lvl = enhanceable(detail) ? Math.max(0, Number(spec.enhancement) || 0) : 0;
      const mult = lvl > 0 ? Number(data.multipliers?.[lvl] ?? DEFAULT_MULTIPLIERS[lvl] ?? lvl) : 0;
      if (lvl > 0) enhancementTag = `+${lvl}`;
      const slotName = SLOT_ZH[eqType] || eqType;
      subtitle = detail.itemLevel ? `${slotName} · 物品等级 ${detail.itemLevel}` : slotName;
      if (Array.isArray(eq.levelRequirements) && eq.levelRequirements.length) {
        const reqRows = eq.levelRequirements.map(req => {
          const currentLvl = nativeProps?.characterSkillMap?.get?.(req.skillHrid)?.level;
          const unmet = Number.isFinite(currentLvl) && currentLvl < req.level;
          return { label: "需求 " + skillName(t, data, req.skillHrid), value: `Lv.${req.level}`, warn: unmet };
        });
        sections.push({ rows: reqRows });
      }
      const cStats = eq.combatStats || {}, cBonus = eq.combatEnhancementBonuses || {};
      if (cStats.attackInterval) meta.push(`攻速间隔 ${fmtSeconds(cStats.attackInterval)}`);
      if (Array.isArray(cStats.combatStyleHrids) && cStats.combatStyleHrids.length)
        meta.push(cStats.combatStyleHrids.map(h => STYLE_ZH[slug(h)] || data.combatStyles?.[h]?.name || slug(h)).join("/"));
      if (cStats.damageType) meta.push((DAMAGE_ZH[slug(cStats.damageType)] || data.damageTypes?.[cStats.damageType]?.name || slug(cStats.damageType)) + "伤害");

      const collectStats = (baseObj, bonusObj) => {
        const keys = new Set([...Object.keys(baseObj || {}), ...Object.keys(bonusObj || {})]);
        const rows = [];
        for (const key of keys) {
          if (key === "attackInterval" || key === "combatStyleHrids" || key === "damageType") continue;
          const base = Number(baseObj?.[key]) || 0;
          const perBonus = Number(bonusObj?.[key]) || 0;
          if (!base && !perBonus) continue;
          const delta = perBonus * mult;
          const total = base + delta;
          if (!total && !delta) continue;
          const pct = isPercentStat(key, base || perBonus);
          rows.push({
            label: statLabel(t, key),
            value: fmtSigned(total, pct),
            extra: delta ? `(${fmtSigned(delta, pct)})` : ""
          });
        }
        return rows;
      };
      const combatRows = collectStats(cStats, cBonus);
      if (combatRows.length) sections.push({ heading: "战斗属性", rows: combatRows });
      const noncombatRows = collectStats(eq.noncombatStats, eq.noncombatEnhancementBonuses);
      if (noncombatRows.length) sections.push({ heading: "生活属性", rows: noncombatRows });
      const desc = tr(t, "itemDescriptions." + id, detail.description || "");
      if (desc && desc !== title) sections.push({ text: desc });
    } else if (detail.consumableDetail) {
      const cd = detail.consumableDetail;
      const isFood = detail.categoryHrid === "/item_categories/food" || kind === "food";
      subtitle = (isFood ? "食物" : "饮料") + (detail.itemLevel ? ` · Lv.${detail.itemLevel}` : "");
      if (cd.cooldownDuration) meta.push(`冷却 ${fmtSeconds(cd.cooldownDuration)}`);
      const usable = Object.entries(cd.usableInActionTypeMap || {}).filter(([, ok]) => ok)
        .map(([hrid]) => actionTypeName(t, data, hrid));
      if (usable.length) meta.push(`适用于 ${usable.slice(0, 4).join(" / ")}${usable.length > 4 ? " 等" : ""}`);
      const rows = [];
      const hp = Number(cd.hitpointRestore) || 0;
      const mp = Number(cd.manaRestore ?? cd.manapointRestore) || 0;
      const dur = Number(cd.recoveryDuration) > 0 ? `（${fmtSeconds(cd.recoveryDuration)}）` : "";
      if (hp) rows.push({ label: "生命恢复", value: `+${fmtNum(hp)}${dur}` });
      if (mp) rows.push({ label: "魔法恢复", value: `+${fmtNum(mp)}${dur}` });
      for (const buff of cd.buffs || []) {
        const line = formatBuffLine(t, data, buff, 1);
        if (line) rows.push(line);
      }
      if (rows.length) sections.push({ heading: "使用效果", rows });
      const desc = tr(t, "itemDescriptions." + id, detail.description || "");
      if (desc && desc !== title) sections.push({ text: desc });
    } else {
      const desc = tr(t, "itemDescriptions." + id, detail.description || "");
      if (desc && desc !== title) sections.push({ text: desc });
    }
    return { title, enhancementTag, subtitle, iconHref, meta, sections };
  }

  const tooltip = (() => {
    let box = null, currentAnchor = null, listenersBound = false, scrollFrame = 0;
    function restoreTitle(node) {
      if (node?.dataset && Object.hasOwn(node.dataset, "mwiSavedTitle")) {
        if (node.dataset.mwiSavedTitle) node.setAttribute("title", node.dataset.mwiSavedTitle);
        delete node.dataset.mwiSavedTitle;
      }
    }
    function hide(anchor) {
      if (anchor && currentAnchor && anchor !== currentAnchor) return;
      if (scrollFrame && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(scrollFrame);
        scrollFrame = 0;
      }
      restoreTitle(currentAnchor);
      currentAnchor = null;
      if (box) box.hidden = true;
    }
    function ensureBox() {
      if (box?.isConnected) return box;
      box = document.createElement("div");
      box.id = "mwi-virtual-tooltip";
      box.className = "mwi-item-tooltip";
      box.setAttribute("role", "tooltip");
      box.hidden = true;
      document.body.append(box);
      if (!listenersBound) {
        listenersBound = true;
        const dismiss = () => hide();
        const onScroll = () => {
          if (!box || box.hidden || scrollFrame) return;
          const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : fn => setTimeout(fn, 16);
          scrollFrame = raf(() => {
            scrollFrame = 0;
            if (!box || box.hidden) return;
            if (currentAnchor?.isConnected && currentAnchor.matches?.(":hover")) position(box, currentAnchor);
            else hide();
          });
        };
        root.addEventListener("scroll", onScroll, { capture: true, passive: true });
        root.addEventListener("resize", dismiss, { passive: true });
        root.addEventListener("pointerdown", dismiss, { capture: true, passive: true });
      }
      return box;
    }
    function svgUse(href) {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("class", "mwi-item-tooltip-icon");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(ns, "use");
      use.setAttribute("href", href);
      svg.append(use);
      return svg;
    }
    function position(el, anchor) {
      const rect = anchor.getBoundingClientRect();
      const pad = 12, gap = 10;
      const vw = root.innerWidth || document.documentElement.clientWidth || 1024;
      const vh = root.innerHeight || document.documentElement.clientHeight || 768;
      const w = el.offsetWidth, h = el.offsetHeight;
      let left = rect.right + gap;
      if (left + w + pad > vw) left = rect.left - w - gap;
      if (left < pad) left = Math.max(pad, Math.min(vw - w - pad, rect.left + (rect.width - w) / 2));
      let top = rect.top;
      if (left < rect.right && left + w > rect.left) {
        top = rect.bottom + gap;
        if (top + h + pad > vh) top = rect.top - h - gap;
      }
      top = Math.max(pad, Math.min(vh - h - pad, top));
      el.style.left = Math.round(left) + "px";
      el.style.top = Math.round(top) + "px";
    }
    function show(anchor, spec) {
      if (!anchor || typeof document === "undefined" || !document.body) return;
      const model = buildTooltipModel(spec);
      if (!model) { hide(anchor); return; }
      if (currentAnchor && currentAnchor !== anchor) restoreTitle(currentAnchor);
      if (anchor.hasAttribute?.("title")) {
        anchor.dataset.mwiSavedTitle = anchor.getAttribute("title") || "";
        anchor.removeAttribute("title");
      }
      currentAnchor = anchor;
      const el = ensureBox();
      el.replaceChildren();
      const head = document.createElement("div");
      head.className = "mwi-item-tooltip-head";
      if (model.iconHref) head.append(svgUse(model.iconHref));
      const titleBox = document.createElement("div");
      titleBox.className = "mwi-item-tooltip-titlebox";
      const titleLine = document.createElement("div");
      titleLine.className = "mwi-item-tooltip-title";
      const nameSpan = document.createElement("strong");
      nameSpan.textContent = model.title;
      titleLine.append(nameSpan);
      if (model.enhancementTag) {
        const enh = document.createElement("span");
        enh.className = "mwi-item-tooltip-enh";
        enh.textContent = model.enhancementTag;
        titleLine.append(enh);
      }
      titleBox.append(titleLine);
      if (model.subtitle) {
        const sub = document.createElement("div");
        sub.className = "mwi-item-tooltip-sub";
        sub.textContent = model.subtitle;
        titleBox.append(sub);
      }
      head.append(titleBox);
      el.append(head);

      if (model.meta.length) {
        const metaRow = document.createElement("div");
        metaRow.className = "mwi-item-tooltip-meta";
        metaRow.textContent = model.meta.join(" · ");
        el.append(metaRow);
      }
      for (const sec of model.sections) {
        const block = document.createElement("div");
        block.className = "mwi-item-tooltip-sec";
        if (sec.heading) {
          const h4 = document.createElement("div");
          h4.className = "mwi-item-tooltip-heading";
          h4.textContent = sec.heading;
          block.append(h4);
        }
        if (sec.rows) {
          const list = document.createElement("div");
          list.className = "mwi-item-tooltip-rows";
          for (const row of sec.rows) {
            const line = document.createElement("div");
            line.className = "mwi-item-tooltip-row" + (row.warn ? " is-warn" : "");
            const k = document.createElement("span");
            k.className = "mwi-item-tooltip-key";
            k.textContent = row.label;
            const v = document.createElement("span");
            v.className = "mwi-item-tooltip-val";
            v.textContent = row.value;
            if (row.extra) {
              const ex = document.createElement("span");
              ex.className = "mwi-item-tooltip-delta";
              ex.textContent = " " + row.extra;
              v.append(ex);
            }
            line.append(k, v);
            list.append(line);
          }
          block.append(list);
        }
        if (sec.text) {
          const p = document.createElement("p");
          p.className = "mwi-item-tooltip-desc";
          p.textContent = sec.text;
          block.append(p);
        }
        el.append(block);
      }
      el.hidden = false;
      position(el, anchor);
    }
    return Object.freeze({ show, hide, build: buildTooltipModel });
  })();
  app.VirtualTooltip = tooltip;

  app.makeVirtualEditor = function (React) {
    const h = React.createElement;
    const icon = (data, id, className = "") => {
      const match = /^\/(items|abilities|skills)\/([a-z0-9_]+)$/.exec(id || "");
      const path = match && data.sprites?.[match[1]];
      return path ? h("svg", { className: "mwi-draft-game-icon " + className, "aria-hidden": true, focusable: "false" },
        h("use", { href: path + "#" + match[2] })) : null;
    };
    return class VirtualEditor extends React.Component {
      constructor(props) {
        super(props);
        const draft = props.draft;
        const snapshot = draft ? Core.validateSnapshot(draft.snapshot) : props.scene ? Core.validateSnapshot(props.scene.snapshot) : empty();
        snapshot.raw.useExactEnhancement = true;
        if (Object.hasOwn(snapshot.raw.wearableMap, "/item_locations/two_hand")) {
          const twoHand = snapshot.raw.wearableMap["/item_locations/two_hand"];
          if (Core.item(twoHand) && !Core.item(snapshot.raw.wearableMap[location("main_hand")]))
            snapshot.raw.wearableMap[location("main_hand")] = twoHand;
          delete snapshot.raw.wearableMap["/item_locations/two_hand"];
        }
        const initialKind = draft?.kind || "equipment";
        const initialSlot = draft?.slot || "head";
        const initialItem = initialKind === "equipment" ? Core.item(snapshot.raw.wearableMap[location(initialSlot)]) : null;
        this.state = {
          raw: snapshot.raw,
          title: draft ? draft.title : props.scene?.name || "",
          slot: initialSlot,
          kind: initialKind,
          query: "",
          enhancement: String(initialItem?.enhancementLevel ?? 0),
          batch: "10",
          notice: "",
          busy: false,
          discard: false,
          dirty: Boolean(draft)
        };
      }
      componentDidMount() { this.alive = true; this.nameInput?.focus(); }
      componentDidUpdate() { this.schedulePersistDraft(); }
      componentWillUnmount() {
        this.alive = false;
        tooltip.hide();
        clearTimeout(this.draftTimer);
        this.draftTimer = null;
        this.persistDraft();
      }
      schedulePersistDraft() {
        if (!this.state.dirty || this.cleared) return;
        clearTimeout(this.draftTimer);
        this.draftTimer = setTimeout(() => {
          this.draftTimer = null;
          this.persistDraft();
        }, 250);
      }
      persistDraft() {
        if (!this.state.dirty || this.cleared) return;
        const { raw, title, slot, kind } = this.state, prev = this.lastDraft;
        if (prev && prev.raw === raw && prev.title === title && prev.slot === slot && prev.kind === kind) return;
        this.lastDraft = { raw, title, slot, kind };
        this.props.onDraftChange?.(this.lastDraft);
      }
      change(work) {
        try {
          const raw = Core.copy(this.state.raw); work(raw);
          this.setState({ raw, dirty: true, discard: false, notice: "", overwrite: null });
        } catch (error) { this.setState({ notice: error.message }); }
      }
      itemName(id, ability = false) {
        return id ? app.Adapter.describe({ props: this.props.nativeProps }, { kind: ability ? "ability" : "food" }, id) : "空槽";
      }
      chooseSlot(kind, slot) {
        const item = kind === "equipment" && Core.item(this.state.raw.wearableMap[location(slot)]);
        this.setState({ kind, slot, query: "", enhancement: String(item?.enhancementLevel ?? 0), notice: "" });
        this.search?.focus();
      }
      requestClose = () => {
        if (this.state.dirty && !this.state.discard) this.setState({ discard: true });
        else { this.cleared = true; clearTimeout(this.draftTimer); this.draftTimer = null; tooltip.hide(); this.props.onCancel(); }
      };
      select(id) {
        const { kind, slot } = this.state, data = this.props.catalog;
        this.change(raw => {
          if (kind === "equipment") equip(raw, slot, id, this.state.enhancement, data);
          else if (kind === "ability") {
            if (id && Boolean(data.abilities[id]?.isSpecialAbility) !== (slot === 1)) throw Error("请选择对应技能槽的技能。");
            raw.abilityMap ||= {};
            if (id) for (const key of Object.keys(raw.abilityMap)) if (raw.abilityMap[key] === id) raw.abilityMap[key] = null;
            raw.abilityMap[slot] = id || null;
            raw.abilityCombatTriggersMap ||= {};
            if (id && !raw.abilityCombatTriggersMap[id]) raw.abilityCombatTriggersMap[id] = Core.copy(data.abilities[id].defaultCombatTriggers || []);
          } else {
            const key = kind === "food" ? "foodItemHrids" : "drinkItemHrids";
            raw[key] ||= [null, null, null];
            if (id) raw[key] = raw[key].map(value => value === id ? null : value);
            raw[key][slot] = id || null;
            raw.consumableCombatTriggersMap ||= {};
            if (id && !raw.consumableCombatTriggersMap[id]) raw.consumableCombatTriggersMap[id] = Core.copy(data.items[id].consumableDetail.defaultCombatTriggers || []);
          }
        });
        if (kind === "equipment" && id && !enhanceable(data.items[id])) this.setState({ enhancement: "0" });
      }
      applyLevel(value) {
        try {
          const n = level(value, this.props.catalog.maxLevel), { slot } = this.state;
          const item = Core.item(this.state.raw.wearableMap[location(slot)]);
          this.setState({ enhancement: String(n), notice: "" });
          if (item) this.change(raw => equip(raw, slot, item.itemHrid, n, this.props.catalog));
        } catch (error) { this.setState({ notice: error.message }); }
      }
      save = async (event, asNew = false) => {
        event.preventDefault();
        if (this.state.busy) return;
        this.setState({ busy: true, notice: "" });
        let attemptKey;
        try {
          const title = Core.name(this.state.title);
          validateDraft(this.state.raw, this.props.catalog);
          const snapshot = portable(Core.snapshot(this.state.raw), title);
          attemptKey = Core.stable([title, snapshot, asNew]);
          const expected = this.state.overwrite?.key === attemptKey ? this.state.overwrite.entry : null;
          this.cleared = true;
          clearTimeout(this.draftTimer);
          this.draftTimer = null;
          tooltip.hide();
          await this.props.onSave(title, snapshot, asNew, expected);
        } catch (error) {
          this.cleared = false;
          if (this.alive) this.setState(error.code === "NAME_EXISTS"
            ? { overwrite: { key: attemptKey, entry: error.existing, asNew }, notice: "" }
            : { overwrite: null, notice: error.message });
        }
        finally { if (this.alive) this.setState({ busy: false }); }
      };
      showTip(event, kind, id, enh = 0) {
        if (!id || !event?.currentTarget) return;
        tooltip.show(event.currentTarget, { kind, id, enhancement: enh, catalog: this.props.catalog, nativeProps: this.props.nativeProps });
      }
      hideTip(event) {
        tooltip.hide(event?.currentTarget);
      }
      getSlotCandidates(data, kind, slot, actionTypeHrid) {
        const t = this.props.nativeProps?.t;
        const cache = this.candidateCache;
        if (cache && cache.data === data && cache.kind === kind && cache.slot === slot &&
            cache.actionTypeHrid === actionTypeHrid && cache.t === t) {
          return cache.entries;
        }
        const isAbility = kind === "ability";
        const entries = [];
        for (const [id, detail] of Object.entries(isAbility ? data.abilities : data.items)) {
          if (kind === "equipment") {
            const type = detail.equipmentDetail?.type?.split("/").pop();
            if (type !== slot && !(slot === "main_hand" && type === "two_hand")) continue;
          } else if (isAbility) {
            if (Boolean(detail.isSpecialAbility) !== (slot === 1)) continue;
          } else if (detail.categoryHrid !== "/item_categories/" + kind || !detail.consumableDetail ||
              (actionTypeHrid && !detail.consumableDetail.usableInActionTypeMap?.[actionTypeHrid])) {
            continue;
          }
          const label = this.itemName(id, isAbility);
          entries.push({
            id,
            detail,
            label,
            search: (label + " " + (detail.name || "") + " " + id).toLowerCase()
          });
        }
        entries.sort((a, b) => (a.detail.sortIndex || 0) - (b.detail.sortIndex || 0));
        this.candidateCache = { data, kind, slot, actionTypeHrid, t, entries };
        return entries;
      }
      render() {
        const { raw, title, kind, slot, query, enhancement, batch, notice, busy } = this.state, data = this.props.catalog;
        const combat = raw.actionTypeHrid === "/action_types/combat";
        const current = kind === "equipment" ? Core.item(raw.wearableMap[location(slot)]) : null;
        const currentId = kind === "equipment" ? current?.itemHrid : kind === "ability" ? raw.abilityMap?.[slot] : raw[kind === "food" ? "foodItemHrids" : "drinkItemHrids"]?.[slot];
        const canEnhanceCurrent = !current || enhanceable(data.items[current.itemHrid]);
        const enhNum = Math.max(0, Math.min(data.maxLevel, Number.isFinite(Number(enhancement)) ? Math.trunc(Number(enhancement)) : 0));
        const presets = ENHANCEMENT_PRESETS.filter(n => n <= data.maxLevel);
        const slotCandidates = this.getSlotCandidates(data, kind, slot, raw.actionTypeHrid || "");
        const normalizedQuery = query.trim().toLowerCase();
        const candidates = normalizedQuery
          ? slotCandidates.filter(entry => entry.search.includes(normalizedQuery))
          : slotCandidates;

        const btn = (text, onClick, extra = {}) => h("button", {
          type: "button", className: "mwi-overview-button", onClick, disabled: busy, ...extra
        }, text);
        const slotButton = (type, key, label, id, enhLevel = null) => {
          const suffix = enhLevel != null ? "+" + enhLevel : "";
          return h("button", {
            type: "button", key: type + key,
            className: "mwi-draft-slot" + (kind === type && slot === key ? " is-active" : "") + (!id ? " is-empty" : ""),
            "aria-pressed": kind === type && slot === key,
            "aria-label": `${label}：${this.itemName(id, type === "ability")}${suffix ? " " + suffix : ""}`,
            title: id ? undefined : `${label}：空槽`,
            style: type === "equipment" && gearPositions[key] ? {
              gridRow: gearPositions[key][0], gridColumn: gearPositions[key][1]
            } : undefined,
            onClick: () => this.chooseSlot(type, key),
            onMouseEnter: id ? e => this.showTip(e, type, id, enhLevel || 0) : undefined,
            onMouseLeave: id ? e => this.hideTip(e) : undefined,
            onFocus: id ? e => this.showTip(e, type, id, enhLevel || 0) : undefined,
            onBlur: id ? e => this.hideTip(e) : undefined,
            onKeyDown: e => {
              if ((e.key === "Delete" || e.key === "Backspace") && id) {
                e.preventDefault();
                tooltip.hide();
                this.chooseSlot(type, key);
                this.change(next => {
                  if (type === "equipment") equip(next, key, null, 0, data);
                  else if (type === "ability") { next.abilityMap ||= {}; next.abilityMap[key] = null; }
                  else { const listKey = type === "food" ? "foodItemHrids" : "drinkItemHrids"; next[listKey] ||= [null, null, null]; next[listKey][key] = null; }
                });
              }
            }
          },
            h("span", { className: "mwi-draft-slot-head" },
              h("small", null, label),
              suffix && h("b", null, suffix)),
            icon(data, id, "mwi-draft-slot-icon"),
            id && h("span", { className: "mwi-draft-slot-val" }, this.itemName(id, type === "ability")));
        };

        const slotLabel = kind === "equipment" ? Core.EQUIPMENT[slot]
          : kind === "ability" ? (slot === 1 ? "特殊技能" : `技能 ${slot - 1}`)
          : `${kind === "food" ? "食物" : "饮料"} ${slot + 1}`;

        return h("form", {
          className: "mwi-draft-editor mwi-overview-card mwi-overview-card-active",
          onSubmit: this.save,
          "aria-label": "编辑虚拟配装",
          onKeyDown: e => {
            if (e.key !== "Escape" || busy) return;
            e.stopPropagation();
            if (this.state.discard) this.setState({ discard: false });
            else this.requestClose();
          }
        },
          h("fieldset", { disabled: busy },
            h("header", { className: "mwi-overview-card-head mwi-draft-head" },
              h("div", { className: "mwi-draft-head-left" },
                h("strong", { className: "mwi-draft-title" }, this.props.scene ? "编辑虚拟配装" : "新建虚拟配装"),
                h("input", {
                  className: "mwi-draft-name-input",
                  "aria-label": "配装名称",
                  value: title, maxLength: 60, required: true,
                  placeholder: "输入配装名称",
                  ref: node => { this.nameInput = node; },
                  onChange: e => this.setState({ title: e.target.value, dirty: true, overwrite: null })
                })),
              h("button", {
                type: "button", className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn",
                "aria-label": "关闭编辑器", title: "关闭", onClick: this.requestClose
              }, "×")),

            h("div", { className: "mwi-draft-types-bar" },
              h("span", { className: "mwi-draft-group-label" }, "类型"),
              h("div", { className: "mwi-draft-types", role: "group", "aria-label": "配装类型" }, types.map(([id, label]) => {
                const action = id ? "/action_types/" + id : "";
                const active = (raw.actionTypeHrid || "") === action;
                return h("button", {
                  type: "button", key: id || "all",
                  className: "mwi-virtual-pill" + (active ? " is-active" : ""),
                  "aria-pressed": active, disabled: busy,
                  onClick: () => {
                    this.change(next => { next.actionTypeHrid = action; });
                    this.chooseSlot("equipment", "head");
                  }
                }, icon(data, id && id !== "combat" ? "/skills/" + id : null, "mwi-draft-type-icon"), label);
              }))),

            h("div", { className: "mwi-draft-body" },
              h("div", { className: "mwi-draft-layout" },
                h("div", { className: "mwi-draft-groups" },
                  h("div", { className: "mwi-draft-group" },
                    h("div", { className: "mwi-draft-group-label" }, "装备"),
                    h("div", { className: "mwi-draft-slots mwi-draft-gear", "aria-label": "装备槽位" }, gearEntries.map(([key, label]) => {
                      const item = Core.item(raw.wearableMap[location(key)]);
                      return slotButton("equipment", key, label, item?.itemHrid, item ? item.enhancementLevel : null);
                    }))),
                  !combat && h("div", { className: "mwi-draft-group" },
                    h("div", { className: "mwi-draft-group-label" }, "生活工具"),
                    h("div", { className: "mwi-draft-slots", "aria-label": "生活工具槽位" }, toolEntries.map(([key, label]) => {
                      const item = Core.item(raw.wearableMap[location(key)]);
                      return slotButton("equipment", key, label.replace(/工具$/, ""), item?.itemHrid, item ? item.enhancementLevel : null);
                    }))),
                  combat && h("div", { className: "mwi-draft-group" },
                    h("div", { className: "mwi-draft-group-label" }, "技能"),
                    h("div", { className: "mwi-draft-slots", "aria-label": "技能槽位" }, [1, 2, 3, 4, 5].map(index =>
                      slotButton("ability", index, index === 1 ? "特殊技能" : `技能 ${index - 1}`, raw.abilityMap?.[index])))),
                  h("div", { className: "mwi-draft-group" },
                    h("div", { className: "mwi-draft-group-label" }, combat ? "消耗品" : "饮料"),
                    h("div", { className: "mwi-draft-slots", "aria-label": "消耗品槽位" }, (combat ? ["food", "drink"] : ["drink"]).flatMap(type => [0, 1, 2].map(index =>
                      slotButton(type, index, `${type === "food" ? "食物" : "饮料"} ${index + 1}`, raw[type === "food" ? "foodItemHrids" : "drinkItemHrids"]?.[index])))))),

                h("div", { className: "mwi-draft-picker" },
                  h("div", { className: "mwi-draft-picker-head" },
                    h("strong", null, slotLabel),
                    btn("清空", () => this.select(null), { className: "mwi-overview-button mwi-overview-ghost-btn", disabled: busy || !currentId })),
                  kind === "equipment" && h("div", { className: "mwi-draft-level-wrap", "aria-label": "装备强化等级" },
                    h("div", { className: "mwi-draft-level" },
                      h("span", { className: "mwi-draft-label" }, "强化"),
                      h("div", { className: "mwi-draft-presets", role: "group", "aria-label": "常用强化等级" }, presets.map(n => h("button", {
                        type: "button", key: n,
                        className: "mwi-draft-preset" + (enhNum === n && String(enhancement).trim() !== "" ? " is-active" : ""),
                        "aria-label": `强化 +${n}`,
                        "aria-pressed": enhNum === n && String(enhancement).trim() !== "",
                        disabled: busy || !canEnhanceCurrent,
                        onClick: () => this.applyLevel(n)
                      }, `+${n}`))),
                      h("div", { className: "mwi-draft-stepper" },
                        btn("−", () => this.applyLevel(enhNum - 1), {
                          className: "mwi-overview-button mwi-overview-icon-btn",
                          "aria-label": "强化减一级", disabled: busy || enhNum <= 0 || !canEnhanceCurrent
                        }),
                        h("input", {
                          type: "number", min: 0, max: data.maxLevel, step: 1, required: true,
                          value: enhancement, "aria-label": "强化等级",
                          disabled: !canEnhanceCurrent,
                          onChange: e => { const value = e.target.value; this.setState({ enhancement: value }); if (value !== "") this.applyLevel(value); },
                          onBlur: () => this.applyLevel(enhancement),
                          onWheel: e => {
                            if (document.activeElement !== e.currentTarget || !canEnhanceCurrent || busy) return;
                            e.preventDefault();
                            const next = Math.max(0, Math.min(data.maxLevel, enhNum + (e.deltaY < 0 ? 1 : -1)));
                            if (next !== enhNum) this.applyLevel(next);
                          }
                        }),
                        btn("+", () => this.applyLevel(enhNum + 1), {
                          className: "mwi-overview-button mwi-overview-icon-btn",
                          "aria-label": "强化加一级", disabled: busy || enhNum >= data.maxLevel || !canEnhanceCurrent
                        }))),
                    canEnhanceCurrent
                      ? h("div", { className: "mwi-draft-slider-row" },
                          h("input", {
                            type: "range", className: "mwi-draft-slider",
                            min: 0, max: data.maxLevel, step: 1, value: enhNum,
                            "aria-label": "拖动选择强化等级",
                            disabled: busy || !canEnhanceCurrent,
                            onChange: e => this.applyLevel(e.target.value)
                          }),
                          h("span", { className: "mwi-draft-slider-max" }, `0–${data.maxLevel}`))
                      : h("small", { className: "mwi-draft-label" }, "不可强化")),
                  h("input", {
                    type: "search", value: query, "aria-label": "搜索可选物品", placeholder: "搜索名称…",
                    ref: node => { this.search = node; },
                    onKeyDown: e => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (candidates.length) this.select(candidates[0].id);
                      } else if (e.key === "Escape" && query) {
                        e.stopPropagation();
                        this.setState({ query: "" });
                      }
                    },
                    onChange: e => this.setState({ query: e.target.value })
                  }),
                  h("div", { className: "mwi-draft-candidates", role: "group", "aria-label": `${slotLabel}可选内容` },
                    candidates.map(({ id, detail, label }) => {
                      const previewEnh = kind === "equipment" && enhanceable(detail) ? enhNum : 0;
                      return h("button", {
                        type: "button", key: id,
                        className: "mwi-draft-candidate" + (currentId === id ? " is-selected" : ""),
                        "aria-pressed": currentId === id,
                        disabled: busy,
                        onClick: () => this.select(id),
                        onMouseEnter: e => this.showTip(e, kind, id, previewEnh),
                        onMouseLeave: e => this.hideTip(e),
                        onFocus: e => this.showTip(e, kind, id, previewEnh),
                        onBlur: e => this.hideTip(e)
                      }, icon(data, id, "mwi-draft-candidate-icon"), h("span", null, label));
                    }),
                    !candidates.length && h("p", { className: "mwi-virtual-empty" }, "没有匹配的物品")))),

              notice && h("p", { role: "alert", className: "mwi-virtual-notice mwi-virtual-warning mwi-draft-alert" }, notice),

              h("div", { className: "mwi-draft-footer" },
                h("div", { className: "mwi-draft-batch" },
                  h("label", null,
                    h("span", { className: "mwi-draft-label" }, "批量强化 +"),
                    h("input", {
                      type: "number", min: 0, max: data.maxLevel, step: 1, value: batch,
                      "aria-label": "批量强化等级", onChange: e => this.setState({ batch: e.target.value })
                    })),
                  btn("应用", () => this.change(next => {
                    const n = level(batch, data.maxLevel);
                    for (const [key, hash] of Object.entries(next.wearableMap)) {
                      if (key === location("back") && Core.inheritsLabyrinthCape(next)) continue;
                      const item = Core.item(hash);
                      if (item && enhanceable(data.items[item.itemHrid])) equip(next, key.split("/").pop(), item.itemHrid, n, data);
                    }
                    if (kind === "equipment") {
                      const updated = Core.item(next.wearableMap[location(slot)]);
                      this.setState({ enhancement: String(updated ? updated.enhancementLevel : n) });
                    }
                  }))),
                h("div", { className: "mwi-virtual-actions" },
                  this.state.discard && h("span", { className: "mwi-virtual-warning mwi-virtual-hint" }, "放弃未保存修改？"),
                  this.state.discard && btn("继续编辑", () => this.setState({ discard: false }), { className: "mwi-overview-button mwi-overview-ghost-btn" }),
                  btn(this.state.discard ? "确认放弃" : "取消", this.requestClose,
                    { className: this.state.discard ? "mwi-overview-button mwi-overview-danger" : "mwi-overview-button mwi-overview-ghost-btn" }),
                  this.props.scene && btn(this.state.overwrite?.asNew ? "再次点击覆盖" : "另存为新", event => { if (event.currentTarget.form.reportValidity()) this.save(event, true); }, {
                    className: "mwi-overview-button mwi-overview-ghost-btn", style: { minWidth: "9em" },
                    title: this.state.overwrite?.asNew ? `将覆盖“${this.state.title.trim()}”的原有内容` : "另存为新配装"
                  }),
                  h("button", { type: "submit", className: "mwi-overview-button mwi-overview-primary", disabled: busy,
                    style: { minWidth: "9em" },
                    title: this.state.overwrite && !this.state.overwrite.asNew ? `将覆盖“${this.state.title.trim()}”的原有内容` : "保存虚拟配装"
                  }, this.state.overwrite && !this.state.overwrite.asNew ? "再次点击覆盖" : "保存虚拟配装"))))));
      }
    };
  };
})(globalThis);

// ---- virtual_ui.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  function formatTime(ts) {
    const date = new Date(ts);
    const pad = n => String(n).padStart(2, "0");
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }
  app.makeVirtualPanel = function (React, NativePreview) {
    const h = React.createElement;
    const VirtualEditor = app.makeVirtualEditor(React);
    function downloadShare(scene) {
      const url = URL.createObjectURL(new Blob([app.VirtualDraft.share(scene)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url; link.download = scene.name.replace(/[\\/:*?"<>|]/g, "_") + ".json";
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    class Entry extends React.Component {
      state = {
        selected: "", target: "", title: "", notice: "", noticeError: false, copied: false,
        busy: false, removing: false, expanded: true, adoptOpen: false, menuOpen: false, shareText: ""
      };
      async run(work) {
        if (this.state.busy) return;
        this.setState({ busy: true, notice: "", noticeError: false });
        try { await work(); }
        catch (error) { if (this.alive) this.setState({ notice: error.message, noticeError: true }); }
        finally { if (this.alive) this.setState({ busy: false }); }
      }
      flashNotice(notice, noticeError = false) {
        clearTimeout(this.noticeTimer);
        if (!this.alive) return;
        this.setState({ notice, noticeError });
        if (notice && !noticeError) {
          this.noticeTimer = setTimeout(() => {
            if (this.alive && this.state.notice === notice) this.setState({ notice: "" });
          }, 2800);
        }
      }
      componentDidMount() { this.alive = true; }
      componentWillUnmount() { this.alive = false; clearTimeout(this.copyTimer); clearTimeout(this.noticeTimer); }
      componentDidUpdate(previous) {
        if (this.state.shareText && previous.entry !== this.props.entry) this.setState({ shareText: "" });
      }
      render() {
        const { entry, owner, nativeProps, nativeIcons, reload } = this.props;
        const { scenes, board } = entry;
        const scene = scenes.find(row => row.id === this.state.selected) || scenes[0];
        const choices = Object.values(nativeProps.characterLoadoutDict || {}).filter(raw =>
          scene && (raw.actionTypeHrid || "") === (scene.snapshot.raw.actionTypeHrid || ""));
        const resolvedTarget = this.state.target && choices.some(row => String(row.id) === this.state.target)
          ? this.state.target
          : choices.length === 1 ? String(choices[0].id) : "";
        const raw = choices.find(row => String(row.id) === resolvedTarget);
        const btn = (label, click, extra = "") => h("button", {
          type: "button",
          className: "mwi-overview-button" + (extra ? " " + extra : ""),
          disabled: this.state.busy,
          onClick: click
        }, label);

        const nativeScene = scenes.find(row => row.native);
        const title = nativeScene ? nativeScene.snapshot.raw.name : scene ? scene.name : "虚拟配装";
        const chipLabel = row => row.native ? "当前配装" : row.name;

        const adoptSubmit = event => {
          event?.preventDefault?.();
          this.run(async () => {
            if (!raw) throw Error("请选择要保存到的原生配装。");
            const fallbackName = (scene.native ? scene.snapshot.raw.name : scene.name).slice(0, 60);
            await app.Virtual.adopt(owner, scene, raw, this.state.title.trim() || fallbackName);
            if (this.alive) {
              this.setState({ adoptOpen: false, title: "" });
              this.flashNotice(`已保存到「${raw.name}」的子方案`);
            }
          });
        };

        const adoptDrawer = this.state.adoptOpen && scene && h("div", { className: "mwi-virtual-drawer" },
          !choices.length
            ? h("p", { className: "mwi-virtual-warning mwi-virtual-hint" }, "当前角色没有同类型的原生配装。")
            : h("form", { className: "mwi-virtual-adopt-form", onSubmit: adoptSubmit },
                h("div", { className: "mwi-virtual-adopt-fields" },
                  h("select", {
                    "aria-label": "保存到哪个原生配装",
                    value: resolvedTarget,
                    onChange: e => this.setState({ target: e.target.value })
                  },
                    choices.length > 1 && h("option", { value: "" }, "选择同类型原生配装…"),
                    choices.map(row => h("option", { key: row.id, value: row.id }, row.name))),
                  h("input", {
                    "aria-label": "子方案名称",
                    maxLength: 60,
                    value: this.state.title,
                    placeholder: scene.native ? scene.snapshot.raw.name : scene.name,
                    onChange: e => this.setState({ title: e.target.value })
                  })),
                h("div", { className: "mwi-virtual-actions" },
                  btn("取消", () => this.setState({ adoptOpen: false, notice: "" }), "mwi-overview-ghost-btn"),
                  h("button", {
                    type: "submit", className: "mwi-overview-button mwi-overview-primary", disabled: this.state.busy
                  }, "保存为子方案"))));

        const menuDrawer = (this.state.menuOpen || this.state.removing) && h("div", { className: "mwi-virtual-drawer" },
          h("div", { className: "mwi-virtual-meta-row" },
            h("span", { className: "mwi-virtual-meta", title: new Date(entry.checked).toLocaleString() },
              "保存于 " + formatTime(entry.checked))),
          !this.state.removing
            ? h("div", { className: "mwi-virtual-actions" },
                scene && btn("分享", () => this.setState({
                  expanded: true, menuOpen: false, adoptOpen: false, shareText: app.VirtualDraft.share(scene), notice: ""
                })),
                board && scene && btn("另存为本地副本", () => this.run(async () => {
                  const copyName = (scene.native ? scene.snapshot.raw.name : scene.name).slice(0, 60);
                  await app.Virtual.save(owner, copyName, scene.snapshot);
                  await reload();
                  if (this.alive) {
                    this.setState({ menuOpen: false });
                    this.flashNotice("已存为本地副本");
                  }
                })),
                btn("移除", () => this.setState({ removing: true }), "mwi-overview-danger-ghost"))
            : h("div", { className: "mwi-virtual-confirm" },
                h("span", null, board ? "移除这份本地快照？" : "移除这份虚拟配装？"),
                h("div", { className: "mwi-virtual-actions" },
                  btn("保留", () => this.setState({ removing: false })),
                  btn("确认移除", () => this.run(async () => {
                    const removed = await app.Virtual.remove(owner, entry);
                    if (removed) this.props.onRemoved?.(removed, title);
                    await reload();
                  }), "mwi-overview-danger"))));

        const shareDrawer = this.state.shareText && h("div", { className: "mwi-virtual-drawer mwi-virtual-share" },
          h("div", { className: "mwi-virtual-drawer-head" },
            h("span", { className: "mwi-virtual-drawer-title" }, "分享虚拟配装"),
            h("button", {
              type: "button", className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn",
              "aria-label": "关闭分享", title: "关闭", onClick: () => this.setState({ shareText: "" })
            }, "×")),
          h("textarea", {
            readOnly: true, rows: 3, value: this.state.shareText,
            "aria-label": "虚拟配装分享内容", onFocus: e => e.target.select()
          }),
          h("div", { className: "mwi-virtual-actions" },
            btn("下载 JSON", () => downloadShare(scene), "mwi-overview-ghost-btn"),
            btn(this.state.copied ? "已复制" : "复制内容", () => this.run(async () => {
              try {
                await navigator.clipboard.writeText(this.state.shareText);
                if (this.alive) {
                  clearTimeout(this.copyTimer);
                  this.setState({ copied: true });
                  this.copyTimer = setTimeout(() => { if (this.alive) this.setState({ copied: false }); }, 1800);
                }
              } catch (_) { throw Error("无法复制，请选中上方内容手动复制，或下载文件。"); }
            }), "mwi-overview-primary mwi-overview-copy-btn" + (this.state.copied ? " is-copied" : ""))));

        const sceneSwitcher = scenes.length > 1 && (scenes.length <= 5
          ? h("div", { className: "mwi-virtual-pills", role: "group", "aria-label": "切换配装内容" },
              scenes.map(row => h("button", {
                key: row.id,
                type: "button",
                className: "mwi-virtual-pill" + (row.id === scene.id ? " is-active" : ""),
                "aria-pressed": row.id === scene.id,
                title: row.name,
                onClick: () => this.setState({ selected: row.id, target: "", title: "", notice: "", shareText: "" })
              }, chipLabel(row))))
          : h("div", { className: "mwi-virtual-select-row" },
              h("select", {
                "aria-label": "切换配装内容",
                value: scene.id,
                onChange: e => this.setState({ selected: e.target.value, target: "", title: "", notice: "", shareText: "" })
              }, scenes.map(row => h("option", { key: row.id, value: row.id }, row.name)))));

        return h("article", {
          className: "mwi-virtual-card mwi-overview-card" +
            ((this.state.adoptOpen || this.state.menuOpen || this.state.shareText) ? " mwi-overview-card-active" : "") +
            (!this.state.expanded ? " mwi-overview-card-collapsed" : ""),
          onKeyDown: e => {
            if (e.key !== "Escape") return;
            if (this.state.removing) { e.stopPropagation(); this.setState({ removing: false }); }
            else if (this.state.adoptOpen || this.state.menuOpen || this.state.shareText) {
              e.stopPropagation();
              this.setState({ adoptOpen: false, menuOpen: false, shareText: "", notice: "" });
            }
          }
        },
          h("header", { className: "mwi-overview-card-head" },
            h("h3", null,
              h("button", {
                type: "button",
                className: "mwi-overview-fold",
                "aria-expanded": this.state.expanded,
                onClick: () => this.setState({ expanded: !this.state.expanded })
              },
                h("svg", {
                  className: "mwi-overview-chevron" + (this.state.expanded ? " is-open" : ""),
                  width: 12, height: 12, viewBox: "0 0 16 16",
                  fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round",
                  "aria-hidden": true
                }, h("path", { d: "M6 4l4 4-4 4" })),
                nativeIcons?.[scene?.snapshot.raw.actionTypeHrid || ""],
                h("span", { className: "mwi-overview-name" }, title),
                board && h("span", { className: "mwi-virtual-tag" }, "本地快照"))),
            h("div", { className: "mwi-overview-card-actions" },
              scene && !board && btn("编辑", () => this.props.onEdit(entry, scene), "mwi-overview-scenes-btn"),
              scene && h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-scenes-btn" + (this.state.adoptOpen ? " mwi-overview-scenes-active" : ""),
                "aria-expanded": this.state.adoptOpen,
                onClick: () => this.setState({
                  expanded: true, adoptOpen: !this.state.adoptOpen, menuOpen: false, shareText: "", removing: false, notice: ""
                })
              }, "存为子方案"),
              h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn" + (this.state.menuOpen ? " mwi-overview-scenes-active" : ""),
                "aria-label": "更多操作",
                title: "更多操作",
                "aria-expanded": this.state.menuOpen,
                onClick: () => this.setState({
                  expanded: true, menuOpen: !this.state.menuOpen, adoptOpen: false, shareText: "", removing: false
                })
              }, "⋯"))),
          this.state.expanded && h("div", { className: "mwi-virtual-body" },
            sceneSwitcher,
            adoptDrawer,
            menuDrawer,
            shareDrawer,
            this.state.notice && h("p", {
              role: "status",
              className: "mwi-virtual-notice" + (this.state.noticeError ? " mwi-virtual-warning" : "")
            }, this.state.notice),
            scene
              ? h(Snapshot, { snapshot: scene.snapshot, nativeProps, getCatalog: this.props.getCatalog })
              : h("p", { className: "mwi-virtual-empty" }, "这份快照没有保存配装内容。")));
      }
    }

    class Snapshot extends React.Component {
      render() {
        const { snapshot, nativeProps, getCatalog } = this.props, raw = snapshot.raw;
        const activeFlags = [
          ["默认", Boolean(raw.isDefault)],
          ["缺失不提醒", Boolean(raw.suppressValidation)],
          ["最高强化", !raw.useExactEnhancement]
        ].filter(([, on]) => on);
        return h("div", null,
          activeFlags.length > 0 && h("div", { className: "mwi-virtual-options", "aria-label": "配装选项（只读）" },
            activeFlags.map(([label]) => h("span", {
              key: label,
              className: "mwi-virtual-flag is-on",
              "aria-label": `${label}：已启用`
            }, "✓ " + label))),
          NativePreview ? h(NativePreview, { snapshot, nativeProps, getCatalog }) : h("p", { className: "mwi-virtual-empty" }, "图标预览暂不可用，请刷新游戏后重试。"));
      }
    }

    return class VirtualPanel extends React.Component {
      state = {
        entries: [], notice: "", noticeError: false, exported: false, busy: false, loading: true,
        editor: null, importOpen: false, importText: "",
        draft: null, undo: null
      };
      componentDidMount() {
        this.alive = true;
        const draft = app.VirtualDraft?.readDraft?.(this.props.owner) || null;
        if (draft) this.setState({ draft });
        this.unwatch = app.Virtual.watch(scope => {
          if (scope === location.origin + "|" + this.props.owner) this.reload().catch(error => this.fail(error));
        });
        this.reload().catch(error => this.fail(error));
      }
      componentWillUnmount() {
        this.alive = false;
        this.unwatch?.();
        clearTimeout(this.exportTimer);
        clearTimeout(this.noticeTimer);
        app.VirtualTooltip?.hide?.();
      }
      flashNotice(notice, noticeError = false) {
        clearTimeout(this.noticeTimer);
        if (!this.alive) return;
        this.setState({ notice, noticeError });
        if (notice && !noticeError) {
          this.noticeTimer = setTimeout(() => {
            if (this.alive && this.state.notice === notice) this.setState({ notice: "" });
          }, 3000);
        }
      }
      fail(error) { if (this.alive) this.setState({ notice: error.message, noticeError: true, loading: false }); }
      reload = () => {
        if (this.reloadPromise) {
          if (this.reloadStarted) this.reloadAgain = true;
          return this.reloadPromise;
        }
        this.reloadStarted = false;
        this.reloadAgain = false;
        this.reloadPromise = Promise.resolve().then(async () => {
          try {
            do {
              this.reloadStarted = true;
              this.reloadAgain = false;
              const entries = await app.Virtual.list(this.props.owner);
              if (!this.alive) return;
              const signature = JSON.stringify(entries);
              if (signature !== this.signature) {
                this.signature = signature;
                this.setState({ entries, loading: false });
              } else if (this.state.loading) {
                this.setState({ loading: false });
              }
            } while (this.reloadAgain && this.alive);
          } finally {
            this.reloadPromise = null;
            this.reloadStarted = false;
            this.reloadAgain = false;
          }
        });
        return this.reloadPromise;
      };
      edit = (entry = null, scene = null, draft = null) => {
        if (this.state.editor) {
          this.setState({ notice: "请先保存或取消当前编辑。", noticeError: true });
          this.editorTop?.scrollIntoView({ block: "nearest" });
          return;
        }
        try {
          this.setState({
            editor: { entry, scene, draft, catalog: this.props.getCatalog() },
            notice: "", noticeError: false, importOpen: false
          });
        } catch (error) { this.fail(error); }
      };
      resumeDraft = () => {
        const draft = this.state.draft;
        if (!draft) return;
        const matched = draft.entryKey && this.state.entries.find(row =>
          !row.board && row.key === draft.entryKey && row.token === draft.entryToken);
        this.edit(matched || null, matched?.scenes?.[0] || null, draft);
      };
      discardDraft = () => {
        app.VirtualDraft?.clearDraft?.(this.props.owner);
        this.setState({ draft: null });
      };
      persistDraft = payload => {
        const editor = this.state.editor;
        app.VirtualDraft?.saveDraft?.(this.props.owner, {
          ...payload,
          entryKey: editor?.entry?.key || editor?.draft?.entryKey || null,
          entryToken: editor?.entry?.token || editor?.draft?.entryToken || null
        });
      };
      cancelEditor = () => {
        app.VirtualDraft?.clearDraft?.(this.props.owner);
        this.setState({ editor: null, draft: null });
      };
      saveDraft = async (title, snapshot, asNew = false, expected = null) => {
        const { owner } = this.props, editor = this.state.editor;
        if (app.Adapter.characterContext()?.character !== owner) throw Error("角色已变化，请重新打开配装总览。");
        if (editor.entry && !asNew) await app.Virtual.update(owner, editor.entry, title, snapshot);
        else await app.Virtual.save(owner, title, snapshot, expected);
        app.VirtualDraft?.clearDraft?.(owner);
        if (this.alive) this.setState({ editor: null, draft: null, notice: "", noticeError: false });
        await this.reload();
      };
      handleRemoved = (entry, title) => {
        if (this.alive) this.setState({ undo: { entry, title }, notice: "", noticeError: false });
      };
      restoreRemoved = async () => {
        const undo = this.state.undo;
        if (!undo || this.state.busy) return;
        this.setState({ busy: true, notice: "", noticeError: false });
        try {
          await app.Virtual.restore(this.props.owner, undo.entry);
          await this.reload();
          if (this.alive) this.setState({ undo: null, notice: "" });
        } catch (error) { this.fail(error); }
        finally { if (this.alive) this.setState({ busy: false }); }
      };
      exportAll = () => {
        try {
          const text = app.Virtual.exportBackup(this.state.entries);
          const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
          const link = document.createElement("a");
          link.href = url;
          link.download = `虚拟配装备份-${new Date().toISOString().slice(0, 10)}.json`;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          clearTimeout(this.exportTimer);
          this.setState({ exported: true });
          this.exportTimer = setTimeout(() => { if (this.alive) this.setState({ exported: false }); }, 1800);
        } catch (error) { this.fail(error); }
      };
      importShare = async event => {
        event.preventDefault();
        if (this.state.busy) return;
        this.setState({ busy: true, notice: "", noticeError: false });
        const key = this.props.owner + "|" + this.state.importText;
        const expected = this.state.importOverwrite?.key === key ? this.state.importOverwrite.existing : null;
        try {
          if (app.Adapter.characterContext()?.character !== this.props.owner) throw Error("角色已变化，请重新打开配装总览。");
          const text = this.state.importText;
          let parsedJson = null;
          try { parsedJson = JSON.parse(text); } catch (_) { /* Validated below. */ }
          if (parsedJson?.format === "mwi-layu-loadout-scenes")
            throw Error("这是子方案备份，请在对应配装卡片的「子方案 → ⋯ → 导入备份」中导入。");
          if (parsedJson?.format === "mwi-vue-solo")
            throw Error("这是战斗模拟器配装，请在战斗配装卡片的「子方案 → 导入」中导入。");
          if (parsedJson?.format === "mwi-virtual-loadouts-backup") {
            const { added, skipped, overwritten = 0 } = await app.Virtual.importBackup(this.props.owner, text, Array.isArray(expected) ? expected : []);
            await this.reload();
            if (this.alive) {
              this.setState({ importOpen: false, importText: "", importOverwrite: null });
              this.flashNotice(added || overwritten ? `已新增 ${added} 项，覆盖 ${overwritten} 项${skipped ? `（跳过 ${skipped} 项重复）` : ""}` : "内容均已存在，未重复导入");
            }
          } else {
            const scene = app.VirtualDraft.parse(text);
            await app.Virtual.save(this.props.owner, scene.name, scene.snapshot, expected, { fromShare: true });
            await this.reload();
            if (this.alive) this.setState({ importOpen: false, importText: "", importOverwrite: null, notice: "", noticeError: false });
          }
        } catch (error) {
          if (error.code === "NAME_EXISTS" && this.alive) {
            const entries = Array.isArray(error.existing) ? error.existing : [error.existing];
            this.setState({ importOverwrite: { key, existing: error.existing }, noticeError: false,
              notice: "再次点击将覆盖：" + entries.map(row => `“${row.scenes[0].name}”`).join("、") });
          } else { if (this.alive) this.setState({ importOverwrite: null }); this.fail(error); }
        }
        finally { if (this.alive) this.setState({ busy: false }); }
      };
      handleImportFile = async event => {
        const input = event.target, file = input.files?.[0];
        if (!file) return;
        this.setState({ busy: true, notice: "", noticeError: false, importOverwrite: null });
        try {
          if (file.size > 5000000) throw Error("文件超过 5 MB 大小限制。");
          const text = await file.text();
          if (this.alive) this.setState({ importText: text, importOverwrite: null });
        } catch (error) { this.fail(error); }
        finally { input.value = ""; if (this.alive) this.setState({ busy: false }); }
      };
      render() {
        const { entries, loading, importOpen, editor, draft, undo, notice, noticeError, busy } = this.state;
        return h("section", { id: "mwi-virtual-section", className: "mwi-virtual-panel", "aria-label": "虚拟配装" },
          h("div", { className: "mwi-virtual-head" },
            h("div", { className: "mwi-virtual-head-left" },
              h("h2", null, "虚拟配装"),
              entries.length > 0 && h("span", { className: "mwi-overview-scene-count" }, String(entries.length)),
              !loading && !entries.length && !importOpen && !editor && !draft && !undo &&
                h("span", { className: "mwi-virtual-empty-inline" }, "暂无虚拟配装")),
            h("div", { className: "mwi-virtual-actions" },
              h("button", {
                type: "button",
                className: "mwi-overview-button" + (editor ? " mwi-overview-scenes-active" : ""),
                disabled: Boolean(editor),
                onClick: () => this.edit()
              }, "+ 新建"),
              h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-ghost-btn" + (importOpen ? " mwi-overview-scenes-active" : ""),
                "aria-expanded": importOpen,
                disabled: Boolean(editor),
                onClick: () => this.setState({ importOpen: !importOpen, notice: "", importOverwrite: null })
              }, "导入分享"),
              entries.length > 0 && h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-ghost-btn mwi-overview-copy-btn" + (this.state.exported ? " is-copied" : ""),
                disabled: busy,
                title: "导出全部虚拟配装备份",
                onClick: this.exportAll
              }, this.state.exported ? "已导出" : "导出备份"))),

          !editor && draft && h("div", { className: "mwi-virtual-banner", role: "status" },
            h("span", null, `有未保存草稿「${draft.title || "未命名"}」`),
            h("div", { className: "mwi-virtual-actions" },
              h("button", { type: "button", className: "mwi-overview-button mwi-overview-primary", onClick: this.resumeDraft }, "继续编辑"),
              h("button", { type: "button", className: "mwi-overview-button mwi-overview-ghost-btn", onClick: this.discardDraft }, "丢弃"))),

          undo && h("div", { className: "mwi-virtual-banner", role: "status" },
            h("span", null, `已移除“${undo.title}”`),
            h("div", { className: "mwi-virtual-actions" },
              h("button", { type: "button", className: "mwi-overview-button mwi-overview-primary", disabled: busy, onClick: this.restoreRemoved }, "撤销"),
              h("button", { type: "button", className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn", "aria-label": "关闭提示", onClick: () => this.setState({ undo: null }) }, "×"))),

          editor && h("div", { ref: node => { this.editorTop = node; } }, h(VirtualEditor, {
            scene: editor.scene, draft: editor.draft, catalog: editor.catalog, nativeProps: this.props.nativeProps,
            onDraftChange: this.persistDraft,
            onSave: this.saveDraft, onCancel: this.cancelEditor
          })),

          importOpen && h("form", {
            className: "mwi-virtual-bar mwi-virtual-share",
            onSubmit: this.importShare,
            onKeyDown: e => { if (e.key === "Escape") { e.stopPropagation(); this.setState({ importOpen: false, notice: "" }); } }
          },
            h("div", { className: "mwi-virtual-drawer-head" },
              h("span", { className: "mwi-virtual-drawer-title" }, "导入虚拟配装（分享 / 备份）"),
              h("button", {
                type: "button", className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn",
                "aria-label": "关闭导入", title: "关闭", disabled: busy,
                onClick: () => this.setState({ importOpen: false, notice: "" })
              }, "×")),
            h("textarea", {
              required: true, maxLength: 5000000, rows: 4, value: this.state.importText,
              "aria-label": "虚拟配装分享内容", placeholder: "粘贴单条虚拟配装分享或虚拟配装备份 JSON，或选择文件", disabled: busy,
              onChange: e => this.setState({ importText: e.target.value, importOverwrite: null, notice: "" })
            }),
            h("input", {
              type: "file", accept: ".json,.txt,application/json", hidden: true,
              "aria-label": "选择虚拟配装分享文件",
              ref: node => { this.importFileInput = node; },
              onChange: this.handleImportFile
            }),
            h("div", { className: "mwi-virtual-split-actions" },
              h("button", {
                type: "button", className: "mwi-overview-button mwi-overview-ghost-btn", disabled: busy,
                onClick: () => this.importFileInput?.click()
              }, "选择文件"),
              h("div", { className: "mwi-virtual-actions" },
                h("button", {
                  type: "button", className: "mwi-overview-button mwi-overview-ghost-btn", disabled: busy,
                  onClick: () => this.setState({ importOpen: false, notice: "" })
                }, "取消"),
                h("button", {
                  type: "submit", className: "mwi-overview-button mwi-overview-primary", disabled: busy, style: { minWidth: "9em" }
                }, this.state.importOverwrite ? "再次点击覆盖" : "导入为新配装")))),

          notice && h("p", {
            role: "status",
            className: "mwi-virtual-notice mwi-virtual-panel-notice" + (noticeError ? " mwi-virtual-warning" : "")
          }, notice),
          loading && h("p", { className: "mwi-virtual-empty" }, "读取中…"),
          entries.length > 0 && h("div", { className: "mwi-virtual-grid" }, entries.map(entry =>
            h(Entry, {
              key: entry.token,
              entry,
              owner: this.props.owner,
              nativeProps: this.props.nativeProps,
              nativeIcons: this.props.nativeIcons,
              getCatalog: this.props.getCatalog,
              onEdit: this.edit,
              onRemoved: this.handleRemoved,
              reload: this.reload
            }))));
      }
    };
  };
})(globalThis);

// ---- overview.js ----
(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  const css = "/* Overview & Virtual Loadouts — Minimalist Dark Surface System\n   Principles: tonal elevation over heavy borders, ghost-first utilities,\n   single-hue functional accents, crisp tabular numerals. */\n\n.mwi-overview-toolbar,\n[data-mwi-loadout-overview],\n.mwi-lab-import-panel,\n.mwi-lab-import-toast,\n.mwi-virtual-panel {\n  --mwi-inset: #131620;\n  --mwi-drawer: #151824;\n  --mwi-surface: #1b1e2b;\n  --mwi-surface-head: rgba(255, 255, 255, 0.025);\n  --mwi-hover: rgba(255, 255, 255, 0.07);\n  --mwi-active-pill: rgba(255, 255, 255, 0.11);\n  --mwi-line: rgba(255, 255, 255, 0.075);\n  --mwi-line-soft: rgba(255, 255, 255, 0.05);\n  --mwi-line-strong: rgba(255, 255, 255, 0.14);\n  --mwi-text: #eef0f8;\n  --mwi-text-muted: #969db8;\n  --mwi-text-faint: #6c7391;\n  --mwi-accent: #4c63c4;\n  --mwi-accent-hover: #5a72d4;\n  --mwi-accent-line: rgba(132, 154, 248, 0.55);\n  --mwi-ok: #6ad89a;\n  --mwi-warn: #f2c46d;\n  --mwi-warn-bg: rgba(242, 196, 109, 0.11);\n  --mwi-warn-line: rgba(242, 196, 109, 0.34);\n  --mwi-danger: #ec868e;\n  --mwi-danger-bg: rgba(236, 134, 142, 0.14);\n  --mwi-danger-line: rgba(236, 134, 142, 0.48);\n  --mwi-ease: cubic-bezier(0.16, 1, 0.3, 1);\n}\n\n.mwi-overview-toolbar [hidden],\n.mwi-overview-card [hidden],\n.mwi-virtual-panel [hidden] {\n  display: none !important;\n}\n\n/* Overview Toolbar */\n.mwi-overview-toolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .45rem .65rem;\n  margin-block: .2rem .75rem;\n  text-align: start;\n}\n.mwi-overview-segmented {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  padding: 2px;\n  background: var(--mwi-inset);\n  border: 1px solid var(--mwi-line);\n  border-radius: 7px;\n}\n.mwi-overview-seg-btn {\n  color: var(--mwi-text-muted);\n  background: transparent;\n  border: 0;\n  border-radius: 5px;\n  font: inherit;\n  font-size: .82rem;\n  font-weight: 500;\n  padding: .26rem .65rem;\n  min-height: 1.8rem;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color .14s var(--mwi-ease), color .14s ease;\n}\n.mwi-overview-seg-btn:hover { color: var(--mwi-text); background: var(--mwi-hover); }\n.mwi-overview-seg-btn.is-active {\n  background: var(--mwi-active-pill);\n  color: #ffffff;\n}\n\n.mwi-overview-filter {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .4rem;\n  min-width: 0;\n}\n.mwi-overview-search {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  min-width: 0;\n  color: var(--mwi-text-faint);\n}\n.mwi-overview-search-icon {\n  position: absolute;\n  inset-inline-start: .5rem;\n  width: 13px;\n  height: 13px;\n  fill: none;\n  stroke: currentColor;\n  stroke-width: 1.6;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  pointer-events: none;\n  transition: color .14s ease;\n}\n.mwi-overview-search:focus-within { color: var(--mwi-text-muted); }\n.mwi-overview-search-input {\n  width: 8.75rem;\n  max-width: 100%;\n  min-height: 1.9rem;\n  padding: .22rem 1.55rem .22rem 1.7rem;\n  background: var(--mwi-inset);\n  color: var(--mwi-text);\n  border: 1px solid var(--mwi-line);\n  border-radius: 7px;\n  font: inherit;\n  font-size: .82rem;\n  transition: width .16s var(--mwi-ease), border-color .14s ease, background-color .14s ease;\n}\n.mwi-overview-search-input::-webkit-search-cancel-button { display: none; }\n.mwi-overview-search-input::placeholder { color: var(--mwi-text-faint); }\n.mwi-overview-search-input:hover { border-color: var(--mwi-line-strong); }\n.mwi-overview-search-input:focus,\n.mwi-overview-search.has-value .mwi-overview-search-input {\n  width: 10.5rem;\n  border-color: var(--mwi-line-strong);\n}\n.mwi-overview-search-clear {\n  position: absolute;\n  inset-inline-end: 3px;\n  width: 1.35rem;\n  height: 1.35rem;\n  padding: 0;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--mwi-text-muted);\n  font: inherit;\n  line-height: 1;\n  cursor: pointer;\n  transition: background-color .12s ease, color .12s ease;\n}\n.mwi-overview-search-clear:hover { background: var(--mwi-hover); color: #ffffff; }\n\n.mwi-overview-filter-tabs {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n}\n.mwi-overview-filter-tab {\n  color: var(--mwi-text-muted);\n  background: transparent;\n  border: 0;\n  border-radius: 6px;\n  font: inherit;\n  font-size: .82rem;\n  font-weight: 500;\n  padding: .28rem .58rem;\n  min-height: 1.85rem;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color .14s var(--mwi-ease), color .14s ease;\n}\n.mwi-overview-filter-tab:hover { color: var(--mwi-text); background: var(--mwi-hover); }\n.mwi-overview-filter-tab.is-active {\n  background: var(--mwi-active-pill);\n  color: #ffffff;\n}\n\n.mwi-overview-toolbar-right {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .25rem;\n  margin-inline-start: auto;\n}\n.mwi-overview-toolbar-note {\n  flex: 0 0 100%;\n  font-size: .82rem;\n  color: var(--mwi-warn);\n}\n\n/* One-Click Labyrinth Batch Import Panel */\n.mwi-lab-import-panel {\n  margin-block: 0 .75rem;\n  padding: .65rem .75rem;\n  border: 1px solid var(--mwi-line-strong);\n  border-radius: 9px;\n  background: var(--mwi-drawer);\n  color: var(--mwi-text);\n  text-align: start;\n}\n.mwi-lab-import-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: .5rem;\n  margin-block-end: .5rem;\n}\n.mwi-lab-import-title {\n  font-size: .9rem;\n  font-weight: 600;\n  color: var(--mwi-text);\n}\n.mwi-lab-import-head-actions {\n  display: flex;\n  align-items: center;\n  gap: .25rem;\n}\n.mwi-lab-import-hint {\n  margin: 0 0 .45rem;\n  font-size: .8rem;\n  color: var(--mwi-text-muted);\n}\n.mwi-lab-import-input-box {\n  display: grid;\n  gap: .45rem;\n}\n.mwi-lab-import-textarea {\n  width: 100%;\n  box-sizing: border-box;\n  min-height: 4.5rem;\n  padding: .45rem .55rem;\n  background: var(--mwi-inset);\n  color: var(--mwi-text);\n  border: 1px solid var(--mwi-line);\n  border-radius: 7px;\n  font: inherit;\n  font-size: .8rem;\n  resize: vertical;\n}\n.mwi-lab-import-textarea:focus {\n  outline: 2px solid #9ecfff;\n  outline-offset: 1px;\n}\n.mwi-lab-import-actions,\n.mwi-lab-import-footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .45rem;\n}\n.mwi-lab-import-actions-right {\n  display: flex;\n  align-items: center;\n  gap: .35rem;\n  margin-inline-start: auto;\n}\n.mwi-lab-import-file-btn {\n  cursor: pointer;\n}\n.mwi-lab-import-list {\n  list-style: none;\n  margin: 0 0 .55rem;\n  padding: 0;\n  display: grid;\n  gap: .3rem;\n  max-height: 20rem;\n  overflow-y: auto;\n}\n.mwi-lab-import-row {\n  display: grid;\n  grid-template-columns: auto minmax(7.5rem, 1fr) minmax(8.5rem, 13rem) auto;\n  align-items: center;\n  gap: .45rem;\n  padding: .35rem .45rem;\n  background: var(--mwi-surface);\n  border: 1px solid var(--mwi-line-soft);\n  border-radius: 7px;\n  font-size: .82rem;\n}\n.mwi-lab-import-row.is-unchecked {\n  opacity: .62;\n}\n.mwi-lab-import-check {\n  width: 15px;\n  height: 15px;\n  margin: 0;\n  accent-color: var(--mwi-accent);\n  cursor: pointer;\n}\n.mwi-lab-import-name-col {\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: .08rem;\n}\n.mwi-lab-import-name {\n  font-weight: 500;\n  color: var(--mwi-text);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.mwi-lab-import-monsters {\n  font-size: .74rem;\n  color: var(--mwi-text-muted);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n.mwi-lab-import-select {\n  width: 100%;\n  min-width: 0;\n  min-height: 1.75rem;\n  padding: .16rem .4rem;\n  background: var(--mwi-inset);\n  color: var(--mwi-text);\n  border: 1px solid var(--mwi-line);\n  border-radius: 6px;\n  font: inherit;\n  font-size: .8rem;\n}\n.mwi-lab-import-select:focus-visible {\n  outline: 2px solid #9ecfff;\n  outline-offset: 1px;\n}\n.mwi-lab-import-status {\n  padding: .12rem .45rem;\n  border-radius: 999px;\n  font-size: .74rem;\n  font-weight: 600;\n  white-space: nowrap;\n  font-variant-numeric: tabular-nums;\n}\n.mwi-lab-import-status.is-replace {\n  background: rgba(76, 99, 196, 0.24);\n  color: #b7c7ff;\n  border: 1px solid rgba(132, 154, 248, 0.42);\n}\n.mwi-lab-import-status.is-create {\n  background: rgba(106, 216, 154, 0.16);\n  color: var(--mwi-ok);\n  border: 1px solid rgba(106, 216, 154, 0.36);\n}\n.mwi-lab-import-status.is-unchanged {\n  background: rgba(255, 255, 255, 0.06);\n  color: var(--mwi-text-muted);\n  border: 1px solid var(--mwi-line);\n}\n.mwi-lab-import-status.is-warn {\n  background: var(--mwi-warn-bg);\n  color: var(--mwi-warn);\n  border: 1px solid var(--mwi-warn-line);\n}\n.mwi-lab-import-status.is-danger {\n  background: var(--mwi-danger-bg);\n  color: var(--mwi-danger);\n  border: 1px solid var(--mwi-danger-line);\n}\n.mwi-lab-import-summary {\n  font-size: .8rem;\n  color: var(--mwi-text-muted);\n}\n.mwi-lab-import-summary.is-danger {\n  color: var(--mwi-danger);\n}\n.mwi-lab-import-error {\n  margin: .45rem 0 0;\n  padding: .38rem .55rem;\n  border-radius: 6px;\n  background: var(--mwi-danger-bg);\n  border: 1px solid var(--mwi-danger-line);\n  color: var(--mwi-danger);\n  font-size: .8rem;\n}\n.mwi-lab-import-toast {\n  margin: 0 0 .65rem;\n  padding: .42rem .65rem;\n  border-radius: 7px;\n  background: rgba(106, 216, 154, 0.12);\n  border: 1px solid rgba(106, 216, 154, 0.35);\n  color: var(--mwi-ok);\n  font-size: .82rem;\n  text-align: start;\n}\n@media (max-width: 640px) {\n  .mwi-lab-import-row {\n    grid-template-columns: auto 1fr auto;\n  }\n  .mwi-lab-import-select {\n    grid-column: 2 / 4;\n  }\n}\n.mwi-overview-empty-filter {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .5rem;\n  padding: .7rem .85rem;\n  background: var(--mwi-drawer);\n  border: 1px solid var(--mwi-line);\n  border-radius: 8px;\n  color: var(--mwi-text-muted);\n  font-size: .84rem;\n}\n\n.mwi-overview-seg-btn:focus-visible,\n.mwi-overview-filter-tab:focus-visible,\n.mwi-overview-search-input:focus-visible,\n.mwi-overview-button:focus-visible,\n.mwi-overview-fold:focus-visible,\n.mwi-virtual-pill:focus-visible {\n  outline: 2px solid #9ecfff;\n  outline-offset: 2px;\n}\n\n/* Overview Grid & Cards */\n[data-mwi-loadout-overview] {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(min(100%, 18.5rem), 1fr));\n  align-items: start;\n  gap: .75rem;\n  text-align: start;\n}\n.mwi-overview-card {\n  container-type: inline-size;\n  min-width: 0;\n  border: 1px solid var(--mwi-line);\n  border-radius: var(--radius-sm, 9px);\n  background: var(--mwi-surface);\n  color: var(--mwi-text);\n  transition: border-color .16s var(--mwi-ease), box-shadow .18s var(--mwi-ease);\n}\n.mwi-overview-card:hover {\n  border-color: var(--mwi-line-strong);\n}\n.mwi-overview-card-active {\n  border-color: var(--mwi-accent-line);\n  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.24);\n}\n.mwi-overview-card-active:hover {\n  border-color: rgba(142, 164, 255, 0.72);\n}\n.mwi-overview-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .25rem .35rem;\n  min-height: 2.45rem;\n  padding: .25rem .5rem;\n  background: var(--mwi-surface-head);\n  border-block-end: 1px solid var(--mwi-line-soft);\n  border-start-start-radius: inherit;\n  border-start-end-radius: inherit;\n}\n.mwi-overview-card-collapsed .mwi-overview-card-head {\n  border-block-end: 0;\n  border-radius: inherit;\n}\n.mwi-overview-card-head h3 {\n  display: flex;\n  align-items: center;\n  flex: 1 1 6.5rem;\n  min-width: 0;\n  margin: 0;\n  font-size: .92rem;\n  font-weight: 600;\n  letter-spacing: -0.005em;\n}\n.mwi-overview-fold {\n  display: flex;\n  align-items: center;\n  gap: .32rem;\n  flex: 1 1 auto;\n  min-width: 0;\n  min-height: 1.95rem;\n  padding: .15rem .28rem;\n  margin: 0;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: start;\n  cursor: pointer;\n  transition: background-color .14s var(--mwi-ease);\n}\n.mwi-overview-fold:hover { background: var(--mwi-hover); }\n.mwi-overview-chevron {\n  flex: 0 0 auto;\n  width: 12px;\n  height: 12px;\n  fill: none;\n  stroke: var(--mwi-text-faint);\n  stroke-width: 1.9;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n  transition: transform .15s var(--mwi-ease), stroke .14s ease;\n}\n.mwi-overview-chevron.is-open { transform: rotate(90deg); }\n.mwi-overview-fold:hover .mwi-overview-chevron { stroke: var(--mwi-text-muted); }\n.mwi-overview-name {\n  min-width: 0;\n  overflow-wrap: anywhere;\n  line-height: 1.3;\n}\n.mwi-overview-card-actions {\n  display: flex;\n  align-items: center;\n  gap: .15rem;\n  flex: 0 0 auto;\n  margin-inline-start: auto;\n}\n\n/* Buttons — Strict Hierarchy (Primary / Secondary / Ghost) */\n.mwi-overview-button {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: .3rem;\n  color: var(--mwi-text);\n  background: rgba(255, 255, 255, 0.055);\n  border: 1px solid var(--mwi-line);\n  border-radius: 6px;\n  font: inherit;\n  font-size: .81rem;\n  font-weight: 500;\n  padding: .24rem .55rem;\n  min-height: 1.85rem;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color .14s var(--mwi-ease), border-color .14s var(--mwi-ease), color .14s ease;\n}\n.mwi-overview-button:hover:not(:disabled) {\n  background: var(--mwi-active-pill);\n  border-color: var(--mwi-line-strong);\n  color: #ffffff;\n}\n.mwi-overview-button:disabled { opacity: .45; cursor: not-allowed; }\n\n.mwi-overview-ghost-btn {\n  background: transparent;\n  border-color: transparent;\n  color: var(--mwi-text-muted);\n}\n.mwi-overview-ghost-btn:hover:not(:disabled) {\n  background: var(--mwi-hover);\n  border-color: transparent;\n  color: var(--mwi-text);\n}\n\n.mwi-overview-primary {\n  background: var(--mwi-accent);\n  border-color: rgba(142, 164, 255, 0.42);\n  color: #ffffff;\n}\n.mwi-overview-primary:hover:not(:disabled) {\n  background: var(--mwi-accent-hover);\n  border-color: rgba(158, 178, 255, 0.65);\n}\n.mwi-overview-copy-btn { min-width: 5.2em; }\n.mwi-overview-copy-btn.is-copied,\n.mwi-overview-copy-btn.is-copied:hover:not(:disabled) {\n  color: var(--mwi-ok);\n}\n.mwi-overview-primary.is-copied,\n.mwi-overview-primary.is-copied:hover:not(:disabled) {\n  background: rgba(106, 216, 154, 0.22);\n  border-color: rgba(106, 216, 154, 0.55);\n  color: #d8fbe6;\n}\n\n.mwi-overview-danger {\n  background: var(--mwi-danger-bg);\n  border-color: var(--mwi-danger-line);\n  color: var(--mwi-danger);\n}\n.mwi-overview-danger:hover:not(:disabled) {\n  background: rgba(236, 134, 142, 0.24);\n  border-color: rgba(236, 134, 142, 0.72);\n}\n.mwi-overview-danger-ghost {\n  background: transparent;\n  border-color: transparent;\n  color: var(--mwi-danger);\n}\n.mwi-overview-danger-ghost:hover:not(:disabled) {\n  background: var(--mwi-danger-bg);\n  border-color: transparent;\n}\n.mwi-overview-icon-btn { min-width: 1.85rem; padding-inline: .32rem; }\n\n.mwi-overview-scenes-btn {\n  background: transparent;\n  border-color: transparent;\n  color: var(--mwi-text-muted);\n  padding: .2rem .48rem;\n}\n.mwi-overview-scenes-btn:hover:not(:disabled) {\n  background: var(--mwi-hover);\n  border-color: transparent;\n  color: var(--mwi-text);\n}\n.mwi-overview-scenes-active,\n.mwi-overview-scenes-active:hover:not(:disabled) {\n  background: var(--mwi-accent);\n  border-color: rgba(142, 164, 255, 0.42);\n  color: #ffffff;\n}\n.mwi-overview-scene-count {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 1.1rem;\n  height: 1.1rem;\n  padding: 0 .28rem;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.09);\n  color: var(--mwi-text);\n  font-size: .72rem;\n  font-variant-numeric: tabular-nums;\n  line-height: 1;\n}\n.mwi-overview-scenes-active .mwi-overview-scene-count {\n  background: rgba(255, 255, 255, 0.22);\n  color: #ffffff;\n}\n\n/* Card Options & Native Slot Grid */\n.mwi-overview-options {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .1rem .6rem;\n  padding: .12rem .625rem;\n  border-block-end: 1px solid var(--mwi-line-soft);\n  background: transparent;\n}\n.mwi-overview-options [class*=\"MuiFormControlLabel-root\"] { margin: 0; min-height: 1.85rem; }\n.mwi-overview-options [class*=\"MuiTypography-root\"] { font-size: .79rem; color: var(--mwi-text-muted); }\n.mwi-overview-notice { padding: .48rem .625rem; margin: 0; color: var(--mwi-warn); font-size: .84rem; }\n\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_selectedLoadout__\"] { padding: 0; align-items: stretch; }\n.mwi-overview-buttons-anchor { display: none !important; }\n[data-mwi-loadout-overview] .mst-eds-loadout-actions,\n.mwi-virtual-native .mst-eds-loadout-actions { display: none !important; }\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_details__\"] { min-width: 0; width: 100%; margin: 0; }\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_details__\"] [class*=\"LoadoutsPanel_setup__\"] {\n  --item-size-normal: min(3.75rem, max(1px, calc((100cqi - 2.25rem) / 5)));\n  width: 100%;\n  box-sizing: border-box;\n  padding: .55rem .625rem .625rem;\n  gap: .55rem;\n  background: transparent;\n}\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_playerModel__\"],\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_abilities__\"],\n[data-mwi-loadout-overview] .mwi-overview-card [class*=\"LoadoutsPanel_consumables__\"] { gap: .25rem; }\n.mwi-overview-tools {\n  grid-area: 5 / 1 / span 1 / -1;\n  margin-block-start: .25rem;\n  padding-top: .3rem;\n  border-top: 1px solid var(--mwi-line-soft);\n  font-size: .78rem;\n  color: var(--mwi-text-faint);\n}\n.mwi-overview-has-requirement { position: relative; }\n.mwi-overview-requirement {\n  position: absolute;\n  inset: .125rem .1875rem auto auto;\n  z-index: 1;\n  color: #ffc268;\n  font-size: .8125rem;\n  font-variant-numeric: tabular-nums;\n  font-weight: 600;\n  line-height: 1;\n  text-shadow: 0 0 2px #171822, 0 1px 2px #171822;\n  pointer-events: none;\n}\n\n/* Virtual Loadouts & Subscriptions */\n.mwi-virtual-panel {\n  margin-block: 1.25rem .5rem;\n  padding-top: .9rem;\n  border-top: 1px solid var(--mwi-line);\n  text-align: start;\n  color: var(--mwi-text);\n}\n.mwi-virtual-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .5rem;\n  margin-bottom: .7rem;\n}\n.mwi-virtual-head-left {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .45rem;\n}\n.mwi-virtual-panel h2 {\n  margin: 0;\n  font-size: .95rem;\n  font-weight: 600;\n  color: var(--mwi-text);\n  letter-spacing: -0.005em;\n}\n.mwi-virtual-empty-inline { font-size: .82rem; color: var(--mwi-text-faint); }\n.mwi-virtual-empty { font-size: .82rem; color: var(--mwi-text-faint); margin: .35rem 0; }\n\n.mwi-virtual-panel input, .mwi-virtual-panel select {\n  background: var(--mwi-inset);\n  color: var(--mwi-text);\n  border: 1px solid var(--mwi-line-strong);\n  border-radius: 6px;\n  padding: .32rem .55rem;\n  min-height: 1.9rem;\n  min-width: 0;\n  max-width: 100%;\n  font: inherit;\n  font-size: .82rem;\n  transition: border-color .14s ease;\n}\n.mwi-virtual-panel input::placeholder { color: var(--mwi-text-faint); }\n.mwi-virtual-panel :focus-visible { outline: 2px solid #9ecfff; outline-offset: 2px; }\n\n.mwi-virtual-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(min(100%, 18.5rem), 1fr));\n  gap: .75rem;\n  align-items: start;\n}\n.mwi-virtual-card { padding: 0; overflow-wrap: anywhere; min-width: 0; }\n.mwi-virtual-card .mwi-overview-card-actions { gap: .08rem; }\n.mwi-virtual-card .mwi-overview-scenes-btn { padding: .2rem .35rem; font-size: .79rem; }\n.mwi-virtual-tag {\n  font-size: .72rem;\n  font-weight: 500;\n  padding: .1rem .42rem;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.06);\n  color: var(--mwi-text-muted);\n  white-space: nowrap;\n}\n.mwi-virtual-tag.mwi-virtual-warning {\n  background: var(--mwi-warn-bg);\n  color: var(--mwi-warn);\n}\n.mwi-virtual-body { padding: 0; }\n.mwi-virtual-pills {\n  display: flex;\n  flex-wrap: wrap;\n  gap: .25rem;\n  padding: .4rem .625rem;\n  background: var(--mwi-drawer);\n  border-bottom: 1px solid var(--mwi-line-soft);\n}\n.mwi-virtual-pill {\n  padding: .2rem .55rem;\n  min-height: 1.7rem;\n  border-radius: 5px;\n  border: 1px solid transparent;\n  background: transparent;\n  color: var(--mwi-text-muted);\n  font: inherit;\n  font-size: .8rem;\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color .14s var(--mwi-ease), color .14s ease;\n}\n.mwi-virtual-pill:hover { background: var(--mwi-hover); color: var(--mwi-text); }\n.mwi-virtual-pill.is-active {\n  background: var(--mwi-accent);\n  color: #ffffff;\n}\n.mwi-virtual-select-row {\n  padding: .42rem .625rem;\n  background: var(--mwi-drawer);\n  border-bottom: 1px solid var(--mwi-line-soft);\n}\n.mwi-virtual-select-row select { width: 100%; }\n.mwi-virtual-drawer {\n  display: grid;\n  gap: .45rem;\n  padding: .55rem .625rem;\n  background: var(--mwi-drawer);\n  border-bottom: 1px solid var(--mwi-line);\n}\n.mwi-virtual-adopt-form { display: grid; gap: .45rem; }\n.mwi-virtual-adopt-fields { display: grid; gap: .35rem; }\n.mwi-virtual-actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: flex-end;\n  gap: .25rem;\n}\n.mwi-virtual-meta-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .4rem;\n  font-size: .79rem;\n}\n.mwi-virtual-meta { color: var(--mwi-text-faint); font-variant-numeric: tabular-nums; }\n.mwi-virtual-confirm {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .4rem;\n  font-size: .82rem;\n  color: var(--mwi-warn);\n}\n.mwi-virtual-hint { margin: 0; font-size: .81rem; }\n.mwi-virtual-notice {\n  position: fixed;\n  inset: auto 18px 20px auto;\n  z-index: 99990;\n  max-width: min(380px, calc(100vw - 36px));\n  margin: 0;\n  padding: .48rem .75rem;\n  font-size: .82rem;\n  color: var(--mwi-ok);\n  background: #171b29;\n  border: 1px solid var(--mwi-line-strong);\n  border-radius: 8px;\n  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.5);\n}\n.mwi-virtual-notice.mwi-virtual-warning {\n  color: var(--mwi-warn);\n  border-color: var(--mwi-warn-line);\n}\n.mwi-virtual-options {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: .3rem .55rem;\n  padding: .3rem .625rem;\n  border-bottom: 1px solid var(--mwi-line-soft);\n  font-size: .77rem;\n}\n.mwi-virtual-options .mwi-virtual-tag { margin-inline-start: auto; }\n.mwi-virtual-flag { color: var(--mwi-text-faint); }\n.mwi-virtual-flag.is-on { color: var(--mwi-text-muted); font-weight: 500; }\n\n/* Read-only Virtual Native Preview */\n.mwi-virtual-native { container-type: inline-size; }\n.mwi-virtual-native [class*=\"LoadoutsPanel_selectedLoadout__\"] { padding: 0; align-items: stretch; }\n.mwi-virtual-native [class*=\"LoadoutsPanel_details__\"] { width: 100%; min-width: 0; margin: 0; }\n.mwi-virtual-native [class*=\"LoadoutsPanel_setup__\"] {\n  --item-size-normal: min(3.75rem, max(1px, calc((100cqi - 2.25rem) / 5)));\n  width: 100%;\n  min-width: 0;\n  box-sizing: border-box;\n  padding: .55rem .625rem .625rem;\n  gap: .55rem;\n  background: transparent;\n}\n.mwi-virtual-native [class*=\"LoadoutsPanel_playerModel__\"],\n.mwi-virtual-native [class*=\"LoadoutsPanel_abilities__\"],\n.mwi-virtual-native [class*=\"LoadoutsPanel_consumables__\"] { gap: .25rem; }\n.mwi-virtual-slot { min-width: 0; width: fit-content; max-width: 100%; border-radius: 5px; }\n.mwi-virtual-slot [inert] { pointer-events: none; }\n/* Native item rules are more specific than the preview wrapper. Inventory is\n   irrelevant to a virtual loadout: hide counts and keep selected icons bright. */\n.mwi-virtual-native [class*=\"Item_count__\"] { display: none !important; }\n.mwi-virtual-native [class*=\"ConsumableSlot_consumableSlotContainer__\"] [class*=\"Item_empty__\"] [class*=\"Item_iconContainer__\"] { opacity: 1 !important; }\n.mwi-virtual-native [class*=\"Ability_level__\"],\n.mwi-virtual-native [class*=\"CombatTriggersSetting_combatTriggersSetting__\"] { display: none; }\n\n/* Virtual Share / Import Bars & Toast Banners */\n.mwi-virtual-drawer-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: .4rem;\n}\n.mwi-virtual-drawer-title {\n  font-size: .83rem;\n  font-weight: 500;\n  color: var(--mwi-text);\n}\n.mwi-virtual-bar {\n  display: grid;\n  gap: .45rem;\n  margin-bottom: .7rem;\n  padding: .6rem .7rem;\n  background: var(--mwi-drawer);\n  border: 1px solid var(--mwi-line);\n  border-radius: 8px;\n}\n.mwi-virtual-split-actions {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .4rem;\n}\n.mwi-virtual-panel-notice {\n  margin: 0;\n}\n.mwi-virtual-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .4rem .6rem;\n  margin-bottom: .7rem;\n  padding: .45rem .65rem;\n  background: var(--mwi-surface);\n  border: 1px solid var(--mwi-line);\n  border-inline-start: 2px solid var(--mwi-warn);\n  border-radius: 7px;\n  color: var(--mwi-text);\n  font-size: .83rem;\n}\n.mwi-virtual-share textarea {\n  box-sizing: border-box;\n  width: 100%;\n  resize: vertical;\n  color: var(--mwi-text);\n  background: var(--mwi-inset);\n  border: 1px solid var(--mwi-line-strong);\n  border-radius: 6px;\n  padding: .45rem .55rem;\n  font: inherit;\n  font-size: .81rem;\n}\n\n/* Local-only Virtual Loadout Editor */\n.mwi-draft-editor {\n  margin-bottom: .8rem;\n  overflow: hidden;\n  width: 100%;\n  max-width: 840px;\n  box-sizing: border-box;\n  container: mwi-draft / inline-size;\n}\n.mwi-draft-editor fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }\n.mwi-draft-head { gap: .5rem; }\n.mwi-draft-head-left {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .45rem .6rem;\n  flex: 1 1 14rem;\n  min-width: 0;\n}\n.mwi-draft-title {\n  font-size: .9rem;\n  font-weight: 600;\n  color: var(--mwi-text);\n  white-space: nowrap;\n}\n.mwi-draft-name-input {\n  flex: 1 1 11rem;\n  min-width: 0;\n}\n.mwi-draft-types-bar {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .3rem .45rem;\n  padding: .42rem .625rem;\n  background: var(--mwi-drawer);\n  border-bottom: 1px solid var(--mwi-line-soft);\n}\n.mwi-draft-types {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 2px;\n  flex: 1 1 16rem;\n}\n.mwi-draft-types .mwi-virtual-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  font-size: 12px;\n  min-height: 27px;\n  padding: 2px 7px;\n}\n.mwi-draft-types .mwi-draft-type-icon { width: 16px; height: 16px; }\n.mwi-draft-body {\n  display: grid;\n  gap: .65rem;\n  padding: .65rem;\n}\n.mwi-draft-layout {\n  display: grid;\n  grid-template-columns: minmax(0, 340px) minmax(240px, 1fr);\n  gap: .75rem;\n  align-items: start;\n}\n.mwi-draft-groups {\n  display: grid;\n  gap: .65rem;\n  min-width: 0;\n}\n.mwi-draft-group {\n  display: grid;\n  gap: .3rem;\n}\n.mwi-draft-group-label {\n  font-size: .76rem;\n  font-weight: 500;\n  color: var(--mwi-text-faint);\n}\n.mwi-draft-slots {\n  display: grid;\n  grid-template-columns: repeat(5, minmax(0, 1fr));\n  gap: .3rem;\n}\n.mwi-draft-gear { grid-template-rows: repeat(4, auto); }\n.mwi-draft-slot {\n  display: grid;\n  gap: .15rem;\n  min-width: 0;\n  aspect-ratio: 1;\n  align-content: start;\n  position: relative;\n  box-sizing: border-box;\n  overflow: hidden;\n  text-align: left;\n  padding: 3px;\n  color: var(--mwi-text);\n  background: rgba(255, 255, 255, 0.04);\n  border: 1px solid rgba(255, 255, 255, 0.11);\n  border-radius: 6px;\n  cursor: pointer;\n  font: inherit;\n  font-size: 11px;\n  transition: background-color .14s var(--mwi-ease), border-color .14s var(--mwi-ease);\n}\n.mwi-draft-slot.is-empty {\n  background: rgba(0, 0, 0, 0.22);\n  border-color: var(--mwi-line-soft);\n}\n.mwi-draft-slot:hover:not(:disabled) {\n  background: rgba(255, 255, 255, 0.08);\n  border-color: var(--mwi-line-strong);\n}\n.mwi-draft-slot.is-active {\n  border-color: #7d95f5;\n  background: rgba(76, 99, 196, 0.24);\n}\n.mwi-draft-slot-head {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: .25rem;\n  min-width: 0;\n  position: relative;\n  z-index: 1;\n  pointer-events: none;\n}\n.mwi-draft-slot-head small {\n  font-size: 10px;\n  color: var(--mwi-text-faint);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n.mwi-draft-slot-head b {\n  flex-shrink: 0;\n  font-size: 11.5px;\n  font-weight: 600;\n  color: var(--mwi-warn);\n  font-variant-numeric: tabular-nums;\n}\n.mwi-draft-slot-val {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  color: var(--mwi-text);\n  position: absolute;\n  inset: auto 2px 2px;\n  text-align: center;\n  line-height: 1.25;\n  background: rgba(16, 19, 28, 0.88);\n  border-radius: 3px;\n  pointer-events: none;\n}\n.mwi-draft-game-icon { display: block; width: 24px; height: 24px; flex: 0 0 auto; pointer-events: none; }\n.mwi-draft-slot .mwi-draft-slot-icon { position: absolute; width: 70%; height: 70%; inset: 15%; }\n.mwi-draft-slot:not(.is-empty) .mwi-draft-slot-head small { visibility: hidden; }\n.mwi-draft-slot.is-empty .mwi-draft-slot-head { justify-content: center; }\n.mwi-draft-slot.is-empty .mwi-draft-slot-head small { font-size: 11px; }\n.mwi-draft-slot.is-active .mwi-draft-slot-head small { color: var(--mwi-text); }\n.mwi-draft-slot.is-active .mwi-draft-slot-val { color: #ffffff; }\n\n.mwi-draft-picker {\n  display: grid;\n  gap: .45rem;\n  min-width: 0;\n  padding: .6rem .65rem;\n  background: var(--mwi-drawer);\n  border: 1px solid var(--mwi-line);\n  border-radius: 7px;\n  position: sticky;\n  top: .5rem;\n}\n.mwi-draft-picker-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: .4rem;\n}\n.mwi-draft-picker-head strong {\n  font-size: .86rem;\n  font-weight: 600;\n  color: var(--mwi-text);\n}\n.mwi-draft-level-wrap {\n  display: grid;\n  gap: .35rem;\n}\n.mwi-draft-level {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .35rem;\n}\n.mwi-draft-presets {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  padding: 2px;\n  background: var(--mwi-inset);\n  border: 1px solid var(--mwi-line);\n  border-radius: 6px;\n}\n.mwi-draft-preset {\n  min-width: 1.85rem;\n  min-height: 1.55rem;\n  padding: .12rem .34rem;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--mwi-text-muted);\n  font: inherit;\n  font-size: .78rem;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  cursor: pointer;\n  transition: background-color .12s var(--mwi-ease), color .12s ease;\n}\n.mwi-draft-preset:hover:not(:disabled) {\n  background: var(--mwi-hover);\n  color: var(--mwi-text);\n}\n.mwi-draft-preset.is-active {\n  background: var(--mwi-accent);\n  color: #ffffff;\n}\n.mwi-draft-stepper {\n  display: inline-flex;\n  align-items: center;\n  gap: .2rem;\n  margin-inline-start: auto;\n}\n.mwi-draft-slider-row {\n  display: flex;\n  align-items: center;\n  gap: .45rem;\n}\n.mwi-virtual-panel input.mwi-draft-slider {\n  flex: 1 1 auto;\n  height: 4px;\n  min-height: 0;\n  padding: 0;\n  border: 0;\n  border-radius: 999px;\n  background: rgba(255, 255, 255, 0.12);\n  accent-color: #7d95f5;\n  cursor: pointer;\n}\n.mwi-draft-slider-max {\n  font-size: .73rem;\n  color: var(--mwi-text-faint);\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n.mwi-draft-label { font-size: .79rem; color: var(--mwi-text-muted); white-space: nowrap; }\n.mwi-draft-level input[type=\"number\"],\n.mwi-draft-batch input {\n  width: 3.35rem;\n  text-align: center;\n  font-variant-numeric: tabular-nums;\n}\n\n/* Game-Native-Style Hover Detail Tooltip */\n.mwi-item-tooltip {\n  position: fixed;\n  z-index: 99999;\n  pointer-events: none;\n  min-width: 215px;\n  max-width: min(310px, calc(100vw - 24px));\n  padding: 9px 11px;\n  background: #141724;\n  color: #eef0f8;\n  border: 1px solid rgba(255, 255, 255, 0.15);\n  border-radius: 8px;\n  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.58);\n  font-size: 12.5px;\n  line-height: 1.42;\n  text-align: start;\n}\n.mwi-item-tooltip[hidden] { display: none !important; }\n.mwi-item-tooltip-head {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n.mwi-item-tooltip-icon {\n  width: 28px;\n  height: 28px;\n  flex: 0 0 28px;\n  display: block;\n}\n.mwi-item-tooltip-titlebox { min-width: 0; flex: 1 1 auto; }\n.mwi-item-tooltip-title {\n  display: flex;\n  align-items: baseline;\n  gap: 5px;\n  flex-wrap: wrap;\n}\n.mwi-item-tooltip-title strong {\n  font-size: 13.5px;\n  font-weight: 600;\n  color: #ffffff;\n}\n.mwi-item-tooltip-enh {\n  font-size: 12.5px;\n  font-weight: 600;\n  color: #f2c46d;\n  font-variant-numeric: tabular-nums;\n}\n.mwi-item-tooltip-sub {\n  font-size: 11.5px;\n  color: #8f96b3;\n}\n.mwi-item-tooltip-meta {\n  margin-top: 6px;\n  padding-top: 6px;\n  border-top: 1px solid rgba(255, 255, 255, 0.08);\n  font-size: 11.5px;\n  color: #b4bcd8;\n  font-variant-numeric: tabular-nums;\n}\n.mwi-item-tooltip-sec {\n  margin-top: 6px;\n  padding-top: 6px;\n  border-top: 1px solid rgba(255, 255, 255, 0.08);\n}\n.mwi-item-tooltip-heading {\n  font-size: 11px;\n  font-weight: 500;\n  color: #7d85a6;\n  margin-bottom: 3px;\n}\n.mwi-item-tooltip-rows {\n  display: grid;\n  gap: 2px;\n}\n.mwi-item-tooltip-row {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 10px;\n}\n.mwi-item-tooltip-key {\n  color: #a6aecb;\n  min-width: 0;\n}\n.mwi-item-tooltip-val {\n  color: #eef0f8;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n.mwi-item-tooltip-delta {\n  color: #f2c46d;\n  font-weight: 500;\n}\n.mwi-item-tooltip-row.is-warn .mwi-item-tooltip-key,\n.mwi-item-tooltip-row.is-warn .mwi-item-tooltip-val {\n  color: #ec868e;\n}\n.mwi-item-tooltip-desc {\n  margin: 0;\n  font-size: 11.5px;\n  color: #9ba3bf;\n  overflow-wrap: anywhere;\n}\n.mwi-draft-candidates {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  max-height: 360px;\n  overflow-y: auto;\n  padding: 3px;\n  background: var(--mwi-inset);\n  border: 1px solid var(--mwi-line);\n  border-radius: 6px;\n}\n.mwi-draft-candidate {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  padding: .3rem .5rem;\n  min-height: 34px;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--mwi-text-muted);\n  font: inherit;\n  font-size: 13px;\n  text-align: left;\n  cursor: pointer;\n  overflow-wrap: anywhere;\n  transition: background-color .12s var(--mwi-ease), color .12s ease;\n}\n.mwi-draft-candidate:hover:not(:disabled) {\n  background: var(--mwi-hover);\n  color: var(--mwi-text);\n}\n.mwi-draft-candidate.is-selected {\n  background: var(--mwi-accent);\n  color: #ffffff;\n}\n.mwi-draft-alert {\n  position: static;\n  inset: auto;\n  z-index: auto;\n  max-width: none;\n  padding: .42rem .625rem;\n  background: var(--mwi-warn-bg);\n  border: 1px solid var(--mwi-warn-line);\n  border-radius: 6px;\n  box-shadow: none;\n}\n.mwi-draft-footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: .5rem;\n  padding-top: .55rem;\n  border-top: 1px solid var(--mwi-line-soft);\n}\n.mwi-draft-batch,\n.mwi-draft-batch label {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: .35rem;\n}\n.mwi-draft-editor :disabled { opacity: .45; cursor: not-allowed; }\n\n@media (max-width: 720px) {\n  .mwi-draft-layout { grid-template-columns: minmax(0, 1fr); }\n  .mwi-draft-picker { position: static; }\n  .mwi-draft-candidates { max-height: 14rem; }\n  .mwi-draft-groups { width: 100%; max-width: 340px; }\n}\n@container mwi-draft (max-width: 620px) {\n  .mwi-draft-layout { grid-template-columns: minmax(0, 1fr); }\n  .mwi-draft-groups { width: 100%; max-width: 340px; }\n  .mwi-draft-picker { position: static; }\n  .mwi-draft-candidates { max-height: 240px; }\n}\n@media (pointer: coarse) {\n  .mwi-overview-button,\n  .mwi-overview-seg-btn,\n  .mwi-overview-filter-tab,\n  .mwi-overview-fold,\n  .mwi-virtual-pill,\n  .mwi-draft-slot,\n  .mwi-draft-candidate { min-height: 2.5rem; }\n  .mwi-overview-options [class*=\"MuiFormControlLabel-root\"] { min-height: 2.5rem; }\n}\n@media (prefers-reduced-motion: reduce) {\n  .mwi-overview-toolbar *,\n  [data-mwi-loadout-overview] *,\n  .mwi-virtual-panel * { transition: none !important; }\n}\n";
  const marker = "data-mwi-loadout-overview";
  const collapseKey = owner => `mwi-layu:loadout-overview:collapsed:v1:${owner}`;
  const installed = new WeakMap();
  const slotTypes = new Set(["equipment", "ability", "food", "drink", "ability_trigger", "food_trigger", "drink_trigger", "talisman"]);
  const optionLabels = [
    ["isDefaultChanged", "默认"],
    ["suppressValidationChanged", "缺失不提醒"],
    ["useExactEnhancementChanged", "最高强化"]
  ];
  let runtime, showGrid = true, activeScene = null;

  // One scene workspace at a time, scoped to the card rather than the game's
  // selected loadout. Read fresh props on every operation and never select a
  // native detail page just to access saved scenes.
  function currentScene() {
    if (!activeScene) return null;
    const { controller, owner: characterId, id, element } = activeScene;
    const props = controller.props, panel = app.Adapter.visibleLoadoutPanel();
    if (!showGrid || controller.state.selectedCharacterLoadoutId !== null ||
        props.characterInfo?.characterID !== characterId || !props.characterLoadoutDict?.[id] ||
        !element.isConnected || !panel?.contains(element)) {
      activeScene = null; return null;
    }
    const sceneMount = element.querySelector("[data-mwi-overview-scenes]"),
      details = element.querySelector('[class*="LoadoutsPanel_details__"]'),
      setup = element.querySelector('[class*="LoadoutsPanel_setup__"]');
    if (!sceneMount || !details || !setup || !element.getClientRects().length) return null;
    const rawRef = props.characterLoadoutDict[id];
    const raw = app.Core.validate(rawRef);
    if (raw.id !== id) throw Error("配装数据已变化，请重新打开这张卡片的子方案。");
    const owner = `${root.location?.origin || ""}|${characterId}`;
    return {
      raw, rawRef, controller, characterId, owner, scope: `${owner}|${id}`, panel, details, setup, props, sceneMount,
      overview: true,
      closeOverviewScenes: () => {
        if (!activeScene || activeScene.controller !== controller || activeScene.owner !== characterId || activeScene.id !== id) return;
        activeScene = null;
        controller.forceUpdate();
      }
    };
  }

  function notice(panel, message) {
    let node = panel.querySelector("[data-mwi-overview-status]");
    if (!message) { node?.remove(); return; }
    if (!node) {
      node = document.createElement("p");
      node.setAttribute("data-mwi-overview-status", "");
      node.setAttribute("role", "status");
      node.className = "mwi-overview-notice";
      panel.prepend(node);
    }
    if (node.textContent !== message) node.textContent = message;
  }

  // The game bundles React and its cache codec in webpack 4. Reuse the loaded
  // exports so its components keep their context and renderer in the same tree.
  function gameRuntime() {
    if (runtime) return runtime;
    const page = typeof unsafeWindow === "undefined" ? root : unsafeWindow;
    const chunks = page.webpackJsonprpg_web || root.webpackJsonprpg_web;
    if (!Array.isArray(chunks) || chunks.push === Array.prototype.push) return null;
    const id = "mwi-layu-loadout-overview-runtime";
    const probe = [[], { [id]: (module, exports, require) => {
      try {
        const loaded = Object.values(require.c).map(entry => entry.exports);
        const React = loaded.find(value => typeof value?.createElement === "function" &&
          typeof value.cloneElement === "function" && typeof value.Component === "function" && value.Children);
        const codec = loaded.find(value => typeof value?.decompressFromUTF16 === "function" &&
          typeof value.compressToUTF16 === "function");
        const sprites = {};
        for (const value of loaded) {
          const path = typeof value === "string" ? value : typeof value?.default === "string" ? value.default : "";
          const match = /(?:^|\/)(items|abilities|skills)_sprite\.[^/]+\.svg$/.exec(path);
          if (match) sprites[match[1]] = path;
        }
        if (React) runtime = { React, codec, sprites };
      } finally {
        delete require.c[id];
        delete require.m[id];
      }
    } }, [[id]]];
    try { chunks.push(probe); } finally {
      const index = chunks.indexOf(probe);
      if (index !== -1) chunks.splice(index, 1);
    }
    return runtime;
  }

  let fallbackParsed = null, reqSourceItems = null, cachedRequirements = null;
  if (typeof root.addEventListener === "function") {
    root.addEventListener("storage", event => {
      if (!event || event.key === null || event.key === "initClientData") {
        fallbackParsed = null;
        reqSourceItems = null;
        cachedRequirements = null;
      }
    });
  }

  function getParsedClientData(codec) {
    if (app.VirtualDraft?.readClientData) {
      try { return app.VirtualDraft.readClientData(codec); } catch (_) { return null; }
    }
    if (fallbackParsed) return fallbackParsed;
    try {
      const raw = root.localStorage.getItem("initClientData");
      if (!raw) return null;
      const text = raw.trimStart().startsWith("{") ? raw : codec?.decompressFromUTF16(raw);
      if (!text) return null;
      fallbackParsed = JSON.parse(text);
      return fallbackParsed;
    } catch (_) { return null; }
  }

  function readRequirements(codec) {
    const items = getParsedClientData(codec)?.itemDetailMap;
    if (!items) return new Map();
    if (items === reqSourceItems && cachedRequirements) return cachedRequirements;
    const requirements = new Map();
    try {
      for (const [hrid, detail] of Object.entries(items)) {
        const levels = detail?.equipmentDetail?.levelRequirements;
        if (!Array.isArray(levels)) continue;
        const maximum = levels.reduce((max, entry) => Number.isSafeInteger(entry?.level) ? Math.max(max, entry.level) : max, 0);
        if (maximum) requirements.set(hrid, maximum);
      }
      reqSourceItems = items;
      cachedRequirements = requirements;
    } catch (_) { /* A missing cache must not stop the game's native editor. */ }
    return requirements;
  }

  function readCollapsed(owner) {
    try {
      const ids = JSON.parse(root.localStorage.getItem(collapseKey(owner)));
      return new Set(Array.isArray(ids) ? ids.filter(id => Number.isSafeInteger(id) && id > 0) : []);
    } catch (_) { return null; }
  }

  const hasClass = (node, name) => typeof node?.props?.className === "string" && node.props.className.includes(`LoadoutsPanel_${name}__`);
  const children = (React, node) => React.Children.toArray(node?.props?.children);
  const child = (React, node, name) => children(React, node).find(entry => hasClass(entry, name));

  function cardOptions(React, details, controller) {
    const controls = children(React, details).filter(entry => hasClass(entry, "metadata"))
      .flatMap(entry => children(React, entry));
    const options = optionLabels.map(([handler, label]) => {
      const control = controls.find(entry => typeof entry?.props?.onChange === "function" && entry.props.onChange === controller[handler]);
      return control && React.createElement("div", { key: handler, title: control.props.label }, React.cloneElement(control, { label }));
    });
    return options.every(Boolean) ? React.createElement("div", {
      className: "mwi-overview-options", role: "group", "aria-label": "配装选项"
    }, options) : null;
  }

  function cardSetup(React, shell, requirements) {
    const details = child(React, shell, "details"), setup = child(React, details, "setup");
    const equipment = child(React, setup, "equipment"), model = child(React, equipment, "playerModel");
    if (!model || !child(React, setup, "buttonsContainer")) throw Error("配装编辑区结构已变化");
    const slots = children(React, model);
    const updated = slots.map(slot => {
      const level = requirements.get(slot.props?.children?.props?.currentItem?.itemHrid);
      const position = slot.props?.style?.gridRowStart;
      const isTool = position === 7 || position === 8;
      if (!level && !isTool) return slot;
      const badge = level && React.createElement("span", {
        className: "mwi-overview-requirement", title: `装备需求等级 ${level}`, "aria-label": `装备需求等级 ${level}`
      }, level);
      return React.cloneElement(slot, {
        className: [slot.props.className, level && "mwi-overview-has-requirement"].filter(Boolean).join(" ") || undefined,
        style: isTool ? { ...slot.props.style, gridRowStart: position - 1 } : slot.props.style
      }, slot.props.children, badge || null);
    });
    if (slots.some(slot => slot.props?.style?.gridRowStart === 7)) {
      updated.push(React.createElement("div", { className: "mwi-overview-tools", key: "tools" }, "生活工具"));
    }
    const modelWithBadges = React.cloneElement(model, null, updated);
    const equipmentWithBadges = React.cloneElement(equipment, null, children(React, equipment)
      .map(entry => hasClass(entry, "playerModel") ? modelWithBadges : entry));
    // Keep an empty hidden buttonsContainer anchor inside setup so third-party scripts
    // (e.g. MWI Sunrishe Toolkit) insert their action row inside selectedLoadout instead of
    // falling back to selectedLoadout.insertAdjacentElement('afterend', ...) and duplicating forever.
    const buttonsAnchor = React.createElement("div", {
      key: "mwi-buttons-anchor",
      className: "mwi-overview-buttons-anchor LoadoutsPanel_buttonsContainer__mwiAnchor",
      hidden: true,
      "aria-hidden": true
    });
    const sections = children(React, setup).filter(entry => !hasClass(entry, "buttonsContainer"))
      .map(entry => hasClass(entry, "equipment") ? equipmentWithBadges : entry);
    sections.push(buttonsAnchor);
    return React.cloneElement(setup, null, sections);
  }

  // Lightweight scene count badge: reads once per owner and updates via DOM ref without rerendering native slots.
  function makeSceneCount(React) {
    const h = React.createElement;
    return class SceneCount extends React.Component {
      componentDidMount() { this.listen(); }
      componentDidUpdate(prev) {
        if (prev.ownerKey !== this.props.ownerKey || prev.id !== this.props.id) this.listen();
        else this.paint(this.props.tracker?.get(this.props.ownerKey, this.props.id) || 0);
      }
      componentWillUnmount() { this.unsubscribe?.(); }
      paint = count => {
        if (!this.node) return;
        const text = count > 0 ? String(count) : "";
        if (this.node.textContent !== text) this.node.textContent = text;
        this.node.hidden = !text;
      };
      listen() {
        this.unsubscribe?.();
        const { tracker, ownerKey, id } = this.props;
        if (!tracker) return;
        this.paint(tracker.get(ownerKey, id));
        this.unsubscribe = tracker.subscribe(ownerKey, id, this.paint);
      }
      render() {
        return h("span", { className: "mwi-overview-scene-count", ref: node => { this.node = node; } });
      }
    };
  }

  let sharedCountTracker = null;
  function getCountTracker() {
    if (sharedCountTracker) return sharedCountTracker;
    if (typeof app.Store?.counts !== "function") return null;
    const cache = new Map(), watchers = new Map(), pendingOwners = new Set();
    let activeOwner = "", loadingToken = 0, flushQueued = false;
    const notifyOwner = ownerKey => {
      const counts = cache.get(ownerKey) || new Map();
      const group = watchers.get(ownerKey);
      if (!group) return;
      for (const [id, fns] of group) {
        const count = counts.get(id) || 0;
        for (const fn of fns) fn(count);
      }
    };
    const doRefresh = ownerKey => {
      if (!ownerKey) return;
      activeOwner = ownerKey;
      const token = ++loadingToken;
      app.Store.counts(ownerKey).then(result => {
        if (token !== loadingToken && ownerKey === activeOwner) return;
        cache.set(ownerKey, result);
        notifyOwner(ownerKey);
      }).catch(() => { /* Badge counts are decorative; ignore storage read failures. */ });
    };
    const scheduleRefresh = ownerKey => {
      if (!ownerKey) return;
      pendingOwners.add(ownerKey);
      if (flushQueued) return;
      flushQueued = true;
      const flush = () => {
        flushQueued = false;
        const owners = [...pendingOwners];
        pendingOwners.clear();
        for (const owner of owners) doRefresh(owner);
      };
      if (typeof queueMicrotask === "function") queueMicrotask(flush);
      else Promise.resolve().then(flush);
    };
    app.Store.subscribe?.(scope => {
      const ownerKey = scope ? scope.slice(0, scope.lastIndexOf("|")) : activeOwner;
      if (ownerKey && watchers.has(ownerKey)) scheduleRefresh(ownerKey);
    });
    if (typeof BroadcastChannel === "function") {
      try {
        const ch = new BroadcastChannel("mwi-layu-loadout-scenes");
        ch.addEventListener("message", event => {
          const scope = event.data?.scope;
          const ownerKey = scope ? scope.slice(0, scope.lastIndexOf("|")) : activeOwner;
          if (ownerKey && watchers.has(ownerKey)) scheduleRefresh(ownerKey);
        });
      } catch (_) { /* Ignore unavailable BroadcastChannel. */ }
    }
    sharedCountTracker = {
      get: (ownerKey, id) => cache.get(ownerKey)?.get(id) || 0,
      subscribe(ownerKey, id, fn) {
        const firstForOwner = !watchers.has(ownerKey);
        if (firstForOwner) watchers.set(ownerKey, new Map());
        const group = watchers.get(ownerKey);
        if (!group.has(id)) group.set(id, new Set());
        group.get(id).add(fn);
        if (firstForOwner || !cache.has(ownerKey)) scheduleRefresh(ownerKey);
        return () => {
          group.get(id)?.delete(fn);
          if (!group.get(id)?.size) group.delete(id);
          if (!group.size) watchers.delete(ownerKey);
        };
      }
    };
    return sharedCountTracker;
  }

  function makeCard(React, NativePanel, SceneCount) {
    const h = React.createElement;
    class NativeSlots extends NativePanel {
      constructor(props) {
        super(props);
        // This instance owns exactly one ID. Native slot handlers close over
        // this state, independently of the page selection and the other cards.
        this.state = { ...this.state, selectedCharacterLoadoutId: props.overviewId };
      }
      componentDidUpdate() { /* The list owns this card's lifetime. */ }
      render() {
        const shell = this.renderLoadout();
        if (!hasClass(shell, "selectedLoadout")) throw Error("配装详情结构已变化");
        const { overviewContentId, overviewRequirements } = this.props;
        const details = child(React, shell, "details");
        const options = this.props.overviewCanUpdateOptions && cardOptions(React, details, this);
        const setup = cardSetup(React, shell, overviewRequirements);
        // React leaves this empty host's children to the existing scene UI.
        const scenes = this.props.overviewScenesOpen && h("div", {
          key: "scenes", id: `${overviewContentId}-scenes`, "data-mwi-overview-scenes": ""
        });
        return React.cloneElement(shell, null, React.cloneElement(details, { id: overviewContentId }, options, scenes, setup));
      }
    }
    // Keep a malformed native card from taking down the surrounding game UI.
    return class OverviewCard extends React.Component {
      constructor(props) {
        super(props);
        this.state = { failed: false, notice: "" };
      }
      static getDerivedStateFromError() { return { failed: true }; }
      shouldComponentUpdate(nextProps, nextState) {
        if (this.state.failed !== nextState.failed || this.state.notice !== nextState.notice) return true;
        if (this.props.id !== nextProps.id || this.props.name !== nextProps.name ||
            this.props.overviewCollapsed !== nextProps.overviewCollapsed ||
            this.props.countTracker !== nextProps.countTracker) return true;
        const curNP = this.props.nativeProps, nextNP = nextProps.nativeProps;
        if (curNP.overviewScenesOpen !== nextNP.overviewScenesOpen ||
            curNP.overviewCanUpdateOptions !== nextNP.overviewCanUpdateOptions ||
            curNP.overviewRequirements !== nextNP.overviewRequirements ||
            curNP.characterInfo?.characterID !== nextNP.characterInfo?.characterID) return true;
        if (nextProps.overviewCollapsed) return false;
        return curNP.characterLoadoutDict?.[nextProps.id] !== nextNP.characterLoadoutDict?.[nextProps.id] ||
          curNP.characterItemMap !== nextNP.characterItemMap ||
          curNP.characterAbilityMap !== nextNP.characterAbilityMap ||
          curNP.characterSkillMap !== nextNP.characterSkillMap ||
          curNP.characterTalismanMap !== nextNP.characterTalismanMap ||
          curNP.t !== nextNP.t;
      }
      rememberCard = element => { this.element = element; };
      update(send, change) {
        if (!this.element) return;
        const notice = send(this.element, change) ? "" : "配装已变化，请重新打开配装页。";
        if (notice !== this.state.notice) this.setState({ notice });
      }
      updateSlot = change => this.update(this.props.sendSlot, change);
      updateOptions = change => this.update(this.props.sendOptions, change);
      render() {
        const { id, name, icon, toggleScenes, toggleCard, nativeProps, overviewCollapsed, countTracker } = this.props;
        const { overviewContentId, overviewScenesOpen } = nativeProps;
        const toggleLabel = overviewCollapsed ? "展开" : "收起";
        const ownerId = nativeProps.characterInfo.characterID;
        const ownerKey = `${root.location?.origin || ""}|${ownerId}`;
        const scenesOpen = Boolean(overviewScenesOpen);
        const content = overviewCollapsed ? h("div", { id: overviewContentId, hidden: true })
          : this.state.failed ? h("p", { id: overviewContentId, className: "mwi-overview-notice", role: "status" }, "这套配装暂时无法展开，请刷新游戏后重试。")
            : h(NativeSlots, { ...nativeProps, updateLoadoutSlotHandler: this.updateSlot, updateLoadoutHandler: this.updateOptions });
        return h("article", {
          ref: this.rememberCard,
          className: "mwi-overview-card" + (overviewScenesOpen ? " mwi-overview-card-active" : "") + (overviewCollapsed ? " mwi-overview-card-collapsed" : ""),
          "data-mwi-overview-id": id,
          "aria-label": name
        },
          h("header", { className: "mwi-overview-card-head" },
            h("h3", null,
              h("button", {
                type: "button",
                className: "mwi-overview-fold",
                "aria-label": `${toggleLabel}${name}`,
                "aria-expanded": !overviewCollapsed,
                "aria-controls": overviewContentId,
                onClick: toggleCard
              },
                h("svg", {
                  className: "mwi-overview-chevron" + (!overviewCollapsed ? " is-open" : ""),
                  width: 12, height: 12, viewBox: "0 0 16 16",
                  fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round",
                  "aria-hidden": true
                }, h("path", { d: "M6 4l4 4-4 4" })),
                icon,
                h("span", { className: "mwi-overview-name" }, name))),
            h("div", { className: "mwi-overview-card-actions" },
              h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-scenes-btn" + (scenesOpen ? " mwi-overview-scenes-active" : ""),
                "aria-label": `${name}的子方案`,
                "aria-expanded": scenesOpen,
                "aria-controls": `${overviewContentId}-scenes`,
                onClick: () => toggleScenes(this.element)
              }, "子方案", countTracker && h(SceneCount, { tracker: countTracker, ownerKey, id })))),
          content,
          !overviewCollapsed && this.state.notice && h("p", { className: "mwi-overview-notice", role: "status" }, this.state.notice));
      }
    };
  }

  function makeBatchImportPanel(React) {
    const h = React.createElement;
    return class LabyrinthBatchPanel extends React.Component {
      state = {
        mode: "loading", // loading | input | preview
        inputText: "",
        hint: "",
        error: "",
        busy: false,
        items: [],
        scenesByParent: new Map()
      };
      componentDidMount() {
        this.alive = true;
        this.startAutoRead();
      }
      componentWillUnmount() {
        this.alive = false;
      }
      componentDidUpdate(prev) {
        if (prev.owner !== this.props.owner) {
          this.props.onClose?.();
          return;
        }
        if (prev.openToken !== this.props.openToken) {
          this.startAutoRead();
        }
      }
      combatLoadouts() {
        return Object.values(this.props.nativeProps?.characterLoadoutDict || {})
          .filter(lo => lo && lo.actionTypeHrid === "/action_types/combat" && Number.isSafeInteger(lo.id) && lo.id > 0);
      }
      ownerKey() {
        return `${root.location?.origin || ""}|${this.props.owner}`;
      }
      async startAutoRead() {
        const combat = this.combatLoadouts();
        if (!combat.length) {
          this.setState({ mode: "input", items: [], inputText: "", hint: "", error: "当前角色没有战斗原生配装，请先新建至少一套战斗配装。" });
          return;
        }
        this.setState({ mode: "loading", error: "", hint: "", items: [], inputText: "" });
        let clipText = "";
        let clipReason = "";
        if (typeof navigator?.clipboard?.readText === "function") {
          try {
            clipText = await navigator.clipboard.readText();
            if (!clipText || !clipText.trim()) clipReason = "剪贴板为空，请粘贴导出内容或选择 .json 文件。";
          } catch (_) {
            clipReason = "未能自动读取剪贴板，请直接粘贴导出内容或选择 .json 文件。";
          }
        } else {
          clipReason = "当前环境不支持自动读取剪贴板，请粘贴导出内容或选择 .json 文件。";
        }
        if (!this.alive) return;
        if (clipText && clipText.trim()) {
          const ok = await this.parseAndPreview(clipText, { silentFallback: true });
          if (ok || !this.alive) return;
          this.setState({
            mode: "input",
            inputText: "",
            hint: "剪贴板中不是迷宫一键导入包，请粘贴内容或选择 .json 文件。",
            error: ""
          });
          return;
        }
        this.setState({ mode: "input", inputText: "", hint: clipReason, error: "" });
      }
      async parseAndPreview(text, { silentFallback = false } = {}) {
        const Batch = app.LabyrinthBatch;
        if (!Batch) {
          if (!silentFallback) this.setState({ error: "一键导入模块未就绪，请刷新游戏。" });
          return false;
        }
        let entries;
        try {
          entries = Batch.parseBundle(text);
        } catch (error) {
          if (!silentFallback) this.setState({ error: error.message });
          return false;
        }
        try {
          const scenesByParent = await app.Store.listByOwner(this.ownerKey());
          if (!this.alive) return false;
          const bindings = app.Adapter.labyrinthLoadoutBindings?.(this.props.owner) || {};
          const items = Batch.planMatches({
            entries,
            characterId: this.props.owner,
            combatLoadouts: this.combatLoadouts(),
            bindings,
            scenesByParent
          });
          this.setState({ mode: "preview", items, scenesByParent, error: "", hint: "" });
          return true;
        } catch (error) {
          if (!this.alive) return false;
          this.setState({ mode: "input", error: error.message || "读取现有子方案失败。" });
          return false;
        }
      }
      handleTargetChange = (rowId, nextIdRaw) => {
        const nextId = nextIdRaw ? Number(nextIdRaw) : null;
        const combatLoadoutById = new Map(this.combatLoadouts().map(lo => [lo.id, lo]));
        this.setState(prev => ({
          error: "",
          items: prev.items.map(item => {
            if (item.id !== rowId) return item;
            const evaluated = app.LabyrinthBatch.evaluateItem(item, nextId, {
              characterId: this.props.owner,
              combatLoadoutById,
              scenesByParent: prev.scenesByParent
            });
            return { ...item, ...evaluated, checked: evaluated.defaultChecked };
          })
        }));
      };
      handleToggle = (rowId, checked) => {
        this.setState(prev => ({
          error: "",
          items: prev.items.map(item => (item.id === rowId ? { ...item, checked } : item))
        }));
      };
      handleFileChange = async event => {
        const input = event.target;
        const file = input.files?.[0];
        input.value = "";
        if (!file) return;
        if (file.size > 5000000) {
          this.setState({ error: "文件超过 5 MB，未读取。" });
          return;
        }
        try {
          const text = await file.text();
          if (!this.alive) return;
          this.setState({ inputText: text, error: "" });
          await this.parseAndPreview(text);
        } catch (_) {
          if (this.alive) this.setState({ error: "无法读取所选文件，请重试。" });
        }
      };
      handleCommit = async () => {
        if (this.state.busy) return;
        this.setState({ busy: true, error: "" });
        try {
          const combatLoadoutById = new Map(this.combatLoadouts().map(lo => [lo.id, lo]));
          const result = await app.LabyrinthBatch.applyPlan({
            owner: this.ownerKey(),
            characterId: this.props.owner,
            items: this.state.items,
            combatLoadoutById
          });
          if (!this.alive) return;
          this.props.onImported?.(result);
        } catch (error) {
          if (this.alive) this.setState({ error: error.message || "一键导入失败，请重试。" });
        } finally {
          if (this.alive) this.setState({ busy: false });
        }
      };
      render() {
        const { mode, inputText, hint, error, busy, items } = this.state;
        const combat = this.combatLoadouts();
        const conflicts = mode === "preview" ? app.LabyrinthBatch.findCheckedConflicts(items) : new Set();
        const checkedItems = items.filter(item => item.checked);
        const replaceCount = checkedItems.filter(item => item.status === "replace").length;
        const createCount = checkedItems.filter(item => item.status === "create").length;
        const unchangedCount = items.filter(item => item.status === "unchanged").length;

        const summaryParts = [];
        if (replaceCount) summaryParts.push(`将替换 ${replaceCount} 项`);
        if (createCount) summaryParts.push(`将新建 ${createCount} 项`);
        if (unchangedCount) summaryParts.push(`已一致 ${unchangedCount} 项`);
        const summaryText = conflicts.size
          ? "存在多个勾选项指向同一配装的同名子方案，请调整后再导入。"
          : summaryParts.length ? summaryParts.join(" · ") : "未勾选要导入的子方案";

        return h("section", {
          className: "mwi-lab-import-panel",
          "data-mwi-lab-batch-panel": "",
          "aria-label": "迷宫子方案一键导入"
        },
          h("div", { className: "mwi-lab-import-head" },
            h("strong", { className: "mwi-lab-import-title" }, "一键导入迷宫子方案"),
            h("div", { className: "mwi-lab-import-head-actions" },
              mode === "preview" && h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-ghost-btn",
                disabled: busy,
                onClick: () => this.setState({ mode: "input", error: "", hint: "可粘贴新的导出内容或选择 .json 文件。" })
              }, "重选来源"),
              h("button", {
                type: "button",
                className: "mwi-overview-button mwi-overview-icon-btn mwi-overview-ghost-btn",
                "aria-label": "关闭一键导入",
                title: "关闭",
                disabled: busy,
                onClick: () => this.props.onClose?.()
              }, "×"))),

          mode === "loading" && h("p", { className: "mwi-lab-import-hint", role: "status" }, "正在读取剪贴板…"),

          mode === "input" && h("div", { className: "mwi-lab-import-input-box" },
            hint && h("p", { className: "mwi-lab-import-hint" }, hint),
            h("textarea", {
              className: "mwi-lab-import-textarea",
              rows: 3,
              spellCheck: false,
              placeholder: "粘贴规划网站迷宫「一键导出」的内容，或点下方选择 .json 文件",
              value: inputText,
              disabled: busy,
              onChange: e => this.setState({ inputText: e.target.value, error: "" })
            }),
            h("div", { className: "mwi-lab-import-actions" },
              h("label", { className: "mwi-overview-button mwi-overview-ghost-btn mwi-lab-import-file-btn" },
                "选择文件",
                h("input", {
                  type: "file",
                  accept: ".json,application/json",
                  hidden: true,
                  disabled: busy,
                  onChange: this.handleFileChange
                })),
              h("div", { className: "mwi-lab-import-actions-right" },
                h("button", {
                  type: "button",
                  className: "mwi-overview-button mwi-overview-ghost-btn",
                  disabled: busy,
                  onClick: () => this.props.onClose?.()
                }, "取消"),
                h("button", {
                  type: "button",
                  className: "mwi-overview-button mwi-overview-primary",
                  disabled: busy || !inputText.trim(),
                  onClick: () => this.parseAndPreview(inputText)
                }, "解析预览")))),

          mode === "preview" && h("div", { className: "mwi-lab-import-preview" },
            h("ul", { className: "mwi-lab-import-list", "aria-label": "自动匹配预览" },
              items.map(item => {
                const canCheck = item.status === "replace" || item.status === "create" || item.status === "unchanged";
                const isConflict = item.checked && item.targetLoadoutId && conflicts.has(`${item.targetLoadoutId}\0${item.name}`);
                const badgeClass = isConflict
                  ? "is-danger"
                  : item.status === "replace" ? "is-replace"
                    : item.status === "create" ? "is-create"
                      : item.status === "unchanged" ? "is-unchanged"
                        : item.status === "unmatched" ? "is-warn" : "is-danger";
                const badgeText = isConflict ? "重复冲突" : item.statusText;
                const monsterSub = item.monsterNames?.length ? item.monsterNames.join("/") : "";
                const showMonsterSub = monsterSub && !item.name.includes(monsterSub);
                return h("li", {
                  key: item.id,
                  className: "mwi-lab-import-row" + (!item.checked ? " is-unchecked" : "")
                },
                  h("input", {
                    type: "checkbox",
                    className: "mwi-lab-import-check",
                    "aria-label": `导入 ${item.name}`,
                    checked: Boolean(item.checked),
                    disabled: busy || !canCheck,
                    onChange: e => this.handleToggle(item.id, e.target.checked)
                  }),
                  h("div", { className: "mwi-lab-import-name-col" },
                    h("span", { className: "mwi-lab-import-name", title: item.name }, item.name),
                    showMonsterSub && h("span", { className: "mwi-lab-import-monsters" }, monsterSub)),
                  h("select", {
                    className: "mwi-lab-import-select",
                    "aria-label": `${item.name} 的目标原生配装`,
                    value: item.targetLoadoutId ? String(item.targetLoadoutId) : "",
                    disabled: busy,
                    onChange: e => this.handleTargetChange(item.id, e.target.value)
                  },
                    h("option", { value: "" }, "选择目标战斗配装…"),
                    combat.map(lo => h("option", { key: lo.id, value: String(lo.id) }, lo.name))),
                  h("span", {
                    className: `mwi-lab-import-status ${badgeClass}`,
                    title: item.error || badgeText
                  }, badgeText));
              })),
            h("div", { className: "mwi-lab-import-footer" },
              h("span", {
                className: "mwi-lab-import-summary" + (conflicts.size ? " is-danger" : ""),
                role: "status"
              }, summaryText),
              h("div", { className: "mwi-lab-import-actions-right" },
                h("button", {
                  type: "button",
                  className: "mwi-overview-button mwi-overview-ghost-btn",
                  disabled: busy,
                  onClick: () => this.props.onClose?.()
                }, "取消"),
                h("button", {
                  type: "button",
                  className: "mwi-overview-button mwi-overview-primary",
                  disabled: busy || !checkedItems.length || conflicts.size > 0,
                  onClick: this.handleCommit
                }, busy ? "导入中…" : `确认导入 (${checkedItems.length})`)))),

          error && h("p", { className: "mwi-lab-import-error", role: "alert" }, error));
      }
    };
  }

  const componentsByReact = new WeakMap();
  function getComponents(React, NativePanel) {
    let byReact = componentsByReact.get(React);
    if (!byReact) {
      byReact = {
        SceneCount: makeSceneCount(React),
        BatchImportPanel: app.LabyrinthBatch ? makeBatchImportPanel(React) : null,
        panels: new WeakMap()
      };
      componentsByReact.set(React, byReact);
    }
    if (!byReact.BatchImportPanel && app.LabyrinthBatch) {
      byReact.BatchImportPanel = makeBatchImportPanel(React);
    }
    let entry = byReact.panels.get(NativePanel);
    if (!entry) {
      const Preview = app.makeVirtualPreview?.(React, NativePanel);
      entry = {
        BatchImportPanel: byReact.BatchImportPanel,
        VirtualPanel: app.makeVirtualPanel?.(React, Preview) || null,
        Card: makeCard(React, NativePanel, byReact.SceneCount)
      };
      byReact.panels.set(NativePanel, entry);
    }
    return entry;
  }

  function install(controller, panel, { React, codec, sprites }) {
    if (!(controller instanceof React.Component) || typeof controller.renderLoadout !== "function" ||
        typeof controller.renderMainView !== "function" || typeof controller.forceUpdate !== "function")
      throw Error("配装总览暂不兼容当前游戏组件，请更新脚本后刷新游戏。");
    const render = controller.render;
    const countTracker = getCountTracker();
    const { VirtualPanel, BatchImportPanel, Card } = getComponents(React, controller.constructor);
    const mounted = { panel, requirements: readRequirements(codec) };
    let alive = true;
    const safeForceUpdate = () => { if (alive) controller.forceUpdate(); };
    let collapsed = new Set(), collapsedOwner, collapseSaveFailed = false;
    let filterQuery = "", filterType = "all";
    let batchImportOpen = false, batchImportToken = 0, batchImportToast = "", batchImportToastTimer = null;
    let cachedIconsDict = null, cachedNativeIcons = null;
    const getCatalog = () => app.VirtualDraft.catalog(codec, sprites);
    const originalUnmount = controller.componentWillUnmount;
    controller.componentWillUnmount = function (...args) {
      alive = false;
      if (batchImportToastTimer) {
        clearTimeout(batchImportToastTimer);
        batchImportToastTimer = null;
      }
      if (activeScene?.controller === controller) activeScene = null;
      return originalUnmount?.apply(this, args);
    };
    const h = React.createElement;

    function changeCollapsed(owner, change) {
      const { characterInfo, characterLoadoutDict } = controller.props;
      if (!showGrid || owner !== collapsedOwner || owner !== characterInfo?.characterID) return;
      if (!collapseSaveFailed) collapsed = readCollapsed(owner) ?? collapsed;
      change(collapsed);
      if (activeScene?.controller === controller && collapsed.has(activeScene.id)) activeScene = null;
      for (const id of collapsed) if (!Object.hasOwn(characterLoadoutDict, id)) collapsed.delete(id);
      try {
        root.localStorage.setItem(collapseKey(owner), JSON.stringify([...collapsed]));
        collapseSaveFailed = false;
      } catch (_) { collapseSaveFailed = true; }
      controller.forceUpdate();
    }

    function currentCard(owner, id, element, change) {
      const { props, state } = controller;
      return showGrid && state.selectedCharacterLoadoutId === null && owner === props.characterInfo?.characterID &&
        props.characterLoadoutDict?.[id]?.id === id && change?.id === id &&
        element.isConnected && mounted.panel.contains(element) && element.getClientRects().length;
    }

    function sendSlot(owner, id, element, change) {
      if (collapsed.has(id) || !currentCard(owner, id, element, change) || !slotTypes.has(change.slotType) ||
          typeof controller.props.updateLoadoutSlotHandler !== "function") return false;
      controller.props.updateLoadoutSlotHandler(change);
      return true;
    }

    function sendOptions(owner, id, element, change) {
      const { props } = controller;
      if (collapsed.has(id) || !currentCard(owner, id, element, change) || typeof props.updateLoadoutHandler !== "function" ||
          change.name !== props.characterLoadoutDict[id].name ||
          ![change.isDefault, change.suppressValidation, change.useExactEnhancement].every(value => typeof value === "boolean")) return false;
      props.updateLoadoutHandler(change);
      return true;
    }

    function openCardPanel(owner, id, element) {
      if (!element || !currentCard(owner, id, element, { id })) return;
      const closing = activeScene?.controller === controller && activeScene.owner === owner && activeScene.id === id;
      activeScene = closing ? null : { controller, owner, id, element };
      if (closing) controller.forceUpdate();
      else changeCollapsed(owner, ids => ids.delete(id));
    }

    function renderOverview(native) {
      const main = child(React, native, "mainView"), list = child(React, main, "characterLoadouts");
      if (!list) throw Error("配装总览未能识别当前列表，请更新脚本后刷新游戏。");
      const { props } = controller, owner = props.characterInfo?.characterID;
      if (!Number.isSafeInteger(owner) || owner <= 0 || typeof props.updateLoadoutSlotHandler !== "function")
        throw Error("配装总览所需数据尚未就绪，请重新打开配装页。");
      const rows = children(React, list);
      if (!rows.length && !VirtualPanel) return native;
      if (collapsedOwner !== owner) {
        collapsed = readCollapsed(owner) ?? new Set();
        collapsedOwner = owner;
        collapseSaveFailed = false;
        filterQuery = "";
        filterType = "all";
        batchImportOpen = false;
        batchImportToast = "";
      }
      const cards = rows.map(row => {
        const id = row.props?.["data-loadout-id"], loadout = props.characterLoadoutDict[id];
        if (!Number.isSafeInteger(id) || loadout?.id !== id || typeof loadout.name !== "string" ||
            typeof row.props.onClick !== "function") throw Error("配装列表结构已变化");
        const overviewCollapsed = collapsed.has(id);
        const isCardActive = activeScene?.controller === controller && activeScene.owner === owner && activeScene.id === id;
        return h(Card, {
          key: `${owner}:${id}`, id, name: loadout.name, actionType: loadout.actionTypeHrid || "", overviewCollapsed,
          icon: children(React, row)[1],
          countTracker,
          toggleScenes: element => openCardPanel(owner, id, element),
          toggleCard: () => changeCollapsed(owner, ids => {
            if (overviewCollapsed) ids.delete(id);
            else ids.add(id);
          }),
          nativeProps: {
            ...props,
            overviewId: id,
            overviewRequirements: mounted.requirements,
            overviewContentId: `mwi-loadout-content-${owner}-${id}`,
            overviewScenesOpen: isCardActive,
            overviewCanUpdateOptions: typeof props.updateLoadoutHandler === "function"
          },
          sendSlot: (element, change) => sendSlot(owner, id, element, change),
          sendOptions: (element, change) => sendOptions(owner, id, element, change)
        });
      });

      const hasCombat = cards.some(card => card.props.actionType === "/action_types/combat");
      const hasLife = cards.some(card => card.props.actionType !== "/action_types/combat");
      const query = filterQuery.trim().toLowerCase();
      const filtering = Boolean(query || filterType !== "all");
      const visibleCards = !filtering ? cards : cards.filter(card => {
        if (filterType === "combat" && card.props.actionType !== "/action_types/combat") return false;
        if (filterType === "life" && card.props.actionType === "/action_types/combat") return false;
        return !query || card.props.name.toLowerCase().includes(query);
      });

      const switchView = nextGrid => {
        if (showGrid === nextGrid) return;
        showGrid = nextGrid;
        activeScene = null;
        controller.forceUpdate();
      };
      const segmented = h("div", { key: "mwi-overview-segmented", className: "mwi-overview-segmented", role: "group", "aria-label": "配装视图" },
        h("button", {
          key: "mwi-overview-mode-grid", type: "button",
          className: "mwi-overview-seg-btn" + (showGrid ? " is-active" : ""),
          "aria-pressed": showGrid,
          onClick: () => switchView(true)
        }, "配装总览"),
        h("button", {
          key: "mwi-overview-toggle", type: "button",
          className: "mwi-overview-seg-btn" + (!showGrid ? " is-active" : ""),
          "aria-pressed": !showGrid,
          onClick: () => switchView(false)
        }, "原生列表"));

      const filterControls = showGrid && cards.length >= 2 && h("div", { key: "mwi-overview-filter", className: "mwi-overview-filter" },
        h("div", { className: "mwi-overview-search" + (filterQuery ? " has-value" : "") },
          h("svg", {
            className: "mwi-overview-search-icon", width: 13, height: 13, viewBox: "0 0 16 16",
            fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", strokeLinejoin: "round",
            "aria-hidden": true
          },
            h("path", { d: "M7.25 12.25a5 5 0 1 0 0-10 5 5 0 0 0 0 10ZM13.75 13.75l-2.9-2.9" })),
          h("input", {
            key: "mwi-overview-search-input",
            type: "search",
            className: "mwi-overview-search-input",
            "aria-label": "搜索配装名称",
            placeholder: "搜索配装…",
            value: filterQuery,
            onKeyDown: e => {
              if (e.key === "Escape") {
                if (filterQuery) { filterQuery = ""; controller.forceUpdate(); }
                e.currentTarget?.blur?.();
              }
            },
            onChange: e => { filterQuery = e.target.value; controller.forceUpdate(); }
          }),
          filterQuery && h("button", {
            type: "button",
            className: "mwi-overview-search-clear",
            "aria-label": "清除搜索",
            onClick: () => { filterQuery = ""; controller.forceUpdate(); }
          }, "×")),
        hasCombat && hasLife && h("div", { className: "mwi-overview-filter-tabs", role: "group", "aria-label": "筛选配装类型" },
          [["all", "全部"], ["combat", "战斗"], ["life", "生活"]].map(([key, label]) => h("button", {
            key, type: "button",
            className: "mwi-overview-filter-tab" + (filterType === key ? " is-active" : ""),
            "aria-pressed": filterType === key,
            onClick: () => { filterType = key; controller.forceUpdate(); }
          }, label))));

      const allCollapsed = visibleCards.length > 0 && visibleCards.every(card => collapsed.has(card.props.id));
      const toggleAll = showGrid && visibleCards.length > 0 && h("button", {
        key: "mwi-overview-toggle-all", type: "button", className: "mwi-overview-button mwi-overview-ghost-btn",
        onClick: () => changeCollapsed(owner, ids => {
          for (const card of visibleCards) {
            if (allCollapsed) ids.delete(card.props.id);
            else ids.add(card.props.id);
          }
        })
      }, allCollapsed ? "全部展开" : "全部收起");

      const batchImportBtn = BatchImportPanel && h("button", {
        key: "mwi-overview-lab-import",
        type: "button",
        className: "mwi-overview-button" + (batchImportOpen ? " mwi-overview-scenes-active" : ""),
        "aria-expanded": batchImportOpen,
        onClick: () => {
          batchImportOpen = !batchImportOpen;
          if (batchImportOpen) {
            batchImportToken++;
            batchImportToast = "";
          }
          controller.forceUpdate();
        }
      }, "一键导入");

      const toolbar = h("div", { key: "mwi-overview-toolbar", className: "mwi-overview-toolbar" },
        segmented,
        filterControls,
        h("div", { className: "mwi-overview-toolbar-right" },
          batchImportBtn,
          toggleAll),
        showGrid && collapseSaveFailed && h("span", { className: "mwi-overview-toolbar-note", role: "status" }, "折叠状态未能保存，刷新后可能恢复之前的状态。"));

      const batchDrawer = batchImportOpen && BatchImportPanel && h(BatchImportPanel, {
        key: `lab-batch-${owner}`,
        owner,
        nativeProps: props,
        openToken: batchImportToken,
        onClose: () => {
          batchImportOpen = false;
          controller.forceUpdate();
        },
        onImported: result => {
          batchImportOpen = false;
          const parts = [];
          if (result.replaced) parts.push(`替换 ${result.replaced} 项`);
          if (result.created) parts.push(`新建 ${result.created} 项`);
          if (result.skipped) parts.push(`跳过 ${result.skipped} 项`);
          batchImportToast = parts.length ? `一键导入完成：${parts.join("，")}` : "所有勾选项已一致，无需更新";
          clearTimeout(batchImportToastTimer);
          batchImportToastTimer = setTimeout(() => {
            batchImportToastTimer = null;
            batchImportToast = "";
            safeForceUpdate();
          }, 4200);
          safeForceUpdate();
        }
      });

      const batchToastNode = !batchImportOpen && batchImportToast && h("p", {
        key: "mwi-lab-import-toast",
        className: "mwi-lab-import-toast",
        role: "status"
      }, batchImportToast);

      const gridContent = visibleCards.length
        ? h("div", { key: "mwi-overview-grid", [marker]: "" }, visibleCards)
        : h("div", { key: "mwi-overview-empty", className: "mwi-overview-empty-filter", role: "status" },
            h("span", null, "没有匹配的配装"),
            h("button", {
              type: "button", className: "mwi-overview-button",
              onClick: () => { filterQuery = ""; filterType = "all"; controller.forceUpdate(); }
            }, "清除筛选"));

      const mainChildren = children(React, main).flatMap(entry => !hasClass(entry, "characterLoadouts") ? [entry] : [toolbar,
        batchDrawer, batchToastNode, showGrid ? gridContent : entry].filter(Boolean));
      if (VirtualPanel) {
        if (cachedIconsDict !== props.characterLoadoutDict || !cachedNativeIcons) {
          cachedIconsDict = props.characterLoadoutDict;
          cachedNativeIcons = Object.fromEntries(rows.map(row => [
            props.characterLoadoutDict[row.props["data-loadout-id"]].actionTypeHrid || "",
            children(React, row)[1]
          ]));
        }
        mainChildren.push(h(VirtualPanel, {
          key: "virtual-" + owner,
          owner,
          nativeProps: props,
          getCatalog,
          nativeIcons: cachedNativeIcons
        }));
      }
      const updatedMain = React.cloneElement(main, null, mainChildren);
      return React.cloneElement(native, null, children(React, native)
        .map(entry => hasClass(entry, "mainView") ? updatedMain : entry));
    }

    if (typeof render !== "function") throw Error("配装总览暂不兼容当前游戏组件，请更新脚本后刷新游戏。");
    controller.render = function () {
      const native = render.call(this);
      if (this.state.selectedCharacterLoadoutId !== null) return native;
      try {
        const result = renderOverview(native);
        mounted.failure = "";
        return result;
      } catch (_) {
        mounted.failure = "配装总览未能显示，已保留原生列表。请更新脚本后刷新游戏。";
        return native;
      }
    };
    installed.set(controller, mounted);
    controller.forceUpdate();
  }

  function sync() {
    let panel;
    try {
      panel = app.Adapter.visibleLoadoutPanel();
      if (!panel) return;
      if (!panel.querySelector('[class*="LoadoutsPanel_mainView__"]')) { notice(panel, ""); return; }
      const controller = app.Adapter.loadoutController(panel);
      if (!controller) { notice(panel, "配装总览尚未读取到游戏组件，请重新打开配装页。"); return; }
      const prior = installed.get(controller);
      if (prior) { prior.panel = panel; notice(panel, prior.failure || ""); }
      else if (controller.state.selectedCharacterLoadoutId === null) {
        const game = gameRuntime();
        if (game) { install(controller, panel, game); notice(panel, installed.get(controller)?.failure || ""); }
        else notice(panel, "配装总览未能访问游戏组件，请确认脚本管理器允许脚本在游戏页面运行，再刷新游戏。");
      }
    } catch (_) {
      if (panel) notice(panel, "配装总览初始化失败，已保留原生列表。请更新脚本后刷新游戏。");
    }
  }

  function start() {
    if (document.getElementById("mwi-loadout-overview-style")) return;
    const style = document.createElement("style");
    style.id = "mwi-loadout-overview-style";
    style.textContent = css;
    document.head.append(style);
  }

  function clientData() {
    try {
      const parsed = getParsedClientData(gameRuntime()?.codec);
      if (!parsed) return null;
      return {
        items: parsed.itemDetailMap || null,
        abilities: parsed.abilityDetailMap || null,
        comparators: parsed.combatTriggerComparatorDetailMap || null
      };
    } catch (_) { return null; }
  }
  function itemDetails() {
    return clientData()?.items || null;
  }
  function hasActiveScene() {
    return Boolean(activeScene && showGrid);
  }

  app.Overview = Object.freeze({ start, sync, currentScene, hasActiveScene, itemDetails, clientData });
})(globalThis);

// ---- planner-game-reader.js ----
// Generated from the planning assistant's web/game-reader.js by scripts/sync-plugin-game-reader.mjs.
(function () {
  "use strict";
  const userscriptPage = typeof unsafeWindow === "undefined" ? globalThis : unsafeWindow;
  const pageWindow = userscriptPage.wrappedJSObject || userscriptPage;
  function mixedCombatSlots(rows, category) {
    const result = { food: Array(3).fill(null), drinks: Array(3).fill(null) };
    const pending = [];
    for (const item of rows) {
      const id = typeof item === "string" ? item : (item?.itemHrid ?? item?.hrid);
      const field = category(id);
      if (!field) continue;
      const slots = result[field];
      const index = item?.slotIndex;
      if (Number.isInteger(index) && index >= 0 && index < 3) slots[index] = id;
      else pending.push({ slots, id });
    }
    for (const { slots, id } of pending) {
      const index = slots.indexOf(null);
      if (index >= 0) slots[index] = id;
    }
    return result;
  }
  var KNOWN_HRIDS = {},
    UNIQUE_TO_BUFF = {};
  for (const [u, k, base, step] of [
    ["experience", "experience", 0.2, 0.005],
    ["combat", "combat_drop_quantity", 0.2, 0.005],
    ["gathering", "gathering_quantity", 0.2, 0.005],
    ["production", "production_efficiency", 0.14, 0.003],
    ["enhancing", "enhancing_speed", 0.2, 0.005]
  ]) {
    const hrid = (KNOWN_HRIDS[k] = "/community_buff_types/" + k);
    UNIQUE_TO_BUFF["/buff_uniques/" + u + "_community_buff"] = { hrid, base, step };
  }
  var ALLOWED_SLOTS = new Set(
    "head,body,legs,feet,hands,weapon,off_hand,pouch,back,neck,earrings,ring,charm,belt".split(",")
  );
  var ks = new Set([...ALLOWED_SLOTS, "trinket"]);
  var MONSTER_TAILS =
    "cyclops,dryad,frost_sniper,giant_mantis,giant_scorpion,mimic,pyre_hunter,salamander,shadow_archer,siren".split(
      ","
    );
  var LIFE_SKILL_TAILS =
    "milking,foraging,woodcutting,cheesesmithing,crafting,tailoring,cooking,brewing,alchemy,enhancing".split(",");
  var upgradeFieldMap =
    "damage:CombatDamage,attack_speed:AttackSpeed,cast_speed:CastSpeed,critical_rate:CriticalRate,experience:Experience,skilling_speed:SkillActionSpeed,skilling_efficiency:SkillingEfficiency,skilling_success:SkillingSuccess,skilling_double_progress:SkillingDoubleProgress"
      .split(",")
      .map((p) => {
        const [k, f] = p.split(":");
        return [k, "labyrinth" + f + "Level"];
      });
  var TIER_KEYS = "beginner,novice,adept,veteran,elite,champion".split(",");
  var achTierSet = new Set(TIER_KEYS);
  var achRe = /^\/buff_uniques\/achievement_(beginner|novice|adept|veteran|elite|champion)_/;
  var shRe = /^\/guild_buffs\/([a-z0-9_]+)_(?:combat|skilling)$/;
  var shaK = (() => {
    const k = [];
    for (let n = 2; k.length < 64; n++) {
      let p = 1;
      for (let d = 2; d * d <= n; d++)
        if (n % d === 0) {
          p = 0;
          break;
        }
      if (p) k.push(Math.floor((Math.cbrt(n) % 1) * 4294967296));
    }
    return k;
  })();
  var mEnc = mEnc || null,
    mFib = mFib || null,
    mNod = mNod || null,
    mPrf = mPrf || new Map();

  function plannerCharacterName(character) {
    return (
      [
        character?.characterName,
        character?.name,
        character?.displayName,
        character?.playerName,
        character?.character?.name,
        character?.character?.characterName,
        character?.player?.name
      ]
        .find((name) => typeof name === "string" && name.trim())
        ?.trim()
        .slice(0, 64) || ""
    );
  }

  function gameFibers(element) {
    const node = element?.wrappedJSObject || element;
    return node
      ? Object.getOwnPropertyNames(node)
          .filter((key) => /^__react(?:Fiber|Container|InternalInstance)\$/.test(key))
          .map((key) => node[key])
      : [];
  }

  function findMwiGameState(lang = globalThis.document?.documentElement?.lang) {
    const english = /^en(?:-|$)/i.test(lang || "");
    const host = String(location.hostname || "")
      .toLowerCase()
      .replace(/^www\./, "");
    if (location.protocol !== "https:" || !/^(?:test\.)?milkywayidle(?:cn)?\.com$/.test(host))
      throw Error(english ? "Open this bookmark on a Milky Way Idle game page." : "请在银河奶牛游戏页面读取。");
    const doc = pageWindow.document || document;
    const characterOf = (s) => s?.character ?? s?.characterDTO ?? s?.characterInfo;
    const valid = (fiber) => {
      const s = fiber?.stateNode?.state;
      return characterOf(s)?.id &&
        !s.isLoading &&
        !s.isFullDisconnected &&
        s.characterItemMap &&
        (s.characterSkillMap || s.characterSkills)
        ? s
        : null;
    };
    let state;
    const cf = mFib?.deref?.();
    if (cf && !(mNod?.deref?.()?.isConnected === true && (state = valid(cf)))) mFib = mNod = null;
    const cache = (f, n) => {
      if (typeof WeakRef < "u" && n?.isConnected === true) {
        mFib = new WeakRef(f);
        mNod = new WeakRef(n);
      }
    };
    if (!state) {
      for (const node of doc.querySelectorAll('[class*="GamePage_gamePage"], [class^="GamePage"]')) {
        for (let f of gameFibers(node)) {
          for (let depth = 0; f && depth < 64; depth++, f = f.return)
            if ((state = valid(f))) {
              cache(f, node);
              break;
            }
          if (state) break;
        }
        if (state) break;
      }
    }
    for (const game of state ? [] : [pageWindow.mwiHelper?.game, pageWindow.mwi?.game]) {
      state = valid({ stateNode: { state: game?.state ?? game } });
      if (state) break;
    }
    if (!state) {
      const root = doc.getElementById("root"),
        rawRoot = root?.wrappedJSObject || root,
        seen = new Set();
      const queue = [
        ...gameFibers(root),
        rawRoot?._reactRootContainer,
        rawRoot?._reactRootContainer?._internalRoot
      ].filter(Boolean);
      if (!queue.length && doc.querySelectorAll) {
        for (const el of doc.querySelectorAll("div")) {
          const c = (el?.wrappedJSObject || el)?._reactRootContainer;
          if (c) queue.push(c);
        }
      }
      for (let i = 0; i < queue.length && seen.size < 50000; i++) {
        const f = queue[i];
        if (!f || seen.has(f)) continue;
        seen.add(f);
        if ((state = valid(f))) {
          cache(f, root);
          break;
        }
        for (const n of [f.child, f.sibling, f.current, f.stateNode?.current]) if (n) queue.push(n);
      }
    }
    if (!state)
      throw Error(
        english
          ? "Wait until your character and inventory are visible on the game page, then try again."
          : "角色数据还没加载好。进入游戏主页，等人物和背包显示后再读取。"
      );
    return { host, state, character: characterOf(state) };
  }

  function isGameMap(value) {
    return typeof value?.get === "function" && typeof value?.entries === "function";
  }

  function hasGameEntries(value) {
    return isGameMap(value) ? value.size > 0 : Object.keys(value || {}).length > 0;
  }

  function gameEntry(value, key) {
    return isGameMap(value) ? (value.get(key) ?? value.get(String(key))) : value?.[key];
  }

  function gameEntries(value, numericKeys = false) {
    if (isGameMap(value)) return [...value.entries()];
    if (numericKeys && Array.isArray(value)) return value.map((v, i) => [i, v]);
    return Object.entries(value || {});
  }

  function extractLiveCommunityBuffs(state, character) {
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const byHrid = new Map();
    const record = (rawHrid, level, expireTime = null) => {
      const tail = String(rawHrid || "")
        .split("/")
        .pop();
      const hrid = KNOWN_HRIDS[tail] || (String(rawHrid || "").startsWith("/community_buff_types/") ? rawHrid : null);
      const lv = num(level);
      if (!hrid || !(lv > 0)) return;
      const prev = byHrid.get(hrid);
      if (!prev || lv > prev.level) {
        byHrid.set(hrid, {
          hrid,
          level: Math.min(20, Math.round(lv)),
          expireTime: expireTime || prev?.expireTime || null
        });
      }
    };

    for (const key of ["communityBuffs", "activeCommunityBuffs", "communityBuffMap", "communityBuffDict"]) {
      const src = state?.[key];
      if (!src) continue;
      for (const [k, v] of gameEntries(src, true)) {
        if (!v) continue;
        if (typeof v === "number") {
          record(k, v);
        } else if (typeof v === "object") {
          const exp = v.expireTime || v.expiresAt || v.endTime || null;
          if (exp && typeof exp === "string") {
            const ts = Date.parse(exp);
            if (Number.isFinite(ts) && ts <= Date.now()) continue;
          }
          record(v.hrid || v.communityBuffTypeHrid || v.typeHrid || k, v.level ?? v.currentLevel ?? v.buffLevel, exp);
        }
      }
    }

    const actMap =
      state?.communityActionTypeBuffsDict || state?.communityActionTypeBuffsMap || state?.communityActionTypeBuffs;
    if (actMap) {
      for (const [, list] of gameEntries(actMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          if (!b || typeof b !== "object") continue;
          const spec = UNIQUE_TO_BUFF[b.uniqueHrid];
          if (!spec) continue;
          if (b.level > 0) {
            record(spec.hrid, b.level, b.expireTime || null);
          } else {
            const boost = num(b.flatBoost) ?? num(b.ratioBoost) ?? 0;
            if (boost >= spec.base - 1e-4) {
              const derived = Math.max(1, Math.min(20, Math.round((boost - spec.base) / spec.step) + 1));
              record(spec.hrid, derived, b.expireTime || null);
            }
          }
        }
      }
    }

    let mooPass = null;
    const mpMap = state?.mooPassActionTypeBuffsDict || state?.mooPassActionTypeBuffsMap || state?.mooPassBuffsMap;
    if (mpMap != null) mooPass = gameEntries(mpMap, true).some(([, v]) => Array.isArray(v) && v.length > 0);
    if (mooPass === null && Array.isArray(state?.mooPassBuffs)) mooPass = state.mooPassBuffs.length > 0;
    if (mooPass === null) {
      for (const src of [state, state?.characterInfo, character, state?.user, state?.account]) {
        const exp = src?.mooPassExpireTime || src?.mooPassExpiresAt;
        if (typeof exp === "string" && exp) {
          const ts = Date.parse(exp);
          if (Number.isFinite(ts)) {
            mooPass = ts > Date.now();
            break;
          }
        } else if (typeof src?.hasMooPass === "boolean") {
          mooPass = src.hasMooPass;
          break;
        }
      }
    }

    const doc = pageWindow.document || (typeof document < "u" ? document : null);
    if ((byHrid.size === 0 || mooPass === null) && doc?.querySelectorAll) {
      const icons =
        doc.querySelectorAll('[class*="Header_"] svg use,[class*="Buff"] svg use,[class*="buff"] svg use') || [];
      for (const useEl of icons) {
        if (typeof useEl?.getAttribute !== "function") continue;
        const href = String(useEl.getAttribute("href") || useEl.getAttribute("xlink:href") || "");
        if (!href) continue;
        const container =
          (typeof useEl.closest === "function" &&
            useEl.closest('[class*="Buff"], [class*="buff"], [class*="Header_"]')) ||
          useEl.parentElement?.parentElement;
        if (!container) continue;
        const text = (container.textContent || "").trim();
        if (mooPass === null && /moo_pass/i.test(href)) {
          if (
            /\d+\s*[dhm秒分时天]/i.test(text) ||
            (typeof container.closest === "function" && container.closest('[class*="Header"]'))
          ) {
            mooPass = true;
          }
        }
        const lvMatch = text.match(/Lv\.?\s*(\d{1,2})/i);
        if (lvMatch) {
          for (const [key, hrid] of Object.entries(KNOWN_HRIDS)) {
            if (href.includes("#" + key) || href.endsWith("/" + key)) {
              record(hrid, Number(lvMatch[1]));
            }
          }
        }
      }
    }

    return {
      schema: "mwi-community-buffs-live-v1",
      observedAt: Date.now(),
      mooPass: mooPass === null ? false : Boolean(mooPass),
      buffs: [...byHrid.values()]
    };
  }

  function parseGameWearable(raw) {
    if (typeof raw === "string") {
      const parts = raw.split("::");
      if (parts.length < 4) return null;
      return { locationHrid: parts[1], itemHrid: parts[2], enhancementLevel: Number(parts[3]) || 0 };
    }
    if (raw?.itemHrid)
      return {
        locationHrid: raw.itemLocationHrid,
        itemHrid: raw.itemHrid,
        enhancementLevel: Number(raw.enhancementLevel) || 0
      };
    return null;
  }

  function copyGameTriggers(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t?.dependencyHrid && t.conditionHrid && t.comparatorHrid)
      .map((t) => ({
        dependencyHrid: String(t.dependencyHrid),
        conditionHrid: String(t.conditionHrid),
        comparatorHrid: String(t.comparatorHrid),
        value: Number.isFinite(Number(t.value)) ? Number(t.value) : 0
      }));
  }

  function isGameItemHrid(value) {
    return /^\/items\/[a-z0-9_]+$/.test(value);
  }

  function readCombatSlots(abilityAt, food, drinks, abilityRules, supplyRules, preset = false) {
    const setup = {},
      triggerMap = {};
    const hasRuleMap = (map) => Boolean(map && typeof map === "object" && !Array.isArray(map));
    const saveRules = (id, map) => {
      const rules = gameEntry(map, id);
      if (preset || hasRuleMap(map) || Array.isArray(rules)) triggerMap[id] = copyGameTriggers(rules);
    };
    if (abilityAt) {
      setup.abilities = Array.from({ length: 5 }, (_, i) => {
        const ability = abilityAt(i + 1);
        const id = ability?.abilityHrid;
        if (!/^\/abilities\/[a-z0-9_]+$/.test(id)) return null;
        saveRules(id, abilityRules);
        return ability;
      });
    }
    for (const [field, rows] of [
      ["food", food],
      ["drinks", drinks]
    ]) {
      if (!rows) continue;
      const byIdx =
        Array.isArray(rows) &&
        rows.some(
          (r) => r && typeof r === "object" && Number.isInteger(r.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3
        );
      if (byIdx) {
        const slots = Array(3).fill(null),
          rest = [];
        for (const r of rows) {
          const id = typeof r === "string" ? r : r?.itemHrid;
          if (!isGameItemHrid(id)) continue;
          if (Number.isInteger(r?.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3) slots[r.slotIndex] = id;
          else rest.push(id);
        }
        for (const id of rest) {
          const i = slots.indexOf(null);
          if (i >= 0) slots[i] = id;
        }
        for (const id of slots) if (id) saveRules(id, supplyRules);
        setup[field] = slots;
      } else {
        setup[field] = Array.from({ length: 3 }, (_, i) => {
          const row = gameEntry(rows, i);
          const id = typeof row === "string" ? row : row?.itemHrid;
          if (!isGameItemHrid(id)) return null;
          saveRules(id, supplyRules);
          return id;
        });
      }
    }
    if (setup.abilities || setup.food || setup.drinks) {
      return preset || abilityRules || supplyRules || Object.keys(triggerMap).length ? { ...setup, triggerMap } : setup;
    }
  }

  function readNativeLoadoutPanel(characterId) {
    const doc = pageWindow.document || document;
    let empty;
    for (const element of doc.querySelectorAll('[class*="LoadoutsPanel"], [class*="SkillActionDetail"]')) {
      for (const first of gameFibers(element)) {
        for (let fiber = first, depth = 0; fiber && depth < 80; fiber = fiber.return, depth++) {
          const { stateNode, memoizedProps } = fiber;
          for (const source of [stateNode?.state, stateNode?.props, memoizedProps]) {
            const owner =
              source?.character?.id ?? source?.characterInfo?.characterID ?? source?.characterInfo?.characterId;
            const loadouts = source?.characterLoadoutDict ?? source?.characterLoadoutMap;
            if (Number(owner) !== Number(characterId) || source?.isLoading || source?.isFullDisconnected || !loadouts)
              continue;
            if (hasGameEntries(loadouts)) return loadouts;
            empty = loadouts;
          }
        }
      }
    }
    return empty;
  }

  function sanitizeGameTalisman(raw, fallbackId = null, overrideSlotIndex = null) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const rawType = typeof raw.talismanTypeHrid === "string" ? raw.talismanTypeHrid.trim() : "";
    const talismanTypeHrid = /^\/talisman_types\/[a-z0-9_]+$/.test(rawType) ? rawType : "/talisman_types/combat";
    const rawSlot = overrideSlotIndex != null ? overrideSlotIndex : raw.slotIndex;
    const slotNum = Number(rawSlot ?? 0);
    const slotIndex = Number.isInteger(slotNum) && slotNum >= 0 && slotNum <= 6 ? slotNum : 0;
    const modifiers = [];
    // Strictly read active modifiers only; ignore unconfirmed reroll pendingModifiers.
    for (const m of Array.isArray(raw.modifiers) ? raw.modifiers : []) {
      if (modifiers.length >= 8) break;
      const hrid = typeof m?.hrid === "string" ? m.hrid.trim() : "";
      if (!/^\/talisman_modifiers\/[a-z0-9_]+$/.test(hrid)) continue;
      const g = Number(m.grade ?? 1);
      const grade = Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1;
      modifiers.push({ hrid, grade });
    }
    const idNum = Number(raw.id ?? fallbackId);
    return {
      ...(Number.isSafeInteger(idNum) && idNum > 0 ? { id: idNum } : {}),
      talismanTypeHrid,
      slotIndex,
      modifiers
    };
  }

  function extractCharacterTalismans(state) {
    const rawMap = state?.characterTalismanMap ?? state?.characterTalismanDict ?? state?.characterTalismans;
    const talismanById = new Map();
    if (rawMap == null || typeof rawMap !== "object") {
      return { talismanById, talismans: [], slottedTalismans: [], hasSource: false };
    }
    const talismans = [];
    const slottedBySlot = new Map();
    for (const [key, raw] of gameEntries(rawMap, true)) {
      const clean = sanitizeGameTalisman(raw, key);
      if (!clean) continue;
      if (clean.id) talismanById.set(clean.id, clean);
      talismans.push(clean);
      if (clean.slotIndex >= 1 && clean.slotIndex <= 6 && !slottedBySlot.has(clean.slotIndex)) {
        slottedBySlot.set(clean.slotIndex, {
          ...(clean.id ? { id: clean.id } : {}),
          talismanTypeHrid: clean.talismanTypeHrid,
          slotIndex: clean.slotIndex,
          modifiers: clean.modifiers.map((m) => ({ ...m }))
        });
      }
    }
    const slottedTalismans = [...slottedBySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    return { talismanById, talismans, slottedTalismans, hasSource: true };
  }

  function resolveLoadoutTalismans(talismanIdMap, talismanById, directSlotted = null) {
    if (talismanIdMap != null && typeof talismanIdMap === "object") {
      const bySlot = new Map();
      for (const [slotKey, rawTid] of gameEntries(talismanIdMap, true)) {
        const slotIndex = Number(slotKey);
        const tid = Number(rawTid);
        if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 6 || bySlot.has(slotIndex)) continue;
        if (!Number.isSafeInteger(tid) || tid <= 0) continue;
        const hit = talismanById?.get(tid);
        if (!hit) continue;
        bySlot.set(slotIndex, {
          talismanTypeHrid: hit.talismanTypeHrid,
          slotIndex,
          modifiers: hit.modifiers.map((m) => ({ ...m }))
        });
      }
      return [...bySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    }
    if (Array.isArray(directSlotted)) {
      const bySlot = new Map();
      for (const row of directSlotted) {
        const clean = sanitizeGameTalisman(row);
        if (!clean || clean.slotIndex < 1 || clean.slotIndex > 6 || bySlot.has(clean.slotIndex)) continue;
        bySlot.set(clean.slotIndex, {
          talismanTypeHrid: clean.talismanTypeHrid,
          slotIndex: clean.slotIndex,
          modifiers: clean.modifiers
        });
      }
      return [...bySlot.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    }
    return undefined;
  }

  function extractGameLoadouts(source, items, abilities, talismanById = null, globalTriggerDict = null) {
    if (!source || typeof source !== "object") return undefined;
    const ca = "/action_types/combat";
    const lv = new Map((abilities || []).map((r) => [r.abilityHrid, r.level]));
    const best = new Map();
    for (const { itemHrid: h, itemLocationHrid: l, enhancementLevel: e, count: c } of items) {
      if (c > 0 && !String(l).includes("market")) best.set(h, Math.max(best.get(h) || 0, e || 0));
    }
    const ord = (e) => {
      const v = e?.ordinal ?? e?.sortIndex ?? e?.order ?? e?.displayOrder;
      const s = typeof v === "string" ? v.trim() : v;
      if (s == null || s === "" || typeof s === "boolean") return;
      const n = +s;
      return Number.isFinite(n) ? n : String(s);
    };
    const picked = [];
    let rec = false;
    const rr = gameEntries(source),
      doc = pageWindow.document || document,
      da = "data-loadout-id";
    const dm = rr.length > 1 && !rr.some(([, e]) => ord(e) !== undefined) && doc?.querySelectorAll ? new Map() : null;
    if (dm)
      for (const el of doc.querySelectorAll("[" + da + "]")) {
        const i = +(el.getAttribute?.(da) ?? el.dataset?.loadoutId);
        if (i > 0 && !dm.has(i)) dm.set(i, dm.size);
      }
    const rows = rr.sort(([ak, a], [bk, b]) => {
      const ai = +(a?.id ?? ak),
        bi = +(b?.id ?? bk);
      const dp = dm?.size ? (dm.get(ai) ?? 1e9) - (dm.get(bi) ?? 1e9) : 0;
      if (dp) return dp;
      const ao = ord(a) ?? 0,
        bo = ord(b) ?? 0;
      return ao !== bo ? (Number.isFinite(ao - bo) ? ao - bo : ao < bo ? -1 : 1) : ai - bi;
    });
    for (const [k, e] of rows) {
      const id = +(e?.id ?? k),
        name = typeof e?.name === "string" ? e.name.trim().slice(0, 80) : "";
      if (!Number.isSafeInteger(id) || id <= 0 || !name || !e.wearableMap || typeof e.wearableMap !== "object")
        continue;
      rec = true;
      if (e.actionTypeHrid !== ca) continue;
      const eq = {};
      let th = false;
      for (const [loc, ref] of gameEntries(e.wearableMap)) {
        const it = parseGameWearable(ref);
        if (!it || !isGameItemHrid(it.itemHrid)) continue;
        const sn = String(loc || it.locationHrid || "")
          .split("/")
          .pop();
        const sl = sn === "main_hand" || sn === "two_hand" ? "weapon" : sn;
        if (!ks.has(sl) || (sl === "weapon" && th)) continue;
        const el = e.useExactEnhancement ? it.enhancementLevel : (best.get(it.itemHrid) ?? it.enhancementLevel);
        eq[sl] = { itemHrid: it.itemHrid, enhancementLevel: Math.max(0, Math.min(20, Math.floor(el))) };
        if (sn === "two_hand") th = true;
      }
      if (th) delete eq.off_hand;
      const abAt =
        e.abilityMap &&
        ((i) => {
          const h = gameEntry(e.abilityMap, i);
          return { abilityHrid: h, level: Math.max(1, lv.get(h) || 1) };
        });
      const abRules = hasGameEntries(e.abilityCombatTriggersMap)
        ? e.abilityCombatTriggersMap
        : hasGameEntries(globalTriggerDict)
          ? globalTriggerDict
          : e.abilityCombatTriggersMap;
      const setup = readCombatSlots(
        abAt,
        e.foodItemHrids,
        e.drinkItemHrids,
        abRules,
        e.consumableCombatTriggersMap,
        true
      );
      const slottedTalismans = resolveLoadoutTalismans(e.talismanIdMap, talismanById, e.slottedTalismans);
      const o = ord(e),
        n = typeof o === "number" ? o : o !== undefined || dm?.size ? picked.length : undefined;
      const preset = {
        id,
        name,
        ...(Number.isFinite(n) ? { ordinal: n } : {}),
        actionTypeHrid: ca,
        equipment: eq,
        ...setup,
        ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
      };
      if (
        Object.keys(eq).length ||
        slottedTalismans?.length ||
        [preset.abilities, preset.food, preset.drinks].some((l) => l?.some(Boolean))
      )
        picked.push(preset);
      if (picked.length === 100) break;
    }
    return rec || !rows.length ? picked : undefined;
  }

  function countGameLoadouts(source) {
    if (!source || typeof source !== "object") return undefined;
    let total = 0,
      seen = false;
    const rows = gameEntries(source);
    for (const [k, e] of rows) {
      if (!e || typeof e !== "object") continue;
      const id = +(e.id ?? k);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      if (typeof e.name !== "string" && (!e.wearableMap || typeof e.wearableMap !== "object")) continue;
      seen = true;
      total++;
    }
    return seen || !rows.length ? total : undefined;
  }

  function extractLabyrinthProfile(state, character, items, abilities, talismanById = null, combatLoadouts = null) {
    const resolvedTalismanById = talismanById ?? extractCharacterTalismans(state).talismanById;
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const toPascal = (tail) =>
      String(tail || "")
        .split("_")
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join("");
    const clampUpgrade = (v) => {
      const n = num(v);
      return n === null ? null : Math.max(0, Math.min(12, Math.floor(n)));
    };

    let detected = false;
    const info =
      state?.characterInfo && typeof state.characterInfo === "object"
        ? state.characterInfo
        : character && typeof character === "object"
          ? character
          : {};
    const upgrades = {
      damage: 0,
      attack_speed: 0,
      cast_speed: 0,
      critical_rate: 0,
      experience: 0,
      skilling_speed: 0,
      skilling_efficiency: 0,
      skilling_success: 0,
      skilling_double_progress: 0
    };
    for (const [key, field] of upgradeFieldMap) {
      const val = clampUpgrade(info?.[field] ?? character?.[field]);
      if (val !== null) {
        upgrades[key] = val;
        detected = true;
      }
    }

    const lab =
      state?.characterLabyrinth && typeof state.characterLabyrinth === "object" ? state.characterLabyrinth : null;
    const setting =
      state?.characterSetting && typeof state.characterSetting === "object" ? state.characterSetting : null;
    const runActive = Boolean(
      lab &&
      ((Array.isArray(lab.roomData) && lab.roomData.length > 0) ||
        (typeof lab.pathData === "string" && lab.pathData.trim().length > 2) ||
        (Array.isArray(lab.pathData) && lab.pathData.length > 0) ||
        state?.labyrinthRoomProgress ||
        (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0))
    );
    const hasSettingCrates = Boolean(
      setting &&
      (Object.hasOwn(setting, "labyrinthCoffeeCrateHrid") || Object.hasOwn(setting, "labyrinthFoodCrateHrid"))
    );
    const hasLabCrates = Boolean(
      lab && (Object.hasOwn(lab, "coffeeCrateItemHrid") || Object.hasOwn(lab, "foodCrateItemHrid"))
    );
    const hasSettingTeaCrate = Boolean(setting && Object.hasOwn(setting, "labyrinthTeaCrateHrid"));
    const hasLabTeaCrate = Boolean(lab && Object.hasOwn(lab, "teaCrateItemHrid"));
    let coffeeCrate = "";
    let foodCrate = "";
    let teaCrate = "";
    let cratesDetected = false;
    let teaCrateDetected = false;
    if (hasSettingCrates && (!runActive || !hasLabCrates)) {
      coffeeCrate = String(setting.labyrinthCoffeeCrateHrid || "");
      foodCrate = String(setting.labyrinthFoodCrateHrid || "");
      cratesDetected = true;
      detected = true;
    } else if (hasLabCrates) {
      coffeeCrate = String(lab.coffeeCrateItemHrid || "");
      foodCrate = String(lab.foodCrateItemHrid || "");
      cratesDetected = true;
      if (coffeeCrate || foodCrate) detected = true;
    }
    if (hasSettingTeaCrate && (!runActive || !hasLabTeaCrate)) {
      teaCrate = String(setting.labyrinthTeaCrateHrid || "");
      teaCrateDetected = true;
      detected = true;
    } else if (hasLabTeaCrate) {
      teaCrate = String(lab.teaCrateItemHrid || "");
      teaCrateDetected = true;
      if (teaCrate) detected = true;
    }
    const crates = { coffee: coffeeCrate, food: foodCrate, tea: teaCrate };

    const maxEnhByItem = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      if (!it?.itemHrid || !(Number(it.count) > 0) || String(it.itemLocationHrid || "").includes("market")) continue;
      const enh = Math.max(0, Math.min(20, Math.floor(Number(it.enhancementLevel || 0))));
      const prev = maxEnhByItem.get(it.itemHrid);
      if (prev === undefined || enh > prev) maxEnhByItem.set(it.itemHrid, enh);
    }
    const abilityLevelByHrid = new Map();
    for (const ab of Array.isArray(abilities) ? abilities : []) {
      if (!ab?.abilityHrid) continue;
      const lv = num(ab.level);
      if (lv !== null && lv > 0) abilityLevelByHrid.set(ab.abilityHrid, Math.floor(lv));
    }
    for (const [k, v] of gameEntries(state?.characterAbilityMap ?? state?.characterAbilityDict, true)) {
      const hrid = String(v?.abilityHrid || k || "");
      const lv = num(typeof v === "number" ? v : (v?.level ?? v?.currentLevel));
      if (hrid && lv !== null && lv > 0 && !abilityLevelByHrid.has(hrid)) {
        abilityLevelByHrid.set(hrid, Math.floor(lv));
      }
    }

    const lookupLoadout = (dict, id) => {
      if (!dict || !(id > 0)) return null;
      if (isGameMap(dict)) return gameEntry(dict, id) || null;
      if (dict[id]) return dict[id];
      if (dict[String(id)]) return dict[String(id)];
      for (const val of Object.values(dict)) {
        if (Number(val?.id) === id) return val;
      }
      return null;
    };
    const loadoutDict = state?.characterLoadoutDict ?? state?.characterLoadoutMap ?? null;
    const globalTriggerDict = state?.abilityCombatTriggersDict ?? state?.abilityCombatTriggersMap ?? null;
    const combatLoadoutIds = new Set();
    for (const lo of Array.isArray(combatLoadouts) ? combatLoadouts : []) {
      const cid = Number(lo?.id);
      if (Number.isSafeInteger(cid) && cid > 0) combatLoadoutIds.add(cid);
    }
    const loadoutIds = {};
    const loadouts = {};
    const assignedLoadoutIds = new Set();
    const skipThresholds = {};

    if (setting) {
      let curAb = null;
      for (const tail of MONSTER_TAILS) {
        const monsterHrid = "/monsters/" + tail;
        const suffix = toPascal(tail);
        const skipKey = "labyrinthSkip" + suffix;
        if (Object.hasOwn(setting, skipKey)) {
          const sk = num(setting[skipKey]);
          if (sk !== null) {
            skipThresholds[monsterHrid] = Math.floor(sk);
            detected = true;
          }
        }
        const loadoutKey = "labyrinthLoadout" + suffix;
        const loadoutId = Number(setting[loadoutKey] || 0);
        if (!(loadoutId > 0)) continue;
        const rawLoadout = loadoutDict ? lookupLoadout(loadoutDict, loadoutId) : null;
        if (rawLoadout && rawLoadout.actionTypeHrid !== "/action_types/combat" && rawLoadout.actionTypeHrid !== "") {
          continue;
        }
        const lid = Math.floor(loadoutId);
        assignedLoadoutIds.add(lid);
        detected = true;
        if (combatLoadoutIds.has(lid)) {
          loadoutIds[monsterHrid] = lid;
          continue;
        }
        if (!rawLoadout) continue;
        const equipment = {};
        let th = false;
        for (const [locKey, rawRef] of gameEntries(rawLoadout.wearableMap, true)) {
          const parsed = parseGameWearable(rawRef);
          if (!parsed || typeof parsed.itemHrid !== "string" || !parsed.itemHrid) continue;
          if (parsed.itemHrid.includes("task_badge")) continue;
          const rawSlot = String(locKey || parsed.locationHrid || "")
            .replace(/^\/item_locations\//, "")
            .replace(/^\/equipment_types\//, "");
          const slot = rawSlot === "main_hand" || rawSlot === "two_hand" ? "weapon" : rawSlot;
          if (!ALLOWED_SLOTS.has(slot) || (slot === "weapon" && th)) continue;
          const enh = rawLoadout.useExactEnhancement
            ? parsed.enhancementLevel
            : (maxEnhByItem.get(parsed.itemHrid) ?? parsed.enhancementLevel);
          equipment[slot] = { itemHrid: parsed.itemHrid, enhancementLevel: Math.max(0, Math.min(20, Math.floor(enh))) };
          if (rawSlot === "two_hand") th = true;
        }
        if (th) delete equipment.off_hand;
        const rawAbMap = rawLoadout.abilityMap || {};
        const useCurrentAbilities = rawLoadout.actionTypeHrid === "" && gameEntries(rawAbMap, true).length === 0;
        if (useCurrentAbilities && !curAb) {
          curAb = {};
          const rawCur = state?.characterAbilityMap ?? state?.characterAbilityDict ?? state?.characterAbilities;
          for (const [, v] of gameEntries(rawCur, true)) {
            const sn = Number(v?.slotNumber || 0);
            if (sn >= 1 && sn <= 5 && v?.abilityHrid) curAb[sn] = String(v.abilityHrid);
          }
        }
        const abMap = useCurrentAbilities ? curAb : rawAbMap;
        const abList = [];
        for (let slot = 1; slot <= 5; slot += 1) {
          const abHrid = String(gameEntry(abMap, slot) || "");
          if (!abHrid) {
            abList.push({ abilityHrid: "", level: 1 });
          } else {
            abList.push({ abilityHrid: abHrid, level: abilityLevelByHrid.get(abHrid) || 1 });
          }
        }
        const rawTrigMap = useCurrentAbilities ? null : rawLoadout.abilityCombatTriggersMap;
        const rawTrigEntries = gameEntries(rawTrigMap, true);
        const triggerMap = {};
        if (rawTrigEntries.length > 0) {
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            const val = gameEntry(rawTrigMap, ab.abilityHrid);
            triggerMap[ab.abilityHrid] = Array.isArray(val) ? copyGameTriggers(val) : [];
          }
        } else if (globalTriggerDict) {
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            const gVal = gameEntry(globalTriggerDict, ab.abilityHrid);
            if (Array.isArray(gVal)) {
              triggerMap[ab.abilityHrid] = copyGameTriggers(gVal);
            }
          }
        }
        const slottedTalismans = resolveLoadoutTalismans(
          rawLoadout.talismanIdMap,
          resolvedTalismanById,
          rawLoadout.slottedTalismans
        );
        loadouts[monsterHrid] = {
          loadoutId: lid,
          name: String(rawLoadout.name || ""),
          equipment,
          abilities: abList,
          triggerMap,
          ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
        };
      }
    }

    const skillingLoadouts = {};
    if (setting) {
      for (const sk of LIFE_SKILL_TAILS) {
        const suffix = toPascal(sk);
        const loadoutKey = "labyrinthLoadout" + suffix;
        const loadoutId = Number(setting[loadoutKey] || 0);
        if (!(loadoutId > 0)) continue;
        const rawLoadout = loadoutDict ? lookupLoadout(loadoutDict, loadoutId) : null;
        if (!rawLoadout) continue;
        const toolSlot = sk + "_tool";
        const equipment = {};
        for (const [locKey, rawRef] of gameEntries(rawLoadout.wearableMap, true)) {
          const parsed = parseGameWearable(rawRef);
          if (!parsed || typeof parsed.itemHrid !== "string" || !parsed.itemHrid) continue;
          const rawSlot = String(locKey || parsed.locationHrid || "")
            .replace(/^\/item_locations\//, "")
            .replace(/^\/equipment_types\//, "");
          if (rawSlot !== toolSlot && !ALLOWED_SLOTS.has(rawSlot)) continue;
          const enh = rawLoadout.useExactEnhancement
            ? parsed.enhancementLevel
            : (maxEnhByItem.get(parsed.itemHrid) ?? parsed.enhancementLevel);
          equipment[rawSlot] = {
            itemHrid: parsed.itemHrid,
            enhancementLevel: Math.max(0, Math.min(20, Math.floor(enh)))
          };
        }
        const slottedTalismans = resolveLoadoutTalismans(
          rawLoadout.talismanIdMap,
          resolvedTalismanById,
          rawLoadout.slottedTalismans
        );
        skillingLoadouts[sk] = {
          loadoutId: Math.floor(loadoutId),
          name: String(rawLoadout.name || ""),
          equipment,
          ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
        };
        detected = true;
      }
    }

    if (!detected) return null;
    return {
      source: "game-live",
      upgrades,
      crates,
      ...(cratesDetected ? { cratesDetected: true } : {}),
      ...(teaCrateDetected ? { teaCrateDetected: true } : {}),
      ...(Object.keys(loadoutIds).length > 0 ? { loadoutIds } : {}),
      ...(Object.keys(loadouts).length > 0 ? { loadouts } : {}),
      ...(Object.keys(skillingLoadouts).length > 0 ? { skillingLoadouts } : {}),
      ...(assignedLoadoutIds.size > 0 ? { assignedLoadoutCount: Math.min(10, assignedLoadoutIds.size) } : {}),
      skipThresholds
    };
  }

  function extractCharacterAchievements(state, character) {
    const achievements = {};
    const achievementTiers = {};
    let foundAnySource = false;

    const sources = [
      state?.characterAchievementMap,
      state?.characterAchievementDict,
      state?.characterAchievements,
      state?.completedAchievements,
      state?.achievementMap,
      character?.achievements
    ];
    const isDone = (o) =>
      o?.isCompleted === true || o?.completed === true || Boolean(o?.completedTime || o?.completedAt);
    for (const src of sources) {
      if (!src) continue;
      foundAnySource = true;
      if (Array.isArray(src)) {
        for (const item of src) {
          if (typeof item === "string" && item.startsWith("/achievements/")) {
            achievements[item] = true;
          } else if (item && typeof item === "object") {
            const hrid = String(item.achievementHrid || item.hrid || "");
            if (hrid.startsWith("/achievements/") && isDone(item)) achievements[hrid] = true;
          }
        }
      } else {
        for (const [k, v] of gameEntries(src, true)) {
          if (v === true || v === 1) {
            if (String(k).startsWith("/achievements/")) achievements[String(k)] = true;
          } else if (v && typeof v === "object") {
            const hrid = String(v.achievementHrid || v.hrid || k || "");
            if (hrid.startsWith("/achievements/") && isDone(v)) achievements[hrid] = true;
          }
        }
      }
    }

    for (const mapKey of ["achievementActionTypeBuffsMap", "achievementBuffsMap"]) {
      const buffMap = state?.[mapKey];
      if (!buffMap) continue;
      foundAnySource = true;
      for (const [, list] of gameEntries(buffMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          const u = String(b?.uniqueHrid || "");
          const m = achRe.exec(u);
          if (m) achievementTiers[m[1]] = true;
        }
      }
    }

    for (const tierKey of ["characterAchievementTierMap", "achievementTierMap", "achievementTiers"]) {
      const tMap = state?.[tierKey];
      if (!tMap) continue;
      foundAnySource = true;
      for (const [k, v] of gameEntries(tMap, true)) {
        const tail = String(v?.achievementTierHrid || v?.tierHrid || k || "")
          .replace(/^\/achievement_tiers\//, "")
          .toLowerCase();
        if (!achTierSet.has(tail)) continue;
        if (v === true || v === 1 || v?.isCompleted === true || v?.completed === true || v?.enabled === true) {
          achievementTiers[tail] = true;
        }
      }
    }

    if (!foundAnySource) return null;
    const fullTiers = {};
    for (const t of TIER_KEYS) fullTiers[t] = Boolean(achievementTiers[t]);
    return {
      achievements,
      achievementTiers: fullTiers
    };
  }

  function mwiSha256Hex(input) {
    const str = String(input ?? "");
    let bytes;
    if (typeof TextEncoder < "u") {
      bytes = (mEnc || (mEnc = new TextEncoder())).encode(str);
    } else {
      const utf8 = unescape(encodeURIComponent(str));
      bytes = new Uint8Array(utf8.length);
      for (let i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i);
    }
    const K = shaK;
    let h0 = 0x6a09e667,
      h1 = 0xbb67ae85,
      h2 = 0x3c6ef372,
      h3 = 0xa54ff53a;
    let h4 = 0x510e527f,
      h5 = 0x9b05688c,
      h6 = 0x1f83d9ab,
      h7 = 0x5be0cd19;
    const bitLen = bytes.length * 8;
    const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    const W = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 =
          ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
        const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = h0,
        b = h1,
        c = h2,
        d = h3,
        e = h4,
        f = h5,
        g = h6,
        h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
  }

  function computeOwnerProof(host, state, character, account = false) {
    const charId = Number(character?.id);
    const rawUid =
      character?.userID ?? character?.userId ?? state?.user?.id ?? state?.userInfo?.userID ?? state?.userInfo?.userId;
    const userId = Number(rawUid);
    const userCreatedAt = typeof state?.user?.createdAt === "string" ? state.user.createdAt.trim() : "";
    if (
      !Number.isSafeInteger(charId) ||
      charId <= 0 ||
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !userCreatedAt
    ) {
      return null;
    }
    const env = host.startsWith("test.") ? "test" : "live";
    const scope = account ? "account-proof-v1|" + env : "owner-proof-v1|" + env + "|" + charId;
    const ck = scope + "|" + userId + "|" + userCreatedAt,
      hit = mPrf.get(ck);
    if (hit) return hit;
    const p = "v1:" + mwiSha256Hex("mwi-" + ck);
    if (mPrf.size >= 32) mPrf.delete(mPrf.keys().next().value);
    mPrf.set(ck, p);
    return p;
  }

  function capturePlannerCharacter(lang, game = findMwiGameState(lang)) {
    const { host, state, character } = game;
    const number = (value) =>
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
          ? Number(value)
          : null;
    function levels(source, key) {
      return source == null
        ? null
        : gameEntries(source).map(([id, v]) => ({
            [key]: v?.[key] || v?.hrid || id,
            level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel))
          }));
    }
    let buffs;
    for (const source of [state, character, state.guild]) {
      for (const k of "characterGuildBuffMap,characterGuildBuffDict,characterGuildBuffs,characterGuildBuffLevelMap,characterGuildBuffLevelDict,guildBuffLevelMap,guildBuffLevelDict,guildBuffLevels,guildBuffMap,guildBuffDict".split(
        ","
      ))
        if (source?.[k] != null) {
          buffs = source[k];
          break;
        }
      if (buffs != null) break;
    }
    const items = gameEntries(state.characterItemMap).map(([key, i]) => ({
      stackKey: String(key),
      id: i.id,
      itemHrid: i.itemHrid,
      itemLocationHrid: i.itemLocationHrid,
      count: number(i.count),
      enhancementLevel: number(i.enhancementLevel ?? 0)
    }));
    const rawAbilities = state.characterAbilityMap ?? state.characterAbilityDict ?? state.characterAbilities;
    const abilityRows =
      rawAbilities == null
        ? null
        : gameEntries(rawAbilities).map(([id, v]) => {
            const row = {
              abilityHrid: v?.abilityHrid || v?.hrid || id,
              level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel)),
              slotNumber: number(v?.slotNumber)
            };
            const xp = typeof v === "object" && v !== null ? number(v.experience ?? v.xp ?? v.totalExperience) : null;
            if (xp !== null && Number.isFinite(xp) && xp >= 0) {
              row.experience = xp;
            }
            return row;
          });
    const abilities = abilityRows?.map(({ slotNumber: _slotNumber, ...row }) => row) ?? null;
    const equippedAbilities = new Map(
      abilityRows
        ?.filter((row) => row.level > 0)
        .map(({ slotNumber, abilityHrid, level }) => [slotNumber, { abilityHrid, level }])
    );
    const combatAction = "/action_types/combat";
    const pickMap = (a, b) => (hasGameEntries(a) ? a : (b ?? a));
    const foodSlots = pickMap(state.actionTypeFoodSlotsDict, state.actionTypeFoodSlotsMap);
    const drinkSlots = pickMap(state.actionTypeDrinkSlotsDict, state.actionTypeDrinkSlotsMap);
    const globalTriggerDict = pickMap(state.abilityCombatTriggersDict, state.abilityCombatTriggersMap);
    const currentCombat = readCombatSlots(
      abilityRows && ((slot) => equippedAbilities.get(slot)),
      foodSlots && (gameEntry(foodSlots, combatAction) ?? []),
      drinkSlots && (gameEntry(drinkSlots, combatAction) ?? []),
      globalTriggerDict,
      pickMap(state.consumableCombatTriggersDict, state.consumableCombatTriggersMap)
    );
    const { talismanById, talismans, slottedTalismans, hasSource: hasTalismans } = extractCharacterTalismans(state);
    const native = state.characterLoadoutDict ?? state.characterLoadoutMap;
    const source = hasGameEntries(native) ? native : (readNativeLoadoutPanel(character.id) ?? native);
    const loadouts = extractGameLoadouts(source, items, abilities, talismanById, globalTriggerDict);
    const totalLoadoutCount = countGameLoadouts(source);
    const labyrinth = extractLabyrinthProfile(state, character, items, abilities, talismanById, loadouts);
    const ach = extractCharacterAchievements(state, character);
    const ownerProof = computeOwnerProof(host, state, character);
    const rawGameMode =
      character?.gameMode ?? character?.gameModeHrid ?? state?.gameMode ?? state?.characterInfo?.gameMode ?? null;
    const cleanedGameMode =
      typeof rawGameMode === "string"
        ? rawGameMode
            .trim()
            .toLowerCase()
            .replace(/^\/game_modes\//, "")
        : "";
    const gameMode =
      cleanedGameMode === "standard" || cleanedGameMode === "ironcow" || cleanedGameMode === "legacy_ironcow"
        ? cleanedGameMode
        : null;
    const gb = state.guildBuildingLevelDict ?? state.guildBuildingLevelMap,
      hasGb = hasGameEntries(gb);
    return {
      schema: "mwi-planner-character-v1",
      server: "api." + host,
      characterId: character.id,
      name: plannerCharacterName(character),
      observedAt: Date.now(),
      ...(gameMode ? { gameMode } : {}),
      ...(ownerProof ? { ownerProof } : {}),
      skills: gameEntries(state.characterSkillMap || state.characterSkills).map(([key, s]) => ({
        id: s.skillHrid || s.hrid || key,
        level: number(s.level),
        xp: number(s.experience)
      })),
      items,
      ...(hasTalismans ? { slottedTalismans, talismans } : {}),
      ...(loadouts ? { loadouts } : {}),
      ...(totalLoadoutCount !== undefined ? { totalLoadoutCount } : {}),
      ...(currentCombat ? { currentCombat } : {}),
      abilities,
      rooms: levels(state.characterHouseRoomDict ?? state.characterHouseRoomMap, "houseRoomHrid"),
      shrines: [null, 0].includes(character.guildId)
        ? []
        : (levels(buffs ?? null, "guildBuffHrid")?.map((r) => {
            const m = hasGb && shRe.exec(r.guildBuffHrid || "");
            if (!m) return r;
            const rc = gameEntry(gb, "/guild_shrines/" + m[1]);
            const cap = number(typeof rc === "object" && rc !== null ? (rc.level ?? rc.currentLevel) : rc);
            return { ...r, level: Math.min(r.level || 0, Math.max(0, Math.floor(cap ?? 0))) };
          }) ?? null),
      ...(ach ? { achievements: ach.achievements, achievementTiers: ach.achievementTiers } : {}),
      communityBuffs: extractLiveCommunityBuffs(state, character),
      ...(labyrinth ? { labyrinth } : {})
    };
  }

  function isCombatStockItem(item, id = item?.hrid) {
    return Boolean(
      item?.consumableDetail?.usableInActionTypeMap?.["/action_types/combat"] ||
      (item?.categoryHrid === "/item_categories/scroll" &&
        /^\/items\/seal_of_(?:combat_drop|attack_speed|cast_speed|damage|critical_rate|wisdom|rare_find)$/.test(id))
    );
  }

  function capturePlannerCharacterMinimized(lang, itemKinds, forSync, game = findMwiGameState(lang)) {
    const { items, ...full } = capturePlannerCharacter(lang, game);
    const itemDetailMap =
      game.state.initClientData?.itemDetailMap ||
      game.state.clientData?.itemDetailMap ||
      game.state.itemDetailMap ||
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ||
      pageWindow.mwi?.initClientData?.itemDetailMap ||
      game.state.itemDetailDict;
    const hasItemCatalog = Boolean(itemDetailMap || game.state.itemDetailDict || itemKinds);
    const consumableStock = Object.create(null);
    const dedup = new Map();
    let strippedCount = 0;
    for (const { itemHrid, itemLocationHrid, count, enhancementLevel } of items) {
      if (!itemHrid || !Number.isSafeInteger(count) || count <= 0 || String(itemLocationHrid).includes("market")) {
        strippedCount++;
        continue;
      }
      const meta = gameEntry(itemDetailMap, itemHrid) ?? gameEntry(game.state.itemDetailDict, itemHrid);
      const kind = itemKinds?.[itemHrid];
      if (meta ? isCombatStockItem(meta, itemHrid) : kind === "consumable") {
        const total = (consumableStock[itemHrid] || 0) + count;
        if (Number.isSafeInteger(total)) consumableStock[itemHrid] = total;
        continue;
      }
      const worn = /^\/item_locations\/(?!inventory$|market$)[a-z_]+$/.test(itemLocationHrid || "");
      if (
        !(meta
          ? meta.equipmentDetail || meta.categoryHrid === "/item_categories/equipment"
          : kind === "equipment" || (!hasItemCatalog && (worn || Number(enhancementLevel) > 0)))
      ) {
        strippedCount++;
        continue;
      }
      const enh = Math.max(0, Math.floor(Number(enhancementLevel || 0)));
      const key = itemHrid + "@" + enh;
      const prev = dedup.get(key);
      const loc = /^\/item_locations\/[a-z_]+$/.test(itemLocationHrid) ? itemLocationHrid : "/item_locations/inventory";
      if (prev) {
        prev.count += count;
        if (loc !== "/item_locations/inventory") prev.itemLocationHrid = loc;
      } else {
        dedup.set(key, { stackKey: "eq:" + key, itemHrid, itemLocationHrid: loc, count, enhancementLevel: enh });
      }
    }
    const accountProof = forSync && computeOwnerProof(game.host, game.state, game.character, true);
    return {
      ...full,
      ...(accountProof ? { accountProof } : {}),
      privacyMinimized: true,
      items: [...dedup.values()],
      ...(itemDetailMap || itemKinds ? { consumableStock } : {}),
      _localStrippedCount: strippedCount
    };
  }

  // The game mounts this dialog for profile_shared and loadout_shared responses.
  // Read the mounted props so closing the dialog or a different reply cannot change its owner.
  function captureViewedPlannerTeammate(game = findMwiGameState()) {
    const doc = pageWindow.document || document;
    const modal = doc.querySelector?.('[class*="SharableProfile_modalContainer"]');
    for (const fiber of gameFibers(modal)) {
      for (let f = fiber; f; f = f.return) {
        const props = f.stateNode?.props ?? f.memoizedProps;
        const raw = props?.profile || props?.loadout;
        if (!raw?.sharableCharacter) continue;
        const visible = game.state.sharableProfile || game.state.sharableLoadout;
        if (visible && visible !== raw) continue;
        return plannerViewedFragment(game, raw, Boolean(props.loadout), Date.now(), linkReaderOptions());
      }
    }
    return null;
  }

  // GamePage sets partyInfo from the current session's initialization and party_updated messages.
  function plannerPartyInfo(game) {
    if ("partyInfo" in game.state) return game.state.partyInfo;
    const doc = pageWindow.document || document;
    const panel = doc.querySelector?.('[class^="Party_party__"], [class*=" Party_party__"]');
    for (const root of gameFibers(panel)) {
      for (let f = root; f; f = f.return) {
        const props = f.stateNode?.props || f.memoizedProps;
        if (props?.partyInfo?.partySlotMap && Number(props.character?.id) === Number(game.character.id))
          return props.partyInfo;
      }
    }
  }

  function plannerCurrentParty(game, info = plannerPartyInfo(game)) {
    const id = Number(info?.party?.id);
    const ownerId = Number(game.character.id);
    const slotEntries = gameEntries(info?.partySlotMap);
    const slots = slotEntries.map(([, slot]) => slot);
    const ownerSlot = slots.find((slot) => Number(slot?.characterID ?? slot?.characterId) === ownerId);
    if (!Number.isSafeInteger(id) || id <= 0 || !ownerSlot) {
      return { id: 0, members: [] };
    }
    const ownerLoadoutId = Number(ownerSlot.characterLoadoutID ?? ownerSlot.characterLoadoutId) || 0;
    const members = new Map();
    for (const [slotKey, slot] of slotEntries) {
      const characterId = Number(slot?.characterID ?? slot?.characterId);
      if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === ownerId) continue;
      const peer = gameEntry(info.sharableCharacterMap, characterId);
      const name = plannerCharacterName(peer) || plannerCharacterName(slot);
      members.set(characterId, {
        characterId,
        name,
        slotId: Number(slot.id ?? slot.slotId ?? slot.slotID ?? slotKey) || 0,
        loadoutId: Number(slot.characterLoadoutID ?? slot.characterLoadoutId) || 0
      });
    }
    const rawAction = [
      info?.party?.actionHrid,
      info?.party?.actionHRID,
      info?.party?.combatActionHrid,
      info?.actionHrid
    ].find((v) => typeof v === "string" && /^\/actions\/combat\/[a-z0-9_]+$/.test(v));
    const actionHrid = rawAction || undefined;
    const rawTierCandidate = info?.party?.difficultyTier ?? info?.party?.tier ?? info?.difficultyTier;
    const rawTier = rawTierCandidate == null || rawTierCandidate === "" ? NaN : Number(rawTierCandidate);
    const difficultyTier = Number.isInteger(rawTier) && rawTier >= 0 && rawTier <= 5 ? rawTier : undefined;
    return {
      id,
      members: [...members.values()].slice(0, 4),
      ...(actionHrid && { actionHrid }),
      ...(difficultyTier != null && { difficultyTier }),
      ...(ownerLoadoutId > 0 && { ownerLoadoutId })
    };
  }

  // The popups for party and guild-trial loadouts use the same reply slot.
  // Normalize already viewed game records using the same identity and field checks as the mounted dialog.
  function plannerViewedFragment(
    game,
    raw,
    isLoadout = false,
    observedAt = Date.now(),
    { itemKinds, supplyFields } = {}
  ) {
    if (!raw?.sharableCharacter) return null;
    const char = raw.sharableCharacter;
    const skillRows = gameEntries(raw.characterSkills).map(([, row]) => row);
    const wearables = gameEntries(raw.wearableItemMap).map(([, row]) => row);
    const ids = new Set(
      [
        char.id,
        char.characterID,
        char.characterId,
        raw.characterId,
        ...[...skillRows, ...wearables].map((row) => row?.characterID ?? row?.characterId)
      ]
        .filter((id) => id != null && Number(id) > 0)
        .map(Number)
    );
    if (ids.size !== 1) return null;
    const [characterId] = ids;
    const name =
      plannerCharacterName(char) ||
      plannerCurrentParty(game).members.find((row) => row.characterId === characterId)?.name;
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === Number(game.character.id) || !name)
      return null;
    const env = game.host.startsWith("test.") ? "test" : "live";
    const meta = { ownerKey: env + ":" + game.character.id, characterId, name, observedAt };
    const detailMap =
      game.state.itemDetailDict ??
      game.state.itemDetailMap ??
      game.state.initClientData?.itemDetailMap ??
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ??
      pageWindow.mwi?.initClientData?.itemDetailMap;
    const isEquipItem = (id) => {
      const detail = gameEntry(detailMap, id);
      if (detail) return Boolean(detail.equipmentDetail || detail.categoryHrid === "/item_categories/equipment");
      return !itemKinds || itemKinds[id] === "equipment";
    };
    const items = wearables.filter(
      (i) =>
        isGameItemHrid(i?.itemHrid) &&
        isEquipItem(i.itemHrid) &&
        (!isLoadout || !gameEntry(raw.missingItemLocationHridMap, i.itemLocationHrid))
    );
    const worn = Object.fromEntries(items.map((i) => [i.itemLocationHrid, i]));
    const equipment =
      extractGameLoadouts(
        {
          1: {
            name: "1",
            ordinal: 0,
            actionTypeHrid: "/action_types/combat",
            wearableMap: worn,
            useExactEnhancement: true
          }
        },
        [],
        []
      )?.[0]?.equipment || {};
    const bySlot = new Map(
      (Array.isArray(raw.equippedAbilities) ? raw.equippedAbilities : [])
        .filter((a) => Number.isInteger(a?.level) && a.level > 0)
        .map((a) => [Number(a.slotNumber), { abilityHrid: a.abilityHrid, level: a.level }])
    );
    const combatAction = "/action_types/combat";
    const supplyCategory = (id) => {
      if (!isGameItemHrid(id)) return null;
      const detail = gameEntry(detailMap, id);
      if (detail) {
        if (!gameEntry(detail.consumableDetail?.usableInActionTypeMap, combatAction)) return null;
        const field = supplyFields?.[id] || detail.categoryHrid?.split("/").pop();
        return field === "food" ? "food" : field === "drinks" || field === "drink" ? "drinks" : null;
      }
      if (itemKinds && itemKinds[id] !== "consumable") return null;
      const field = supplyFields?.[id];
      return field === "food" ? "food" : field === "drinks" || field === "drink" ? "drinks" : null;
    };
    const cleanViewedTalismans = (rows) => {
      if (!Array.isArray(rows)) return undefined;
      const bySlotIdx = new Map();
      for (const row of rows.slice(0, 12)) {
        if (!row || typeof row !== "object" || Array.isArray(row)) continue;
        const slotIndex = Number(row.slotIndex);
        if (!Number.isInteger(slotIndex) || slotIndex < 1 || slotIndex > 6 || bySlotIdx.has(slotIndex)) continue;
        const rawType = typeof row.talismanTypeHrid === "string" ? row.talismanTypeHrid.trim() : "";
        const talismanTypeHrid = /^\/talisman_types\/[a-z0-9_]+$/.test(rawType) ? rawType : "/talisman_types/combat";
        const modifiers = [];
        for (const m of Array.isArray(row.modifiers) ? row.modifiers : []) {
          if (modifiers.length >= 8) break;
          const hrid = typeof m?.hrid === "string" ? m.hrid.trim() : "";
          if (!/^\/talisman_modifiers\/[a-z0-9_]+$/.test(hrid)) continue;
          const g = Number(m.grade ?? 1);
          modifiers.push({ hrid, grade: Number.isFinite(g) ? Math.max(1, Math.min(6, Math.floor(g))) : 1 });
        }
        bySlotIdx.set(slotIndex, { talismanTypeHrid, slotIndex, modifiers });
      }
      return [...bySlotIdx.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    };
    const slottedTalismans = cleanViewedTalismans(raw.slottedTalismans);
    const readTypedSlots = (rows, expected) => {
      const hasSlotIndex =
        Array.isArray(rows) &&
        rows.some(
          (r) => r && typeof r === "object" && Number.isInteger(r.slotIndex) && r.slotIndex >= 0 && r.slotIndex < 3
        );
      if (hasSlotIndex) {
        const slots = Array(3).fill(null);
        const pending = [];
        for (const row of rows) {
          const id = typeof row === "string" ? row : row?.itemHrid;
          if (supplyCategory(id) !== expected) continue;
          const idx = row && typeof row === "object" ? row.slotIndex : undefined;
          if (Number.isInteger(idx) && idx >= 0 && idx < 3) slots[idx] = id;
          else pending.push(id);
        }
        for (const id of pending) {
          const idx = slots.indexOf(null);
          if (idx >= 0) slots[idx] = id;
        }
        return slots;
      }
      return Array.from({ length: 3 }, (_, i) => {
        const row = gameEntry(rows, i);
        const id = typeof row === "string" ? row : row?.itemHrid;
        return supplyCategory(id) === expected ? id : null;
      });
    };
    const actionSlot = (map, dict) => {
      const src = hasGameEntries(map) ? map : (dict ?? map);
      return src && typeof src === "object" ? gameEntry(src, combatAction) : null;
    };
    const pickSupplySlots = (candidates, expected) => {
      let firstPresent = null;
      for (const candidate of candidates) {
        if (!candidate || typeof candidate !== "object") continue;
        if (
          !Array.isArray(candidate) &&
          !isGameMap(candidate) &&
          !Object.keys(candidate).some((k) => /^[0-2]$/.test(k))
        )
          continue;
        const parsed = readTypedSlots(candidate, expected);
        if (parsed.some(Boolean)) return parsed;
        if (!firstPresent) firstPresent = parsed;
      }
      return firstPresent;
    };
    let food = pickSupplySlots(
      [
        raw.foodItemHrids,
        raw.combatConsumables?.foodItemHrids,
        raw.foodHrids,
        actionSlot(raw.actionTypeFoodSlotsMap, raw.actionTypeFoodSlotsDict),
        Array.isArray(raw.food) ? raw.food : raw.food?.[combatAction]
      ],
      "food"
    );
    let drinks = pickSupplySlots(
      [
        raw.drinkItemHrids,
        raw.combatConsumables?.drinkItemHrids,
        raw.drinkHrids,
        actionSlot(raw.actionTypeDrinkSlotsMap, raw.actionTypeDrinkSlotsDict),
        Array.isArray(raw.drinks) ? raw.drinks : raw.drinks?.[combatAction]
      ],
      "drinks"
    );
    if (Array.isArray(raw.combatConsumables)) {
      const mixed = mixedCombatSlots(raw.combatConsumables, supplyCategory);
      if (!food || (!food.some(Boolean) && mixed.food.some(Boolean))) food = mixed.food;
      if (!drinks || (!drinks.some(Boolean) && mixed.drinks.some(Boolean))) drinks = mixed.drinks;
    }
    const actionType = raw.actionTypeHrid == null ? "" : raw.actionTypeHrid;
    const generalLoadout = isLoadout && actionType !== combatAction;
    if (generalLoadout) {
      if (food && !food.some(Boolean)) food = null;
      if (drinks && !drinks.some(Boolean)) drinks = null;
    }
    const combatRules = !generalLoadout;
    const isCombatLoadout = isLoadout && actionType === combatAction;
    const hasNullMap = (keys) =>
      combatRules && keys.some((k) => Object.prototype.hasOwnProperty.call(raw, k) && raw[k] === null);
    const abilityRules =
      (combatRules &&
        (raw.abilityCombatTriggersMap ??
          raw.abilityCombatTriggersDict ??
          raw.combatAbilities?.abilityCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["abilityCombatTriggersMap", "abilityCombatTriggersDict"]) ? {} : false);
    const supplyRules =
      (combatRules &&
        (raw.consumableCombatTriggersMap ??
          raw.consumableCombatTriggersDict ??
          raw.combatConsumables?.consumableCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["consumableCombatTriggersMap", "consumableCombatTriggersDict"]) ? {} : false);
    const readAbilities = Array.isArray(raw.equippedAbilities) && (!generalLoadout || bySlot.size > 0);
    const setup = readCombatSlots(
      readAbilities && ((i) => bySlot.get(i)),
      food,
      drinks,
      abilityRules,
      supplyRules,
      isCombatLoadout
    );
    if (isLoadout) {
      if (!raw.hasLoadout || !["/action_types/combat", ""].includes(actionType)) return null;
      const config = {
        ...(raw.wearableItemMap && { equipment }),
        ...setup,
        ...(slottedTalismans !== undefined ? { slottedTalismans } : {})
      };
      if (!Object.keys(config).length) return null;
      const digest = mwiSha256Hex(JSON.stringify(config)).slice(0, 12);
      const id = String(raw.characterLoadoutId || raw.characterLoadoutID || raw.id || raw.name || digest);
      return {
        ...meta,
        preset: { ...config, id, characterName: name, name: String(raw.name || raw.loadoutName || "").slice(0, 80) }
      };
    }
    const levels = {};
    for (const row of skillRows) {
      const skill = String(row?.skillHrid || "")
        .split("/")
        .pop();
      if (
        ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"].includes(skill) &&
        Number.isInteger(row?.level) &&
        row.level > 0
      )
        levels[skill] = row.level;
    }
    const mapLevels = (map, prefix) =>
      Object.fromEntries(
        gameEntries(map)
          .filter(([key]) => String(key).startsWith(prefix))
          .map(([key, row]) => [key, Number(row?.level ?? row) || 0])
      );
    const player = { ...setup, name };
    if (raw.wearableItemMap) player.equipment = equipment;
    if (slottedTalismans !== undefined) player.slottedTalismans = slottedTalismans;
    if (raw.characterSkills) player.levels = levels;
    if (raw.characterHouseRoomMap) player.houseRooms = mapLevels(raw.characterHouseRoomMap, "/house_rooms/");
    if (raw.guildBuffLevelMap) player.guildBuffs = mapLevels(raw.guildBuffLevelMap, "/guild_buffs/");
    if (Array.isArray(raw.characterAchievements))
      player.achievements = Object.fromEntries(
        raw.characterAchievements
          .filter((a) => a?.isCompleted && a.achievementHrid?.startsWith("/achievements/"))
          .map((a) => [a.achievementHrid, true])
      );
    return { ...meta, player };
  }

  // Only the game's own character-selection endpoint is used for legacy account verification.
  async function plannerSiblingProofs(game, fetchCharacters = globalThis.fetch) {
    if (!fetchCharacters || !game.state.user?.createdAt) return {};
    const test = game.host.startsWith("test.");
    const domain = game.host.replace(/^test\./, "");
    const response = await fetchCharacters("https://" + (test ? "api-test." : "api.") + domain + "/v1/characters", {
      credentials: "include"
    });
    if (!response.ok) return {};
    const { characters } = await response.json();
    if (!Array.isArray(characters) || !characters.some((c) => Number(c.id) === Number(game.character.id))) return {};
    return Object.fromEntries(
      characters
        .slice(0, 4)
        .filter((c) => Number.isSafeInteger(c.id) && c.id > 0)
        .map((c) => [c.id, computeOwnerProof(game.host, game.state, { ...game.character, id: c.id })])
    );
  }

  // Invite history also contains passive roster observations. Only read confirmed profile views.
  function plannerInviteFragment(game, row, readFragment) {
    const viewed = row.requestedView === true || row.source === "chat" || row.source === "leaderboard";
    const p = row.progressSnapshot;
    const observedAt = Date.parse(row.viewedAt);
    if (!viewed || !p || !Number.isFinite(observedAt) || !/^character:\d+$/.test(row.playerKey)) return null;
    const raw = {
      sharableCharacter: { id: Number(row.playerKey.slice("character:".length)), name: row.characterName },
      characterSkills: p.skills,
      equippedAbilities: p.equippedAbilities,
      characterAchievements: p.achievements?.map((a) => ({ ...a, isCompleted: a.completed })),
      wearableItemMap:
        p.equipment && Object.fromEntries(p.equipment.map((i) => [i.slotHrid, { ...i, itemLocationHrid: i.slotHrid }])),
      characterHouseRoomMap: p.houseRooms && Object.fromEntries(p.houseRooms.map((r) => [r.roomHrid, r.level])),
      guildBuffLevelMap: p.guildBuffLevelMap ?? p.guildBuffs ?? row.guildBuffLevelMap,
      combatConsumables: p.combatConsumables ?? row.combatConsumables,
      foodItemHrids: p.foodItemHrids ?? row.foodItemHrids,
      drinkItemHrids: p.drinkItemHrids ?? row.drinkItemHrids,
      actionTypeFoodSlotsMap: p.actionTypeFoodSlotsMap ?? row.actionTypeFoodSlotsMap,
      actionTypeDrinkSlotsMap: p.actionTypeDrinkSlotsMap ?? row.actionTypeDrinkSlotsMap,
      abilityCombatTriggersMap: p.abilityCombatTriggersMap ?? row.abilityCombatTriggersMap,
      consumableCombatTriggersMap: p.consumableCombatTriggersMap ?? row.consumableCombatTriggersMap,
      triggerMap: p.triggerMap ?? row.triggerMap,
      slottedTalismans: p.slottedTalismans ?? row.slottedTalismans
    };
    return readFragment(game, raw, false, observedAt);
  }

  async function readPlannerInviteViews(game, idb, readFragment = globalThis.MwiPlannerViewedFragment) {
    const dbName = "mwi-guild-invite-tracker";
    if (!idb?.databases) return [];
    const namespace = location.hostname.toLowerCase() + "|character:" + game.character.id;
    return new Promise((resolve) => {
      let db,
        tx,
        settled = false;
      const latest = new Map();
      const timer = setTimeout(() => {
        try {
          tx?.abort();
        } catch {
          /* Already completed. */
        }
        finish();
      }, 3000);
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        db?.close();
        resolve([...latest.values()]);
      }
      function readCursor() {
        if (!db.objectStoreNames.contains("profileObservations")) return finish();
        tx = db.transaction("profileObservations", "readonly");
        tx.oncomplete = tx.onerror = tx.onabort = finish;
        const store = tx.objectStore("profileObservations");
        if (!store.indexNames.contains("namespace_viewed")) return finish();
        const range = IDBKeyRange.bound([namespace, ""], [namespace, []]);
        const cursor = store.index("namespace_viewed").openCursor(range);
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (settled || !entry) return;
          try {
            const fragment = plannerInviteFragment(game, entry.value, readFragment);
            if (fragment) {
              // The index visits ISO timestamps in order. Refresh the insertion order along with the fields.
              fragment.player = { ...latest.get(fragment.characterId)?.player, ...fragment.player };
              latest.delete(fragment.characterId);
              latest.set(fragment.characterId, fragment);
            }
          } catch {
            /* Skip one malformed old observation. */
          }
          entry.continue();
        };
      }
      Promise.resolve()
        .then(() => idb.databases())
        .then((names) => {
          if (settled || !names.some((entry) => entry.name === dbName)) return finish();
          const open = idb.open(dbName);
          open.onupgradeneeded = () => open.transaction.abort();
          open.onerror = finish;
          open.onsuccess = () => {
            db = open.result;
            if (settled) return db.close();
            try {
              readCursor();
            } catch {
              finish();
            }
          };
        })
        .catch(finish);
    });
  }

  let readerOptions;
  function linkReaderOptions() {
    if (readerOptions) return readerOptions;
    const itemKinds = Object.create(null),
      supplyFields = Object.create(null);
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/attack_coffee /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/channeling_coffee /items/critical_coffee /items/cupcake /items/defense_coffee /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/dragon_scale_coffee /items/gummy /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/marsberry_cake /items/marsberry_donut /items/melee_coffee /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/ranged_coffee /items/seal_of_attack_speed /items/seal_of_cast_speed /items/seal_of_combat_drop /items/seal_of_critical_rate /items/seal_of_damage /items/seal_of_rare_find /items/seal_of_wisdom /items/spaceberry_cake /items/spaceberry_donut /items/stamina_coffee /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee /items/yogurt".split(
      " "
    ))
      itemKinds[id] = "consumable";
    for (const id of "/items/acrobatic_hood /items/acrobatic_hood_refined /items/advanced_alchemy_charm /items/advanced_attack_charm /items/advanced_brewing_charm /items/advanced_cheesesmithing_charm /items/advanced_cooking_charm /items/advanced_crafting_charm /items/advanced_defense_charm /items/advanced_enhancing_charm /items/advanced_foraging_charm /items/advanced_intelligence_charm /items/advanced_magic_charm /items/advanced_melee_charm /items/advanced_milking_charm /items/advanced_ranged_charm /items/advanced_stamina_charm /items/advanced_tailoring_charm /items/advanced_task_badge /items/advanced_woodcutting_charm /items/alchemists_bottoms /items/alchemists_top /items/anchorbound_plate_body /items/anchorbound_plate_body_refined /items/anchorbound_plate_legs /items/anchorbound_plate_legs_refined /items/arcane_bow /items/arcane_crossbow /items/arcane_fire_staff /items/arcane_nature_staff /items/arcane_shield /items/arcane_water_staff /items/artificer_cape /items/artificer_cape_refined /items/azure_alembic /items/azure_boots /items/azure_brush /items/azure_buckler /items/azure_bulwark /items/azure_chisel /items/azure_enhancer /items/azure_gauntlets /items/azure_hammer /items/azure_hatchet /items/azure_helmet /items/azure_mace /items/azure_needle /items/azure_plate_body /items/azure_plate_legs /items/azure_pot /items/azure_shears /items/azure_spatula /items/azure_spear /items/azure_sword /items/bamboo_boots /items/bamboo_gloves /items/bamboo_hat /items/bamboo_robe_bottoms /items/bamboo_robe_top /items/basic_alchemy_charm /items/basic_attack_charm /items/basic_brewing_charm /items/basic_cheesesmithing_charm /items/basic_cooking_charm /items/basic_crafting_charm /items/basic_defense_charm /items/basic_enhancing_charm /items/basic_foraging_charm /items/basic_intelligence_charm /items/basic_magic_charm /items/basic_melee_charm /items/basic_milking_charm /items/basic_ranged_charm /items/basic_stamina_charm /items/basic_tailoring_charm /items/basic_task_badge /items/basic_woodcutting_charm /items/beast_boots /items/beast_bracers /items/beast_chaps /items/beast_hood /items/beast_tunic /items/birch_bow /items/birch_crossbow /items/birch_fire_staff /items/birch_nature_staff /items/birch_shield /items/birch_water_staff /items/bishops_codex /items/bishops_codex_refined /items/black_bear_shoes /items/blazing_trident /items/blazing_trident_refined /items/blooming_trident /items/blooming_trident_refined /items/brewers_bottoms /items/brewers_top /items/burble_alembic /items/burble_boots /items/burble_brush /items/burble_buckler /items/burble_bulwark /items/burble_chisel /items/burble_enhancer /items/burble_gauntlets /items/burble_hammer /items/burble_hatchet /items/burble_helmet /items/burble_mace /items/burble_needle /items/burble_plate_body /items/burble_plate_legs /items/burble_pot /items/burble_shears /items/burble_spatula /items/burble_spear /items/burble_sword /items/cedar_bow /items/cedar_crossbow /items/cedar_fire_staff /items/cedar_nature_staff /items/cedar_shield /items/cedar_water_staff /items/celestial_alembic /items/celestial_brush /items/celestial_chisel /items/celestial_enhancer /items/celestial_hammer /items/celestial_hatchet /items/celestial_needle /items/celestial_pot /items/celestial_shears /items/celestial_spatula /items/centaur_boots /items/chance_cape /items/chance_cape_refined /items/chaotic_flail /items/chaotic_flail_refined /items/cheese_alembic /items/cheese_boots /items/cheese_brush /items/cheese_buckler /items/cheese_bulwark /items/cheese_chisel /items/cheese_enhancer /items/cheese_gauntlets /items/cheese_hammer /items/cheese_hatchet /items/cheese_helmet /items/cheese_mace /items/cheese_needle /items/cheese_plate_body /items/cheese_plate_legs /items/cheese_pot /items/cheese_shears /items/cheese_spatula /items/cheese_spear /items/cheese_sword /items/cheesemakers_bottoms /items/cheesemakers_top /items/chefs_bottoms /items/chefs_top /items/chimerical_quiver /items/chimerical_quiver_refined /items/chrono_gloves /items/collectors_boots /items/colossus_plate_body /items/colossus_plate_legs /items/corsair_helmet /items/corsair_helmet_refined /items/cotton_boots /items/cotton_gloves /items/cotton_hat /items/cotton_robe_bottoms /items/cotton_robe_top /items/crafters_bottoms /items/crafters_top /items/crimson_alembic /items/crimson_boots /items/crimson_brush /items/crimson_buckler /items/crimson_bulwark /items/crimson_chisel /items/crimson_enhancer /items/crimson_gauntlets /items/crimson_hammer /items/crimson_hatchet /items/crimson_helmet /items/crimson_mace /items/crimson_needle /items/crimson_plate_body /items/crimson_plate_legs /items/crimson_pot /items/crimson_shears /items/crimson_spatula /items/crimson_spear /items/crimson_sword /items/culinary_cape /items/culinary_cape_refined /items/cursed_bow /items/cursed_bow_refined /items/dairyhands_bottoms /items/dairyhands_top /items/demonic_plate_body /items/demonic_plate_legs /items/dodocamel_gauntlets /items/dodocamel_gauntlets_refined /items/dragon_belt /items/earrings_of_armor /items/earrings_of_critical_strike /items/earrings_of_essence_find /items/earrings_of_gathering /items/earrings_of_rare_find /items/earrings_of_regeneration /items/earrings_of_resistance /items/enchanted_cloak /items/enchanted_cloak_refined /items/enchanted_gloves /items/enhancers_bottoms /items/enhancers_top /items/expert_alchemy_charm /items/expert_attack_charm /items/expert_brewing_charm /items/expert_cheesesmithing_charm /items/expert_cooking_charm /items/expert_crafting_charm /items/expert_defense_charm /items/expert_enhancing_charm /items/expert_foraging_charm /items/expert_intelligence_charm /items/expert_magic_charm /items/expert_melee_charm /items/expert_milking_charm /items/expert_ranged_charm /items/expert_stamina_charm /items/expert_tailoring_charm /items/expert_task_badge /items/expert_woodcutting_charm /items/eye_watch /items/fighter_necklace /items/flaming_robe_bottoms /items/flaming_robe_top /items/fluffy_red_hat /items/foragers_bottoms /items/foragers_top /items/frost_staff /items/furious_spear /items/furious_spear_refined /items/gatherer_cape /items/gatherer_cape_refined /items/gator_vest /items/gemini_gloves /items/gemini_gloves_refined /items/giant_pouch /items/ginkgo_bow /items/ginkgo_crossbow /items/ginkgo_fire_staff /items/ginkgo_nature_staff /items/ginkgo_shield /items/ginkgo_water_staff /items/gluttonous_pouch /items/gobo_boomstick /items/gobo_boots /items/gobo_bracers /items/gobo_chaps /items/gobo_defender /items/gobo_hood /items/gobo_shooter /items/gobo_slasher /items/gobo_smasher /items/gobo_stabber /items/gobo_tunic /items/grandmaster_alchemy_charm /items/grandmaster_attack_charm /items/grandmaster_brewing_charm /items/grandmaster_cheesesmithing_charm /items/grandmaster_cooking_charm /items/grandmaster_crafting_charm /items/grandmaster_defense_charm /items/grandmaster_enhancing_charm /items/grandmaster_foraging_charm /items/grandmaster_intelligence_charm /items/grandmaster_magic_charm /items/grandmaster_melee_charm /items/grandmaster_milking_charm /items/grandmaster_ranged_charm /items/grandmaster_stamina_charm /items/grandmaster_tailoring_charm /items/grandmaster_woodcutting_charm /items/granite_bludgeon /items/griffin_bulwark /items/griffin_bulwark_refined /items/griffin_chaps /items/griffin_tunic /items/grizzly_bear_shoes /items/guzzling_pouch /items/holy_alembic /items/holy_boots /items/holy_brush /items/holy_buckler /items/holy_bulwark /items/holy_chisel /items/holy_enhancer /items/holy_gauntlets /items/holy_hammer /items/holy_hatchet /items/holy_helmet /items/holy_mace /items/holy_needle /items/holy_plate_body /items/holy_plate_legs /items/holy_pot /items/holy_shears /items/holy_spatula /items/holy_spear /items/holy_sword /items/icy_robe_bottoms /items/icy_robe_top /items/infernal_battlestaff /items/jackalope_staff /items/knights_aegis /items/knights_aegis_refined /items/kraken_chaps /items/kraken_chaps_refined /items/kraken_tunic /items/kraken_tunic_refined /items/large_pouch /items/linen_boots /items/linen_gloves /items/linen_hat /items/linen_robe_bottoms /items/linen_robe_top /items/lumberjacks_bottoms /items/lumberjacks_top /items/luna_robe_bottoms /items/luna_robe_top /items/maelstrom_plate_body /items/maelstrom_plate_body_refined /items/maelstrom_plate_legs /items/maelstrom_plate_legs_refined /items/magicians_hat /items/magicians_hat_refined /items/magnetic_gloves /items/manticore_shield /items/marine_chaps /items/marine_tunic /items/marksman_bracers /items/marksman_bracers_refined /items/master_alchemy_charm /items/master_attack_charm /items/master_brewing_charm /items/master_cheesesmithing_charm /items/master_cooking_charm /items/master_crafting_charm /items/master_defense_charm /items/master_enhancing_charm /items/master_foraging_charm /items/master_intelligence_charm /items/master_magic_charm /items/master_melee_charm /items/master_milking_charm /items/master_ranged_charm /items/master_stamina_charm /items/master_tailoring_charm /items/master_woodcutting_charm /items/medium_pouch /items/necklace_of_efficiency /items/necklace_of_speed /items/necklace_of_wisdom /items/orions_belt /items/orions_belt_refined /items/orions_shield /items/orions_shield_refined /items/panda_gloves /items/pathbreaker_boots /items/pathbreaker_boots_refined /items/pathfinder_boots /items/pathfinder_boots_refined /items/pathseeker_boots /items/pathseeker_boots_refined /items/philosophers_earrings /items/philosophers_necklace /items/philosophers_ring /items/pincer_gloves /items/polar_bear_shoes /items/purpleheart_bow /items/purpleheart_crossbow /items/purpleheart_fire_staff /items/purpleheart_nature_staff /items/purpleheart_shield /items/purpleheart_water_staff /items/radiant_boots /items/radiant_gloves /items/radiant_hat /items/radiant_robe_bottoms /items/radiant_robe_top /items/rainbow_alembic /items/rainbow_boots /items/rainbow_brush /items/rainbow_buckler /items/rainbow_bulwark /items/rainbow_chisel /items/rainbow_enhancer /items/rainbow_gauntlets /items/rainbow_hammer /items/rainbow_hatchet /items/rainbow_helmet /items/rainbow_mace /items/rainbow_needle /items/rainbow_plate_body /items/rainbow_plate_legs /items/rainbow_pot /items/rainbow_shears /items/rainbow_spatula /items/rainbow_spear /items/rainbow_sword /items/ranger_necklace /items/red_culinary_hat /items/redwood_bow /items/redwood_crossbow /items/redwood_fire_staff /items/redwood_nature_staff /items/redwood_shield /items/redwood_water_staff /items/regal_sword /items/regal_sword_refined /items/reptile_boots /items/reptile_bracers /items/reptile_chaps /items/reptile_hood /items/reptile_tunic /items/revenant_chaps /items/revenant_tunic /items/ring_of_armor /items/ring_of_critical_strike /items/ring_of_essence_find /items/ring_of_gathering /items/ring_of_rare_find /items/ring_of_regeneration /items/ring_of_resistance /items/rippling_trident /items/rippling_trident_refined /items/rough_boots /items/rough_bracers /items/rough_chaps /items/rough_hood /items/rough_tunic /items/royal_fire_robe_bottoms /items/royal_fire_robe_bottoms_refined /items/royal_fire_robe_top /items/royal_fire_robe_top_refined /items/royal_nature_robe_bottoms /items/royal_nature_robe_bottoms_refined /items/royal_nature_robe_top /items/royal_nature_robe_top_refined /items/royal_water_robe_bottoms /items/royal_water_robe_bottoms_refined /items/royal_water_robe_top /items/royal_water_robe_top_refined /items/shoebill_shoes /items/sighted_bracers /items/silk_boots /items/silk_gloves /items/silk_hat /items/silk_robe_bottoms /items/silk_robe_top /items/sinister_cape /items/sinister_cape_refined /items/small_pouch /items/snail_shell_helmet /items/snake_fang_dirk /items/sorcerer_boots /items/soul_hunter_crossbow /items/spiked_bulwark /items/stalactite_spear /items/sundering_crossbow /items/sundering_crossbow_refined /items/tailors_bottoms /items/tailors_top /items/talisman_belt /items/taurus_slasher /items/taurus_slasher_refined /items/tome_of_healing /items/tome_of_the_elements /items/trainee_alchemy_charm /items/trainee_attack_charm /items/trainee_brewing_charm /items/trainee_cheesesmithing_charm /items/trainee_cooking_charm /items/trainee_crafting_charm /items/trainee_defense_charm /items/trainee_enhancing_charm /items/trainee_foraging_charm /items/trainee_intelligence_charm /items/trainee_magic_charm /items/trainee_melee_charm /items/trainee_milking_charm /items/trainee_ranged_charm /items/trainee_stamina_charm /items/trainee_tailoring_charm /items/trainee_woodcutting_charm /items/treant_shield /items/turtle_shell_body /items/turtle_shell_legs /items/umbral_boots /items/umbral_bracers /items/umbral_chaps /items/umbral_hood /items/umbral_tunic /items/vampire_fang_dirk /items/vampiric_bow /items/verdant_alembic /items/verdant_boots /items/verdant_brush /items/verdant_buckler /items/verdant_bulwark /items/verdant_chisel /items/verdant_enhancer /items/verdant_gauntlets /items/verdant_hammer /items/verdant_hatchet /items/verdant_helmet /items/verdant_mace /items/verdant_needle /items/verdant_plate_body /items/verdant_plate_legs /items/verdant_pot /items/verdant_shears /items/verdant_spatula /items/verdant_spear /items/verdant_sword /items/vision_helmet /items/vision_shield /items/watchful_relic /items/werewolf_slasher /items/wizard_necklace /items/wooden_bow /items/wooden_crossbow /items/wooden_fire_staff /items/wooden_nature_staff /items/wooden_shield /items/wooden_water_staff".split(
      " "
    ))
      itemKinds[id] = "equipment";
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/cupcake /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/gummy /items/marsberry_cake /items/marsberry_donut /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/spaceberry_cake /items/spaceberry_donut /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/yogurt".split(
      " "
    ))
      supplyFields[id] = "food";
    for (const id of "/items/attack_coffee /items/channeling_coffee /items/critical_coffee /items/defense_coffee /items/dragon_scale_coffee /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/melee_coffee /items/ranged_coffee /items/stamina_coffee /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee".split(
      " "
    ))
      supplyFields[id] = "drinks";
    readerOptions = { itemKinds, supplyFields };
    return readerOptions;
  }
  function fetchWithTimeout(url, options, timeoutMs) {
    if (typeof AbortController !== "function") return pageWindow.fetch(url, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return Promise.resolve(pageWindow.fetch(url, { ...options, signal: controller.signal })).finally(() =>
      clearTimeout(timer)
    );
  }
  globalThis.MwiPlannerViewedFragment = (game, raw, loadout, at) =>
    plannerViewedFragment(game, raw, loadout, at, linkReaderOptions());
  function captureStableLinkGame() {
    const game = findMwiGameState();
    const chosen = new URLSearchParams(location.search).get("characterId");
    const userId = game.character.userID ?? game.character.userId;
    if (
      !["/game", "/game/"].includes(location.pathname) ||
      (chosen && Number(chosen) !== Number(game.character.id)) ||
      (userId && game.state.user?.id && Number(userId) !== Number(game.state.user.id))
    ) {
      throw Error("The selected character is changing");
    }
    const snapshot = capturePlannerCharacterMinimized(undefined, linkReaderOptions().itemKinds, true, game);
    delete snapshot.consumableStock;
    return { game, snapshot };
  }
  globalThis.MwiPlannerCaptureSnapshotSync = function () {
    const { snapshot } = captureStableLinkGame();
    delete snapshot.accountProof;
    return snapshot;
  };
  globalThis.MwiPlannerCaptureForLink = async function () {
    const { game, snapshot } = captureStableLinkGame();
    let teammate;
    try {
      teammate = captureViewedPlannerTeammate(game);
    } catch {
      /* The dialog may have closed. */
    }
    const teammates = teammate ? [teammate] : [];
    let party;
    const partyInfo = plannerPartyInfo(game);
    if (partyInfo !== undefined) {
      const current = plannerCurrentParty(game, partyInfo);
      const ownerKey = (game.host.startsWith("test.") ? "test:" : "live:") + game.character.id;
      const members = current.members.map((row) => {
        const member = {
          characterId: row.characterId,
          name: row.name,
          loadoutId: row.loadoutId,
          expectsSelectedLoadout: row.loadoutId > 0
        };
        if (teammate?.characterId === row.characterId && (!row.name || row.name === teammate.name)) {
          if (teammate.player) member.profile = teammate;
          if (teammate.preset)
            member.loadout = {
              ...teammate,
              selected: row.loadoutId > 0 && Number(teammate.preset.id) === row.loadoutId
            };
        }
        return member;
      });
      party = {
        ownerKey,
        id: current.id,
        observedAt: Date.now(),
        members,
        actionHrid: current.actionHrid,
        difficultyTier: current.difficultyTier
      };
    }
    // The guild reader only returns minimized records belonging to this character.
    try {
      teammates.push(...(pageWindow.__mwiGuildCreditBridge?.viewedForPlanner?.(game.character.id, game) || []));
    } catch {
      /* Optional assistant. */
    }
    const inviteRecords = Promise.resolve()
      .then(() => readPlannerInviteViews(game, pageWindow.indexedDB))
      .catch(() => []);
    if (snapshot.accountProof) {
      try {
        const proofs = await plannerSiblingProofs(game, (url, options) => fetchWithTimeout(url, options, 3000));
        if (Object.keys(proofs).length) snapshot.siblingProofs = proofs;
      } catch {
        /* The current character still has its own proof. */
      }
    }
    return {
      schema: "mwi-planner-sync-v2",
      snapshots: [snapshot],
      teammates: teammates.concat(await inviteRecords),
      party
    };
  };
})();

// ---- planner-sidebar-link.js ----
// Keep this module identical across the assistants so each script can run independently.
/* global GM_setClipboard */
(function () {
  "use strict";

  if (
    typeof window === "undefined" ||
    window.top !== window.self ||
    window.location.protocol !== "https:" ||
    !/^(?:(?:www|test)\.)?milkywayidle(?:cn)?\.com$/i.test(window.location?.hostname ?? "")
  )
    return;

  const ownerAttribute = "data-layu-planner-sidebar-owner";
  const linkAttribute = "data-layu-planner-sidebar-link";
  const sidebarSelector = '[class*="NavigationBar_minorNavigationLinks__"]';
  const rowPrefix = "NavigationBar_minorNavigationLink__";
  function createPlannerNetwork(win, preferred = "https://layu.love") {
    const primary = "https://layu.love";
    const backup = "https://layu.shapez.ltd";
    const requested = String(preferred).replace(/\/+$/, "");
    const custom = ![primary, backup].includes(requested);
    let selected = custom ? requested : primary;
    let expires = 0;
    let pending;
    const listeners = new Set();

    function probe() {
      return new Promise((resolve) => {
        let image;
        let timer;
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          win.clearTimeout?.(timer);
          if (image) {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
          }
          resolve(ok);
        };
        try {
          image = new win.Image();
          image.referrerPolicy = "no-referrer";
          image.onload = () => finish(image.naturalWidth > 0);
          image.onerror = () => finish(false);
          timer = win.setTimeout(() => finish(false), 2500);
          image.src = primary + "/favicon.ico?mwi_net=" + Date.now();
        } catch {
          finish(false);
        }
      });
    }

    function resolve() {
      if (custom || Date.now() < expires) return Promise.resolve(selected);
      if (pending) return pending;
      pending = probe().then((ok) => {
        selected = ok ? primary : backup;
        expires = Date.now() + (ok ? 60000 : 15000);
        pending = null;
        for (const listener of listeners) {
          try {
            listener(selected);
          } catch {
            /* A removed sidebar must not block navigation. */
          }
        }
        return selected;
      });
      return pending;
    }

    function watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    return {
      resolve,
      watch,
      current: () => selected,
      isFresh: () => custom || Date.now() < expires,
      invalidate: () => {
        expires = 0;
      }
    };
  }
  const network = createPlannerNetwork(window);
  let plannerUrl = network.current() + "/";
  network.watch((origin) => {
    plannerUrl = origin + "/";
    for (const link of document.querySelectorAll("a[" + linkAttribute + "]")) {
      try {
        const target = new URL(link.href);
        if (!["https://layu.love", "https://layu.shapez.ltd"].includes(target.origin)) continue;
        const next = origin + target.pathname + target.search + target.hash;
        if (link.href !== next) link.href = next;
      } catch {
        // Ignore malformed hrefs.
      }
    }
  });

  function readLocale() {
    let savedLocale;
    try {
      savedLocale = window.localStorage.getItem("i18nextLng");
    } catch {
      // The browser may block access to local storage.
    }
    return savedLocale || window.navigator?.language || document.documentElement?.lang || "en";
  }

  function isDesktopClient() {
    return (
      /\b(?:Electron|Valve Steam)\b/i.test(window.navigator?.userAgent || "") ||
      Boolean(window.process?.versions?.electron)
    );
  }

  function copyTextSync(text) {
    try {
      if (typeof GM_setClipboard === "function") {
        GM_setClipboard(text, "text");
        return true;
      }
    } catch {
      // Fall through to DOM and Clipboard API fallbacks.
    }
    let copied = false;
    const prevActive = document.activeElement;
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      (document.body || document.documentElement)?.appendChild(ta);
      try {
        ta.focus({ preventScroll: true });
      } catch {
        ta.focus();
      }
      ta.select();
      copied = Boolean(document.execCommand?.("copy"));
      ta.remove();
    } catch {
      // Fall through to Clipboard API fallback.
    } finally {
      try {
        if (prevActive && prevActive.isConnected !== false && typeof prevActive.focus === "function") {
          prevActive.focus({ preventScroll: true });
        }
      } catch {
        // Ignore focus restoration errors.
      }
    }
    if (!copied) {
      try {
        if (typeof window.navigator?.clipboard?.writeText === "function") {
          window.navigator.clipboard.writeText(text).catch(() => {});
          return true;
        }
      } catch {
        // Ignore clipboard errors.
      }
    }
    return copied;
  }

  function copySnapshotForExternalBrowser() {
    try {
      const snap = globalThis.MwiPlannerCaptureSnapshotSync?.();
      if (!snap || !(Number(snap.characterId) > 0) || !snap.name) return false;
      return copyTextSync(JSON.stringify(snap));
    } catch {
      return false;
    }
  }

  function flashCopiedHint(link) {
    if (!link) return;
    const locale = readLocale();
    const hint = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
      ? "已複製，去瀏覽器貼上"
      : /^zh(?:-|$)/i.test(locale)
        ? "已复制，去浏览器粘贴"
        : "Copied, paste in browser";
    const original = link.dataset?.layuOrigText || link.textContent;
    if (link.dataset) link.dataset.layuOrigText = original;
    link.textContent = `${original} (${hint})`;
    window.clearTimeout(Number(link.dataset?.layuHintTimer || 0));
    const timer = window.setTimeout(() => {
      if (link.textContent.includes(hint)) link.textContent = link.dataset?.layuOrigText || original;
      if (link.dataset) delete link.dataset.layuHintTimer;
    }, 4500);
    if (link.dataset) link.dataset.layuHintTimer = String(timer);
  }

  function prepareClipboardFallback(link, route) {
    const copied = copySnapshotForExternalBrowser();
    if (copied && link) {
      link.href = `${plannerUrl}?mwi_entry=${route}&mwi_clip=1#${route}`;
      flashCopiedHint(link);
      window.clearTimeout(Number(link.dataset?.layuClipTimer || 0));
      const clipTimer = window.setTimeout(() => {
        if (link.dataset) delete link.dataset.layuClipTimer;
        if (link.href.includes("mwi_clip=1")) {
          try {
            const target = new URL(link.href);
            target.searchParams.delete("mwi_clip");
            link.href = target.href;
          } catch {
            // Ignore malformed hrefs.
          }
        }
      }, 5000);
      if (link.dataset) link.dataset.layuClipTimer = String(clipTimer);
    }
    return copied;
  }

  // Only a random rendezvous ID appears in the address. The new tab cannot navigate the game tab.
  function openPlanner(route, kind, readPayload) {
    const id = window.crypto.randomUUID();
    let target;
    const tab = window.open("about:blank", "_blank");
    if (!tab) return false;
    tab.opener = null;
    const payload = Promise.resolve()
      .then(readPayload)
      .catch(() => null);
    function stop() {
      window.clearInterval(timer);
      window.removeEventListener("message", ready);
    }
    async function ready(event) {
      if (
        !target ||
        event.origin !== target.origin ||
        event.source !== tab ||
        event.data?.type !== "mwi-planner-ready" ||
        event.data.id !== id
      )
        return;
      stop();
      const data = await payload;
      if (data && !tab.closed) {
        try {
          tab.postMessage({ type: "mwi-planner-delivery", id, kind, payload: data }, target.origin);
        } catch {
          // Ignore closed or unreachable target tab.
        }
      }
    }
    const deadline = Date.now() + 60000;
    const timer = window.setInterval(() => {
      if (tab.closed || Date.now() > deadline) return stop();
      if (target) {
        try {
          tab.postMessage({ type: "mwi-planner-offer", id }, target.origin);
        } catch {
          stop();
        }
      }
    }, 300);
    window.addEventListener("message", ready);
    network
      .resolve()
      .then((origin) => {
        if (tab.closed) return stop();
        target = new URL(origin);
        target.hash = route;
        if (kind === "bundle") target.searchParams.set("mwi_entry", route);
        target.searchParams.set("handoff", id);
        tab.location.replace(target.href);
      })
      .catch(() => stop());
    return true;
  }

  // Each isolated userscript world can launch its own room, even when another owns the sidebar.
  globalThis.MwiPlannerOpenLabyrinthRoom = (room) => openPlanner("simulator", "room", () => room);

  globalThis.MwiPlannerOpenRoomInOptimizer = (room) => openPlanner("labyrinth", "room", () => room);

  async function captureBundle() {
    const bundle = { schema: "mwi-planner-sync-v2", snapshots: [], teammates: [] };
    try {
      const capture = globalThis.MwiPlannerCaptureForLink;
      if (capture) return await capture();
    } catch {
      /* A game in transition may still have a cached snapshot on the planner side. */
    }
    return bundle;
  }

  function start() {
    const root = document.documentElement;
    // The DOM is shared even when the userscript manager gives each script its own sandbox.
    const clickOwner = "data-layu-planner-sidebar-handoff";
    const fallbackOwner = "data-layu-planner-sidebar-clip-fallback";
    if (!root.hasAttribute(fallbackOwner)) {
      root.setAttribute(fallbackOwner, "");
      const ownsHandoff = !root.hasAttribute(clickOwner);
      if (ownsHandoff) root.setAttribute(clickOwner, "");
      network.resolve();
      window.addEventListener("online", () => {
        network.invalidate();
        network.resolve();
      });
      window.addEventListener("focus", () => network.resolve());
      const followNativeLink = (event, link) => {
        if (network.isFresh()) return;
        event.preventDefault();
        network.resolve().then((origin) => {
          try {
            const target = new URL(link.href);
            link.href = origin + target.pathname + target.search + target.hash;
          } catch {
            // Keep existing href if malformed.
          }
          link.click();
        });
      };
      const onLinkClick = (event) => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
        const link = event.target.closest?.(`a[${linkAttribute}]`);
        const route = link?.getAttribute(linkAttribute);
        if (!["labyrinth", "simulator"].includes(route)) return;
        if (isDesktopClient()) {
          if (event.type === "click") {
            prepareClipboardFallback(link, route);
            event.stopImmediatePropagation?.();
          }
          followNativeLink(event, link);
          return;
        }
        if (!ownsHandoff) return;
        if (openPlanner(route, "bundle", captureBundle)) {
          event.preventDefault();
        } else if (event.type === "click") {
          prepareClipboardFallback(link, route);
          followNativeLink(event, link);
        }
      };
      document.addEventListener("click", onLinkClick, true);
      document.addEventListener("auxclick", onLinkClick, true);
    }
    if (root.hasAttribute(ownerAttribute)) {
      if (!root.hasAttribute("data-layu-planner-sidebar-arrival")) {
        root.setAttribute("data-layu-planner-sidebar-arrival", "");
        const linkSel = "a[" + linkAttribute + "]";
        let upgradeQueued = false;
        const upgrade = () => {
          upgradeQueued = false;
          for (const link of root.querySelectorAll(linkSel)) {
            const route = link.getAttribute(linkAttribute);
            if (!["labyrinth", "simulator"].includes(route)) continue;
            if (link.href.includes("mwi_clip=1")) continue;
            const next = plannerUrl + "?mwi_entry=" + route + "#" + route;
            if (link.href !== next) link.href = next;
          }
        };
        const scheduleUpgrade = () => {
          if (upgradeQueued) return;
          upgradeQueued = true;
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(upgrade);
          } else {
            Promise.resolve().then(upgrade);
          }
        };
        const hasPlannerLink = (nodes) => {
          if (!nodes || !nodes.length) return false;
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (node?.nodeType === 1 && (node.matches?.(linkSel) || node.querySelector?.(linkSel))) {
              return true;
            }
          }
          return false;
        };
        new MutationObserver((records) => {
          for (let i = 0; i < records.length; i++) {
            if (hasPlannerLink(records[i].addedNodes) || hasPlannerLink(records[i].removedNodes)) {
              scheduleUpgrade();
              return;
            }
          }
        }).observe(root, { childList: true, subtree: true });
        upgrade();
      }
      return;
    }
    root.setAttribute("data-layu-planner-sidebar-arrival", "");
    root.setAttribute(ownerAttribute, "");

    let sidebar;
    const entries = ["labyrinth", "simulator"].map((route) => {
      const link = document.createElement("a");
      link.setAttribute(linkAttribute, route);
      link.href = `${plannerUrl}?mwi_entry=${route}#${route}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.cssText = "color:#ffadc9;text-decoration:none;overflow-wrap:anywhere";
      return link;
    });
    const [labyrinth, simulator] = entries;

    let lastLocale = "";
    function localize() {
      const locale = readLocale();
      if (locale === lastLocale) return;
      lastLocale = locale;
      const [hint, ...names] = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
        ? ["在新分頁開啟", "迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"]
        : /^zh(?:-|$)/i.test(locale)
          ? ["在新标签页打开", "迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"]
          : ["opens in a new tab", "Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
      entries.forEach((link, index) => {
        const name = names[index];
        if (link.dataset) link.dataset.layuOrigText = name;
        if (!link.dataset?.layuHintTimer && link.textContent !== name) {
          link.textContent = name;
        }
        const ariaLabel = `${name} (${hint})`;
        if (link.getAttribute?.("aria-label") !== ariaLabel) {
          link.setAttribute("aria-label", ariaLabel);
        }
      });
    }

    const isOwnEntry = (node) => {
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return Boolean(el && entries.some((entry) => entry === el || entry.contains?.(el)));
    };
    const localeObserver = new MutationObserver((records) => {
      if (records.every((record) => isOwnEntry(record.target))) return;
      localize();
    });

    let observingRoot = false;
    const sidebarObserver = new MutationObserver((records) => {
      if (!sidebar?.isConnected || records.some((record) => record.target === sidebar)) mount();
    });

    function watchSidebar() {
      if (sidebar?.isConnected) {
        if (observingRoot) {
          sidebarObserver.disconnect();
          observingRoot = false;
        } else {
          sidebarObserver.disconnect();
        }
        sidebarObserver.observe(sidebar, { childList: true });
        for (let ancestor = sidebar.parentElement; ancestor; ancestor = ancestor.parentElement) {
          sidebarObserver.observe(ancestor, { childList: true });
        }
      } else if (!observingRoot) {
        sidebarObserver.disconnect();
        sidebarObserver.observe(root, { childList: true, subtree: true });
        observingRoot = true;
      }
    }

    function mount() {
      const nextSidebar = sidebar?.isConnected ? sidebar : document.querySelector(sidebarSelector);
      if (nextSidebar !== sidebar) {
        localeObserver.disconnect();
        if (nextSidebar) localeObserver.observe(nextSidebar, { characterData: true, childList: true, subtree: true });
        sidebar = nextSidebar;
        watchSidebar();
      }
      if (!sidebar) return;

      for (const row of sidebar.children) {
        if (row.hasAttribute(linkAttribute)) continue;
        const rowClass = [...row.classList].find((name) => name.startsWith(rowPrefix));
        if (!rowClass) continue;

        localize();
        for (const link of entries) {
          if (link.className !== rowClass) link.className = rowClass;
        }
        // Third-party tools may prepend their own rows after this module starts.
        if (sidebar.firstElementChild !== labyrinth) sidebar.prepend(labyrinth);
        if (labyrinth.nextElementSibling !== simulator) labyrinth.after(simulator);
        return;
      }
    }

    watchSidebar();
    mount();
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();

// ---- app.js ----
(function (root) {
  "use strict";
  if (!/^(www\.)?milkywayidle(cn)?\.com$/.test(location.hostname) || !/^\/game\/?$/.test(location.pathname)) return;
  const app = root.MWILoadoutScenes;
  if (app.started) return;
  app.started = true;
  const { Core, Adapter, Store } = app;
  const css = ":host {\n  display: block;\n  width: 21.25rem;\n  max-width: 100%;\n  min-width: 0;\n  text-align: left;\n  color: #eef0f8;\n  font: inherit;\n  font-size: 13px;\n  line-height: 1.45;\n  --scene-bg: #151824;\n  --scene-inset: #11141d;\n  --scene-surface: rgba(255, 255, 255, 0.05);\n  --scene-surface-hover: rgba(255, 255, 255, 0.1);\n  --scene-line: rgba(255, 255, 255, 0.075);\n  --scene-line-soft: rgba(255, 255, 255, 0.05);\n  --scene-line-strong: rgba(255, 255, 255, 0.14);\n  --scene-primary: #4c63c4;\n  --scene-primary-hover: #5a72d4;\n  --scene-muted: #969db8;\n  --scene-faint: #6c7391;\n  --scene-warn: #f2c46d;\n  --scene-ok: #6ad89a;\n  --scene-danger: #ec868e;\n  --scene-danger-bg: rgba(236, 134, 142, 0.14);\n  --scene-ease: cubic-bezier(0.16, 1, 0.3, 1);\n}\n* { box-sizing: border-box; }\nsection {\n  overflow-wrap: anywhere;\n  margin: 10px 0 12px;\n  padding: 10px;\n  background: var(--scene-bg);\n  border: 1px solid var(--scene-line);\n  border-radius: 8px;\n}\n:host([data-overview]) { width: 100%; }\n:host([data-overview]) section {\n  margin: 0;\n  padding: 6px 10px 10px;\n  border: 0;\n  border-radius: 0;\n  border-bottom: 1px solid var(--scene-line);\n}\n\np { margin: 0; line-height: 1.45; }\n\n/* Workspace header */\n.header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  margin-bottom: 8px;\n  border-bottom: 1px solid var(--scene-line-soft);\n}\n#scene-title {\n  display: flex;\n  align-items: center;\n  min-height: 30px;\n  margin: 0;\n  padding: 4px 10px 6px;\n  font: inherit;\n  font-weight: 500;\n  color: #ffffff;\n}\n\n.header-actions {\n  display: flex;\n  align-items: center;\n  gap: 2px;\n  flex: 0 0 auto;\n  padding-bottom: 2px;\n}\n\n/* Base Controls */\nbutton, input, textarea, select {\n  font: inherit;\n  border-radius: 6px;\n}\nbutton {\n  color: inherit;\n  background: var(--scene-surface);\n  border: 1px solid var(--scene-line);\n  padding: 4px 10px;\n  min-height: 30px;\n  cursor: pointer;\n  text-align: start;\n  max-width: 100%;\n  min-width: 0;\n  overflow-wrap: anywhere;\n  transition: background-color .14s var(--scene-ease), border-color .14s var(--scene-ease), color .14s ease;\n}\nbutton:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: var(--scene-line-strong);\n  color: #ffffff;\n}\nbutton[aria-pressed=\"true\"], button.primary {\n  background: var(--scene-primary);\n  border-color: rgba(142, 164, 255, 0.42);\n  color: #ffffff;\n}\nbutton.primary:hover:not(:disabled) {\n  background: var(--scene-primary-hover);\n  border-color: rgba(158, 178, 255, 0.65);\n}\nbutton.danger {\n  background: var(--scene-danger-bg);\n  border-color: rgba(236, 134, 142, 0.5);\n  color: var(--scene-danger);\n}\nbutton.danger:hover:not(:disabled) { background: rgba(236, 134, 142, 0.24); }\nbutton.danger-text { color: var(--scene-danger); }\nbutton.danger-hover:hover:not(:disabled) {\n  color: var(--scene-danger);\n  background: var(--scene-danger-bg);\n  border-color: transparent;\n}\nbutton:disabled { opacity: .45; cursor: not-allowed; }\nbutton:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible, li:focus, a:focus-visible {\n  outline: 2px solid #9ecfff;\n  outline-offset: 2px;\n}\n\n.icon-btn {\n  width: 28px;\n  min-height: 28px;\n  padding: 0;\n  flex: 0 0 28px;\n  display: inline-grid;\n  place-items: center;\n  background: transparent;\n  border-color: transparent;\n  color: var(--scene-muted);\n}\n.icon-btn:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.compact-btn {\n  min-height: 28px;\n  padding: 3px 9px;\n  font-size: 0.92em;\n  font-weight: 500;\n  white-space: nowrap;\n  text-align: center;\n}\n.ghost-btn {\n  background: transparent;\n  border-color: transparent;\n  color: var(--scene-muted);\n  padding: 3px 8px;\n}\n.ghost-btn:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.copy-btn {\n  min-width: 5.5em;\n  text-align: center;\n}\nbutton.is-copied,\nbutton.is-copied:hover:not(:disabled) {\n  color: var(--scene-ok);\n}\nbutton.primary.is-copied,\nbutton.primary.is-copied:hover:not(:disabled) {\n  background: rgba(106, 216, 154, 0.22);\n  border-color: rgba(106, 216, 154, 0.55);\n  color: #d8fbe6;\n}\nsvg {\n  width: 14px;\n  height: 14px;\n  fill: none;\n  stroke: currentColor;\n  stroke-width: 1.7;\n  stroke-linecap: round;\n  stroke-linejoin: round;\n}\n\ninput, textarea, select {\n  color: #eef0f8;\n  background: var(--scene-inset);\n  border: 1px solid var(--scene-line-strong);\n  padding: 5px 9px;\n  min-height: 30px;\n  min-width: 0;\n  width: 100%;\n  caret-color: #9ecfff;\n  transition: border-color .14s ease;\n}\ninput::placeholder, textarea::placeholder { color: var(--scene-faint); }\ntextarea { resize: vertical; }\n\n/* Simulator Export & Multi-Player Import */\n.import-match-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n.import-choice-row { display: grid; gap: 4px; }\n.sim-export { gap: 8px; }\n.simulator-source, .simulator-targets {\n  min-width: 0;\n  margin: 0;\n  padding: 0;\n  border: 0;\n}\n.simulator-source legend, .simulator-targets legend {\n  margin-bottom: 5px;\n  padding: 0;\n  font-size: 0.85em;\n  color: var(--scene-faint);\n}\n.sim-source-chips {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n  max-height: 108px;\n  overflow-y: auto;\n}\n.sim-chip {\n  min-height: 26px;\n  padding: 2px 9px;\n  font-size: 0.9em;\n  border-radius: 5px;\n  border-color: transparent;\n  background: rgba(255, 255, 255, 0.04);\n  color: var(--scene-muted);\n}\n.sim-chip:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.sim-target-grid {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 2px;\n  background: var(--scene-inset);\n  border: 1px solid var(--scene-line);\n  border-radius: 6px;\n  padding: 3px;\n}\n.simulator-export-target {\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 2px 8px;\n  width: 100%;\n  min-height: 30px;\n  padding: 4px 8px;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  text-align: left;\n}\n.simulator-export-target:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n}\n.simulator-export-target small {\n  color: var(--scene-faint);\n  font-size: 0.82em;\n  overflow-wrap: anywhere;\n}\n.simulator-export-target[aria-pressed=\"true\"] small { color: #d9e2ff; }\n.sim-result {\n  display: grid;\n  gap: 6px;\n  padding-top: 8px;\n  border-top: 1px solid var(--scene-line-soft);\n}\n.sim-route { font-size: 0.9em; color: #e4e7f7; }\n.sim-warn { font-size: 0.85em; color: var(--scene-warn); }\n\n/* Scene Chips Row */\n.choices {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 5px;\n}\n.choice-chip {\n  min-height: 30px;\n  padding: 4px 10px;\n  border-radius: 6px;\n  background: rgba(255, 255, 255, 0.045);\n  border-color: var(--scene-line);\n  -webkit-touch-callout: none;\n  user-select: none;\n}\n.add-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 4px;\n  min-height: 30px;\n  padding: 4px 8px;\n  border-radius: 6px;\n  border-color: transparent;\n  background: transparent;\n  color: var(--scene-muted);\n  white-space: nowrap;\n}\n.add-btn:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.add-btn.compact-icon {\n  width: 30px;\n  padding: 0;\n  flex: 0 0 30px;\n}\n.add-btn.compact-icon .add-label { display: none; }\n.import-btn {\n  min-height: 30px;\n  padding: 4px 8px;\n  border-radius: 6px;\n  border-color: transparent;\n  background: transparent;\n  color: var(--scene-muted);\n  white-space: nowrap;\n}\n.import-btn:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.empty { color: var(--scene-faint); font-size: 0.92em; margin-inline-end: 2px; }\n.muted { color: var(--scene-muted); font-size: 0.9em; }\n\n/* Contextual Active Scene Panel */\n.active-scene {\n  margin-top: 8px;\n  padding: 7px 9px;\n  background: rgba(255, 255, 255, 0.03);\n  border: 1px solid var(--scene-line-soft);\n  border-inline-start: 2px solid var(--scene-ok);\n  border-radius: 6px;\n}\n.active-scene[data-state=\"diff\"] { border-inline-start-color: var(--scene-warn); }\n.active-head {\n  display: flex;\n  align-items: center;\n  gap: 4px;\n}\n.diff-toggle {\n  flex: 1 1 auto;\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 5px;\n  min-height: 26px;\n  padding: 2px 4px;\n  margin: -2px 0 -2px -4px;\n  border: 0;\n  background: transparent;\n  text-align: start;\n}\n.diff-toggle:hover:not(:disabled) { background: rgba(255, 255, 255, 0.05); border: 0; }\n.diff-toggle:disabled { opacity: 1; cursor: default; }\n.active-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  flex: 0 0 6px;\n  background: var(--scene-ok);\n}\n.active-scene[data-state=\"diff\"] .active-dot { background: var(--scene-warn); }\n.active-name { font-weight: 600; color: #eef0f8; }\n.active-sep { color: var(--scene-faint); }\n#summary { color: var(--scene-ok); font-weight: 500; }\n#summary.pending { color: var(--scene-warn); }\n.diff-caret {\n  display: inline-flex;\n  color: var(--scene-faint);\n  transition: transform .15s var(--scene-ease);\n}\n.active-scene.diff-open .diff-caret { transform: rotate(180deg); }\n\n.apply-bar {\n  display: grid;\n  gap: 4px;\n  margin-top: 6px;\n  padding-top: 6px;\n  border-top: 1px solid var(--scene-line-soft);\n}\n.apply-btn {\n  width: 100%;\n  min-height: 32px;\n  font-weight: 600;\n  text-align: center;\n}\n.apply-btn.is-pending {\n  opacity: 0.78;\n  cursor: progress;\n}\n.apply-hint {\n  font-size: 0.85em;\n  color: var(--scene-muted);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  min-height: 1.4em;\n}\n.apply-hint.is-warn { color: var(--scene-warn); }\n\n.active-actions {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 6px;\n  margin-top: 5px;\n  padding-top: 5px;\n  border-top: 1px solid var(--scene-line-soft);\n}\n.active-actions-left, .active-actions-right {\n  display: flex;\n  align-items: center;\n  gap: 2px;\n}\n.active-actions-right { margin-inline-start: auto; gap: 4px; }\n.update-button,\n.remove-button {\n  width: calc(4em + 24px);\n  flex: 0 0 auto;\n  text-align: center;\n}\n.remove-button.danger,\n.remove-button.danger:hover:not(:disabled) {\n  background: rgba(236, 134, 142, 0.24);\n  border-color: rgba(236, 134, 142, 0.65);\n  color: #ffd9dc;\n  font-weight: 600;\n}\n\n/* Difference List */\n.diff-panel {\n  margin-top: 7px;\n  padding-top: 6px;\n  border-top: 1px solid var(--scene-line-soft);\n}\nol { list-style: none; padding: 0; margin: 0; }\nli {\n  padding: 6px 0;\n  border-bottom: 1px solid var(--scene-line-soft);\n  overflow-wrap: anywhere;\n}\nli:last-child { border-bottom: 0; padding-bottom: 0; }\n.change-title {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 2px;\n}\n.change-title strong { flex: 1; font-weight: 500; color: #eef0f8; }\n.change-title button {\n  min-height: 24px;\n  border: 0;\n  background: transparent;\n  padding: 2px 6px;\n  color: #9ecfff;\n  font-size: 0.9em;\n}\n.change-title button:hover { background: rgba(158, 207, 255, 0.12); border: 0; }\n.unlocated-tag { color: var(--scene-warn); font-size: 0.85em; }\n.blocked-tag { color: var(--scene-danger); font-size: 0.82em; }\n.values {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);\n  gap: 6px;\n  font-size: 0.92em;\n}\n.values .current { color: var(--scene-muted); }\n.values .arrow { color: var(--scene-faint); }\n.values .goal { color: var(--scene-warn); }\ndetails summary {\n  padding: 4px 0;\n  cursor: pointer;\n  color: var(--scene-muted);\n  font-size: 0.9em;\n}\npre {\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  font-size: 0.84em;\n  padding: 7px 8px;\n  margin: 4px 0 0;\n  background: var(--scene-inset);\n  border-radius: 5px;\n}\n\n/* Inline Editors & Overflow Menu */\n.editor {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 7px;\n  margin-top: 8px;\n  padding: 8px 9px;\n  background: rgba(255, 255, 255, 0.03);\n  border: 1px solid var(--scene-line);\n  border-radius: 7px;\n}\n.editor-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n}\n.editor-title {\n  font-size: 0.92em;\n  font-weight: 500;\n  color: #eef0f8;\n}\n.inline-form-row {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 5px;\n}\n.inline-form-row input { flex: 1 1 140px; }\n.actions {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  flex-wrap: wrap;\n  gap: 5px;\n}\n.split-actions { justify-content: space-between; }\n\n.menu {\n  display: grid;\n  gap: 5px;\n  margin-bottom: 8px;\n  padding: 5px;\n  background: #1c2030;\n  border: 1px solid var(--scene-line-strong);\n  border-radius: 7px;\n  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.32);\n}\n.menu.menu-inline {\n  margin: 6px 0 0;\n}\n.menu-group {\n  display: grid;\n  gap: 3px;\n  padding-bottom: 5px;\n  border-bottom: 1px solid var(--scene-line);\n}\n.menu-label {\n  font-size: 0.82em;\n  color: var(--scene-faint);\n  padding: 2px 7px 0;\n}\n.menu-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 2px;\n}\n.menu button {\n  background: transparent;\n  border-color: transparent;\n  min-height: 30px;\n  padding: 4px 8px;\n  font-size: 0.92em;\n  color: #d9ddf0;\n}\n.menu button:hover:not(:disabled) {\n  background: var(--scene-surface-hover);\n  border-color: transparent;\n  color: #ffffff;\n}\n.menu button.danger-text { color: var(--scene-danger); }\n.menu button.danger-text:hover:not(:disabled) { background: var(--scene-danger-bg); color: var(--scene-danger); }\n.menu button.danger,\n.menu button.danger:hover:not(:disabled) {\n  background: rgba(236, 134, 142, 0.24);\n  border-color: rgba(236, 134, 142, 0.65);\n  color: #ffd9dc;\n  font-weight: 600;\n}\n\n/* Notice / Undo / Error — Non-shifting Floating Toast */\n.notice {\n  position: fixed;\n  inset: auto 18px 20px auto;\n  z-index: 99990;\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 6px;\n  max-width: min(360px, calc(100vw - 36px));\n  margin: 0;\n  padding: 7px 11px;\n  background: #191d2c;\n  border: 1px solid var(--scene-line-strong);\n  border-radius: 8px;\n  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.48);\n  font-size: 0.9em;\n  color: #eef0f8;\n}\n#status { flex: 1 1 120px; min-width: 0; overflow-wrap: anywhere; }\n#status.error { color: var(--scene-warn); }\n\n/* Slot Markers */\n:host([data-mwi-scene-marker]) {\n  display: block;\n  width: 100%;\n  max-width: 100%;\n  margin-top: 4px;\n  color: #ffe09c;\n  font: 11px/1.36 -apple-system, BlinkMacSystemFont, \"PingFang SC\", \"Microsoft YaHei\", sans-serif;\n}\n.target-markers {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 2px;\n  overflow-wrap: anywhere;\n}\n.target-value {\n  display: block;\n  padding: 1px 3px;\n  border-radius: 3px;\n  background: rgba(255, 190, 79, 0.16);\n  color: #ffe3a8;\n  font-weight: 600;\n}\n.target-ability {\n  background: #ffd06a;\n  color: #221a0a;\n  font-weight: 700;\n}\n.target-condition {\n  padding: 1px 3px;\n  color: #c5e6ff;\n  cursor: default;\n}\n\n[hidden] { display: none !important; }\n::selection { background: #4c63c4; color: #fff; }\n* { scrollbar-width: thin; scrollbar-color: rgba(255, 255, 255, 0.16) transparent; }\n@media (pointer: coarse) {\n  button, .icon-btn, .compact-btn, .choice-chip, .add-btn, .import-btn { min-height: 40px; }\n  .icon-btn { width: 40px; flex-basis: 40px; }\n}\n@media (max-width: 420px) {\n  .menu-grid { grid-template-columns: minmax(0, 1fr); }\n}\n@media (prefers-reduced-motion: reduce) {\n  * { scroll-behavior: auto !important; transition: none !important; }\n}\n";
  const MARKER_CSS = [
    "* { box-sizing: border-box; }",
    ':host([data-mwi-scene-marker]) { display: block; width: 100%; max-width: 100%; margin-top: 4px; color: #ffe09c; font: 11px/1.36 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; }',
    ".target-markers { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; overflow-wrap: anywhere; }",
    ".target-value { display: block; padding: 1px 3px; border-radius: 3px; background: rgba(255, 190, 79, 0.16); color: #ffe3a8; font-weight: 600; }",
    ".target-ability { background: #ffd06a; color: #221a0a; font-weight: 700; }",
    ".target-condition { padding: 1px 3px; color: #c5e6ff; cursor: default; }"
  ].join("\n");
  let markerSheet = null;
  function attachMarkerStyle(shadow) {
    if ("adoptedStyleSheets" in shadow && typeof CSSStyleSheet === "function") {
      try {
        if (!markerSheet) { markerSheet = new CSSStyleSheet(); markerSheet.replaceSync(MARKER_CSS); }
        shadow.adoptedStyleSheets = [markerSheet];
        return;
      } catch (_) { /* Fallback to inline style element. */ }
    }
    shadow.append(el("style", MARKER_CSS));
  }
  let mounted = null, context = null, rows = [], selectedId = null, busy = false, undo = null, confirmation = null;
  let last = "", loading = 0, failure = "", highlighted = [], highlightedSlots = [], comparingSetup = null, unresolved = [];
  const markers = new Map(), pickerGuides = new Map();
  let filteredLists = new Map();
  let menuId = null, pickerHighlights = [], prefilledHighlights = [], diffOpen = false;
  let cachedDiffKey = "", cachedPlan = null, cachedItemMap = null, cachedAbilityMap = null, pickerFrame = 0;
  let cachedTalismans = "";
  let lastPanel = null, lastRawRef = null, lastRawJson = "", lastCharacterId = 0;
  let lastRenderedPlan = null, lastRenderedKey = "", lastMissing = 0;
  let pendingApply = null, applyPollTimer = null, applyTimeoutTimer = null, simCopyTimer = null;
  const pickerSelector = '[class*="AbilitySlot_availableAbilities__"], [class*="ItemSelector_itemList__"], [class*="CombatTriggersSetting_combatTriggersEditMenu__"], ul[role="listbox"]';
  let channel = null;
  if (typeof BroadcastChannel === "function") {
    try { channel = new BroadcastChannel("mwi-layu-loadout-scenes"); } catch (_) { channel = null; }
  }

  function el(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }
  function button(text, handler, attrs = {}) {
    const node = el("button", text, { type: "button", ...attrs });
    node.addEventListener("click", handler);
    return node;
  }
  function svgIcon(kind) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    if (kind === "add") svg.innerHTML = '<path d="M8 3v10M3 8h10"/>';
    else if (kind === "more") svg.innerHTML = '<circle cx="3.2" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.1" fill="currentColor" stroke="none"/><circle cx="12.8" cy="8" r="1.1" fill="currentColor" stroke="none"/>';
    else if (kind === "close") svg.innerHTML = '<path d="M4 4l8 8M12 4l-8 8"/>';
    else if (kind === "caret") svg.innerHTML = '<path d="M4.5 6.25L8 9.75l3.5-3.5"/>';
    return svg;
  }
  const activeRows = () => rows.filter(row => !row.removedAt).sort((a, b) => a.createdAt - b.createdAt);
  const selected = () => activeRows().find(row => row.id === selectedId);
  const isCombat = ctx => ctx?.raw?.actionTypeHrid === "/action_types/combat";

  let messageTimer = null;
  function message(text, error = false) {
    if (!mounted) return;
    clearTimeout(messageTimer);
    mounted.status.textContent = text;
    mounted.status.classList.toggle("error", error);
    mounted.status.hidden = !text;
    mounted.retry.hidden = !error;
    mounted.notice.hidden = !text && !undo;
    if (text && !error && !undo) {
      messageTimer = setTimeout(() => {
        if (mounted && mounted.status.textContent === text && !undo) {
          mounted.status.textContent = "";
          mounted.status.hidden = true;
          mounted.notice.hidden = true;
        }
      }, 2800);
    }
  }
  function clearHighlights() {
    for (const element of highlighted) {
      element.removeAttribute("data-mwi-scene-change");
      element.removeAttribute("data-mwi-scene-pulse");
    }
    highlighted = [];
    for (const element of highlightedSlots) element.removeAttribute("data-mwi-scene-slot-change");
    highlightedSlots = [];
    comparingSetup?.removeAttribute("data-mwi-scene-comparing");
    comparingSetup = null;
    unresolved = [];
    syncChoiceFilters(new Map());
    for (const node of pickerHighlights) node.removeAttribute("data-mwi-scene-target");
    pickerHighlights = [];
    for (const node of prefilledHighlights) node.removeAttribute("data-mwi-scene-prefilled");
    prefilledHighlights = [];
    for (const { node } of pickerGuides.values()) node.remove();
    pickerGuides.clear();
    for (const { host } of markers.values()) host.remove();
    markers.clear();
    lastRenderedPlan = null;
    lastRenderedKey = "";
    lastMissing = 0;
  }
  function hasDisconnectedMarker() {
    for (const marker of markers.values()) if (!marker.host.isConnected) return true;
    return false;
  }
  function clearPendingApply() {
    pendingApply = null;
    clearInterval(applyPollTimer); applyPollTimer = null;
    clearTimeout(applyTimeoutTimer); applyTimeoutTimer = null;
  }
  function detach() {
    loading++;
    clearTimeout(messageTimer);
    clearTimeout(simCopyTimer); simCopyTimer = null;
    clearPendingApply();
    clearHighlights();
    mounted?.host.remove();
    mounted = null;
    context = null;
    rows = [];
    selectedId = null;
    last = "";
    lastPanel = null;
    lastRawRef = null;
    lastRawJson = "";
    lastCharacterId = 0;
    undo = null;
    confirmation = null;
    diffOpen = false;
    cachedDiffKey = "";
    cachedPlan = null;
    cachedItemMap = null;
    cachedAbilityMap = null;
    cachedTalismans = "";
    if (pickerFrame) { cancelAnimationFrame(pickerFrame); pickerFrame = 0; }
  }
  function currentContext() {
    const fresh = Adapter.current();
    if (!fresh || fresh.scope !== context?.scope || fresh.details !== context.details) {
      throw Error("当前角色或父配装已变化，请在对应配装下重试。");
    }
    return fresh;
  }
  function notify(ctx) {
    channel?.postMessage({ scope: ctx.scope });
  }
  async function reload() {
    const token = ++loading, scope = context?.scope;
    if (!scope) return;
    try {
      const result = await Store.list(scope);
      if (token !== loading || context?.scope !== scope) return;
      rows = result;
      if (!selected()) selectedId = null;
      render();
      message(failure, Boolean(failure));
    } catch (error) {
      if (token === loading) message(error.message, true);
    }
  }
  async function run(work) {
    if (busy || !mounted) return;
    const ui = mounted;
    busy = true;
    render();
    let success = false;
    try {
      await work();
      success = mounted === ui;
    } catch (error) {
      if (mounted === ui) message(error.message || "操作失败，请重试。", true);
    } finally {
      busy = false;
      if (mounted) render();
    }
    return success;
  }
  function setDiffOpen(open) {
    if (!mounted) return;
    diffOpen = Boolean(open);
    mounted.differences.hidden = !diffOpen;
    mounted.diffToggle.setAttribute("aria-expanded", String(diffOpen));
    mounted.activeScene.classList.toggle("diff-open", diffOpen);
  }
  async function saveNew() {
    const success = await run(async () => {
      const ctx = currentContext(), title = Core.name(mounted.name.value), ui = mounted;
      let row;
      try { row = await Store.create(ctx, title, ui.overwrite?.name === title ? ui.overwrite : null); }
      catch (error) {
        if (error.code !== "NAME_EXISTS" || mounted !== ui) throw error;
        ui.overwrite = error.existing;
        ui.overwriteNote.textContent = `再次点击将覆盖“${title}”的原有内容。`;
        ui.overwriteNote.hidden = false;
        return;
      }
      notify(ctx);
      if (mounted !== ui) return;
      selectedId = row.id;
      diffOpen = false;
      mounted.name.value = "";
      mounted.form.hidden = true;
      mounted.overwrite = null;
      mounted.overwriteNote.hidden = true;
      await reload();
      if (mounted === ui) message("");
    });
    if (success && mounted.form.hidden) mounted.add.focus();
  }
  function closeImportForm() {
    if (!mounted || mounted.importForm.hidden) return;
    mounted.closeImportSession?.();
    mounted.importForm.hidden = true;
  }
  function requestAction(action, targetRow, source = null) {
    const row = targetRow || (action === "snapshot" ? selected() : activeRows().find(entry => entry.id === menuId) || selected());
    if (!row) return;
    const mode = action === "remove" ? (source || (!mounted.menu.hidden && menuId === row.id ? "menu" : "direct")) : null;
    confirmation = { action, row, source: mode };
    mounted.form.hidden = true;
    closeImportForm();
    mounted.simulatorExportForm.hidden = true;
    if (mode !== "menu") setMenu(false);
    render();
    if (action === "snapshot") mounted.update.focus();
    else if (action === "rename") mounted.rename.focus();
    else if (mode === "menu") mounted.remove.focus();
    else if (mode === "direct") mounted.removeDirect.focus();
    else mounted.commit.focus();
  }
  async function commitAction() {
    const pending = confirmation;
    if (!pending) return;
    const success = await run(async () => {
      const ctx = currentContext(), ui = mounted;
      const row = await Store.mutate(ctx, pending.row, pending.action, mounted.rename.value);
      notify(ctx);
      if (mounted !== ui) return;
      if (pending.action === "remove") {
        undo = row;
        if (selectedId === row.id) { selectedId = null; diffOpen = false; }
      }
      confirmation = null;
      setMenu(false);
      await reload();
      if (mounted !== ui) return;
      message(pending.action === "remove" ? `已移除“${row.name}”` : "");
    });
    if (success) (pending.action === "snapshot" ? mounted.update : mounted.add).focus();
  }
  async function restore() {
    const row = undo;
    if (!row) return;
    const success = await run(async () => {
      const ctx = currentContext(), ui = mounted;
      const restored = await Store.mutate(ctx, row, "restore");
      notify(ctx);
      if (mounted !== ui) return;
      undo = null;
      selectedId = restored.id;
      diffOpen = false;
      await reload();
      if (mounted === ui) message("");
    });
    if (success) mounted.add.focus();
  }
  function download() {
    try {
      const ctx = currentContext(), text = Store.exportBackup(ctx, rows);
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const link = el("a", "", { href: url, download: `配装子方案-${ctx.raw.id}-${new Date().toISOString().slice(0, 10)}.json` });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMenu(false);
      message("已导出备份");
    } catch (error) {
      message(error.message, true);
    }
  }
  function setMenu(open) {
    if (!mounted) return;
    if (!open) mounted.resetBackupOverwrite?.();
    let clearedRemove = false;
    if (open) {
      const inline = menuId !== null;
      mounted.menu.classList.toggle("menu-inline", inline);
      if (inline) mounted.choices.after(mounted.menu);
      else mounted.header.after(mounted.menu);
    } else if (confirmation?.action === "remove" && confirmation.source === "menu") {
      confirmation = null;
      clearedRemove = true;
    }
    mounted.menu.hidden = !open;
    mounted.manage.setAttribute("aria-expanded", String(open && menuId === null));
    for (const node of mounted.choices.querySelectorAll("button")) {
      node.setAttribute("aria-expanded", String(open && (node.dataset.sceneId || null) === menuId));
    }
    if (clearedRemove) render();
  }
  function bindMenu(node, id) {
    let timer = null, start = null, suppress = false;
    const cancel = () => { clearTimeout(timer); timer = null; };
    const open = () => {
      if (busy || !node.isConnected || !mounted) return;
      menuId = id;
      confirmation = null;
      mounted.form.hidden = true;
      closeImportForm();
      mounted.simulatorExportForm.hidden = true;
      render();
      setMenu(true);
      mounted.menu.querySelector("button:not(:disabled):not([hidden])")?.focus();
    };
    node.setAttribute("aria-controls", "scene-menu");
    node.setAttribute("aria-expanded", "false");
    node.addEventListener("contextmenu", event => { event.preventDefault(); cancel(); open(); });
    node.addEventListener("keydown", event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) { event.preventDefault(); open(); }
    });
    node.addEventListener("pointerdown", event => {
      cancel();
      suppress = false;
      if (event.button !== 0 || event.isPrimary === false) return;
      start = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => { timer = null; suppress = true; open(); }, 550);
    });
    node.addEventListener("pointermove", event => {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10) cancel();
    });
    for (const type of ["pointerup", "pointercancel", "pointerleave", "lostpointercapture"]) node.addEventListener(type, cancel);
    node.addEventListener("click", event => {
      if (suppress) { suppress = false; event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
  }
  // A reroll can change the active grades without changing the loadout or Map identity.
  function talismanKey(props, raw, row = selected()) {
    if (!row?.snapshot?.raw?.sceneTalismanTargets?.length) return "";
    const inventory = props?.characterTalismanMap;
    const slots = raw.talismanIdMap;
    const rolls = inventory instanceof Map ? inventory : Object.entries(inventory || {});
    return safeRawJson([slots instanceof Map ? Array.from(slots) : slots, Boolean(inventory),
      Array.from(rolls, ([key, v]) => [v?.id ?? key, v?.talismanTypeHrid, v?.modifiers])]);
  }
  function planOptions(ctx) {
    const catalog = app.Overview?.clientData?.() || null;
    return {
      itemDetails: catalog?.items || null,
      abilityDetails: catalog?.abilities || null,
      comparatorDetails: catalog?.comparators || null,
      characterItemMap: ctx.props?.characterItemMap instanceof Map ? ctx.props.characterItemMap : null,
      characterTalismanMap: ctx.props?.characterTalismanMap,
      characterAbilityMap: ctx.props?.characterAbilityMap instanceof Map ? ctx.props.characterAbilityMap : null,
      characterSkillMap: ctx.props?.characterSkillMap instanceof Map ? ctx.props.characterSkillMap : null,
      canUpdateSlot: typeof ctx.props?.updateLoadoutSlotHandler === "function",
      canUpdateOptions: typeof ctx.props?.updateLoadoutHandler === "function"
    };
  }
  function currentPlan(ctx, row) {
    const options = planOptions(ctx);
    const talismans = talismanKey(ctx.props, ctx.rawRef || ctx.raw, row);
    const key = `${ctx.scope}|${last}|${row.id}|${row.revision}|${options.itemDetails ? 1 : 0}|${options.canUpdateSlot ? 1 : 0}|${options.canUpdateOptions ? 1 : 0}`;
    if (key !== cachedDiffKey || !cachedPlan || talismans !== cachedTalismans ||
        cachedItemMap !== options.characterItemMap || cachedAbilityMap !== options.characterAbilityMap) {
      cachedPlan = Core.planApply(ctx.raw, row.snapshot, options);
      cachedDiffKey = key;
      cachedItemMap = options.characterItemMap;
      cachedAbilityMap = options.characterAbilityMap;
      cachedTalismans = talismans;
    }
    return cachedPlan;
  }
  function currentDiff(ctx, row) {
    return currentPlan(ctx, row).changes;
  }
  function describeStep(ctx, step) {
    if (!step) return "";
    if (step.kind === "setting") return `${step.label} → ${step.change.to ? "指定强化" : "最高强化"}`;
    if (step.kind.endsWith("_trigger")) {
      return `${step.label} → ${step.change.to.length ? `${step.change.to.length} 项条件` : "无附加条件"}`;
    }
    return `${step.label} → ${Adapter.describe(ctx, step.change, step.change.to)}`;
  }
  function applyNextStep() {
    if (busy || failure || !mounted || pendingApply) return;
    let fresh;
    try { fresh = currentContext(); }
    catch (error) { message(error.message, true); return; }
    const row = selected();
    if (!row) return;
    cachedDiffKey = "";
    let plan;
    try { plan = currentPlan(fresh, row); }
    catch (error) { message(error.message, true); return; }
    const step = plan.nextStep;
    if (!step) {
      if (plan.blockedSteps.length) {
        const first = plan.blockedSteps[0];
        message(`${first.label}：${first.blockedReason}`, true);
      }
      render();
      return;
    }
    const fingerprint = Core.stable(fresh.raw);
    const scope = fresh.scope, rowId = row.id, stepLabel = describeStep(fresh, step);
    pendingApply = { scope, rowId, stepKey: step.key, label: stepLabel, fingerprint, sentAt: Date.now() };
    try {
      if (step.call === "updateLoadout") {
        if (typeof fresh.props?.updateLoadoutHandler !== "function") throw Error("当前页面暂不支持修改配装选项。");
        fresh.props.updateLoadoutHandler(step.payload);
      } else {
        if (typeof fresh.props?.updateLoadoutSlotHandler !== "function") throw Error("当前页面暂不支持修改配装槽位。");
        fresh.props.updateLoadoutSlotHandler(step.payload);
      }
    } catch (error) {
      clearPendingApply();
      message(error.message || "发送更换操作失败，请重试。", true);
      render();
      return;
    }
    try {
      const after = Adapter.current();
      if (after && after.scope === scope) {
        const afterFingerprint = Core.stable(after.raw);
        if (afterFingerprint !== fingerprint) {
          clearPendingApply();
          context = after;
          last = afterFingerprint;
          cachedDiffKey = "";
          render();
          return;
        }
      }
    } catch (_) { /* Wait for normal tick. */ }
    render();
    applyPollTimer = setInterval(() => {
      if (!pendingApply || !mounted) { clearPendingApply(); return; }
      tick();
    }, 80);
    applyTimeoutTimer = setTimeout(() => {
      if (!pendingApply || pendingApply.scope !== scope || pendingApply.stepKey !== step.key) return;
      const failedLabel = pendingApply.label;
      clearPendingApply();
      message(`操作未生效（${failedLabel}），请检查库存或连接后重试。`, true);
      render();
    }, 2500);
  }
  function renderGuideNode(guide) {
    const attr = guide.kind === "trigger" ? "data-mwi-trigger-guide" : "data-mwi-picker-guide";
    const box = el("div", null, { [attr]: "", "data-state": guide.state || "guide", role: "status" });
    box.append(el("div", guide.title, { class: "mwi-guide-title" }));
    if (Array.isArray(guide.rows) && guide.rows.length) {
      const ul = el("ul", null, { class: "mwi-guide-list" });
      for (const item of guide.rows) {
        const li = el("li", null, { class: item.done ? "is-done" : "is-todo" });
        li.append(el("span", item.done ? "✓" : "●", { class: "mwi-guide-mark", "aria-hidden": "true" }));
        li.append(el("span", item.text, { class: "mwi-guide-text" }));
        if (item.prefilled) li.append(el("span", "已预填", { class: "mwi-guide-tag" }));
        ul.append(li);
      }
      box.append(ul);
    }
    return box;
  }
  function syncChoiceFilters(next) {
    for (const [list, choices] of filteredLists) {
      if (!next.has(list)) list.removeAttribute("data-mwi-scene-filter");
      for (const choice of choices) {
        if (!next.get(list)?.includes(choice)) choice.removeAttribute("data-mwi-scene-choice");
      }
    }
    for (const [list, choices] of next) {
      for (const choice of choices) choice.setAttribute("data-mwi-scene-choice", "");
      list.setAttribute("data-mwi-scene-filter", choices.length ? "matched" : "empty");
    }
    filteredLists = next;
  }

  function syncPicker() {
    let next = [], nextPrefilled = [], filters = new Map(), guides = [];
    const row = selected();
    const hasOpen = filteredLists.size || pickerHighlights.length || prefilledHighlights.length || pickerGuides.size || document.querySelector(pickerSelector);
    if (mounted && context && row && !failure && hasOpen) {
      try {
        const result = Adapter.pickerGuidance(context, currentDiff(context, row));
        next = result.targets || [];
        nextPrefilled = result.prefilled || [];
        filters = result.filters;
        guides = result.guides || [];
      } catch (_) { /* Unknown picker: retain the slot guide. */ }
    }
    for (const node of pickerHighlights) if (!next.includes(node)) node.removeAttribute("data-mwi-scene-target");
    for (const node of next) node.setAttribute("data-mwi-scene-target", "");
    pickerHighlights = next;
    for (const node of prefilledHighlights) if (!nextPrefilled.includes(node)) node.removeAttribute("data-mwi-scene-prefilled");
    for (const node of nextPrefilled) node.setAttribute("data-mwi-scene-prefilled", "");
    prefilledHighlights = nextPrefilled;
    const activeHosts = new Set(guides.map(guide => guide.host));
    for (const [host, entry] of pickerGuides) {
      if (!activeHosts.has(host) || !entry.node.isConnected) {
        entry.node.remove();
        pickerGuides.delete(host);
      }
    }
    for (const guide of guides) {
      const existing = pickerGuides.get(guide.host);
      if (existing && existing.key === guide.key && existing.node.isConnected) continue;
      existing?.node.remove();
      const node = renderGuideNode(guide);
      if (guide.after && guide.after.parentElement === guide.host) guide.after.after(node);
      else guide.host.prepend(node);
      pickerGuides.set(guide.host, { node, key: guide.key });
    }
    syncChoiceFilters(filters);
  }
  function schedulePickerSync() {
    if (pickerFrame || !mounted || !context || !selected() || failure) return;
    if (!filteredLists.size && !pickerHighlights.length && !prefilledHighlights.length && !pickerGuides.size && !document.querySelector(pickerSelector)) return;
    pickerFrame = requestAnimationFrame(() => {
      pickerFrame = 0;
      syncPicker();
    });
  }
  function showNew() {
    if (busy || failure) return;
    mounted.overwrite = null;
    mounted.overwriteNote.hidden = true;
    mounted.simulatorExportForm.hidden = true;
    confirmation = null;
    setMenu(false);
    closeImportForm();
    mounted.form.hidden = false;
    render();
    mounted.name.focus();
  }
  function showImportSolo() {
    if (busy || failure) return;
    const wasHidden = mounted.importForm.hidden;
    mounted.simulatorExportForm.hidden = true;
    confirmation = null;
    setMenu(false);
    mounted.form.hidden = true;
    mounted.importForm.hidden = false;
    if (wasHidden) mounted.openImportSession?.();
    render();
    mounted.importName.focus();
  }
  function closeEditor() {
    const updating = confirmation?.action === "snapshot";
    const removingDirect = confirmation?.action === "remove" && confirmation.source === "direct";
    mounted.simulatorExportForm.hidden = true;
    confirmation = null;
    mounted.form.hidden = true;
    closeImportForm();
    render();
    if (updating && !mounted.update.hidden) mounted.update.focus();
    else if (removingDirect && !mounted.removeDirect.hidden) mounted.removeDirect.focus();
    else mounted.add.focus();
  }
  function stopComparison() {
    clearPendingApply();
    selectedId = null;
    confirmation = null;
    diffOpen = false;
    setMenu(false);
    render();
    message("");
    mounted.add.focus();
  }

  function mount(ctx) {
    const host = el("div", null, { id: "mwi-loadout-scenes-host" }), shadow = host.attachShadow({ mode: "open" });
    if (ctx.overview) host.setAttribute("data-overview", "");
    shadow.append(el("style", css));

    const section = el("section", null, { "aria-labelledby": "scene-title" });
    const header = el("div", null, { class: "header" });
    const heading = el("h2", "子方案", { id: "scene-title" });

    const headerActions = el("div", null, { class: "header-actions" });
    const manage = button(null, () => {
      const opening = mounted.menu.hidden || menuId !== null;
      menuId = null;
      confirmation = null;
      form.hidden = true;
      closeImportForm();
      simulatorExportForm.hidden = true;
      render();
      setMenu(opening);
      if (opening) mounted.menu.querySelector("button:not(:disabled):not([hidden])")?.focus();
    }, { class: "icon-btn", "aria-label": "更多操作", title: "更多操作", "aria-controls": "scene-menu", "aria-expanded": "false" });
    manage.append(svgIcon("more"));
    headerActions.append(manage);

    if (ctx.overview && typeof ctx.closeOverviewScenes === "function") {
      const closeTray = button(null, () => ctx.closeOverviewScenes(), {
        class: "icon-btn", "aria-label": "收起子方案面板", title: "收起面板"
      });
      closeTray.append(svgIcon("close"));
      headerActions.append(closeTray);
    }
    header.append(heading, headerActions);

    const menu = el("div", null, { id: "scene-menu", class: "menu", hidden: "", "aria-label": "方案与备份操作" });
    const menuContextGroup = el("div", null, { class: "menu-group", hidden: "" });
    const menuTargetLabel = el("div", "", { class: "menu-label" });
    const menuContextRow = el("div", null, { class: "menu-grid" });
    const renameButton = button("改名", () => requestAction("rename"));
    const remove = button("移除", () => {
      if (confirmation?.action === "remove" && confirmation.source === "menu" && confirmation.row.id === menuId) commitAction();
      else requestAction("remove", activeRows().find(entry => entry.id === menuId), "menu");
    }, { class: "danger-text" });
    const stop = button("结束对比", stopComparison);
    menuContextRow.append(renameButton, remove, stop);
    menuContextGroup.append(menuTargetLabel, menuContextRow);

    const menuLoadoutRow = el("div", null, { class: "menu-grid" });
    const virtualButton = button("存为虚拟配装", () => run(async () => {
      const fresh = currentContext();
      await app.Virtual.save(fresh.props.characterInfo.characterID, fresh.raw.name, Core.snapshot(fresh.raw));
      if (mounted?.host === host) {
        setMenu(false);
        message("已存为虚拟配装");
      }
    }));
    const menuImportSolo = button("导入配装", showImportSolo);
    const simulatorExportButton = button("导出到模拟器", () => {
      if (busy || failure) return;
      const fresh = currentContext();
      if (fresh.raw.actionTypeHrid !== "/action_types/combat") return;
      setMenu(false); confirmation = null;
      form.hidden = true;
      closeImportForm();
      simulatorSourceChips.replaceChildren();
      const sources = [{ id: "current", name: `当前 · ${fresh.raw.name}` },
        ...activeRows().map(row => ({ id: row.id, name: row.name }))];
      selectedSimSource = sources.some(row => row.id === selectedId) ? selectedId : "current";
      for (const row of sources) {
        const chip = button(row.name, () => {
          selectedSimSource = row.id;
          for (const btn of simulatorSourceChips.querySelectorAll("button")) {
            btn.setAttribute("aria-pressed", String(btn.dataset.sourceId === selectedSimSource));
          }
          clearSimulatorExport();
        }, { class: "sim-chip", "data-source-id": row.id, "aria-pressed": String(row.id === selectedSimSource) });
        simulatorSourceChips.append(chip);
      }
      clearSimulatorExport(); simulatorExportForm.hidden = false;
      render(); simulatorTarget.querySelector("button")?.focus();
    });
    const exportButton = button("导出全部", download);
    const file = el("input", null, { type: "file", accept: ".json,application/json", "aria-label": "选择子方案备份", hidden: "" });
    let backupOverwrite = null;
    const backupNote = el("p", "", { class: "muted", role: "status", hidden: "" });
    function resetBackupOverwrite() {
      backupOverwrite = null;
      importButton.textContent = "导入备份";
      backupNote.hidden = true;
    }
    async function importBackupText(fresh, text, expected = []) {
      const ui = mounted;
      let count;
      try { count = await Store.importBackup(fresh, text, expected); }
      catch (error) {
        if (error.code !== "NAME_EXISTS" || mounted !== ui) throw error;
        backupOverwrite = { scope: fresh.scope, text, rows: error.existing };
        importButton.textContent = "再次点击覆盖";
        backupNote.textContent = "将覆盖：" + error.existing.map(row => `“${row.name}”`).join("、");
        backupNote.hidden = false;
        setMenu(true);
        return;
      }
      notify(fresh);
      if (mounted !== ui) return;
      resetBackupOverwrite();
      setMenu(false);
      await reload();
      if (mounted === ui) message(`已导入 ${count} 项`);
    }
    const importButton = button("导入备份", () => {
      if (!backupOverwrite) { file.click(); return; }
      const pending = backupOverwrite;
      run(async () => {
        const fresh = currentContext();
        if (pending.scope !== fresh.scope) { resetBackupOverwrite(); throw Error("当前配装已变化，请重新选择备份。"); }
        await importBackupText(fresh, pending.text, pending.rows);
      });
    }, { style: "min-width:9em" });
    file.addEventListener("change", () => run(async () => {
      const input = file.files?.[0];
      if (!input) return;
      resetBackupOverwrite();
      file.value = "";
      if (input.size > 5000000) throw Error("备份超过 5 MB，未导入。");
      const fresh = currentContext(), text = await input.text();
      if (currentContext().scope !== fresh.scope) throw Error("当前父配装已变化，未导入备份，请在原配装下重试。");
      await importBackupText(fresh, text);
    }));
    menuLoadoutRow.append(virtualButton, menuImportSolo, simulatorExportButton, exportButton, importButton);

    menu.append(menuContextGroup, menuLoadoutRow, backupNote, file);

    const paneScenes = el("div", null, { class: "pane" });
    const choices = el("div", null, { class: "choices", "aria-label": "已保存的子方案" });
    const add = button(null, showNew, { class: "add-btn", "aria-label": "新建子方案", title: "保存当前原生配装为新子方案" });
    add.append(svgIcon("add"), el("span", "新建", { class: "add-label" }));
    bindMenu(add, null);
    const importSoloButton = button("导入", showImportSolo, {
      class: "import-btn", title: "导入单人或编号角色战斗配装为子方案"
    });
    choices.append(add, importSoloButton);

    // Contextual Active Scene Bar (object-proximal controls for the selected scene)
    const activeScene = el("div", null, { class: "active-scene", hidden: "" });
    const activeHead = el("div", null, { class: "active-head" });
    const diffToggle = button(null, () => {
      if (mounted.list.childElementCount) setDiffOpen(!diffOpen);
    }, { class: "diff-toggle", "aria-expanded": "false", "aria-controls": "scene-differences" });
    const activeDot = el("span", null, { class: "active-dot", "aria-hidden": "true" });
    const activeName = el("span", "", { class: "active-name" });
    const activeSep = el("span", "·", { class: "active-sep", "aria-hidden": "true" });
    const summary = el("span", "", { id: "summary", role: "status", "aria-live": "polite" });
    const diffCaret = el("span", null, { class: "diff-caret", "aria-hidden": "true" });
    diffCaret.append(svgIcon("caret"));
    diffToggle.append(activeDot, activeName, activeSep, summary, diffCaret);

    const stopDirect = button(null, stopComparison, {
      class: "icon-btn", "aria-label": "结束对比", title: "结束对比"
    });
    stopDirect.append(svgIcon("close"));
    activeHead.append(diffToggle, stopDirect);

    const applyBar = el("div", null, { class: "apply-bar", hidden: "" });
    const applyButton = button("一键更换", applyNextStep, {
      class: "compact-btn primary apply-btn",
      title: "每次点击执行一项计划中的配装修改，连续点击即可逐项完成"
    });
    const applyHint = el("p", "", { class: "apply-hint", role: "status", "aria-live": "polite" });
    applyBar.append(applyButton, applyHint);

    const activeActions = el("div", null, { class: "active-actions" });
    const activeLeft = el("div", null, { class: "active-actions-left" });
    const renameDirect = button("改名", () => requestAction("rename", selected()), { class: "compact-btn ghost-btn" });
    const removeDirect = button("移除", () => {
      const current = selected();
      if (confirmation?.action === "remove" && confirmation.source === "direct" && confirmation.row.id === current?.id) commitAction();
      else requestAction("remove", current, "direct");
    }, { class: "compact-btn ghost-btn danger-hover remove-button" });
    const cancelRemove = button("取消", closeEditor, { class: "compact-btn ghost-btn", hidden: "" });
    activeLeft.append(renameDirect, removeDirect, cancelRemove);

    const activeRight = el("div", null, { class: "active-actions-right" });
    const cancelUpdate = button("取消", closeEditor, { class: "compact-btn", hidden: "" });
    const update = button("更新", () => confirmation?.action === "snapshot" ? commitAction() : requestAction("snapshot", selected()), {
      class: "compact-btn update-button"
    });
    activeRight.append(cancelUpdate, update);
    activeActions.append(activeLeft, activeRight);

    const differences = el("div", null, { id: "scene-differences", class: "diff-panel", hidden: "" });
    const list = el("ol", null, { "aria-label": "需要修改的项目" });
    differences.append(list);
    activeScene.append(activeHead, applyBar, activeActions, differences);

    // Inline New Scene Form
    const form = el("form", null, { class: "editor", hidden: "" });
    const name = el("input", null, {
      id: "scene-name", maxlength: "60", autocomplete: "off",
      "aria-label": "新子方案名称", placeholder: "名称（保存当前原生配装）"
    });
    const save = el("button", "保存", { type: "submit", class: "compact-btn primary", style: "min-width:8em" });
    const overwriteNote = el("p", "", { class: "muted", role: "status", hidden: "" });
    name.addEventListener("input", () => { mounted.overwrite = null; overwriteNote.hidden = true; render(); });
    const cancelNew = button("取消", () => { form.hidden = true; mounted.add.focus(); }, { class: "compact-btn ghost-btn" });
    const formRow = el("div", null, { class: "inline-form-row" });
    formRow.append(name, cancelNew, save);
    form.addEventListener("submit", event => { event.preventDefault(); saveNew(); });
    form.append(formRow, overwriteNote);

    // Single-player and numbered-party import; only the chosen player is saved.
    const importForm = el("form", null, { class: "editor", hidden: "", "aria-label": "导入配装为子方案" });
    const importName = el("input", null, {
      id: "scene-import-name", maxlength: "60", autocomplete: "off", placeholder: "输入子方案名称（含预设名时自动填入）"
    });
    const importText = el("textarea", null, {
      id: "scene-import-text", rows: "5", maxlength: "5000000", required: "",
      spellcheck: "false", placeholder: "粘贴配装 JSON，或选择文件"
    });
    const importChoiceRow = el("div", null, { class: "import-choice-row", hidden: "" });
    const importChoiceLabel = el("label", "导入角色", { for: "scene-import-choice", class: "muted" });
    const importChoice = el("select", null, { id: "scene-import-choice" });
    importChoiceRow.append(importChoiceLabel, importChoice);
    const importMatchRow = el("div", null, { class: "import-match-row", hidden: "" });
    const importMatch = el("p", "", { class: "muted", role: "status" });
    const changeImportMatch = button("更换", () => {
      importChoiceRow.hidden = false;
      importChoice.required = true;
      importMatchRow.hidden = true;
      importChoice.focus();
    }, { class: "compact-btn ghost-btn", hidden: "" });
    importMatchRow.append(importMatch, changeImportMatch);
    let parsedImportText = null, parsedImportOwner = null, parsedImportChoices = [], autoFilledImportName = "", importFileFallbackName = "";
    let importOverwrite = null;
    function resetImportOverwrite() {
      importOverwrite = null;
      saveImport.textContent = "保存为子方案";
      importOverwriteNote.hidden = true;
    }
    function resetImportChoices() {
      resetImportOverwrite();
      parsedImportText = parsedImportOwner = null;
      parsedImportChoices = [];
      importChoice.replaceChildren();
      importChoice.required = false;
      importChoiceRow.hidden = true;
      importMatchRow.hidden = true;
      changeImportMatch.hidden = true;
    }
    function resolveSuggestedImportName() {
      if (!parsedImportChoices.length) return "";
      const picked = importChoice.value
        ? parsedImportChoices.find(choice => choice.key === importChoice.value)
        : (parsedImportChoices.length === 1 ? parsedImportChoices[0] : null);
      if (picked) return picked.suggestedName || "";
      const names = [...new Set(parsedImportChoices.map(choice => choice.suggestedName || ""))];
      return names.length === 1 ? names[0] : "";
    }
    function resolveEffectiveImportName() {
      return resolveSuggestedImportName() || importFileFallbackName;
    }
    function applySuggestedImportName(nextName) {
      const normalized = typeof nextName === "string" ? nextName.trim().slice(0, 60) : "";
      if (normalized) {
        if (!importName.value.trim() || importName.value === autoFilledImportName) {
          importName.value = normalized;
          autoFilledImportName = normalized;
        }
      } else if (autoFilledImportName && importName.value === autoFilledImportName) {
        importName.value = "";
        autoFilledImportName = "";
      }
    }
    function closeImportSession() {
      if (autoFilledImportName && importName.value === autoFilledImportName) importName.value = "";
      autoFilledImportName = "";
      importFileFallbackName = "";
      resetImportChoices();
    }
    function refreshImportChoices() {
      const fresh = currentContext(), nickname = Adapter.currentCharacterName(fresh);
      const owner = JSON.stringify([fresh.scope, nickname]);
      if (parsedImportText === importText.value && parsedImportOwner === owner) return;
      resetImportChoices();
      let parsedJson = null;
      try { parsedJson = JSON.parse(importText.value); } catch (_) { /* Validated by Core.importChoices. */ }
      if (parsedJson?.format === "mwi-layu-loadout-scenes")
        throw Error("这是子方案备份，请在右上角「⋯ → 导入备份」中导入。");
      if (parsedJson?.format === "mwi-virtual-loadout" || parsedJson?.format === "mwi-virtual-loadouts-backup")
        throw Error("这是虚拟配装分享/备份，请在底部「虚拟配装 → 导入分享」中导入。");
      const choices = Core.importChoices(importText.value);
      parsedImportChoices = choices;
      importChoice.append(el("option", "选择要导入的角色", { value: "" }));
      for (const choice of choices) importChoice.append(el("option", choice.label, { value: choice.key }));
      if (choices.length === 1) importChoice.value = choices[0].key;
      else {
        const matched = Core.matchImportNickname(choices, nickname);
        importMatchRow.hidden = false;
        if (matched) {
          importChoice.value = matched;
          importMatch.textContent = `已匹配角色：${nickname}`;
          importMatch.className = "muted";
          changeImportMatch.hidden = false;
        } else {
          importChoiceRow.hidden = false;
          importChoice.required = true;
          importMatch.textContent = "未找到唯一同名角色，请手动选择";
          importMatch.className = "sim-warn";
          changeImportMatch.hidden = true;
        }
      }
      parsedImportText = importText.value;
      parsedImportOwner = owner;
      applySuggestedImportName(resolveEffectiveImportName());
    }
    function tryRefreshImportChoices() {
      const trimmed = importText.value.trim();
      if (!trimmed) {
        resetImportChoices();
        applySuggestedImportName("");
        return;
      }
      if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
        resetImportChoices();
        return;
      }
      try {
        refreshImportChoices();
        if (mounted?.status.classList.contains("error")) message("");
      } catch (_) {
        resetImportChoices();
      }
    }
    function openImportSession() {
      resetImportOverwrite();
      autoFilledImportName = "";
      importFileFallbackName = "";
      tryRefreshImportChoices();
    }
    importText.addEventListener("input", () => {
      resetImportOverwrite();
      importFileFallbackName = "";
      tryRefreshImportChoices();
    });
    importText.addEventListener("change", () => {
      if (!importText.value.trim()) {
        importFileFallbackName = "";
        resetImportChoices();
        applySuggestedImportName("");
        return;
      }
      try { refreshImportChoices(); message(""); } catch (error) { message(error.message, true); }
    });
    importName.addEventListener("input", resetImportOverwrite);
    importChoice.addEventListener("change", () => { resetImportOverwrite(); applySuggestedImportName(resolveEffectiveImportName()); });
    const soloFile = el("input", null, {
      type: "file", accept: ".json,.txt,application/json,text/plain", hidden: "", "aria-label": "选择模拟器配装文件"
    });
    const chooseSoloFile = button("选择文件", () => soloFile.click(), { class: "compact-btn ghost-btn" });
    const cancelImport = button("取消", () => { closeImportForm(); importSoloButton.focus(); }, { class: "compact-btn ghost-btn" });
    const closeImport = button(null, () => { closeImportForm(); importSoloButton.focus(); }, {
      class: "icon-btn", "aria-label": "关闭导入", title: "关闭"
    });
    closeImport.append(svgIcon("close"));
    const importHead = el("div", null, { class: "editor-head" });
    importHead.append(el("span", "导入战斗配装", { class: "editor-title" }), closeImport);
    const saveImport = el("button", "保存为子方案", { type: "submit", class: "compact-btn primary", style: "min-width:9em" });
    const importOverwriteNote = el("p", "", { class: "muted", role: "status", hidden: "" });
    const importActions = el("div", null, { class: "actions split-actions" });
    const importRight = el("div", null, { class: "actions" });
    importRight.append(cancelImport, saveImport);
    importActions.append(chooseSoloFile, importRight);
    importForm.append(
      importHead,
      el("label", "子方案名称", { for: "scene-import-name", class: "sr-only" }), importName,
      el("label", "配装内容", { for: "scene-import-text", class: "sr-only" }), importText,
      importMatchRow, importChoiceRow,
      importActions, importOverwriteNote, soloFile
    );
    soloFile.addEventListener("change", () => run(async () => {
      const input = soloFile.files?.[0];
      if (!input) return;
      const ui = mounted;
      try {
        if (input.size > 5000000) throw Error("配装文件超过 5 MB，请选择较小的文件。");
        const text = await input.text();
        if (mounted !== ui) return;
        importFileFallbackName = input.name.replace(/\.(json|txt)$/i, "").trim().slice(0, 60);
        importText.value = text;
        parsedImportText = null;
        try {
          refreshImportChoices();
        } catch (error) {
          importFileFallbackName = "";
          throw error;
        }
        message("文件已读取，确认名称后保存。");
      } finally { soloFile.value = ""; }
    }));
    importForm.addEventListener("submit", async event => {
      event.preventDefault();
      let shouldFocusName = false;
      const ui = mounted;
      const success = await run(async () => {
        const fresh = currentContext();
        refreshImportChoices();
        const fallbackName = resolveEffectiveImportName();
        const rawTitle = importName.value.trim() ? importName.value : fallbackName;
        if (!rawTitle) shouldFocusName = true;
        const title = Core.name(rawTitle);
        if (!importName.value.trim() && fallbackName) {
          importName.value = title;
          autoFilledImportName = title;
        }
        const raw = Core.importSolo(importText.value, fresh.raw, fresh.props.characterInfo.characterID, importChoice.value);
        const key = Core.stable([fresh.scope, title, raw]);
        let row;
        try { row = await Store.create({ ...fresh, raw }, title, importOverwrite?.key === key ? importOverwrite.row : null); }
        catch (error) {
          if (error.code !== "NAME_EXISTS" || mounted !== ui) throw error;
          importOverwrite = { key, row: error.existing };
          saveImport.textContent = "再次点击覆盖";
          importOverwriteNote.textContent = `再次点击将用导入内容覆盖“${title}”。`;
          importOverwriteNote.hidden = false;
          return;
        }
        notify(fresh);
        if (mounted !== ui) return;
        selectedId = row.id;
        diffOpen = false;
        importText.value = "";
        importName.value = "";
        closeImportForm();
        await reload();
        if (mounted === ui) message("");
      });
      if (mounted !== ui) return;
      if (success && importForm.hidden) importSoloButton.focus();
      else if (shouldFocusName && !importForm.hidden) importName.focus();
    });

    const simulatorExportForm = el("form", null, { class: "editor sim-export", hidden: "", "aria-label": "导出到模拟器" });
    const simulatorHead = el("div", null, { class: "editor-head" });
    const simulatorCancel = button(null, () => { simulatorExportForm.hidden = true; mounted.manage.focus(); }, {
      class: "icon-btn", "aria-label": "关闭导出", title: "关闭"
    });
    simulatorCancel.append(svgIcon("close"));
    simulatorHead.append(el("span", "导出到模拟器", { class: "editor-title" }), simulatorCancel);

    let selectedSimSource = "current";
    const simulatorSource = el("fieldset", null, { class: "simulator-source" });
    const simulatorSourceChips = el("div", null, { class: "sim-source-chips" });
    simulatorSource.append(el("legend", "导出内容"), simulatorSourceChips);

    const simulatorTarget = el("fieldset", null, { class: "simulator-targets" });
    const simulatorTargetGrid = el("div", null, { class: "sim-target-grid" });
    simulatorTarget.append(el("legend", "选择模拟器格式"), simulatorTargetGrid);
    const simulatorTargetButtons = [];
    for (const [value, label, domain] of [
      ["shykai", "Shykai", "shykai.github.io"],
      ["mwisim", "MWISIM", "mwisim.org"],
      ["vue", "MWI Combat Sim", "mwi-combatsi-mulator.pages.dev"]
    ]) {
      const target = button(null, () => run(() => generateSimulatorExport(value)), {
        class: "simulator-export-target", "data-sim-target": value, "aria-pressed": "false"
      });
      target.append(el("span", label), el("small", domain));
      simulatorTargetGrid.append(target);
      simulatorTargetButtons.push(target);
    }

    const simulatorOutput = el("textarea", null, { rows: "4", readonly: "", "aria-label": "模拟器导出内容" });
    simulatorOutput.addEventListener("focus", () => simulatorOutput.select());
    const simulatorRoute = el("p", "", { class: "sim-route", role: "status" });
    const simulatorWarn = el("p", "", { class: "sim-warn", hidden: "" });
    const simulatorResult = el("div", null, { class: "sim-result", hidden: "" });
    let generatedSimulator = null;
    function clearSimulatorExport() {
      generatedSimulator = null;
      simulatorOutput.value = "";
      simulatorResult.hidden = true;
      for (const btn of simulatorTargetButtons) btn.setAttribute("aria-pressed", "false");
    }
    const simulatorCopy = button("复制内容", () => run(async () => {
      if (!generatedSimulator) return;
      try {
        await navigator.clipboard.writeText(generatedSimulator.text);
        clearTimeout(simCopyTimer);
        simulatorCopy.textContent = "已复制";
        simulatorCopy.classList.add("is-copied");
        simCopyTimer = setTimeout(() => {
          simulatorCopy.textContent = "复制内容";
          simulatorCopy.classList.remove("is-copied");
        }, 1800);
      } catch (_) { simulatorOutput.focus(); simulatorOutput.select(); message("无法访问剪贴板，请手动复制已选中的内容。", true); }
    }), { class: "compact-btn primary copy-btn" });
    const simulatorDownload = button("下载 JSON", () => {
      if (!generatedSimulator) return;
      const url = URL.createObjectURL(new Blob([generatedSimulator.text], { type: "application/json" }));
      el("a", "", { href: url, download: `配装-${generatedSimulator.target}.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }, { class: "compact-btn ghost-btn" });
    const simulatorOutputActions = el("div", null, { class: "actions" });
    simulatorOutputActions.append(simulatorDownload, simulatorCopy);
    simulatorResult.append(simulatorRoute, simulatorWarn, simulatorOutput, simulatorOutputActions);
    simulatorExportForm.append(simulatorHead, simulatorSource, simulatorTarget, simulatorResult);
    simulatorExportForm.addEventListener("submit", event => event.preventDefault());
    async function generateSimulatorExport(target) {
      clearSimulatorExport();
      const sourceId = selectedSimSource;
      const fresh = currentContext(), row = activeRows().find(row => row.id === sourceId);
      if (sourceId !== "current" && !row) throw Error("子方案已变化，请重新选择导出内容。");
      const raw = row ? Core.validateSnapshot(row.snapshot).raw : fresh.raw;
      if (raw.id !== fresh.raw.id) throw Error("子方案不属于当前配装。");
      const result = Core.exportSimulator(raw, row?.name || raw.name, target, fresh.props);
      generatedSimulator = { ...result, target };
      simulatorOutput.value = result.text;
      const route = {
        shykai: "在 Shykai 的 Solo 导入框粘贴。",
        mwisim: "在 MWISIM「数据与基准 → 导入整队方案」选择下载的文件。",
        vue: "在 MWI Combat Simulator「导入/导出 → 单人」中导入到所选玩家。"
      }[target];
      simulatorRoute.textContent = route;
      simulatorWarn.textContent = result.warnings.length ? result.warnings.join("；") + "。" : "";
      simulatorWarn.hidden = !simulatorWarn.textContent;
      for (const btn of simulatorTargetButtons) btn.setAttribute("aria-pressed", String(btn.dataset.simTarget === target));
      simulatorResult.hidden = false;
    }

    // Inline Rename / Remove Confirmation
    const confirm = el("div", null, { class: "editor", hidden: "" }), confirmText = el("p", "", { class: "editor-title" });
    const rename = el("input", null, { maxlength: "60", "aria-label": "修改子方案名称" });
    rename.addEventListener("keydown", event => {
      if (event.key === "Enter" && confirmation?.action === "rename") { event.preventDefault(); commitAction(); }
    });
    const confirmRow = el("div", null, { class: "actions" });
    const commit = button("", commitAction, { class: "compact-btn primary" });
    const cancel = button("取消", closeEditor, { class: "compact-btn ghost-btn" });
    confirmRow.append(cancel, commit);
    confirm.append(confirmText, rename, confirmRow);

    // Notice / Undo / Error Bar
    const notice = el("div", null, { class: "notice", hidden: "" });
    const status = el("p", "", { id: "status", role: "status", "aria-live": "polite" });
    const undoButton = button("撤销", restore, { hidden: "", class: "compact-btn", "aria-label": "撤销移除" });
    const retry = button("重试", () => { tick(); reload(); }, { hidden: "", class: "compact-btn" });
    notice.append(status, undoButton, retry);

    paneScenes.append(choices, form, importForm, simulatorExportForm, confirm, activeScene);

    section.append(header, menu, paneScenes, notice);
    shadow.append(section);
    if (ctx.sceneMount) ctx.sceneMount.append(host);
    else ctx.details.insertBefore(host, ctx.setup);

    shadow.addEventListener("keydown", event => {
      if (event.key !== "Escape" || busy) return;
      if (!menu.hidden) {
        event.stopPropagation();
        setMenu(false);
        manage.focus();
        return;
      }
      const hasSubPanel = Boolean(confirmation || !form.hidden || !importForm.hidden || !simulatorExportForm.hidden);
      if (hasSubPanel) {
        event.stopPropagation();
        closeEditor();
        return;
      }
      if (ctx.overview && typeof ctx.closeOverviewScenes === "function") {
        event.stopPropagation();
        ctx.closeOverviewScenes();
      }
    });
    shadow.addEventListener("pointerdown", event => {
      if (menu.hidden) return;
      const target = event.target;
      if (target instanceof Node && !menu.contains(target) && !manage.contains(target)) setMenu(false);
    });
    shadow.addEventListener("focusout", event => {
      if (!host.matches(":focus-within") && !shadow.contains(event.relatedTarget)) setMenu(false);
    });

    mounted = {
      host, shadow, header,
      choices, add, menu, menuContextGroup, menuTargetLabel, menuImportSolo,
      form, name, save, cancelNew, overwriteNote, resetBackupOverwrite,
      activeScene, diffToggle, activeDot, activeName, activeSep, summary, diffCaret, stopDirect,
      applyBar, applyButton, applyHint,
      activeActions, renameDirect, removeDirect, cancelRemove, update, cancelUpdate,
      renameButton, remove, stop, undoButton, manage,
      importSoloButton, importForm, importName, importText, importChoice, changeImportMatch, chooseSoloFile, cancelImport, saveImport,
      openImportSession, closeImportSession,
      simulatorExportButton, simulatorExportForm, simulatorSource, simulatorTarget, simulatorCancel, simulatorCopy, simulatorDownload,
      confirm, confirmText, rename, commit, cancel,
      notice, status, retry, differences, list, exportButton, importButton
    };
    context = ctx;
    rows = [];
    selectedId = null;
    undo = null;
    confirmation = null;
    diffOpen = false;
    render();
    const emptyEl = choices.querySelector(".empty");
    if (emptyEl) emptyEl.textContent = "读取中…";
    reload();
  }

  function syncTargets(changes, targetMap = null) {
    const targets = new Set(), slotTargets = new Set(), groups = new Map();
    unresolved = [];
    for (const change of changes) {
      const destination = targetMap ? targetMap.get(change) : Adapter.target(context, change);
      if (!destination) { unresolved.push(change); continue; }
      targets.add(destination);
      destination.setAttribute("data-mwi-scene-change", change.kind);
      let slot = change.kind.endsWith("_trigger")
        ? Adapter.target(context, { ...change, kind: change.kind.slice(0, -8) })
        : destination;
      if (change.kind === "setting") slot = slot?.closest('[class*="LoadoutsPanel_metadata__"]') || slot;
      if (slot?.matches("label")) slot = slot.parentElement;
      if (!slot) continue;
      if (change.kind !== "setting") slotTargets.add(slot);
      const entries = groups.get(slot) || [];
      entries.push(change);
      groups.set(slot, entries);
    }
    for (const old of highlighted) if (!targets.has(old)) {
      old.removeAttribute("data-mwi-scene-change");
      old.removeAttribute("data-mwi-scene-pulse");
    }
    highlighted = [...targets];
    for (const old of highlightedSlots) if (!slotTargets.has(old)) old.removeAttribute("data-mwi-scene-slot-change");
    for (const node of slotTargets) node.setAttribute("data-mwi-scene-slot-change", "");
    highlightedSlots = [...slotTargets];
    const nextSetup = slotTargets.size ? context.setup : null;
    if (comparingSetup && comparingSetup !== nextSetup) comparingSetup.removeAttribute("data-mwi-scene-comparing");
    if (nextSetup) nextSetup.setAttribute("data-mwi-scene-comparing", "");
    comparingSetup = nextSetup;
    for (const [slot, marker] of markers) if (!groups.has(slot) || !marker.host.isConnected) { marker.host.remove(); markers.delete(slot); }
    for (const [slot, entries] of groups) {
      let marker = markers.get(slot);
      const key = Core.stable(entries.map(change => [change.label, Adapter.describe(context, change, change.to)]));
      if (!marker) {
        const host = el("span", null, { "data-mwi-scene-marker": "" }), shadow = host.attachShadow({ mode: "open" });
        const content = el("div", null, { class: "target-markers" });
        attachMarkerStyle(shadow);
        shadow.append(content);
        for (const type of ["click", "dblclick", "pointerdown", "keydown"]) host.addEventListener(type, event => event.stopPropagation());
        slot.append(host);
        marker = { host, content, key: null };
        markers.set(slot, marker);
      }
      if (marker.key === key) continue;
      marker.key = key;
      marker.content.replaceChildren();
      for (const change of entries) {
        const goal = Adapter.describe(context, change, change.to);
        if (change.kind.endsWith("_trigger")) {
          const node = el("span", change.to.length ? `条件 ${change.to.length} 项` : "无附加条件", {
            class: "target-condition", title: goal
          });
          marker.content.append(node);
        } else {
          marker.content.append(el("span", `→ ${goal}`, { class: change.kind === "ability" ? "target-value target-ability" : "target-value", "aria-label": `${change.label}目标：${goal}` }));
        }
      }
    }
  }

  function render() {
    if (!mounted || !context) return;
    const ui = mounted, active = activeRows(), row = selected(), combat = isCombat(context);
    const existing = new Map([...ui.choices.querySelectorAll("button[data-scene-id]")].map(node => [node.dataset.sceneId, node]));
    for (const [id, node] of existing) if (!active.some(entry => entry.id === id)) node.remove();
    ui.choices.querySelector("p.empty")?.remove();

    active.forEach((entry, index) => {
      let choice = existing.get(entry.id);
      if (!choice) {
        choice = button(entry.name, () => {
          if (selectedId === entry.id) { stopComparison(); return; }
          clearPendingApply();
          selectedId = entry.id;
          confirmation = null;
          setMenu(false);
          ui.form.hidden = true;
          closeImportForm();
          ui.simulatorExportForm.hidden = true;
          diffOpen = false;
          render();
          message(failure, Boolean(failure));
        }, { "data-scene-id": entry.id, class: "choice-chip" });
        bindMenu(choice, entry.id);
      }
      const label = active.some(other => other.id !== entry.id && other.name === entry.name)
        ? entry.name + " · " + entry.id.slice(0, 6) : entry.name;
      if (choice.textContent !== label) choice.textContent = label;
      choice.setAttribute("aria-pressed", String(entry.id === selectedId));
      choice.disabled = busy;
      if (ui.choices.children[index] !== choice) ui.choices.insertBefore(choice, ui.choices.children[index] || ui.add);
    });
    if (!active.length) ui.choices.insertBefore(el("p", "暂无方案", { class: "empty" }), ui.add);
    ui.add.classList.toggle("compact-icon", active.length > 0);
    ui.importSoloButton.hidden = !combat;
    ui.menuImportSolo.hidden = !combat;

    ui.save.disabled = ui.add.disabled = busy || Boolean(failure);
    ui.save.textContent = ui.overwrite ? "再次点击覆盖" : "保存";
    ui.manage.disabled = busy || Boolean(failure);
    for (const node of [ui.importSoloButton, ui.menuImportSolo, ui.importName, ui.importText, ui.importChoice, ui.changeImportMatch, ui.chooseSoloFile, ui.saveImport]) {
      node.disabled = busy || Boolean(failure);
    }
    ui.cancelImport.disabled = busy;
    ui.cancelNew.disabled = busy;

    const updating = confirmation?.action === "snapshot";
    const removingDirect = confirmation?.action === "remove" && confirmation.source === "direct" && confirmation.row.id === row?.id;
    const removingInMenu = confirmation?.action === "remove" && confirmation.source === "menu" && confirmation.row.id === menuId;
    ui.update.textContent = updating ? "更新方案" : "更新";
    ui.update.classList.toggle("primary", updating);
    ui.update.title = updating ? `确认用当前原生配装覆盖“${confirmation.row.name}”` : row ? `用当前原生配装更新“${row.name}”` : "";
    ui.cancelUpdate.hidden = !updating;
    ui.cancelUpdate.disabled = busy;
    ui.update.disabled = busy || !row || Boolean(failure);
    ui.removeDirect.textContent = removingDirect ? "确认移除" : "移除";
    ui.removeDirect.classList.toggle("danger", removingDirect);
    ui.removeDirect.classList.toggle("ghost-btn", !removingDirect);
    ui.removeDirect.classList.toggle("danger-hover", !removingDirect);
    ui.removeDirect.title = removingDirect ? `再次点击确认移除“${confirmation.row.name}”` : row ? `移除“${row.name}”` : "";
    ui.cancelRemove.hidden = !removingDirect;
    ui.cancelRemove.disabled = busy;
    ui.renameDirect.disabled = ui.removeDirect.disabled = busy || !row || Boolean(failure);
    ui.stopDirect.disabled = busy;

    const menuRow = active.find(entry => entry.id === menuId);
    ui.menuContextGroup.hidden = !menuRow;
    if (menuRow) ui.menuTargetLabel.textContent = removingInMenu ? `确认移除：${menuRow.name}` : `方案：${menuRow.name}`;
    ui.remove.textContent = removingInMenu ? "确认移除" : "移除";
    ui.remove.classList.toggle("danger", removingInMenu);
    ui.remove.classList.toggle("danger-text", !removingInMenu);
    ui.remove.title = removingInMenu ? `再次点击确认移除“${menuRow?.name || ""}”` : "";
    for (const node of [ui.renameButton, ui.remove]) node.disabled = busy || !menuRow || Boolean(failure);
    ui.stop.hidden = !row || row.id !== menuId;
    ui.stop.disabled = busy || !row || row.id !== menuId;
    if (!ui.menu.hidden && menuId && !menuRow) setMenu(false);

    ui.exportButton.disabled = busy || !active.length || Boolean(failure);
    ui.simulatorExportButton.hidden = !combat;
    for (const node of [ui.simulatorExportButton, ui.simulatorSource, ui.simulatorTarget, ui.simulatorCopy, ui.simulatorDownload])
      node.disabled = busy || Boolean(failure);
    ui.simulatorCancel.disabled = busy;
    ui.importButton.disabled = busy || Boolean(failure);
    ui.undoButton.hidden = !undo;
    ui.undoButton.disabled = busy || Boolean(failure);
    ui.notice.hidden = !undo && !ui.status.textContent;
    ui.retry.disabled = busy;

    const inlineConfirm = updating || removingDirect || removingInMenu;
    ui.confirm.hidden = !confirmation || inlineConfirm;
    if (confirmation && !inlineConfirm) {
      const pending = confirmation;
      ui.confirmText.textContent = pending.action === "remove" ? `移除“${pending.row.name}”？` : `改名：${pending.row.name}`;
      ui.rename.hidden = pending.action !== "rename";
      if (ui.rename.dataset.id !== pending.row.id) {
        ui.rename.value = pending.row.name;
        ui.rename.dataset.id = pending.row.id;
      }
      ui.commit.textContent = pending.action === "remove" ? "确认移除" : "保存";
      ui.commit.classList.toggle("danger", pending.action === "remove");
      ui.commit.classList.toggle("primary", pending.action !== "remove");
      ui.commit.disabled = busy || Boolean(failure);
      ui.cancel.disabled = busy;
    }

    ui.activeScene.hidden = !row && !failure;
    ui.activeActions.hidden = !row || Boolean(failure);
    ui.stopDirect.hidden = !row;

    if (failure) {
      ui.list.replaceChildren();
      clearHighlights();
      ui.applyBar.hidden = true;
      ui.activeName.textContent = row ? row.name : "读取异常";
      ui.activeSep.hidden = false;
      ui.summary.textContent = "无法核对";
      ui.diffToggle.setAttribute("aria-label", `${ui.activeName.textContent}：无法核对`);
      ui.summary.classList.add("pending");
      ui.activeScene.dataset.state = "diff";
      ui.diffCaret.hidden = true;
      setDiffOpen(false);
      return;
    }
    if (!row) {
      ui.list.replaceChildren();
      clearHighlights();
      ui.applyBar.hidden = true;
      ui.summary.textContent = "";
      ui.diffToggle.removeAttribute("aria-label");
      setDiffOpen(false);
      return;
    }

    let plan;
    try { plan = currentPlan(context, row); }
    catch (error) {
      ui.list.replaceChildren();
      clearHighlights();
      ui.applyBar.hidden = true;
      message(error.message, true);
      ui.activeName.textContent = row.name;
      ui.summary.textContent = "无法核对";
      ui.diffToggle.setAttribute("aria-label", `${row.name}：无法核对`);
      ui.activeScene.dataset.state = "diff";
      ui.diffCaret.hidden = true;
      setDiffOpen(false);
      return;
    }

    const changes = plan.changes;
    const renderDiffKey = `${cachedDiffKey}|${context.scope}|${row.id}|${row.name}`;
    const reuseRenderedDiff = lastRenderedPlan === plan && lastRenderedKey === renderDiffKey;
    let targetMap = null, missing = lastMissing;
    if (!reuseRenderedDiff) {
      targetMap = new Map();
      missing = 0;
      for (const change of changes) {
        const dest = Adapter.target(context, change);
        targetMap.set(change, dest);
        if (!dest) missing++;
      }
    }
    ui.activeName.textContent = row.name;
    ui.activeSep.hidden = false;
    ui.summary.textContent = changes.length ? `${changes.length} 项差异${missing ? ` · ${missing} 项未定位` : ""}` : "配装已一致";
    ui.diffToggle.setAttribute("aria-label", changes.length ? `差异清单：${row.name}，${ui.summary.textContent}` : `${row.name}：配装已一致`);
    ui.summary.classList.toggle("pending", Boolean(changes.length));
    ui.activeScene.dataset.state = changes.length ? "diff" : "match";
    ui.diffCaret.hidden = !changes.length;
    ui.diffToggle.disabled = !changes.length;

    const showApplyBar = changes.length > 0 && (plan.actionableCount > 0 || plan.blockedSteps.length > 0);
    ui.applyBar.hidden = !showApplyBar;
    if (showApplyBar) {
      const inFlight = Boolean(pendingApply && pendingApply.scope === context.scope && pendingApply.rowId === row.id);
      ui.applyButton.classList.toggle("is-pending", inFlight);
      ui.applyButton.setAttribute("aria-busy", String(inFlight));
      if (inFlight) {
        ui.applyButton.disabled = busy;
        ui.applyButton.textContent = `处理中…（余 ${plan.actionableCount} 步）`;
        ui.applyHint.textContent = `正在应用：${pendingApply.label}`;
        ui.applyHint.classList.remove("is-warn");
      } else if (plan.nextStep) {
        ui.applyButton.disabled = busy;
        ui.applyButton.textContent = `一键更换（余 ${plan.actionableCount} 步）`;
        const extraBlocked = plan.blockedSteps.length ? ` · 另有 ${plan.blockedSteps.length} 项受限` : "";
        ui.applyHint.textContent = `下一步：${describeStep(context, plan.nextStep)}${extraBlocked}`;
        ui.applyHint.classList.remove("is-warn");
      } else {
        ui.applyButton.disabled = true;
        ui.applyButton.textContent = `余 ${plan.blockedSteps.length} 项需手动处理`;
        const first = plan.blockedSteps[0];
        ui.applyHint.textContent = first ? `${first.label}：${first.blockedReason}` : "";
        ui.applyHint.classList.add("is-warn");
      }
    }

    if (!reuseRenderedDiff) {
      const blockedByChange = new Map(plan.blockedSteps.map(step => [step.change, step.blockedReason]));
      ui.list.replaceChildren();
      for (const change of changes) {
        const li = el("li", null, { tabindex: "-1" }), title = el("div", null, { class: "change-title" });
        title.append(el("strong", change.label));
        const blockedReason = blockedByChange.get(change);
        if (blockedReason) title.append(el("span", blockedReason, { class: "blocked-tag" }));
        const destination = targetMap.get(change);
        if (destination) title.append(button("定位", () => {
          destination.scrollIntoView({ block: "center", behavior: "instant" });
          destination.removeAttribute("data-mwi-scene-pulse");
          void destination.offsetWidth;
          destination.setAttribute("data-mwi-scene-pulse", "");
        }, { "aria-label": `定位${change.label}` }));
        else title.append(el("span", "未定位", { class: "unlocated-tag" }));
        const values = el("div", null, { class: "values" });
        const fromText = Adapter.describe(context, change, change.from);
        const toText = Adapter.describe(context, change, change.to);
        values.append(
          el("div", fromText, { class: "current", "aria-label": `当前：${fromText}` }),
          el("span", "→", { class: "arrow", "aria-hidden": "true" }),
          el("div", toText, { class: "goal", "aria-label": `目标：${toText}` })
        );
        li.append(title, values);
        if (change.kind.endsWith("_trigger")) {
          const details = el("details", null);
          details.append(el("summary", "完整数据"), el("pre", JSON.stringify({ current: change.from, target: change.to }, null, 2)));
          li.append(details);
        }
        ui.list.append(li);
      }

      if (!changes.length) setDiffOpen(false);
      else if (missing) setDiffOpen(true);
      else setDiffOpen(diffOpen);
      syncTargets(changes, targetMap);
      lastRenderedPlan = plan;
      lastRenderedKey = renderDiffKey;
      lastMissing = missing;
      syncPicker();
    } else {
      if (!changes.length) setDiffOpen(false);
      else if (missing) setDiffOpen(true);
      else setDiffOpen(diffOpen);
    }
  }

  function safeRawJson(raw) {
    try { return JSON.stringify(raw); } catch (_) { return ""; }
  }
  function canSkipTick() {
    if (!mounted || !context || failure || !mounted.host.isConnected || pendingApply) return false;
    const panel = lastPanel, ctrl = context.controller;
    if (!panel || !ctrl || !lastRawRef || !panel.isConnected || panel.closest("[hidden]") || !panel.getClientRects().length ||
        !context.details.isConnected || !context.setup.isConnected || context.details.closest("[hidden]")) return false;
    const props = ctrl.props;
    if (!props || props.characterInfo?.characterID !== lastCharacterId) return false;
    if (context.overview) {
      if (!app.Overview.hasActiveScene?.() || ctrl.state?.selectedCharacterLoadoutId !== null ||
          !context.sceneMount?.isConnected || !panel.contains(context.details)) return false;
    } else {
      if (app.Overview.hasActiveScene?.() || ctrl.state?.selectedCharacterLoadoutId !== context.raw.id ||
          context.details.closest("[data-mwi-loadout-overview]")) return false;
    }
    const rawRef = props.characterLoadoutDict?.[context.raw.id];
    if (!rawRef || rawRef !== lastRawRef) return false;
    if (safeRawJson(rawRef) !== lastRawJson) return false;
    if (selected() && (props.characterItemMap !== cachedItemMap || props.characterAbilityMap !== cachedAbilityMap ||
        talismanKey(props, rawRef) !== cachedTalismans)) return false;
    if (highlighted.some(node => !node.isConnected || !node.hasAttribute("data-mwi-scene-change")) ||
        highlightedSlots.some(node => !node.isConnected) || hasDisconnectedMarker() ||
        unresolved.some(change => Adapter.target(context, change))) return false;
    context.props = props;
    return true;
  }

  function tick() {
    if (document.hidden) return;
    app.Overview.sync();
    if (canSkipTick()) {
      syncPicker();
      return;
    }
    try {
      const ctx = Adapter.current();
      if (!ctx) { if (mounted) detach(); return; }
      const recovered = Boolean(failure);
      failure = "";
      document.querySelector("#mwi-loadout-scenes-unavailable")?.remove();
      const rawRef = ctx.rawRef ?? ctx.props?.characterLoadoutDict?.[ctx.raw.id] ?? null;
      const charId = ctx.characterId ?? ctx.props?.characterInfo?.characterID ?? 0;
      if (!mounted || context.scope !== ctx.scope || context.details !== ctx.details || !mounted.host.isConnected) {
        detach();
        mount(ctx);
        last = Core.stable(ctx.raw);
        lastPanel = ctx.panel;
        lastRawRef = rawRef;
        lastRawJson = rawRef ? safeRawJson(rawRef) : "";
        lastCharacterId = charId;
        return;
      }
      const fingerprint = Core.stable(ctx.raw);
      context = ctx;
      lastPanel = ctx.panel;
      lastRawRef = rawRef;
      lastRawJson = rawRef ? safeRawJson(rawRef) : "";
      lastCharacterId = charId;
      if (pendingApply && (pendingApply.scope !== ctx.scope || pendingApply.fingerprint !== fingerprint)) {
        clearPendingApply();
      }
      if (last !== fingerprint || recovered ||
          (selected() && (ctx.props?.characterItemMap !== cachedItemMap || ctx.props?.characterAbilityMap !== cachedAbilityMap ||
            talismanKey(ctx.props, ctx.rawRef || ctx.raw) !== cachedTalismans)) ||
          highlighted.some(node => !node.isConnected || !node.hasAttribute("data-mwi-scene-change")) ||
          highlightedSlots.some(node => !node.isConnected) ||
          hasDisconnectedMarker() || unresolved.some(change => Adapter.target(ctx, change))) {
        last = fingerprint;
        cachedDiffKey = "";
        lastRenderedPlan = null;
        render();
        if (recovered) message("");
      }
      syncPicker();
    } catch (error) {
      if (mounted) {
        failure = error.message;
        clearHighlights();
        render();
        message(error.message, true);
      } else {
        const details = [...document.querySelectorAll('[class*="LoadoutsPanel_details__"]')].filter(node => node.getClientRects().length);
        if (details.length === 1 && !document.querySelector("#mwi-loadout-scenes-unavailable")) {
          const notice = el("p", `子方案：${error.message}`, { id: "mwi-loadout-scenes-unavailable", role: "status" });
          details[0].prepend(notice);
        }
      }
    }
  }

  function start() {
    app.ActionMemory.start();
    app.Overview.start();
    const style = el("style", [
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_playerModel__"] > :not([data-mwi-scene-change]):not([data-mwi-scene-slot-change]):not(.mwi-overview-tools),',
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_abilities__"] > :not([data-mwi-scene-change]):not([data-mwi-scene-slot-change]):not([class*="LoadoutsPanel_label__"]),',
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_consumables__"] > :not([data-mwi-scene-change]):not([data-mwi-scene-slot-change]):not([class*="LoadoutsPanel_label__"]) { opacity: 0.42; transition: opacity .15s ease; }',
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_playerModel__"] > :hover,',
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_abilities__"] > :hover,',
      '[data-mwi-scene-comparing] [class*="LoadoutsPanel_consumables__"] > :hover { opacity: 1; }',
      '[data-mwi-scene-slot-change]:not([data-mwi-scene-change]) { position: relative; z-index: 1; outline: 1.5px dashed rgba(255, 190, 79, 0.82) !important; outline-offset: 0 !important; border-radius: 6px !important; background: rgba(255, 190, 79, 0.08) !important; }',
      '[data-mwi-scene-change] { position: relative; z-index: 2; outline: 2px solid #ffbe4f !important; outline-offset: 0 !important; border-radius: 6px !important; background: rgba(255, 190, 79, 0.16) !important; box-shadow: 0 0 0 1px rgba(255, 190, 79, 0.48), 0 0 12px rgba(255, 190, 79, 0.36), inset 0 0 10px rgba(255, 190, 79, 0.15) !important; }',
      '[data-mwi-scene-change] [class*="Item_itemContainer__"], [data-mwi-scene-change] [class*="Ability_ability__"] { box-shadow: inset 0 0 0 2px rgba(255, 210, 122, 0.88) !important; }',
      '[data-mwi-scene-change="ability"] [class*="AbilitySlot_abilityContainer__"] { outline: 3px solid #ffd06a !important; outline-offset: -3px; }',
      '[data-mwi-scene-change$="_trigger"][class*="CombatTriggersSetting_settingButton__"] { background: #193e63 !important; color: #eff8ff !important; outline: 3px solid #94d4ff !important; box-shadow: none !important; }',
      '[data-mwi-scene-target] { position: relative; z-index: 2; outline: 3px solid #70b7ff !important; outline-offset: -3px !important; border-radius: 6px !important; background: rgba(112, 183, 255, 0.2) !important; box-shadow: inset 0 0 0 5px #171822, 0 0 0 2px rgba(112, 183, 255, 0.6), 0 0 14px rgba(112, 183, 255, 0.6) !important; }',
      '[class*="CombatTriggersSetting_combatTriggersEditMenu__"] [data-mwi-scene-target] { outline: 3px solid #94d4ff !important; outline-offset: 0 !important; background: #183e67 !important; box-shadow: inset 0 0 0 2px #112238 !important; }',
      '[data-mwi-scene-filter] > :not([data-mwi-scene-choice]) { display: none !important; }',
      '[data-mwi-scene-filter="empty"]::before { content: "当前列表没有目标选项"; grid-column: 1 / -1; padding: 6px; color: inherit; text-align: center; }',
      '[data-mwi-scene-prefilled] { position: relative; z-index: 2; outline: 2px solid #6ad89a !important; outline-offset: -1px !important; border-radius: 6px !important; background: rgba(106, 216, 154, 0.14) !important; box-shadow: 0 0 10px rgba(106, 216, 154, 0.34) !important; }',
      '[data-mwi-picker-guide], [data-mwi-trigger-guide] { margin: 0 0 6px; padding: 6px 8px; border-radius: 6px; background: #141826; border: 1px solid rgba(112, 183, 255, 0.38); border-left: 3px solid #70b7ff; color: #eef0f8; font: 12px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; text-align: left; }',
      '[data-mwi-picker-guide][data-state="warn"], [data-mwi-trigger-guide][data-state="warn"] { border-color: rgba(242, 196, 109, 0.45); border-left-color: #f2c46d; color: #ffe3a8; }',
      '[data-mwi-trigger-guide][data-state="ready"] { border-color: rgba(106, 216, 154, 0.45); border-left-color: #6ad89a; color: #d8fbe6; }',
      '[data-mwi-picker-guide] .mwi-guide-title, [data-mwi-trigger-guide] .mwi-guide-title { font-weight: 600; }',
      '[data-mwi-trigger-guide] .mwi-guide-list { list-style: none; margin: 4px 0 0; padding: 0; display: grid; gap: 3px; }',
      '[data-mwi-trigger-guide] .mwi-guide-list li { display: flex; align-items: baseline; gap: 5px; font-size: 11.5px; color: #d4daf0; }',
      '[data-mwi-trigger-guide] .mwi-guide-list li.is-done { color: #9ee6bc; }',
      '[data-mwi-trigger-guide] .mwi-guide-mark { flex: 0 0 auto; font-weight: 700; color: #70b7ff; }',
      '[data-mwi-trigger-guide] .mwi-guide-list li.is-done .mwi-guide-mark { color: #6ad89a; }',
      '[data-mwi-trigger-guide] .mwi-guide-tag { margin-left: auto; padding: 0 5px; border-radius: 4px; background: rgba(106, 216, 154, 0.18); color: #8be6b2; font-size: 10.5px; font-weight: 600; white-space: nowrap; }',
      '@keyframes mwiScenePulse { 0% { box-shadow: 0 0 0 0 rgba(255, 190, 79, 0.88), 0 0 18px rgba(255, 190, 79, 0.72); } 100% { box-shadow: 0 0 0 10px rgba(255, 190, 79, 0), 0 0 12px rgba(255, 190, 79, 0.36); } }',
      '[data-mwi-scene-pulse] { animation: mwiScenePulse .65s ease-out; }',
      '@media (prefers-reduced-motion: reduce) { [data-mwi-scene-pulse] { animation: none !important; } }'
    ].join("\n"));
    style.id = "mwi-loadout-scenes-highlight-style";
    document.head.append(style);
    const panelSelector = '[class*="LoadoutsPanel_loadoutsPanel__"]';
    const ownedSelector = '.mwi-overview-scene-count, [data-mwi-overview-status], #mwi-loadout-scenes-host, #mwi-loadout-scenes-unavailable, [data-mwi-scene-marker], [data-mwi-picker-guide], [data-mwi-trigger-guide]';
    const observeRoot = document.getElementById("root") || document.body;
    const options = { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "aria-hidden", "class"] };
    let cachedPanel = document.querySelector(panelSelector);
    let tickFrame = 0;
    const scheduleTick = () => {
      if (tickFrame || document.hidden) return;
      tickFrame = requestAnimationFrame(() => {
        tickFrame = 0;
        tick();
      });
    };
    const isRelevantMutation = records => {
      if (cachedPanel && !cachedPanel.isConnected) {
        cachedPanel = null;
        return true;
      }
      const panel = cachedPanel;
      for (const record of records) {
        const target = record.target;
        if (target.nodeType !== 1 || target.closest(ownedSelector)) continue;
        if (panel) {
          if (record.type === "attributes") {
            if (panel.contains(target) || target.contains(panel)) return true;
            continue;
          }
          if (panel.contains(target)) {
            for (const list of [record.addedNodes, record.removedNodes]) {
              for (const node of list) {
                if (node.nodeType !== 1 || !node.matches(ownedSelector)) return true;
              }
            }
          }
          continue;
        }
        if (record.type !== "childList") continue;
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1 || node.matches(ownedSelector)) continue;
          const found = node.matches(panelSelector) ? node : node.querySelector(panelSelector);
          if (found) { cachedPanel = found; return true; }
        }
      }
      return false;
    };
    const observer = new MutationObserver(records => {
      if (document.hidden) return;
      if (isRelevantMutation(records)) scheduleTick();
      else schedulePickerSync();
    });
    tick();
    observer.observe(observeRoot, options);
    setInterval(tick, 650);
    channel?.addEventListener("message", event => { if (event.data?.scope === context?.scope) reload(); });
    document.addEventListener("input", event => {
      if (event.target?.closest?.('[class*="CombatTriggersSetting_combatTriggersEditMenu__"]')) schedulePickerSync();
    }, true);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      const prevHost = mounted?.host, prevLoading = loading;
      tick();
      if (mounted && mounted.host === prevHost && loading === prevLoading) reload();
    });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})(globalThis);
