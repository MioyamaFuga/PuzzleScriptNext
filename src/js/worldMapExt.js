/* global state, curLevel, curLevelNo, titleScreen, titleMode, textMode, winning, againing,
   messagetext, statusText, quittingMessageScreen, quittingTitleScreen,
   solving, levelEditorOpened, backups, restartTarget, linkStack, keybuffer,
   canvas, lastDownTarget, IDE,
   backupLevel, addUndoState, deepClone, gotoLevel, restoreLevel, RebuildLevelArrays,
   DoRestart, DoUndo, tryPlayCancelSound, updateLocalStorage, resetFlickDat,
   initSmoothCamera, updateCameraPositionTarget, clearInputHistory,
   canvasResize, redraw, playSound, unitTesting */

(function (global) {
  "use strict";

  const HUD_ID = "wm-ext-hud";
  const BANNER_ID = "wm-ext-clear-banner";
  const STORAGE_PREFIX = "psnext_wm_";
  const STORAGE_SCHEMA_VERSION = 1;
  const STAGE_CLEAR_DELAY_SEC = 0.9;

  // SOUNDS セクション未指定時のフォールバック効果音シード（sfxr）
  const DEFAULT_SFX_ENTER = 306;       // blipSelect
  const DEFAULT_SFX_CLEAR_1 = 5700;    // pickupCoin (2-note chime)
  const DEFAULT_SFX_CLEAR_2 = 203;     // powerUp (rising chime)
  const DEFAULT_SFX_RETURN = 28194206; // soft blipSelect

  // 陰陽倉庫番の操作中プレイヤー名（PuzzleScript内部では小文字に正規化される）
  const ACTIVE_PLAYER_NAMES = new Set([
    "playeryangactive",
    "playeryinactive",
    "player"
  ]);

  function hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  function normalizeStageName(name) {
    return String(name || "").trim();
  }

  function setsEqual(setA, setB) {
    if (setA.size !== setB.size) return false;
    for (const item of setA) {
      if (!setB.has(item)) return false;
    }
    return true;
  }

  // wmMeta の入れ子肥大化を防ぐフラットな盤面スナップショット複製
  function clonePlainSnapshot(snap) {
    if (!snap) return null;
    const copy = {
      dat: snap.dat ? Array.from(snap.dat) : [],
      width: snap.width,
      height: snap.height,
      oldflickscreendat: Array.isArray(snap.oldflickscreendat)
        ? snap.oldflickscreendat.slice()
        : [],
      cameraPositionTarget: snap.cameraPositionTarget
        ? Object.assign({}, snap.cameraPositionTarget)
        : {},
      levelNo: snap.levelNo
    };
    if (snap.metadata !== undefined && typeof deepClone === "function") {
      copy.metadata = deepClone(snap.metadata);
    }
    if (snap.status !== undefined) {
      copy.status = snap.status;
    }
    return copy;
  }

  function cloneHubStack(stack) {
    if (!Array.isArray(stack)) return [];
    return stack.map(function (frame) {
      return {
        levelNo: frame.levelNo,
        levelName: frame.levelName,
        snapshot: clonePlainSnapshot(frame.snapshot),
        restartSnapshot: clonePlainSnapshot(frame.restartSnapshot),
        enteredCellIndex: frame.enteredCellIndex,
        targetLevelNo: frame.targetLevelNo,
        targetLevelName: frame.targetLevelName
      };
    });
  }

  function focusGameCanvas() {
    if (typeof canvas !== "undefined" && canvas) {
      if (typeof lastDownTarget !== "undefined") {
        lastDownTarget = canvas;
      }
      if (typeof canvas.focus === "function") {
        canvas.focus();
      }
    }
  }

  function makeHudButton(label, onClick, variant) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    const isDanger = variant === "danger";
    btn.style.cssText = [
      "pointer-events: auto",
      "cursor: pointer",
      "margin-left: 8px",
      "padding: 2px 8px",
      "font-size: 12px",
      "font-family: sans-serif",
      "color: " + (isDanger ? "#ffb4b4" : "#f0eee6"),
      "background: " + (isDanger ? "#44262c" : "#353849"),
      "border: 1px solid " + (isDanger ? "#8c4652" : "#727694"),
      "border-radius: 4px",
      "line-height: 1.3"
    ].join(";");
    btn.addEventListener("mousedown", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      focusGameCanvas();
    });
    btn.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      focusGameCanvas();
      onClick();
    });
    return btn;
  }

  const WorldMapExt = {
    initialized: false,
    hudEl: null,
    bannerEl: null,

    // 単一時系列Undoをレベル遷移（allow_undo_level未指定時含む）でも維持するフラグ
    preserveUndoAcrossLevels: true,

    // 1. 永続化するクリア済みステージ集合（正規化済みステージ名）
    clearedLevels: new Set(),
    loadedStorageKey: null,
    lastHubLevelName: "",

    // 2. 親マップ退避スタック（多階層ワールド対応）
    hubStack: [],

    // 3. マップ帰還直後の自動link再発火ループ防止ガード
    suppressLinkCellIndex: -1,

    // ステージクリア演出中フラグ（待機時間後に親マップへ帰還）
    isClearingStage: false,
    clearChimeTimer: null,

    // 4. HUD状態スナップショット（デバッグ・テスト参照用）
    hud: {
      mode: "hub", // "hub" | "stage" | "standalone"
      currentName: "",
      standingLinkTarget: null,
      isCleared: false,
      clearedCount: 0,
      totalLinkedStages: 0
    },

    // --- 単一時系列 Undo メタデータの記録・比較・復元 ---
    captureUndoMeta: function () {
      return {
        hubStack: cloneHubStack(this.hubStack),
        cleared: Array.from(this.clearedLevels),
        suppressLinkCellIndex: this.suppressLinkCellIndex,
        lastHubLevelName: this.lastHubLevelName,
        restartSnapshot:
          typeof restartTarget !== "undefined" && restartTarget
            ? clonePlainSnapshot(restartTarget)
            : null
      };
    },

    undoMetaDiffers: function (meta) {
      if (!meta) return false;
      const metaStackLen = Array.isArray(meta.hubStack) ? meta.hubStack.length : 0;
      if (metaStackLen !== this.hubStack.length) return true;
      const metaCleared = new Set(Array.isArray(meta.cleared) ? meta.cleared : []);
      if (!setsEqual(metaCleared, this.clearedLevels)) return true;
      return false;
    },

    beforeUndoRestore: function (torestore) {
      // クリア待機演出中に Z が押された場合も安全に解除
      this.isClearingStage = false;
      if (this.clearChimeTimer) {
        clearTimeout(this.clearChimeTimer);
        this.clearChimeTimer = null;
      }
      this.setClearBanner(false);

      if (!torestore || !torestore.wmMeta) {
        return;
      }
      const meta = torestore.wmMeta;
      this.hubStack = cloneHubStack(meta.hubStack);
      this.lastHubLevelName = meta.lastHubLevelName || "";

      const restoredCleared = new Set(
        Array.isArray(meta.cleared) ? meta.cleared.map(normalizeStageName).filter(Boolean) : []
      );
      if (!setsEqual(this.clearedLevels, restoredCleared)) {
        this.clearedLevels = restoredCleared;
        this.saveToStorage();
      }
    },

    afterUndoRestore: function (torestore, prevLevelNo) {
      if (torestore && torestore.wmMeta && torestore.wmMeta.restartSnapshot) {
        restartTarget = clonePlainSnapshot(torestore.wmMeta.restartSnapshot);
      }

      const crossedLevel = typeof prevLevelNo === "number" && prevLevelNo !== curLevelNo;
      if (crossedLevel) {
        // レベル境界をまたいで巻き戻った際はカメラ・キャンバス寸法を再計算し、自動linkループも抑止
        const info = this.getActivePlayerInfo();
        const link = this.getLinkAtPlayer(info);
        this.suppressLinkCellIndex = (link && info) ? info.cellIndex : -1;

        if (typeof resetFlickDat === "function") resetFlickDat();
        if (typeof initSmoothCamera === "function") initSmoothCamera();
        if (typeof updateCameraPositionTarget === "function") updateCameraPositionTarget();
        if (typeof canvasResize === "function") canvasResize();
      } else if (torestore && torestore.wmMeta && typeof torestore.wmMeta.suppressLinkCellIndex === "number") {
        this.suppressLinkCellIndex = torestore.wmMeta.suppressLinkCellIndex;
      }

      this.syncHubBoardState();
      this.updateHud();
    },

    // --- localStorage 永続化 ---
    getStorageKey: function () {
      if (typeof state === "undefined" || !state || !state.metadata) {
        return null;
      }
      const rawTitle = normalizeStageName(state.metadata.title || "untitled");
      if (!rawTitle || state.title === "Empty Game") {
        return null;
      }
      return STORAGE_PREFIX + hashString(rawTitle.toLowerCase()) + "_v" + STORAGE_SCHEMA_VERSION;
    },

    ensureStorageLoaded: function (forceReload) {
      const key = this.getStorageKey();
      if (!key) return;
      if (!forceReload && this.loadedStorageKey === key) {
        return;
      }
      this.loadedStorageKey = key;
      this.clearedLevels = new Set();
      this.lastHubLevelName = "";

      try {
        if (typeof localStorage === "undefined" || !localStorage) return;
        const raw = localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.cleared)) {
          for (let i = 0; i < parsed.cleared.length; i++) {
            const n = normalizeStageName(parsed.cleared[i]);
            if (n) this.clearedLevels.add(n);
          }
        }
        if (parsed && typeof parsed.lastHubLevelName === "string") {
          this.lastHubLevelName = parsed.lastHubLevelName;
        }
      } catch (err) {
        console.warn("[WorldMapExt] セーブデータの読み込みに失敗しました:", err);
      }
    },

    saveToStorage: function () {
      const key = this.getStorageKey();
      if (!key) return;
      this.loadedStorageKey = key;

      try {
        if (typeof localStorage === "undefined" || !localStorage) return;
        const payload = {
          schemaVersion: STORAGE_SCHEMA_VERSION,
          gameTitle: (state && state.metadata && state.metadata.title) || "",
          cleared: Array.from(this.clearedLevels),
          lastHubLevelName: this.lastHubLevelName || "",
          updatedAt: Date.now()
        };
        localStorage.setItem(key, JSON.stringify(payload));
      } catch (err) {
        console.warn("[WorldMapExt] セーブデータの保存に失敗しました:", err);
      }
    },

    isStageCleared: function (stageName) {
      this.ensureStorageLoaded(false);
      const norm = normalizeStageName(stageName);
      if (!norm) return false;
      if (this.clearedLevels.has(norm)) return true;
      const low = norm.toLowerCase();
      for (const item of this.clearedLevels) {
        if (item.toLowerCase() === low) return true;
      }
      return false;
    },

    markStageCleared: function (stageName) {
      this.ensureStorageLoaded(false);
      const norm = normalizeStageName(stageName);
      if (!norm) return;
      this.clearedLevels.add(norm);
      this.saveToStorage();
    },

    clearSaveData: function () {
      // セーブ初期化操作自体も Undo で取り消せるよう現在状態を時系列に積んでおく
      if (typeof addUndoState === "function" && typeof backupLevel === "function") {
        addUndoState(backupLevel());
      }
      const key = this.getStorageKey();
      this.clearedLevels = new Set();
      this.lastHubLevelName = "";
      try {
        if (key && typeof localStorage !== "undefined" && localStorage) {
          localStorage.removeItem(key);
        }
      } catch (err) {
        console.warn("[WorldMapExt] セーブデータの削除に失敗しました:", err);
      }
      this.syncHubBoardState();
      this.updateHud();
      if (typeof redraw === "function") {
        redraw();
      }
    },

    // --- 効果音フォールバック ---
    playFallbackSfx: function (eventName, seeds) {
      if (typeof playSound !== "function") return;
      if (typeof unitTesting !== "undefined" && unitTesting) return;
      if (
        typeof state !== "undefined" && state &&
        state.sfx_Events && state.sfx_Events[eventName] !== undefined
      ) {
        return;
      }
      if (this.clearChimeTimer) {
        clearTimeout(this.clearChimeTimer);
        this.clearChimeTimer = null;
      }
      const list = Array.isArray(seeds) ? seeds : [seeds];
      if (list.length > 0 && list[0] != null) {
        playSound(list[0], true);
      }
      if (list.length > 1 && list[1] != null && typeof setTimeout === "function") {
        this.clearChimeTimer = setTimeout(function () {
          playSound(list[1], true);
        }, 140);
      }
    },

    // --- DOM版HUDバー・クリアバナーの生成 ---
    ensureHud: function () {
      if (typeof document === "undefined" || !document.body) {
        return null;
      }

      const host =
        document.getElementById("righttophalf") ||
        document.querySelector(".gameContainer") ||
        document.body;
      const isHosted = host !== document.body;

      if (this.hudEl && host.contains(this.hudEl)) {
        return this.hudEl;
      }

      const existing = document.getElementById(HUD_ID);
      if (existing) {
        if (existing.parentNode !== host) {
          host.appendChild(existing);
        }
        this.hudEl = existing;
        return existing;
      }

      const bar = document.createElement("div");
      bar.id = HUD_ID;
      bar.style.cssText = [
        "position: " + (isHosted ? "absolute" : "fixed"),
        "top: 8px",
        "left: 50%",
        "transform: translateX(-50%)",
        "z-index: 9999",
        "background: rgba(20, 20, 28, 0.90)",
        "color: #f0eee6",
        "border: 1px solid #555568",
        "border-radius: 6px",
        "padding: 5px 12px",
        "font-family: sans-serif",
        "font-size: 13px",
        "line-height: 1.4",
        "pointer-events: none",
        "white-space: nowrap",
        "max-width: 95%",
        "overflow: hidden",
        "text-overflow: ellipsis",
        "box-shadow: 0 2px 8px rgba(0, 0, 0, 0.4)"
      ].join(";");
      bar.textContent = "WorldMapExt: Ready";

      host.appendChild(bar);
      this.hudEl = bar;
      this.initialized = true;
      return bar;
    },

    ensureClearBanner: function () {
      if (typeof document === "undefined" || !document.body) {
        return null;
      }
      const host =
        document.getElementById("righttophalf") ||
        document.querySelector(".gameContainer") ||
        document.body;
      const isHosted = host !== document.body;

      if (this.bannerEl && host.contains(this.bannerEl)) {
        return this.bannerEl;
      }

      const existing = document.getElementById(BANNER_ID);
      if (existing) {
        if (existing.parentNode !== host) {
          host.appendChild(existing);
        }
        this.bannerEl = existing;
        return existing;
      }

      const banner = document.createElement("div");
      banner.id = BANNER_ID;
      banner.style.cssText = [
        "position: " + (isHosted ? "absolute" : "fixed"),
        "top: 50%",
        "left: 50%",
        "transform: translate(-50%, -50%)",
        "z-index: 10000",
        "display: none",
        "background: rgba(20, 22, 32, 0.92)",
        "color: #ffd866",
        "border: 2px solid #f5b700",
        "border-radius: 10px",
        "padding: 12px 26px",
        "font-family: sans-serif",
        "font-size: 20px",
        "font-weight: bold",
        "letter-spacing: 0.08em",
        "text-align: center",
        "pointer-events: none",
        "white-space: nowrap",
        "box-shadow: 0 6px 24px rgba(0, 0, 0, 0.6)"
      ].join(";");

      host.appendChild(banner);
      this.bannerEl = banner;
      return banner;
    },

    setClearBanner: function (visible, stageName) {
      const banner = this.ensureClearBanner();
      if (!banner) return;
      if (!visible) {
        banner.style.display = "none";
        return;
      }
      banner.textContent = stageName ? ("★ STAGE CLEAR! — " + stageName + " ★") : "★ STAGE CLEAR! ★";
      banner.style.display = "block";
    },

    // --- レベル名・リンク解決ヘルパー ---
    getLevelDisplayName: function (levelIdx) {
      if (typeof state === "undefined" || !state || !Array.isArray(state.levels)) {
        return "Level ?";
      }
      const lv = state.levels[levelIdx];
      if (!lv) {
        return "Level " + levelIdx;
      }
      if (lv.message) {
        return lv.message;
      }
      return lv.title || lv.section || ("Level " + levelIdx);
    },

    getCurrentLevelLabel: function () {
      if (
        typeof state === "undefined" || !state || !Array.isArray(state.levels) ||
        typeof curLevelNo === "undefined"
      ) {
        return "Level ?";
      }
      const lv = state.levels[curLevelNo];
      if (!lv) {
        return "Level " + curLevelNo;
      }
      if (lv.message) {
        return "#" + curLevelNo + " [Message] " + lv.message;
      }
      const name = lv.title || lv.section || "";
      return name ? ("#" + curLevelNo + " " + name) : ("Level #" + curLevelNo);
    },

    resolveLinkTargetIndex: function (link) {
      if (!link || typeof state === "undefined" || !state || !Array.isArray(state.levels)) {
        return -1;
      }
      const target = normalizeStageName(link.target);
      const targetLow = target.toLowerCase();

      let idx = state.levels.findIndex(function (lv) {
        return lv && lv.title === target;
      });
      if (idx !== -1) return idx;

      idx = state.levels.findIndex(function (lv) {
        return lv && lv.section === target;
      });
      if (idx !== -1) return idx;

      idx = state.levels.findIndex(function (lv) {
        return lv && (
          (lv.title && String(lv.title).toLowerCase() === targetLow) ||
          (lv.section && String(lv.section).toLowerCase() === targetLow)
        );
      });
      if (idx !== -1) return idx;

      if (typeof link.targetNo === "number" && link.targetNo !== -9999) {
        const fallbackIdx = link.targetNo < 0 ? (-1 - link.targetNo) : link.targetNo;
        if (fallbackIdx >= 0 && fallbackIdx < state.levels.length) {
          return fallbackIdx;
        }
      }
      return -1;
    },

    getVisibleLinks: function (levelIdx) {
      if (
        typeof state === "undefined" || !state ||
        !Array.isArray(state.levels) || !Array.isArray(state.links)
      ) {
        return [];
      }
      const idx = typeof levelIdx === "number" ? levelIdx : curLevelNo;
      const lv = state.levels[idx];
      if (!lv) return [];

      const top = typeof lv.linksTop === "number" ? lv.linksTop : state.links.length;
      const seenObjects = new Set();
      const dedupedReversed = [];

      for (let i = Math.min(top, state.links.length) - 1; i >= 0; i--) {
        const raw = state.links[i];
        if (!raw || !raw.object) continue;
        const objKey = String(raw.object).toLowerCase();
        if (seenObjects.has(objKey)) continue;
        seenObjects.add(objKey);

        const objDef = state.objects && (state.objects[raw.object] || state.objects[objKey]);
        const targetIndex = this.resolveLinkTargetIndex(raw);
        dedupedReversed.push({
          object: raw.object,
          objectKey: objKey,
          objectId: objDef && typeof objDef.id === "number" ? objDef.id : -1,
          target: normalizeStageName(raw.target),
          targetIndex: targetIndex,
          lineNumber: raw.lineNumber
        });
      }

      return dedupedReversed.reverse();
    },

    levelIndexIsHub: function (levelIdx) {
      if (
        typeof state === "undefined" || !state ||
        !Array.isArray(state.levels) || levelIdx < 0 || levelIdx >= state.levels.length
      ) {
        return false;
      }
      const lv = state.levels[levelIdx];
      if (!lv || typeof lv.getCell !== "function" || !lv.objects || lv.objects.length === 0) {
        return false;
      }
      const visible = this.getVisibleLinks(levelIdx);
      if (visible.length === 0) return false;
      const total = lv.width * lv.height;
      for (let i = 0; i < visible.length; i++) {
        const objId = visible[i].objectId;
        if (objId < 0) continue;
        for (let c = 0; c < total; c++) {
          const cell = lv.getCell(c);
          if (cell && cell.get(objId)) return true;
        }
      }
      return false;
    },

    getLinksPresentOnBoard: function () {
      if (
        typeof curLevel === "undefined" || !curLevel ||
        typeof curLevel.getCell !== "function" ||
        !curLevel.objects || curLevel.objects.length === 0
      ) {
        return [];
      }
      const visible = this.getVisibleLinks(curLevelNo);
      if (visible.length === 0) return [];

      const total = curLevel.width * curLevel.height;
      const present = [];

      for (let i = 0; i < visible.length; i++) {
        const lk = visible[i];
        if (lk.objectId < 0) continue;
        for (let cellIdx = 0; cellIdx < total; cellIdx++) {
          const cell = curLevel.getCell(cellIdx);
          if (cell && cell.get(lk.objectId)) {
            present.push(Object.assign({}, lk, {
              isTargetHub: this.levelIndexIsHub(lk.targetIndex)
            }));
            break;
          }
        }
      }
      return present;
    },

    // --- マップ盤面のクリア印（ClearedMark）＆クリア数ゲート（Gate_<N>）自動同期 ---
    findSpecialObjectIds: function () {
      let clearedMarkId = -1;
      const gates = [];
      if (typeof state === "undefined" || !state || !Array.isArray(state.idDict)) {
        return { clearedMarkId: -1, gates: [] };
      }
      for (let id = 0; id < state.idDict.length; id++) {
        const rawName = String(state.idDict[id] || "");
        const low = rawName.toLowerCase();
        if (low === "clearedmark") {
          clearedMarkId = id;
        } else {
          const m = /^gate_(\d+)$/i.exec(rawName);
          if (m) {
            gates.push({
              id: id,
              name: rawName,
              requiredCount: parseInt(m[1], 10)
            });
          }
        }
      }
      return { clearedMarkId: clearedMarkId, gates: gates };
    },

    syncHubBoardState: function () {
      if (
        typeof state === "undefined" || !state ||
        typeof curLevel === "undefined" || !curLevel ||
        typeof curLevel.getCell !== "function" ||
        typeof curLevel.setCell !== "function" ||
        !curLevel.objects || curLevel.objects.length === 0
      ) {
        return;
      }

      this.ensureStorageLoaded(false);

      const presentLinks = this.getLinksPresentOnBoard();
      if (presentLinks.length === 0) {
        return;
      }

      const special = this.findSpecialObjectIds();
      if (special.clearedMarkId < 0 && special.gates.length === 0) {
        return;
      }

      const initialLevel =
        Array.isArray(state.levels) && state.levels[curLevelNo] &&
        typeof state.levels[curLevelNo].getCell === "function"
          ? state.levels[curLevelNo]
          : null;

      const totalCleared = this.clearedLevels.size;
      const totalCells = curLevel.width * curLevel.height;

      for (let cellIdx = 0; cellIdx < totalCells; cellIdx++) {
        const cell = curLevel.getCell(cellIdx);
        if (!cell) continue;
        let changed = false;

        if (special.clearedMarkId >= 0) {
          let matchedLink = null;
          for (let i = presentLinks.length - 1; i >= 0; i--) {
            if (presentLinks[i].objectId >= 0 && cell.get(presentLinks[i].objectId)) {
              matchedLink = presentLinks[i];
              break;
            }
          }
          if (matchedLink && !matchedLink.isTargetHub) {
            const shouldHaveMark = this.isStageCleared(matchedLink.target);
            if (shouldHaveMark && !cell.get(special.clearedMarkId)) {
              cell.ibitset(special.clearedMarkId);
              changed = true;
            } else if (!shouldHaveMark && cell.get(special.clearedMarkId)) {
              cell.ibitclear(special.clearedMarkId);
              changed = true;
            }
          }
        }

        if (special.gates.length > 0) {
          const initCell =
            initialLevel && cellIdx < initialLevel.width * initialLevel.height
              ? initialLevel.getCell(cellIdx)
              : null;

          for (let g = 0; g < special.gates.length; g++) {
            const gate = special.gates[g];
            if (totalCleared >= gate.requiredCount) {
              if (cell.get(gate.id)) {
                cell.ibitclear(gate.id);
                changed = true;
              }
            } else if (initCell && initCell.get(gate.id) && !cell.get(gate.id)) {
              cell.ibitset(gate.id);
              changed = true;
            }
          }
        }

        if (changed) {
          curLevel.setCell(cellIdx, cell);
        }
      }
    },

    // --- 操作中プレイヤーの座標と足元オブジェクト名を取得 ---
    getActivePlayerInfo: function () {
      if (
        typeof state === "undefined" || !state || !Array.isArray(state.idDict) ||
        typeof curLevel === "undefined" || !curLevel || typeof curLevel.getCell !== "function" ||
        !curLevel.objects || curLevel.objects.length === 0
      ) {
        return null;
      }

      const w = curLevel.width;
      const h = curLevel.height;
      const total = w * h;

      const activeIds = [];
      for (let id = 0; id < state.idDict.length; id++) {
        const objName = String(state.idDict[id] || "").toLowerCase();
        if (ACTIVE_PLAYER_NAMES.has(objName)) {
          activeIds.push(id);
        }
      }

      for (let idx = 0; idx < total; idx++) {
        const cell = curLevel.getCell(idx);
        if (!cell || typeof cell.get !== "function") continue;

        let matchedPlayerId = -1;
        for (let k = 0; k < activeIds.length; k++) {
          if (cell.get(activeIds[k])) {
            matchedPlayerId = activeIds[k];
            break;
          }
        }

        if (matchedPlayerId !== -1) {
          const x = Math.floor(idx / h);
          const y = idx % h;
          const objectsHere = [];
          for (let id = 0; id < state.idDict.length; id++) {
            if (cell.get(id)) {
              objectsHere.push(state.idDict[id]);
            }
          }
          return {
            cellIndex: idx,
            x: x,
            y: y,
            playerName: state.idDict[matchedPlayerId],
            objectsHere: objectsHere
          };
        }
      }
      return null;
    },

    getLinkAtPlayer: function (playerInfo) {
      const info = playerInfo || this.getActivePlayerInfo();
      if (!info || !Array.isArray(info.objectsHere)) return null;

      const hereSet = new Set(
        info.objectsHere.map(function (n) { return String(n).toLowerCase(); })
      );
      const visible = this.getVisibleLinks(curLevelNo);
      for (let i = visible.length - 1; i >= 0; i--) {
        if (hereSet.has(visible[i].objectKey)) {
          return visible[i];
        }
      }
      return null;
    },

    // --- ステージ入場・途中離脱・勝利帰還コア処理（単一時系列Undo対応） ---
    canReturnToHub: function () {
      if (this.hubStack.length === 0) return false;
      if (typeof titleScreen !== "undefined" && titleScreen && (typeof titleMode === "undefined" || titleMode !== 3)) return false;
      if (typeof solving !== "undefined" && solving) return false;
      if (typeof levelEditorOpened !== "undefined" && levelEditorOpened) return false;
      return true;
    },

    enterLinkedLevel: function (link, options) {
      const opts = options || {};
      if (
        !link ||
        typeof state === "undefined" || !state ||
        (typeof titleScreen !== "undefined" && titleScreen) ||
        (typeof winning !== "undefined" && winning) ||
        (typeof solving !== "undefined" && solving) ||
        (typeof levelEditorOpened !== "undefined" && levelEditorOpened)
      ) {
        return false;
      }

      const info = this.getActivePlayerInfo();

      if (opts.viaAutoRule && info && info.cellIndex === this.suppressLinkCellIndex) {
        return true;
      }

      const targetIndex =
        typeof link.targetIndex === "number" && link.targetIndex >= 0
          ? link.targetIndex
          : this.resolveLinkTargetIndex(link);

      if (targetIndex < 0 || targetIndex >= state.levels.length) {
        console.warn("[WorldMapExt] 遷移先レベルが見つかりません:", link.target);
        return false;
      }

      // 1. 入場直前のマップ状態を単一時系列 Undo スタックへ記録（Zで入場自体を巻き戻せるようにする）
      const preEnterSnapshot = backupLevel();
      if (typeof addUndoState === "function") {
        addUndoState(preEnterSnapshot);
      }

      const hubName = this.getLevelDisplayName(curLevelNo);
      this.lastHubLevelName = hubName;

      // 2. 親マップ情報（M帰還・クリア帰還用の盤面＆R基準点）を hubStack へ退避
      const frame = {
        levelNo: curLevelNo,
        levelName: hubName,
        snapshot: clonePlainSnapshot(preEnterSnapshot),
        restartSnapshot:
          typeof restartTarget !== "undefined" && restartTarget
            ? clonePlainSnapshot(restartTarget)
            : clonePlainSnapshot(preEnterSnapshot),
        enteredCellIndex: info ? info.cellIndex : -1,
        targetLevelNo: targetIndex,
        targetLevelName: normalizeStageName(link.target)
      };
      this.hubStack.push(frame);
      this.suppressLinkCellIndex = -1;
      this.isClearingStage = false;
      this.setClearBanner(false);

      if (typeof linkStack !== "undefined") {
        linkStack = [];
      }

      this.playFallbackSfx("startlevel", DEFAULT_SFX_ENTER);

      // 3. 対象ステージへ遷移（backups は破棄せず維持し、restartTarget のみ現ステージ初期状態へ更新される）
      gotoLevel(-1 - targetIndex);

      this.syncHubBoardState();
      this.updateHud();
      if (typeof redraw === "function") {
        redraw();
      }
      return true;
    },

    returnToParentHub: function (options) {
      const opts = options || {};
      if (this.hubStack.length === 0) {
        return false;
      }

      // Mキー途中離脱の場合、離脱直前のステージ途中盤面を Undo 時系列へ積む（Zでステージ途中へ戻せる）
      // ※勝利帰還(fromWin: true)の場合は、最終1手の直前盤面が procInp で既に backups 末尾に積まれているため不要
      if (!opts.fromWin && typeof addUndoState === "function" && typeof backupLevel === "function") {
        addUndoState(backupLevel());
      }

      const frame = this.hubStack.pop();
      this.isClearingStage = false;
      this.setClearBanner(false);

      if (typeof winning !== "undefined") winning = false;
      if (typeof againing !== "undefined") againing = false;
      if (typeof messagetext !== "undefined") messagetext = "";
      if (typeof statusText !== "undefined") statusText = "";
      if (typeof titleScreen !== "undefined") titleScreen = false;
      if (typeof textMode !== "undefined") textMode = false;
      if (typeof quittingMessageScreen !== "undefined") quittingMessageScreen = false;
      if (typeof quittingTitleScreen !== "undefined") quittingTitleScreen = false;
      if (typeof linkStack !== "undefined") linkStack = [];

      curLevelNo = frame.levelNo;
      curLevel = state.levels[curLevelNo].clone();
      RebuildLevelArrays();
      restoreLevel(frame.snapshot, true);

      // 親マップの R (Restart) 基準点を復元（backups は単一時系列のまま保持！）
      restartTarget = frame.restartSnapshot ? clonePlainSnapshot(frame.restartSnapshot) : backupLevel();

      // クリア印とゲート状態を復帰直後の盤面に即反映
      this.syncHubBoardState();

      this.suppressLinkCellIndex = frame.enteredCellIndex;
      this.lastHubLevelName = frame.levelName || this.getLevelDisplayName(curLevelNo);
      if (opts.fromWin) {
        this.saveToStorage();
      }

      if (!opts.fromWin) {
        if (typeof tryPlayCancelSound === "function") {
          tryPlayCancelSound();
        }
        this.playFallbackSfx("cancel", DEFAULT_SFX_RETURN);
      }

      if (typeof updateLocalStorage === "function") updateLocalStorage();
      if (typeof resetFlickDat === "function") resetFlickDat();
      if (typeof initSmoothCamera === "function") initSmoothCamera();
      if (typeof updateCameraPositionTarget === "function") updateCameraPositionTarget();
      if (typeof clearInputHistory === "function") clearInputHistory();
      if (typeof keybuffer !== "undefined") keybuffer = [];
      if (typeof canvasResize === "function") canvasResize();

      this.updateHud();
      if (typeof redraw === "function") {
        redraw();
      }
      return true;
    },

    // --- キー入力・エンジンフックハンドラ ---
    handleEnterKey: function () {
      if (
        (typeof titleScreen !== "undefined" && titleScreen) ||
        (typeof textMode !== "undefined" && textMode) ||
        (typeof levelEditorOpened !== "undefined" && levelEditorOpened)
      ) {
        return false;
      }
      const info = this.getActivePlayerInfo();
      const link = this.getLinkAtPlayer(info);
      if (!link) {
        return false;
      }
      return this.enterLinkedLevel(link, { viaAutoRule: false });
    },

    handleExitKey: function () {
      if (!this.canReturnToHub() || this.isClearingStage) {
        return false;
      }
      return this.returnToParentHub({ fromWin: false });
    },

    onEngineGotoLink: function () {
      const info = this.getActivePlayerInfo();
      if (info && info.cellIndex === this.suppressLinkCellIndex) {
        return true;
      }
      const link = this.getLinkAtPlayer(info);
      if (!link) {
        return false;
      }
      return this.enterLinkedLevel(link, { viaAutoRule: true });
    },

    shouldSuppressWinConditions: function () {
      return this.getLinksPresentOnBoard().length > 0;
    },

    getWinDelaySeconds: function () {
      return this.isClearingStage ? STAGE_CLEAR_DELAY_SEC : 0.5;
    },

    onLevelWon: function () {
      const currentStageName =
        this.hubStack.length > 0
          ? (this.hubStack[this.hubStack.length - 1].targetLevelName || this.getLevelDisplayName(curLevelNo))
          : this.getLevelDisplayName(curLevelNo);
      this.markStageCleared(currentStageName);

      this.playFallbackSfx("endlevel", [DEFAULT_SFX_CLEAR_1, DEFAULT_SFX_CLEAR_2]);

      if (this.hubStack.length > 0) {
        if (typeof unitTesting !== "undefined" && unitTesting) {
          this.returnToParentHub({ fromWin: true });
          return true;
        }
        this.isClearingStage = true;
        this.updateHud();
        return false;
      }
      return false;
    },

    onAdvanceAfterWin: function () {
      if (!this.isClearingStage) {
        return false;
      }
      this.isClearingStage = false;
      this.setClearBanner(false);
      if (this.hubStack.length > 0) {
        this.returnToParentHub({ fromWin: true });
        return true;
      }
      return false;
    },

    onGameReset: function () {
      this.hubStack = [];
      this.suppressLinkCellIndex = -1;
      this.isClearingStage = false;
      if (this.clearChimeTimer) {
        clearTimeout(this.clearChimeTimer);
        this.clearChimeTimer = null;
      }
      this.setClearBanner(false);
      this.ensureStorageLoaded(true);
      this.syncHubBoardState();
      this.updateHud();
    },

    onBeforeInitialBackup: function () {
      this.ensureStorageLoaded(false);
      this.syncHubBoardState();
    },

    onLevelLoaded: function () {
      this.ensureStorageLoaded(false);
      this.syncHubBoardState();
      this.updateHud();
    },

    onTurnEnd: function () {
      if (this.suppressLinkCellIndex !== -1) {
        const info = this.getActivePlayerInfo();
        if (!info || info.cellIndex !== this.suppressLinkCellIndex) {
          this.suppressLinkCellIndex = -1;
        }
      }
      this.updateHud();
    },

    // --- HUD描画更新 ---
    updateHud: function () {
      const bar = this.ensureHud();
      if (!bar) return;

      if (typeof titleScreen !== "undefined" && titleScreen) {
        bar.style.display = "none";
        this.setClearBanner(false);
        return;
      }
      bar.style.display = "block";
      bar.textContent = "";

      this.ensureStorageLoaded(false);

      const self = this;
      const info = this.getActivePlayerInfo();
      const presentLinks = this.getLinksPresentOnBoard();
      const standingLink = this.getLinkAtPlayer(info);
      const inLinkedStage = this.hubStack.length > 0 && presentLinks.length === 0;
      const canUndoNow = typeof backups !== "undefined" && Array.isArray(backups) && backups.length > 0;

      if (inLinkedStage) {
        const topFrame = this.hubStack[this.hubStack.length - 1];
        const stageName = topFrame.targetLevelName || this.getLevelDisplayName(curLevelNo);
        const alreadyCleared = this.isStageCleared(stageName);

        this.hud.mode = "stage";
        this.hud.currentName = stageName;
        this.hud.standingLinkTarget = null;
        this.hud.isCleared = alreadyCleared;
        this.hud.clearedCount = this.clearedLevels.size;
        this.hud.totalLinkedStages = 0;

        if (this.isClearingStage) {
          bar.style.borderColor = "#f5b700";
          bar.style.color = "#ffd866";
          bar.textContent = "★ STAGE CLEAR! — " + stageName;
          this.setClearBanner(true, stageName);
          return;
        }

        bar.style.borderColor = "#555568";
        bar.style.color = "#f0eee6";
        this.setClearBanner(false);

        const labelSpan = document.createElement("span");
        const clearTag = alreadyCleared ? " [★CLEARED]" : "";
        const posStr = info ? (" | " + info.playerName + " (" + info.x + ", " + info.y + ")") : "";
        labelSpan.textContent = stageName + clearTag + posStr;
        bar.appendChild(labelSpan);

        if (canUndoNow && typeof DoUndo === "function") {
          bar.appendChild(makeHudButton("Z: 戻す", function () {
            DoUndo(false, true);
            if (typeof canvasResize === "function") canvasResize();
            self.updateHud();
          }));
        }
        if (typeof textMode === "undefined" || !textMode) {
          bar.appendChild(makeHudButton("R: やり直す", function () {
            if (typeof DoRestart === "function") {
              DoRestart();
              if (typeof canvasResize === "function") canvasResize();
              self.updateHud();
            }
          }));
        }
        bar.appendChild(makeHudButton("M: マップへ戻る", function () {
          self.returnToParentHub({ fromWin: false });
        }));
        return;
      }

      bar.style.borderColor = "#555568";
      bar.style.color = "#f0eee6";
      this.setClearBanner(false);

      if (presentLinks.length > 0) {
        const hubName = this.getLevelDisplayName(curLevelNo);
        const stageLinks = presentLinks.filter(function (lk) { return !lk.isTargetHub; });
        const hubClearedCount = stageLinks.filter(function (lk) {
          return self.isStageCleared(lk.target);
        }).length;

        const standingIsHub = standingLink ? this.levelIndexIsHub(standingLink.targetIndex) : false;
        const standingCleared = (standingLink && !standingIsHub)
          ? this.isStageCleared(standingLink.target)
          : false;

        this.hud.mode = "hub";
        this.hud.currentName = standingLink ? standingLink.target : hubName;
        this.hud.standingLinkTarget = standingLink ? standingLink.target : null;
        this.hud.isCleared = standingCleared;
        this.hud.clearedCount = hubClearedCount;
        this.hud.totalLinkedStages = stageLinks.length;

        const progressStr = stageLinks.length > 0
          ? (" (" + hubClearedCount + "/" + stageLinks.length + ")")
          : "";

        const labelSpan = document.createElement("span");
        if (standingLink) {
          const badge = standingCleared ? " [★CLEARED]" : "";
          labelSpan.textContent = hubName + " ▶ " + standingLink.target + badge + progressStr;
          bar.appendChild(labelSpan);
          const enterLabel = standingIsHub
            ? "Enter: 移動"
            : (standingCleared ? "Enter: 再挑戦" : "Enter: 入る");
          bar.appendChild(makeHudButton(enterLabel, function () {
            self.enterLinkedLevel(standingLink, { viaAutoRule: false });
          }));
        } else {
          const posStr = info ? (" | " + info.playerName + " (" + info.x + ", " + info.y + ")") : "";
          labelSpan.textContent =
            hubName + " | Cleared: " + hubClearedCount + "/" + stageLinks.length + posStr;
          bar.appendChild(labelSpan);
        }

        if (canUndoNow && typeof DoUndo === "function") {
          bar.appendChild(makeHudButton("Z: 戻す", function () {
            DoUndo(false, true);
            if (typeof canvasResize === "function") canvasResize();
            self.updateHud();
          }));
        }

        if (this.hubStack.length > 0) {
          bar.appendChild(makeHudButton("M: 上位マップへ", function () {
            self.returnToParentHub({ fromWin: false });
          }));
        }

        const isDevEnv =
          (typeof IDE !== "undefined" && IDE) ||
          Boolean(state && state.metadata && state.metadata.debug);
        if (isDevEnv && this.clearedLevels.size > 0) {
          bar.appendChild(makeHudButton("セーブ初期化", function () {
            self.clearSaveData();
          }, "danger"));
        }
        return;
      }

      // リンクを持たない単体ステージ実行時
      const lvLabel = this.getCurrentLevelLabel();
      this.hud.mode = "standalone";
      this.hud.currentName = lvLabel;
      this.hud.standingLinkTarget = null;
      this.hud.isCleared = false;
      this.hud.clearedCount = this.clearedLevels.size;
      this.hud.totalLinkedStages = 0;

      if (!info) {
        bar.textContent = lvLabel + " | Player: not found";
        return;
      }

      const others = info.objectsHere.filter(function (n) {
        const low = String(n).toLowerCase();
        return low !== "background" && low !== String(info.playerName).toLowerCase();
      });

      bar.textContent =
        lvLabel +
        " | Active: " + info.playerName +
        " (" + info.x + ", " + info.y + ")" +
        " | Tile: [" + others.join(", ") + "]";
    },

    inspectState: function () {
      if (typeof state === "undefined" || !state) {
        console.warn("state が未定義です（ゲームをRUNしてから実行してください）");
        return;
      }
      this.ensureStorageLoaded(false);
      const lvNo = typeof curLevelNo !== "undefined" ? curLevelNo : null;
      const lv = (Array.isArray(state.levels) && lvNo !== null) ? state.levels[lvNo] : null;
      const summary = {
        curLevelNo: lvNo,
        storageKey: this.getStorageKey(),
        clearedLevels: Array.from(this.clearedLevels),
        hud: Object.assign({}, this.hud),
        hubStackDepth: this.hubStack.length,
        suppressLinkCellIndex: this.suppressLinkCellIndex,
        visibleLinks: this.getVisibleLinks(lvNo),
        currentLevelSample: lv ? {
          title: lv.title,
          section: lv.section,
          linksTop: lv.linksTop,
          message: lv.message
        } : null,
        backupsLength: typeof backups !== "undefined" ? backups.length : null
      };
      console.log("=== WorldMapExt.inspectState ===", summary);
      return summary;
    }
  };

  global.WorldMapExt = WorldMapExt;
})(window);
