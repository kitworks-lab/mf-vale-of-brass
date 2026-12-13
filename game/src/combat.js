import { COVER, DIRS, STATUS, SURFACE, TERRAIN, manhattan, tileKey } from './types.js';
import { getTile } from './maps.js';
import { getCoverAtTile, getUnitAt, isWalkableTerrain } from './pathfinding.js';

export function createRng(seed = 42) {
  let s = (seed >>> 0) || 1;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    percent() {
      return 1 + Math.floor(next() * 100);
    },
  };
}

export function hasLineOfSight(map, ax, ay, tx, ty) {
  if (ax === tx && ay === ty) return true;
  const start = getTile(map, ax, ay);
  const end = getTile(map, tx, ty);
  if (!start || !end) return false;
  const minH = Math.min(start.height, end.height);

  let x0 = ax;
  let y0 = ay;
  const dx = Math.abs(tx - ax);
  const dy = Math.abs(ty - ay);
  const sx = ax < tx ? 1 : -1;
  const sy = ay < ty ? 1 : -1;
  let err = dx - dy;

  while (x0 !== tx || y0 !== ty) {
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      x0 += sx;
    }
    if (e2 < dx) {
      err += dx;
      y0 += sy;
    }
    if (x0 === tx && y0 === ty) break;
    const mid = getTile(map, x0, y0);
    if (!mid) return false;
    if (mid.terrain === TERRAIN.PILLAR && mid.height >= minH) {
      return false;
    }
  }
  return true;
}

export function evaluateDirectionalCover(map, attacker, target) {
  const cover = getCoverAtTile(map, target.x, target.y);
  const dx = attacker.x - target.x;
  const dy = attacker.y - target.y;
  const dirsToCheck = [];
  if (Math.abs(dx) >= Math.abs(dy)) {
    dirsToCheck.push(dx > 0 ? 'E' : 'W');
    if (dy !== 0 && Math.abs(dy) >= Math.abs(dx) * 0.5) {
      dirsToCheck.push(dy > 0 ? 'S' : 'N');
    }
  } else {
    dirsToCheck.push(dy > 0 ? 'S' : 'N');
    if (dx !== 0 && Math.abs(dx) >= Math.abs(dy) * 0.5) {
      dirsToCheck.push(dx > 0 ? 'E' : 'W');
    }
  }

  let best = COVER.NONE;
  for (const d of dirsToCheck) {
    if (cover[d] === COVER.FULL) best = COVER.FULL;
    else if (cover[d] === COVER.HALF && best === COVER.NONE) best = COVER.HALF;
  }

  if (best === COVER.FULL) return { level: COVER.FULL, label: 'Monolith Cover', penalty: -45 };
  if (best === COVER.HALF) return { level: COVER.HALF, label: 'Stone Cover', penalty: -25 };
  return { level: COVER.NONE, label: 'Open Ground', penalty: 0 };
}

export function isFlanking(map, attacker, target) {
  const dirCover = evaluateDirectionalCover(map, attacker, target);
  if (dirCover.level !== COVER.NONE) return false;
  const allCover = getCoverAtTile(map, target.x, target.y);
  const hasAnyCover = Object.values(allCover).some((v) => v !== COVER.NONE);
  const vx = attacker.x - target.x;
  const vy = attacker.y - target.y;
  const f = target.facing || { dx: -1, dy: 0 };
  const dot = vx * f.dx + vy * f.dy;
  return hasAnyCover || dot <= 0;
}

