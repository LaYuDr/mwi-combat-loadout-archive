"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm"), { randomUUID } = require("node:crypto");
const Core = require("../scene_core.js");

function makeNative(id, name, weapon = "/items/bow", enh = 10) {
  return {
    id,
    name,
    actionTypeHrid: "/action_types/combat",
    useExactEnhancement: true,
    wearableMap: {
      "/item_locations/main_hand": `71::/item_locations/inventory::${weapon}::${enh}`,
      "/item_locations/trinket": "71::/item_locations/inventory::/items/task_badge::4",
      "/item_locations/charm": "71::/item_locations/inventory::/items/expert_ranged_charm::5",
      "/item_locations/back": "71::/item_locations/inventory::/items/cape::3"
    },
    abilityMap: { 1: "/abilities/shot", 2: null, 3: null, 4: null, 5: null },
    foodItemHrids: ["/items/yogurt", "", ""],
    drinkItemHrids: ["/items/coffee", "", ""],
    abilityCombatTriggersMap: { "/abilities/shot": [] },
    consumableCombatTriggersMap: { "/items/yogurt": [] }
  };
}

function makeSoloPayload(weapon = "/items/celestial_bow", enh = 14, monsterHrid = "/monsters/cyclops", loadoutName = "迷宫·独眼巨人") {
  return {
    version: 2,
    format: "mwi-vue-solo",
    loadoutTag: "【迷宫】",
    loadoutName,
    player: {
      equipment: { weapon: { itemHrid: weapon, enhancementLevel: enh } },
      abilities: [{ abilityHrid: "/abilities/shot", level: 50 }],
      food: ["", "", ""],
      drinks: ["", "", ""],
      triggerMap: { "/abilities/shot": [] }
    },
    simulationSettings: { mode: "labyrinth", labyrinthHrid: monsterHrid, roomLevel: 140 }
  };
}

function createHarness() {
  const records = new Map();
  let currentChar = 71;
  const indexedDB = {
    open() {
      const req = {
        result: {
          transaction(_name, mode) {
            const staged = new Map(records);
            let aborted = false;
            const finish = get => queueMicrotask(() => {
              get.onsuccess();
              if (!aborted) {
                if (mode === "readwrite") {
                  records.clear();
                  for (const [k, v] of staged) records.set(k, v);
                }
                tx.oncomplete();
              }
            });
            const tx = {
              abort() { aborted = true; tx.onabort(); },
              objectStore: () => ({
                getAll: () => {
                  const get = { result: [...staged.values()] };
                  finish(get);
                  return get;
                },
                index: () => ({
                  getAll: scope => {
                    const get = { result: [...staged.values()].filter(row => row.scope === scope) };
                    finish(get);
                    return get;
                  }
                }),
                add: row => { if (staged.has(row.id)) throw Error("duplicate"); staged.set(row.id, row); },
                put: row => staged.set(row.id, row)
              })
            };
            return tx;
          }
        }
      };
      queueMicrotask(() => req.onsuccess());
      return req;
    }
  };
  const app = { Core, Adapter: { characterContext: () => ({ character: currentChar }) } };
  const ctx = {
    MWILoadoutScenes: app,
    indexedDB,
    location: { origin: "https://milkywayidle.com" },
    crypto: { randomUUID }
  };
  vm.runInNewContext(fs.readFileSync(require.resolve("../scene_store.js"), "utf8"), ctx);
  vm.runInNewContext(fs.readFileSync(require.resolve("../labyrinth_batch.js"), "utf8"), ctx);
  return { app, records, switchChar: id => { currentChar = id; } };
}

