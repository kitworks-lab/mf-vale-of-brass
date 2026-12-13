import { PHASE, STATUS, SURFACE, TEAM, manhattan, tileKey } from './types.js';
import { MAP_SPECS, createMapByIndex, getTile } from './maps.js';
import { createUnit, getAbility } from './units.js';
import { computeMoveRange, computeVaultTiles, getUnitAt, reconstructPath } from './pathfinding.js';
import {
  computeAttackForecast,
  computeOverwatchCone,
  createRng,
  isValidAbilityTarget,
  resolveAbility,
} from './combat.js';
import { planEnemyTurn } from './ai.js';

export function buildTurnOrder(units) {
  return units
    .filter((u) => u.alive)
    .sort((a, b) => {
      if (b.initiative !== a.initiative) return b.initiative - a.initiative;
      if (a.team !== b.team) return a.team === TEAM.ALLY ? -1 : 1;
      return a.id < b.id ? -1 : 1;
    })
    .map((u) => u.id);
}

export function createGameState(stageIndex = 0, seed = 42) {
  const map = createMapByIndex(stageIndex);
  const units = map.spawns.map((s, idx) => createUnit(s, idx));
  const turnOrder = buildTurnOrder(units);
  const state = {
    stageIndex,
    seed,
    rng: createRng(seed),
    map,
    units,
    turnOrder,
    turnCursor: 0,
    round: 1,
    phase: PHASE.PLAYER_TURN,
    activeUnitId: null,
    selectedAbilityId: null,
    moveRange: new Map(),
    attackRangeTiles: [],
    hoverTile: null,
    hoverPath: [],
    hoverForecast: null,
    hoverOverwatchCone: [],
    undoStack: [],
    showGridLabels: false,
    showCampaignModal: false,
    showWelcomeBanner: true,
    combatLog: [
      { text: `${map.name} — ${map.brief}`, kind: 'info' },
    ],
    callouts: [],
    projectiles: [],
    particles: [],
    moveAnim: null,
    aiTimer: 0,
    stats: {
      turnsTaken: 1,
      combosTriggered: 0,
      shotsFired: 0,
      shotsHit: 0,
      shotsMissed: 0,
      coverBlocks: 0,
    },
    showcaseMode: null,
  };
  beginActiveUnitTurn(state, true);
  return state;
}

export function getActiveUnit(state) {
  return state.units.find((u) => u.id === state.activeUnitId && u.alive) || null;
}

export function getUnitById(state, id) {
  return state.units.find((u) => u.id === id) || null;
}

export function pushLog(state, text, kind = 'info') {
  state.combatLog.unshift({ text, kind, round: state.round });
  if (state.combatLog.length > 24) state.combatLog.length = 24;
}

export function spawnCallout(state, x, y, text, kind = 'hit', opts = {}) {
  state.callouts.push({
    x,
    y,
    text,
    kind,
    age: 0,
    ttl: opts.ttl ?? 2.3,
    offsetY: opts.offsetY ?? 0,
    pinned: Boolean(opts.pinned),
  });
}

export function spawnFireParticles(state, tiles, countPerTile = 8) {
  for (const t of tiles) {
    for (let i = 0; i < countPerTile; i++) {
      state.particles.push({
        x: t.x + (Math.random() - 0.5) * 0.65,
        y: t.y + (Math.random() - 0.5) * 0.65,
        z: Math.random() * 0.4,
        vz: 0.7 + Math.random() * 1.1,
        vx: (Math.random() - 0.5) * 0.25,
        vy: (Math.random() - 0.5) * 0.25,
        age: Math.random() * 0.3,
        ttl: 0.9 + Math.random() * 0.8,
        kind: i % 3 === 0 ? 'spark' : 'flame',
      });
    }
  }
}

