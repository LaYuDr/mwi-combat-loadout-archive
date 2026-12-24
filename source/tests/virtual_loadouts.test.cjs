"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm"), { randomUUID } = require("node:crypto");
const Core = require("../scene_core.js");
function harness() {
  const records = new Map(), adopted = [];
  let current = 71;
  // Model transaction commit/abort and owner index to exercise local cache persistence.
  const indexedDB = { open() {
    const req = { result: { transaction() {
      const staged = new Map(records);
      let aborted = false;
      const tx = { abort() { aborted = true; tx.onabort(); }, objectStore: () => ({
        index: () => ({ getAll: owner => {
          const get = { result: [...staged.values()].filter(row => row.owner === owner) };
          queueMicrotask(() => {
            get.onsuccess();
            if (!aborted) { records.clear(); for (const [k,v] of staged) records.set(k,v); tx.oncomplete(); }
          });
          return get;
        } }),
        add: row => { if (staged.has(row.key)) throw Error("duplicate"); staged.set(row.key, row); },
        put: row => staged.set(row.key, row), delete: key => staged.delete(key)
      }) };
      return tx;
    } } };
    queueMicrotask(() => req.onsuccess()); return req;
  } };
  const app = { Core, Adapter: { characterContext: () => ({ character: current }) },
    Store: { create: async (ctx, title) => { adopted.push({ ctx, title }); return {}; } } };
  const ctx = { MWILoadoutScenes: app, indexedDB, location: { origin: "https://milkywayidle.com" },
    crypto: { randomUUID } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../virtual_loadouts.js"), "utf8"), ctx);
  return { app, adopted, switch: value => { current = value; } };
}
const snapshot = Core.snapshot({id:12,name:"分享配装",actionTypeHrid:"",wearableMap:{},useExactEnhancement:true});
const scene = { id:randomUUID(), revision:randomUUID(), parentId:12, name:"采集",
  createdAt:1, updatedAt:1, removedAt:null, snapshot };
test("local virtual copies retain data and adoption rebinds parent ID without altering source", async () => {
  const h = harness(), V = h.app.Virtual;
  const row = await V.save(71,"本地方案",snapshot);
  assert.equal(row.board,null); assert.equal((await V.list(71)).length,1);
  await V.adopt(71,scene,{...snapshot.raw,id:55},"我的方案");
  assert.equal(h.adopted[0].ctx.raw.id,55); assert.equal(scene.snapshot.raw.id,12);
  assert.equal(h.adopted[0].ctx.scope,"https://milkywayidle.com|71|55");
  await assert.rejects(V.adopt(71,scene,{...snapshot.raw,actionTypeHrid:"/action_types/combat"},"无效"),/同类型/);
  h.switch(72); await assert.rejects(V.adopt(71,scene,snapshot.raw,"无效"),/角色/);
});
test("virtual removal can be restored and backup export/import deduplicates local copies and subscriptions", async () => {
  const h = harness(), V = h.app.Virtual;
  await V.importBackup(71, JSON.stringify({
    format: "mwi-virtual-loadouts-backup", version: 1, entries: [{ board: "72loadout12", scenes: [scene] }]
  }));
  const [sub] = await V.list(71);
  assert.equal(sub.scenes[0].name, scene.name);
  assert.equal(V.subscribe, undefined);
  assert.equal(V.refresh, undefined);
  const local = await V.save(71, "本地副本", snapshot);
  const removed = await V.remove(71, local);
  assert.equal(removed.key, local.key);
  assert.equal((await V.list(71)).length, 1);
  await V.restore(71, removed);
  assert.equal((await V.list(71)).length, 2);
  const backup = V.exportBackup(await V.list(71));
  assert.deepEqual({ ...await V.importBackup(71, backup) }, { added: 0, skipped: 2 });
  await V.remove(71, sub);
  await V.remove(71, local);
  assert.equal((await V.list(71)).length, 0);
  assert.deepEqual({ ...await V.importBackup(71, backup) }, { added: 2, skipped: 0 });
  const restored = await V.list(71);
  assert.equal(restored.length, 2);
  assert.ok(restored.some(r => r.board === "72loadout12"));
  assert.ok(restored.some(r => !r.board && r.scenes[0].name === "本地副本"));
  await assert.rejects(V.importBackup(71, JSON.stringify({ format: "unknown" })), /格式无法识别/);
});

test("virtual share and backup import fall back to loadoutName and snapshot.raw.name while preserving 1-60 char validation", async () => {
  const h = harness(), V = h.app.Virtual;
  const editorCtx = { MWILoadoutScenes: { Core } };
  vm.runInNewContext(fs.readFileSync(require.resolve("../virtual_editor.js"), "utf8"), editorCtx);
  const Draft = editorCtx.MWILoadoutScenes.VirtualDraft;

  const fromLoadoutName = Draft.parse(JSON.stringify({
    format: "mwi-virtual-loadout", version: 1, loadoutName: "P1 魔法·牛", snapshot
  }));
  assert.equal(fromLoadoutName.name, "P1 魔法·牛");
  assert.equal(fromLoadoutName.snapshot.raw.name, "P1 魔法·牛");

  const fromSnapshotName = Draft.parse(JSON.stringify({
    format: "mwi-virtual-loadout", version: 1, name: "   ", snapshot
  }));
  assert.equal(fromSnapshotName.name, "分享配装");
  assert.equal(fromSnapshotName.snapshot.raw.name, "分享配装");

  assert.throws(() => Draft.parse(JSON.stringify({
    format: "mwi-virtual-loadout", version: 1, name: "超".repeat(61), snapshot
  })), /1–60/);
  assert.throws(() => Draft.parse(JSON.stringify({
    format: "mwi-virtual-loadout", version: 1, snapshot: Core.snapshot({ ...snapshot.raw, name: "" })
  })), /1–60/);

  const backupFallback = JSON.stringify({
    format: "mwi-virtual-loadouts-backup", version: 1,
    entries: [
      { board: null, loadoutName: "批量回退一", snapshot },
      { board: null, name: "", snapshot: Core.snapshot({ ...snapshot.raw, name: "批量回退二" }) }
    ]
  });
  assert.deepEqual({ ...await V.importBackup(71, backupFallback) }, { added: 2, skipped: 0 });
  const rows = await V.list(71);
  assert.deepEqual(rows.map(row => row.scenes[0].name).sort(), ["批量回退一", "批量回退二"]);

  await assert.rejects(V.importBackup(71, JSON.stringify({
    format: "mwi-virtual-loadouts-backup", version: 1,
    entries: [{ board: null, loadoutName: "长".repeat(61), snapshot }]
  })), /1–60/);
});

test("tagged virtual shares and batch entries preserve the destination slots on replacement and adoption", async () => {
  const { app, adopted } = harness(), V = app.Virtual;
  vm.runInNewContext(fs.readFileSync(require.resolve("../virtual_editor.js"), "utf8"), { MWILoadoutScenes: app });
  const draft = app.VirtualDraft, title = "自选名", badge = "/item_locations/trinket";
  const local = draft.empty();
  const back = "/item_locations/back";
  local.raw.wearableMap[back] = "0::/item_locations/back::/items/cape::3";
  const charm = "/item_locations/charm";
  local.raw.wearableMap[charm] = "0::/item_locations/charm::/items/expert_ranged_charm::4";
  local.raw.wearableMap[badge] = "0::/item_locations/trinket::/items/task_badge::3";
  local.raw.foodItemHrids[0] = "/items/yogurt"; local.raw.drinkItemHrids[0] = "/items/coffee";
  const tagged = draft.empty(); tagged.raw.loadoutTag = "【迷宫】";
  tagged.raw.abilityMap = { 1: "/abilities/shot" };
  const imported = draft.parse(draft.share({ name: title, snapshot: tagged }));
  assert.equal(imported.snapshot.raw.loadoutTag, tagged.raw.loadoutTag);
  const assertSlots = (actual, expected) => {
    assert.deepEqual(actual.foodItemHrids, expected.foodItemHrids);
    assert.deepEqual(actual.drinkItemHrids, expected.drinkItemHrids);
    assert.equal(actual.wearableMap[back], expected.wearableMap[back]);
    assert.equal(actual.wearableMap[charm], expected.wearableMap[charm]);
    assert.equal(actual.wearableMap[badge], expected.wearableMap[badge]);
  };
  const original = await V.save(71, title, local);
  const saved = await V.save(71, title, imported.snapshot, original, { fromShare: true });
  assertSlots(saved.scenes[0].snapshot.raw, local.raw);
  tagged.raw.abilityMap[1] = "/abilities/heal";
  const text = V.exportBackup([{ scenes: [{ name: title, snapshot: tagged }] }]);
  const result = await V.importBackup(71, text, [saved]);
  assert.equal(result.overwritten, 1);
  assert.equal((await V.importBackup(71, text)).skipped, 1);
  const [entry] = await V.list(71);
  assertSlots(entry.scenes[0].snapshot.raw, local.raw);
  const native = structuredClone(local.raw);
  native.foodItemHrids = []; native.drinkItemHrids = ["/items/tea"]; native.wearableMap[badge] = null;
  delete native.wearableMap[charm];
  native.wearableMap[back] = "71::/item_locations/back::/items/other_cape::7";
  const shared = draft.parse(draft.share(entry.scenes[0]));
  await V.adopt(71, shared, native, "再次改名");
  assertSlots(adopted[0].ctx.raw, native);
  assert.equal(adopted[0].ctx.raw.loadoutTag, "【迷宫】");
  assert.equal(adopted[0].ctx.raw.abilityMap[1], "/abilities/heal");
});

test("virtual editor draft supports equipping, validating, and sharing belt slot items", () => {
  const { app } = harness();
  app.Adapter = { describe: (_ctx, _change, id) => id };
  vm.runInNewContext(fs.readFileSync(require.resolve("../virtual_editor.js"), "utf8"), { MWILoadoutScenes: app });
  const Draft = app.VirtualDraft;
  const catalog = {
    maxLevel: 20,
    items: {
      "/items/celestial_belt": {
        equipmentDetail: { type: "/equipment_types/belt" },
        enhancementCosts: [{ itemHrid: "/items/coin", count: 1 }]
      },
      "/items/hood": {
        equipmentDetail: { type: "/equipment_types/head" },
        enhancementCosts: [{ itemHrid: "/items/coin", count: 1 }]
      }
    },
    abilities: {}
  };
  const snap = Draft.empty();
  Draft.equip(snap.raw, "belt", "/items/celestial_belt", 9, catalog);
  assert.equal(snap.raw.wearableMap["/item_locations/belt"], "0::/item_locations/belt::/items/celestial_belt::9");
  assert.throws(() => Draft.equip(snap.raw, "belt", "/items/hood", 5, catalog), /不适合当前槽位/);

  const roundtrip = Draft.parse(Draft.share({ name: "腰带虚拟配装", snapshot: snap }));
  assert.equal(roundtrip.snapshot.raw.wearableMap["/item_locations/belt"], "0::/item_locations/belt::/items/celestial_belt::9");

  const rendered = [];
  const React = {
    Component: class { constructor(props) { this.props = props; } setState() {} },
    createElement: (type, props, ...children) => {
      const node = { type, props, children };
      if (props?.["aria-label"]?.startsWith("腰带：")) rendered.push(node);
      return node;
    }
  };
  const Editor = app.makeVirtualEditor(React);
  const editor = new Editor({ scene: { name: "腰带虚拟配装", snapshot: roundtrip.snapshot }, catalog, nativeProps: {} });
  editor.render();
  assert.equal(rendered.length, 1);
  assert.deepEqual({ ...rendered[0].props.style }, { gridRow: 4, gridColumn: 3 });
});
