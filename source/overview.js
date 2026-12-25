(function (root) {
  "use strict";
  const app = root.MWILoadoutScenes;
  const css = "__OVERVIEW_CSS__";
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