export function recomputeRanges(state) {
  const unit = getActiveUnit(state);
  if (!unit || unit.team !== TEAM.ALLY || state.phase !== PHASE.PLAYER_TURN) {
    state.moveRange = new Map();
    state.attackRangeTiles = [];
    return;
  }

  state.moveRange = !unit.hasMoved && unit.ap > 0 ? computeMoveRange(state, unit) : new Map();

  const ab = getAbility(state.selectedAbilityId);
  const tiles = [];
  if (ab && unit.ap >= ab.apCost) {
    if (ab.kind === 'leap') {
      const leaps = computeVaultTiles(state, unit, ab.minRange, ab.maxRange, ab.maxHeightDelta);
      for (const p of leaps) tiles.push({ x: p.x, y: p.y, hasTarget: true });
    } else if (ab.kind === 'self' || ab.kind === 'rally') {
      tiles.push({ x: unit.x, y: unit.y, hasTarget: true });
    } else {
      for (let y = 0; y < state.map.height; y++) {
        for (let x = 0; x < state.map.width; x++) {
          const dist = manhattan(unit.x, unit.y, x, y);
          if (dist < ab.minRange || dist > ab.maxRange) continue;
          const valid = isValidAbilityTarget(state, unit, ab, x, y);
          tiles.push({ x, y, hasTarget: valid });
        }
      }
    }
  }
  state.attackRangeTiles = tiles;
}

export function selectAbility(state, abilityId) {
  const unit = getActiveUnit(state);
  if (!unit || unit.team !== TEAM.ALLY || state.phase !== PHASE.PLAYER_TURN) return false;
  if (!unit.abilities.includes(abilityId)) return false;
  state.selectedAbilityId = abilityId;
  recomputeRanges(state);
  if (state.hoverTile) updateHover(state, state.hoverTile.x, state.hoverTile.y);
  return true;
}

export function updateHover(state, tx, ty) {
  if (tx === null || ty === null || tx < 0 || ty < 0 || tx >= state.map.width || ty >= state.map.height) {
    state.hoverTile = null;
    state.hoverPath = [];
    state.hoverForecast = null;
    state.hoverOverwatchCone = [];
    return;
  }

  state.hoverTile = { x: tx, y: ty };
  state.hoverPath = [];
  state.hoverForecast = null;
  state.hoverOverwatchCone = [];

  const unit = getActiveUnit(state);
  if (!unit || unit.team !== TEAM.ALLY || state.phase !== PHASE.PLAYER_TURN) return;

  const ab = getAbility(state.selectedAbilityId);
  if (ab && unit.ap >= ab.apCost) {
    if (ab.kind === 'overwatch' && isValidAbilityTarget(state, unit, ab, tx, ty)) {
      state.hoverOverwatchCone = computeOverwatchCone(
        state.map,
        unit,
        tx - unit.x,
        ty - unit.y,
        ab.minRange,
        ab.maxRange
      );
      return;
    }
    if ((ab.kind === 'attack' || ab.kind === 'tile_aoe') && isValidAbilityTarget(state, unit, ab, tx, ty)) {
      state.hoverForecast = computeAttackForecast(state, unit, ab, tx, ty);
      return;
    }
  }

  // Otherwise check move path preview
  const key = tileKey(tx, ty);
  if (state.moveRange.has(key) && !state.moveRange.get(key).isOrigin) {
    state.hoverPath = reconstructPath(state.moveRange, tx, ty);
  }
}

function tickUnitStartStatuses(state, unit) {
  const tile = getTile(state.map, unit.x, unit.y);
  let burnDmg = 0;
  if (tile && tile.surface === SURFACE.FIRE) burnDmg += 4;
  if (unit.statuses[STATUS.BURNING] > 0) burnDmg += 3;

  if (burnDmg > 0) {
    unit.hp = Math.max(0, unit.hp - burnDmg);
    unit.hitFlash = 1;
    spawnCallout(state, unit.x, unit.y, `-${burnDmg} BURN`, 'combo');
    pushLog(state, `${unit.name} suffered ${burnDmg} Burn damage from flames.`, 'combo');
    if (unit.hp <= 0) {
      unit.alive = false;
      pushLog(state, `${unit.name} succumbed to the blaze!`, 'kill');
    }
  }

  for (const k of Object.keys(unit.statuses)) {
    unit.statuses[k] -= 1;
    if (unit.statuses[k] <= 0) delete unit.statuses[k];
  }
  if (!unit.statuses[STATUS.OVERWATCH]) {
    unit.overwatch = null;
  }
}

