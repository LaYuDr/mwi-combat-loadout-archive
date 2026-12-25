"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../overview.js"), "utf8");

const collapseKey = owner => `mwi-layu:loadout-overview:collapsed:v1:${owner}`;

function harness(storage = new Map()) {
  const requests = [], views = [], optionChanges = [];
  const createElement = (type, props, ...children) => ({ type, key: props?.key, props: { ...props, children } });
  const React = {
    createElement,
    cloneElement: (node, props, ...children) => ({ ...node, props: { ...node.props, ...props, children } }),
    Children: { toArray: value => [value].flat(Infinity).filter(entry => entry != null && typeof entry !== "boolean") },
    Component: class {
      constructor(props) { this.props = props; }
      forceUpdate() { this.output = this.render(); }
      setState(patch) { Object.assign(this.state, patch); }
    }
  };
  const native = (part, properties, ...children) => createElement("div", { ...properties, className: `LoadoutsPanel_${part}__test` }, ...children);
  class NativePanel extends React.Component {
    constructor(props) {
      super(props);
      this.state = { selectedCharacterLoadoutId: null };
      this.save = slotType => this.props.updateLoadoutSlotHandler({ id: this.state.selectedCharacterLoadoutId, slotType });
      this.isDefaultChanged = event => this.saveOption("isDefault", event.target.checked);
      this.suppressValidationChanged = event => this.saveOption("suppressValidation", event.target.checked);
      this.useExactEnhancementChanged = event => this.saveOption("useExactEnhancement", !event.target.checked);
    }
    saveOption(key, checked) {
      const row = this.props.characterLoadoutDict[this.state.selectedCharacterLoadoutId];
      this.props.updateLoadoutHandler({ ...row, [key]: checked });
    }
    renderMainView() {
      return native("mainView", {}, native("newLoadoutInputs"), native("characterLoadouts", {},
        ...Object.values(this.props.characterLoadoutDict).map(row => native("characterLoadout", {
          "data-loadout-id": row.id, onClick: () => views.push(row.id)
        }, "handle", "icon", row.name))));
    }
    renderLoadout() {
      const slot = native("gearSlot", { style: { gridRowStart: 7 } }, createElement("button", { currentItem: { itemHrid: "/items/hatchet" } }));
      // The native equipment cell receives one child, not a children array.
      slot.props.children = slot.props.children[0];
      const row = this.props.characterLoadoutDict[this.state.selectedCharacterLoadoutId];
      const checkbox = (label, checked, onChange) => native("metadata", {}, createElement("input", { label, checked, onChange }));
      return native("selectedLoadout", {}, native("details", {},
        checkbox("设为默认配装", row.isDefault, this.isDefaultChanged),
        checkbox("缺失物品时不要提醒", row.suppressValidation, this.suppressValidationChanged),
        checkbox("使用最高强化等级", !row.useExactEnhancement, this.useExactEnhancementChanged),
        native("setup", {}, native("buttonsContainer"), native("equipment", {}, native("playerModel", {}, slot)), native("abilities"), native("consumables"))));
    }
    render() { return native("loadoutsPanel", {}, this.state.selectedCharacterLoadoutId === null ? this.renderMainView() : this.renderLoadout()); }
  }
  const controller = new NativePanel({ characterInfo: { characterID: 71 }, characterLoadoutDict: {
    12: { id: 12, name: "甲", isDefault: true, suppressValidation: false, useExactEnhancement: false },
    13: { id: 13, name: "乙", isDefault: false, suppressValidation: false, useExactEnhancement: true }
  }, updateLoadoutSlotHandler: change => requests.push(change), updateLoadoutHandler: change => {
    optionChanges.push(change);
    controller.props.characterLoadoutDict[change.id] = change;
  } });
  const panel = { querySelector: selector => selector === "[data-mwi-overview-status]" ? null : ({}), contains: node => node.isConnected };
  const webpack = { c: { 0: { exports: React }, 1: { exports: {
    compressToUTF16() {}, decompressFromUTF16: () => JSON.stringify({ itemDetailMap: { "/items/hatchet": {
      equipmentDetail: { levelRequirements: [{ level: 60 }, { level: 1250 }] }
    } } })
  } } }, m: {} };
  const chunks = [];
  chunks.push = probe => {
    const id = probe[2][0][0];
    webpack.m[id] = probe[1][id];
    webpack.c[id] = {};
    webpack.m[id](webpack.c[id], {}, webpack);
    return Array.prototype.push.call(chunks, probe);
  };
  const app = { Adapter: { visibleLoadoutPanel: () => panel, loadoutController: () => controller } };
  vm.runInNewContext(source, { MWILoadoutScenes: app, webpackJsonprpg_web: chunks,
    localStorage: {
      getItem: key => key === "initClientData" ? "compressed native cache" : storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    } });
  const find = (node, predicate) => {
    if (predicate(node)) return node;
    for (const entry of React.Children.toArray(node?.props?.children)) {
      const match = find(entry, predicate);
      if (match) return match;
    }
  };
  const grid = () => find(controller.output, node => Object.hasOwn(node?.props || {}, "data-mwi-loadout-overview"));
  function mountCard(node) {
    const card = new node.type(node.props);
    const element = { isConnected: true, getClientRects: () => [{}] };
    card.rememberCard(element);
    const nativeSlots = React.Children.toArray(card.render().props.children)[1];
    return { card, element, slots: typeof nativeSlots.type === "function" ? new nativeSlots.type(nativeSlots.props) : null };
  }
  app.Overview.sync();
  return { app, controller, requests, views, optionChanges, find, grid, mountCard, chunks, webpack };
}

