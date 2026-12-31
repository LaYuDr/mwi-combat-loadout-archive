"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Core = require("../scene_core.js");
const raw = () => ({ id: 12, name: "远程", actionTypeHrid: "/action_types/combat", useExactEnhancement: true,
  wearableMap: { "/item_locations/two_hand": "71::/item_locations/inventory::/items/bow::12", "/item_locations/back": "" },
  abilityMap: { 1: "/abilities/shot", 2: "/abilities/heal", 3: "", 4: null },
  foodItemHrids: ["/items/yogurt", "", null], drinkItemHrids: ["/items/coffee"],
  abilityCombatTriggersMap: { "/abilities/shot": [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_hp",
    comparatorHrid: "/combat_trigger_comparators/less_than_equal", value: 0, extension: { enabled: false, empty: {} } }] },
  consumableCombatTriggersMap: { "/items/yogurt": [] }, nativeExtension: { explicitZero: 0, empty: [], emptyMap: {}, missing: null } });
test("snapshot keeps all original fields, zero, empty slots and unknown trigger extensions without sharing mutable references", () => {
  const a = raw(), snapshot = Core.snapshot(a); assert.deepEqual(snapshot.raw, a);
  a.abilityCombatTriggersMap["/abilities/shot"][0].value = 40;
  assert.equal(snapshot.raw.abilityCombatTriggersMap["/abilities/shot"][0].value, 0);
  assert.equal(Object.hasOwn(snapshot.raw, "unrecorded"), false);
});
test("comparison finds skill order, food/drink/empty slots and full trigger changes including explicit zero and unknown extensions", () => {
  const a = raw(), target = Core.snapshot(a), b = structuredClone(a);
  [b.abilityMap[1], b.abilityMap[2]] = [b.abilityMap[2], b.abilityMap[1]];
  b.foodItemHrids[0] = ""; b.drinkItemHrids[0] = "/items/tea";
  const changes = Core.diff(b, target);
  for (const kind of ["ability", "ability_trigger", "food", "drink"]) assert.ok(changes.some(c => c.kind === kind), kind);
  b.abilityMap = structuredClone(a.abilityMap);
  b.abilityCombatTriggersMap["/abilities/shot"][0].extension.enabled = true;
  assert.ok(Core.diff(b, target).some(c => c.kind === "ability_trigger"));
  b.abilityCombatTriggersMap["/abilities/shot"][0].value = 1;
  assert.ok(Core.diff(b, target).find(c => c.kind === "ability_trigger").to[0].value === 0);
});
test("labyrinth imports keep native badge, charm, consumables and triggers across subsequent changes", () => {
  const current = raw(), badge = "/item_locations/trinket";
  current.wearableMap[badge] = "71::/item_locations/inventory::/items/task_badge::4";
  const charm = "/item_locations/charm";
  current.wearableMap[charm] = "71::/item_locations/inventory::/items/expert_ranged_charm::5";
  current.consumableCombatTriggersMap["/items/yogurt"] = current.abilityCombatTriggersMap["/abilities/shot"];
  const data = { format: "mwi-vue-solo", version: 2, loadoutName: "自定义",
    player: { equipment: {}, abilities: [], food: [], drinks: [], triggerMap: {} } };
  for (const tag of [{ loadoutTag: "【迷宫】" }, { simulationSettings: { mode: "labyrinth" } }]) {
    const target = Core.importSolo(JSON.stringify({ ...data, ...tag }), current, 71);
    assert.equal(target.wearableMap[charm], current.wearableMap[charm]);
    assert.equal(target.wearableMap[badge], current.wearableMap[badge]);
    for (const key of ["foodItemHrids", "drinkItemHrids", "consumableCombatTriggersMap"])
      assert.deepEqual(target[key], current[key]);
    const later = raw();
    later.foodItemHrids = []; later.drinkItemHrids = ["/items/tea"];
    const changes = Core.diff(later, Core.snapshot(target));
    const wearingCape = raw();
    wearingCape.wearableMap["/item_locations/back"] = "71::/item_locations/inventory::/items/cape::3";
    const capeChange = Core.diff(wearingCape, Core.snapshot(target), { ignoreHarmlessEmpty: true }).find(row => row.slot === "back");
    assert.equal(capeChange, undefined);
    for (const empty of [null, { itemHrid: "", enhancementLevel: 0 }]) {
      const equipment = { back: empty };
      const inherited = Core.importSolo(JSON.stringify({ ...data, ...tag, player: { ...data.player, equipment } }), wearingCape, 71);
      assert.equal(inherited.wearableMap["/item_locations/back"], wearingCape.wearableMap["/item_locations/back"]);
      assert.ok(!Core.diff(later, Core.snapshot(inherited)).some(row => row.slot === "back"));
    }
    const explicit = Core.importSolo(JSON.stringify({ ...data, ...tag, player: { ...data.player,
      equipment: { back: { itemHrid: "/items/cape", enhancementLevel: 3 } } } }), current, 71);
    assert.ok(Core.diff(current, Core.snapshot(explicit)).some(row => row.slot === "back"));
    assert.ok(!Core.diff(wearingCape, Core.snapshot(explicit)).some(row => row.slot === "back"));
    assert.ok(changes.some(row => row.slot === "main_hand"));
    assert.ok(changes.some(row => row.kind === "ability"));
    assert.ok(changes.every(row => row.slot !== "trinket" && row.slot !== "charm" && !/^(food|drink)/.test(row.kind)));
  }
  const ordinary = Core.importSolo(JSON.stringify({ ...data, loadoutName: "【迷宫】" }), current, 71);
  assert.ok(Core.diff(current, Core.snapshot(ordinary)).some(row => row.kind === "food"));
});
test("highest enhancement compares item identity; exact enhancement compares level; inventory location does not create a false difference", () => {
  const a = raw(), b = raw();
  b.wearableMap["/item_locations/two_hand"] = "71::/item_locations/two_hand::/items/bow::12";
  assert.deepEqual(Core.diff(b, Core.snapshot(a)), []);
  b.wearableMap["/item_locations/two_hand"] = "71::/item_locations/two_hand::/items/bow::15";
  assert.equal(Core.diff(b, Core.snapshot(a))[0].kind, "equipment");
  a.useExactEnhancement = false; b.useExactEnhancement = false;
  assert.deepEqual(Core.diff(b, Core.snapshot(a)), []);
  b.wearableMap["/item_locations/two_hand"] = "71::/item_locations/two_hand::/items/another_bow::15";
  assert.equal(Core.diff(b, Core.snapshot(a))[0].kind, "equipment");
});
test("native absent or null trigger entries mean no additional conditions; unknown shape and unsafe payloads are rejected", () => {
  const a = raw(); a.abilityCombatTriggersMap = {}; delete a.consumableCombatTriggersMap;
  assert.deepEqual(Core.diff(a, Core.snapshot(a)), []);
  const withNull = raw();
  withNull.abilityCombatTriggersMap["/abilities/shot"] = null;
  withNull.abilityCombatTriggersMap["/abilities/critical_aura"] = null;
  withNull.consumableCombatTriggersMap["/items/yogurt"] = null;
  const withEmpty = raw();
  withEmpty.abilityCombatTriggersMap["/abilities/shot"] = [];
  withEmpty.consumableCombatTriggersMap["/items/yogurt"] = [];
  assert.deepEqual(Core.snapshot(withNull).raw, withNull);
  assert.deepEqual(Core.diff(withNull, Core.snapshot(withEmpty)), []);
  assert.deepEqual(Core.diff(withEmpty, Core.snapshot(withNull)), []);
  const badTriggerObj = raw(); badTriggerObj.abilityCombatTriggersMap["/abilities/shot"] = {};
  assert.throws(() => Core.snapshot(badTriggerObj), /触发条件格式无法识别/);
  const badTriggerKey = raw(); badTriggerKey.abilityCombatTriggersMap[""] = null;
  assert.throws(() => Core.snapshot(badTriggerKey), /触发条件格式无法识别/);
  const broken = raw(); delete broken.abilityMap;
  assert.throws(() => Core.snapshot(broken), /完整读取/);
  const unfinished = raw(); unfinished.abilityCombatTriggersMap["/abilities/shot"][0].dependencyHrid = "";
  assert.throws(() => Core.snapshot(unfinished), /尚未完整/);
  assert.throws(() => Core.copy(JSON.parse('{"__proto__":{"polluted":true}}')), /不安全/);
  assert.throws(() => Core.copy({ value: NaN }), /不可保存/);
  assert.throws(() => Core.name(" "), /名称/);
});

