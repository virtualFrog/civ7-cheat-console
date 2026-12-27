/**
 * Cheat Console for Civilization VII (written against 1.5.1).
 * Copyright (c) 2026 nevi0. MIT License.
 *
 * The engine calls below are the ones Firaxis uses in its own FireTuner panels:
 *   Base/Platforms/Windows/Config/TunerPanels/*.ltp
 *   Base/modules/base-standard/ui/tuner-input/tuner-input.js
 * If a patch breaks a cheat, look there first for the new call.
 * Only use panels whose CompatibleStates include "App UI", where mods run. Calls from
 * "Tuner" panels or age-transition scripts can crash the game (Age progress did).
 *
 * Game modules are loaded with dynamic import() inside try/catch, so if Firaxis
 * moves one of them the console loses one feature instead of failing to load.
 */
(() => {
  const LOG = "[Cheat Console]";
  const ACTION_TOGGLE = "toggle-cheat-console";
  const DOCK_TAG = "cheat-console-dock-button";
  const VERIFY_DELAY_MS = 1000;

  // Mods share one storage entry by convention, each under its own name, because separate
  // entries have been reported to get in each other's way. Never write it without reading it first.
  const SHARED_SETTINGS_KEY = "modSettings";
  const SETTINGS_NAME = "cheat-console";
  const OLD_POSITION_KEY = "cheat-console-position"; // up to version 3

  function readSharedSettings() {
    const shared = JSON.parse(localStorage.getItem(SHARED_SETTINGS_KEY) || "{}");
    if (!shared || typeof shared !== "object" || Array.isArray(shared)) {
      throw new Error("unexpected format");
    }
    return shared;
  }

  function loadSettings() {
    let saved = {};
    try {
      saved = readSharedSettings()[SETTINGS_NAME] || { position: JSON.parse(localStorage.getItem(OLD_POSITION_KEY)) };
    } catch (e) {
      console.warn(`${LOG} Settings not readable: ${e}`);
    }
    const { position, favourites, saveFirst } = saved;
    const list = (key) => (Array.isArray(favourites?.[key]) ? favourites[key].filter((type) => typeof type === "string") : []);
    return {
      position: position && Number.isFinite(position.left) && Number.isFinite(position.top) ? position : null,
      favourites: { resources: list("resources"), units: list("units"), items: list("items") },
      saveFirst: saveFirst !== false
    };
  }

  const settings = loadSettings();

  function saveSettings() {
    try {
      const shared = readSharedSettings();
      shared[SETTINGS_NAME] = settings;
      localStorage.setItem(SHARED_SETTINGS_KEY, JSON.stringify(shared));
    } catch (e) {
      // Not saved: the settings still hold until the game is reloaded.
      console.warn(`${LOG} Settings not saved: ${e}`);
    }
  }

  function savePosition(position) {
    settings.position = position;
    saveSettings();
  }
  /** Set from /core/ui/input/cursor.js; tells us whether the mouse is over UI. */
  let gameCursor = null;
  let popupQueue = null;

  const state = {
    open: false,
    tab: "resources",
    side: "left",
    position: settings.position, // { left, top } in pixels once dragged, else null
    minimized: false,
    unlimitedMoves: false, // these switches are deliberately off again after every load
    autoReset: false,
    healEveryTurn: false,
    finishEveryTurn: false,
    keepGold: false,
    amount: 1,
    spawnCount: 1, // units per click on the map
    cityAmount: 1, // population and resource slots per click
    claimReach: 3, // tiles from the center
    resourceMode: "empire", // "empire" = add to empire, "map" = place on a tile
    mapMode: "land", // "land", "build" or "events"
    anyBuilding: false, // false = only what the game allows right now
    filters: { resources: "ALL", units: "ALL", items: "ALL", map: "ALL", build: "ALL", events: "ALL" },
    tier: "ALL", // Units tab: "ALL" or a number
    search: "", // cleared when the tab changes
    recipient: null, // who receives gifts and units on Empire and Units: a player id, or null for you
    autoplayTurns: 0, // above 0 while the computer plays
    armed: null, // { kind, type, name } while waiting for a map click
    status: "", // empty shows the hint of the open tab
    statusIsError: false
  };

  let root = null;
  let footerEl = null;
  let statusEl = null;
  /** Buttons that arm placement, so the highlight can move without a re-render. */
  let armButtons = [];
  /** The choices of the autoplay switch, which also moves when the turns are over. */
  let autoplayItems = [];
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

  const SAVE_NAME = "Cheat Console"; // a save of its own, so the player's quicksave stays
  const SAVE_TIMEOUT_MS = 10000; // as in the game's own save screen
  /** The cheat that waits for its save: { label, action, timer }. */
  let waitingForSave = null;

  /** For cheats that change a lot: saves the game, and runs the cheat only once that has worked. */
  function saveThenRun(label, action) {
    if (!settings.saveFirst) {
      run(label, action);
      return;
    }
    run(label, () => {
      if (waitingForSave) {
        throw new Error(t("STILL_SAVING"));
      }
      waitingForSave = { label, action, timer: setTimeout(saveFailed, SAVE_TIMEOUT_MS) };
      let started = false;
      try {
        started = Network.saveGame({
          Location: SaveLocations.LOCAL_STORAGE,
          LocationCategories: SaveLocationCategories.NORMAL,
          Type: GameStateStorage.getGameConfigurationSaveType(),
          ContentType: SaveFileTypes.GAME_STATE,
          Overwrite: true,
          FileName: SAVE_NAME
        });
      } catch (e) {
        console.error(`${LOG} Network.saveGame: ${e}`);
      }
      if (!started) {
        endSave();
        throw new Error(t("SAVE_FAILED", t("SAVE_FIRST")));
      }
      return t("SAVING");
    });
  }

  /**
   * Like saveThenRun, but what the cheat is for is settled at the click: prepare returns the
   * cheat, so selecting something else while the game saves changes nothing.
   */
  function prepareThenRun(label, prepare) {
    let action = null;
    run(label, () => {
      action = prepare();
    });
    if (action) {
      saveThenRun(label, action);
    }
  }

  function endSave() {
    const waiting = waitingForSave;
    clearTimeout(waiting?.timer);
    waitingForSave = null;
    return waiting;
  }

  function saveFailed() {
    endSave();
    setStatus(t("SAVE_FAILED", t("SAVE_FIRST")), true);
  }

  function onSaveComplete(result) {
    // Autosaves and quicksaves report here too.
    if (!waitingForSave || result.options & (SaveLocationCategories.AUTOSAVE | SaveLocationCategories.QUICKSAVE)) {
      return;
    }
    if (result.result !== SerializerResult.RESULT_OK) {
      saveFailed();
      return;
    }
    const { label, action } = endSave();
    setTimeout(() => run(label, action), 0); // after the game's own listeners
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

  /** The civilization chosen with "For:". Falls back to you, for example if it was defeated. */
  function recipient() {
    const player = requirePlayer();
    if (state.recipient === null) {
      return player;
    }
    const other = metPlayers().find(({ id }) => id === state.recipient);
    if (!other) {
      state.recipient = null;
    }
    return other || player;
  }

  /** Starts a message with the leader's name unless the cheat was for you. */
  function forRecipient(player, message) {
    return player.id === localPlayerId() ? message : `${leaderName(player)}: ${message}`;
  }

  const unitCount = (owner) => Players.get(owner)?.Units?.getUnitIds()?.length ?? 0;

  const SPAWN_RADIUS = 3;

  /** The clicked tile, then the nearest empty ones a unit of the same kind can stand on. */
  function spawnTiles(loc, count, owner) {
    const tiles = [loc];
    const seen = new Set([GameplayMap.getIndexFromLocation(loc)]);
    const onWater = !!GameplayMap.isWater(loc.x, loc.y);
    for (let radius = 1; radius <= SPAWN_RADIUS && tiles.length < count; radius++) {
      for (const index of GameplayMap.getPlotIndicesInRadius(loc.x, loc.y, radius)) {
        if (seen.has(index) || tiles.length >= count) {
          continue;
        }
        seen.add(index);
        const spot = GameplayMap.getLocationFromIndex(index);
        const district = Districts.getIdAtLocation(spot);
        const isForeign = district && district.id !== -1 && district.owner !== -1 && district.owner !== owner;
        if (!isForeign && !!GameplayMap.isWater(spot.x, spot.y) === onWater &&
          !GameplayMap.isImpassable(spot.x, spot.y) && !MapUnits.getUnits(spot.x, spot.y)?.length) {
          tiles.push({ x: spot.x, y: spot.y });
        }
      }
    }
    return tiles;
  }

  function spawnUnit(type, name, loc, owner = localPlayerId(), count = 1) {
    const tiles = count > 1 ? spawnTiles(loc, count, owner) : [loc];
    const label = count > 1 ? `${count}x ${name}` : name;
    const before = unitCount(owner);
    for (const tile of tiles) {
      Game.PlayerOperations.sendRequest(localPlayerId(), "CREATE_ELEMENT", {
        Kind: "UNIT",
        Type: type,
        Location: tile,
        Owner: owner,
        IndependentIndex: -1
      });
    }
    // The requests are asynchronous, so check afterwards and fall back to the
    // direct call the game's age-transition script uses.
    setTimeout(() => {
      let spawned = unitCount(owner) - before;
      if (spawned <= 0) {
        spawned = 0;
        for (const tile of tiles) {
          try {
            spawned += Units.create(owner, { Type: type, Location: tile })?.Success ? 1 : 0;
          } catch (e) {
            console.error(`${LOG} Units.create: ${e}`);
          }
        }
      }
      if (spawned >= count) {
        setStatus(t("SPAWNED", label, loc.x, loc.y));
      } else if (spawned) {
        setStatus(t("SPAWNED_SOME", spawned, count, name), true);
      } else {
        setStatus(t("SPAWN_REFUSED", name), true);
      }
    }, VERIFY_DELAY_MS);
    return t("SPAWNING", label);
  }
  /** Removes one unit per click, whoever it belongs to. */
  function removeUnit(loc) {
    const id = MapUnits.getUnits(loc.x, loc.y)?.[0];
    if (!id) {
      throw new Error(t("NO_UNIT_HERE"));
    }
    const unit = Units.get(id);
    const name = unit?.name ? Locale.compose(unit.name) : t("UNIT");
    Game.PlayerOperations.sendRequest(localPlayerId(), "DESTROY_ELEMENT", { Kind: "UNIT", Owner: id.owner, LocalID: id.id });
    setTimeout(() => {
      const removed = !Units.get(id);
      setStatus(removed ? t("UNIT_REMOVED", name, loc.x, loc.y) : t("UNIT_NOT_REMOVED", name), !removed);
    }, VERIFY_DELAY_MS);
    return t("REMOVING_UNIT", name);
  }

  function placeTown(name, loc) {
    checkTile("settlement", null, loc);
    if (GameplayMap.isWater(loc.x, loc.y) || GameInfo.Terrains.lookup(tileType("terrain", loc))?.Impassable) {
      throw new Error(t("TILE_NO_SETTLEMENT"));
    }
    const owner = localPlayerId();
    Game.PlayerOperations.sendRequest(owner, "CREATE_ELEMENT", { Kind: "CITY", Location: loc, Owner: owner });
    setTimeout(() => {
      const placed = Players.get(owner).Cities.getCities()
        .some(({ location }) => location?.x === loc.x && location?.y === loc.y);
      setStatus(placed ? t("PLACED", name, loc.x, loc.y) : t("PLACE_FAILED", name), !placed);
    }, VERIFY_DELAY_MS);
    return t("PLACING", name);
  }

  // ---------------------------------------------------------------- autoplay

  function setAutoplay(turns) {
    if (!turns) {
      Autoplay.setActive(false);
      setTimeout(autoplayEnded, VERIFY_DELAY_MS); // in case the game sends no event
      return t("AUTOPLAY_ENDED");
    }
    if (!state.autoplayTurns) {
      const id = requirePlayer().id;
      Autoplay.setReturnAsPlayer(id);
      Autoplay.setObserveAsPlayer(id);
    }
    Autoplay.setTurns(turns);
    Autoplay.setActive(true);
    state.armed = null;
    state.autoplayTurns = turns;
    refreshArmed();
    return t("AUTOPLAY_RUNNING", turns);
  }

  function autoplayEnded() {
    if (!state.autoplayTurns || Autoplay.isActive) {
      return;
    }
    state.autoplayTurns = 0;
    refreshArmed();
    setStatus(t("AUTOPLAY_ENDED"));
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
    const player = recipient();
    Players.grantYield(player.id, YieldTypes[yieldType], amount);
    return forRecipient(player, `+${amount} ${name}.`);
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

  /** Techs or civics of this Age that are not fully learned yet, as in the tuner's "Grant All". */
  function unlearnedNodes(kind) {
    const player = requirePlayer();
    const trees = kind === "tech" ? [player.Techs.getTreeType()] : player.Culture.getAvailableTrees();
    const treeTypes = new Set();
    const learned = new Set();
    for (const tree of trees) {
      const treeType = GameInfo.ProgressionTrees.lookup(tree)?.ProgressionTreeType;
      if (!treeType) {
        continue;
      }
      treeTypes.add(treeType);
      for (const node of Game.ProgressionTrees.getTree(player.id, tree)?.nodes ?? []) {
        if (node.state === ProgressionTreeNodeState.NODE_STATE_FULLY_UNLOCKED) {
          learned.add(GameInfo.ProgressionTreeNodes.lookup(node.nodeType)?.ProgressionTreeNodeType);
        }
      }
    }
    const nodes = [];
    for (const node of GameInfo.ProgressionTreeNodes) {
      // Repeatable ones such as Future Tech would only push the Age forward.
      if (treeTypes.has(node.ProgressionTree) && !node.Repeatable && !learned.has(node.ProgressionTreeNodeType)) {
        nodes.push(node);
      }
    }
    return nodes;
  }

  /** Techs and civics just granted by a cheat, whose "completed" popups are not wanted. */
  const quietNodes = new Set();
  let quietTimer = null;

  function skipPopups(nodes) {
    nodes.forEach((node) => quietNodes.add(node.ProgressionTreeNodeType));
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => quietNodes.clear(), 3 * VERIFY_DELAY_MS);
  }

  /** The game queues a popup and shows it some frames later, so it can be taken out in between. */
  function removeQuietPopups() {
    if (!quietNodes.size) {
      return;
    }
    const types = new Set(quietNodes);
    // After this event, so the game's own listener has queued its popup.
    setTimeout(() => popupQueue?.closeMatching((popup) =>
      popup.category === "TechCivicPopup" && types.has(popup.node?.ProgressionTreeNodeType)), 0);
  }

  function learnAll(kind) {
    const nodes = unlearnedNodes(kind);
    if (!nodes.length) {
      return t("NOTHING_LEFT");
    }
    skipPopups(nodes);
    for (const node of nodes) {
      Game.PlayerOperations.sendRequest(localPlayerId(), PlayerOperationTypes.GRANT_TREE_NODE, {
        ProgressionTreeNodeType: node.$index,
        FullyUnlock: 1
      });
    }
    setTimeout(() => {
      const left = new Set(unlearnedNodes(kind).map((node) => node.ProgressionTreeNodeType));
      const learned = nodes.filter((node) => !left.has(node.ProgressionTreeNodeType)).length;
      setStatus(learned ? t("LEARNED", learned) : t("LEARN_FAILED"), !learned);
    }, 2 * VERIFY_DELAY_MS);
    return t("LEARNING", nodes.length);
  }

  // ----------------------------------------------------------- Age progress

  const ageProgress = () => [
    Game.AgeProgressManager.getCurrentAgeProgressionPoints(),
    Game.AgeProgressManager.getMaxAgeProgressionPoints()
  ];

  /** "One more turn" games have no Age progress. */
  const hasAgeProgress = () => !Game.AgeProgressManager.isExtendedGame && ageProgress()[1] > 0;

  /**
   * Grants the repeatable Future Tech, whose own effect adds the progress.
   * Do not set the points directly: that call crashes the game when made from a mod.
   */
  function addAgeProgress() {
    const [before, max] = ageProgress();
    if (before >= max) {
      return t("AGE_OVER");
    }
    const player = requirePlayer();
    const tree = GameInfo.ProgressionTrees.lookup(player.Techs.getTreeType())?.ProgressionTreeType;
    const futureTech = [...GameInfo.ProgressionTreeNodes].find((node) => node.Repeatable && node.ProgressionTree === tree);
    if (!futureTech) {
      throw new Error(t("AGE_SAME"));
    }
    skipPopups([futureTech]);
    Game.PlayerOperations.sendRequest(player.id, PlayerOperationTypes.GRANT_TREE_NODE, {
      ProgressionTreeNodeType: futureTech.$index,
      FullyUnlock: 1
    });
    setTimeout(() => {
      const [now] = ageProgress();
      refreshSelectionNotes();
      if (now === before) {
        setStatus(t("AGE_SAME"), true);
      } else {
        setStatus(now >= max ? t("AGE_OVER") : t("AGE_NOW", now, max));
      }
    }, VERIFY_DELAY_MS);
    return `${t("AGE_PROGRESS")} +10...`;
  }

  const GOLD_ARRIVES_MS = 300;
  let upgrading = false;

  /**
   * The game always charges for a purchase, so the price is given first, and taken back
   * if nothing was bought after all. done(worked, reason) is called at the end.
   */
  function buyForFree(id, args, cost, succeeded, done) {
    const treasury = requirePlayer().Treasury;
    const price = Math.max(0, Math.ceil(cost));
    let balanceBefore = null;
    const finish = (worked, reason) => {
      const wasCharged = balanceBefore !== null && treasury.goldBalance <= balanceBefore - price + 1;
      if (!worked && price && !wasCharged) {
        treasury.changeGoldBalance(-price, -1);
      }
      done(worked, reason);
    };
    if (price) {
      treasury.changeGoldBalance(price, -1);
    }
    setTimeout(() => {
      try {
        const check = Game.CityCommands.canStart(id, CityCommandTypes.PURCHASE, args, false);
        if (!check.Success) {
          finish(false, check.FailureReasons?.map((reason) => Locale.compose(reason)).join(" "));
          return;
        }
        balanceBefore = treasury.goldBalance;
        Game.CityCommands.sendRequest(id, CityCommandTypes.PURCHASE, args);
      } catch (e) {
        finish(false, `${e && e.message ? e.message : e}`);
        return;
      }
      waitUntil(succeeded, (worked) => finish(worked));
    }, GOLD_ARRIVES_MS);
  }

  /** The same request as the game's own upgrade button. */
  function upgradeToCity() {
    const city = requireCity();
    if (!city.isTown) {
      throw new Error(t("ALREADY_CITY"));
    }
    if (upgrading) {
      return inCity(city, t("UPGRADING"));
    }
    const id = city.id;
    upgrading = true;
    buyForFree(id, { Directive: OrderTypes.ORDER_TOWN_UPGRADE }, city.Gold?.getTownUpgradeCost() ?? 0,
      () => Cities.get(id)?.isTown === false,
      (worked, reason) => {
        upgrading = false;
        setStatus(inCity(city, worked ? t("UPGRADED") : reason || t("UPGRADE_FAILED")), !worked);
      });
    return inCity(city, t("UPGRADING"));
  }

  // -------------------------------------------------------------- territory

  // Growth ends 3 tiles from the center; the game's own claiming units reach 5.
  const CLAIM_REACHES = [3, 5];
  const CLAIM_PASSES = 12; // a tile may only be accepted once the one before it is owned
  let claiming = false;

  /** Tiles nobody owns within reach of a settlement, nearest first. */
  function freeTiles(city, reach) {
    const tiles = [];
    const seen = new Set();
    for (let radius = 1; radius <= reach; radius++) {
      for (const index of GameplayMap.getPlotIndicesInRadius(city.location.x, city.location.y, radius)) {
        if (seen.has(index)) {
          continue;
        }
        seen.add(index);
        const { x, y } = GameplayMap.getLocationFromIndex(index);
        const district = Districts.getIdAtLocation({ x, y });
        const isBuiltOn = district && district.id !== -1 && district.owner !== -1;
        if (GameplayMap.getOwner(x, y) === -1 && !isBuiltOn) {
          tiles.push({ index, loc: { x, y } });
        }
      }
    }
    return tiles;
  }

  /** Claims every free tile around these settlements. describe turns the result into a message. */
  function claimTiles(cities, reach, describe) {
    if (claiming) {
      return t("CLAIMING");
    }
    const player = requirePlayer();
    const ids = cities.map((city) => city.id);
    const wanted = new Map();
    const tries = new Map(); // "settlement:tile" -> how often it was asked for
    const triesOf = (city, index) => tries.get(`${city.id.id}:${index}`) ?? 0;
    let goldBefore = 0;
    /** Which settlement asks for which tile. If one was refused, the next one in reach has its turn. */
    const plan = () => {
      const claims = new Map();
      for (const city of ids.map((id) => Cities.get(id)).filter(Boolean)) {
        for (const { index, loc } of freeTiles(city, reach)) {
          const other = claims.get(index);
          if (!other || triesOf(city, index) < triesOf(other.city, index)) {
            claims.set(index, { city, loc });
          }
        }
      }
      return claims;
    };
    const askForTiles = (claims) => {
      goldBefore = player.Treasury.goldBalance;
      for (const [index, { city, loc }] of claims) {
        wanted.set(index, loc);
        tries.set(`${city.id.id}:${index}`, triesOf(city, index) + 1);
        try {
          city.purchasePlot(loc);
        } catch (e) {
          console.error(`${LOG} purchasePlot: ${e}`);
        }
      }
    };
    const countClaimed = () =>
      [...wanted.values()].filter(({ x, y }) => GameplayMap.getOwner(x, y) === player.id).length;
    const finish = (claimed) => {
      claiming = false;
      if (!claimed) {
        setStatus(describe(t("CLAIM_FAILED")), true);
      } else if (claimed < wanted.size) {
        setStatus(describe(t("TILES_CLAIMED_SOME", claimed, wanted.size)), true);
      } else {
        setStatus(describe(t("TILES_CLAIMED", claimed)));
      }
    };
    const check = (pass, claimedBefore) => {
      try {
        const claimed = countClaimed();
        // In case the game charged for them. After each pass, so that little else can come between.
        const spent = Math.ceil(goldBefore - player.Treasury.goldBalance);
        if (claimed > claimedBefore && spent > 0) {
          player.Treasury.changeGoldBalance(spent, -1);
        }
        const claims = claimed < wanted.size && pass < CLAIM_PASSES ? plan() : new Map();
        const isWorthIt = claimed > claimedBefore || [...claims].some(([index, { city }]) => !triesOf(city, index));
        if (claims.size && isWorthIt) {
          // The gold just given back has to arrive before it is measured again.
          setTimeout(() => {
            askForTiles(claims);
            setTimeout(() => check(pass + 1, claimed), VERIFY_DELAY_MS);
          }, spent > 0 ? GOLD_ARRIVES_MS : 0);
        } else {
          finish(claimed);
        }
      } catch (e) {
        claiming = false;
        setStatus(t("FAILED", t("CLAIM_TILES"), e && e.message ? e.message : e), true);
      }
    };
    const claims = plan();
    if (!claims.size) {
      return describe(t("NO_FREE_TILES"));
    }
    askForTiles(claims);
    claiming = true;
    setTimeout(() => check(1, 0), VERIFY_DELAY_MS);
    return describe(t("CLAIMING"));
  }
  // ------------------------------------------------------------- every turn

  const GOLD_TO_KEEP = 10000;

  function healAll() {
    const ids = requirePlayer().Units.getUnitIds();
    ids.forEach((id) => Units.setDamage(id, 0));
    return ids.length;
  }

  function finishAllProduction() {
    for (const city of requirePlayer().Cities.getCities()) {
      if (!city.isTown && city.BuildQueue && !city.BuildQueue.isEmpty) {
        city.BuildQueue.completeProduction();
      }
    }
  }

  function fillGold() {
    const treasury = requirePlayer().Treasury;
    const missing = Math.ceil(GOLD_TO_KEEP - treasury.goldBalance);
    if (missing > 0) {
      treasury.changeGoldBalance(missing, -1);
    }
  }

  /** Switches that act when switched on and again at the start of each of your turns. */
  const EVERY_TURN = {
    healEveryTurn: { key: "HEAL_TURN", act: healAll },
    finishEveryTurn: { key: "FINISH_TURN", act: finishAllProduction },
    keepGold: { key: "KEEP_GOLD", act: fillGold }
  };

  function onTurnBegin() {
    if (state.autoplayTurns || isMultiplayer()) {
      return;
    }
    for (const [name, { key, act }] of Object.entries(EVERY_TURN)) {
      if (!state[name]) {
        continue;
      }
      try {
        act();
      } catch (e) {
        setStatus(t("FAILED", t(key), e && e.message ? e.message : e), true);
      }
    }
  }
  // -------------------------------------------------------------- diplomacy

  /** The other major civilizations the player has met. */
  function metPlayers() {
    const player = requirePlayer();
    return Players.getAlive().filter((other) =>
      other.isMajor && other.id !== player.id && player.Diplomacy.hasMet(other.id));
  }

  const leaderName = (other) => Locale.compose(other.leaderName || other.name);
  const relationLevel = (other) => Players.get(other.id).Diplomacy.getRelationshipLevel(localPlayerId());

  function relationNote(other) {
    const diplomacy = Players.get(other.id)?.Diplomacy;
    if (!diplomacy) {
      return "";
    }
    if (diplomacy.isAtWarWith(localPlayerId())) {
      return t("AT_WAR");
    }
    const name = diplomacy.hasAllied(localPlayerId()) ? t("ALLIED") : Locale.compose(diplomacy.getRelationshipLevelName(localPlayerId()));
    return `${name} (${relationLevel(other)})`;
  }

  function changeRelation(other, amount) {
    const before = relationLevel(other);
    requirePlayer().Diplomacy.changeRelationshipLevel(other.id, amount);
    setTimeout(() => {
      const after = relationLevel(other);
      refreshSelectionNotes();
      setStatus(t(after === before ? "RELATION_SAME" : "RELATION_CHANGED", leaderName(other), after), after === before);
    }, VERIFY_DELAY_MS);
    return `${leaderName(other)}: ${amount > 0 ? "+" : ""}${amount}...`;
  }

  /** Asks for war the way the game's own screen does; if that is not allowed, forces it. */
  function declareWar(other) {
    const player = requirePlayer();
    const atWar = () => player.Diplomacy.isAtWarWith(other.id);
    if (atWar()) {
      throw new Error(t("ALREADY_WAR"));
    }
    const args = { Player1: player.id, Player2: other.id, Type: DiplomacyActionTypes.DIPLOMACY_ACTION_DECLARE_WAR };
    if (Game.PlayerOperations.canStart(player.id, PlayerOperationTypes.DECLARE_WAR, args, false).Success) {
      Game.PlayerOperations.sendRequest(player.id, PlayerOperationTypes.DECLARE_WAR, args);
    } else {
      player.Diplomacy.forceDeclareWar(other.id);
    }
    setTimeout(() => {
      refreshSelectionNotes();
      setStatus(t(atWar() ? "WAR_DECLARED" : "WAR_FAILED", leaderName(other)), !atWar());
    }, VERIFY_DELAY_MS);
    return `${t("DECLARE_WAR")}: ${leaderName(other)}...`;
  }

  /**
   * Peace is a deal. Like the tuner's "Enact Open Borders", this sends it as already
   * accepted; if the game does not go along, it is offered and the leader decides.
   */
  function makePeace(other) {
    const player = requirePlayer();
    const atWar = () => player.Diplomacy.isAtWarWith(other.id);
    const deal = { direction: DiplomacyDealDirection.OUTGOING, player1: player.id, player2: other.id };
    const send = (action) => {
      Game.DiplomacyDeals.clearWorkingDeal(deal);
      Game.DiplomacyDeals.addItemToWorkingDeal(deal, {
        type: DiplomacyDealItemTypes.AGREEMENTS,
        agreementType: DiplomacyDealItemAgreementTypes.MAKE_PEACE
      });
      Game.DiplomacyDeals.sendWorkingDeal(deal, action);
    };
    const report = (canOffer) => {
      refreshSelectionNotes();
      if (!atWar()) {
        setStatus(t("PEACE_MADE", leaderName(other)));
      } else if (canOffer) {
        send(DiplomacyDealProposalActions.PROPOSED);
        setTimeout(report, 2 * VERIFY_DELAY_MS, false);
      } else if (Game.DiplomacyDeals.hasPendingDeal(player.id, other.id)) {
        setStatus(t("PEACE_PROPOSED", leaderName(other)));
      } else {
        // The game explains itself, for example "too soon after declaring war".
        const reasons = player.Diplomacy.canMakePeaceWith(other.id)?.FailureReasons ?? [];
        setStatus([t("PEACE_FAILED", leaderName(other)), ...reasons.map((reason) => Locale.compose(reason))].join(" "), true);
      }
    };
    send(DiplomacyDealProposalActions.ACCEPTED);
    setTimeout(report, VERIFY_DELAY_MS, true);
    return t("MAKE_PEACE") + ": " + leaderName(other) + "...";
  }

  function formAlliance(other) {
    const player = requirePlayer();
    const allied = () => player.Diplomacy.hasAllied(other.id);
    if (allied()) {
      throw new Error(t("ALREADY_ALLIED"));
    }
    const args = { Player1: player.id, Player2: other.id, Type: DiplomacyActionTypes.DIPLOMACY_ACTION_FORM_ALLIANCE };
    if (!Game.PlayerOperations.canStart(player.id, PlayerOperationTypes.FORM_ALLIANCE, args, false).Success) {
      throw new Error(t("ALLIANCE_REFUSED"));
    }
    Game.PlayerOperations.sendRequest(player.id, PlayerOperationTypes.FORM_ALLIANCE, args);
    setTimeout(() => {
      refreshSelectionNotes();
      setStatus(t(allied() ? "ALLIANCE_FORMED" : "ALLIANCE_PROPOSED", leaderName(other)));
    }, VERIFY_DELAY_MS);
    return `${t("FORM_ALLIANCE")}: ${leaderName(other)}...`;
  }

  // ------------------------------------------------------------ map editing

  const TILE_KINDS = {
    terrain: { table: "Terrains", key: "TerrainType", prefix: "TERRAIN_", groupKey: "TERRAIN", set: "setTerrain", get: "getTerrainType" },
    biome: { table: "Biomes", key: "BiomeType", prefix: "BIOME_", groupKey: "BIOMES", set: "setBiome", get: "getBiomeType" },
    feature: { table: "Features", key: "FeatureType", prefix: "FEATURE_", groupKey: "FEATURES", set: "setFeature", get: "getFeatureType" }
  };

  /** What a tile has now, for example "TERRAIN_HILL", or undefined. */
  function tileType(kind, loc) {
    const { table, key, get } = TILE_KINDS[kind];
    return GameInfo[table].lookup(GameplayMap[get](loc.x, loc.y))?.[key];
  }

  const isNaturalWonder = (featureType) => !!GameInfo.Feature_NaturalWonders?.lookup(featureType);
  const isWaterFeature = (def) => def.FeatureClassType === "FEATURE_CLASS_AQUATIC" || def.FeatureType === "FEATURE_ICE";

  /** Refuses edits that could leave the running game in a state it never creates itself. */
  function checkTile(kind, def, loc) {
    const feature = tileType("feature", loc);
    if ((feature && isNaturalWonder(feature)) || tileType("terrain", loc) === "TERRAIN_NAVIGABLE_RIVER") {
      throw new Error(t("TILE_SPECIAL"));
    }
    const district = Districts.getIdAtLocation(loc);
    if (district && district.owner !== -1 && district.id !== -1) {
      throw new Error(t("TILE_BUILT"));
    }
    if (!def) {
      return; // only removing a feature
    }
    const needsWater = kind === "terrain" ? !!def.Water : kind === "feature" && isWaterFeature(def);
    if (needsWater !== !!GameplayMap.isWater(loc.x, loc.y)) {
      throw new Error(t("TILE_WATER"));
    }
    if (def.Impassable && MapUnits.getUnits(loc.x, loc.y)?.length) {
      throw new Error(t("TILE_OCCUPIED"));
    }
  }

  function editTile(kind, type, name, loc) {
    const { table, set } = TILE_KINDS[kind];
    const def = GameInfo[table].lookup(type);
    checkTile(kind, def, loc);
    if (kind === "terrain" && def.Impassable) {
      WorldBuilder.MapPlots.setFeature(FeatureTypes.NO_FEATURE, loc); // no forest on a mountain
    }
    WorldBuilder.MapPlots[set](type, loc);
    setTimeout(() => {
      const worked = tileType(kind, loc) === type;
      if (worked && kind === "feature" && isVolcano(loc)) {
        try {
          wakeVolcano(GameplayMap.getIndexFromLocation(loc));
        } catch (e) {
          console.error(`${LOG} Volcano not woken: ${e}`);
        }
      }
      setStatus(worked ? t("PLACED", name, loc.x, loc.y) : t("PLACE_FAILED", name), !worked);
    }, VERIFY_DELAY_MS);
    return t("PLACING", name);
  }

  function removeFeature(loc) {
    checkTile("feature", null, loc);
    WorldBuilder.MapPlots.setFeature(FeatureTypes.NO_FEATURE, loc);
    return t("FEATURE_REMOVED", loc.x, loc.y);
  }

  // -------------------------------------------------- buildings and wonders

  const POLL_MS = 200;
  const BUILD_TIMEOUT_MS = 5000;
  const NOT_PLACEABLE = ["BUILDING_PALACE", "BUILDING_CITY_HALL"]; // come with the settlement
  const BUILDINGS_PER_DISTRICT = 2;
  const sameTile = (a, b) => a?.x === b?.x && a?.y === b?.y;
  const constructibleType = (type) => GameInfo.Constructibles.lookup(type)?.ConstructibleType;
  /** Only one order at a time, so the queue is never changed by two of them. */
  let building = false;

  /** Asks again and again until check() is true or time runs out. */
  function waitUntil(check, done, timeout = BUILD_TIMEOUT_MS) {
    const end = Date.now() + timeout;
    const ask = () => {
      let worked = false;
      try {
        worked = check();
      } catch (e) {
        console.error(`${LOG} ${e}`);
        done(false);
        return;
      }
      if (worked || Date.now() >= end) {
        done(worked);
      } else {
        setTimeout(ask, POLL_MS);
      }
    };
    setTimeout(ask, POLL_MS);
  }

  function isBuilt(type, loc) {
    return (MapConstructibles.getConstructibles(loc.x, loc.y) ?? []).some((id) => {
      const found = Constructibles.getByComponentID(id);
      return found && found.complete !== false && constructibleType(found.type) === type;
    });
  }

  /** The game's own check. Towns cannot produce buildings, only buy them. */
  function askToBuild(city, args) {
    return city.isTown
      ? Game.CityCommands.canStart(city.id, CityCommandTypes.PURCHASE, args, false)
      : Game.CityOperations.canStart(city.id, CityOperationTypes.BUILD, args, false);
  }

  /** Tiles from the game's answer; repairs and moves are something else. */
  function tilesOf(result, city, type) {
    if (!result || result.RepairDamaged || result.MoveToNewLocation || result.InQueue) {
      return [];
    }
    const tiles = [...(result.Plots ?? []), ...(result.ExpandUrbanPlots ?? [])];
    // Too little gold is no reason, because the price is given. The game checks the tile again when buying.
    const lacksOnlyGold = city.isTown && result.InsufficientFunds && !result.Locked && (result.NeededUnlock ?? -1) === -1;
    return tiles.length || !lacksOnlyGold ? tiles : freeTilesIn(city, GameInfo.Constructibles.lookup(type));
  }

  /** Where the game allows this right now: tile index and the settlement that builds it. */
  function allowedTiles(type) {
    const tiles = new Map();
    const args = { ConstructibleType: Database.makeHash(type) };
    for (const city of requirePlayer().Cities.getCities()) {
      for (const index of tilesOf(askToBuild(city, args), city, type)) {
        if (!tiles.has(index)) {
          tiles.set(index, city.id);
        }
      }
    }
    return tiles;
  }

  /** Types that at least one of your settlements could build now. */
  function allowedTypes() {
    const types = new Set();
    for (const city of requirePlayer().Cities.getCities()) {
      const answers = city.isTown
        ? Game.CityCommands.canStartQuery(city.id, CityCommandTypes.PURCHASE, CityQueryType.Constructible)
        : Game.CityOperations.canStartQuery(city.id, CityOperationTypes.BUILD, CityQueryType.Constructible);
      for (const { index, result } of answers ?? []) {
        if (tilesOf(result, city, index).length) {
          types.add(constructibleType(index));
        }
      }
    }
    return types;
  }

  function endBuilding(type, name, loc, worked, comesLater = false) {
    building = false;
    if (worked) {
      setStatus(t("PLACED", name, loc.x, loc.y));
    } else if (comesLater) {
      setStatus(t("BUILT_NEXT_TURN", name));
    } else {
      setStatus(t("BUILD_FAILED", name), true);
    }
    showTargets(true);
  }

  function startBuilding(order) {
    building = true;
    try {
      order();
    } catch (e) {
      building = false;
      throw e;
    }
  }

  /** By the rules: an order like any other, moved to the front of the queue and finished at once. */
  function build(type, name, loc) {
    const id = allowedTiles(type).get(GameplayMap.getIndexFromLocation(loc));
    if (!id) {
      throw new Error(t("TILE_NOT_ALLOWED"));
    }
    if (building) {
      throw new Error(t("STILL_BUILDING"));
    }
    const city = Cities.get(id);
    const args = { ConstructibleType: Database.makeHash(type), X: loc.x, Y: loc.y };
    if (city.isTown) {
      const price = askToBuild(city, args).Cost ?? city.Gold?.getBuildingPurchaseCost(YieldTypes.YIELD_GOLD, type) ?? 0;
      startBuilding(() =>
        buyForFree(id, args, price, () => isBuilt(type, loc), (worked) => endBuilding(type, name, loc, worked)));
      return t("PLACING", name);
    }
    let wasMoved = false;
    let wasCompleted = false;
    const placeInQueue = () => Cities.get(id).BuildQueue.getQueue().findIndex((item) =>
      constructibleType(item.constructibleType) === type && sameTile(item.location, loc));
    startBuilding(() => Game.CityOperations.sendRequest(id, CityOperationTypes.BUILD, args));
    waitUntil(() => {
      if (isBuilt(type, loc)) {
        return true;
      }
      const at = placeInQueue();
      if (at === 0 && !wasCompleted) {
        wasCompleted = true;
        Cities.get(id).BuildQueue.completeProduction();
      } else if (at > 0 && !wasMoved) {
        wasMoved = true;
        Game.CityOperations.sendRequest(id, CityOperationTypes.BUILD, {
          InsertMode: CityOperationsParametersValues.MoveTo,
          QueueSourceLocation: at,
          QueueDestinationLocation: 0
        });
      }
      return false;
    }, (worked) => {
      if (!worked && !wasCompleted) {
        try {
          const at = placeInQueue();
          if (at >= 0) {
            Game.CityOperations.sendRequest(id, CityOperationTypes.BUILD, {
              InsertMode: CityOperationsParametersValues.RemoveAt,
              QueueLocation: at
            });
          }
        } catch (e) {
          console.error(`${LOG} Order not removed: ${e}`);
        }
      }
      endBuilding(type, name, loc, worked, wasCompleted);
    });
    return t("PLACING", name);
  }

  const isFullTile = (type) => [...(GameInfo.TypeTags ?? [])].some(({ Type, Tag }) => Type === type && Tag === "FULL_TILE");

  /** A wonder exists once in the world, a building once per settlement. Walls once per district, see districtFor. */
  function existsAlready(def, city) {
    if (def.ExistingDistrictOnly) {
      return false;
    }
    const cities = def.ConstructibleClass === "WONDER"
      ? Players.getAlive().flatMap((player) => player.Cities?.getCities() ?? [])
      : [city];
    return cities.some((one) => one.Constructibles?.hasConstructible(def.ConstructibleType, false));
  }

  /**
   * Without the rules the game checks nothing, so this refuses what it could never have:
   * wrong terrain, a third building in a district, a wonder on top of something.
   * Returns the district type to create first, "" if there is one already, or null if it does not fit.
   */
  function districtFor(def, loc) {
    const terrain = tileType("terrain", loc);
    const terrains = [...(GameInfo.Constructible_ValidTerrains ?? [])]
      .filter(({ ConstructibleType }) => ConstructibleType === def.ConstructibleType)
      .map(({ TerrainType }) => TerrainType);
    const isPlainLand = !GameplayMap.isWater(loc.x, loc.y) && !GameplayMap.isImpassable(loc.x, loc.y) &&
      terrain !== "TERRAIN_NAVIGABLE_RIVER" && (def.RiverPlacement !== "RIVER" || GameplayMap.isRiver(loc.x, loc.y));
    const feature = tileType("feature", loc);
    if (!(terrains.length ? terrains.includes(terrain) : isPlainLand) || (feature && isNaturalWonder(feature)) ||
      GameplayMap.getResourceType(loc.x, loc.y) !== ResourceTypes.NO_RESOURCE) {
      return null;
    }
    const district = Districts.getAtLocation(loc);
    if (def.ConstructibleClass === "WONDER") {
      return district ? null : "DISTRICT_WONDER";
    }
    if (!district) {
      return def.ExistingDistrictOnly ? null : "DISTRICT_URBAN";
    }
    if (!["DISTRICT_CITY_CENTER", "DISTRICT_URBAN"].includes(GameInfo.Districts.lookup(district.type)?.DistrictType)) {
      return null;
    }
    const present = (district.getConstructibleIds() ?? [])
      .map((id) => GameInfo.Constructibles.lookup(Constructibles.getByComponentID(id)?.type))
      .filter(Boolean);
    if (def.ExistingDistrictOnly) {
      return present.some((other) => other.ConstructibleType === def.ConstructibleType) ? null : "";
    }
    const taken = present.filter((other) => !other.ExistingDistrictOnly);
    const isFull = taken.length >= BUILDINGS_PER_DISTRICT || taken.some((other) => isFullTile(other.ConstructibleType)) ||
      (taken.length > 0 && isFullTile(def.ConstructibleType));
    return isFull ? null : "";
  }

  function freeTilesIn(city, def) {
    return existsAlready(def, city) ? [] : city.getPurchasedPlots().filter((index) =>
      districtFor(def, GameplayMap.getLocationFromIndex(index)) !== null);
  }

  function freeTilesFor(type) {
    const def = GameInfo.Constructibles.lookup(type);
    return requirePlayer().Cities.getCities().flatMap((city) => freeTilesIn(city, def));
  }

  /** Without the rules, as the game's own developer panel does it. */
  function forceBuild(type, name, loc) {
    if (building) {
      throw new Error(t("STILL_BUILDING"));
    }
    const def = GameInfo.Constructibles.lookup(type);
    const cityId = MapCities.getCity(loc.x, loc.y);
    const city = cityId && cityId.owner === localPlayerId() ? Cities.get(cityId) : null;
    const newDistrict = city && !existsAlready(def, city) ? districtFor(def, loc) : null;
    if (newDistrict === null) {
      throw new Error(t("TILE_NOT_ALLOWED"));
    }
    const create = (kind, elementType, more) => Game.PlayerOperations.sendRequest(localPlayerId(), "CREATE_ELEMENT", {
      Kind: kind, Type: elementType, Location: loc, Parent: city.id, Owner: city.owner, ...more
    });
    const finish = (worked) => {
      try {
        const district = Districts.getAtLocation(loc);
        if (!worked && newDistrict && district && !district.getConstructibleIds()?.length) {
          // Do not leave an empty district behind.
          const { owner, id } = Districts.getIdAtLocation(loc);
          Game.PlayerOperations.sendRequest(localPlayerId(), "DESTROY_ELEMENT", { Kind: "DISTRICT", Owner: owner, LocalID: id });
        }
      } catch (e) {
        console.error(`${LOG} District not removed: ${e}`);
      }
      endBuilding(type, name, loc, worked);
    };
    const addBuilding = () => {
      create("CONSTRUCTIBLE", type, { Progress: 100 });
      waitUntil(() => isBuilt(type, loc), finish);
    };
    if (!newDistrict) {
      startBuilding(addBuilding);
      return t("PLACING", name);
    }
    startBuilding(() => create("DISTRICT", newDistrict));
    waitUntil(() => !!Districts.getAtLocation(loc), (hasDistrict) => {
      try {
        if (hasDistrict) {
          addBuilding();
          return;
        }
      } catch (e) {
        console.error(`${LOG} ${e}`);
      }
      finish(false);
    });
    return t("PLACING", name);
  }

  // ----------------------------------------------- disasters and discoveries

  const EVENT_KEYS = { FLOODPLAIN: "FLOODS", VOLCANO: "ERUPTIONS", STORM: "STORMS" };
  /** Tiles of the disasters the game has reported, to tell whether one really happened. */
  const eventsSeen = [];

  const isExplored = (loc) => GameplayMap.getRevealedState(localPlayerId(), loc.x, loc.y) !== RevealedStates.HIDDEN;

  /** Every tile you have explored that passes the check. */
  function exploredTiles(fits) {
    const tiles = [];
    for (let index = 0; index < GameplayMap.getPlotCount(); index++) {
      const loc = GameplayMap.getLocationFromIndex(index);
      if (isExplored(loc) && fits(loc)) {
        tiles.push(index);
      }
    }
    return tiles;
  }

  /** Each kind of storm keeps to one kind of ground: dust storms to desert, hurricanes to the sea. */
  const isStormGround = (def, loc) => !def.BiomeType || tileType("biome", loc) === def.BiomeType;

  /** Floods need a river with a name, because that is how the game is told which one. */
  function floodableRivers() {
    const rivers = [];
    for (let i = 0; i < MapRivers.numRivers; i++) {
      const id = MapRivers.getRiverIDByIndex(i);
      const river = id > 0 ? MapRivers.getRiver(id) : null;
      const named = river?.isFloodable ? GameInfo.NamedRivers.lookup(river.type) : null;
      if (named) {
        rivers.push({ id, river: named.$index, plots: [...(MapRivers.getRiverPlots(id) ?? [])] });
      }
    }
    return rivers;
  }

  const isVolcano = (loc) => !!GameplayMap.isVolcano(loc.x, loc.y);

  /** The game's own entry for the volcano on this tile, if it keeps one. */
  function volcanoType(plotIndex) {
    for (let i = 0; i < MapFeatures.numVolcanoes; i++) {
      if (MapFeatures.getVolcanoIDByIndex(i) === plotIndex) {
        return MapFeatures.getVolcanoTypeByIndex(i);
      }
    }
    return null;
  }

  /**
   * Volcanoes go by their name, which they get when somebody discovers them. One placed on
   * explored land has none, so it is woken by its tile. Only then can it erupt.
   */
  function wakeVolcano(plotIndex) {
    if (MapFeatures.isVolcanoActiveAt(plotIndex)) {
      return;
    }
    if (typeof MapFeatures.setVolcanoActiveAt === "function") {
      MapFeatures.setVolcanoActiveAt(plotIndex, true);
    }
    const type = volcanoType(plotIndex);
    if (!MapFeatures.isVolcanoActiveAt(plotIndex) && type && MapFeatures.getVolcanoIDByType(type) === plotIndex) {
      MapFeatures.setVolcanoActive(type, true);
    }
  }

  function erupt(eventType, name, loc) {
    const plotIndex = GameplayMap.getIndexFromLocation(loc);
    if (!isVolcano(loc)) {
      throw new Error(t("NEEDS_VOLCANO"));
    }
    wakeVolcano(plotIndex);
    // Volcanoes that are natural wonders have an eruption of their own.
    const feature = tileType("feature", loc);
    const own = [...GameInfo.RandomEvents].find(({ NaturalWonder }) => NaturalWonder && NaturalWonder === feature);
    const event = { eventType: own ? own.RandomEventType : eventType, plotIndex };
    const type = volcanoType(plotIndex);
    // A type that leads to another tile would make that volcano erupt instead.
    const ways = type && MapFeatures.getVolcanoIDByType(type) === plotIndex ? [{ ...event, volcano: type }, event] : [event];
    const seenBefore = eventsSeen.length;
    // It may still be erupting from before, so only a change counts.
    const infoNow = () => MapFeatures.getVolcanoEruptionInfoAt(plotIndex);
    const summary = (info) => `${info?.isErupting} ${info?.severity} ${info?.turnsRemaining}`;
    const summaryBefore = summary(infoNow());
    const happened = () => (!!infoNow()?.isErupting && summary(infoNow()) !== summaryBefore) ||
      eventsSeen.slice(seenBefore).some((tile) => sameTile(tile, loc));
    const attempt = () => {
      Game.RandomEvents.applyEvent(ways.shift());
      waitUntil(happened, (worked) => {
        if (!worked && ways.length) {
          try {
            attempt();
            return;
          } catch (e) {
            console.error(`${LOG} ${e}`);
          }
        }
        if (!worked) {
          console.error(`${LOG} Volcano ${plotIndex}: ${JSON.stringify({
            type,
            active: MapFeatures.isVolcanoActiveAt(plotIndex),
            byTile: typeof MapFeatures.setVolcanoActiveAt,
            volcanoes: MapFeatures.numVolcanoes,
            seen: eventsSeen.slice(seenBefore)
          })}`);
        }
        setStatus(worked ? t("EVENT_STARTED", name, loc.x, loc.y) : t("EVENT_FAILED", name), !worked);
      }, 2 * VERIFY_DELAY_MS);
    };
    attempt();
    return `${name}...`;
  }
  function startEvent(type, name, loc) {
    const plotIndex = GameplayMap.getIndexFromLocation(loc);
    const def = GameInfo.RandomEvents.lookup(type);
    if (!isExplored(loc)) {
      throw new Error(t("TILE_NOT_ALLOWED"));
    }
    if (def.EffectOperatorType === "VOLCANO") {
      return erupt(type, name, loc);
    }
    const event = { eventType: type, plotIndex };
    let happened;
    if (def.EffectOperatorType === "FLOODPLAIN") {
      const target = floodableRivers().find(({ plots }) => plots.includes(plotIndex));
      if (!target) {
        throw new Error(t("NEEDS_RIVER"));
      }
      event.river = target.river;
      const wasFlooded = MapRivers.getRiver(target.id)?.isFlooded;
      happened = () => !wasFlooded && !!MapRivers.getRiver(target.id)?.isFlooded;
    } else {
      if (!isStormGround(def, loc)) {
        throw new Error(t("TILE_NOT_ALLOWED"));
      }
      const before = MapStorms.numActiveStorms;
      happened = () => MapStorms.numActiveStorms > before;
    }
    const seenBefore = eventsSeen.length;
    Game.RandomEvents.applyEvent(event);
    waitUntil(() => eventsSeen.length > seenBefore || happened(), (worked) => {
      setStatus(worked ? t("EVENT_STARTED", name, loc.x, loc.y) : t("EVENT_FAILED", name), !worked);
    }, 2 * VERIFY_DELAY_MS);
    return `${name}...`;
  }
  /** Discoveries of this Age that belong on land. */
  function discoveryTypes() {
    const age = GameInfo.Ages.lookup(Game.age)?.AgeType;
    return [...GameInfo.NarrativeStories].filter((story) =>
      story.UIActivation === "DISCOVERY" && story.Activation === "AUTO" && !story.NarrativeStoryType.includes("BASE") &&
      (!story.Age || story.Age === age) && !/COAST|SHIPWRECK/.test(story.Queue ?? "")
    ).map((story) => story.NarrativeStoryType);
  }

  function canHoldDiscovery(loc) {
    if (GameplayMap.isWater(loc.x, loc.y) || GameplayMap.isImpassable(loc.x, loc.y) || GameplayMap.getOwner(loc.x, loc.y) !== -1 ||
      GameplayMap.getResourceType(loc.x, loc.y) !== ResourceTypes.NO_RESOURCE || MapConstructibles.getConstructibles(loc.x, loc.y)?.length) {
      return false;
    }
    const feature = tileType("feature", loc);
    const district = Districts.getIdAtLocation(loc);
    return tileType("terrain", loc) !== "TERRAIN_NAVIGABLE_RIVER" && !(feature && isNaturalWonder(feature)) &&
      !(district && district.owner !== -1 && district.id !== -1);
  }

  function placeDiscovery(name, loc) {
    if (!canHoldDiscovery(loc)) {
      throw new Error(t("TILE_NO_DISCOVERY"));
    }
    const count = () => MapConstructibles.getConstructibles(loc.x, loc.y)?.length ?? 0;
    const types = discoveryTypes();
    if (!types.length) {
      throw new Error(t("NO_DISCOVERIES"));
    }
    const type = types[Math.floor(Math.random() * types.length)];
    MapConstructibles.addDiscoveryType(Database.makeHash(type), loc.x, loc.y);
    waitUntil(() => count() > 0, (worked) => {
      showTargets(true);
      setStatus(worked ? t("PLACED", name, loc.x, loc.y) : t("PLACE_FAILED", name), !worked);
    }, 2 * VERIFY_DELAY_MS);
    return t("PLACING", name);
  }

  // -------------------------------------------------------- highlighted tiles

  const HIGHLIGHT_LAYER = 4; // PLOT_HIGHLIGHT in the game's utilities-overlay.js
  const HIGHLIGHT_COLOR = { x: 0.8, y: 0.62, z: 0.2, w: 0.55 };
  let tileOverlay = null;
  let highlightedFor = null;

  /** Tiles that the armed cheat accepts, or null if it is not limited to some. */
  function targetTiles({ kind, type }) {
    if (kind === "build") {
      return [...allowedTiles(type).keys()];
    }
    if (kind === "forceBuild") {
      return freeTilesFor(type);
    }
    if (kind === "discovery") {
      return exploredTiles(canHoldDiscovery);
    }
    if (kind !== "event") {
      return null;
    }
    const def = GameInfo.RandomEvents.lookup(type);
    if (def.EffectOperatorType === "FLOODPLAIN") {
      return floodableRivers().flatMap(({ plots }) => plots).filter((index) => isExplored(GameplayMap.getLocationFromIndex(index)));
    }
    return exploredTiles(def.EffectOperatorType === "VOLCANO" ? isVolcano : (loc) => isStormGround(def, loc));
  }

  function showTargets(again = false) {
    if (!again && highlightedFor === state.armed) {
      return;
    }
    highlightedFor = state.armed;
    let tiles = null;
    try {
      tiles = state.armed && targetTiles(state.armed);
      tileOverlay?.clearAll();
      if (tiles?.length) {
        tileOverlay = tileOverlay || WorldUI.createOverlayGroup("CheatConsoleTiles", HIGHLIGHT_LAYER);
        tileOverlay.addPlotOverlay().addPlots(tiles, { fillColor: HIGHLIGHT_COLOR });
      }
    } catch (e) {
      console.error(`${LOG} Tiles not highlighted: ${e}`);
    }
    if (tiles && !tiles.length && !again) {
      setStatus(t("NO_TILE_FITS", state.armed.name), true);
    }
  }

  // ------------------------------------------------------ removing settlements

  /** Checks the settlement at once and returns the cheat that removes it. */
  function removeSettlement() {
    const city = requireCity();
    if (city.owner !== localPlayerId()) {
      throw new Error(t("SELECT_CITY"));
    }
    if (city.isCapital) {
      throw new Error(t("IS_CAPITAL"));
    }
    const id = city.id;
    const name = Locale.compose(city.name);
    return () => {
      Game.PlayerOperations.sendRequest(localPlayerId(), "DESTROY_ELEMENT", { Kind: "CITY", Owner: id.owner, LocalID: id.id });
      waitUntil(() => !Cities.get(id), (worked) => {
        if (worked && lastCityId?.id === id.id) {
          lastCityId = null;
        }
        refreshSelectionNotes();
        setStatus(worked ? t("SETTLEMENT_REMOVED", name) : t("UNIT_NOT_REMOVED", name), !worked);
      }, 2 * VERIFY_DELAY_MS);
      return t("REMOVING_UNIT", name);
    };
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
    if (!state.autoReset || state.autoplayTurns || !unitId || unitId.owner !== localPlayerId() || isMultiplayer()) {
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
    if (!state.unlimitedMoves || state.autoplayTurns || !unitId || unitId.owner !== localPlayerId() || isMultiplayer()) {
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
    // The highlighted footer with its Stop button serves placing and autoplay alike.
    footerEl?.classList.toggle("cc-placing", !!state.armed || state.autoplayTurns > 0);
    for (const { node, turns } of autoplayItems) {
      node.classList.toggle("cc-on", state.autoplayTurns === turns);
    }
    for (const { node, kind, type } of armButtons) {
      node.classList.toggle("cc-on", state.armed?.kind === kind && state.armed?.type === type);
    }
    showTargets();
  }

  function isOverUi() {
    if (gameCursor) {
      return gameCursor.isOnUI;
    }
    return !!(root && root.matches(":hover"));
  }

  const SAVE_BEFORE = ["forceBuild", "event"]; // what the game itself would not have done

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
    (SAVE_BEFORE.includes(kind) ? saveThenRun : run)(name, () => {
      if (kind === "unit") {
        const player = recipient();
        return forRecipient(player, spawnUnit(type, name, loc, player.id, state.spawnCount));
      }
      if (kind === "removeUnit") {
        return removeUnit(loc);
      }
      if (kind === "settlement") {
        return placeTown(name, loc);
      }
      if (kind === "build") {
        return build(type, name, loc);
      }
      if (kind === "forceBuild") {
        return forceBuild(type, name, loc);
      }
      if (kind === "event") {
        return startEvent(type, name, loc);
      }
      if (kind === "discovery") {
        return placeDiscovery(name, loc);
      }
      if (kind === "resource") {
        return placeResource(type, name, loc);
      }
      if (kind === "clearFeature") {
        return removeFeature(loc);
      }
      if (TILE_KINDS[kind]) {
        return editTile(kind, type, name, loc);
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

  /**
   * Finds the upgrade line of a unit, named after its first unit (Phalanx: Warrior),
   * and the base line that a civilization's unique line stands in for (Hoplite: Warrior).
   */
  function unitLineFinder() {
    const previous = new Map();
    for (const { Unit, UpgradeUnit } of GameInfo.UnitUpgrades ?? []) {
      previous.set(UpgradeUnit, Unit);
    }
    const replaced = new Map();
    for (const { CivUniqueUnitType, ReplacesUnitType } of GameInfo.UnitReplaces ?? []) {
      replaced.set(CivUniqueUnitType, ReplacesUnitType);
    }
    const firstOf = (type) => {
      const seen = new Set();
      while (previous.has(type) && !seen.has(type)) {
        seen.add(type);
        type = previous.get(type);
      }
      return type;
    };
    return (type) => {
      const line = firstOf(type);
      return { line, base: replaced.has(line) ? firstOf(replaced.get(line)) : line };
    };
  }

  const FORMATION_ORDER = ["LAND_COMBAT", "NAVAL", "AIR", "COMMAND", "CIVILIAN", "SUPPORT"].map((name) => `FORMATION_CLASS_${name}`);

  /** Upgrade lines from first to last tier, each followed by the unique lines that replace it. */
  function unitEntries() {
    const findLine = unitLineFinder();
    const position = new Map(); // the game lists its units in a sensible order
    const entries = [];
    for (const def of GameInfo.Units) {
      position.set(def.UnitType, position.size);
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
        iconArgs: [def.UnitType, "UNIT_FLAG"],
        ...findLine(def.UnitType)
      });
    }
    const formation = ({ group }) => (FORMATION_ORDER.indexOf(group) + 1) || FORMATION_ORDER.length + 1;
    const sortKey = (entry) => [
      entry.tier > 0 ? 0 : 1,
      formation(entry),
      position.get(entry.base) ?? position.size,
      entry.line === entry.base ? 0 : 1,
      position.get(entry.line) ?? position.size,
      entry.tier || 0
    ];
    const keys = new Map(entries.map((entry) => [entry, sortKey(entry)]));
    return entries.sort((a, b) => {
      const left = keys.get(a);
      const right = keys.get(b);
      const at = left.findIndex((value, index) => value !== right[index]);
      return at < 0 ? byName(a, b) : left[at] - right[at];
    });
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

  /** Terrain colours, as there are no icons for these. */
  const TILE_COLORS = {
    TERRAIN_FLAT: "#a9c46c", TERRAIN_HILL: "#b98f5c", TERRAIN_MOUNTAIN: "#c2c4cc", TERRAIN_COAST: "#6fb7d6", TERRAIN_OCEAN: "#4a78b8",
    BIOME_GRASSLAND: "#8fbf5a", BIOME_PLAINS: "#d3bf62", BIOME_TROPICAL: "#3f9f6b", BIOME_DESERT: "#e3c98a", BIOME_TUNDRA: "#b7c8cc",
    FEATURE_CLASS_VEGETATED: "#5fa35a", FEATURE_CLASS_WET: "#5aa39a", FEATURE_CLASS_AQUATIC: "#5f9fd0",
    FEATURE_ICE: "#d5e6f0", FEATURE_VOLCANO: "#d0694a"
  };

  /** Leaves out what depends on neighbouring tiles: rivers, floodplains, natural wonders. */
  function mapEntries() {
    const entries = [
      { kind: "settlement", type: "TOWN", name: t("TOWN"), group: "SETTLEMENTS", groupName: t("SETTLEMENTS"), color: "#d9b77a" }
    ];
    for (const [kind, { table, key, prefix, groupKey }] of Object.entries(TILE_KINDS)) {
      const ofKind = [];
      for (const def of GameInfo[table]) {
        const type = def[key];
        if (type === "TERRAIN_NAVIGABLE_RIVER" || type === "BIOME_MARINE" || type.includes("FLOODPLAIN") ||
          (kind === "feature" && isNaturalWonder(type))) {
          continue;
        }
        ofKind.push({
          kind,
          type,
          name: displayName(def.Name, type, prefix),
          group: groupKey,
          groupName: t(groupKey),
          color: TILE_COLORS[type] || TILE_COLORS[def.FeatureClassType] || "#8c7e62"
        });
      }
      entries.push(...numberDuplicates(ofKind).sort(byName));
    }
    return entries;
  }

  function buildEntries() {
    const types = state.anyBuilding ? null : allowedTypes();
    const entries = [];
    for (const def of GameInfo.Constructibles) {
      const type = def.ConstructibleType;
      const isWonder = def.ConstructibleClass === "WONDER";
      if ((!isWonder && def.ConstructibleClass !== "BUILDING") || NOT_PLACEABLE.includes(type) || (types && !types.has(type))) {
        continue;
      }
      entries.push({
        kind: types ? "build" : "forceBuild",
        type,
        name: displayName(def.Name, type, /^(BUILDING|WONDER)_/),
        group: def.ConstructibleClass,
        groupName: t(isWonder ? "WONDERS" : "BUILDINGS"),
        iconArgs: [type]
      });
    }
    return entries.sort(byName);
  }

  function eventEntries() {
    const entries = [
      { kind: "discovery", type: "DISCOVERY", name: t("DISCOVERY"), group: "DISCOVERY", groupName: t("DISCOVERY"), color: "#e0bf6e" }
    ];
    const operators = Object.keys(EVENT_KEYS);
    const events = [...GameInfo.RandomEvents].filter((def) => EVENT_KEYS[def.EffectOperatorType] && !def.NaturalWonder);
    events.sort((a, b) => operators.indexOf(a.EffectOperatorType) - operators.indexOf(b.EffectOperatorType));
    for (const def of events) {
      const group = EVENT_KEYS[def.EffectOperatorType];
      entries.push({
        kind: "event",
        type: def.RandomEventType,
        name: displayName(def.Name, def.RandomEventType, "RANDOM_EVENT_"),
        group,
        groupName: t(group),
        color: GROUP_COLORS[group]
      });
    }
    return entries;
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

    .cc-tabs { display: flex; flex-direction: row; justify-content: space-between; margin: 0 1.1rem; border-bottom: 0.0555555556rem solid #4c473d; }
    .cc-tab { position: relative; display: flex; align-items: center; height: 2.3rem;
      font-family: ${TITLE_FONT}; font-size: 0.9444444444rem; color: #a9acb3; cursor: pointer; pointer-events: auto; }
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

    .cc-for, .cc-per-click { display: flex; flex-direction: row; align-items: center; }
    .cc-for-label { margin-right: 0.6rem; color: #a9acb3; }
    .cc-for-box { display: flex; flex-direction: row; align-items: center; height: 1.9rem;
      border: 0.0555555556rem solid #4c5366; background-color: rgba(5, 7, 13, 0.6); }
    .cc-for-face { width: 1.45rem; height: 1.65rem; margin-right: 0.45rem; flex-shrink: 0; background-size: cover; background-position: center;
      background-color: #333640; clip-path: polygon(50% 0%, 100% 25%, 100% 75%, 50% 100%, 0% 75%, 0% 25%); }
    .cc-for-name { width: 7.6rem; overflow: hidden; text-overflow: ellipsis; color: #ffffff; }
    .cc-for-step { display: flex; align-items: center; justify-content: center; width: 1.9rem; height: 100%; cursor: pointer; pointer-events: auto; }
    .cc-for-step:hover { background-color: #333640; }
    .cc-for-step .cc-chevron { width: 0.45rem; height: 0.45rem; }
    .cc-for.cc-alone .cc-for-step { opacity: 0.25; pointer-events: none; }
    .cc-for.cc-other .cc-for-box { border-color: #c9b083; background-color: #4c473d; }
    .cc-for.cc-other .cc-for-name { color: #f3e6c8; }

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
    .cc-hex-plain .cc-hex-icon { display: none; }
    .cc-hex-plain .cc-hex-name { margin-top: 2.5rem; }
    .cc-hex-plain.cc-hex-long .cc-hex-name { margin-top: 2.25rem; }
    .cc-tier { position: relative; margin-top: 0.05rem; font-family: ${TITLE_FONT}; font-size: 0.8333333333rem; line-height: 1rem; color: #f3e6c8; }
    .cc-hex.cc-on .cc-hex-name, .cc-hex.cc-on .cc-tier { color: #12151f; }

    .cc-line { display: flex; flex-direction: row; align-items: center; width: 14.2rem; height: 2.6rem; margin-right: 0.35rem;
      padding: 0 0.5rem 0 0; cursor: pointer; pointer-events: auto; border-bottom: 0.0555555556rem solid #333640; }
    .cc-line:hover { background-color: #333640; border-bottom-color: #c9b083; }
    .cc-line-icon { width: 1.9rem; height: 1.9rem; margin: 0 0.6rem 0 0.2rem; flex-shrink: 0; background-size: contain; background-position: center; background-repeat: no-repeat; }
    .cc-line-name { flex: 1 1 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

    .cc-fav { position: absolute; top: 1.7rem; right: 0.2rem; width: 1.4rem; height: 1.4rem; display: flex; align-items: center;
      justify-content: center; opacity: 0; cursor: pointer; pointer-events: auto; }
    .cc-line .cc-fav { position: relative; top: 0; right: 0; flex-shrink: 0; }
    .cc-fav-shape { width: 0.95rem; height: 0.95rem; background-color: #c2c4cc; pointer-events: none;
      clip-path: polygon(50% 0%, 62% 36%, 100% 36%, 69% 58%, 81% 95%, 50% 72%, 19% 95%, 31% 58%, 0% 36%, 38% 36%); }
    .cc-entry:hover .cc-fav { opacity: 0.6; }
    .cc-entry .cc-fav:hover, .cc-entry .cc-fav.cc-on { opacity: 1; }
    .cc-fav.cc-on .cc-fav-shape { background-color: #f0c95a; }
    .cc-hex.cc-on .cc-fav-shape { background-color: #12151f; }

    .cc-section { display: flex; flex-direction: row; align-items: center; justify-content: space-between; width: 28.8rem; height: 2.4rem; margin-top: 0.3rem; }
    .cc-section-name { font-family: ${TITLE_FONT}; font-size: 1.1666666667rem; color: #f3e6c8; }
    .cc-section-note { max-width: 19rem; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; color: #a9acb3; }
    .cc-ledger { display: flex; flex-direction: row; align-items: center; width: 28.8rem; height: 2.55rem;
      border-top: 0.0555555556rem solid #333640; }
    .cc-ledger:first-child { border-top-color: rgba(51, 54, 64, 0); }
    .cc-ledger-icon { width: 1.9rem; height: 1.9rem; margin-right: 0.7rem; flex-shrink: 0; background-size: contain; background-position: center; background-repeat: no-repeat; }
    .cc-ledger-text { flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; }
    .cc-ledger-name { color: #ffffff; }
    .cc-ledger-pair { border-top-color: rgba(51, 54, 64, 0); }
    .cc-ledger-note { font-size: 0.7222222222rem; line-height: 0.95rem; color: #a9acb3; }

    .cc-footer { display: flex; flex-direction: row; align-items: center; min-height: 3rem; margin: 0 0.4rem 0.4rem 0.4rem; padding: 0 0.7rem;
      border-top: 0.0555555556rem solid #4c473d; }
    .cc-status { flex: 1 1 0; line-height: 1.15rem; color: #c2c4cc; }
    .cc-footer.cc-error .cc-status { color: #ffb3bc; }
    .cc-footer.cc-placing { background-color: #4c473d; border-top-color: #c9b083; }
    .cc-footer.cc-placing .cc-status { color: #ffffff; }
    .cc-stop { display: none; }
    .cc-footer.cc-placing .cc-stop { display: flex; }

    .cc-tab, .cc-for-label, .cc-for-name, .cc-chip-name, .cc-seg-item, .cc-btn, .cc-search-hint, .cc-section-name, .cc-ledger-name, .cc-ledger-note, .cc-hex-line { white-space: nowrap; }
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
    FORMATION_CLASS_SUPPORT: "#bfa3d9",
    SETTLEMENTS: "#e0bf6e",
    TERRAIN: "#b98f5c",
    BIOMES: "#8fbf5a",
    FEATURES: "#5aa39a",
    BUILDING: "#98b5d9",
    WONDER: "#e0bf6e",
    DISCOVERY: "#e0bf6e",
    FLOODS: "#6fb7d6",
    ERUPTIONS: "#d0694a",
    STORMS: "#bfa3d9"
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
      const item = clickable("cc-seg-item", text, () => {
        if (!isMultiplayer()) {
          // Moved here at once, so a switch needs no redraw that would lose the scroll position.
          [...node.children].forEach((other) => other.classList.toggle("cc-on", other === item));
        }
        onClick();
      }, isOn);
      if (label) {
        item.setAttribute("aria-label", label);
      }
      node.appendChild(item);
    }
    return node;
  }

  /** "For: < You >": steps through you and every civilization you have met. */
  function recipientPicker(onChange) {
    const node = el("cc-for");
    const face = el("cc-for-face");
    const nameEl = el("cc-for-name");
    const update = () => {
      const player = recipient();
      const isYou = player.id === localPlayerId();
      const leader = GameInfo.Leaders?.lookup(player.leaderType)?.LeaderType;
      setIcon(face, null, leader ? [leader, "LEADER"] : null);
      nameEl.textContent = isYou ? t("YOU") : leaderName(player);
      node.classList.toggle("cc-other", !isYou);
      node.classList.toggle("cc-alone", !metPlayers().length);
    };
    const step = (direction, labelKey) => {
      const button = clickable("cc-for-step", undefined, () => {
        const ids = [null, ...metPlayers().map(({ id }) => id)];
        const at = Math.max(0, ids.indexOf(state.recipient));
        state.recipient = ids[(at + direction + ids.length) % ids.length];
        update();
        onChange();
      });
      button.setAttribute("aria-label", t(labelKey));
      button.setAttribute("data-tooltip-content", t(labelKey));
      button.appendChild(el(`cc-chevron cc-chevron-${direction < 0 ? "left" : "right"}`));
      return button;
    };
    const box = el("cc-for-box");
    box.appendChild(step(-1, "PREVIOUS_CIV"));
    box.appendChild(face);
    box.appendChild(nameEl);
    box.appendChild(step(1, "NEXT_CIV"));
    node.appendChild(el("cc-for-label", t("FOR")));
    node.appendChild(box);
    update();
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
    for (const { node, text, entry } of searchable) {
      const matches = words.every((word) => text.includes(word));
      node.classList.toggle("cc-hidden", !matches);
      if (matches) {
        shown.push({ node, entry });
      }
    }
    if (hexField) {
      // A few matches are easier to see side by side than spread over their lines.
      layoutHexes(hexField, shown, !words.length && state.tier === "ALL");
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
  function terrain(color, strength = 0.32) {
    const channel = (hex, at) => parseInt(hex.slice(at, at + 2), 16);
    const mix = [1, 3, 5].map((at) => Math.round(channel("#1a1e28", at) * (1 - strength) + channel(color, at) * strength));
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
    return lines.map((line) => line.replace(/\u200b/g, "").trim());
  }

  /**
   * The largest text size at which a name fits its tile, and its lines. The panel
   * sets the lines itself: left alone, Asian names would break inside a word.
   */
  function hexText(name) {
    // Breaks are allowed after a space, a hyphen or a dot between foreign names, before a wide bracket,
    // and where a foreign name in katakana meets kanji (marked with an invisible space).
    const marked = name.split(/(?=\uff08)/).join("\n").replace(/([\u30a1-\u30ff])([\u4e00-\u9fff])/g, "$1\u200b$2");
    const words = marked.match(/[^\s\-\u200b\u00b7\u30fb\u2027\uff1d=]*[\s\-\u200b\u00b7\u30fb\u2027\uff1d=]+|[^\s\-\u200b\u00b7\u30fb\u2027\uff1d=]+/g) || [name];
    let result = null;
    for (const [size, maxLines] of HEX_TEXT_STEPS) {
      const available = HEX_TEXT_WIDTH / size;
      const lines = breakLines(words, available);
      result = { size, lines };
      const endsAlone = lines.length > 1 && lines[lines.length - 1].length === 1; // a single letter
      if (lines.length <= maxLines && !endsAlone && lines.every((line) => textWidth(line) <= available)) {
        break;
      }
    }
    return result;
  }

  function tile(entry, onClick) {
    const node = clickable("cc-entry cc-hex", undefined, onClick);
    const { size, lines } = hexText(entry.name);
    const isLong = size < HEX_TEXT_STEPS[0][0];
    const face = el(`cc-hex-face${isLong ? " cc-hex-long" : ""}${entry.color ? " cc-hex-plain" : ""}`);
    face.style.backgroundColor = entry.color ? terrain(entry.color, 0.45) : terrain(GROUP_COLORS[entry.group] || "#8c7e62");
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

  /** Marks an entry as a favourite, which moves it to the top of its list. */
  function favouriteStar(list, entry) {
    const star = clickable("cc-fav", undefined, (event) => {
      event.stopPropagation(); // the entry itself was not picked
      entry.isFavourite = !entry.isFavourite;
      if (entry.isFavourite) {
        list.push(entry.type);
      } else {
        list.splice(list.indexOf(entry.type), 1);
      }
      saveSettings();
      update();
      sortFavourites();
      applySearch();
    }, false);
    const update = () => {
      const label = t(entry.isFavourite ? "FAV_REMOVE" : "FAV_ADD");
      star.classList.toggle("cc-on", entry.isFavourite);
      star.setAttribute("aria-label", `${label}: ${entry.name}`);
      star.setAttribute("data-tooltip-content", label);
    };
    star.appendChild(el("cc-fav-shape"));
    update();
    return star;
  }

  /** Favourites first, everything else in its usual order. Moves nodes, so the scroll position stays. */
  function sortFavourites() {
    searchable.sort((a, b) => Number(!!b.entry.isFavourite) - Number(!!a.entry.isFavourite) || a.order - b.order);
    for (const { node } of searchable) {
      node.parentNode.insertBefore(node, node.parentNode === hexField ? null : emptyEl);
    }
  }

  // In rem: hexes 6.2 wide and 7.16 high, plus a gap of 0.2.
  const HEX_COLUMNS = 4;
  const HEX_STEP_X = 6.4;
  const HEX_STEP_Y = 5.57;
  const HEX_HEIGHT = 7.16;

  /**
   * Every second row is shifted by half a tile, as on the map. With byLine, each upgrade
   * line has a row of its own and the columns stand for the tiers. Favourites come before
   * that in rows of their own.
   */
  function layoutHexes(field, shown, byLine) {
    let row = 0;
    let column = 0;
    let currentLine = null;
    let wasFavourite = false;
    for (const { node, entry } of shown) {
      const isFavourite = byLine && entry.isFavourite;
      const line = byLine && !isFavourite && entry.tier > 0 ? entry.line : null;
      if (column && (line !== currentLine || (wasFavourite && !isFavourite) || column >= HEX_COLUMNS)) {
        row++;
        column = 0;
      }
      if (line) {
        column = Math.max(column, Math.min(entry.tier, HEX_COLUMNS) - 1);
      }
      currentLine = line;
      wasFavourite = isFavourite;
      node.style.left = `${(column + (row % 2) / 2) * HEX_STEP_X}rem`;
      node.style.top = `${row * HEX_STEP_Y}rem`;
      column++;
    }
    const rows = shown.length ? row + 1 : 0;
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
    const favourites = settings.favourites[key]; // the Map tab has none
    for (const entry of entries) {
      if (state.filters[key] !== "ALL" && entry.group !== state.filters[key]) {
        continue;
      }
      const node = makeNode(entry, () => onPick(entry));
      if (armKind) {
        armButtons.push({ node, kind: entry.kind || armKind, type: entry.type });
      }
      if (favourites) {
        entry.isFavourite = favourites.includes(entry.type);
        node.appendChild(favouriteStar(favourites, entry));
      }
      searchable.push({ node, text: fold(entry.name), entry, order: searchable.length });
      parent.appendChild(node);
    }
    emptyEl = el("cc-empty");
    emptyEl.appendChild(el("cc-empty-text", t("NO_MATCH")));
    emptyEl.appendChild(clickable("cc-btn", t("SHOW_ALL"), () => {
      state.filters[key] = "ALL";
      set({ search: "", tier: "ALL" });
    }));
    container.appendChild(emptyEl);
    sortFavourites();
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
    for (const { node, getNote, update } of selectionNotes) {
      if (update) {
        update();
      } else {
        node.textContent = getNote();
      }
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

  const CONFIRM_MS = 3000;

  /** For cheats with far-reaching effects: the first click only asks. */
  function withConfirmation(button, text, action) {
    let timer = null;
    const reset = () => {
      clearTimeout(timer);
      timer = null;
      button.textContent = text;
      button.classList.remove("cc-on");
    };
    button.addEventListener("click", () => {
      if (timer) {
        reset();
        action();
        return;
      }
      button.textContent = t("CONFIRM");
      button.classList.add("cc-on");
      timer = setTimeout(reset, CONFIRM_MS);
    });
  }

  /**
   * One row: name on the left, its controls on the right.
   * cheats: [button text, full name, action, needs a second click]; null leaves that column empty.
   * start is saveThenRun for cheats that change a lot.
   */
  function ledgerRow(container, { name, note, icon, color, buttonClass = "", start = run }, cheats) {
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
      const [buttonText, label, action, needsConfirmation, startThis = start] = cheat;
      const button = el(`cc-btn ${buttonClass}`, buttonText);
      button.setAttribute("role", "button");
      if (needsConfirmation) {
        withConfirmation(button, buttonText, () => startThis(label, action));
      } else {
        button.addEventListener("click", () => startThis(label, action));
      }
      button.setAttribute("aria-label", label);
      row.appendChild(button);
    }
    container.appendChild(row);
    return row;
  }

  /** A row with Off and On. onChange may throw; the panel then reports it. */
  function switchRow(container, name, note, isOn, onChange) {
    const change = (on) => () => run(name, () => {
      onChange(on);
      return `${name}: ${t(on ? "ON" : "OFF")}`;
    });
    ledgerRow(container, { name, note }, []).appendChild(segmented([
      [t("OFF"), !isOn, change(false), `${name}: ${t("OFF")}`],
      [t("ON"), isOn, change(true), `${name}: ${t("ON")}`]
    ]));
  }

  function everyTurnRow(container, name, note) {
    const { key, act } = EVERY_TURN[name];
    switchRow(container, t(key), note, state[name], (on) => {
      state[name] = on;
      if (on) {
        act();
      }
    });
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
        const bar = el("cc-bar");
        bar.appendChild(recipientPicker(() => {
          if (!state.armed) {
            setStatus(tabHint());
          }
        }));
        const removeButton = clickable("cc-btn", t("REMOVE_UNIT"), () => arm("removeUnit", null, t("REMOVE_UNIT")));
        armButtons.push({ node: removeButton, kind: "removeUnit", type: null });
        options.appendChild(bar);
        const placing = el("cc-bar");
        const perClick = el("cc-per-click");
        perClick.appendChild(el("cc-for-label", t("AMOUNT")));
        perClick.appendChild(segmented([1, 3, 5].map((count) => [`x${count}`, state.spawnCount === count, () => {
          state.spawnCount = count;
        }])));
        placing.appendChild(perClick);
        placing.appendChild(removeButton);
        options.appendChild(placing);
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
      build(options, content) {
        const bar = el("cc-bar");
        bar.appendChild(recipientPicker(() => set({ status: "", statusIsError: false })));
        options.appendChild(bar);
        // Another civilization can only be given yields; the rest acts on your own empire.
        const isYou = recipient().id === localPlayerId();
        const gold = (amount) => () => {
          const player = recipient();
          player.Treasury.changeGoldBalance(amount, -1);
          return forRecipient(player, `+${amount} ${t("GOLD")}.`);
        };
        const influence = (amount) => () => {
          const player = recipient();
          player.DiplomacyTreasury.changeDiplomacyBalance(amount);
          return forRecipient(player, `+${amount} ${t("INFLUENCE")}.`);
        };
        const yieldRow = (icon, name, color, cheats) => ledgerRow(content, { name, color, icon: [icon, "YIELD"] },
          cheats.filter(([, , onlyYou]) => isYou || !onlyYou).map(([text, action]) => [text, `${text} ${name}`, action]));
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
          [t("FINISH_TECH"), () => completeCurrentNode("tech"), true]
        ]);
        yieldRow("YIELD_CULTURE", t("CULTURE"), "#cdb5e3", [
          ["+500", () => grantYield("YIELD_CULTURE", 500, t("CULTURE"))],
          [t("FINISH_CIVIC"), () => completeCurrentNode("civic"), true]
        ]);
        yieldRow("YIELD_HAPPINESS", t("HAPPINESS"), "#e8bfa4", [
          ["+500", () => grantYield("YIELD_HAPPINESS", 500, t("HAPPINESS"))],
          [t("CELEBRATE"), () => {
            const player = requirePlayer();
            player.Happiness.startGoldenAge(player.id);
            return t("CELEBRATION_STARTED");
          }, true]
        ]);
        if (!isYou) {
          return;
        }
        everyTurnRow(content, "keepGold", t("KEEP_GOLD_NOTE", "10,000"));
        switchRow(content, t("SAVE_FIRST"), t("SAVE_FIRST_NOTE"), settings.saveFirst, (on) => {
          settings.saveFirst = on;
          saveSettings();
        });
        for (const [key, kind] of [["ALL_TECHS", "tech"], ["ALL_CIVICS", "civic"]]) {
          ledgerRow(content, { name: t(key), note: t("OF_THIS_AGE"), start: saveThenRun }, [
            [t("LEARN_ALL"), t(key), () => learnAll(kind), true]
          ]);
        }
        const steps = (key, amounts, add) => ledgerRow(content, { name: t(key) },
          amounts.map((amount) => [`+${amount}`, `${t(key)} +${amount}`, () => {
            add(amount);
            return `${t(key)} +${amount}`;
          }]));
        steps("ATTRIBUTES", [1, 5, 10], (amount) => requirePlayer().Identity.addWildcardAttributePoints(amount));
        steps("POLICIES", [1, 3], (amount) =>
          Players.grantCultureSlot(requirePlayer().id, CultureSlotTypes.POLICY_CULTURE_SLOT, amount));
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
        if (hasAgeProgress()) {
          const getNote = () => t("AGE_NOTE", ...ageProgress());
          const row = ledgerRow(content, { name: t("AGE_PROGRESS"), note: getNote(), start: saveThenRun }, [
            ["+10", `${t("AGE_PROGRESS")} +10`, addAgeProgress]
          ]);
          selectionNotes.push({ node: row.querySelector(".cc-ledger-note"), getNote });
        }
        const turnChoices = [0, 1, 5, 10];
        const autoplay = segmented(turnChoices.map((turns) => {
          const text = turns ? String(turns) : t("OFF");
          const label = `${t("AUTOPLAY")}: ${text}`;
          return [text, state.autoplayTurns === turns, () => {
            if (turns || state.autoplayTurns) {
              // Not again when only the number of turns changes.
              (turns && !state.autoplayTurns ? saveThenRun : run)(label, () => setAutoplay(turns));
            }
            refreshArmed(); // shows what is really running if it was refused
          }, label];
        }));
        autoplayItems = turnChoices.map((turns, index) => ({ node: autoplay.children[index], turns }));
        ledgerRow(content, { name: t("AUTOPLAY"), note: t("AUTOPLAY_NOTE") }, []).appendChild(autoplay);
      }
    },
    actions: {
      nameKey: "ACTIONS",
      build(_options, content) {
        const row = (name, note, one, all) =>
          ledgerRow(content, { name, note, buttonClass: "cc-scope" }, [one, all]);


        sectionTitle(content, t("UNITS"), selectedUnitNote);
        row(t("RESET_ACTION"), t("RESET_ACTION_NOTE"),
          [t("THIS_UNIT"), t("RESET_ACTION"), () => resetAction(requireUnit())], null);
        switchRow(content, t("AUTO_RESET"), t("AUTO_RESET_NOTE"), state.autoReset, (on) => {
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
          [t("ALL_UNITS"), t("HEAL_ALL"), () => t("ALL_HEALED", healAll())]);
        everyTurnRow(content, "healEveryTurn", t("HEAL_TURN_NOTE"));
        row(t("ADD_XP"), t("ADD_XP_NOTE"),
          [t("THIS_UNIT"), t("ADD_XP"), () => {
            Units.changeExperience(requireUnit().id, 500);
            return t("ADD_XP");
          }], null);
        switchRow(content, t("UNLIMITED"), t("UNLIMITED_NOTE"), state.unlimitedMoves, (on) => {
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
        everyTurnRow(content, "finishEveryTurn", t("FINISH_TURN_NOTE"));
        row(t("UPGRADE_CITY"), t("UPGRADE_CITY_NOTE"), [t("THIS_ONE"), t("UPGRADE_CITY"), upgradeToCity], null);
        ledgerRow(content, { name: t("CLAIM_REACH"), note: t("CLAIM_REACH_NOTE") }, []).appendChild(segmented(
          CLAIM_REACHES.map((reach) => [String(reach), state.claimReach === reach, () => {
            state.claimReach = reach;
          }, `${t("CLAIM_REACH")}: ${reach}`])
        ));
        // Tiles cannot be given back, so these save first.
        row(t("CLAIM_TILES"), null,
          [t("THIS_ONE"), t("CLAIM_TILES"), () => {
            const city = requireCity();
            const reach = state.claimReach;
            return () => claimTiles([city], reach, (message) => inCity(city, message));
          }, false, prepareThenRun],
          [t("ALL_OF_THEM"), `${t("CLAIM_TILES")}: ${t("ALL_OF_THEM")}`, () => {
            const cities = requirePlayer().Cities.getCities();
            const reach = state.claimReach;
            return () => claimTiles(cities, reach, (message) => t("ALL_SETTLEMENTS", message));
          }, false, prepareThenRun]);
        ledgerRow(content, { name: t("AMOUNT"), note: t("AMOUNT_NOTE") }, []).appendChild(segmented(
          [1, 5, 10].map((amount) => [`x${amount}`, state.cityAmount === amount, () => {
            state.cityAmount = amount;
          }])
        ));
        const cityRow = (key, addOne) => {
          const add = (city) => {
            for (let i = 0; i < state.cityAmount; i++) {
              addOne(city);
            }
          };
          const added = () => `${t(key)} +${state.cityAmount}`;
          row(t(key), null,
            [t("THIS_ONE"), t(key), () => {
              const city = requireCity();
              add(city);
              return inCity(city, added());
            }],
            [t("ALL_OF_THEM"), `${t(key)}: ${t("ALL_OF_THEM")}`, () => {
              requirePlayer().Cities.getCities().forEach(add);
              return t("ALL_SETTLEMENTS", added());
            }]);
        };
        cityRow("POPULATION", (city) => city.addRuralPopulation(1));
        cityRow("RESOURCE_SLOTS", (city) => city.Resources.addToAssignedResourceCap(1));
        row(t("REMOVE_SETTLEMENT"), t("REMOVE_SETTLEMENT_NOTE"),
          [t("THIS_ONE"), t("REMOVE_SETTLEMENT"), removeSettlement, true, prepareThenRun], null);
      }
    },
    diplomacy: {
      nameKey: "DIPLOMACY",
      build(_options, content) {
        const others = metPlayers();
        if (!others.length) {
          const empty = el("cc-empty");
          empty.appendChild(el("cc-empty-text", t("NOBODY_MET")));
          content.appendChild(empty);
          return;
        }
        for (const other of others) {
          const name = leaderName(other);
          const leader = GameInfo.Leaders?.lookup(other.leaderType)?.LeaderType;
          const getNote = () => relationNote(other);
          const person = ledgerRow(content, { name, note: getNote() || " ", icon: leader ? [leader, "LEADER"] : null },
            [-20, 20, 100].map((amount) => {
              const text = `${amount > 0 ? "+" : ""}${amount}`;
              return [text, `${name} ${text}`, () => changeRelation(other, amount)];
            }));
          selectionNotes.push({ node: person.querySelector(".cc-ledger-note"), getNote });
          const choices = ledgerRow(content, { name: "" }, [
            [t("FORM_ALLIANCE"), `${t("FORM_ALLIANCE")}: ${name}`, () => formAlliance(other)],
            [t("DECLARE_WAR"), `${t("DECLARE_WAR")}: ${name}`, () => declareWar(other), true, saveThenRun],
            [t("MAKE_PEACE"), `${t("MAKE_PEACE")}: ${name}`, () => makePeace(other)]
          ]);
          choices.classList.add("cc-ledger-pair");
          // At war the only choice is peace; otherwise it is an alliance or war.
          const [alliance, war, peace] = choices.querySelectorAll(".cc-btn");
          const update = () => {
            const atWar = !!Players.get(other.id)?.Diplomacy?.isAtWarWith(localPlayerId());
            alliance.classList.toggle("cc-hidden", atWar);
            war.classList.toggle("cc-hidden", atWar);
            peace.classList.toggle("cc-hidden", !atWar);
          };
          update();
          selectionNotes.push({ update });
        }
      }
    },
    map: {
      nameKey: "MAP",
      build(options, content) {
        const modes = el("cc-bar");
        const change = (changes) => () => {
          state.armed = null;
          set({ ...changes, search: "", status: "", statusIsError: false });
        };
        modes.appendChild(segmented([["land", "LANDSCAPE"], ["build", "BUILDINGS"], ["events", "EVENTS"]].map(([mode, key]) =>
          [t(key), state.mapMode === mode, change({ mapMode: mode })])));
        options.appendChild(modes);
        const pick = (entry) => arm(entry.kind, entry.type, entry.name);
        if (state.mapMode === "build") {
          const entries = buildEntries();
          options.appendChild(searchBar(t("SEARCH_BUILDINGS"), segmented([
            [t("ALLOWED_NOW"), !state.anyBuilding, change({ anyBuilding: false })],
            [t("ANY"), state.anyBuilding, change({ anyBuilding: true })]
          ])));
          options.appendChild(filterRow("build", entries));
          listInto(content, "build", entries, tile, pick, "build");
          return;
        }
        if (state.mapMode === "events") {
          const entries = eventEntries();
          options.appendChild(filterRow("events", entries));
          listInto(content, "events", entries, tile, pick, "event");
          return;
        }
        const entries = mapEntries();
        const removeButton = clickable("cc-btn", t("REMOVE_FEATURE"), () => arm("clearFeature", null, t("REMOVE_FEATURE")));
        armButtons.push({ node: removeButton, kind: "clearFeature", type: null });
        options.appendChild(searchBar(t("SEARCH_MAP"), removeButton));
        options.appendChild(filterRow("map", entries));
        listInto(content, "map", entries, tile, (entry) => arm(entry.kind, entry.type, entry.name), "map");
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
    if (state.autoplayTurns) {
      return t("AUTOPLAY_RUNNING", state.autoplayTurns);
    }
    if (state.recipient !== null) {
      return t("HINT_OTHER", leaderName(recipient()));
    }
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
      case "diplomacy":
        return t("HINT_DIPLOMACY");
      case "map":
        if (state.mapMode === "build") {
          return t(state.anyBuilding ? "HINT_ANY_BUILDING" : "HINT_BUILDINGS");
        }
        return t(state.mapMode === "events" ? "HINT_EVENTS" : "HINT_MAP");
      default:
        return t("HINT_EMPIRE");
    }
  }

  // In rem: normal text size, and the width all names may take together.
  const TAB_TEXT_SIZE = 0.9444444444;
  const TAB_TEXT_ROOM = 24.5;

  function buildTabs() {
    const tabs = el("cc-tabs");
    // Seven names share one line, so languages with long words get smaller text.
    const names = Object.values(TABS).map((tab) => t(tab.nameKey));
    const fontSize = Math.min(TAB_TEXT_SIZE, TAB_TEXT_ROOM / textWidth(names.join("")));
    for (const key of Object.keys(TABS)) {
      const tab = clickable("cc-tab", t(TABS[key].nameKey), () => {
        state.armed = null;
        state.recipient = null; // never give something away by accident
        set({ tab: key, search: "", status: "", statusIsError: false });
      }, state.tab === key);
      tab.style.fontSize = `${fontSize}rem`;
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
    autoplayItems = [];
    searchInput = null;
    searchable = [];
    emptyEl = null;
    hexField = null;
    selectionNotes = [];
    if (!state.open) {
      showTargets(); // nothing stays highlighted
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
    footerEl.appendChild(clickable("cc-btn cc-stop", t("STOP"), () => {
      if (state.autoplayTurns) {
        run(t("AUTOPLAY"), () => setAutoplay(0));
      } else {
        disarm(t("STOPPED"));
      }
    }));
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
      state.recipient = null;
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

  async function loadPopupQueue() {
    try {
      popupQueue = (await import("/core/ui/context-manager/display-queue-manager.js")).DisplayQueueManager;
    } catch (e) {
      console.error(`${LOG} Popup queue unavailable, popups will show: ${e}`);
    }
  }

  const style = document.createElement("style");
  style.textContent = CSS_TEXT;
  document.head.appendChild(style);

  addDockButton();
  loadCursor();
  loadPopupQueue();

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
  engine.on("DiplomacyDeclareWar", refreshSelectionNotes);
  engine.on("DiplomacyMakePeace", refreshSelectionNotes);
  engine.on("AgeProgressionChanged", refreshSelectionNotes);
  engine.on("TechNodeCompleted", removeQuietPopups);
  engine.on("CultureNodeCompleted", removeQuietPopups);
  engine.on("RandomEventOccurred", (data) => {
    eventsSeen.push(data?.location ?? null);
  });
  engine.on("SaveComplete", onSaveComplete);
  engine.on("LocalPlayerTurnBegin", onTurnBegin);
  // The game needs a moment to hand the empire back.
  engine.on("AutoplayEnded", () => setTimeout(autoplayEnded, 500));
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