test("the overview reuses one native editor per loadout and renders its cache badges without issuing updates", () => {
  const h = harness(), cards = h.grid().props.children.flat();
  assert.deepEqual(Array.from(cards, card => card.key), ["71:12", "71:13"]);
  const first = h.mountCard(cards[0]), second = h.mountCard(cards[1]);
  assert.equal(first.slots.state.selectedCharacterLoadoutId, 12);
  assert.equal(second.slots.state.selectedCharacterLoadoutId, 13);
  assert.equal(h.controller.state.selectedCharacterLoadoutId, null);
  const firstSlots = first.slots.render();
  assert.equal(h.find(firstSlots, node => node?.props?.className === "mwi-overview-requirement").props.title, "装备需求等级 1250");
  const btnAnchor = h.find(firstSlots, node => node?.props?.className?.includes("buttonsContainer"));
  assert.ok(btnAnchor, "empty hidden buttonsContainer anchor prevents third-party duplicate injection");
  assert.equal(btnAnchor.props.hidden, true);
  assert.equal([btnAnchor.props.children].flat(Infinity).filter(Boolean).length, 0);
  assert.equal(h.find(btnAnchor, node => node?.type === "button"), undefined);
  const overviewCss = fs.readFileSync(require.resolve("../overview.css"), "utf8");
  assert.match(overviewCss, /\[data-mwi-loadout-overview\]\s+\.mst-eds-loadout-actions/);
  assert.match(overviewCss, /\.mwi-virtual-native\s+\.mst-eds-loadout-actions/);
  assert.equal(h.chunks.length, 0);
  assert.deepEqual(Object.keys(h.webpack.m), []);
  assert.deepEqual(Object.keys(h.webpack.c), ["0", "1"]);
  assert.deepEqual(h.requests, []);
  cards[0].props.toggleScenes(first.element);
  assert.deepEqual(h.views, []);
  assert.equal(h.controller.state.selectedCharacterLoadoutId, null);
  const opened = h.grid().props.children.flat()[0];
  assert.equal(opened.props.nativeProps.overviewScenesOpen, true);
  assert(h.find(h.mountCard(opened).slots.render(), node => Object.hasOwn(node?.props || {}, "data-mwi-overview-scenes")));
  cards[1].props.toggleScenes(second.element);
  const switched = h.grid().props.children.flat();
  assert.equal(switched[0].props.nativeProps.overviewScenesOpen, false);
  assert.equal(switched[1].props.nativeProps.overviewScenesOpen, true);
  cards[1].props.toggleScenes(second.element);
  assert.equal(h.grid().props.children.flat()[1].props.nativeProps.overviewScenesOpen, false);
  assert.deepEqual(h.requests, []);
});