function evaluateKnockbackDir(state, target, dx, dy) {
  const srcTile = getTile(state.map, target.x, target.y);
  const nx = target.x + dx;
  const ny = target.y + dy;
  const destTile = getTile(state.map, nx, ny);
  const occupant = destTile ? getUnitAt(state, nx, ny) : null;

  if (!destTile || !isWalkableTerrain(destTile.terrain) || occupant || destTile.height > srcTile.height) {
    return {
      dx,
      dy,
      destX: target.x,
      destY: target.y,
      blocked: true,
      wallSlam: true,
      cliffFall: false,
      intoFire: false,
      bonusDmg: 5,
      label: 'WALL SLAM (+5 DMG)',
    };
  }

  const drop = srcTile.height - destTile.height;
  if (drop >= 1) {
    const dmg = 6 + (drop - 1) * 3;
    return {
      dx,
      dy,
      destX: nx,
      destY: ny,
      blocked: false,
      wallSlam: false,
      cliffFall: true,
      intoFire: destTile.surface === SURFACE.FIRE,
      bonusDmg: dmg + (destTile.surface === SURFACE.FIRE ? 6 : 0),
      label: `CLIFF FALL (+${dmg} DMG)`,
    };
  }

  if (destTile.surface === SURFACE.FIRE) {
    return {
      dx,
      dy,
      destX: nx,
      destY: ny,
      blocked: false,
      wallSlam: false,
      cliffFall: false,
      intoFire: true,
      bonusDmg: 6,
      label: 'PUSHED INTO FIRE (+6 DMG)',
    };
  }

  return {
    dx,
    dy,
    destX: nx,
    destY: ny,
    blocked: false,
    wallSlam: false,
    cliffFall: false,
    intoFire: false,
    bonusDmg: 0,
    label: null,
  };
}

export function predictKnockback(state, attacker, target, mode = 'away') {
  const rawDx = target.x - attacker.x;
  const rawDy = target.y - attacker.y;
  const stepX = Math.abs(rawDx) >= Math.abs(rawDy) ? Math.sign(rawDx) : 0;
  const stepY = Math.abs(rawDy) > Math.abs(rawDx) ? Math.sign(rawDy) : 0;

  if (mode === 'sideways') {
    const candidates = stepX !== 0
      ? [{ dx: 0, dy: -1 }, { dx: 0, dy: 1 }]
      : [{ dx: -1, dy: 0 }, { dx: 1, dy: 0 }];
    const scored = candidates.map((c) => evaluateKnockbackDir(state, target, c.dx, c.dy));
    scored.sort((a, b) => b.bonusDmg - a.bonusDmg);
    return scored[0];
  }
  return evaluateKnockbackDir(state, target, stepX, stepY);
}

export function findConnectedOilTiles(map, startX, startY) {
  const start = getTile(map, startX, startY);
  if (!start || (start.surface !== SURFACE.OIL && !start.oilBarrel)) return [];
  const visited = new Set([tileKey(startX, startY)]);
  const queue = [{ x: startX, y: startY }];
  const found = [];

  while (queue.length > 0) {
    const cur = queue.shift();
    found.push(cur);
    for (const d of DIRS) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      const k = tileKey(nx, ny);
      if (visited.has(k)) continue;
      const nb = getTile(map, nx, ny);
      if (!nb) continue;
      if (nb.surface === SURFACE.OIL || nb.oilBarrel) {
        visited.add(k);
        queue.push({ x: nx, y: ny });
      }
    }
  }
  return found;
}

export function getAbilityAoeTiles(map, attacker, ability, targetX, targetY) {
  const tiles = [{ x: targetX, y: targetY }];
  if (ability.aoe === 'cross') {
    for (const d of DIRS) {
      const t = getTile(map, targetX + d.dx, targetY + d.dy);
      if (t && isWalkableTerrain(t.terrain)) tiles.push({ x: t.x, y: t.y });
    }
  } else if (ability.aoe === 'cleave2') {
    const dx = targetX - attacker.x;
    const dy = targetY - attacker.y;
    const side = Math.abs(dx) >= Math.abs(dy) ? { dx: 0, dy: 1 } : { dx: 1, dy: 0 };
    const t2 = getTile(map, targetX + side.dx, targetY + side.dy);
    if (t2 && isWalkableTerrain(t2.terrain)) {
      tiles.push({ x: t2.x, y: t2.y });
    } else {
      const t3 = getTile(map, targetX - side.dx, targetY - side.dy);
      if (t3 && isWalkableTerrain(t3.terrain)) tiles.push({ x: t3.x, y: t3.y });
    }
  }
  return tiles;
}

