import test from 'node:test';
import assert from 'node:assert/strict';

import { COVER, PHASE, STATUS, SURFACE, TEAM, TERRAIN, tileKey } from '../game/src/types.js';
import { MAP_SPECS, createMapByIndex, getTile } from '../game/src/maps.js';
import { ABILITIES, getAbility } from '../game/src/units.js';
import {
  canStepBetween,
  computeMoveRange,
  computeVaultTiles,
  isWalkableTerrain,
  tileMoveCost,
} from '../game/src/pathfinding.js';
import {
  computeAttackForecast,
  computeOverwatchCone,
  isValidAbilityTarget,
  resolveAbility,
} from '../game/src/combat.js';
import { planEnemyTurn } from '../game/src/ai.js';
import {
  createGameState,
  executeAbility,
  getUnitById,
  loadShowcasePreset,
  selectAbility,
  triggerOverwatchCheck,
} from '../game/src/engine.js';

function placeUnit(unit, x, y, facing = null) {
  unit.x = x;
  unit.y = y;
  unit.renderX = x;
  unit.renderY = y;
  if (facing) unit.facing = facing;
}

function fixedRng({ percent = 10, intVal = null } = {}) {
  return {
    next: () => 0.1,
    percent: () => percent,
    int: (min, max) => (intVal !== null ? intVal : min),
  };
}

test('(a) all 3 campaign maps load cleanly with valid dimensions, elevations, and non-overlapping spawns', () => {
  assert.equal(MAP_SPECS.length, 3);

  for (let i = 0; i < MAP_SPECS.length; i++) {
    const map = createMapByIndex(i);
    assert.ok(map.width >= 10 && map.height >= 8, `map ${map.id} should have tactical dimensions`);
    assert.equal(map.tiles.length, map.height);

    for (let y = 0; y < map.height; y++) {
      assert.equal(map.tiles[y].length, map.width);
      for (let x = 0; x < map.width; x++) {
        const t = map.tiles[y][x];
        assert.ok(Number.isInteger(t.height) && t.height >= 0 && t.height <= 3);
        assert.ok(Object.values(TERRAIN).includes(t.terrain));
      }
    }

    const occupied = new Set();
    assert.ok(map.spawns.length >= 8, `map ${map.id} should have allies and enemies`);
    for (const s of map.spawns) {
      const t = getTile(map, s.x, s.y);
      assert.ok(t, `spawn ${s.id} in bounds`);
      assert.ok(isWalkableTerrain(t.terrain), `spawn ${s.id} on walkable tile`);
      const key = tileKey(s.x, s.y);
      assert.ok(!occupied.has(key), `spawn ${s.id} must not overlap at (${s.x},${s.y})`);
      occupied.add(key);
    }
  }
});

test('(b) pathfinding respects walls/pillars, water/oil costs, elevation steps, and Gale Lancer Vault Leap', () => {
  const state = createGameState(0, 42);
  const lancer = getUnitById(state, 'ally_lancer');

  // Verify tile costs
  assert.equal(tileMoveCost({ terrain: TERRAIN.STONE, surface: SURFACE.NONE }), 1);
  assert.equal(tileMoveCost({ terrain: TERRAIN.WATER, surface: SURFACE.NONE }), 2);
  assert.equal(tileMoveCost({ terrain: TERRAIN.STONE, surface: SURFACE.OIL }), 2);

  // Elevation step helper rejects delta >= 2
  assert.equal(canStepBetween({ height: 1 }, { height: 2 }), true);
  assert.equal(canStepBetween({ height: 0 }, { height: 2 }), false);

  // Place lancer at (2, 1) next to parapet at (3, 1) and water beyond (4, 1)
  placeUnit(lancer, 2, 1);
  const moveRange = computeMoveRange(state, lancer);
  // Parapet at (3, 1) is unwalkable
  assert.equal(moveRange.has(tileKey(3, 1)), false);
  // Water at (4, 1) has height 0 vs height 2 at (2, 1) — cannot step directly across parapet/cliff
  assert.equal(moveRange.has(tileKey(4, 1)), false);

  // Check oil cost: place lancer on bridgehead (4, 3) adjacent to oil tile (5, 3)
  // Clear enemy on (6,3) so path isn't blocked by enemy
  const i1 = getUnitById(state, 'enemy_iron1');
  placeUnit(i1, 8, 5);
  placeUnit(lancer, 4, 3);
  const bridgeRange = computeMoveRange(state, lancer);
  assert.equal(bridgeRange.get(tileKey(5, 3))?.cost, 2, 'entering Oil tile costs 2 movement');

  // Verify Gale Lancer Vault Leap jumps across river water & up to 2 elevation delta
  placeUnit(lancer, 3, 2); // height 1, next to water (4,2) and (5,2)
  const vaultTiles = computeVaultTiles(state, lancer, 2, 3, 2);
  const vaultKeys = new Set(vaultTiles.map((p) => tileKey(p.x, p.y)));
  // Can vault across river (4,2)&(5,2) onto dry east bank (6,2) at manhattan distance 3
  assert.ok(vaultKeys.has(tileKey(6, 2)), 'Vault Leap should cross river tiles onto east bank');
  // Cannot land on water or parapet
  assert.equal(vaultKeys.has(tileKey(4, 2)), false, 'Vault Leap cannot land in water');
  assert.equal(vaultKeys.has(tileKey(3, 0)), false, 'Vault Leap cannot land on parapet');
});

