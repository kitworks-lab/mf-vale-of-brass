import { PHASE, TEAM, tileKey } from './types.js';
import { getAbility } from './units.js';
import { createAudio } from './audio.js';
import {
  createGameState,
  endTurn,
  executeAbility,
  executeMove,
  getActiveUnit,
  getStageCount,
  loadShowcasePreset,
  selectAbility,
  undoMove,
  updateEngine,
  updateHover,
} from './engine.js';
import { isValidAbilityTarget } from './combat.js';
import { createRenderer } from './renderer.js';
import { createHud } from './hud.js';

const params = new URLSearchParams(window.location.search);
const shotParam = params.get('shot');
const seedParam = Number(params.get('seed'));
const initialSeed = Number.isFinite(seedParam) && seedParam > 0 ? seedParam : 42;
const stageParam = Number(params.get('stage'));
const initialStage = Number.isInteger(stageParam) && stageParam >= 0 && stageParam < getStageCount() ? stageParam : 0;

const canvas = document.getElementById('battle-canvas');
const hudRoot = document.getElementById('hud-root');

const audio = createAudio();
const renderer = createRenderer(canvas);

let state = shotParam
  ? loadShowcasePreset(shotParam, initialSeed)
  : createGameState(initialStage, initialSeed);

function syncHud(force = false) {
  hud.update(state, renderer, force);
}

const hud = createHud(
  hudRoot,
  {
    onSelectAbility(abilityId) {
      if (selectAbility(state, abilityId)) {
        audio.playSelect();
        syncHud(true);
      }
    },
    onUndo() {
      if (undoMove(state, audio)) syncHud(true);
    },
    onEndTurn() {
      if (state.phase === PHASE.PLAYER_TURN) {
        endTurn(state, audio);
        syncHud(true);
      }
    },
    onToggleCampaign() {
      state.showCampaignModal = !state.showCampaignModal;
      audio.playSelect();
      syncHud(true);
    },
    onCloseCampaign() {
      state.showCampaignModal = false;
      audio.playSelect();
      syncHud(true);
    },
    onToggleGrid() {
      state.showGridLabels = !state.showGridLabels;
      audio.playSelect();
      syncHud(true);
    },
    onToggleSound() {
      audio.toggleMute();
      syncHud(true);
    },
    onRestart() {
      state = createGameState(state.stageIndex, initialSeed);
      audio.playSelect();
      syncHud(true);
    },
    onNextStage() {
      const next = Math.min(getStageCount() - 1, state.stageIndex + 1);
      state = createGameState(next, initialSeed);
      audio.playSelect();
      syncHud(true);
    },
    onLoadStage(idx) {
      state = createGameState(idx, initialSeed);
      state.showCampaignModal = false;
      audio.playSelect();
      syncHud(true);
    },
  },
  audio
);

function handleResize() {
  const rect = canvas.parentElement.getBoundingClientRect();
  renderer.resize(rect.width || window.innerWidth, rect.height || window.innerHeight);
  syncHud(true);
}

window.addEventListener('resize', handleResize);
handleResize();

function getCanvasPoint(ev) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ev.clientX - rect.left,
    y: ev.clientY - rect.top,
  };
}

canvas.addEventListener('mousemove', (ev) => {
  if (state.showCampaignModal || state.phase !== PHASE.PLAYER_TURN) return;
  const pt = getCanvasPoint(ev);
  const tile = renderer.screenToTile(pt.x, pt.y, state.map);
  if (!tile) {
    if (state.hoverTile !== null) {
      updateHover(state, null, null);
      syncHud();
    }
    canvas.style.cursor = 'default';
    return;
  }

  if (!state.hoverTile || state.hoverTile.x !== tile.x || state.hoverTile.y !== tile.y) {
    updateHover(state, tile.x, tile.y);
    syncHud();
  }

  const active = getActiveUnit(state);
  const ab = getAbility(state.selectedAbilityId);
  const canAct = Boolean(active && ab && active.ap >= ab.apCost && isValidAbilityTarget(state, active, ab, tile.x, tile.y));
  const moveEntry = state.moveRange.get(tileKey(tile.x, tile.y));
  const canMove = Boolean(moveEntry && !moveEntry.isOrigin);
  canvas.style.cursor = canAct ? 'crosshair' : canMove ? 'pointer' : 'default';
});