export function computeOverwatchCone(map, unit, dirX, dirY, minRange = 2, maxRange = 5) {
  const len = Math.hypot(dirX, dirY) || 1;
  const nx = dirX / len;
  const ny = dirY / len;
  const tiles = [];

  for (let y = 0; y < map.height; y++) {
    for (let x = 0; x < map.width; x++) {
      const dist = manhattan(unit.x, unit.y, x, y);
      if (dist < minRange || dist > maxRange) continue;
      const vx = x - unit.x;
      const vy = y - unit.y;
      const vlen = Math.hypot(vx, vy) || 1;
      const dot = (vx / vlen) * nx + (vy / vlen) * ny;
      if (dot < 0.58) continue;
      const t = getTile(map, x, y);
      if (!t || !isWalkableTerrain(t.terrain)) continue;
      if (!hasLineOfSight(map, unit.x, unit.y, x, y)) continue;
      tiles.push({ x, y });
    }
  }
  return tiles;
}

export function isValidAbilityTarget(state, attacker, ability, tx, ty) {
  const dist = manhattan(attacker.x, attacker.y, tx, ty);
  if (dist < ability.minRange || dist > ability.maxRange) return false;
  const tile = getTile(state.map, tx, ty);
  if (!tile) return false;

  if (ability.kind === 'self') return tx === attacker.x && ty === attacker.y;
  if (ability.kind === 'leap') {
    if (!isWalkableTerrain(tile.terrain) || tile.terrain === TERRAIN.WATER) return false;
    if (getUnitAt(state, tx, ty)) return false;
    const src = getTile(state.map, attacker.x, attacker.y);
    return Math.abs(tile.height - src.height) <= (ability.maxHeightDelta ?? 2);
  }
  if (ability.kind === 'overwatch') {
    return isWalkableTerrain(tile.terrain) && hasLineOfSight(state.map, attacker.x, attacker.y, tx, ty);
  }
  if (ability.kind === 'heal' || ability.kind === 'ward') {
    const u = getUnitAt(state, tx, ty);
    return Boolean(u && u.team === attacker.team);
  }
  if (ability.kind === 'rally') {
    return tx === attacker.x && ty === attacker.y;
  }
  if (ability.kind === 'tile_aoe') {
    return isWalkableTerrain(tile.terrain) && hasLineOfSight(state.map, attacker.x, attacker.y, tx, ty);
  }
  const target = getUnitAt(state, tx, ty);
  if (!target || target.team === attacker.team) return false;
  if (ability.style === 'ranged' || ability.style === 'fire') {
    return hasLineOfSight(state.map, attacker.x, attacker.y, tx, ty);
  }
  if (ability.style === 'melee') {
    const src = getTile(state.map, attacker.x, attacker.y);
    return Math.abs(tile.height - src.height) <= 1;
  }
  return true;
}