test('(c) combat forecast applies High Ground, Low Ground, Directional Cover, and Flank accurately', () => {
  const state = createGameState(0, 42);
  const arbalest = getUnitById(state, 'ally_arbalest');
  const ironclad = getUnitById(state, 'enemy_iron1');
  const bolt = getAbility('broadhead_bolt');

  // High Ground (+15% Hit, +3 DMG) without cover or flank:
  // Arbalest at (2, 2) h=2, Ironclad at (5, 4) h=1 facing west toward attacker (no cover at (5,4))
  placeUnit(arbalest, 2, 2);
  placeUnit(ironclad, 5, 4, { dx: -1, dy: 0 });
  const highFc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.ok(highFc.modifiers.some((m) => m.label === 'High Ground +15%'));
  assert.equal(highFc.minDmg, bolt.minDmg + 3);
  assert.equal(highFc.maxDmg, bolt.maxDmg + 3);
  assert.equal(highFc.hitChance, Math.min(98, bolt.baseHit + 15));

  // Low Ground (-10% Hit): Arbalest at (5, 4) h=1 shooting up at Ironclad at (8, 2) h=2 facing attacker
  // Check (8,2) has no cover on W/S: (7,2) is ',' h=1, (8,3) is '.' h=2 (wait height+1? no h=2 == h=2)
  placeUnit(arbalest, 5, 4);
  placeUnit(ironclad, 8, 2, { dx: -1, dy: 0 });
  const lowFc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.ok(lowFc.modifiers.some((m) => m.label === 'Low Ground -10%'));
  assert.equal(lowFc.minDmg, bolt.minDmg);

  // Directional Half Cover (-25%): Parapet at (7, 3) provides W cover to unit at (8, 3)
  // Put attacker at (5, 3) h=1 and target at (8, 3) h=2? Wait use same height:
  // Parapet at (3, 1) h=2 gives E/W half cover to (2, 1) h=2 when attacked from east (6, 1) h=1?
  // Better: Parapet at (6, 5) h=1 gives W half cover to (7, 5) h=1 when attacked from west (4, 5)? (4,5) is water.
  // Use (7, 3) parapet (h=1) giving S cover to (7, 4) h=1 when attacked from N? No (7,3) is N of (7,4), so attacker at (7, 1) h=2 -> cover N!
  // Let's use same-height Half Cover: Map 0 has parapet at (6, 5) h=1. Target at (7, 5) h=1, attacker at (5, 5)? water.
  // Target at (7, 5) h=1 has parapet to its W at (6, 5). Attacker at (3, 5) water? No, (2, 5) h=1 is dist 5!
  placeUnit(arbalest, 2, 5); // h=1
  placeUnit(ironclad, 7, 5, { dx: -1, dy: 0 }); // h=1, parapet at (6,5) to its W -> Half Cover -25%
  const halfCoverFc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.equal(halfCoverFc.coverInfo.level, COVER.HALF);
  assert.equal(halfCoverFc.coverInfo.penalty, -25);
  assert.ok(halfCoverFc.modifiers.some((m) => m.label === 'Stone Cover -25%'));

  // Directional Full Cover (-45%): Map 0 has Brazier at (9, 4) h=1 (FULL cover to E of (8, 4)) and Pillar at (9, 3).
  // Actually let's test Full Cover with Brazier at (9, 4): target at (8, 4) h=1 has FULL cover to its E, or target at (8, 5) h=1?
  // Better: Map 2 has Brazier at (3, 1) -> target at (2, 1) has FULL cover on E.
  const state2 = createGameState(1, 42); // Map 1 has Pillar at (3, 0) h=2, (7, 0) h=3, (9, 3) h=2, (2, 6) h=2
  const arb2 = getUnitById(state2, 'ally_arbalest');
  const iron2 = getUnitById(state2, 'enemy_iron1');
  // Map 1: Pillar at (2, 6) h=2, walkable stone at (3, 6) h=2, walkable stone at (1, 6) h=1.
  // Wait: LOS is blocked if ray goes through pillar! For Full Cover without blocking LOS, attack slightly angled or adjacent?
  // Check hasLineOfSight: if target is at (3, 6) and pillar is at (2, 6), attacker at (0, 7) has dx=-3, dy=1 -> ray may skip (2,6) or test (9,3) pillar with target (8,3) and attacker (9,5)?
  // Let's check Map 0 Brazier at (9, 4): Brazier does NOT block LOS and gives FULL cover!
  // Target at (9, 5) h=1 has Brazier at (9, 4) to its N -> Full Cover (-45%) when attacked from N (9, 2) h=1!
  placeUnit(arbalest, 9, 2); // ',' h=1
  placeUnit(ironclad, 9, 5, { dx: 0, dy: -1 }); // ',' h=1, Brazier at (9, 4) to its N
  const fullCoverFc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.equal(fullCoverFc.coverInfo.level, COVER.FULL);
  assert.equal(fullCoverFc.coverInfo.penalty, -45);
  assert.ok(fullCoverFc.modifiers.some((m) => m.label === 'Monolith Cover -45%'));

  // Flank (+15% Hit, ignores cover): target at (7, 5) has parapet to its W (6, 5), attacked from S/E open side (7, 7)
  placeUnit(arbalest, 7, 7); // ',' h=1 (dist 2 from (7,5), open side S of (7,5))
  placeUnit(ironclad, 7, 5, { dx: -1, dy: 0 });
  const flankFc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.equal(flankFc.coverInfo.level, COVER.NONE);
  assert.equal(flankFc.flanked, true);
  assert.ok(flankFc.modifiers.some((m) => m.label === 'Flank +15%'));
  assert.equal(flankFc.hitChance, Math.min(98, bolt.baseHit + 15));
});