const lifeTypes = ["milking", "foraging", "woodcutting", "cheesesmithing", "crafting", "tailoring", "cooking", "brewing", "alchemy", "enhancing"];
function life(type) {
  const result = raw(); result.actionTypeHrid = type; result.abilityMap = null; delete result.foodItemHrids;
  delete result.abilityCombatTriggersMap; delete result.consumableCombatTriggersMap;
  if (!type) delete result.drinkItemHrids;
  for (const skill of lifeTypes) result.wearableMap[`/item_locations/${skill}_tool`] = `71::/item_locations/inventory::/items/${skill}_tool::8`;
  return result;
}
test("every life type and all-skills preserve raw snapshots and compare all ten tool slots including empty targets", () => {
  for (const type of [...lifeTypes.map(type => `/action_types/${type}`), "", null]) {
    const target = life(type), current = structuredClone(target);
    assert.deepEqual(Core.snapshot(target).raw, target);
    for (const skill of lifeTypes) current.wearableMap[`/item_locations/${skill}_tool`] = "";
    const changes = Core.diff(current, Core.snapshot(target));
    assert.equal(changes.length, 10); assert.ok(changes.every(change => change.kind === "equipment"));
    assert.ok(changes.every(change => change.label.endsWith("工具")));
    assert.ok(Core.diff(target, Core.snapshot(current)).every(change => change.to === null));
    target.useExactEnhancement = false; current.useExactEnhancement = false;
    for (const skill of lifeTypes) current.wearableMap[`/item_locations/${skill}_tool`] = `71::/item_locations/${skill}_tool::/items/${skill}_tool::12`;
    assert.deepEqual(Core.diff(current, Core.snapshot(target)), []);
  }
});
test("comparison follows native editable slots: life drinks, no life combat triggers, all-skills equipment only", () => {
  const target = raw(), current = raw();
  current.abilityMap[1] = "/abilities/heal"; current.foodItemHrids[0] = ""; current.drinkItemHrids[0] = "/items/tea";
  current.consumableCombatTriggersMap["/items/coffee"] = target.abilityCombatTriggersMap["/abilities/shot"];
  current.actionTypeHrid = target.actionTypeHrid = "/action_types/enhancing";
  assert.deepEqual(Core.diff(current, Core.snapshot(target)).map(change => change.kind), ["drink"]);
  current.actionTypeHrid = target.actionTypeHrid = "";
  assert.deepEqual(Core.diff(current, Core.snapshot(target)), []);
  current.actionTypeHrid = target.actionTypeHrid = "/action_types/combat";
  const snapshot = Core.snapshot(current);
  current.wearableMap["/item_locations/enhancing_tool"] = "71::/item_locations/inventory::/items/hammer::8";
  assert.deepEqual(Core.diff(current, snapshot), []);
});
test("active life slots remain required; malformed types and cross-parent/type comparisons are rejected", () => {
  const target = life("/action_types/enhancing"), broken = structuredClone(target);
  delete broken.drinkItemHrids;
  assert.throws(() => Core.snapshot(broken), /完整读取/);
  for (const value of [undefined, false, "all", "/items/milk"]) {
    broken.actionTypeHrid = value; assert.throws(() => Core.snapshot(broken), /完整读取/);
  }
  const all = life(""); all.abilityMap = []; assert.throws(() => Core.snapshot(all), /完整读取/);
  assert.throws(() => Core.diff(raw(), Core.snapshot(target)), /不匹配/);
  assert.throws(() => Core.diff({ ...target, id: 13 }, Core.snapshot(target)), /不匹配/);
  assert.deepEqual(Core.diff(life(null), Core.snapshot(life(""))), []);
});