export function computeAttackForecast(state, attacker, ability, targetX, targetY) {
  const target = getUnitAt(state, targetX, targetY);
  const attackerTile = getTile(state.map, attacker.x, attacker.y);
  const targetTile = getTile(state.map, targetX, targetY);
  if (!attackerTile || !targetTile) return null;

  const modifiers = [{ label: `Base ${ability.baseHit}%`, value: ability.baseHit, kind: 'base' }];
  const combos = [];
  let hitChance = ability.baseHit;
  let critChance = ability.baseCrit || 0;
  let minDmg = ability.minDmg || 0;
  let maxDmg = ability.maxDmg || 0;

  const dz = attackerTile.height - targetTile.height;
  if (dz > 0) {
    hitChance += 15;
    minDmg += 3;
    maxDmg += 3;
    modifiers.push({ label: 'High Ground +15%', value: 15, kind: 'pos' });
  } else if (dz < 0) {
    hitChance -= 10;
    modifiers.push({ label: 'Low Ground -10%', value: -10, kind: 'neg' });
  }

  let coverInfo = { level: COVER.NONE, label: 'Open Ground', penalty: 0 };
  let flanked = false;
  if (target) {
    coverInfo = evaluateDirectionalCover(state.map, attacker, target);
    if (coverInfo.level === COVER.HALF && ability.pierceHalfCover) {
      modifiers.push({ label: 'Pierces Half Cover', value: 0, kind: 'pos' });
      coverInfo = { level: COVER.NONE, label: 'Pierced', penalty: 0 };
    } else if (coverInfo.penalty < 0) {
      hitChance += coverInfo.penalty;
      modifiers.push({
        label: `${coverInfo.label} ${coverInfo.penalty}%`,
        value: coverInfo.penalty,
        kind: 'neg',
        isCover: true,
      });
    }

    flanked = isFlanking(state.map, attacker, target);
    if (flanked) {
      hitChance += 15;
      modifiers.push({ label: 'Flank +15%', value: 15, kind: 'pos' });
      if (ability.flankBonusCrit) critChance += ability.flankBonusCrit;
      if (ability.flankBonusDmg) {
        minDmg += ability.flankBonusDmg;
        maxDmg += ability.flankBonusDmg;
      }
    }

    if (target.statuses[STATUS.EXPOSED] > 0) {
      hitChance += 20;
      modifiers.push({ label: 'Exposed +20%', value: 20, kind: 'pos' });
    }
    if (target.statuses[STATUS.GUARDING] > 0) {
      hitChance -= 30;
      modifiers.push({ label: 'Guard Stance -30%', value: -30, kind: 'neg', isCover: true });
    }
    if (target.statuses[STATUS.WARDED] > 0) {
      hitChance -= 20;
      modifiers.push({ label: 'Obsidian Ward -20%', value: -20, kind: 'neg' });
    }
  }

  if (attacker.statuses[STATUS.VAULT_POISE] > 0) {
    critChance += 15;
    modifiers.push({ label: 'Vault Poise +15% Crit', value: 15, kind: 'pos' });
  }

  let comboDmg = 0;
  let knockback = null;
  let ignitesTiles = [];

  if (ability.ignitesOil && (targetTile.surface === SURFACE.OIL || targetTile.oilBarrel)) {
    ignitesTiles = findConnectedOilTiles(state.map, targetX, targetY);
    comboDmg += 8;
    combos.push({
      label: `IGNITES OIL (+8 BURN · ${ignitesTiles.length} TILES)`,
      shortLabel: 'IGNITES OIL (+8 BURN)',
      bonusDmg: 8,
      kind: 'fire',
    });
  }

  if (ability.knockback && target) {
    knockback = predictKnockback(state, attacker, target, ability.knockbackMode);
    if (knockback.bonusDmg > 0 && knockback.label) {
      comboDmg += knockback.bonusDmg;
      combos.push({
        label: knockback.label,
        shortLabel: knockback.label,
        bonusDmg: knockback.bonusDmg,
        kind: knockback.cliffFall ? 'cliff' : 'slam',
      });
    }
  }

  if (ability.coatsOil) {
    combos.push({
      label: 'COATS 3x3 CROSS IN OIL (PRIMES IGNITION)',
      shortLabel: 'PRIMES OIL',
      bonusDmg: 0,
      kind: 'oil',
    });
  }

  hitChance = Math.max(10, Math.min(98, hitChance));
  critChance = Math.max(0, Math.min(95, critChance));

  const totalMinDmg = minDmg + comboDmg;
  const totalMaxDmg = maxDmg + comboDmg;
  const isLethal = Boolean(target && totalMaxDmg >= target.hp);
  const guaranteedLethal = Boolean(target && totalMinDmg >= target.hp);

  return {
    attacker,
    target,
    ability,
    targetX,
    targetY,
    minDmg,
    maxDmg,
    comboDmg,
    totalMinDmg,
    totalMaxDmg,
    hitChance,
    critChance,
    isLethal,
    guaranteedLethal,
    flanked,
    coverInfo,
    modifiers,
    combos,
    knockback,
    ignitesTiles,
    elevationDelta: dz,
  };
}