test("parseBundle accepts mwi-labyrinth-subplans v1 and single labyrinth mwi-vue-solo v2 while rejecting other formats", () => {
  const { app } = createHarness();
  const Batch = app.LabyrinthBatch;

  const bundleText = JSON.stringify({
    format: "mwi-labyrinth-subplans",
    version: 1,
    entries: [{
      name: "迷宫·独眼巨人/巨螳螂",
      monsters: ["/monsters/cyclops", "/monsters/giant_mantis"],
      monsterNames: ["独眼巨人", "巨螳螂"],
      sourceLoadoutIds: [11],
      payload: makeSoloPayload("/items/celestial_bow", 14, "/monsters/cyclops", "迷宫·独眼巨人/巨螳螂")
    }]
  });
  const parsed = Batch.parseBundle(bundleText);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, "迷宫·独眼巨人/巨螳螂");
  assert.deepEqual([...parsed[0].monsters], ["/monsters/cyclops", "/monsters/giant_mantis"]);

  const soloParsed = Batch.parseBundle(JSON.stringify(makeSoloPayload()));
  assert.equal(soloParsed.length, 1);
  assert.equal(soloParsed[0].name, "迷宫·独眼巨人");
  assert.deepEqual([...soloParsed[0].monsters], ["/monsters/cyclops"]);

  assert.throws(() => Batch.parseBundle(JSON.stringify({ format: "mwi-virtual-loadouts-backup", version: 1, entries: [] })), /虚拟配装/);
  assert.throws(() => Batch.parseBundle(JSON.stringify({ format: "mwi-layu-loadout-scenes", schemaVersion: 1, scenes: [] })), /子方案备份/);
});

test("planMatches expands multi-monster scheme across native bindings, strictly replaces exact-name subplans, and preserves labyrinth personal slots", async () => {
  const { app } = createHarness();
  const { Store, LabyrinthBatch: Batch } = app;
  const owner = "https://milkywayidle.com|71";
  const loA = makeNative(11, "迷宫近战");
  const loB = makeNative(12, "迷宫远程");
  const loC = makeNative(13, "日常刷怪");
  const combatLoadouts = [loA, loB, loC];
  const combatLoadoutById = new Map(combatLoadouts.map(lo => [lo.id, lo]));

  // Pre-seed loA with an exact-name subplan and a differently-named labyrinth subplan.
  const oldSameNameRaw = Core.importSolo(JSON.stringify(makeSoloPayload("/items/old_bow", 8)), loA, 71);
  await Store.create({ owner, scope: `${owner}|11`, raw: oldSameNameRaw }, "迷宫·独眼巨人/巨螳螂");
  await Store.create({ owner, scope: `${owner}|11`, raw: loA }, "迷宫旧方案");
  // Pre-seed loB with an already-identical subplan so it stays unchecked.
  const identicalRaw = Core.importSolo(JSON.stringify(makeSoloPayload("/items/celestial_bow", 14)), loB, 71);
  await Store.create({ owner, scope: `${owner}|12`, raw: identicalRaw }, "迷宫·独眼巨人/巨螳螂");

  const entries = Batch.parseBundle(JSON.stringify({
    format: "mwi-labyrinth-subplans",
    version: 1,
    entries: [
      {
        name: "迷宫·独眼巨人/巨螳螂",
        monsters: ["/monsters/cyclops", "/monsters/giant_mantis"],
        monsterNames: ["独眼巨人", "巨螳螂"],
        payload: makeSoloPayload("/items/celestial_bow", 14, "/monsters/cyclops", "迷宫·独眼巨人/巨螳螂")
      },
      {
        name: "迷宫·海妖",
        monsters: ["/monsters/siren"],
        monsterNames: ["海妖"],
        sourceLoadoutIds: [13],
        payload: makeSoloPayload("/items/arcane_staff", 12, "/monsters/siren", "迷宫·海妖")
      }
    ]
  }));

  const scenesByParent = await Store.listByOwner(owner);
  const items = Batch.planMatches({
    entries,
    characterId: 71,
    combatLoadouts,
    bindings: { "/monsters/cyclops": 11, "/monsters/giant_mantis": 12 },
    scenesByParent
  });

  // Entry 1 expands to loA (replace) and loB (unchanged); Entry 2 falls back to sourceLoadoutId 13 (create).
  assert.equal(items.length, 3);
  assert.equal(items[0].targetLoadoutId, 11);
  assert.equal(items[0].status, "replace");
  assert.equal(items[0].checked, true);
  assert.equal(items[1].targetLoadoutId, 12);
  assert.equal(items[1].status, "unchanged");
  assert.equal(items[1].checked, false);
  assert.equal(items[2].targetLoadoutId, 13);
  assert.equal(items[2].status, "create");
  assert.equal(items[2].checked, true);

  const result = await Batch.applyPlan({ owner, characterId: 71, items, combatLoadoutById });
  assert.equal(result.replaced, 1);
  assert.equal(result.created, 1);
  assert.equal(result.skipped, 0);

  const afterA = await Store.list(`${owner}|11`);
  const replacedRow = afterA.find(r => r.name === "迷宫·独眼巨人/巨螳螂");
  const untouchedRow = afterA.find(r => r.name === "迷宫旧方案");
  assert.ok(replacedRow && untouchedRow, "only exact-name subplan replaced, differently named subplan untouched");
  assert.equal(replacedRow.snapshot.raw.wearableMap["/item_locations/main_hand"], "71::/item_locations/inventory::/items/celestial_bow::14");
  assert.equal(replacedRow.snapshot.raw.wearableMap["/item_locations/trinket"], loA.wearableMap["/item_locations/trinket"]);
  assert.equal(replacedRow.snapshot.raw.wearableMap["/item_locations/charm"], loA.wearableMap["/item_locations/charm"]);
  assert.equal(replacedRow.snapshot.raw.wearableMap["/item_locations/back"], loA.wearableMap["/item_locations/back"]);
  assert.deepEqual(replacedRow.snapshot.raw.foodItemHrids, loA.foodItemHrids);

  const afterC = await Store.list(`${owner}|13`);
  assert.equal(afterC.length, 1);
  assert.equal(afterC[0].name, "迷宫·海妖");
  assert.equal(afterC[0].snapshot.raw.loadoutTag, "【迷宫】");
});