test('(d) missed attacks produce an explicit miss-reason string citing roll, hit chance, and primary modifier', () => {
  const state = createGameState(0, 42);
  const arbalest = getUnitById(state, 'ally_arbalest');
  const ironclad = getUnitById(state, 'enemy_iron1');
  const bolt = getAbility('broadhead_bolt');

  // Target in Stone Cover (-25%) from attacker at (2, 5) -> hitChance = 82 - 25 = 57%
  placeUnit(arbalest, 2, 5);
  placeUnit(ironclad, 7, 5, { dx: -1, dy: 0 });
  const fc = computeAttackForecast(state, arbalest, bolt, ironclad.x, ironclad.y);
  assert.equal(fc.hitChance, 57);

  const res = resolveAbility(state, arbalest, bolt, ironclad.x, ironclad.y, fixedRng({ percent: 89 }));
  assert.equal(res.hit, false);
  assert.ok(res.missInfo);
  assert.equal(res.missInfo.reason, 'Stone Cover -25%');
  assert.equal(res.missInfo.wasCoverBlock, true);
  assert.match(res.missInfo.logText, /roll 89 > 57%/);
  assert.match(res.missInfo.logText, /Stone Cover -25%/);
});

test('(e) Pitch Flask (Oil) + Ember Lance ignites connected Oil tiles into Fire with +8 Burn combo', () => {
  const state = createGameState(0, 42);
  const lyra = getUnitById(state, 'ally_alchemist');
  const ironclad = getUnitById(state, 'enemy_iron1');
  const pitch = getAbility('pitch_flask');
  const ember = getAbility('ember_lance');

  // Place Lyra at (6, 6) and Ironclad on clean stone at (8, 5), far from pre-existing oil
  placeUnit(lyra, 6, 6);
  placeUnit(ironclad, 8, 5, { dx: -1, dy: 0 });
  const startHp = ironclad.hp;

  // Step 1: Pitch Flask coats cross centered at (8, 5) in Oil
  const oilRes = resolveAbility(state, lyra, pitch, 8, 5, fixedRng({ percent: 10, intVal: 5 }));
  assert.equal(oilRes.ok, true);
  assert.equal(getTile(state.map, 8, 5).surface, SURFACE.OIL);
  assert.equal(getTile(state.map, 7, 5).surface, SURFACE.OIL);
  assert.equal(getTile(state.map, 8, 4).surface, SURFACE.OIL);
  assert.equal(ironclad.hp, startHp - 5);

  // Step 2: Ember Lance hits Ironclad on Oil -> ignites connected Oil tiles to Fire + 8 Burn combo
  const hpBeforeFire = ironclad.hp;
  const fc = computeAttackForecast(state, lyra, ember, 8, 5);
  assert.ok(fc.ignitesTiles.length >= 3);
  assert.equal(fc.comboDmg, 8);

  const fireRes = resolveAbility(state, lyra, ember, 8, 5, fixedRng({ percent: 50, intVal: 11 }));
  assert.equal(fireRes.hit, true);
  assert.equal(getTile(state.map, 8, 5).surface, SURFACE.FIRE);
  assert.equal(getTile(state.map, 7, 5).surface, SURFACE.FIRE);
  assert.equal(getTile(state.map, 8, 4).surface, SURFACE.FIRE);
  assert.equal(ironclad.statuses[STATUS.BURNING], 2);
  assert.equal(ironclad.hp, hpBeforeFire - 11 - 8);
  assert.ok(fireRes.callouts.some((c) => c.text.includes('IGNITED OIL! +8 BURN')));
});