export function buildMissReason(attacker, target, roll, forecast) {
  const negs = forecast.modifiers.filter((m) => m.kind === 'neg').sort((a, b) => a.value - b.value);
  const primary = negs[0];
  const reason = primary ? primary.label : 'Evasive Dodge';
  return {
    reason,
    wasCoverBlock: Boolean(primary?.isCover),
    shortTag: `MISS · ${reason}`,
    logText: `${attacker.name} missed ${target.name} (roll ${roll} > ${forecast.hitChance}%) — ${reason}`,
  };
}

export function resolveAbility(state, attacker, ability, targetX, targetY, rng) {
  const events = [];
  const callouts = [];
  const logEntries = [];

  if (targetX !== attacker.x || targetY !== attacker.y) {
    const dx = targetX - attacker.x;
    const dy = targetY - attacker.y;
    attacker.facing = Math.abs(dx) >= Math.abs(dy)
      ? { dx: Math.sign(dx), dy: 0 }
      : { dx: 0, dy: Math.sign(dy) };
  }

  if (ability.kind === 'self') {
    attacker.statuses[STATUS.GUARDING] = 2;
    const healed = Math.min(attacker.maxHp - attacker.hp, ability.heal || 0);
    attacker.hp += healed;
    callouts.push({ x: attacker.x, y: attacker.y, text: `GUARD +30%${healed > 0 ? ` · +${healed} HP` : ''}`, kind: 'buff' });
    logEntries.push({ text: `${attacker.name} locked ${ability.name} (+30% Guard Cover).`, kind: 'info' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'leap') {
    attacker.x = targetX;
    attacker.y = targetY;
    attacker.renderX = targetX;
    attacker.renderY = targetY;
    attacker.statuses[STATUS.VAULT_POISE] = 2;
    callouts.push({ x: targetX, y: targetY, text: 'VAULT! +15% CRIT', kind: 'buff' });
    logEntries.push({ text: `${attacker.name} vaulted to (${targetX},${targetY}) seizing High Ground poise.`, kind: 'info' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'overwatch') {
    const cone = computeOverwatchCone(state.map, attacker, targetX - attacker.x, targetY - attacker.y, ability.minRange, ability.maxRange);
    attacker.statuses[STATUS.OVERWATCH] = 1;
    attacker.overwatch = { abilityId: ability.id, dirX: targetX - attacker.x, dirY: targetY - attacker.y, tiles: cone };
    callouts.push({ x: attacker.x, y: attacker.y, text: 'OVERWATCH SET', kind: 'buff' });
    logEntries.push({ text: `${attacker.name} set Vigilant Watch covering ${cone.length} tiles.`, kind: 'info' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'heal') {
    const ally = getUnitAt(state, targetX, targetY);
    if (!ally) return { ok: false, events, callouts, logEntries };
    const healed = Math.min(ally.maxHp - ally.hp, ability.heal || 10);
    ally.hp += healed;
    if (ability.cleanses) {
      delete ally.statuses[STATUS.BURNING];
      delete ally.statuses[STATUS.ROOTED];
    }
    callouts.push({ x: ally.x, y: ally.y, text: `+${healed} HP · CLEANSED`, kind: 'heal' });
    logEntries.push({ text: `${attacker.name} sprayed Tonic Mist on ${ally.name} (+${healed} HP).`, kind: 'heal' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'ward') {
    const ally = getUnitAt(state, targetX, targetY);
    if (!ally) return { ok: false, events, callouts, logEntries };
    ally.statuses[STATUS.WARDED] = 2;
    callouts.push({ x: ally.x, y: ally.y, text: 'WARDED -20% HIT', kind: 'buff' });
    logEntries.push({ text: `${attacker.name} cast Obsidian Ward on ${ally.name}.`, kind: 'info' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'rally') {
    let count = 0;
    for (const u of state.units) {
      if (!u.alive || u.team !== attacker.team) continue;
      if (manhattan(attacker.x, attacker.y, u.x, u.y) <= ability.maxRange) {
        const healed = Math.min(u.maxHp - u.hp, ability.heal || 4);
        u.hp += healed;
        u.statuses[STATUS.WARDED] = 2;
        count++;
      }
    }
    callouts.push({ x: attacker.x, y: attacker.y, text: `BANNER RALLY (${count})`, kind: 'buff' });
    logEntries.push({ text: `${attacker.name} sounded Banner Rally (+${ability.heal} HP & Ward to ${count} foes).`, kind: 'info' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  if (ability.kind === 'tile_aoe') {
    const aoeTiles = getAbilityAoeTiles(state.map, attacker, ability, targetX, targetY);
    for (const pos of aoeTiles) {
      const tile = getTile(state.map, pos.x, pos.y);
      if (tile && ability.coatsOil && tile.terrain !== TERRAIN.WATER) {
        if (tile.surface === SURFACE.FIRE) {
          // Oil on fire bursts immediately
          const victim = getUnitAt(state, pos.x, pos.y);
          if (victim) {
            victim.hp = Math.max(0, victim.hp - 8);
            victim.statuses[STATUS.BURNING] = 2;
            state.stats.combosTriggered++;
            callouts.push({ x: pos.x, y: pos.y, text: 'OIL FLARE! +8 BURN', kind: 'combo' });
            if (victim.hp <= 0) victim.alive = false;
          }
        } else {
          tile.surface = SURFACE.OIL;
        }
      }
      const victim = getUnitAt(state, pos.x, pos.y);
      if (victim && victim.team !== attacker.team) {
        const dmg = rng.int(ability.minDmg, ability.maxDmg);
        victim.hp = Math.max(0, victim.hp - dmg);
        victim.hitFlash = 1;
        state.stats.shotsFired++;
        state.stats.shotsHit++;
        callouts.push({ x: victim.x, y: victim.y, text: `-${dmg} · OILED`, kind: 'hit' });
        if (victim.hp <= 0) {
          victim.alive = false;
          logEntries.push({ text: `${attacker.name} felled ${victim.name} with ${ability.name}!`, kind: 'kill' });
        }
      }
    }
    events.push({ type: 'projectile', style: 'oil', fromX: attacker.x, fromY: attacker.y, toX: targetX, toY: targetY });
    logEntries.push({ text: `${attacker.name} hurled Pitch Flask coating ${aoeTiles.length} tiles in Oil.`, kind: 'combo' });
    return { ok: true, hit: true, events, callouts, logEntries };
  }

  // Standard or cleave attack
  const targetCoords = ability.aoe === 'cleave2'
    ? getAbilityAoeTiles(state.map, attacker, ability, targetX, targetY)
    : [{ x: targetX, y: targetY }];

  let anyHit = false;
  let primaryMissInfo = null;
  let totalDamageDealt = 0;

  for (const coord of targetCoords) {
    const target = getUnitAt(state, coord.x, coord.y);
    if (!target || target.team === attacker.team) continue;

    const forecast = computeAttackForecast(state, attacker, ability, coord.x, coord.y);
    state.stats.shotsFired++;
    const roll = rng.percent();
    events.push({
      type: 'projectile',
      style: ability.style,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: target.x,
      toY: target.y,
    });

    if (roll > forecast.hitChance) {
      state.stats.shotsMissed++;
      const missInfo = buildMissReason(attacker, target, roll, forecast);
      if (missInfo.wasCoverBlock) state.stats.coverBlocks++;
      primaryMissInfo = missInfo;
      callouts.push({ x: target.x, y: target.y, text: missInfo.shortTag, kind: 'miss' });
      logEntries.push({ text: missInfo.logText, kind: 'miss' });
      continue;
    }

    anyHit = true;
    state.stats.shotsHit++;
    const critRoll = rng.percent();
    const isCrit = critRoll <= forecast.critChance;
    let dmg = rng.int(forecast.minDmg, forecast.maxDmg);
    if (isCrit) dmg = Math.round(dmg * 1.45);
    target.hp = Math.max(0, target.hp - dmg);
    target.hitFlash = 1;
    totalDamageDealt += dmg;

    if (attacker.statuses[STATUS.VAULT_POISE] > 0) {
      delete attacker.statuses[STATUS.VAULT_POISE];
    }

    const tagSuffix = forecast.elevationDelta > 0 ? ' High Ground' : forecast.flanked ? ' Flank' : '';
    callouts.push({
      x: target.x,
      y: target.y,
      text: isCrit ? `CRIT ${dmg}!${tagSuffix}` : `-${dmg}${tagSuffix}`,
      kind: isCrit ? 'crit' : 'hit',
    });

    if (ability.appliesRoot) target.statuses[STATUS.ROOTED] = 2;
    if (ability.appliesExposed) target.statuses[STATUS.EXPOSED] = 2;

    // Oil -> Fire chain ignition combo
    if (forecast.ignitesTiles.length > 0) {
      state.stats.combosTriggered++;
      for (const ft of forecast.ignitesTiles) {
        const tile = getTile(state.map, ft.x, ft.y);
        if (tile) {
          tile.surface = SURFACE.FIRE;
          tile.oilBarrel = false;
        }
        const burnVictim = getUnitAt(state, ft.x, ft.y);
        if (burnVictim && burnVictim.alive) {
          burnVictim.hp = Math.max(0, burnVictim.hp - 8);
          burnVictim.statuses[STATUS.BURNING] = 2;
          burnVictim.hitFlash = 1;
          totalDamageDealt += 8;
          if (burnVictim.hp <= 0) burnVictim.alive = false;
        }
      }
      callouts.push({ x: target.x, y: target.y, text: 'IGNITED OIL! +8 BURN', kind: 'combo', offsetY: -26 });
      events.push({ type: 'fire_burst', tiles: forecast.ignitesTiles });
      logEntries.push({
        text: `COMBO: ${attacker.name} ignited ${forecast.ignitesTiles.length} Oil tiles with ${ability.name} (+8 Burn)!`,
        kind: 'combo',
      });
    }

    // Knockback cliff fall / wall slam combo
    if (forecast.knockback && target.alive) {
      const kb = forecast.knockback;
      if (!kb.blocked) {
        target.x = kb.destX;
        target.y = kb.destY;
        target.renderX = kb.destX;
        target.renderY = kb.destY;
      }
      if (kb.bonusDmg > 0) {
        state.stats.combosTriggered++;
        target.hp = Math.max(0, target.hp - kb.bonusDmg);
        totalDamageDealt += kb.bonusDmg;
        if (kb.intoFire) target.statuses[STATUS.BURNING] = 2;
        callouts.push({ x: target.x, y: target.y, text: kb.label, kind: 'combo', offsetY: -26 });
        logEntries.push({
          text: `COMBO: ${attacker.name} slammed ${target.name} — ${kb.label}!`,
          kind: 'combo',
        });
      }
    }

    if (target.hp <= 0) {
      target.alive = false;
      logEntries.push({ text: `${attacker.name} defeated ${target.name} with ${ability.name} (${totalDamageDealt} DMG).`, kind: 'kill' });
    } else {
      logEntries.push({
        text: `${attacker.name} hit ${target.name} with ${ability.name} for ${dmg}${isCrit ? ' CRIT' : ''} (roll ${roll} <= ${forecast.hitChance}%).`,
        kind: isCrit ? 'crit' : 'hit',
      });
    }
  }

  return { ok: true, hit: anyHit, totalDamageDealt, missInfo: primaryMissInfo, events, callouts, logEntries };
}