canvas.addEventListener('mouseleave', () => {
  if (shotParam) return; // preserve showcase hover preview if mouse exits
  updateHover(state, null, null);
  syncHud();
});

canvas.addEventListener('click', (ev) => {
  if (state.showCampaignModal || state.phase !== PHASE.PLAYER_TURN) return;
  const pt = getCanvasPoint(ev);
  const tile = renderer.screenToTile(pt.x, pt.y, state.map);
  if (!tile) return;

  const active = getActiveUnit(state);
  if (!active || active.team !== TEAM.ALLY) return;

  const ab = getAbility(state.selectedAbilityId);
  if (ab && active.ap >= ab.apCost && isValidAbilityTarget(state, active, ab, tile.x, tile.y)) {
    executeAbility(state, tile.x, tile.y, audio);
    syncHud(true);
    return;
  }

  const moveEntry = state.moveRange.get(tileKey(tile.x, tile.y));
  if (moveEntry && !moveEntry.isOrigin) {
    executeMove(state, tile.x, tile.y, audio);
    syncHud(true);
  }
});

canvas.addEventListener('contextmenu', (ev) => {
  ev.preventDefault();
  if (state.showCampaignModal) {
    state.showCampaignModal = false;
    syncHud(true);
    return;
  }
  if (undoMove(state, audio)) {
    syncHud(true);
  } else {
    updateHover(state, null, null);
    syncHud(true);
  }
});

window.addEventListener('keydown', (ev) => {
  if (ev.repeat) return;
  const key = ev.key.toLowerCase();

  if (key === 'escape') {
    if (state.showCampaignModal) {
      state.showCampaignModal = false;
      syncHud(true);
    } else {
      updateHover(state, null, null);
      syncHud(true);
    }
    return;
  }

  if (key === 'm') {
    state.showCampaignModal = !state.showCampaignModal;
    audio.playSelect();
    syncHud(true);
    return;
  }
  if (key === 'g') {
    state.showGridLabels = !state.showGridLabels;
    audio.playSelect();
    syncHud(true);
    return;
  }
  if (key === 'x') {
    audio.toggleMute();
    syncHud(true);
    return;
  }
  if (key === 'r') {
    state = createGameState(state.stageIndex, initialSeed);
    audio.playSelect();
    syncHud(true);
    return;
  }

  if (state.showCampaignModal || state.phase !== PHASE.PLAYER_TURN) return;

  const active = getActiveUnit(state);
  if (!active) return;

  if (key === '1' || key === '2' || key === '3') {
    const idx = Number(key) - 1;
    const abId = active.abilities[idx];
    if (abId && selectAbility(state, abId)) {
      audio.playSelect();
      syncHud(true);
    }
    return;
  }

  if (key === 'z') {
    if (undoMove(state, audio)) syncHud(true);
    return;
  }

  if (key === ' ' || key === 'e') {
    ev.preventDefault();
    endTurn(state, audio);
    syncHud(true);
  }
});

// Expose inspection debug helper for automated testing & verification
window.__GAME_DEBUG = {
  getState: () => state,
  getLayout: () => renderer.getLayout(),
  tileToScreen: (x, y, h) => renderer.tileToScreen(x, y, h),
  screenToTile: (x, y) => renderer.screenToTile(x, y, state.map),
  loadShot: (name) => {
    state = loadShowcasePreset(name, initialSeed);
    syncHud(true);
    return state;
  },
  loadStage: (idx) => {
    state = createGameState(idx, initialSeed);
    syncHud(true);
    return state;
  },
};

let lastTs = performance.now();
let framesRendered = 0;

function tick(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
  lastTs = now;

  updateEngine(state, dt, audio);
  renderer.render(state, now / 1000);
  syncHud();

  framesRendered++;
  if (shotParam && framesRendered >= 2 && !window.__SHOT_READY) {
    window.__SHOT_READY = true;
  }

  requestAnimationFrame(tick);
}

syncHud(true);
requestAnimationFrame(tick);