test("importChoices extracts suggestedName across supported formats without ever treating player nickname as loadout name", () => {
  const player = (name, extra = {}) => ({
    name,
    levels: { stamina: 100, intelligence: 100, attack: 100, melee: 100, defense: 100, ranged: 100, magic: 100 },
    equipment: { weapon: { itemHrid: "/items/bow", enhancementLevel: 10 } },
    abilities: [{ abilityHrid: "/abilities/shot", level: 10 }, null, null, null, null],
    food: ["/items/yogurt", "", ""],
    drinks: ["/items/coffee", "", ""],
    triggerMap: { "/abilities/shot": [] },
    ...extra
  });

  // mwi-vue-solo v2: priority loadoutName > name > title > meta.loadoutName; never player.name
  const soloWithLoadoutName = Core.importChoices(JSON.stringify({
    format: "mwi-vue-solo", version: 2, loadoutName: "  P1 远程·巫师之塔T0  ", name: "fallback",
    player: player("角色甲")
  }));
  assert.equal(soloWithLoadoutName[0].nickname, "角色甲");
  assert.equal(soloWithLoadoutName[0].suggestedName, "P1 远程·巫师之塔T0");

  const soloFallbackOrder = Core.importChoices(JSON.stringify({
    format: "mwi-vue-solo", version: 2, loadoutName: "   ", name: 123, title: "标题回退", meta: { loadoutName: "meta回退" },
    player: player("角色甲")
  }));
  assert.equal(soloFallbackOrder[0].suggestedName, "标题回退");

  const soloMetaFallback = Core.importChoices(JSON.stringify({
    format: "mwi-vue-solo", version: 2, meta: { loadoutName: "A".repeat(75) },
    player: player("角色甲")
  }));
  assert.equal(soloMetaFallback[0].suggestedName.length, 60);
  assert.equal(soloMetaFallback[0].suggestedName, "A".repeat(60));

  const soloExternalPlain = Core.importChoices(JSON.stringify({
    format: "mwi-vue-solo", version: 2, player: player("角色甲")
  }));
  assert.equal(soloExternalPlain[0].nickname, "角色甲");
  assert.equal(soloExternalPlain[0].suggestedName, "");

  // mwi-vue-group v2: player.loadoutName > top-level loadoutName/name/title/meta.loadoutName; never player.name
  const groupChoices = Core.importChoices(JSON.stringify({
    format: "mwi-vue-group", version: 2, loadoutName: "3人·巫师之塔T0",
    players: [player("测号甲", { loadoutName: "主T·巫师之塔T0" }), player("测号乙")]
  }));
  assert.deepEqual(groupChoices.map(c => [c.nickname, c.suggestedName]), [
    ["测号甲", "主T·巫师之塔T0"],
    ["测号乙", "3人·巫师之塔T0"]
  ]);
  assert.equal(Core.matchImportNickname(groupChoices, "测号甲"), "1");
  assert.equal(Core.matchImportNickname(groupChoices, "测号乙"), "2");

  const groupPlain = Core.importChoices(JSON.stringify({
    format: "mwi-vue-group", version: 2, players: [player("测号甲"), player("测号乙")]
  }));
  assert.deepEqual(groupPlain.map(c => c.suggestedName), ["", ""]);

  // combat-party-builds v1: player.loadoutName > build.loadoutName > build.name > obj.loadoutName
  const partyBuilds = Core.importChoices(JSON.stringify({
    schemaVersion: 1, kind: "combat-party-builds", loadoutName: "顶层整队名",
    builds: [
      { name: "地牢常规", players: [player("甲", { loadoutName: "甲专属" }), player("乙")] },
      { players: [player("丙")] }
    ]
  }));
  assert.deepEqual(partyBuilds.map(c => c.suggestedName), ["甲专属", "地牢常规", "顶层整队名"]);

  // MWISIM full simulation export
  const mwisimFull = Core.importChoices(JSON.stringify({
    players: [player("甲"), player("乙", { loadoutName: "乙单独名" })],
    rows: [], targets: [], simulationSettings: {}, meta: { loadoutName: "模拟导出名" }
  }));
  assert.deepEqual(mwisimFull.map(c => c.suggestedName), ["模拟导出名", "乙单独名"]);

  // Bare modern single player: never treat data.name (character nickname) as suggestedName
  const barePlain = Core.importChoices(JSON.stringify(player("仅昵称")));
  assert.equal(barePlain[0].nickname, "仅昵称");
  assert.equal(barePlain[0].suggestedName, "");
  const bareNamed = Core.importChoices(JSON.stringify(player("仅昵称", { loadoutName: "裸对象配装名" })));
  assert.equal(bareNamed[0].suggestedName, "裸对象配装名");

  // Legacy Shykai solo and numbered dict: read optional loadoutName / meta.loadoutName, never player.name
  const shykaiBase = extra => ({
    player: { name: "Shykai角色", equipment: [{ itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/bow", enhancementLevel: 10 }] },
    food: { "/action_types/combat": [{ itemHrid: "/items/yogurt" }, null, null] },
    drinks: { "/action_types/combat": [{ itemHrid: "/items/coffee" }, null, null] },
    abilities: [{ abilityHrid: "/abilities/shot" }, null, null, null, null],
    triggerMap: { "/abilities/shot": [] },
    ...extra
  });
  assert.equal(Core.importChoices(JSON.stringify(shykaiBase()))[0].suggestedName, "");
  assert.equal(Core.importChoices(JSON.stringify(shykaiBase({ loadoutName: "Shykai方案" })))[0].suggestedName, "Shykai方案");
  const shykaiNumbered = Core.importChoices(JSON.stringify({
    "1": JSON.stringify(shykaiBase({ meta: { loadoutName: "一号位配装" } })),
    "2": shykaiBase()
  }));
  assert.deepEqual(shykaiNumbered.map(c => c.suggestedName), ["一号位配装", ""]);
});

test("ignoreHarmlessEmpty suppresses only zero-impact empty target slots while keeping impactful empty reminders", () => {
  const itemDetails = {
    "/items/bow": { equipmentDetail: { type: "/equipment_types/two_hand", combatStats: { rangedDamage: 120 } } },
    "/items/sword": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: { meleeDamage: 90 } } },
    "/items/shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: { armor: 60 } } },
    "/items/task_badge": { equipmentDetail: { type: "/equipment_types/trinket", noncombatStats: { taskSpeed: 0.05 } } },
    "/items/large_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2 } } },
    "/items/medium_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 1, drinkSlots: 1 } } },
    "/items/guzzling_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2, drinkConcentration: 0.1 }, noncombatStats: { drinkConcentration: 0.1 } } },
    "/items/gluttonous_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2, foodHaste: 0.1 } } },
    "/items/woodcutting_shirt": { equipmentDetail: { type: "/equipment_types/body", noncombatStats: { woodcuttingEfficiency: 0.05 } } },
    "/items/cheesesmithing_shirt": { equipmentDetail: { type: "/equipment_types/body", noncombatStats: { cheesesmithingEfficiency: 0.05 } } },
    "/items/philosopher_neck": { equipmentDetail: { type: "/equipment_types/neck", noncombatStats: { skillingExperience: 0.05 } } },
    "/items/gathering_cloak": { equipmentDetail: { type: "/equipment_types/back", noncombatStats: { gatheringQuantity: 0.05 } } },
    "/items/enhancing_gloves": { equipmentDetail: { type: "/equipment_types/hands", noncombatStats: { enhancingSuccess: 0.02 } } }
  };

  // 1. Combat: two-hand target suppresses empty off_hand; trinket & plain pouch empty suppressed;
  //    regular gear, abilities, unlocked food/drinks still remind; raw diff without option stays exact.
  const combatTarget = raw();
  combatTarget.wearableMap = { "/item_locations/main_hand": "71::/item_locations/inventory::/items/bow::12" }; // normalized two-hand (like simulator import)
  combatTarget.abilityMap = { 1: "/abilities/shot", 2: "", 3: "", 4: "", 5: "" };
  combatTarget.foodItemHrids = ["/items/yogurt", "", ""];
  combatTarget.drinkItemHrids = ["/items/coffee", "", ""];
  const combatCurrent = structuredClone(combatTarget);
  combatCurrent.wearableMap["/item_locations/off_hand"] = "71::/item_locations/inventory::/items/shield::10";
  combatCurrent.wearableMap["/item_locations/trinket"] = "71::/item_locations/inventory::/items/task_badge::0";
  combatCurrent.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/large_pouch::0";
  // Raw diff (used by cloud conflict UI) keeps all 3 differences.
  assert.deepEqual(Core.diff(combatCurrent, Core.snapshot(combatTarget)).map(c => c.slot).sort(), ["off_hand", "pouch", "trinket"]);
  // Guided diff suppresses all 3 zero-impact empty slots.
  assert.deepEqual(Core.diff(combatCurrent, Core.snapshot(combatTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);

  // Single-hand weapon target + empty off_hand MUST still remind (shield affects combat stats/threat).
  const oneHandTarget = structuredClone(combatTarget);
  oneHandTarget.wearableMap = { "/item_locations/main_hand": "71::/item_locations/inventory::/items/sword::12" };
  const oneHandCurrent = structuredClone(oneHandTarget);
  oneHandCurrent.wearableMap["/item_locations/off_hand"] = "71::/item_locations/inventory::/items/shield::10";
  assert.deepEqual(Core.diff(oneHandCurrent, Core.snapshot(oneHandTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["off_hand"]);

  // 2. Pouch with side-effect stats (guzzling_pouch / gluttonous_pouch):
  //    reminds when target actually has drinks/food, suppresses when target has no drinks/food.
  const guzzleCur = structuredClone(combatTarget);
  guzzleCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/guzzling_pouch::10";
  assert.deepEqual(Core.diff(guzzleCur, Core.snapshot(combatTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["pouch"]);
  const noDrinkTarget = structuredClone(combatTarget);
  noDrinkTarget.drinkItemHrids = ["", "", ""];
  const guzzleNoDrinkCur = structuredClone(noDrinkTarget);
  guzzleNoDrinkCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/guzzling_pouch::10";
  assert.deepEqual(Core.diff(guzzleNoDrinkCur, Core.snapshot(noDrinkTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);

  const gluttonCur = structuredClone(combatTarget);
  gluttonCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/gluttonous_pouch::10";
  assert.deepEqual(Core.diff(gluttonCur, Core.snapshot(combatTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["pouch"]);
  const noFoodTarget = structuredClone(combatTarget);
  noFoodTarget.foodItemHrids = ["", "", ""];
  const gluttonNoFoodCur = structuredClone(noFoodTarget);
  gluttonNoFoodCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/gluttonous_pouch::10";
  assert.deepEqual(Core.diff(gluttonNoFoodCur, Core.snapshot(noFoodTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);

  // 3. Locked consumable slots beyond effective pouch cap are ignored when target is empty;
  //    unlocked extra food/drinks and abilities MUST still remind!
  const noPouchCur = structuredClone(combatTarget);
  noPouchCur.foodItemHrids = ["/items/yogurt", "/items/cake", ""]; // slot 1 locked (no pouch -> cap 1)
  noPouchCur.drinkItemHrids = ["/items/coffee", "/items/tea", ""]; // slot 1 locked (no pouch -> cap 1)
  assert.deepEqual(Core.diff(noPouchCur, Core.snapshot(combatTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);
  // When effective pouch is medium_pouch (cap 2), slot 1 IS unlocked (must remind!) while slot 2 is locked (ignored!).
  const medTarget = structuredClone(combatTarget);
  medTarget.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/medium_pouch::0";
  const medCur = structuredClone(medTarget);
  medCur.foodItemHrids = ["/items/yogurt", "/items/cake", "/items/apple"];
  medCur.abilityMap[2] = "/abilities/heal";
  assert.deepEqual(
    Core.diff(medCur, Core.snapshot(medTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => `${c.kind}:${c.slot}`),
    ["ability:2", "food:1"]
  );
  // If target leaves pouch empty and current has large_pouch (retained via rule 3 -> cap 3), slot 1 IS unlocked so extra food reminds!
  const keptLargeCur = structuredClone(combatTarget);
  keptLargeCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/large_pouch::0";
  keptLargeCur.foodItemHrids = ["/items/yogurt", "/items/cake", ""];
  assert.deepEqual(
    Core.diff(keptLargeCur, Core.snapshot(combatTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => `${c.kind}:${c.slot}`),
    ["food:1"]
  );

  // 4. Single-skill life loadout: unrelated 9 tools + unrelated combat/other-skill gear ignored when empty;
  //    active skill tool & gear with active life/universal stats still remind; all-skills keeps all 10 tools.
  const wcTarget = life("/action_types/woodcutting");
  wcTarget.wearableMap = { "/item_locations/woodcutting_tool": "71::/item_locations/inventory::/items/woodcutting_tool::10" };
  wcTarget.drinkItemHrids = ["/items/tea", "", ""];
  const wcCur = structuredClone(wcTarget);
  for (const skill of lifeTypes) if (skill !== "woodcutting") wcCur.wearableMap[`/item_locations/${skill}_tool`] = `71::/item_locations/inventory::/items/${skill}_tool::8`;
  wcCur.wearableMap["/item_locations/main_hand"] = "71::/item_locations/inventory::/items/sword::10"; // combat-only
  wcCur.wearableMap["/item_locations/body"] = "71::/item_locations/inventory::/items/cheesesmithing_shirt::8"; // wrong life skill
  wcCur.wearableMap["/item_locations/hands"] = "71::/item_locations/inventory::/items/enhancing_gloves::8"; // enhancingSuccess doesn't affect woodcutting
  wcCur.wearableMap["/item_locations/trinket"] = "71::/item_locations/inventory::/items/task_badge::0";
  assert.deepEqual(Core.diff(wcCur, Core.snapshot(wcTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);
  // Active skill stats & universal life stats & gatheringQuantity DO affect woodcutting -> MUST remind!
  wcCur.wearableMap["/item_locations/body"] = "71::/item_locations/inventory::/items/woodcutting_shirt::8";
  wcCur.wearableMap["/item_locations/neck"] = "71::/item_locations/inventory::/items/philosopher_neck::8";
  wcCur.wearableMap["/item_locations/back"] = "71::/item_locations/inventory::/items/gathering_cloak::8";
  assert.deepEqual(
    Core.diff(wcCur, Core.snapshot(wcTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot).sort(),
    ["back", "body", "neck"]
  );
  // Active skill tool empty MUST still remind!
  const wcNoToolTarget = structuredClone(wcTarget);
  wcNoToolTarget.wearableMap = {};
  assert.deepEqual(
    Core.diff(wcTarget, Core.snapshot(wcNoToolTarget), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot),
    ["woodcutting_tool"]
  );
  // All-skills loadout keeps all 10 tools when empty.
  const allTarget = life(""), allCur = structuredClone(allTarget);
  for (const skill of lifeTypes) allTarget.wearableMap[`/item_locations/${skill}_tool`] = "";
  assert.equal(Core.diff(allCur, Core.snapshot(allTarget), { ignoreHarmlessEmpty: true, itemDetails }).length, 10);
});

test("extended harmless conflict rules suppress labyrinth pouch, zero-combat gear, compatible larger pouch, equivalent highest enhancement, trigger order/no-value, and harmless slot shifts", () => {
  const itemDetails = {
    "/items/bow": { equipmentDetail: { type: "/equipment_types/two_hand", combatStats: { rangedDamage: 120 } } },
    "/items/hood": { equipmentDetail: { type: "/equipment_types/head", combatStats: { armor: 40 } } },
    "/items/medium_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 1, drinkSlots: 1 } } },
    "/items/large_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2 } } },
    "/items/jumbo_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2 } } },
    "/items/guzzling_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2, drinkConcentration: 0.1 }, noncombatStats: { drinkConcentration: 0.1 } } },
    "/items/milking_charm": { equipmentDetail: { type: "/equipment_types/charm", noncombatStats: { milkingEfficiency: 0.05 } } },
    "/items/ranged_charm": { equipmentDetail: { type: "/equipment_types/charm", combatStats: { rangedExperience: 0.05 } } },
    "/items/skilling_cloak": { equipmentDetail: { type: "/equipment_types/back", noncombatStats: { skillingSpeed: 0.05 } } },
    "/items/enh_only_gloves": { equipmentDetail: { type: "/equipment_types/hands", noncombatStats: {}, noncombatEnhancementBonuses: { woodcuttingSpeed: 0.01 } } }
  };

  // 1. Labyrinth subplan with empty pouch keeps even Guzzling Pouch (consumables are personal in labyrinth).
  const labBase = raw();
  labBase.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/guzzling_pouch::10";
  const labTarget = Core.importSolo(JSON.stringify({
    format: "mwi-vue-solo", version: 2, loadoutTag: "【迷宫】",
    player: { equipment: { weapon: { itemHrid: "/items/bow", enhancementLevel: 12 } }, abilities: [{ abilityHrid: "/abilities/shot" }], food: [], drinks: [], triggerMap: {} }
  }), labBase, 71);
  labTarget.abilityMap = structuredClone(labBase.abilityMap);
  labTarget.abilityCombatTriggersMap = structuredClone(labBase.abilityCombatTriggersMap);
  assert.deepEqual(Core.diff(labBase, Core.snapshot(labTarget), { ignoreHarmlessEmpty: true, itemDetails }), []);

  // 2. Combat empty slot ignores pure-life gear (0 combatStats) while keeping combat charm.
  const combatTgt = raw();
  combatTgt.wearableMap = { "/item_locations/two_hand": "71::/item_locations/inventory::/items/bow::12" };
  const combatCur = structuredClone(combatTgt);
  combatCur.wearableMap["/item_locations/charm"] = "71::/item_locations/inventory::/items/milking_charm::5";
  combatCur.wearableMap["/item_locations/back"] = "71::/item_locations/inventory::/items/skilling_cloak::10";
  assert.deepEqual(Core.diff(combatCur, Core.snapshot(combatTgt), { ignoreHarmlessEmpty: true, itemDetails }), []);
  combatCur.wearableMap["/item_locations/charm"] = "71::/item_locations/inventory::/items/ranged_charm::5";
  assert.deepEqual(Core.diff(combatCur, Core.snapshot(combatTgt), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["charm"]);

  // 3. Life empty slot checks noncombatEnhancementBonuses too.
  const wcTgt = life("/action_types/woodcutting");
  wcTgt.wearableMap = { "/item_locations/woodcutting_tool": "71::/item_locations/inventory::/items/woodcutting_tool::8" };
  const wcCur = structuredClone(wcTgt);
  wcCur.wearableMap["/item_locations/hands"] = "71::/item_locations/inventory::/items/enh_only_gloves::0";
  assert.deepEqual(Core.diff(wcCur, Core.snapshot(wcTgt), { ignoreHarmlessEmpty: true, itemDetails }), []);
  wcCur.wearableMap["/item_locations/hands"] = "71::/item_locations/inventory::/items/enh_only_gloves::5";
  assert.deepEqual(Core.diff(wcCur, Core.snapshot(wcTgt), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["hands"]);

  // 4. Compatible larger/equal pouch covers smaller pouch without downgrading; guzzling vs plain still differs when drinks exist.
  const pouchTgt = structuredClone(combatTgt);
  pouchTgt.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/medium_pouch::0";
  pouchTgt.foodItemHrids = ["/items/yogurt", "", ""];
  pouchTgt.drinkItemHrids = ["/items/coffee", "", ""];
  const pouchCur = structuredClone(pouchTgt);
  pouchCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/large_pouch::0";
  assert.deepEqual(Core.diff(pouchCur, Core.snapshot(pouchTgt), { ignoreHarmlessEmpty: true, itemDetails }), []);
  pouchCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/guzzling_pouch::5";
  assert.deepEqual(Core.diff(pouchCur, Core.snapshot(pouchTgt), { ignoreHarmlessEmpty: true, itemDetails }).map(c => c.slot), ["pouch"]);

  // 5. Highest enhancement mode kept when player's highest owned level of every target item equals target exact level.
  const exactTgt = structuredClone(combatTgt);
  exactTgt.useExactEnhancement = true;
  exactTgt.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/medium_pouch::0";
  const highestCur = structuredClone(exactTgt);
  highestCur.useExactEnhancement = false;
  highestCur.wearableMap["/item_locations/two_hand"] = "71::/item_locations/two_hand::/items/bow::8"; // stale hash suffix under highest mode
  highestCur.wearableMap["/item_locations/pouch"] = "71::/item_locations/pouch::/items/large_pouch::0"; // compatible pouch
  const ownedExact = new Map([
    ["71::/item_locations/two_hand::/items/bow::12", { itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/bow", enhancementLevel: 12, count: 1 }]
  ]);
  assert.deepEqual(Core.diff(highestCur, Core.snapshot(exactTgt), { ignoreHarmlessEmpty: true, itemDetails, characterItemMap: ownedExact }), []);
  // If player owns a higher +15 bow while target specifically asks for +12, do NOT suppress the exact enhancement switch!
  const ownedHigher = new Map([
    ...ownedExact,
    ["71::/item_locations/inventory::/items/bow::15", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/bow", enhancementLevel: 15, count: 1 }]
  ]);
  assert.ok(Core.diff(highestCur, Core.snapshot(exactTgt), { ignoreHarmlessEmpty: true, itemDetails, characterItemMap: ownedHigher }).some(c => c.kind === "setting"));

  // 6. Trigger AND-order and no-value comparator (is_active / is_inactive) value differences are ignored under ignoreHarmlessEmpty.
  const trigTgt = structuredClone(combatTgt);
  const t1 = { dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_hp", comparatorHrid: "/combat_trigger_comparators/less_than_equal", value: 50 };
  const t2 = { dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/frenzy", comparatorHrid: "/combat_trigger_comparators/is_inactive", value: 0 };
  trigTgt.abilityCombatTriggersMap["/abilities/shot"] = [t1, t2];
  const trigCur = structuredClone(trigTgt);
  trigCur.abilityCombatTriggersMap["/abilities/shot"] = [{ ...t2, value: 99 }, t1];
  assert.deepEqual(Core.diff(trigCur, Core.snapshot(trigTgt), { ignoreHarmlessEmpty: true, itemDetails }), []);
  // Raw diff without ignoreHarmlessEmpty remains strict.
  assert.ok(Core.diff(trigCur, Core.snapshot(trigTgt)).some(c => c.kind === "ability_trigger"));

  // 7. Life drinks ignore order; combat normal abilities & consumables ignore empty-slot shifts while keeping trigger diffs on live slots.
  const lifeDrinkTgt = life("/action_types/woodcutting");
  lifeDrinkTgt.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/large_pouch::0";
  lifeDrinkTgt.drinkItemHrids = ["/items/tea_a", "/items/tea_b", ""];
  const lifeDrinkCur = structuredClone(lifeDrinkTgt);
  lifeDrinkCur.drinkItemHrids = ["", "/items/tea_b", "/items/tea_a"];
  assert.deepEqual(Core.diff(lifeDrinkCur, Core.snapshot(lifeDrinkTgt), { ignoreHarmlessEmpty: true, itemDetails }), []);

  const shiftTgt = structuredClone(combatTgt);
  shiftTgt.wearableMap["/item_locations/pouch"] = "71::/item_locations/inventory::/items/large_pouch::0";
  shiftTgt.abilityMap = { 1: "/abilities/shot", 2: "/abilities/heal", 3: "/abilities/fire", 4: "", 5: "" };
  shiftTgt.abilityCombatTriggersMap["/abilities/fire"] = [t1];
  shiftTgt.foodItemHrids = ["/items/yogurt", "", ""];
  const shiftCur = structuredClone(shiftTgt);
  shiftCur.abilityMap = { 1: "/abilities/shot", 2: "", 3: "/abilities/heal", 4: "", 5: "/abilities/fire" };
  shiftCur.abilityCombatTriggersMap["/abilities/fire"] = [];
  shiftCur.foodItemHrids = ["", "/items/yogurt", ""];
  const shiftDiffs = Core.diff(shiftCur, Core.snapshot(shiftTgt), { ignoreHarmlessEmpty: true, itemDetails });
  assert.deepEqual(shiftDiffs.map(c => `${c.kind}:${c.slot}`), ["ability_trigger:5"]);
});

test("planApply orders setting -> pouch -> 2H/off-hand -> gear -> abilities -> consumables -> triggers and blocks missing items cleanly", () => {
  const itemDetails = {
    "/items/bow": { equipmentDetail: { type: "/equipment_types/two_hand", levelRequirements: [{ skillHrid: "/skills/ranged", level: 50 }], combatStats: { rangedDamage: 120 } } },
    "/items/sword": { equipmentDetail: { type: "/equipment_types/main_hand", combatStats: { slashDamage: 90 } } },
    "/items/shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: { armor: 60 } } },
    "/items/hood": { equipmentDetail: { type: "/equipment_types/head", combatStats: { armor: 40 } } },
    "/items/large_pouch": { equipmentDetail: { type: "/equipment_types/pouch", combatStats: { foodSlots: 2, drinkSlots: 2 } } },
    "/items/yogurt": { categoryHrid: "/item_categories/food", consumableDetail: { usableInActionTypeMap: { "/action_types/combat": true } } },
    "/items/cake": { categoryHrid: "/item_categories/food", consumableDetail: { usableInActionTypeMap: { "/action_types/combat": true } } }
  };
  const abilityDetails = {
    "/abilities/shot": { isSpecialAbility: true },
    "/abilities/heal": { isSpecialAbility: false },
    "/abilities/fire": { isSpecialAbility: false }
  };
  const current = {
    id: 12, name: "战斗", actionTypeHrid: "/action_types/combat", useExactEnhancement: false, isDefault: false, suppressValidation: false,
    wearableMap: { "/item_locations/two_hand": "71::/item_locations/two_hand::/items/bow::10" },
    abilityMap: { 1: "/abilities/shot", 2: "/abilities/heal", 3: "", 4: "", 5: "" },
    foodItemHrids: ["/items/yogurt", "", ""],
    drinkItemHrids: ["", "", ""],
    abilityCombatTriggersMap: { "/abilities/heal": [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_hp", comparatorHrid: "/combat_trigger_comparators/less_than_equal", value: 50 }] },
    consumableCombatTriggersMap: {}
  };
  const target = {
    ...structuredClone(current),
    useExactEnhancement: true,
    wearableMap: {
      "/item_locations/main_hand": "71::/item_locations/inventory::/items/sword::10",
      "/item_locations/off_hand": "71::/item_locations/inventory::/items/shield::10",
      "/item_locations/head": "71::/item_locations/inventory::/items/hood::12",
      "/item_locations/pouch": "71::/item_locations/inventory::/items/large_pouch::0"
    },
    abilityMap: { 1: "/abilities/shot", 2: "/abilities/fire", 3: "", 4: "", 5: "" },
    foodItemHrids: ["/items/yogurt", "/items/cake", ""],
    abilityCombatTriggersMap: {
      "/abilities/fire": [{ dependencyHrid: "/combat_trigger_dependencies/self", conditionHrid: "/combat_trigger_conditions/current_hp", comparatorHrid: "/combat_trigger_comparators/less_than_equal", value: 80 }]
    }
  };
  const characterItemMap = new Map([
    ["71::/item_locations/inventory::/items/sword::10", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/sword", enhancementLevel: 10, count: 1 }],
    ["71::/item_locations/inventory::/items/sword::14", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/sword", enhancementLevel: 14, count: 1 }],
    ["71::/item_locations/inventory::/items/shield::10", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/shield", enhancementLevel: 10, count: 1 }],
    ["71::/item_locations/inventory::/items/large_pouch::0", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/large_pouch", enhancementLevel: 0, count: 1 }],
    ["71::/item_locations/inventory::/items/cake::0", { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/cake", enhancementLevel: 0, count: 5 }]
    // Note: /items/hood +12 is intentionally missing!
  ]);
  const characterAbilityMap = new Map([
    ["/abilities/shot", { abilityHrid: "/abilities/shot", level: 10 }],
    ["/abilities/heal", { abilityHrid: "/abilities/heal", level: 10 }],
    ["/abilities/fire", { abilityHrid: "/abilities/fire", level: 10 }]
  ]);
  const characterSkillMap = new Map([
    ["/skills/intelligence", { level: 90 }],
    ["/skills/ranged", { level: 90 }]
  ]);

  const plan = Core.planApply(current, Core.snapshot(target), {
    itemDetails, abilityDetails, characterItemMap, characterAbilityMap, characterSkillMap
  });
  assert.equal(plan.blockedSteps.length, 1);
  assert.equal(plan.blockedSteps[0].key, "equipment:head");
  assert.equal(plan.nextStep.key, "setting:enhancement");
  assert.equal(plan.nextStep.call, "updateLoadout");
  assert.equal(plan.nextStep.payload.useExactEnhancement, true);

  // Verify execution order: setting -> pouch -> main_hand (replaces 2H) -> off_hand -> ability:2 -> food:1 (waiting on pouch) -> ability_trigger:2 (waiting on ability:2).
  const actionableKeys = plan.steps.filter(s => s.status !== "blocked").map(s => `${s.key}:${s.status}`);
  assert.deepEqual(actionableKeys, [
    "setting:enhancement:ready",
    "equipment:pouch:ready",
    "equipment:main_hand:ready",
    "equipment:off_hand:ready",
    "ability:2:ready",
    "food:1:waiting",
    "ability_trigger:2:waiting"
  ]);
  assert.equal(plan.actionableCount, 7);

  // Simulate stepping through all 7 clicks one by one!
  const state = structuredClone(current);
  let clicks = 0;
  while (true) {
    const p = Core.planApply(state, Core.snapshot(target), {
      itemDetails, abilityDetails, characterItemMap, characterAbilityMap, characterSkillMap
    });
    if (!p.nextStep) break;
    clicks++;
    const step = p.nextStep;
    if (step.call === "updateLoadout") {
      state.useExactEnhancement = step.payload.useExactEnhancement;
    } else if (step.payload.slotType === "equipment") {
      if (step.payload.slotKey === "/item_locations/main_hand") delete state.wearableMap["/item_locations/two_hand"];
      state.wearableMap[step.payload.slotKey] = step.payload.itemIdentifier || null;
    } else if (step.payload.slotType === "ability") {
      state.abilityMap[Number(step.payload.slotKey)] = step.payload.itemIdentifier || "";
    } else if (step.payload.slotType === "food") {
      state.foodItemHrids[Number(step.payload.slotKey)] = step.payload.itemIdentifier || "";
    } else if (step.payload.slotType === "ability_trigger") {
      state.abilityCombatTriggersMap[step.payload.slotKey] = step.payload.combatTriggers;
    }
    assert.ok(clicks <= 10, "step loop must converge");
  }
  assert.equal(clicks, 7);
  const finalPlan = Core.planApply(state, Core.snapshot(target), {
    itemDetails, abilityDetails, characterItemMap, characterAbilityMap, characterSkillMap
  });
  assert.equal(finalPlan.actionableCount, 0);
  assert.deepEqual(finalPlan.blockedSteps.map(s => s.key), ["equipment:head"]);
});

const stone = (slotIndex = 1, grade = 2) => ({
  slotIndex, talismanTypeHrid: "/talisman_types/combat",
  modifiers: [{ hrid: "/talisman_modifiers/smite", grade }]
});
const combatPlayer = slottedTalismans => ({
  name: "Demo", equipment: { belt: { itemHrid: "/items/talisman_belt", enhancementLevel: 0 } },
  abilities: [], food: [], drinks: [], triggerMap: {}, slottedTalismans
});
const imported = (slots, current = raw()) => Core.importSolo({
  format: "mwi-vue-solo", version: 2, player: combatPlayer(slots)
}, current, 71);

test("solo and selected group imports retain only portable active talisman targets", () => {
  const current = { ...raw(), talismanIdMap: { 1: 8 } };
  const player = combatPlayer([{ ...stone(2), id: 99, pendingModifiers: stone(1, 5).modifiers }, stone()]);
  const group = { format: "mwi-vue-group", version: 2, players: [combatPlayer([stone(1, 6)]), player] };
  const target = Core.importSolo(JSON.stringify(group), current, 71, "2");
  assert.deepEqual(target.sceneTalismanTargets, [stone(), stone(2)]);
  assert.deepEqual(imported(player.slottedTalismans, current), target);
  assert.deepEqual(current.talismanIdMap, { 1: 8 });
  assert.equal(target.talismanIdMap, undefined);
  const saved = Core.validateSnapshot(JSON.parse(JSON.stringify(Core.snapshot(target))));
  const characterSkillMap = new Map(["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]
    .map(skill => [`/skills/${skill}`, { level: 80 }]));
  const exported = Core.exportSimulator(saved.raw, "Demo", "vue", { characterSkillMap });
  assert.deepEqual(JSON.parse(exported.text).player.slottedTalismans, [stone(), stone(2)]);
});

test("missing or empty simulator targets never request a clear, malformed targets cannot be saved", () => {
  const current = { ...raw(), talismanIdMap: { 1: 9 } };
  for (const slots of [undefined, null, []]) {
    const target = imported(slots, current);
    assert.equal(target.sceneTalismanTargets, undefined);
    assert.deepEqual(target.talismanIdMap, current.talismanIdMap);
  }
  for (const bad of [{}, [null], [stone(), stone()], [stone(0)], [stone(7)], [stone(1, 0)], [stone(1, 7)],
    [{ ...stone(), modifiers: [] }], [{ ...stone(), modifiers: [{ hrid: "/items/coin", grade: 2 }] }],
    [{ ...stone(), talismanTypeHrid: "bad" }]]) {
    assert.throws(() => imported(bad), /符石/);
    assert.throws(() => Core.validateSnapshot({ schemaVersion: 1, raw: { ...current, sceneTalismanTargets: bad } }), /符石/);
  }
});

test("talisman differences use the assigned native slot and active rolls, never an automatic action", () => {
  const targetStone = stone();
  targetStone.modifiers.push({ hrid: "/talisman_modifiers/echo", grade: 3 });
  const target = Core.snapshot(imported([targetStone]));
  const current = imported([]);
  current.talismanIdMap = { 1: 8 };
  const matching = { ...targetStone, id: 9, slotIndex: 0, modifiers: [...targetStone.modifiers].reverse() };
  const other = { ...stone(1, 5), id: 8, pendingModifiers: matching.modifiers };
  const characterTalismanMap = new Map([[8, other], [9, matching]]);
  const options = { characterTalismanMap };
  const plan = Core.planApply(current, target, options);
  assert.deepEqual(plan.changes.map(x => [x.kind, x.slot]), [["talisman", 1]]);
  assert.equal(plan.actionableCount, 0);
  assert.equal(plan.nextStep, null);
  assert.equal(plan.blockedSteps.length, 1);
  assert.equal(plan.blockedSteps[0].payload, undefined);
  assert.match(plan.blockedSteps[0].blockedReason, /手动/);
  assert.equal(Core.diff(current, target).length, 1);
  current.talismanIdMap = { 1: 9, 2: 8 };
  assert.deepEqual(Core.diff(current, target, options), []);
  assert.deepEqual(Core.planApply(current, target, options).changes, []);
  matching.modifiers[0].grade++;
  assert.equal(Core.diff(current, target, options).length, 1);
  matching.modifiers[0].grade--;
  matching.talismanTypeHrid = "/talisman_types/skilling";
  assert.equal(Core.diff(current, target, options).length, 1);
});

test("ambiguous or missing stones stay manual, including on a native Map-backed loadout", () => {
  const target = Core.snapshot(imported([{ ...stone(), id: 999 }]));
  const current = { ...imported([]), talismanIdMap: new Map([[1, 7]]) };
  const options = { characterTalismanMap: { 21: stone(), 22: stone() } };
  const pending = Core.planApply(current, target, options);
  assert.equal(pending.changes[0].from.unavailable, true);
  assert.match(pending.blockedSteps[0].blockedReason, /2 颗匹配/);
  assert.equal(pending.nextStep, null);
  current.talismanIdMap.set(1, 22);
  assert.deepEqual(Core.diff(current, target, options), []);
  assert.match(Core.planApply(current, target).blockedSteps[0].blockedReason, /未读取/);
  current.talismanIdMap.clear();
  assert.equal(Core.diff(current, target, options)[0].from, null);
});

test("a manual talisman difference leaves every existing equipment and trigger step intact", () => {
  const current = raw();
  const plain = Core.planApply(current, Core.snapshot(imported([])));
  const mixed = Core.planApply(current, Core.snapshot(imported([stone()])));
  assert.ok(plain.actionableCount > 0);
  assert.deepEqual(mixed.steps.filter(step => step.kind !== "talisman"), plain.steps);
  assert.deepEqual(mixed.nextStep, plain.nextStep);
  assert.equal(mixed.actionableCount, plain.actionableCount);
});

test("belt equipment slot supports diffing, modern/legacy import-export, and planApply", () => {
  assert.equal(Core.EQUIPMENT.belt, "腰带");
  const current = raw();
  const target = raw();
  const beltLoc = "/item_locations/belt";
  const beltHash = "71::/item_locations/inventory::/items/celestial_belt::10";
  target.wearableMap[beltLoc] = beltHash;

  const changes = Core.diff(current, Core.snapshot(target));
  const beltChange = changes.find(c => c.kind === "equipment" && c.slot === "belt");
  assert.ok(beltChange, "belt diff entry expected");
  assert.equal(beltChange.label, "腰带");
  assert.equal(beltChange.from, null);
  assert.deepEqual(beltChange.to, { itemHrid: "/items/celestial_belt", enhancementLevel: 10 });

  const soloImport = Core.importSolo(JSON.stringify({
    format: "mwi-vue-solo",
    version: 2,
    player: {
      equipment: { belt: { itemHrid: "/items/celestial_belt", enhancementLevel: 8 } },
      abilities: [],
      food: [],
      drinks: [],
      triggerMap: {}
    }
  }), current, 71);
  assert.equal(soloImport.wearableMap[beltLoc], "71::/item_locations/inventory::/items/celestial_belt::8");

  const legacyAllSlots = Object.keys(Core.EQUIPMENT).map(slot => ({
    itemLocationHrid: `/item_locations/${slot}`,
    itemHrid: slot === "belt" ? "/items/celestial_belt" : "/items/bow",
    enhancementLevel: 5
  }));
  const parsedLegacy = Core.parseImportData({
    player: { equipment: legacyAllSlots },
    food: { "/action_types/combat": [] },
    drinks: { "/action_types/combat": [] },
    abilities: [null, null, null, null, null],
    triggerMap: {}
  });
  assert.equal(parsedLegacy[0].player.equipment.belt.itemHrid, "/items/celestial_belt");

  const skillMap = new Map(
    ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"].map(s => [`/skills/${s}`, { level: 90, experience: 0 }])
  );
  const exported = JSON.parse(Core.exportSimulator(target, "带腰带配装", "vue", { characterSkillMap: skillMap }).text);
  assert.deepEqual(exported.player.equipment.belt, { itemHrid: "/items/celestial_belt", enhancementLevel: 10 });

  const plan = Core.planApply(current, Core.snapshot(target), {
    itemDetails: { "/items/celestial_belt": { equipmentDetail: { type: "/equipment_types/belt" } } },
    characterItemMap: new Map([
      [beltHash, { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/celestial_belt", enhancementLevel: 10, count: 1 }]
    ])
  });
  const beltStep = plan.steps.find(step => step.key === "equipment:belt");
  assert.ok(beltStep, "belt plan step expected");
  assert.equal(beltStep.status, "ready");
  assert.equal(beltStep.payload.slotKey, beltLoc);
  assert.equal(beltStep.payload.itemIdentifier, beltHash);
});