test("scene_store upgrades v1 to v2 with owner index and queries by owner index", async () => {
  const indexes = new Set(["scope"]);
  const queriedIndexes = [];
  const rows = [
    { id: "1", owner: "https://milkywayidle.com|71", scope: "https://milkywayidle.com|71|11", parentId: 11, name: "甲", removedAt: null },
    { id: "2", owner: "https://milkywayidle.com|72", scope: "https://milkywayidle.com|72|11", parentId: 11, name: "乙", removedAt: null }
  ];
  let openedVersion = 0;
  const storeApi = {
    indexNames: { contains: name => indexes.has(name) },
    createIndex: name => indexes.add(name),
    index: name => ({
      getAll: key => {
        queriedIndexes.push([name, key]);
        const req = { result: rows.filter(r => r[name] === key) };
        queueMicrotask(() => { req.onsuccess(); tx.oncomplete(); });
        return req;
      }
    })
  };
  let tx;
  const db = {
    objectStoreNames: { contains: name => name === "scenes" },
    transaction: () => { tx = { oncomplete() {}, objectStore: () => storeApi }; return tx; }
  };
  const indexedDB = {
    open(_name, version) {
      openedVersion = version;
      const req = { result: db, transaction: { objectStore: () => storeApi } };
      queueMicrotask(() => { req.onupgradeneeded(); req.onsuccess(); });
      return req;
    }
  };
  const ctx = { MWILoadoutScenes: { Core }, indexedDB, location: { origin: "https://milkywayidle.com" }, crypto: { randomUUID } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../scene_store.js"), "utf8"), ctx);
  const counts = await ctx.MWILoadoutScenes.Store.counts("https://milkywayidle.com|71");
  assert.equal(openedVersion, 2);
  assert.equal(indexes.has("owner"), true);
  assert.deepEqual(queriedIndexes, [["owner", "https://milkywayidle.com|71"]]);
  assert.equal(counts.get(11), 1);
  assert.equal(counts.size, 1);
});
