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