export function checkBattleEnd(state, audio = null) {
  const alliesAlive = state.units.some((u) => u.alive && u.team === TEAM.ALLY);
  const enemiesAlive = state.units.some((u) => u.alive && u.team === TEAM.ENEMY);
  if (!enemiesAlive) {
    state.phase = PHASE.VICTORY;
    state.moveRange = new Map();
    state.attackRangeTiles = [];
    state.hoverForecast = null;
    audio?.playVictory();
    return PHASE.VICTORY;
  }
  if (!alliesAlive) {
    state.phase = PHASE.DEFEAT;
    state.moveRange = new Map();
    state.attackRangeTiles = [];
    state.hoverForecast = null;
    audio?.playDefeat();
    return PHASE.DEFEAT;
  }
  return null;
}

export function calculateStarRating(state) {
  const totalAllies = state.units.filter((u) => u.team === TEAM.ALLY).length;
  const survivingAllies = state.units.filter((u) => u.team === TEAM.ALLY && u.alive).length;
  let stars = 1;
  if (survivingAllies >= Math.max(1, totalAllies - 1)) stars++;
  if (survivingAllies === totalAllies && (state.round <= 6 || state.stats.combosTriggered >= 2)) stars++;
  return Math.min(3, stars);
}

export function beginActiveUnitTurn(state, isInitial = false) {
  if (checkBattleEnd(state)) return;

  let attempts = 0;
  while (attempts < state.turnOrder.length + 2) {
    attempts++;
    if (state.turnCursor >= state.turnOrder.length) {
      state.turnCursor = 0;
      state.round += 1;
      state.stats.turnsTaken = state.round;
      state.turnOrder = buildTurnOrder(state.units);
    }
    const id = state.turnOrder[state.turnCursor];
    const unit = getUnitById(state, id);
    if (!unit || !unit.alive) {
      state.turnCursor++;
      continue;
    }

    state.activeUnitId = unit.id;
    unit.ap = unit.maxAp;
    unit.hasMoved = false;
    unit.hasActed = false;
    state.undoStack = [];
    state.hoverPath = [];
    state.hoverForecast = null;
    state.hoverOverwatchCone = [];

    if (!isInitial) {
      tickUnitStartStatuses(state, unit);
      if (!unit.alive) {
        if (checkBattleEnd(state)) return;
        state.turnCursor++;
        continue;
      }
    }

    if (unit.team === TEAM.ALLY) {
      state.phase = PHASE.PLAYER_TURN;
      state.selectedAbilityId = unit.abilities[0];
      recomputeRanges(state);
    } else {
      state.phase = PHASE.ENEMY_TURN;
      state.selectedAbilityId = null;
      state.moveRange = new Map();
      state.attackRangeTiles = [];
      state.aiTimer = 0.45;
    }
    return;
  }
}

export function triggerOverwatchCheck(state, mover, audio = null) {
  const watchers = state.units.filter(
    (u) => u.alive && u.team !== mover.team && u.overwatch && u.statuses[STATUS.OVERWATCH] > 0
  );
  for (const w of watchers) {
    const inCone = w.overwatch.tiles.some((t) => t.x === mover.x && t.y === mover.y);
    if (!inCone) continue;

    const ab = { ...getAbility(w.overwatch.abilityId), kind: 'attack' };
    w.overwatch = null;
    delete w.statuses[STATUS.OVERWATCH];
    spawnCallout(state, w.x, w.y, 'OVERWATCH!', 'combo', { offsetY: -22 });
    const res = resolveAbility(state, w, ab, mover.x, mover.y, state.rng);
    audio?.playAttack('ranged');
    for (const c of res.callouts) spawnCallout(state, c.x, c.y, c.text, c.kind, { offsetY: c.offsetY ?? 0 });
    for (const l of res.logEntries) pushLog(state, `[OVERWATCH] ${l.text}`, l.kind);
    for (const e of res.events) {
      if (e.type === 'projectile') state.projectiles.push({ ...e, progress: 0 });
    }
    if (!mover.alive) return true;
  }
  return false;
}

