/* global state, curLevel, curLevelNo, titleScreen, textMode, winning, againing,
   messagetext, statusText, quittingMessageScreen, quittingTitleScreen,
   solving, levelEditorOpened, backups, restartTarget, linkStack, keybuffer,
   canvas, lastDownTarget,
   backupLevel, deepClone, gotoLevel, restoreLevel, RebuildLevelArrays,
   DoRestart, tryPlayCancelSound, updateLocalStorage, resetFlickDat,
   initSmoothCamera, updateCameraPositionTarget, clearInputHistory,
   canvasResize, redraw, playSound, unitTesting */

(function (global) {
  "use strict";

  const HUD_ID = "wm-ext-hud";
  const BANNER_ID = "wm-ext-clear-banner";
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

  function makeHudButton(label, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.style.cssText = [
      "pointer-events: auto",
      "cursor: pointer",
      "margin-left: 8px",
      "padding: 2px 8px",
      "font-size: 12px",
      "font-family: sans-serif",
      "color: #f0eee6",
      "background: #353849",
      "border: 1px solid #727694",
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

    // 親マップ退避スタック（多階層ワールド対応）
    hubStack: [],

    // マップ帰還直後の自動link再発火ループ防止ガード
    suppressLinkCellIndex: -1,

    // メッセージ画面を挟んでステージへ入った場合のUndo/Restart初期化フラグ
    pendingStageInit: false,

    // ステージクリア演出中フラグ（待機時間後に親マップへ帰還）
    isClearingStage: false,
    clearChimeTimer: null,

    // HUD状態スナップショット（デバッグ・テスト参照用）
    hud: {
      mode: "hub", // "hub" | "stage" | "standalone"
      currentName: "",
      standingLinkTarget: null,
      totalLinkedStages: 0
    },

    // --- 効果音フォールバック（SOUNDS未定義でも気持ちよく鳴らす） ---
    playFallbackSfx: function (eventName, seeds) {
      if (typeof playSound !== "function") return;
      if (typeof unitTesting !== "undefined" && unitTesting) return;
      if (
        typeof state !== "undefined" && state &&
        state.sfx_Events && state.sfx_Events[eventName] !== undefined
      ) {
        // スクリプト側で ENDLEVEL / STARTLEVEL / CANCEL が定義済みならそちらに任せる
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

    // --- クリア演出バナーの生成・表示切替 ---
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

    // --- 1. DOM版HUDバーの自動生成 ---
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

    // --- 2. レベル名・リンク解決ヘルパー ---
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
      const target = String(link.target || "").trim();
      const targetLow = target.toLowerCase();

      // 1. level <Title> 完全一致
      let idx = state.levels.findIndex(function (lv) {
        return lv && lv.title === target;
      });
      if (idx !== -1) return idx;

      // 2. section <Name> 完全一致
      idx = state.levels.findIndex(function (lv) {
        return lv && lv.section === target;
      });
      if (idx !== -1) return idx;

      // 3. 大文字小文字を無視した一致
      idx = state.levels.findIndex(function (lv) {
        return lv && (
          (lv.title && String(lv.title).toLowerCase() === targetLow) ||
          (lv.section && String(lv.section).toLowerCase() === targetLow)
        );
      });
      if (idx !== -1) return idx;

      // 4. compiler.js の targetNo フォールバック
      if (typeof link.targetNo === "number" && link.targetNo !== -9999) {
        const fallbackIdx = link.targetNo < 0 ? (-1 - link.targetNo) : link.targetNo;
        if (fallbackIdx >= 0 && fallbackIdx < state.levels.length) {
          return fallbackIdx;
        }
      }
      return -1;
    },

    // 指定レベル時点で有効な link 定義一覧を取得（同名オブジェクトは最新定義を優先）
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
        dedupedReversed.push({
          object: raw.object,
          objectKey: objKey,
          objectId: objDef && typeof objDef.id === "number" ? objDef.id : -1,
          target: raw.target,
          targetIndex: this.resolveLinkTargetIndex(raw),
          lineNumber: raw.lineNumber
        });
      }

      return dedupedReversed.reverse();
    },

    // 現在の盤面（curLevel）上に実際に配置されている link 一覧を取得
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
            present.push(lk);
            break;
          }
        }
      }
      return present;
    },

    // --- 3. 操作中プレイヤーの座標と足元オブジェクト名を取得 ---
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

    // Activeプレイヤーが現在乗っているマスの link 定義を返す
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

    // --- 4. ステージ入場・途中離脱・勝利帰還コア処理 ---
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

      // 自動 link ルール経由の場合、帰還直後の同一セルでは再入場を抑止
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

      // 1. 親マップの状態・Undo履歴・Restart基準を丸ごと退避
      const frame = {
        levelNo: curLevelNo,
        levelName: this.getLevelDisplayName(curLevelNo),
        snapshot: backupLevel(),
        restartSnapshot:
          typeof restartTarget !== "undefined" && restartTarget
            ? deepClone(restartTarget)
            : backupLevel(),
        backups: Array.isArray(backups) ? backups.slice() : [],
        enteredCellIndex: info ? info.cellIndex : -1,
        targetLevelNo: targetIndex,
        targetLevelName: link.target
      };
      this.hubStack.push(frame);
      this.suppressLinkCellIndex = -1;
      this.pendingStageInit = true;
      this.isClearingStage = false;
      this.setClearBanner(false);

      if (typeof linkStack !== "undefined") {
        linkStack = [];
      }

      this.playFallbackSfx("startlevel", DEFAULT_SFX_ENTER);

      // 2. 対象ステージへ遷移（負値インデックス指定で確実に levels[targetIndex] を開く）
      gotoLevel(-1 - targetIndex);

      // 3. ステージ内の Undo / Restart を親マップから完全分離
      if (typeof textMode !== "undefined" && !textMode) {
        backups = [];
        restartTarget = backupLevel();
        this.pendingStageInit = false;
      }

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

      const frame = this.hubStack.pop();
      this.pendingStageInit = false;
      this.isClearingStage = false;
      this.setClearBanner(false);

      // 1. エンジン側の一時状態をクリア
      if (typeof winning !== "undefined") winning = false;
      if (typeof againing !== "undefined") againing = false;
      if (typeof messagetext !== "undefined") messagetext = "";
      if (typeof statusText !== "undefined") statusText = "";
      if (typeof titleScreen !== "undefined") titleScreen = false;
      if (typeof textMode !== "undefined") textMode = false;
      if (typeof quittingMessageScreen !== "undefined") quittingMessageScreen = false;
      if (typeof quittingTitleScreen !== "undefined") quittingTitleScreen = false;
      if (typeof linkStack !== "undefined") linkStack = [];

      // 2. 親マップの盤面・Undo履歴・Restart基準を復元
      curLevelNo = frame.levelNo;
      curLevel = state.levels[curLevelNo].clone();
      RebuildLevelArrays();
      restoreLevel(frame.snapshot, true);

      backups = Array.isArray(frame.backups) ? frame.backups.slice() : [];
      restartTarget = frame.restartSnapshot ? deepClone(frame.restartSnapshot) : backupLevel();

      // 3. 扉の真上に戻った直後の自動再入場をガード
      this.suppressLinkCellIndex = frame.enteredCellIndex;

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

    // --- 5. キー入力・エンジンフックハンドラ ---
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

    // 標準の `link` ルールコマンドが発火した際のフック
    onEngineGotoLink: function () {
      const info = this.getActivePlayerInfo();
      if (info && info.cellIndex === this.suppressLinkCellIndex) {
        return true; // 帰還直後の自動再入場をブロック
      }
      const link = this.getLinkAtPlayer(info);
      if (!link) {
        return false;
      }
      return this.enterLinkedLevel(link, { viaAutoRule: true });
    },

    // リンクオブジェクトが存在するハブマップ上では WINCONDITIONS（All Goal on Box 等の空真成立）を抑止する
    shouldSuppressWinConditions: function () {
      return this.getLinksPresentOnBoard().length > 0;
    },

    // 勝利演出の待機秒数（ステージクリア時は余韻を持たせる）
    getWinDelaySeconds: function () {
      return this.isClearingStage ? STAGE_CLEAR_DELAY_SEC : 0.5;
    },

    // ステージ勝利時（DoWin）フック
    onLevelWon: function () {
      // クリア効果音（ENDLEVEL未定義時の2音チャイム）
      this.playFallbackSfx("endlevel", [DEFAULT_SFX_CLEAR_1, DEFAULT_SFX_CLEAR_2]);

      if (this.hubStack.length > 0) {
        if (typeof unitTesting !== "undefined" && unitTesting) {
          this.returnToParentHub({ fromWin: true });
          return true;
        }
        // 通常プレイ時は即座に戻らず、クリア音＋STAGE CLEAR演出を出して待機後に帰還する
        this.isClearingStage = true;
        this.updateHud();
        return false;
      }
      return false;
    },

    // 勝利待機時間（winning）満了後の遷移フック（nextLevel冒頭から呼ばれる）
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
      this.pendingStageInit = false;
      this.isClearingStage = false;
      if (this.clearChimeTimer) {
        clearTimeout(this.clearChimeTimer);
        this.clearChimeTimer = null;
      }
      this.setClearBanner(false);
      this.updateHud();
    },

    onLevelLoaded: function () {
      // メッセージ画面経由でステージ本体に入った直後の Undo/Restart 分離
      if (
        this.pendingStageInit &&
        this.hubStack.length > 0 &&
        typeof textMode !== "undefined" && !textMode
      ) {
        backups = [];
        restartTarget = backupLevel();
        this.pendingStageInit = false;
      }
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

    // --- 6. HUD描画更新 ---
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

      const self = this;
      const info = this.getActivePlayerInfo();
      const presentLinks = this.getLinksPresentOnBoard();
      const standingLink = this.getLinkAtPlayer(info);
      const inLinkedStage = this.hubStack.length > 0 && presentLinks.length === 0;

      if (inLinkedStage) {
        const topFrame = this.hubStack[this.hubStack.length - 1];
        const stageName = topFrame.targetLevelName || this.getLevelDisplayName(curLevelNo);
        this.hud.mode = "stage";
        this.hud.currentName = stageName;
        this.hud.standingLinkTarget = null;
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
        const posStr = info ? (" | " + info.playerName + " (" + info.x + ", " + info.y + ")") : "";
        labelSpan.textContent = stageName + posStr;
        bar.appendChild(labelSpan);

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
        this.hud.mode = "hub";
        this.hud.currentName = standingLink ? standingLink.target : hubName;
        this.hud.standingLinkTarget = standingLink ? standingLink.target : null;
        this.hud.totalLinkedStages = presentLinks.length;

        const labelSpan = document.createElement("span");
        if (standingLink) {
          labelSpan.textContent = hubName + " ▶ " + standingLink.target;
          bar.appendChild(labelSpan);
          bar.appendChild(makeHudButton("Enter: 入る", function () {
            self.enterLinkedLevel(standingLink, { viaAutoRule: false });
          }));
        } else {
          const posStr = info ? (" | Active: " + info.playerName + " (" + info.x + ", " + info.y + ")") : "";
          labelSpan.textContent = hubName + posStr + " | Stages: " + presentLinks.length;
          bar.appendChild(labelSpan);
        }

        if (this.hubStack.length > 0) {
          bar.appendChild(makeHudButton("M: 上位マップへ", function () {
            self.returnToParentHub({ fromWin: false });
          }));
        }
        return;
      }

      // リンクを持たない単体ステージ実行時（従来の診断表示も維持）
      const lvLabel = this.getCurrentLevelLabel();
      this.hud.mode = "standalone";
      this.hud.currentName = lvLabel;
      this.hud.standingLinkTarget = null;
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

    // --- 7. 実環境の内部構造を調べるデバッグ関数 ---
    inspectState: function () {
      if (typeof state === "undefined" || !state) {
        console.warn("state が未定義です（ゲームをRUNしてから実行してください）");
        return;
      }
      const lvNo = typeof curLevelNo !== "undefined" ? curLevelNo : null;
      const lv = (Array.isArray(state.levels) && lvNo !== null) ? state.levels[lvNo] : null;
      const summary = {
        curLevelNo: lvNo,
        curLevelSize: (typeof curLevel !== "undefined" && curLevel)
          ? { width: curLevel.width, height: curLevel.height, n_tiles: curLevel.n_tiles }
          : null,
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
        backupsLength: typeof backups !== "undefined" ? backups.length : null,
        metadata: state.metadata || null
      };
      console.log("=== WorldMapExt.inspectState ===", summary);
      return summary;
    }
  };

  global.WorldMapExt = WorldMapExt;
})(window);
