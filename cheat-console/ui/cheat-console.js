/**
 * Cheat Console for Civilization VII (written against 1.5.1).
 * Copyright (c) 2026 nevi0. MIT License.
 *
 * The engine calls below are the ones Firaxis uses in its own FireTuner panels:
 *   Base/Platforms/Windows/Config/TunerPanels/*.ltp
 *   Base/modules/base-standard/ui/tuner-input/tuner-input.js
 * If a patch breaks a cheat, look there first for the new call.
 *
 * Game modules are loaded with dynamic import() inside try/catch, so if Firaxis
 * moves one of them the console loses one feature instead of failing to load.
 */
(() => {
  const LOG = "[Cheat Console]";
  const ACTION_TOGGLE = "toggle-cheat-console";
  const DOCK_TAG = "cheat-console-dock-button";
  const VERIFY_DELAY_MS = 1000;

  const POSITION_KEY = "cheat-console-position";

  function loadPosition() {
    try {
      const saved = JSON.parse(localStorage.getItem(POSITION_KEY));
      return saved && Number.isFinite(saved.left) && Number.isFinite(saved.top) ? saved : null;
    } catch (e) {
      return null;
    }
  }

  function savePosition(position) {
    try {
      if (position) {
        localStorage.setItem(POSITION_KEY, JSON.stringify(position));
      } else {
        localStorage.removeItem(POSITION_KEY);
      }
    } catch (e) {
      // Not saved: the position still holds until the game is reloaded.
    }
  }

  /** Set from /core/ui/input/cursor.js; tells us whether the mouse is over UI. */
  let gameCursor = null;

  const state = {
    open: false,
    tab: "resources",
    side: "left",
    position: loadPosition(), // { left, top } in pixels once dragged, else null
    minimized: false,
    unlimitedMoves: false, // both switches are deliberately off again after every load
    autoReset: false,
    amount: 1,
    resourceMode: "empire", // "empire" = add to empire, "map" = place on a tile
    filters: { resources: "ALL", units: "ALL", items: "ALL" },
    tier: "ALL", // Units tab: "ALL" or a number
    search: "", // cleared when the tab changes
    armed: null, // { kind, type, name } while waiting for a map click
    status: "", // empty shows the hint of the open tab
    statusIsError: false
  };

  let root = null;
  let footerEl = null;
  let statusEl = null;
  /** Buttons that arm placement, so the highlight can move without a re-render. */
  let armButtons = [];
  /** The open tab's search field and the entries it narrows down. */
  let searchInput = null;
  let searchable = [];
  let emptyEl = null;
  let hexField = null;
  /** Texts that name the unit or settlement a cheat will act on. */
  let selectionNotes = [];
  // ---------------------------------------------------------------- helpers

  const localPlayerId = () => GameContext.localPlayerID;
  const localPlayer = () => Players.get(localPlayerId());

  function isMultiplayer() {
    try {
      const game = Configuration.getGame();
      return game.isAnyMultiplayer && !game.isHotseat;
    } catch (e) {
      return false;
    }
  }

  /** Text in the game's language, from text/en_us and l10n. */
  function t(key, ...args) {
    return Locale.compose(`LOC_CHEAT_CONSOLE_${key}`, ...args.map(String));
  }

  function prettify(type, prefix) {
    return type
      .replace(prefix, "")
      .split("_")
      .map((word) => word.charAt(0) + word.slice(1).toLowerCase())
      .join(" ");
  }

  function displayName(locTag, type, prefix) {
    if (locTag) {
      const text = Locale.compose(locTag);
      if (text && text !== locTag) {
        return text;
      }
    }
    return prettify(type, prefix);
  }

  function setStatus(text, isError = false) {
    state.status = text;
    state.statusIsError = isError;
    if (isError) {
      console.error(`${LOG} ${text}`);
    } else {
      console.log(`${LOG} ${text}`);
    }
    if (statusEl) {
      statusEl.textContent = text;
      footerEl.classList.toggle("cc-error", isError);
    }
  }

  /** Runs a cheat, reporting failures in the panel rather than swallowing them. */
  function run(label, action) {
    if (isMultiplayer()) {
      setStatus(t("MULTIPLAYER"), true);
      return;
    }
    try {
      const message = action();
      setStatus(message || label);
    } catch (e) {
      setStatus(t("FAILED", label, e && e.message ? e.message : e), true);
    }
  }

  function requirePlayer() {
    const player = localPlayer();
    if (!player) {
      throw new Error(t("NO_PLAYER"));
    }
    return player;
  }

  function requireUnit() {
    const id = UI.Player.getHeadSelectedUnit();
    const unit = id && id.owner !== -1 && id.id !== -1 ? Units.get(id) : null;
    if (!unit) {
      throw new Error(t("SELECT_UNIT"));
    }
    return unit;
  }

  /** The game deselects a settlement when its screen closes, so remember it. */
  let lastCityId = null;

  function requireCity() {
    const selected = UI.Player.getHeadSelectedCity();
    const id = selected && selected.owner !== -1 && selected.id !== -1 ? selected : lastCityId;
    const city = id ? Cities.get(id) : null;
    if (!city) {
      throw new Error(t("SELECT_CITY"));
    }
    return city;
  }

  /** Names the settlement, because it may no longer be visibly selected. */
  function inCity(city, message) {
    return city.name ? `${Locale.compose(city.name)}: ${message}` : message;
  }

  // ----------------------------------------------------------------- cheats

  const unitCount = () => localPlayer()?.Units?.getUnitIds()?.length ?? 0;

  function spawnUnit(type, name, loc) {
    const owner = localPlayerId();
    const before = unitCount();
    Game.PlayerOperations.sendRequest(owner, "CREATE_ELEMENT", {
      Kind: "UNIT",
      Type: type,
      Location: loc,
      Owner: owner,
      IndependentIndex: -1
    });
    // The request is asynchronous, so check afterwards and fall back to the
    // direct call the game's age-transition script uses.
    setTimeout(() => {
      if (unitCount() > before) {
        setStatus(t("SPAWNED", name, loc.x, loc.y));
        return;
      }
      try {
        const result = Units.create(owner, { Type: type, Location: loc });
        if (result && result.Success) {
          setStatus(t("SPAWNED", name, loc.x, loc.y));
          return;
        }
      } catch (e) {
        console.error(`${LOG} Units.create: ${e}`);
      }
      setStatus(t("SPAWN_REFUSED", name), true);
    }, VERIFY_DELAY_MS);
    return t("SPAWNING", name);
  }

  function placeResource(type, name, loc) {
    WorldBuilder.MapPlots.setResource(type, loc, 1);
    setTimeout(() => {
      const expected = GameInfo.Resources.lookup(type)?.$hash;
      const actual = GameplayMap.getResourceType(loc.x, loc.y);
      if (expected !== undefined && actual !== expected) {
        setStatus(t("PLACE_FAILED", name), true);
      } else {
        setStatus(t("PLACED", name, loc.x, loc.y));
      }
    }, VERIFY_DELAY_MS);
    return t("PLACING", name);
  }

  function grantResource(type, name) {
    const resources = requirePlayer().Resources;
    const hash = Database.makeHash(type);
    for (let i = 0; i < state.amount; i++) {
      resources.gainOffMapResource(hash);
    }
    return t("GRANTED", state.amount, name);
  }

  function grantYield(yieldType, amount, name) {
    Players.grantYield(requirePlayer().id, YieldTypes[yieldType], amount);
    return `+${amount} ${name}.`;
  }

  function completeCurrentNode(kind) {
    const player = requirePlayer();
    const tree = kind === "tech" ? player.Techs : player.Culture;
    const node = tree?.getResearching();
    const info = node ? GameInfo.ProgressionTreeNodes.lookup(node.type) : null;
    if (!info) {
      throw new Error(t(kind === "tech" ? "NO_TECH" : "NO_CIVIC"));
    }
    Game.PlayerOperations.sendRequest(player.id, PlayerOperationTypes.GRANT_TREE_NODE, {
      ProgressionTreeNodeType: node.type,
      FullyUnlock: 0
    });
    return t("COMPLETED", Locale.compose(info.Name));
  }

  /** Repairs pillaged buildings and improvements, and heals walls and districts. */
  function repairCity(city) {
    let buildings = 0;
    let districts = 0;
    for (const id of city.Constructibles.getIds()) {
      const constructible = Constructibles.get(id);
      if (constructible && constructible.damaged) {
        Constructibles.setDamaged(constructible.id, false);
        buildings++;
      }
    }
    const health = Players.get(city.owner).Districts;
    for (const id of city.Districts.getIds()) {
      const district = Districts.get(id);
      if (!district) {
        continue;
      }
      const missing = health.getDistrictMaxHealth(district.location) - health.getDistrictHealth(district.location);
      if (missing > 0) {
        district.changeDamage(-missing);
        districts++;
      }
    }
    return { buildings, districts };
  }

  function repairMessage({ buildings, districts }) {
    if (!buildings && !districts) {
      return t("NOT_DAMAGED");
    }
    return t("REPAIRED", buildings, districts);
  }

  const REMOVE_TIMEOUT_MS = 3000;
  let resetting = false;

  /**
   * Lets the unit act again this turn. Scripts can read attacksRemaining but not
   * set it, and restoreMovement leaves it alone. Ordinary units carry no experience
   * or promotions, so one that has attacked is swapped for a new, identical unit.
   * Everything is checked before the old unit is removed.
   */
  function resetAction(unit) {
    const id = unit.id;
    const name = unit.name ? Locale.compose(unit.name) : t("UNIT");
    if (id.owner !== localPlayerId()) {
      throw new Error(t("OWN_UNIT"));
    }
    if (resetting) {
      throw new Error(t("STILL_WORKING"));
    }
    const combat = unit.Combat;
    if (!combat || !(combat.maxNumAttacks > 0) || combat.attacksRemaining > 0) {
      Units.restoreMovement(id);
      Units.setActivity(id, UnitActivityTypes.AWAKE);
      return t("UNIT_RESTORED", name);
    }
    const reason = whyNotSwappable(unit);
    if (reason) {
      throw new Error(reason);
    }
    if (unit.isBusy) {
      throw new Error(t("WAIT_BUSY"));
    }
    const def = GameInfo.Units.lookup(unit.type);
    if (!def || !unit.Health || !unit.location) {
      throw new Error(t("UNREADABLE"));
    }
    const copy = {
      name,
      type: def.UnitType,
      damage: unit.Health.damage,
      loc: { x: unit.location.x, y: unit.location.y }
    };
    resetting = true;
    try {
      Game.PlayerOperations.sendRequest(id.owner, "DESTROY_ELEMENT", { Kind: "UNIT", Owner: id.owner, LocalID: id.id });
    } catch (e) {
      resetting = false;
      throw e;
    }
    const started = Date.now();
    const waitForRemoval = () => {
      if (!Units.get(id)) {
        finishSwap(id.owner, copy);
      } else if (Date.now() - started < REMOVE_TIMEOUT_MS) {
        setTimeout(waitForRemoval, 50);
      } else {
        resetting = false;
        setStatus(t("RESET_REFUSED", name), true);
      }
    };
    setTimeout(waitForRemoval, 50);
    return t("RESETTING", name);
  }

  /** Units that would lose something, or might not come back, when swapped. */
  function whyNotSwappable(unit) {
    if (unit.isCommanderUnit) {
      return t("NO_COMMANDERS");
    }
    if (unit.armyId && unit.armyId.id !== -1) {
      return t("LEAVE_ARMY");
    }
    if (unit.isEmbarked) {
      return t("EMBARKED");
    }
    return null;
  }

  const FIRST_CHECK_MS = 600;
  const CHECK_EVERY_MS = 250;
  const GIVE_UP_AFTER_MS = 10000;
  /** Units waiting for their fight to end; the value is when to stop waiting. */
  const waitingForReset = new Map();

  /** "Reset after every attack": resets the attacker once its fight has played out. */
  function resetAfterCombat(unitId) {
    if (!state.autoReset || !unitId || unitId.owner !== localPlayerId() || isMultiplayer()) {
      return;
    }
    const isWaiting = waitingForReset.has(unitId.id);
    waitingForReset.set(unitId.id, Date.now() + GIVE_UP_AFTER_MS);
    if (isWaiting) {
      return;
    }
    const check = () => {
      const unit = Units.get(unitId);
      const expired = Date.now() > waitingForReset.get(unitId.id);
      const turnOver = localPlayer()?.isTurnActive === false;
      if (!state.autoReset || !unit || expired || turnOver || whyNotSwappable(unit)) {
        waitingForReset.delete(unitId.id);
        return;
      }
      const hasAttacked = unit.Combat?.maxNumAttacks > 0 && unit.Combat.attacksRemaining <= 0;
      if (!hasAttacked || unit.isBusy || resetting) {
        setTimeout(check, CHECK_EVERY_MS);
        return;
      }
      waitingForReset.delete(unitId.id);
      run(t("RESET_ACTION"), () => resetAction(unit));
    };
    setTimeout(check, FIRST_CHECK_MS);
  }

  function finishSwap(owner, copy) {
    let newId = null;
    try {
      const result = Units.create(owner, { Type: copy.type, Location: copy.loc });
      newId = result && result.Success ? result.ID : null;
    } catch (e) {
      console.error(`${LOG} Units.create: ${e}`);
    }
    resetting = false;
    if (!newId) {
      // Second way of creating it; spawnUnit reports the result itself.
      setStatus(spawnUnit(copy.type, copy.name, copy.loc));
      return;
    }
    try {
      Units.setDamage(newId, copy.damage);
      Units.restoreMovement(newId);
      UI.Player.selectUnit(newId);
    } catch (e) {
      console.error(`${LOG} Reset action: ${e}`);
    }
    setTimeout(() => {
      const left = Units.get(newId)?.Combat?.attacksRemaining ?? 0;
      if (left > 0) {
        setStatus(t("READY", copy.name));
      } else {
        setStatus(t("REPLACED_ONLY", copy.name), true);
      }
    }, VERIFY_DELAY_MS);
  }

  /** Refills a unit after it moves or attacks, while unlimited movement is on. */
  function refillMoves(unitId) {
    if (!state.unlimitedMoves || !unitId || unitId.owner !== localPlayerId() || isMultiplayer()) {
      return;
    }
    // Let the game finish handling the move or attack first.
    setTimeout(() => {
      if (state.unlimitedMoves && Units.get(unitId)) {
        Units.restoreMovement(unitId);
      }
    }, 50);
  }

  function restoreAllMoves() {
    const ids = requirePlayer().Units.getUnitIds();
    ids.forEach((id) => Units.restoreMovement(id));
    return ids.length;
  }

  // ------------------------------------------------------- click-to-place

  function arm(kind, type, name) {
    if (isMultiplayer()) {
      setStatus(t("MULTIPLAYER"), true);
      return;
    }
    state.armed = { kind, type, name };
    stopTyping();
    // Otherwise a right-click to stop would also start a move order.
    UI.Player.deselectAllUnits();
    setStatus(t("ARMED", name));
    refreshArmed();
  }

  function disarm(message) {
    if (!state.armed) {
      return;
    }
    state.armed = null;
    if (message) {
      setStatus(message);
    }
    refreshArmed();
  }

  /** Re-rendering here would lose the list's scroll position. */
  function refreshArmed() {
    footerEl?.classList.toggle("cc-placing", !!state.armed);
    for (const { node, kind, type } of armButtons) {
      node.classList.toggle("cc-on", state.armed?.kind === kind && state.armed?.type === type);
    }
  }

  function isOverUi() {
    if (gameCursor) {
      return gameCursor.isOnUI;
    }
    return !!(root && root.matches(":hover"));
  }

  /** Fired by the game on every left click, before the game acts on it. */
  function onMapClick(event) {
    const loc = event.detail?.plotCoords;
    if (!isOverUi()) {
      stopTyping(); // give the keyboard back to the game
    }
    if (!state.armed || !loc || isOverUi()) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    const { kind, type, name } = state.armed;
    run(name, () => {
      if (kind === "unit") {
        return spawnUnit(type, name, loc);
      }
      if (kind === "resource") {
        return placeResource(type, name, loc);
      }
      WorldBuilder.MapPlots.setResource(ResourceTypes.NO_RESOURCE, loc, 0);
      return t("CLEARED", loc.x, loc.y);
    });
  }

  function onMapRightClick(event) {
    if (!state.armed || isOverUi()) {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    disarm(t("STOPPED"));
  }

  // ------------------------------------------------------------------- data

  /** Sorts "Exhibit 2" before "Exhibit 10". Gameface ignores localeCompare's numeric option. */
  function byName(a, b) {
    const left = a.name.split(/(\d+)/);
    const right = b.name.split(/(\d+)/);
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      // Odd positions hold the numbers.
      const order = i % 2 ? Number(left[i]) - Number(right[i]) : left[i].localeCompare(right[i]);
      if (order) {
        return order;
      }
    }
    return left.length - right.length;
  }

  function resourceEntries() {
    const entries = [];
    for (const def of GameInfo.Resources) {
      let name = displayName(def.Name, def.ResourceType, "RESOURCE_");
      if (def.ResourceType.endsWith("_DISTANT_LANDS")) {
        name = t("DISTANT", name);
      }
      entries.push({
        type: def.ResourceType,
        name,
        group: def.ResourceClassType,
        groupName: displayName(`LOC_${def.ResourceClassType}_NAME`, def.ResourceClassType, "RESOURCECLASS_"),
        iconArgs: [def.ResourceType]
      });
    }
    return entries.sort(byName);
  }

  function unitEntries() {
    const entries = [];
    for (const def of GameInfo.Units) {
      if (def.UnitType.includes("SANDBOX")) {
        continue; // Firaxis art and sound test units
      }
      const name = displayName(def.Name, def.UnitType, "UNIT_");
      const group = def.FormationClass || "FORMATION_CLASS_OTHER";
      entries.push({
        type: def.UnitType,
        name,
        group,
        groupName: FORMATION_KEYS[group] ? t(FORMATION_KEYS[group]) : prettify(group, "FORMATION_CLASS_"),
        tier: def.Tier,
        iconArgs: [def.UnitType, "UNIT_FLAG"]
      });
    }
    return entries.sort(byName);
  }

  function itemEntries() {
    const entries = [];
    // The tuner addresses both tables by row position.
    let index = 0;
    for (const def of GameInfo.GreatWorks) {
      const id = index++;
      const name = displayName(def.Name, def.GreatWorkType, "GREATWORK_");
      const objectType = def.GreatWorkObjectType || "GREATWORKOBJECT_OTHER";
      const entry = {
        type: def.GreatWorkType,
        name,
        group: objectType,
        groupName: displayName(GameInfo.GreatWorkObjectTypes?.lookup(objectType)?.Name, objectType, "GREATWORKOBJECT_"),
        iconUrl: def.Image,
        activate: () => {
          Players.grantGreatWork(id, requirePlayer().id);
          return t("REQUESTED", entry.name);
        }
      };
      entries.push(entry);
    }
    index = 0;
    for (const def of GameInfo.PlayerInventoryItems ?? []) {
      const id = index++;
      const name = displayName(def.Name, def.PlayerInventoryItemType, "INVENTORY_ITEM_");
      entries.push({
        type: def.PlayerInventoryItemType,
        name,
        group: "INVENTORY",
        groupName: t("INVENTORY"),
        activate: () => {
          Players.grantInventoryItem(requirePlayer().id, id, state.amount);
          return t("ADDED", state.amount, name);
        }
      });
    }
    return numberDuplicates(entries).sort(byName);
  }

  /** Dozens of great works share a name such as "Codex", so number them. */
  function numberDuplicates(entries) {
    const totals = new Map();
    for (const { name } of entries) {
      totals.set(name, (totals.get(name) || 0) + 1);
    }
    const seen = new Map();
    for (const entry of entries) {
      const name = entry.name;
      if (totals.get(name) > 1) {
        seen.set(name, (seen.get(name) || 0) + 1);
        entry.name = `${name} ${seen.get(name)}`;
      }
    }
    return entries;
  }

  // --------------------------------------------------------------------- UI

  // Fonts, palette and textures come from core/ui/themes/default/default.css.
  // The "blp:" frame is drawn over a plain CSS background, so the panel stays
  // readable if a patch renames the texture.
  // Chinese and Japanese share characters but not their shapes, so the font of
  // the game's language comes first, as in core/ui/utilities/global-scaling.js.
  const FONT_SUFFIXES = ["", "-SC", "-TC", "-JP", "-KR"];
  const FIRST_FONT = { zh_Hans_CN: "-SC", zh_Hant_HK: "-TC", ja_JP: "-JP", ko_KR: "-KR" };
  function fontStack(family) {
    let first = "";
    try {
      first = FIRST_FONT[Locale.getCurrentDisplayLocale()] || "";
    } catch (e) {
      console.warn(`${LOG} Language unknown: ${e}`);
    }
    return [first, ...FONT_SUFFIXES.filter((suffix) => suffix !== first)].map((suffix) => `"${family}${suffix}"`).join(", ");
  }
  const TITLE_FONT = fontStack("TitleFont");
  const BODY_FONT = fontStack("BodyFont");

  const CSS_TEXT = `
    .cc-panel { position: absolute; top: 9.5rem; width: 32rem; height: 42rem; max-height: 80vh; z-index: 50;
      display: flex; flex-direction: column; pointer-events: auto; color: #e5e5e5; font-family: ${BODY_FONT};
      font-size: 0.8888888889rem; }
    .cc-left { left: 2rem; }
    .cc-right { right: 2rem; }
    .cc-enter { animation-name: cc-enter; animation-duration: 0.15s; animation-timing-function: ease-out; }
    @keyframes cc-enter { from { opacity: 0; } to { opacity: 1; } }

    .cc-backing { position: absolute; top: 0; left: 0; right: 0; bottom: 0; pointer-events: none;
      background-color: #12151f; border: 0.0555555556rem solid #8c7e62; }
    .cc-scene { position: absolute; top: 0.2rem; left: 0.2rem; right: 0.2rem; bottom: 0.2rem; pointer-events: none; opacity: 0.16;
      background-size: cover; background-position: center; background-repeat: no-repeat; }
    .cc-inner { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }

    .cc-header { display: flex; flex-direction: row; align-items: center; height: 3.6rem; padding: 0.3rem 0.6rem 0 1.1rem;
      cursor: pointer; pointer-events: auto; }
    .cc-dragging { opacity: 0.85; }
    .cc-title { flex: 1 1 0; font-family: ${TITLE_FONT}; font-size: 1.4444444444rem; color: #f3e6c8; }
    .cc-corner { position: relative; width: 2.2rem; height: 2.2rem; display: flex; align-items: center;
      justify-content: center; cursor: pointer; pointer-events: auto; opacity: 0.7; }
    .cc-corner:hover { opacity: 1; }
    .cc-min-line { width: 1rem; height: 0.1111111111rem; background-color: #f3e6c8; }
    .cc-min-box { display: none; width: 0.9rem; height: 0.9rem; border: 0.1111111111rem solid #f3e6c8; }
    .cc-x { position: absolute; width: 1.1rem; height: 0.1111111111rem; background-color: #f3e6c8; }
    .cc-x-a { transform: rotate(45deg); }
    .cc-x-b { transform: rotate(-45deg); }
    .cc-chevron { width: 0.65rem; height: 0.65rem; border-top: 0.1111111111rem solid #f3e6c8;
      border-right: 0.1111111111rem solid #f3e6c8; }
    .cc-chevron-right { transform: rotate(45deg); }
    .cc-chevron-left { transform: rotate(-135deg); }

    .cc-panel.cc-min { width: 28rem; height: auto; }
    .cc-min .cc-min-line { display: none; }
    .cc-min .cc-min-box { display: flex; }
    .cc-min .cc-tabs, .cc-min .cc-options, .cc-min .cc-body, .cc-min .cc-footer { display: none; }
    .cc-min .cc-footer.cc-placing, .cc-min .cc-footer.cc-error { display: flex; }

    .cc-tabs { display: flex; flex-direction: row; margin: 0 1.1rem; border-bottom: 0.0555555556rem solid #4c473d; }
    .cc-tab { position: relative; display: flex; align-items: center; height: 2.3rem; margin-right: 1.9rem;
      font-family: ${TITLE_FONT}; font-size: 1.0555555556rem; color: #a9acb3; cursor: pointer; pointer-events: auto; }
    .cc-tab:hover, .cc-tab.cc-on { color: #f3e6c8; }
    .cc-tab-mark { position: absolute; left: 0; right: 0; bottom: -0.0555555556rem; height: 0.1666666667rem; background-color: #c9b083; opacity: 0; }
    .cc-tab.cc-on .cc-tab-mark { opacity: 1; }

    .cc-options { display: flex; flex-direction: column; padding: 0.8rem 1.1rem 0.5rem 1.1rem; }
    .cc-bar { display: flex; flex-direction: row; align-items: center; justify-content: space-between; margin-bottom: 0.55rem; }
    .cc-row { display: flex; flex-direction: row; flex-wrap: wrap; align-items: center; }
    .cc-seg { display: flex; flex-direction: row; border: 0.0555555556rem solid #4c5366; background-color: rgba(5, 7, 13, 0.6); }
    .cc-seg-item { display: flex; align-items: center; justify-content: center; height: 1.8rem; min-width: 2.4rem;
      padding: 0 0.8rem; color: #c2c4cc; cursor: pointer; pointer-events: auto; }
    .cc-seg-item:hover { background-color: #333640; color: #ffffff; }
    .cc-seg-item.cc-on { background-color: #c9b083; color: #12151f; }

    .cc-chip { display: flex; flex-direction: row; align-items: center; height: 1.6rem; margin-right: 0.6rem;
      color: #a9acb3; cursor: pointer; pointer-events: auto; border-bottom: 0.0555555556rem solid rgba(201, 176, 131, 0); }
    .cc-chip:hover { color: #ffffff; }
    .cc-chip.cc-on { color: #f3e6c8; border-bottom-color: #c9b083; }
    .cc-hexdot { width: 0.65rem; height: 0.75rem; margin-right: 0.3rem; flex-shrink: 0;
      clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }

    .cc-search { position: relative; display: flex; flex-direction: row; align-items: center; flex: 1 1 0; height: 1.9rem;
      border: 0.0555555556rem solid #4c5366; background-color: rgba(5, 7, 13, 0.6); }
    .cc-search:hover, .cc-search.cc-typing { border-color: #c9b083; }
    .cc-search-input { flex: 1 1 0; min-width: 0; height: 100%; padding: 0 2rem 0 0.7rem; border: none; outline: none;
      background-color: rgba(0, 0, 0, 0); color: #ffffff; font-family: ${BODY_FONT}; font-size: 0.8888888889rem; pointer-events: auto; }
    .cc-search-hint { position: absolute; left: 0.75rem; top: 0; bottom: 0; display: flex; align-items: center;
      color: #a9acb3; pointer-events: none; }
    .cc-search-clear { position: absolute; right: 0; top: 0; bottom: 0; width: 1.9rem; display: none; align-items: center;
      justify-content: center; opacity: 0.7; cursor: pointer; pointer-events: auto; }
    .cc-search-clear:hover { opacity: 1; }
    .cc-search.cc-filled .cc-search-hint { display: none; }
    .cc-search.cc-filled .cc-search-clear { display: flex; }
    .cc-search + .cc-seg { margin-left: 0.7rem; }
    .cc-empty { width: 100%; display: flex; flex-direction: column; align-items: center; padding: 2.5rem 1rem; color: #a9acb3; }
    .cc-empty .cc-btn { margin-top: 0.8rem; }

    .cc-body { display: flex; flex-direction: column; flex: 1 1 0; min-height: 0; margin: 0 0.4rem 0 1.1rem; }
    .cc-scroll { flex: 1 1 auto; }
    .cc-content { display: flex; flex-direction: row; flex-wrap: wrap; align-items: stretch; padding-bottom: 0.6rem; }

    .cc-btn { display: flex; align-items: center; justify-content: center; height: 1.9rem; padding: 0 0.8rem; margin-left: 0.4rem;
      color: #f3e6c8; cursor: pointer; pointer-events: auto; background-color: #2a2e39; border: 0.0555555556rem solid #575d6e; }
    .cc-btn:hover { color: #ffffff; border-color: #c9b083; background-color: #4c473d; }
    .cc-btn:active { background-color: #12151f; }
    .cc-btn.cc-on { color: #12151f; border-color: #c9b083; background-color: #c9b083; }
    .cc-scope { width: 8rem; padding: 0; flex-shrink: 0; }
    .cc-gap { width: 8rem; margin-left: 0.4rem; flex-shrink: 0; }

    /* The list is a map: entries are hexes in offset rows, positioned by layoutHexes(). */
    .cc-hexfield { position: relative; width: 28.8rem; }
    .cc-hex { position: absolute; width: 6.2rem; height: 7.16rem; cursor: pointer; pointer-events: auto; background-color: #575d6e;
      clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }
    .cc-hex-face { position: absolute; top: 0.09rem; left: 0.08rem; right: 0.08rem; bottom: 0.09rem; display: flex; flex-direction: column;
      align-items: center; pointer-events: none; clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }
    .cc-hex:hover { background-color: #f3e6c8; }
    .cc-hex:hover .cc-hex-shine { opacity: 0.12; }
    .cc-hex-shine { position: absolute; top: 0; left: 0; right: 0; bottom: 0; background-color: #ffffff; opacity: 0; }
    .cc-hex.cc-on { background-color: #ffffff; }
    .cc-hex.cc-on .cc-hex-shine { background-color: #c9b083; opacity: 1; }
    .cc-hex-icon { position: relative; width: 2.6rem; height: 2.6rem; margin-top: 0.85rem; flex-shrink: 0;
      background-size: contain; background-position: center; background-repeat: no-repeat; }
    .cc-hex-name { position: relative; display: flex; flex-direction: column; align-items: center; justify-content: center; width: 5.7rem; height: 1.9rem;
      margin-top: 0.15rem; overflow: hidden; text-align: center; font-size: 0.7777777778rem; line-height: 0.95rem; color: #ffffff; }
    .cc-hex-long .cc-hex-icon { width: 2.1rem; height: 2.1rem; }
    .cc-hex-long .cc-hex-name { height: 2.4rem; font-size: 0.6666666667rem; line-height: 0.8rem; }
    .cc-tier { position: relative; margin-top: 0.05rem; font-family: ${TITLE_FONT}; font-size: 0.8333333333rem; line-height: 1rem; color: #f3e6c8; }
    .cc-hex.cc-on .cc-hex-name, .cc-hex.cc-on .cc-tier { color: #12151f; }

    .cc-line { display: flex; flex-direction: row; align-items: center; width: 14.2rem; height: 2.6rem; margin-right: 0.35rem;
      padding: 0 0.5rem 0 0; cursor: pointer; pointer-events: auto; border-bottom: 0.0555555556rem solid #333640; }
    .cc-line:hover { background-color: #333640; border-bottom-color: #c9b083; }
    .cc-line-icon { width: 1.9rem; height: 1.9rem; margin: 0 0.6rem 0 0.2rem; flex-shrink: 0; background-size: contain; background-position: center; background-repeat: no-repeat; }
    .cc-line-name { flex: 1 1 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

    .cc-section { display: flex; flex-direction: row; align-items: center; justify-content: space-between; width: 28.8rem; height: 2.4rem; margin-top: 0.3rem; }
    .cc-section-name { font-family: ${TITLE_FONT}; font-size: 1.1666666667rem; color: #f3e6c8; }
    .cc-section-note { max-width: 19rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #a9acb3; }
    .cc-ledger { display: flex; flex-direction: row; align-items: center; width: 28.8rem; height: 2.55rem;
      border-top: 0.0555555556rem solid #333640; }
    .cc-ledger:first-child { border-top-color: rgba(51, 54, 64, 0); }
    .cc-ledger-icon { width: 1.9rem; height: 1.9rem; margin-right: 0.7rem; flex-shrink: 0; background-size: contain; background-position: center; background-repeat: no-repeat; }
    .cc-ledger-text { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; }
    .cc-ledger-name { color: #ffffff; }
    .cc-ledger-note { font-size: 0.7222222222rem; line-height: 0.95rem; color: #a9acb3; }

    .cc-footer { display: flex; flex-direction: row; align-items: center; min-height: 3rem; margin: 0 0.4rem 0.4rem 0.4rem; padding: 0 0.7rem;
      border-top: 0.0555555556rem solid #4c473d; }
    .cc-status { flex: 1 1 0; line-height: 1.15rem; color: #c2c4cc; }
    .cc-footer.cc-error .cc-status { color: #ffb3bc; }
    .cc-footer.cc-placing { background-color: #4c473d; border-top-color: #c9b083; }
    .cc-footer.cc-placing .cc-status { color: #ffffff; }
    .cc-stop { display: none; }
    .cc-footer.cc-placing .cc-stop { display: flex; }

    .cc-tab, .cc-chip-name, .cc-seg-item, .cc-btn, .cc-search-hint, .cc-section-name, .cc-ledger-name, .cc-ledger-note, .cc-hex-line { white-space: nowrap; }
    .cc-hidden { display: none; }

    .cc-dock { cursor: pointer; }
    .cc-wand { position: relative; width: 2rem; height: 2rem; pointer-events: none; }
    .cc-wand-stick { position: absolute; left: -0.05rem; top: 1.2rem; width: 1.45rem; height: 0.26rem; transform: rotate(-45deg);
      background-image: linear-gradient(90deg, #a8845a 0%, #a8845a 72%, #fffdfa 72%, #fffdfa 100%); }
    .cc-star { position: absolute; }
    .cc-star-a, .cc-star-b { position: absolute; top: 0; left: 0; width: 100%; height: 100%; background-color: #f3e6c8; }
    .cc-star-a { transform: scaleX(0.3) rotate(45deg); }
    .cc-star-b { transform: scaleY(0.3) rotate(45deg); }
    .cc-star-1 { left: 1.05rem; top: 0.1rem; width: 0.85rem; height: 0.85rem; }
    .cc-star-2 { left: 0.4rem; top: 0.15rem; width: 0.42rem; height: 0.42rem; }
    .cc-star-3 { left: 1.55rem; top: 1.25rem; width: 0.42rem; height: 0.42rem; }
    .cc-dock:hover .cc-star-a, .cc-dock:hover .cc-star-b { background-color: #ffffff; }
  `;

  /** Colour per resource class and unit formation; the filters double as the legend. */
  const GROUP_COLORS = {
    RESOURCECLASS_BONUS: "#8fbf7a",
    RESOURCECLASS_CITY: "#98b5d9",
    RESOURCECLASS_EMPIRE: "#e0bf6e",
    RESOURCECLASS_TREASURE: "#e08f5a",
    RESOURCECLASS_FACTORY: "#c2c4cc",
    FORMATION_CLASS_LAND_COMBAT: "#e0806e",
    FORMATION_CLASS_NAVAL: "#98b5d9",
    FORMATION_CLASS_COMMAND: "#e0bf6e",
    FORMATION_CLASS_CIVILIAN: "#add9c1",
    FORMATION_CLASS_AIR: "#c2c4cc",
    FORMATION_CLASS_SUPPORT: "#bfa3d9"
  };
  const FORMATION_KEYS = {
    FORMATION_CLASS_LAND_COMBAT: "LAND",
    FORMATION_CLASS_NAVAL: "NAVAL",
    FORMATION_CLASS_AIR: "AIR",
    FORMATION_CLASS_COMMAND: "COMMANDERS",
    FORMATION_CLASS_CIVILIAN: "CIVILIANS",
    FORMATION_CLASS_SUPPORT: "SUPPORT"
  };
  const TIER_NUMERALS = ["", "I", "II", "III", "IV", "V", "VI"];

  function el(className, text) {
    const node = document.createElement("div");
    node.className = className;
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function clickable(className, text, onClick, isOn = false) {
    const node = el(`${className}${isOn ? " cc-on" : ""}`, text);
    node.setAttribute("role", "button");
    node.addEventListener("click", onClick);
    return node;
  }

  function setIcon(node, url, iconArgs) {
    let source = url;
    if (!source && iconArgs) {
      try {
        source = UI.getIconURL(...iconArgs);
      } catch (e) {
        source = null;
      }
    }
    if (source) {
      node.style.backgroundImage = `url("${source}")`;
    }
    return node;
  }

  /** The artwork of the player's civilization, as on the game's civ screens. */
  function civBackdrop() {
    const node = el("cc-scene");
    try {
      const civ = GameInfo.Civilizations.lookup(localPlayer().civilizationType).CivilizationType;
      const name = civ.replace("CIVILIZATION_", "").toLowerCase();
      node.style.backgroundImage = `url("fs://game/bg-panel-${name}.png")`;
    } catch (e) {
      console.warn(`${LOG} No civilization backdrop: ${e}`);
    }
    return node;
  }

  function set(changes) {
    Object.assign(state, changes);
    render();
  }

  /** choices: [text, isOn, onClick, full name if the text alone is unclear] */
  function segmented(choices) {
    const node = el("cc-seg");
    for (const [text, isOn, onClick, label] of choices) {
      const item = clickable("cc-seg-item", text, onClick, isOn);
      if (label) {
        item.setAttribute("aria-label", label);
      }
      node.appendChild(item);
    }
    return node;
  }

  function amountPicker() {
    return segmented([1, 5, 10].map((amount) => [`x${amount}`, state.amount === amount, () => set({ amount })]));
  }

  function filterRow(key, entries) {
    const row = el("cc-row");
    const groups = new Map([["ALL", t("ALL")]]);
    for (const entry of entries) {
      groups.set(entry.group, entry.groupName);
    }
    for (const [group, name] of groups) {
      const chip = clickable("cc-chip", undefined, () => {
        state.filters[key] = group;
        render();
      }, state.filters[key] === group);
      if (GROUP_COLORS[group]) {
        const dot = el("cc-hexdot");
        dot.style.backgroundColor = GROUP_COLORS[group];
        chip.appendChild(dot);
      }
      chip.appendChild(el("cc-chip-name", name));
      row.appendChild(chip);
    }
    return row;
  }

  /** Lower case without accents, so "spaher" finds "Späher". */
  function fold(text) {
    const lower = text.toLowerCase();
    try {
      return lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    } catch (e) {
      return lower;
    }
  }

  /** Hides entries in place: a re-render would interrupt the typing. */
  function applySearch() {
    const words = fold(state.search).split(/\s+/).filter(Boolean);
    const shown = [];
    for (const { node, text } of searchable) {
      const matches = words.every((word) => text.includes(word));
      node.classList.toggle("cc-hidden", !matches);
      if (matches) {
        shown.push(node);
      }
    }
    if (hexField) {
      layoutHexes(hexField, shown);
    }
    emptyEl?.classList.toggle("cc-hidden", shown.length > 0);
  }

  function stopTyping() {
    searchInput?.blur();
  }

  function searchField(hint) {
    const box = el("cc-search");
    const input = document.createElement("input");
    input.className = "cc-search-input";
    input.type = "text";
    input.value = state.search;
    input.setAttribute("aria-label", hint);
    // As in the game's fxs-textbox: keeps typed letters away from the hotkeys.
    input.setAttribute("consume-keyboard-input", "true");
    // Gameface does not support placeholder, so the hint is its own element.
    const update = () => {
      state.search = input.value;
      box.classList.toggle("cc-filled", input.value !== "");
      applySearch();
      // Back to the top, or a short result list could be scrolled out of view.
      for (let node = emptyEl; node && node !== root; node = node.parentElement) {
        node.scrollTop = 0;
      }
    };
    input.addEventListener("input", update);
    input.addEventListener("focus", () => box.classList.add("cc-typing"));
    input.addEventListener("blur", () => box.classList.remove("cc-typing"));
    input.addEventListener("keydown", (event) => {
      if (event.code === "Enter" || event.code === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        input.blur();
      }
    });
    box.classList.toggle("cc-filled", input.value !== "");
    box.appendChild(input);
    box.appendChild(el("cc-search-hint", hint));
    const clear = clickable("cc-search-clear", undefined, () => {
      input.value = "";
      update();
      input.focus();
    });
    clear.setAttribute("aria-label", t("CLEAR_SEARCH"));
    clear.appendChild(el("cc-x cc-x-a"));
    clear.appendChild(el("cc-x cc-x-b"));
    box.appendChild(clear);
    searchInput = input;
    return box;
  }

  function searchBar(hint, extra) {
    const bar = el("cc-bar");
    bar.appendChild(searchField(hint));
    if (extra) {
      bar.appendChild(extra);
    }
    return bar;
  }

  /** Civilians, commanders and support units have no tier. */
  function tierPicker(entries) {
    const tiers = [...new Set(entries.map((entry) => entry.tier).filter((tier) => tier > 0))].sort((a, b) => a - b);
    return segmented([[t("ALL_TIERS"), state.tier === "ALL", () => set({ tier: "ALL" })]].concat(
      tiers.map((tier) => [TIER_NUMERALS[tier] || String(tier), state.tier === tier, () => set({ tier })])
    ));
  }

  /** Tints the dark tile base with a group colour, like terrain on the map. */
  function terrain(color) {
    const channel = (hex, at) => parseInt(hex.slice(at, at + 2), 16);
    const mix = [1, 3, 5].map((at) => Math.round(channel("#1a1e28", at) * 0.68 + channel(color, at) * 0.32));
    return `rgb(${mix.join(", ")})`;
  }

  /** Characters that take a full square. */
  const WIDE = /[\u00b7\u1100-\u11ff\u2027\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/;

  /** Estimated width in em. Measuring would need the tile to be laid out first. */
  function textWidth(text) {
    // The fonts for Asian languages have wider Latin letters.
    const latin = TITLE_FONT.startsWith(`"TitleFont"`) ? 1 : 1.12;
    let width = 0;
    for (const char of text) {
      if (WIDE.test(char)) {
        width += 1;
      } else if (/[ijltfrI.,:;'\u2019()\s-]/.test(char)) {
        width += 0.36 * latin;
      } else if (/[mwMW\u0416\u0428\u0429\u042e\u0436\u0448\u0449\u044e\u043c\u044b\u0444]/.test(char)) {
        width += 0.88 * latin;
      } else {
        width += (char !== char.toLowerCase() ? 0.68 : 0.57) * latin;
      }
    }
    return width;
  }

  // In rem: text size and how many lines of it a tile holds.
  const HEX_TEXT_WIDTH = 5.6;
  const HEX_TEXT_STEPS = [[0.7777777778, 2], [0.6666666667, 3], [0.6, 3], [0.54, 3], [0.48, 3]];

  /** Fills lines word by word; a word that is too long gets a line of its own. */
  function breakLines(words, available) {
    const lines = [];
    for (const word of words) {
      const joined = lines.length ? lines[lines.length - 1] + word : "";
      if (joined && textWidth(joined.trim()) <= available) {
        lines[lines.length - 1] = joined;
      } else {
        lines.push(word);
      }
    }
    return lines.map((line) => line.trim());
  }

  /**
   * The largest text size at which a name fits its tile, and its lines. The panel
   * sets the lines itself: left alone, Asian names would break inside a word.
   */
  function hexText(name) {
    // Breaks are allowed after a space, a hyphen or a dot between foreign names, and before a wide bracket.
    const words = name.split(/(?=\uff08)/).join("\n").match(/[^\s\-\u00b7\u30fb\u2027\uff1d=]*[\s\-\u00b7\u30fb\u2027\uff1d=]+|[^\s\-\u00b7\u30fb\u2027\uff1d=]+/g) || [name];
    let result = null;
    for (const [size, maxLines] of HEX_TEXT_STEPS) {
      const available = HEX_TEXT_WIDTH / size;
      const lines = breakLines(words, available);
      result = { size, lines };
      if (lines.length <= maxLines && lines.every((line) => textWidth(line) <= available)) {
        break;
      }
    }
    return result;
  }
  function tile(entry, onClick) {
    const node = clickable("cc-entry cc-hex", undefined, onClick);
    const { size, lines } = hexText(entry.name);
    const isLong = size < HEX_TEXT_STEPS[0][0];
    const face = el(`cc-hex-face${isLong ? " cc-hex-long" : ""}`);
    face.style.backgroundColor = terrain(GROUP_COLORS[entry.group] || "#8c7e62");
    face.appendChild(el("cc-hex-shine"));
    face.appendChild(setIcon(el("cc-hex-icon"), entry.iconUrl, entry.iconArgs));
    const nameEl = el("cc-hex-name");
    lines.forEach((text) => nameEl.appendChild(el("cc-hex-line", text)));
    if (isLong) {
      nameEl.style.fontSize = `${size}rem`;
    }
    face.appendChild(nameEl);
    if (entry.tier > 0) {
      face.appendChild(el("cc-tier", TIER_NUMERALS[entry.tier] || String(entry.tier)));
    }
    node.appendChild(face);
    return node;
  }

  // In rem: hexes 6.2 wide and 7.16 high, plus a gap of 0.2.
  const HEX_COLUMNS = 4;
  const HEX_STEP_X = 6.4;
  const HEX_STEP_Y = 5.57;
  const HEX_HEIGHT = 7.16;

  /** Every second row is shifted by half a tile, as on the map. */
  function layoutHexes(field, nodes) {
    nodes.forEach((node, index) => {
      const row = Math.floor(index / HEX_COLUMNS);
      node.style.left = `${(index % HEX_COLUMNS + (row % 2) / 2) * HEX_STEP_X}rem`;
      node.style.top = `${row * HEX_STEP_Y}rem`;
    });
    const rows = Math.ceil(nodes.length / HEX_COLUMNS);
    field.style.height = rows ? `${(rows - 1) * HEX_STEP_Y + HEX_HEIGHT}rem` : "0rem";
  }

  function line(entry, onClick) {
    const node = clickable("cc-entry cc-line", undefined, onClick);
    node.appendChild(setIcon(el("cc-line-icon"), entry.iconUrl, entry.iconArgs));
    node.appendChild(el("cc-line-name", entry.name));
    return node;
  }

  /** armKind is set when picking an entry arms placement instead of acting at once. */
  function listInto(container, key, entries, makeNode, onPick, armKind) {
    let parent = container;
    if (makeNode === tile) {
      hexField = el("cc-hexfield");
      container.appendChild(hexField);
      parent = hexField;
    }
    for (const entry of entries) {
      if (state.filters[key] !== "ALL" && entry.group !== state.filters[key]) {
        continue;
      }
      const node = makeNode(entry, () => onPick(entry));
      if (armKind) {
        armButtons.push({ node, kind: armKind, type: entry.type });
      }
      searchable.push({ node, text: fold(entry.name) });
      parent.appendChild(node);
    }
    emptyEl = el("cc-empty");
    emptyEl.appendChild(el("cc-empty-text", t("NO_MATCH")));
    emptyEl.appendChild(clickable("cc-btn", t("SHOW_ALL"), () => {
      state.filters[key] = "ALL";
      set({ search: "", tier: "ALL" });
    }));
    container.appendChild(emptyEl);
    applySearch();
  }

  /** getNote is read again whenever the selection in the game changes. */
  function sectionTitle(container, title, getNote) {
    const node = el("cc-section");
    node.appendChild(el("cc-section-name", title));
    const note = el("cc-section-note", getNote());
    selectionNotes.push({ node: note, getNote });
    node.appendChild(note);
    container.appendChild(node);
  }

  function refreshSelectionNotes() {
    for (const { node, getNote } of selectionNotes) {
      node.textContent = getNote();
    }
  }

  function selectedUnitNote() {
    try {
      return t("SELECTED", Locale.compose(requireUnit().name));
    } catch (e) {
      return t("NO_UNIT");
    }
  }

  function selectedCityNote() {
    try {
      return t("LAST_SELECTED", Locale.compose(requireCity().name));
    } catch (e) {
      return t("NO_CITY");
    }
  }

  /**
   * One row: name on the left, its controls on the right.
   * cheats: [button text, full name, action]; null leaves that column empty.
   */
  function ledgerRow(container, { name, note, icon, color, buttonClass = "" }, cheats) {
    const row = el("cc-ledger");
    if (icon) {
      row.appendChild(setIcon(el("cc-ledger-icon"), null, icon));
    }
    const text = el("cc-ledger-text");
    const nameEl = el("cc-ledger-name", name);
    if (color) {
      nameEl.style.color = color;
    }
    text.appendChild(nameEl);
    if (note) {
      text.appendChild(el("cc-ledger-note", note));
    }
    row.appendChild(text);
    for (const cheat of cheats) {
      if (!cheat) {
        row.appendChild(el("cc-gap"));
        continue;
      }
      const [buttonText, label, action] = cheat;
      const button = clickable(`cc-btn ${buttonClass}`, buttonText, () => run(label, action));
      button.setAttribute("aria-label", label);
      row.appendChild(button);
    }
    container.appendChild(row);
    return row;
  }

  const TABS = {
    resources: {
      nameKey: "RESOURCES",
      build(options, content) {
        const entries = resourceEntries();
        const toMap = state.resourceMode === "map";
        const bar = el("cc-bar");
        bar.appendChild(segmented([
          [t("ADD_TO_EMPIRE"), !toMap, () => {
            state.armed = null;
            set({ resourceMode: "empire", status: "", statusIsError: false });
          }],
          [t("PLACE_ON_MAP"), toMap, () => set({ resourceMode: "map", status: "", statusIsError: false })]
        ]));
        if (toMap) {
          const clearButton = clickable("cc-btn", t("CLEAR_TILE"), () => arm("clear", null, t("CLEAR_RESOURCE")));
          armButtons.push({ node: clearButton, kind: "clear", type: null });
          bar.appendChild(clearButton);
        } else {
          bar.appendChild(amountPicker());
        }
        options.appendChild(bar);
        options.appendChild(searchBar(t("SEARCH_RESOURCES")));
        options.appendChild(filterRow("resources", entries));
        listInto(content, "resources", entries, tile, (entry) => {
          if (toMap) {
            arm("resource", entry.type, entry.name);
          } else {
            run(entry.name, () => grantResource(entry.type, entry.name));
          }
        }, toMap ? "resource" : null);
      }
    },
    units: {
      nameKey: "UNITS",
      build(options, content) {
        const entries = unitEntries();
        options.appendChild(searchBar(t("SEARCH_UNITS"), tierPicker(entries)));
        options.appendChild(filterRow("units", entries));
        const inTier = entries.filter((entry) => state.tier === "ALL" || entry.tier === state.tier);
        listInto(content, "units", inTier, tile, (entry) => arm("unit", entry.type, entry.name), "unit");
      }
    },
    items: {
      nameKey: "ITEMS",
      build(options, content) {
        const entries = itemEntries();
        options.appendChild(searchBar(t("SEARCH_ITEMS")));
        options.appendChild(filterRow("items", entries));
        listInto(content, "items", entries, line, (entry) => run(entry.name, entry.activate));
      }
    },
    empire: {
      nameKey: "EMPIRE",
      build(_options, content) {
        const gold = (amount) => () => {
          requirePlayer().Treasury.changeGoldBalance(amount, -1);
          return `+${amount} ${t("GOLD")}.`;
        };
        const influence = (amount) => () => {
          requirePlayer().DiplomacyTreasury.changeDiplomacyBalance(amount);
          return `+${amount} ${t("INFLUENCE")}.`;
        };
        const yieldRow = (icon, name, color, cheats) => ledgerRow(content, { name, color, icon: [icon, "YIELD"] },
          cheats.map(([text, action]) => [text, `${text} ${name}`, action]));
        yieldRow("YIELD_GOLD", t("GOLD"), "#f0d9a8", [
          ["+500", gold(500)],
          ["+5,000", gold(5000)],
          ["+50,000", gold(50000)]
        ]);
        yieldRow("YIELD_DIPLOMACY", t("INFLUENCE"), "#add9c1", [
          ["+100", influence(100)],
          ["+1,000", influence(1000)],
          ["+10,000", influence(10000)]
        ]);
        yieldRow("YIELD_SCIENCE", t("SCIENCE"), "#98b5d9", [
          ["+500", () => grantYield("YIELD_SCIENCE", 500, t("SCIENCE"))],
          [t("FINISH_TECH"), () => completeCurrentNode("tech")]
        ]);
        yieldRow("YIELD_CULTURE", t("CULTURE"), "#cdb5e3", [
          ["+500", () => grantYield("YIELD_CULTURE", 500, t("CULTURE"))],
          [t("FINISH_CIVIC"), () => completeCurrentNode("civic")]
        ]);
        yieldRow("YIELD_HAPPINESS", t("HAPPINESS"), "#e8bfa4", [
          ["+500", () => grantYield("YIELD_HAPPINESS", 500, t("HAPPINESS"))],
          [t("CELEBRATE"), () => {
            const player = requirePlayer();
            player.Happiness.startGoldenAge(player.id);
            return t("CELEBRATION_STARTED");
          }]
        ]);
        ledgerRow(content, { name: t("ATTRIBUTES") }, [
          [t("ADD_POINT"), t("ATTRIBUTE_POINT"), () => {
            requirePlayer().Identity.addWildcardAttributePoints(1);
            return t("ATTRIBUTE_POINT");
          }]
        ]);
        ledgerRow(content, { name: t("POLICIES") }, [
          [t("ADD_SLOT"), t("POLICY_SLOT"), () => {
            Players.grantCultureSlot(requirePlayer().id, CultureSlotTypes.POLICY_CULTURE_SLOT, 1);
            return t("POLICY_SLOT");
          }]
        ]);
        ledgerRow(content, { name: t("MAP") }, [
          [t("EXPLORE"), t("EXPLORE"), () => {
            WorldBuilder.MapPlots.setAllRevealed(requirePlayer().id, true);
            return t("MAP_EXPLORED");
          }],
          [t("REMOVE_FOG"), t("REMOVE_FOG"), () => {
            Visibility.revealAllPlots(requirePlayer().id);
            return t("FOG_REMOVED");
          }]
        ]);
      }
    },
    actions: {
      nameKey: "ACTIONS",
      build(_options, content) {
        const row = (name, note, one, all) =>
          ledgerRow(content, { name, note, buttonClass: "cc-scope" }, [one, all]);
        const switchRow = (name, note, isOn, onChange) => {
          const change = (on) => () => run(name, () => {
            onChange(on);
            setTimeout(render, 0);
            return `${name}: ${t(on ? "ON" : "OFF")}`;
          });
          ledgerRow(content, { name, note }, []).appendChild(segmented([
            [t("OFF"), !isOn, change(false), `${name}: ${t("OFF")}`],
            [t("ON"), isOn, change(true), `${name}: ${t("ON")}`]
          ]));
        };

        sectionTitle(content, t("UNITS"), selectedUnitNote);
        row(t("RESET_ACTION"), t("RESET_ACTION_NOTE"),
          [t("THIS_UNIT"), t("RESET_ACTION"), () => resetAction(requireUnit())], null);
        switchRow(t("AUTO_RESET"), t("AUTO_RESET_NOTE"), state.autoReset, (on) => {
          state.autoReset = on;
        });
        row(t("RESTORE_MOVEMENT"), null,
          [t("THIS_UNIT"), t("RESTORE_MOVEMENT"), () => {
            Units.restoreMovement(requireUnit().id);
            return t("MOVEMENT_RESTORED");
          }],
          [t("ALL_UNITS"), t("RESTORE_ALL"), () => t("ALL_RESTORED", restoreAllMoves())]);
        row(t("HEAL"), null,
          [t("THIS_UNIT"), t("HEAL"), () => {
            Units.setDamage(requireUnit().id, 0);
            return t("HEALED");
          }],
          [t("ALL_UNITS"), t("HEAL_ALL"), () => {
            const ids = requirePlayer().Units.getUnitIds();
            ids.forEach((id) => Units.setDamage(id, 0));
            return t("ALL_HEALED", ids.length);
          }]);
        row(t("ADD_XP"), t("ADD_XP_NOTE"),
          [t("THIS_UNIT"), t("ADD_XP"), () => {
            Units.changeExperience(requireUnit().id, 500);
            return t("ADD_XP");
          }], null);
        switchRow(t("UNLIMITED"), t("UNLIMITED_NOTE"), state.unlimitedMoves, (on) => {
          state.unlimitedMoves = on;
          if (on) {
            restoreAllMoves();
          }
        });

        sectionTitle(content, t("SETTLEMENTS"), selectedCityNote);
        row(t("REPAIR"), t("REPAIR_NOTE"),
          [t("THIS_ONE"), t("REPAIR"), () => {
            const city = requireCity();
            return inCity(city, repairMessage(repairCity(city)));
          }],
          [t("ALL_OF_THEM"), t("REPAIR_ALL"), () => {
            const total = { buildings: 0, districts: 0 };
            for (const city of requirePlayer().Cities.getCities()) {
              const result = repairCity(city);
              total.buildings += result.buildings;
              total.districts += result.districts;
            }
            return t("ALL_SETTLEMENTS", repairMessage(total));
          }]);
        row(t("FINISH_PRODUCTION"), null,
          [t("THIS_ONE"), t("FINISH_PRODUCTION"), () => {
            const city = requireCity();
            city.BuildQueue.completeProduction();
            return inCity(city, t("PRODUCTION_FINISHED"));
          }], null);
        row(t("ADD_POPULATION"), null,
          [t("THIS_ONE"), t("ADD_POPULATION"), () => {
            const city = requireCity();
            city.addRuralPopulation(1);
            return inCity(city, t("ADD_POPULATION"));
          }], null);
        row(t("ADD_RESOURCE_SLOT"), null,
          [t("THIS_ONE"), t("ADD_RESOURCE_SLOT"), () => {
            const city = requireCity();
            city.Resources.addToAssignedResourceCap(1);
            return inCity(city, t("ADD_RESOURCE_SLOT"));
          }], null);
      }
    }
  };

  // How much of the panel must stay on screen, so it can always be grabbed again.
  const KEEP_VISIBLE_X = 160;
  const KEEP_VISIBLE_Y = 60;

  function applyPosition() {
    if (!root || !state.position) {
      return;
    }
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const left = clamp(state.position.left, KEEP_VISIBLE_X - root.offsetWidth, window.innerWidth - KEEP_VISIBLE_X);
    const top = clamp(state.position.top, 0, window.innerHeight - KEEP_VISIBLE_Y);
    root.style.left = `${left}px`;
    root.style.top = `${top}px`;
    root.style.right = "auto";
  }

  /** Same mousedown / window mousemove / window mouseup pattern as fxs-slider. */
  function startDrag(event) {
    if (event.button !== 0 || (event.target.closest && event.target.closest(".cc-corner"))) {
      return;
    }
    const panel = root;
    // offsetLeft/Top ignore the opening animation; getBoundingClientRect does not.
    const offsetX = event.clientX - panel.offsetLeft;
    const offsetY = event.clientY - panel.offsetTop;
    let moved = false;
    const onMove = (moveEvent) => {
      if (root !== panel) {
        stop(); // closed or redrawn while dragging
        return;
      }
      moved = true;
      panel.classList.add("cc-dragging");
      state.position = { left: moveEvent.clientX - offsetX, top: moveEvent.clientY - offsetY };
      applyPosition();
    };
    const stop = () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("mouseup", stop, true);
      panel.classList.remove("cc-dragging");
      if (moved && root === panel) {
        state.position = { left: panel.offsetLeft, top: panel.offsetTop };
        // So the arrow button sends it to the opposite side.
        const side = panel.offsetLeft + panel.offsetWidth / 2 < window.innerWidth / 2 ? "left" : "right";
        savePosition(state.position);
        if (side !== state.side) {
          state.side = side;
          // Gameface has no replaceWith().
          const old = header();
          old.parentNode.replaceChild(buildHeader(), old);
        }
      }
    };
    const header = () => panel.querySelector(".cc-header");
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("mouseup", stop, true);
  }

  /** Shrinks the panel to its title; while placing, the status bar stays visible. */
  function setMinimized(minimized) {
    state.minimized = minimized;
    root.classList.toggle("cc-min", minimized);
    if (!minimized && state.position) {
      // Slide up if needed, so the panel does not open below the screen edge.
      const top = Math.min(state.position.top, window.innerHeight - root.offsetHeight);
      state.position = { left: state.position.left, top: Math.max(0, top) };
      savePosition(state.position);
    }
    applyPosition();
  }

  function buildHeader() {
    const header = el("cc-header");
    header.addEventListener("mousedown", startDrag);
    header.appendChild(el("cc-title", "Cheat Console"));

    const otherSide = state.side === "left" ? "right" : "left";
    const move = clickable("cc-corner", undefined, () => {
      savePosition(null);
      set({ side: otherSide, position: null });
    });
    move.setAttribute("aria-label", t("MOVE"));
    move.setAttribute("data-tooltip-content", t(otherSide === "left" ? "SNAP_LEFT" : "SNAP_RIGHT"));
    move.appendChild(el(`cc-chevron cc-chevron-${otherSide}`));
    header.appendChild(move);

    const minimize = clickable("cc-corner cc-minimize", undefined, () => setMinimized(!state.minimized));
    minimize.setAttribute("aria-label", t("MINIMISE"));
    minimize.setAttribute("data-tooltip-content", t("MINIMISE_TIP"));
    minimize.appendChild(el("cc-min-line"));
    minimize.appendChild(el("cc-min-box"));
    header.appendChild(minimize);

    const close = clickable("cc-corner", undefined, () => toggle(false));
    close.setAttribute("aria-label", t("CLOSE"));
    close.setAttribute("data-tooltip-content", `${t("CLOSE")} (F2)`);
    close.appendChild(el("cc-x cc-x-a"));
    close.appendChild(el("cc-x cc-x-b"));
    header.appendChild(close);
    return header;
  }

  /** What to do next, shown until a cheat has something to report. */
  function tabHint() {
    switch (state.tab) {
      case "resources":
        return state.resourceMode === "map"
          ? t("HINT_RESOURCES_MAP")
          : t("HINT_RESOURCES_EMPIRE");
      case "units":
        return t("HINT_UNITS");
      case "items":
        return t("HINT_ITEMS");
      case "actions":
        return t("HINT_ACTIONS");
      default:
        return t("HINT_EMPIRE");
    }
  }

  function buildTabs() {
    const tabs = el("cc-tabs");
    for (const key of Object.keys(TABS)) {
      const tab = clickable("cc-tab", t(TABS[key].nameKey), () => {
        state.armed = null;
        set({ tab: key, search: "", status: "", statusIsError: false });
      }, state.tab === key);
      tab.appendChild(el("cc-tab-mark"));
      tabs.appendChild(tab);
    }
    return tabs;
  }

  function render(isOpening = false) {
    if (root) {
      stopTyping();
      root.remove();
      root = null;
      footerEl = null;
      statusEl = null;
    }
    armButtons = [];
    searchInput = null;
    searchable = [];
    emptyEl = null;
    hexField = null;
    selectionNotes = [];
    if (!state.open) {
      return;
    }
    root = el(`cc-panel cc-${state.side}${isOpening ? " cc-enter" : ""}${state.minimized ? " cc-min" : ""}`);
    root.appendChild(el("cc-backing"));
    root.appendChild(civBackdrop());
    const inner = el("cc-inner");
    root.appendChild(inner);
    inner.appendChild(buildHeader());
    inner.appendChild(buildTabs());

    const options = el("cc-options");
    const content = el("cc-content");
    try {
      TABS[state.tab].build(options, content);
    } catch (e) {
      state.status = t("TAB_FAILED", e && e.message ? e.message : e);
      state.statusIsError = true;
      console.error(`${LOG} ${state.status}`);
    }
    if (options.hasChildNodes()) {
      inner.appendChild(options);
    }

    // fxs-scrollable is the game's own scroll container.
    const body = el("cc-body");
    const scroll = document.createElement("fxs-scrollable");
    scroll.classList.add("cc-scroll");
    scroll.appendChild(content);
    body.appendChild(scroll);
    inner.appendChild(body);

    footerEl = el("cc-footer");
    statusEl = el("cc-status", state.status || tabHint());
    footerEl.appendChild(statusEl);
    footerEl.appendChild(clickable("cc-btn cc-stop", t("STOP"), () => disarm(t("STOPPED"))));
    footerEl.classList.toggle("cc-error", state.statusIsError);
    inner.appendChild(footerEl);

    document.body.appendChild(root);
    applyPosition();
    refreshArmed();
  }

  function toggle(open = !state.open) {
    state.open = open;
    if (!open) {
      state.armed = null;
    } else if (isMultiplayer()) {
      state.status = t("MULTIPLAYER");
      state.statusIsError = true;
    }
    render(open);
  }

  // ---------------------------------------------------------------- startup

  /**
   * A wand drawn with plain shapes, so no image can fail to load. The ssb classes
   * are the dock's own (panel-sub-system-dock.css): size, round backing and hover.
   */
  function buildDockButton() {
    const button = el("ssb__element ssb__button cc-dock");
    button.appendChild(el("ssb__button-iconbg"));
    button.appendChild(el("ssb__button-iconbg ssb__button-iconbg--hover"));
    const wand = el("cc-wand");
    wand.appendChild(el("cc-wand-stick"));
    for (const n of [1, 2, 3]) {
      const star = el(`cc-star cc-star-${n}`);
      star.appendChild(el("cc-star-a"));
      star.appendChild(el("cc-star-b"));
      wand.appendChild(star);
    }
    button.appendChild(wand);
    button.setAttribute("data-tooltip-content", "Cheat Console (F2)");
    button.addEventListener("click", () => toggle());
    return button;
  }

  /** Adds a button to the top-left dock through the game's official mod slot. */
  async function addDockButton() {
    try {
      const { ModdingRegistry } = await import("/core/ui/modding-registry-handler/modding-registry-handler.js");
      class CheatConsoleDockButton extends Component {
        onAttach() {
          super.onAttach();
          if (this.Root.hasChildNodes()) {
            return;
          }
          this.Root.appendChild(buildDockButton());
        }
      }
      Controls.define(DOCK_TAG, {
        createInstance: CheatConsoleDockButton,
        description: "Opens the Cheat Console"
      });
      ModdingRegistry.add({
        componentTag: DOCK_TAG,
        parentID: "panel-sub-system-dock",
        modSlot: "panel-sub-system-dock-mod-slot"
      });
    } catch (e) {
      console.error(`${LOG} Dock button unavailable, use F2 instead: ${e}`);
    }
  }

  async function loadCursor() {
    try {
      gameCursor = (await import("/core/ui/input/cursor.js")).default;
    } catch (e) {
      console.error(`${LOG} Cursor module unavailable, using fallback: ${e}`);
    }
  }

  const style = document.createElement("style");
  style.textContent = CSS_TEXT;
  document.head.appendChild(style);

  addDockButton();
  loadCursor();

  // F2 can arrive as the key binding from config/input.xml or as a plain browser
  // key event. Listen for both, and ignore the second if one press sends both.
  let lastHotkey = { source: "", time: 0 };
  function onHotkey(source) {
    const time = Date.now();
    if (source !== lastHotkey.source && time - lastHotkey.time < 400) {
      return;
    }
    lastHotkey = { source, time };
    toggle();
  }
  engine.on("InputAction", (name, status) => {
    if (name === ACTION_TOGGLE && status === InputActionStatuses.FINISH) {
      onHotkey("binding");
    }
  });
  window.addEventListener("keydown", (event) => {
    if ((event.code === "F2" || event.keyCode === 113) && !event.repeat) {
      onHotkey("key event");
    }
  }, true);
  engine.on("CitySelectionChanged", (data) => {
    if (data.selected) {
      lastCityId = data.cityID;
    }
    refreshSelectionNotes();
  });

  engine.on("UnitSelectionChanged", refreshSelectionNotes);
  engine.on("UnitMoveComplete", (data) => refillMoves(data.unit));
  engine.on("Combat", (data) => {
    refillMoves(data.attacker);
    resetAfterCombat(data.attacker);
  });

  // Diagnostic: UI.log only keeps errors, hence console.error.
  setTimeout(() => {
    try {
      const id = Input.getActionIdByName(ACTION_TOGGLE);
      const key = id ? Input.getGestureDisplayString(id, 0, InputDeviceType.Keyboard, InputContext.ALL) : "";
      console.error(`${LOG} Hotkey check: action id=${id}, key=${key || "none"}.`);
    } catch (e) {
      console.error(`${LOG} Hotkey check failed: ${e}`);
    }
  }, 3000);
  window.addEventListener("tuner-user-action-a", onMapClick, true);
  window.addEventListener("tuner-user-action-b", onMapRightClick, true);

  console.log(`${LOG} Loaded. Press F2 in game.`);
})();