test('(f) Shield Bash knockback deals +6 Cliff Fall damage down elevation and +5 Wall Slam damage into walls', () => {
  const bash = getAbility('shield_bash');

  // Case 1: +6 Cliff Fall down elevation on Stage 3 (Cassian (8,2) h=2 -> Bow (7,2) h=2 -> (6,2) h=1)
  const cliffState = loadShowcasePreset('siege', 42);
  const cassian = getUnitById(cliffState, 'ally_bulwark');
  const bow = getUnitById(cliffState, 'enemy_bow1');
  bow.hp = 30;
  const cliffFc = computeAttackForecast(cliffState, cassian, bash, bow.x, bow.y);
  assert.equal(cliffFc.knockback.cliffFall, true);
  assert.equal(cliffFc.knockback.bonusDmg, 6);

  const cliffRes = resolveAbility(cliffState, cassian, bash, bow.x, bow.y, fixedRng({ percent: 50, intVal: 9 }));
  assert.equal(cliffRes.hit, true);
  assert.equal(bow.x, 6);
  assert.equal(bow.y, 2);
  assert.equal(bow.hp, 30 - 9 - 6);

  // Case 2: +5 Wall Slam into parapet on Stage 1: Cassian (1, 1) h=2 -> Ironclad (2, 1) h=2 -> parapet at (3, 1)
  const wallState = createGameState(0, 42);
  const c2 = getUnitById(wallState, 'ally_bulwark');
  const target = getUnitById(wallState, 'enemy_iron1');
  placeUnit(c2, 1, 1);
  placeUnit(target, 2, 1, { dx: -1, dy: 0 });
  target.hp = 30;
  const wallFc = computeAttackForecast(wallState, c2, bash, target.x, target.y);
  assert.equal(wallFc.knockback.wallSlam, true);
  assert.equal(wallFc.knockback.bonusDmg, 5);

  const wallRes = resolveAbility(wallState, c2, bash, target.x, target.y, fixedRng({ percent: 50, intVal: 9 }));
  assert.equal(wallRes.hit, true);
  assert.equal(target.x, 2);
  assert.equal(target.y, 1);
  assert.equal(target.hp, 30 - 9 - 5);
});

test('(g) Vigilant Watch Overwatch triggers an interrupt shot on enemy movement', () => {
  const state = createGameState(0, 42);
  const talia = getUnitById(state, 'ally_arbalest');
  const enemy = getUnitById(state, 'enemy_iron1');
  const watch = getAbility('vigilant_watch');

  // Set Talia at (2, 2) aiming east toward (6, 2)
  placeUnit(talia, 2, 2);
  const setRes = resolveAbility(state, talia, watch, 6, 2, fixedRng({ percent: 10 }));
  assert.equal(setRes.ok, true);
  assert.equal(talia.statuses[STATUS.OVERWATCH], 1);
  assert.ok(talia.overwatch && talia.overwatch.tiles.length > 0);

  // Move enemy into a tile inside Talia's Overwatch cone
  const coneTile = talia.overwatch.tiles[0];
  placeUnit(enemy, coneTile.x, coneTile.y);
  const hpBefore = enemy.hp;
  state.rng = fixedRng({ percent: 10, intVal: 10 });

  triggerOverwatchCheck(state, enemy, null);

  // Overwatch was consumed and fired an interrupt shot
  assert.equal(talia.overwatch, null);
  assert.equal(talia.statuses[STATUS.OVERWATCH], undefined);
  assert.ok(enemy.hp < hpBefore, 'Overwatch interrupt should damage moving enemy');
  assert.ok(state.combatLog.some((e) => e.text.includes('[OVERWATCH]')));
});