test("native edits stay on their card and stale cards cannot write after deletion, character switch or unmount", () => {
  const h = harness(), cards = h.grid().props.children.flat();
  const first = h.mountCard(cards[0]), second = h.mountCard(cards[1]);
  first.slots.save("equipment");
  second.slots.save("ability_trigger");
  second.card.updateSlot({ id: 12, slotType: "equipment" });
  second.card.updateSlot({ id: 13, slotType: "equip_loadout" });
  delete h.controller.props.characterLoadoutDict[12];
  first.slots.save("equipment");
  h.controller.props.characterInfo.characterID = 72;
  second.slots.save("ability_trigger");
  h.controller.props.characterInfo.characterID = 71;
  second.element.isConnected = false;
  second.slots.save("ability_trigger");
  assert.deepEqual(h.requests.map(change => [change.id, change.slotType]), [[12,"equipment"],[13,"ability_trigger"]]);
  assert.match(second.card.state.notice, /配装已变化/);
});

test("compact settings keep the native checked state and update only the associated loadout", () => {
  const h = harness(), cards = h.grid().props.children.flat();
  const first = h.mountCard(cards[0]), second = h.mountCard(cards[1]);
  const options = h.find(first.slots.render(), node => node?.props?.className === "mwi-overview-options");
  assert.deepEqual(Array.from(options.props.children.flat(), wrapper => wrapper.props.title),
    ["设为默认配装", "缺失物品时不要提醒", "使用最高强化等级"]);
  const control = (card, label) => h.find(card.slots.render(), node => node?.props?.label === label);
  assert.equal(control(first, "默认").props.checked, true);
  assert.equal(control(second, "最高强化").props.checked, false);
  control(second, "默认").props.onChange({ target: { checked: true } });
  control(first, "缺失不提醒").props.onChange({ target: { checked: true } });
  control(second, "最高强化").props.onChange({ target: { checked: true } });
  h.controller.props.characterInfo.characterID = 72;
  control(first, "默认").props.onChange({ target: { checked: false } });
  assert.deepEqual(h.optionChanges, [
    { id: 13, name: "乙", isDefault: true, suppressValidation: false, useExactEnhancement: true },
    { id: 12, name: "甲", isDefault: true, suppressValidation: true, useExactEnhancement: false },
    { id: 13, name: "乙", isDefault: true, suppressValidation: false, useExactEnhancement: false }
  ]);
  assert.deepEqual(h.requests, []);
});

test("folding unmounts settings and slot editors, and single or bulk changes survive reload per character", () => {
  const storage = new Map();
  const h = harness(storage);
  const card = index => h.mountCard(h.grid().props.children.flat()[index]);
  const fold = target => h.find(target.card.render(), node => node?.props?.["aria-controls"]);
  const toggleAll = () => h.find(h.controller.output, node => node?.key === "mwi-overview-toggle-all");
  const first = card(0);
  assert.equal(fold(first).props["aria-expanded"], true);
  fold(first).props.onClick();
  const folded = card(0);
  const area = h.find(folded.card.render(), node => node?.props?.id === fold(folded).props["aria-controls"]);
  assert.equal(area.props.hidden, true);
  assert.equal(folded.slots, null);
  assert.equal(fold(card(1)).props["aria-expanded"], true);
  assert.deepEqual(JSON.parse(storage.get(collapseKey(71))), [12]);
  assert.deepEqual(Array.from(harness(storage).grid().props.children.flat(), item => item.props.overviewCollapsed), [true, false]);
  first.slots.save("equipment");
  first.slots.saveOption("isDefault", false);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.optionChanges, []);

  assert.deepEqual(toggleAll().props.children, ["全部收起"]);
  toggleAll().props.onClick();
  assert.equal(fold(card(1)).props["aria-expanded"], false);
  assert.deepEqual(JSON.parse(storage.get(collapseKey(71))), [12, 13]);
  assert.deepEqual(toggleAll().props.children, ["全部展开"]);
  toggleAll().props.onClick();
  assert.equal(fold(card(0)).props["aria-expanded"], true);
  assert.equal(fold(card(1)).props["aria-expanded"], true);
  assert.deepEqual(JSON.parse(storage.get(collapseKey(71))), []);
  toggleAll().props.onClick();
  h.controller.props.characterInfo.characterID = 72;
  h.controller.forceUpdate();
  assert.equal(fold(card(0)).props["aria-expanded"], true);
  assert.equal(fold(card(1)).props["aria-expanded"], true);
  h.controller.props.characterInfo.characterID = 71;
  h.controller.forceUpdate();
  assert.equal(fold(card(0)).props["aria-expanded"], false);
  assert.equal(fold(card(1)).props["aria-expanded"], false);
});

