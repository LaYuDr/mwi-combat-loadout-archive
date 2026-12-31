"use strict";
const assert = require("node:assert/strict");

module.exports = async function checkTalismans(browser, content, fixture, pass) {
  const url = "https://www.milkywayidlecn.com/game";
  const context = await browser.newContext();
  const requests = [], errors = [];
  try {
    await context.route("**/*", route => {
      // The existing planner sidebar checks its icon on startup. Keep it offline.
      if (route.request().resourceType() === "image" &&
          /^https:\/\/layu\.love\/favicon\.ico\?mwi_net=\d+$/.test(route.request().url())) return route.abort();
      requests.push(route.request().url());
      return route.fulfill({ contentType: "text/html", body: fixture });
    });
    await context.addInitScript({ content });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    const panel = page.locator("#mwi-loadout-scenes-host");
    await panel.getByRole("heading", { name: "子方案" }).waitFor();
    const stone = { slotIndex: 1, talismanTypeHrid: "/talisman_types/combat",
      modifiers: [{ hrid: "/talisman_modifiers/smite", grade: 2 }] };
    await page.evaluate(stone => {
      const props = window.controller.props;
      Object.assign(props.characterLoadoutDict[12], {
        wearableMap: { "/item_locations/belt": "71::/item_locations/inventory::/items/talisman_belt::0" },
        abilityMap: {}, foodItemHrids: [], drinkItemHrids: [], talismanIdMap: {}
      });
      props.characterTalismanMap = new Map([[91, { ...stone, id: 91, slotIndex: 0 }]]);
      window.paint();
    }, stone);
    await panel.locator(".import-btn").click();
    await panel.locator("#scene-import-text").fill(JSON.stringify({
      format: "mwi-vue-solo", version: 2, loadoutName: "符石测试",
      player: { equipment: { belt: { itemHrid: "/items/talisman_belt", enhancementLevel: 0 } },
        abilities: [], food: [], drinks: [], triggerMap: {}, slottedTalismans: [{ ...stone, id: 42 }] }
    }));
    await panel.getByRole("button", { name: "保存为子方案" }).click();
    await panel.locator(".apply-hint").filter({ hasText: "匹配 #91" }).waitFor();
    await panel.locator("ol").filter({ hasText: "smite G2" }).waitFor();
    assert.ok(await panel.getByRole("button", { name: /需手动处理/ }).isDisabled());
    await page.evaluate(() => {
      const box = document.createElement("div");
      box.className = "LoadoutsPanel_abilities__fixture";
      const cell = document.createElement("div");
      box.append(cell);
      document.querySelector('[class*="LoadoutsPanel_abilities"]').before(box);
      props(cell, { slotIndex: 1, currentTalisman: null });
    });
    await page.locator('[data-mwi-scene-change="talisman"]').waitFor({ state: "attached" });
    await page.evaluate(() => { controller.props.characterLoadoutDict[12].talismanIdMap[1] = 91; });
    await panel.locator("#summary").filter({ hasText: "配装已一致" }).waitFor();
    assert.equal(await page.locator('[data-mwi-scene-change="talisman"]').count(), 0);
    await page.evaluate(() => { controller.props.characterTalismanMap.get(91).modifiers[0].grade = 3; });
    await panel.locator(".apply-hint").filter({ hasText: "未找到相同词条" }).waitFor();
    assert.equal(await page.evaluate(() => window.nativeCalls), 0);
    assert.deepEqual(errors, []);
    assert.ok(requests.every(request => request === url));
    pass("imported talismans require manual selection and recheck after assigning a slot or rerolling in place");
  } finally { await context.close(); }
};