export function executeMove(state, destX, destY, audio = null, instant = false) {
  const unit = getActiveUnit(state);
  if (!unit || unit.hasMoved || unit.ap <= 0) return false;
  const key = tileKey(destX, destY);
  const entry = state.moveRange.get(key);
  if (!entry || entry.isOrigin) return false;

  const path = reconstructPath(state.moveRange, destX, destY);
  if (path.length === 0) return false;

  state.undoStack.push({
    unitId: unit.id,
    x: unit.x,
    y: unit.y,
    facing: { ...unit.facing },
    ap: unit.ap,
    hasMoved: unit.hasMoved,
  });

  unit.hasMoved = true;
  unit.ap = Math.max(0, unit.ap - 1);
  state.showWelcomeBanner = false;

  // Step along path checking Overwatch interrupts
  for (const step of path) {
    const dx = step.x - unit.x;
    const dy = step.y - unit.y;
    if (dx !== 0 || dy !== 0) unit.facing = { dx: Math.sign(dx), dy: Math.sign(dy) };
    unit.x = step.x;
    unit.y = step.y;
    const killed = triggerOverwatchCheck(state, unit, audio);
    if (killed) {
      unit.renderX = unit.x;
      unit.renderY = unit.y;
      state.undoStack = [];
      checkBattleEnd(state, audio);
      return true;
    }
  }

  if (instant) {
    unit.renderX = unit.x;
    unit.renderY = unit.y;
  } else {
    state.moveAnim = { unitId: unit.id, path: [{ x: state.undoStack[state.undoStack.length - 1].x, y: state.undoStack[state.undoStack.length - 1].y }, ...path], idx: 0, t: 0 };
  }
  audio?.playFootstep();
  recomputeRanges(state);
  updateHover(state, state.hoverTile?.x ?? null, state.hoverTile?.y ?? null);
  return true;
}

export function undoMove(state, audio = null) {
  if (state.phase !== PHASE.PLAYER_TURN || state.undoStack.length === 0) return false;
  const snap = state.undoStack.pop();
  const unit = getUnitById(state, snap.unitId);
  if (!unit || !unit.alive) return false;
  unit.x = snap.x;
  unit.y = snap.y;
  unit.renderX = snap.x;
  unit.renderY = snap.y;
  unit.facing = snap.facing;
  unit.ap = snap.ap;
  unit.hasMoved = snap.hasMoved;
  state.moveAnim = null;
  audio?.playSelect();
  recomputeRanges(state);
  updateHover(state, state.hoverTile?.x ?? null, state.hoverTile?.y ?? null);
  return true;
}

export function executeAbility(state, targetX, targetY, audio = null) {
  const unit = getActiveUnit(state);
  if (!unit || state.phase !== PHASE.PLAYER_TURN) return false;
  const ab = getAbility(state.selectedAbilityId);
  if (!ab || unit.ap < ab.apCost) return false;
  if (!isValidAbilityTarget(state, unit, ab, targetX, targetY)) return false;

  state.showWelcomeBanner = false;
  state.undoStack = [];
  unit.ap = Math.max(0, unit.ap - ab.apCost);
  unit.hasActed = true;

  const res = resolveAbility(state, unit, ab, targetX, targetY, state.rng);
  applyResolutionEffects(state, ab, res, audio);

  const ended = checkBattleEnd(state, audio);
  if (ended) return true;

  if (unit.ap <= 0 || ab.kind === 'overwatch') {
    endTurn(state, audio);
  } else {
    recomputeRanges(state);
    updateHover(state, state.hoverTile?.x ?? null, state.hoverTile?.y ?? null);
  }
  return true;
}

function applyResolutionEffects(state, ab, res, audio) {
  if (ab.kind === 'heal') audio?.playHeal();
  else if (ab.kind === 'attack' || ab.kind === 'tile_aoe') {
    audio?.playAttack(ab.style);
    if (res.hit) audio?.playHit(res.callouts.some((c) => c.kind === 'crit'));
    else audio?.playMiss();
  } else {
    audio?.playSelect();
  }

  for (const c of res.callouts) {
    spawnCallout(state, c.x, c.y, c.text, c.kind, { offsetY: c.offsetY ?? 0 });
  }
  for (const l of res.logEntries) {
    pushLog(state, l.text, l.kind);
  }
  for (const e of res.events) {
    if (e.type === 'projectile') state.projectiles.push({ ...e, progress: 0 });
    if (e.type === 'fire_burst') {
      audio?.playIgnite();
      spawnFireParticles(state, e.tiles, 12);
    }
  }
}

export function endTurn(state, audio = null) {
  if (state.phase === PHASE.VICTORY || state.phase === PHASE.DEFEAT) return;
  state.undoStack = [];
  state.turnCursor += 1;
  beginActiveUnitTurn(state, false);
  audio?.playSelect();
}