test("folding preserves saved choices from another tab and remains usable when storage writes fail", () => {
  const storage = new Map();
  const h = harness(storage);
  const toggle = index => h.grid().props.children.flat()[index].props.toggleCard();
  const state = () => Array.from(h.grid().props.children.flat(), item => item.props.overviewCollapsed);
  storage.set(collapseKey(71), JSON.stringify([13, "12", -1]));
  toggle(0);
  assert.deepEqual(state(), [true, true]);
  assert.deepEqual(JSON.parse(storage.get(collapseKey(71))), [13, 12]);

  storage.set = () => { throw Error("Storage blocked"); };
  toggle(0);
  toggle(1);
  assert.deepEqual(state(), [false, false]);
  assert(h.find(h.controller.output, node => node?.props?.role === "status"));
});

test("the native list can be restored and a changed game tree falls back to the native view", () => {
  const h = harness();
  const nativeBtn = () => h.find(h.controller.output, node => node?.key === "mwi-overview-toggle");
  const gridBtn = () => h.find(h.controller.output, node => node?.key === "mwi-overview-mode-grid");
  nativeBtn().props.onClick();
  assert.equal(h.grid(), undefined);
  assert(h.find(h.controller.output, node => node?.props?.["data-loadout-id"] === 13));
  // Clicking "原生列表" again must stay on native view rather than toggling back.
  nativeBtn().props.onClick();
  assert.equal(h.grid(), undefined);
  gridBtn().props.onClick();
  assert(h.grid());
  h.app.Overview.sync();
  assert(h.grid());
  h.controller.props.characterLoadoutDict[13].id = "unexpected";
  h.controller.forceUpdate();
  assert.equal(h.grid(), undefined);
  assert.deepEqual(h.requests, []);
});

test("overview search and type filters narrow visible cards without mutating game loadouts", () => {
  const h = harness();
  h.controller.props.characterLoadoutDict[12].actionTypeHrid = "/action_types/combat";
  h.controller.props.characterLoadoutDict[13].actionTypeHrid = "/action_types/enhancing";
  h.controller.forceUpdate();
  const search = () => h.find(h.controller.output, n => n?.key === "mwi-overview-search-input");
  const filterBtn = label => h.find(h.controller.output, n => n?.type === "button" && n?.props?.children?.includes?.(label));
  search().props.onChange({ target: { value: "甲" } });
  assert.deepEqual(h.grid().props.children.flat().map(c => c.props.id), [12]);
  search().props.onChange({ target: { value: "不存在" } });
  assert.equal(h.grid(), undefined);
  filterBtn("清除筛选").props.onClick();
  assert.deepEqual(h.grid().props.children.flat().map(c => c.props.id), [12, 13]);
  filterBtn("生活").props.onClick();
  assert.deepEqual(h.grid().props.children.flat().map(c => c.props.id), [13]);
  filterBtn("战斗").props.onClick();
  assert.deepEqual(h.grid().props.children.flat().map(c => c.props.id), [12]);
  assert.deepEqual(h.requests, []);
});