test('(h) enemy AI chooses legal actions, and defeating the last enemy ends the map cleanly in victory phase', () => {
  const state = createGameState(0, 42);
  const enemy = getUnitById(state, 'enemy_iron1');
  const plan = planEnemyTurn(state, enemy);
  assert.ok(plan, 'AI should return a turn plan');
  const destTile = getTile(state.map, plan.dest.x, plan.dest.y);
  assert.ok(destTile && isWalkableTerrain(destTile.terrain), 'AI destination tile must be walkable');

  if (plan.ability && plan.targetX !== null && plan.targetY !== null) {
    const origX = enemy.x;
    const origY = enemy.y;
    enemy.x = plan.dest.x;
    enemy.y = plan.dest.y;
    assert.equal(
      isValidAbilityTarget(state, enemy, plan.ability, plan.targetX, plan.targetY),
      true,
      'AI chosen ability and target must be legal from planned destination'
    );
    enemy.x = origX;
    enemy.y = origY;
  }

  // Defeating the last enemy ends the map in PHASE.VICTORY
  const winState = createGameState(0, 42);
  for (const u of winState.units) {
    if (u.team === TEAM.ENEMY && u.id !== 'enemy_iron1') {
      u.hp = 0;
      u.alive = false;
    }
  }
  const lastEnemy = getUnitById(winState, 'enemy_iron1');
  const active = getUnitById(winState, winState.activeUnitId);
  assert.equal(active.team, TEAM.ALLY);
  placeUnit(active, 4, 3);
  placeUnit(lastEnemy, 5, 3);
  lastEnemy.hp = 1;
  winState.rng = fixedRng({ percent: 1, intVal: 12 });

  const firstAttack = active.abilities.find((id) => ABILITIES[id].kind === 'attack');
  selectAbility(winState, firstAttack);
  const acted = executeAbility(winState, lastEnemy.x, lastEnemy.y, null);
  assert.equal(acted, true);
  assert.equal(lastEnemy.alive, false);
  assert.equal(winState.phase, PHASE.VICTORY);
});

test('(i) all 4 ?shot= presets (cover, combo, siege, victory) build cleanly with zero errors', () => {
  const presets = ['cover', 'combo', 'siege', 'victory'];
  for (const key of presets) {
    const state = loadShowcasePreset(key, 42);
    assert.equal(state.showcaseMode, key);
    assert.ok(state.map && state.units.length >= 8);

    const occupied = new Set();
    for (const u of state.units) {
      if (!u.alive) continue;
      const t = getTile(state.map, u.x, u.y);
      assert.ok(t && isWalkableTerrain(t.terrain), `preset ${key}: ${u.id} must be on walkable tile`);
      const k = tileKey(u.x, u.y);
      assert.ok(!occupied.has(k), `preset ${key}: ${u.id} overlaps at (${u.x},${u.y})`);
      occupied.add(k);
    }

    if (key === 'cover') {
      assert.ok(state.hoverForecast, 'cover preset must have active Ember Lance forecast');
      assert.equal(state.hoverForecast.isLethal, true);
      assert.ok(state.hoverForecast.combos.some((c) => c.label.includes('IGNITES OIL')));
    }
    if (key === 'combo') {
      assert.equal(state.callouts.length, 3);
    }
    if (key === 'siege') {
      assert.ok(state.hoverForecast, 'siege preset must have active Shield Bash forecast');
      assert.equal(state.hoverForecast.knockback?.cliffFall, true);
      assert.equal(state.hoverForecast.knockback?.bonusDmg, 6);
      const talia = getUnitById(state, 'ally_arbalest');
      assert.ok(talia.overwatch && talia.overwatch.tiles.length > 0);
    }
    if (key === 'victory') {
      assert.equal(state.phase, PHASE.VICTORY);
    }
  }
});