export function executeEnemyTurnStep(state, audio = null) {
  const unit = getActiveUnit(state);
  if (!unit || unit.team !== TEAM.ENEMY || state.phase !== PHASE.ENEMY_TURN) return false;

  const plan = planEnemyTurn(state, unit);
  if (plan) {
    if (plan.movePath.length > 0) {
      for (const step of plan.movePath) {
        const dx = step.x - unit.x;
        const dy = step.y - unit.y;
        if (dx !== 0 || dy !== 0) unit.facing = { dx: Math.sign(dx), dy: Math.sign(dy) };
        unit.x = step.x;
        unit.y = step.y;
        const killed = triggerOverwatchCheck(state, unit, audio);
        if (killed) {
          unit.renderX = unit.x;
          unit.renderY = unit.y;
          checkBattleEnd(state, audio);
          if (state.phase !== PHASE.VICTORY && state.phase !== PHASE.DEFEAT) {
            state.turnCursor++;
            beginActiveUnitTurn(state, false);
          }
          return true;
        }
      }
      unit.renderX = unit.x;
      unit.renderY = unit.y;
      audio?.playFootstep();
    }

    if (plan.ability && plan.targetX !== null && plan.targetY !== null) {
      if (isValidAbilityTarget(state, unit, plan.ability, plan.targetX, plan.targetY)) {
        const res = resolveAbility(state, unit, plan.ability, plan.targetX, plan.targetY, state.rng);
        applyResolutionEffects(state, plan.ability, res, audio);
      }
    }
  }

  if (checkBattleEnd(state, audio)) return true;
  state.turnCursor += 1;
  beginActiveUnitTurn(state, false);
  return true;
}

export function updateEngine(state, dt, audio = null) {
  const clampedDt = Math.min(0.05, dt);

  for (const u of state.units) {
    if (u.hitFlash > 0) u.hitFlash = Math.max(0, u.hitFlash - clampedDt * 3.5);
  }

  if (state.moveAnim) {
    const u = getUnitById(state, state.moveAnim.unitId);
    if (!u || !u.alive) {
      state.moveAnim = null;
    } else {
      state.moveAnim.t += clampedDt * 8.5;
      while (state.moveAnim && state.moveAnim.t >= 1) {
        state.moveAnim.t -= 1;
        state.moveAnim.idx++;
        if (state.moveAnim.idx >= state.moveAnim.path.length - 1) {
          const last = state.moveAnim.path[state.moveAnim.path.length - 1];
          u.renderX = last.x;
          u.renderY = last.y;
          state.moveAnim = null;
          break;
        }
      }
      if (state.moveAnim) {
        const a = state.moveAnim.path[state.moveAnim.idx];
        const b = state.moveAnim.path[state.moveAnim.idx + 1];
        u.renderX = a.x + (b.x - a.x) * state.moveAnim.t;
        u.renderY = a.y + (b.y - a.y) * state.moveAnim.t;
      }
    }
  }

  for (let i = state.projectiles.length - 1; i >= 0; i--) {
    state.projectiles[i].progress += clampedDt * 3.6;
    if (state.projectiles[i].progress >= 1) state.projectiles.splice(i, 1);
  }

  for (let i = state.callouts.length - 1; i >= 0; i--) {
    const c = state.callouts[i];
    if (!c.pinned) {
      c.age += clampedDt;
      if (c.age >= c.ttl) state.callouts.splice(i, 1);
    }
  }

  for (let i = state.particles.length - 1; i >= 0; i--) {
    const p = state.particles[i];
    p.age += clampedDt;
    p.x += p.vx * clampedDt;
    p.y += p.vy * clampedDt;
    p.z += p.vz * clampedDt;
    if (p.age >= p.ttl) state.particles.splice(i, 1);
  }

  // Ambient fire sparks on burning tiles
  if (state.particles.length < 48) {
    for (let y = 0; y < state.map.height; y++) {
      for (let x = 0; x < state.map.width; x++) {
        if (state.map.tiles[y][x].surface === SURFACE.FIRE && Math.random() < clampedDt * 2.5) {
          spawnFireParticles(state, [{ x, y }], 1);
        }
      }
    }
  }

  if (state.phase === PHASE.ENEMY_TURN && !state.moveAnim && state.projectiles.length === 0) {
    state.aiTimer -= clampedDt;
    if (state.aiTimer <= 0) {
      executeEnemyTurnStep(state, audio);
    }
  }
}