test("countTracker is a singleton that coalesces bursts and Overview.start is idempotent", async () => {
  let subscribes = 0, channels = 0, countReads = 0, storeListener = null;
  const appended = [];
  const head = { append: node => appended.push(node) };
  const doc = {
    head,
    getElementById: id => appended.find(node => node.id === id) || null,
    createElement: tag => ({ tag, id: "", textContent: "" })
  };
  const React = {
    createElement: (type, props, ...children) => ({ type, key: props?.key, props: { ...props, children } }),
    cloneElement: (node, props, ...children) => ({ ...node, props: { ...node.props, ...props, children } }),
    Children: { toArray: value => [value].flat(Infinity).filter(entry => entry != null && typeof entry !== "boolean") },
    Component: class {
      constructor(props) { this.props = props; }
      forceUpdate() { this.output = this.render(); }
    }
  };
  const native = (part, properties, ...children) => React.createElement("div", { ...properties, className: `LoadoutsPanel_${part}__test` }, ...children);
  class NativePanel extends React.Component {
    constructor(props) { super(props); this.state = { selectedCharacterLoadoutId: null }; }
    renderMainView() {
      return native("mainView", {}, native("characterLoadouts", {},
        native("characterLoadout", { "data-loadout-id": 12, onClick() {} }, "h", "i", "甲")));
    }
    renderLoadout() { return native("selectedLoadout"); }
    render() { return native("loadoutsPanel", {}, this.renderMainView()); }
  }
  const makeCtrl = () => new NativePanel({
    characterInfo: { characterID: 71 },
    characterLoadoutDict: { 12: { id: 12, name: "甲" } },
    updateLoadoutSlotHandler() {}
  });
  let currentCtrl = makeCtrl();
  const panel = { querySelector: sel => sel === "[data-mwi-overview-status]" ? null : ({}), contains: () => true };
  const webpack = { c: { 0: { exports: React } }, m: {} };
  const chunks = [];
  chunks.push = probe => { const id = probe[2][0][0]; webpack.m[id] = probe[1][id]; webpack.c[id] = {}; webpack.m[id](webpack.c[id], {}, webpack); return Array.prototype.push.call(chunks, probe); };
  const app = {
    Adapter: { visibleLoadoutPanel: () => panel, loadoutController: () => currentCtrl },
    Store: {
      subscribe: fn => { subscribes++; storeListener = fn; return () => {}; },
      counts: async () => { countReads++; return new Map([[12, 2]]); }
    }
  };
  vm.runInNewContext(source, {
    MWILoadoutScenes: app,
    webpackJsonprpg_web: chunks,
    document: doc,
    location: { origin: "https://milkywayidle.com" },
    BroadcastChannel: class { constructor() { channels++; } addEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout,
    clearTimeout
  });
  const find = (node, predicate) => {
    if (predicate(node)) return node;
    for (const entry of React.Children.toArray(node?.props?.children)) {
      const match = find(entry, predicate);
      if (match) return match;
    }
  };
  app.Overview.start();
  app.Overview.start();
  assert.equal(appended.length, 1);
  app.Overview.sync();
  const firstCard = find(currentCtrl.output, node => node?.props?.id === 12);
  currentCtrl.componentWillUnmount?.();
  currentCtrl = makeCtrl();
  app.Overview.sync();
  const secondCard = find(currentCtrl.output, node => node?.props?.id === 12);
  assert.equal(firstCard.type, secondCard.type);
  assert.equal(subscribes, 1);
  assert.equal(channels, 1);
  const tracker = secondCard.props.countTracker;
  const unsub = tracker.subscribe("https://milkywayidle.com|71", 12, () => {});
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(countReads, 1);
  for (let i = 0; i < 8; i++) storeListener("https://milkywayidle.com|71|12");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(countReads, 2);
  unsub();
});
