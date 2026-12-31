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