function positionUnit(state, id, x, y, hp = null, facing = null) {
  const u = getUnitById(state, id);
  if (!u) return null;
  u.x = x;
  u.y = y;
  u.renderX = x;
  u.renderY = y;
  if (hp !== null) u.hp = hp;
  if (facing) u.facing = facing;
  return u;
}

export function loadShowcasePreset(key, seed = 42) {
  if (key === 'cover') {
    const state = createGameState(0, seed);
    state.showcaseMode = 'cover';
    state.showWelcomeBanner = false;
    state.round = 2;
    state.stats.turnsTaken = 2;

    positionUnit(state, 'ally_arbalest', 2, 0, 28, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_alchemist', 2, 2, 26, { dx: 1, dy: 0 });
    const bulwark = positionUnit(state, 'ally_bulwark', 2, 4, 34, { dx: 1, dy: 0 });
    bulwark.statuses[STATUS.GUARDING] = 1;
    positionUnit(state, 'ally_lancer', 1, 5, 30, { dx: 1, dy: 0 });

    positionUnit(state, 'enemy_iron1', 5, 3, 20, { dx: 0, dy: 1 });
    positionUnit(state, 'enemy_iron2', 8, 4, 28, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_bow1', 8, 2, 22, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_hex1', 6, 6, 24, { dx: -1, dy: 0 });

    state.activeUnitId = 'ally_alchemist';
    state.turnCursor = state.turnOrder.indexOf('ally_alchemist');
    state.phase = PHASE.PLAYER_TURN;
    const lyra = getActiveUnit(state);
    lyra.ap = 2;
    lyra.hasMoved = false;
    state.selectedAbilityId = 'ember_lance';
    recomputeRanges(state);
    updateHover(state, 5, 3);

    state.combatLog = [
      { text: 'Cassian locked Phalanx Brace at the viaduct bridgehead (+30% Guard).', kind: 'info' },
      { text: 'Talia wounded Ironclad I from High Ground for 12 DMG (roll 28 <= 95%).', kind: 'hit' },
      { text: 'Lyra holds High Ground — Ember Lance primed to ignite Bridge Oil slick!', kind: 'combo' },
    ];
    return state;
  }

  if (key === 'combo') {
    const state = createGameState(0, seed);
    state.showcaseMode = 'combo';
    state.showWelcomeBanner = false;
    state.round = 3;
    state.stats = { turnsTaken: 3, combosTriggered: 2, shotsFired: 7, shotsHit: 5, shotsMissed: 2, coverBlocks: 2 };

    for (const [fx, fy] of [[5, 3], [5, 4], [6, 3], [6, 4]]) {
      state.map.tiles[fy][fx].surface = SURFACE.FIRE;
      state.map.tiles[fy][fx].oilBarrel = false;
    }

    positionUnit(state, 'ally_arbalest', 2, 0, 28, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_alchemist', 1, 2, 26, { dx: 1, dy: 0 });
    const bulwark = positionUnit(state, 'ally_bulwark', 2, 4, 34, { dx: 1, dy: 0 });
    bulwark.statuses[STATUS.GUARDING] = 1;
    positionUnit(state, 'ally_lancer', 6, 1, 27, { dx: 1, dy: 0 });

    const i1 = positionUnit(state, 'enemy_iron1', 5, 4, 6, { dx: -1, dy: 0 });
    i1.statuses[STATUS.BURNING] = 2;
    i1.hitFlash = 0.6;
    const i2 = positionUnit(state, 'enemy_iron2', 6, 3, 12, { dx: -1, dy: 0 });
    i2.statuses[STATUS.BURNING] = 2;
    positionUnit(state, 'enemy_bow1', 8, 2, 8, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_hex1', 8, 5, 24, { dx: -1, dy: 0 });

    state.activeUnitId = 'ally_lancer';
    state.turnCursor = state.turnOrder.indexOf('ally_lancer');
    state.phase = PHASE.PLAYER_TURN;
    state.selectedAbilityId = 'skewer_thrust';
    recomputeRanges(state);

    spawnCallout(state, 5, 4, 'IGNITED OIL! +8 BURN', 'combo', { pinned: true, offsetY: -18 });
    spawnCallout(state, 8, 2, 'CRIT 24! High Ground', 'crit', { pinned: true, offsetY: -16 });
    spawnCallout(state, 2, 4, 'MISS · Stone Cover -25%', 'miss', { pinned: true, offsetY: -16 });
    spawnFireParticles(state, [{ x: 5, y: 3 }, { x: 5, y: 4 }, { x: 6, y: 3 }, { x: 6, y: 4 }], 10);

    state.combatLog = [
      { text: 'Siege Bow missed Cassian (roll 74 > 58%) — Stone Cover -25%', kind: 'miss' },
      { text: 'Talia hit Siege Bow with Broadhead Bolt for 24 CRIT (High Ground +15%).', kind: 'crit' },
      { text: 'COMBO: Lyra ignited 4 Oil tiles with Ember Lance (+8 Burn)!', kind: 'combo' },
    ];
    return state;
  }

  if (key === 'siege') {
    const state = createGameState(2, seed);
    state.showcaseMode = 'siege';
    state.showWelcomeBanner = false;
    state.round = 2;
    state.stats.turnsTaken = 2;

    const talia = positionUnit(state, 'ally_arbalest', 2, 2, 28, { dx: 1, dy: 0 });
    talia.statuses[STATUS.OVERWATCH] = 1;
    talia.overwatch = {
      abilityId: 'vigilant_watch',
      dirX: 4,
      dirY: 1,
      tiles: computeOverwatchCone(state.map, talia, 4, 1, 2, 5),
    };
    positionUnit(state, 'ally_bulwark', 8, 2, 34, { dx: -1, dy: 0 });
    positionUnit(state, 'ally_alchemist', 1, 3, 26, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_lancer', 2, 6, 28, { dx: 1, dy: 0 });

    positionUnit(state, 'enemy_boss', 9, 4, 44, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_iron1', 6, 4, 26, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_iron2', 7, 6, 32, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_bow1', 7, 2, 16, { dx: -1, dy: 0 });
    positionUnit(state, 'enemy_hex1', 10, 1, 24, { dx: -1, dy: 0 });

    state.activeUnitId = 'ally_bulwark';
    state.turnCursor = state.turnOrder.indexOf('ally_bulwark');
    state.phase = PHASE.PLAYER_TURN;
    state.selectedAbilityId = 'shield_bash';
    recomputeRanges(state);
    updateHover(state, 7, 2);

    state.combatLog = [
      { text: 'Talia set Vigilant Watch across the Obsidian Bastion bridge choke.', kind: 'info' },
      { text: 'Cassian seized the upper rampart — Shield Bash lined up for a Cliff Fall!', kind: 'combo' },
      { text: 'Dread Captain advances through the oil moat courtyard.', kind: 'info' },
    ];
    return state;
  }

  if (key === 'victory') {
    const state = createGameState(0, seed);
    state.showcaseMode = 'victory';
    state.showWelcomeBanner = false;
    state.round = 4;
    state.stats = {
      turnsTaken: 4,
      combosTriggered: 3,
      shotsFired: 12,
      shotsHit: 10,
      shotsMissed: 2,
      coverBlocks: 2,
    };

    positionUnit(state, 'ally_bulwark', 5, 3, 31, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_arbalest', 2, 1, 28, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_alchemist', 4, 3, 26, { dx: 1, dy: 0 });
    positionUnit(state, 'ally_lancer', 6, 3, 24, { dx: 1, dy: 0 });

    for (const u of state.units) {
      if (u.team === TEAM.ENEMY) {
        u.hp = 0;
        u.alive = false;
      }
    }
    state.map.tiles[4][6].surface = SURFACE.FIRE;
    state.phase = PHASE.VICTORY;
    state.moveRange = new Map();
    state.attackRangeTiles = [];
    state.combatLog = [
      { text: 'Darius defeated Hexbinder with Skewer Thrust (18 CRIT Flank).', kind: 'kill' },
      { text: 'COMBO: Lyra ignited 4 Oil tiles with Ember Lance (+8 Burn)!', kind: 'combo' },
      { text: 'Sunken Viaduct secured — all Legion forces routed!', kind: 'heal' },
    ];
    return state;
  }

  return createGameState(0, seed);
}

export function getStageCount() {
  return MAP_SPECS.length;
}
