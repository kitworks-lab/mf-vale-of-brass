import { COVER, SURFACE, TEAM, manhattan } from './types.js';
import { getTile } from './maps.js';
import { getAbility } from './units.js';
import { computeMoveRange, getBestCoverSummary, reconstructPath } from './pathfinding.js';
import { computeAttackForecast, isValidAbilityTarget } from './combat.js';

export function planEnemyTurn(state, unit) {
  const allies = state.units.filter((u) => u.alive && u.team === TEAM.ALLY);
  if (allies.length === 0) return null;

  const moveRange = computeMoveRange(state, unit);
  const candidatePositions = [];
  for (const node of moveRange.values()) {
    candidatePositions.push({ x: node.x, y: node.y, cost: node.cost });
  }
  if (candidatePositions.length === 0) {
    candidatePositions.push({ x: unit.x, y: unit.y, cost: 0 });
  }

  const origX = unit.x;
  const origY = unit.y;
  let bestPlan = null;
  let bestScore = -Infinity;

  for (const pos of candidatePositions) {
    unit.x = pos.x;
    unit.y = pos.y;
    const tile = getTile(state.map, pos.x, pos.y);
    const cover = getBestCoverSummary(state.map, pos.x, pos.y);

    let posScore = tile.height * 12;
    if (cover === COVER.FULL) posScore += 22;
    else if (cover === COVER.HALF) posScore += 14;
    if (tile.surface === SURFACE.FIRE) posScore -= 55;
    if (tile.surface === SURFACE.OIL) posScore -= 12;

    const nearestDist = Math.min(...allies.map((a) => manhattan(pos.x, pos.y, a.x, a.y)));

    // Evaluate attacks & tactical skills from this position
    let foundAction = false;
    for (const abId of unit.abilities) {
      const ab = getAbility(abId);
      if (!ab) continue;

      if (ab.kind === 'rally' && unit.isBoss) {
        const woundedNearby = state.units.filter(
          (u) => u.alive && u.team === unit.team && u.hp < u.maxHp * 0.75 && manhattan(pos.x, pos.y, u.x, u.y) <= ab.maxRange
        );
        if (woundedNearby.length >= 2) {
          const score = posScore + woundedNearby.length * 26;
          if (score > bestScore) {
            bestScore = score;
            bestPlan = { dest: pos, ability: ab, targetX: pos.x, targetY: pos.y, score };
            foundAction = true;
          }
        }
        continue;
      }

      if (ab.kind === 'attack') {
        for (const target of allies) {
          if (!isValidAbilityTarget(state, unit, ab, target.x, target.y)) continue;
          const fc = computeAttackForecast(state, unit, ab, target.x, target.y);
          if (!fc) continue;
          const avgDmg = (fc.totalMinDmg + fc.totalMaxDmg) / 2;
          const expected = (fc.hitChance / 100) * avgDmg * 3.2;
          const lethalBonus = fc.isLethal ? 65 : 0;
          const comboBonus = fc.comboDmg > 0 ? 28 : 0;
          const score = posScore + expected + lethalBonus + comboBonus;
          if (score > bestScore) {
            bestScore = score;
            bestPlan = { dest: pos, ability: ab, targetX: target.x, targetY: target.y, score };
            foundAction = true;
          }
        }
      }
    }

    // Fallback: advance toward closest ally (and optionally shield wall / ward)
    if (!foundAction) {
      const desiredRange = unit.abilities.includes('warbow_volley') || unit.abilities.includes('cinder_hex') ? 3 : 1;
      const distPenalty = Math.abs(nearestDist - desiredRange) * -8;
      let fallbackAbility = null;
      let fallbackTarget = null;
      if (unit.abilities.includes('shield_wall') && nearestDist <= 4) {
        fallbackAbility = getAbility('shield_wall');
        fallbackTarget = { x: pos.x, y: pos.y };
      } else if (unit.abilities.includes('obsidian_ward')) {
        const friend = state.units.find(
          (u) => u.alive && u.team === unit.team && u.id !== unit.id && manhattan(pos.x, pos.y, u.x, u.y) <= 3
        );
        if (friend) {
          fallbackAbility = getAbility('obsidian_ward');
          fallbackTarget = { x: friend.x, y: friend.y };
        }
      }
      const score = posScore + distPenalty - 5;
      if (score > bestScore) {
        bestScore = score;
        bestPlan = {
          dest: pos,
          ability: fallbackAbility,
          targetX: fallbackTarget?.x ?? null,
          targetY: fallbackTarget?.y ?? null,
          score,
        };
      }
    }
  }

  unit.x = origX;
  unit.y = origY;

  if (!bestPlan) return null;
  const movePath = (bestPlan.dest.x !== origX || bestPlan.dest.y !== origY)
    ? reconstructPath(moveRange, bestPlan.dest.x, bestPlan.dest.y)
    : [];
  return { ...bestPlan, movePath };
}
