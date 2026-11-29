/* global state, curLevel, curLevelNo, titleScreen, backups, linkStack */

(function (global) {
  "use strict";

  const HUD_ID = "wm-ext-hud";

  // 陰陽倉庫番の操作中プレイヤー名（PuzzleScript内部では小文字に正規化される）
  const ACTIVE_PLAYER_NAMES = new Set([
    "playeryangactive",
    "playeryinactive",
    "player"
  ]);

  const WorldMapExt = {
    initialized: false,
    hudEl: null,

    // --- 1. DOM版HUDバーの自動生成 ---
    ensureHud: function () {
      if (typeof document === "undefined" || !document.body) {
        return null;
      }

      // エディタ環境では右上のゲーム画面領域(#righttophalf)、単体実行では.gameContainer内に配置してツールバー被りを防ぐ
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
        "background: rgba(20, 20, 28, 0.88)",
        "color: #f0eee6",
        "border: 1px solid #555568",
        "border-radius: 6px",
        "padding: 6px 14px",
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

    // --- 2. 現在のレベル名を取得 ---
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

      // 操作中プレイヤー候補のIDを集める
      const activeIds = [];
      for (let id = 0; id < state.idDict.length; id++) {
        const objName = String(state.idDict[id] || "").toLowerCase();
        if (ACTIVE_PLAYER_NAMES.has(objName)) {
          activeIds.push(id);
        }
      }

      // 盤面走査（PuzzleScriptは列優先: index = x * height + y）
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

    // --- 4. HUDテキストの更新 ---
    updateHud: function () {
      const bar = this.ensureHud();
      if (!bar) return;

      if (typeof titleScreen !== "undefined" && titleScreen) {
        bar.style.display = "none";
        return;
      }
      bar.style.display = "block";

      const lvLabel = this.getCurrentLevelLabel();
      const info = this.getActivePlayerInfo();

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

    // --- エンジン側フック受け口 ---
    onLevelLoaded: function () {
      this.updateHud();
    },

    onTurnEnd: function () {
      this.updateHud();
    },

    // --- 5. 実環境の内部構造を調べるデバッグ関数（Consoleから実行） ---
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
        stateKeys: Object.keys(state),
        currentLevelKeys: lv ? Object.keys(lv) : [],
        currentLevelSample: lv ? {
          title: lv.title,
          section: lv.section,
          linksTop: lv.linksTop,
          message: lv.message,
          target: lv.target
        } : null,
        links: state.links || [],
        sections: state.sections || [],
        backupsLength: typeof backups !== "undefined" ? backups.length : null,
        linkStackLength: typeof linkStack !== "undefined" ? linkStack.length : null,
        metadata: state.metadata || null,
        idDictSample: Array.isArray(state.idDict) ? state.idDict.slice(0, 30) : []
      };
      console.log("=== WorldMapExt.inspectState ===", summary);
      return summary;
    }
  };

  global.WorldMapExt = WorldMapExt;
})(window);
