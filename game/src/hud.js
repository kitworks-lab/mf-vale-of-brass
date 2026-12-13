import { COVER, PHASE, TEAM, UNIT_CLASS } from './types.js';
import { MAP_SPECS, getTile } from './maps.js';
import { getAbility } from './units.js';
import { getBestCoverSummary } from './pathfinding.js';
import { calculateStarRating, getActiveUnit } from './engine.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function classIconSvg(classId) {
  switch (classId) {
    case UNIT_CLASS.BULWARK:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v7c0 5-3.2 8-7 10-3.8-2-7-5-7-10V4z" fill="currentColor" opacity="0.25" stroke="currentColor" stroke-width="2"/><path d="M12 7v9M8.5 11.5h7" stroke="currentColor" stroke-width="2"/></svg>';
    case UNIT_CLASS.ARBALEST:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7c4-3 10-3 14 0M12 4v16M7 13l5-5 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    case UNIT_CLASS.ALCHEMIST:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4h6M10 4v5l-4.5 7.5A3 3 0 0 0 8 21h8a3 3 0 0 0 2.5-4.5L14 9V4" fill="currentColor" opacity="0.22" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
    case UNIT_CLASS.LANCER:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20L19 5M14 5h5v5M11 13l6-2-2 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    case UNIT_CLASS.IRONCLAD:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="12" height="16" rx="2" fill="currentColor" opacity="0.25" stroke="currentColor" stroke-width="2"/><path d="M12 4v16M6 10h12" stroke="currentColor" stroke-width="1.8"/></svg>';
    case UNIT_CLASS.SIEGE_BOW:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4c7 3 7 13 0 16M8 4v16M5 12h14m-3-3l3 3-3 3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    case UNIT_CLASS.HEXBINDER:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="currentColor" opacity="0.3" stroke="currentColor" stroke-width="2"/><path d="M12 12v9M8 16l4-2 4 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    case UNIT_CLASS.DREAD_CAPTAIN:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17l2-9 6 4 6-4 2 9H4z" fill="currentColor" opacity="0.3" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M6 20h12" stroke="currentColor" stroke-width="2"/></svg>';
    default:
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
  }
}

function getAbilityTag(ab) {
  if (ab.ignitesOil) return { text: 'IGNITES OIL', cls: 'tag-fire' };
  if (ab.coatsOil) return { text: 'COATS OIL', cls: 'tag-oil' };
  if (ab.knockback) return { text: ab.knockbackMode === 'sideways' ? 'SIDE PUSH' : 'KNOCKBACK', cls: 'tag-combo' };
  if (ab.flankBonusCrit) return { text: 'FLANK +25% CRIT', cls: 'tag-combo' };
  if (ab.pierceHalfCover) return { text: 'PIERCES COVER', cls: 'tag-info' };
  if (ab.appliesRoot) return { text: 'ROOT + EXPOSE', cls: 'tag-info' };
  if (ab.kind === 'overwatch') return { text: 'OVERWATCH CONE', cls: 'tag-watch' };
  if (ab.kind === 'leap') return { text: 'VAULT +15% CRIT', cls: 'tag-info' };
  if (ab.kind === 'heal') return { text: 'HEAL + CLEANSE', cls: 'tag-heal' };
  if (ab.kind === 'self') return { text: 'GUARD +30%', cls: 'tag-heal' };
  return null;
}

function getAbilityStatLine(ab) {
  if (ab.kind === 'self') return `SELF · +${ab.heal || 0} HP`;
  if (ab.kind === 'heal') return `RNG ${ab.minRange}-${ab.maxRange} · +${ab.heal} HP`;
  if (ab.kind === 'leap') return `LEAP ${ab.minRange}-${ab.maxRange} · ΔH≤${ab.maxHeightDelta}`;
  if (ab.kind === 'overwatch') return `CONE ${ab.minRange}-${ab.maxRange} · ${ab.minDmg}-${ab.maxDmg} DMG`;
  const rng = ab.minRange === ab.maxRange ? `RNG ${ab.maxRange}` : `RNG ${ab.minRange}-${ab.maxRange}`;
  return `${rng} · ${ab.minDmg}-${ab.maxDmg} DMG`;
}

export function createHud(rootEl, handlers, audio) {
  const elTop = rootEl.querySelector('#top-ribbon');
  const elForecast = rootEl.querySelector('#forecast-card');
  const elLog = rootEl.querySelector('#combat-log');
  const elDock = rootEl.querySelector('#ability-dock');
  const elModal = rootEl.querySelector('#modal-layer');

  let lastFingerprint = '';

  function computeFingerprint(state) {
    const active = getActiveUnit(state);
    const fc = state.hoverForecast;
    const unitsSig = state.units
      .map((u) => `${u.id}:${u.alive ? 1 : 0}:${u.hp}:${u.ap}:${u.x},${u.y}:${Object.keys(u.statuses).join('.')}`)
      .join('|');
    const fcSig = fc
      ? `${fc.attacker.id}:${fc.ability.id}:${fc.targetX},${fc.targetY}:${fc.hitChance}:${fc.totalMinDmg}-${fc.totalMaxDmg}:${fc.combos.length}`
      : 'none';
    const logSig = state.combatLog
      .slice(0, 4)
      .map((l) => `${l.kind}:${l.text}`)
      .join('|');
    return [
      state.stageIndex,
      state.round,
      state.phase,
      state.turnCursor,
      state.activeUnitId,
      state.selectedAbilityId,
      active ? `${active.ap}:${active.hasMoved}:${active.x},${active.y}` : 'none',
      state.undoStack.length,
      state.showGridLabels ? 1 : 0,
      state.showCampaignModal ? 1 : 0,
      audio?.isMuted() ? 1 : 0,
      fcSig,
      logSig,
      unitsSig,
    ].join('#');
  }

  function renderTopRibbon(state) {
    const foesLeft = state.units.filter((u) => u.alive && u.team === TEAM.ENEMY).length;
    const aliveOrder = state.turnOrder
      .map((id) => state.units.find((u) => u.id === id))
      .filter((u) => u && u.alive);

    const chipsHtml = aliveOrder
      .map((u) => {
        const isActive = u.id === state.activeUnitId && state.phase !== PHASE.VICTORY && state.phase !== PHASE.DEFEAT;
        const pct = Math.max(0, Math.min(100, Math.round((u.hp / u.maxHp) * 100)));
        const teamCls = u.team === TEAM.ALLY ? 'chip-ally' : 'chip-enemy';
        const ribbonName =
          u.shortName ||
          u.name
            .replace('Ironclad ', 'Iron ')
            .replace('Siege Bow', 'Bow')
            .replace('Dread Captain', 'Captain')
            .replace('Hexbinder', 'Hex')
            .replace('Rampart Bow', 'Bow')
            .replace('Cinder Hex', 'Hex')
            .replace('Bastion Guard', 'Guard');
        return `
          <div class="turn-chip ${teamCls}${isActive ? ' is-active' : ''}" title="${esc(u.name)} (${esc(u.title)}) · ${u.hp}/${u.maxHp} HP">
            <span class="chip-icon">${classIconSvg(u.classId)}</span>
            <div class="chip-meta">
              <span class="chip-name">${esc(ribbonName)}</span>
              <span class="chip-hp-track"><span class="chip-hp-fill" style="width:${pct}%"></span></span>
            </div>
          </div>
        `;
      })
      .join('');

    const muted = audio?.isMuted();
    elTop.innerHTML = `
      <div class="ribbon-stage">
        <div class="stage-crest">
          <span class="stage-roman">STAGE ${state.map.stageNum}</span>
          <span class="stage-title">${esc(state.map.name)}</span>
        </div>
        <div class="stage-pills">
          <span class="meta-pill">Round ${state.round}</span>
          <span class="meta-pill pill-foes">${foesLeft} ${foesLeft === 1 ? 'Foe' : 'Foes'} Left</span>
        </div>
      </div>

      <div class="ribbon-turns" aria-label="Turn Order">
        ${chipsHtml}
      </div>

      <div class="ribbon-actions">
        <button class="hud-btn${state.showCampaignModal ? ' is-on' : ''}" data-action="campaign" title="Campaign Select [M]">Map <kbd>M</kbd></button>
        <button class="hud-btn${state.showGridLabels ? ' is-on' : ''}" data-action="grid" title="Toggle Grid Coordinates [G]">Grid <kbd>G</kbd></button>
        <button class="hud-btn${muted ? '' : ' is-on'}" data-action="sound" title="Toggle Sound [X]">${muted ? 'Muted' : 'Sound'} <kbd>X</kbd></button>
        <button class="hud-btn" data-action="restart" title="Restart Stage [R]">Reset <kbd>R</kbd></button>
      </div>
    `;
  }

  function renderForecast(state, renderer) {
    const fc = state.hoverForecast;
    if (!fc || state.phase !== PHASE.PLAYER_TURN) {
      elForecast.classList.add('is-hidden');
      elForecast.innerHTML = '';
      return;
    }

    // Position smartly so it doesn't cover a target in the top-right corner
    let placeLeft = false;
    if (renderer) {
      const dstTile = getTile(state.map, fc.targetX, fc.targetY);
      const pt = renderer.tileToScreen(fc.targetX, fc.targetY, dstTile ? dstTile.height : 1);
      const lay = renderer.getLayout();
      if (pt.x > lay.viewW * 0.67 && pt.y < lay.viewH * 0.48) {
        placeLeft = true;
      }
    }
    elForecast.classList.toggle('is-left', placeLeft);
    elForecast.classList.remove('is-hidden');

    const dmgRange = fc.totalMinDmg === fc.totalMaxDmg
      ? `${fc.totalMinDmg}`
      : `${fc.totalMinDmg}–${fc.totalMaxDmg}`;
    const targetName = fc.target ? fc.target.name : `Tile (${fc.targetX},${fc.targetY})`;
    const targetHp = fc.target ? `${fc.target.hp}/${fc.target.maxHp} HP` : 'Area Target';

    const modPills = fc.modifiers
      .map((m) => `<span class="mod-pill mod-${esc(m.kind)}">${esc(m.label)}</span>`)
      .join('');

    const comboHtml = fc.combos
      .map((c) => `<div class="combo-banner combo-${esc(c.kind)}">COMBO: ${esc(c.label)}</div>`)
      .join('');

    elForecast.innerHTML = `
      <div class="fc-header">
        <div>
          <div class="fc-matchup">${esc(fc.attacker.name)} &rarr; ${esc(targetName)}</div>
          <div class="fc-ability">${esc(fc.ability.name)} · <span class="fc-target-hp">${esc(targetHp)}</span></div>
        </div>
        ${fc.isLethal ? `<span class="lethal-badge">${fc.guaranteedLethal ? 'LETHAL!' : 'KILL SHOT'}</span>` : ''}
      </div>

      <div class="fc-stats">
        <div class="fc-stat">
          <span class="fc-stat-label">DMG</span>
          <span class="fc-stat-val val-dmg">${dmgRange}</span>
        </div>
        <div class="fc-stat">
          <span class="fc-stat-label">HIT</span>
          <span class="fc-stat-val val-hit">${fc.hitChance}%</span>
        </div>
        <div class="fc-stat">
          <span class="fc-stat-label">CRIT</span>
          <span class="fc-stat-val val-crit">${fc.critChance}%</span>
        </div>
      </div>

      <div class="fc-mods">${modPills}</div>
      ${comboHtml}
    `;
  }

  function renderCombatLog(state) {
    const entries = state.combatLog.slice(0, 3);
    elLog.innerHTML = entries
      .map((entry) => `<div class="log-entry log-${esc(entry.kind)}">${esc(entry.text)}</div>`)
      .join('');
  }

  function renderDock(state) {
    const active = getActiveUnit(state);
    if (!active) {
      elDock.innerHTML = '';
      return;
    }

    const tile = getTile(state.map, active.x, active.y);
    const elev = tile ? tile.height : 0;
    const cover = getBestCoverSummary(state.map, active.x, active.y);
    const coverText = cover === COVER.FULL ? 'Full Cover' : cover === COVER.HALF ? 'Half Cover' : 'Open';
    const hpPct = Math.max(0, Math.min(100, Math.round((active.hp / active.maxHp) * 100)));
    const apHtml = Array.from({ length: active.maxAp }, (_, i) =>
      `<span class="ap-pip${i < active.ap ? ' is-filled' : ''}"></span>`
    ).join('');

    const isPlayerTurn = state.phase === PHASE.PLAYER_TURN && active.team === TEAM.ALLY;

    let cardsHtml = '';
    if (isPlayerTurn) {
      cardsHtml = active.abilities
        .map((abId) => {
          const ab = getAbility(abId);
          if (!ab) return '';
          const selected = state.selectedAbilityId === ab.id;
          const disabled = active.ap < ab.apCost;
          const tag = getAbilityTag(ab);
          return `
            <button
              class="ability-card${selected ? ' is-selected' : ''}${disabled ? ' is-disabled' : ''}"
              data-action="ability"
              data-ability="${esc(ab.id)}"
              ${disabled ? 'disabled' : ''}
            >
              <div class="ab-top">
                <kbd class="ab-key">${esc(ab.hotkey)}</kbd>
                <span class="ab-name">${esc(ab.name)}</span>
                <span class="ab-cost">${ab.apCost} AP</span>
              </div>
              <div class="ab-mid">
                <span class="ab-stats">${esc(getAbilityStatLine(ab))}</span>
                ${tag ? `<span class="ab-tag ${tag.cls}">${esc(tag.text)}</span>` : ''}
              </div>
              <div class="ab-desc">${esc(ab.desc)}</div>
            </button>
          `;
        })
        .join('');
    } else if (state.phase === PHASE.ENEMY_TURN) {
      cardsHtml = `
        <div class="enemy-turn-banner">
          <span class="enemy-pulse"></span>
          <strong>LEGION TURN</strong> — ${esc(active.name)} (${esc(active.title)}) maneuvering...
        </div>
      `;
    } else {
      cardsHtml = `
        <div class="enemy-turn-banner">
          <strong>${state.phase === PHASE.VICTORY ? 'BATTLEFIELD SECURED' : 'SQUAD FALLEN'}</strong> — Review the battle summary above.
        </div>
      `;
    }

    const canUndo = isPlayerTurn && state.undoStack.length > 0;

    elDock.innerHTML = `
      <div class="dock-unit ${active.team === TEAM.ALLY ? 'is-ally' : 'is-enemy'}">
        <div class="unit-portrait">${classIconSvg(active.classId)}</div>
        <div class="unit-info">
          <div class="unit-title-row">
            <span class="unit-name">${esc(active.name)}</span>
            <span class="unit-role">${esc(active.title)}</span>
          </div>
          <div class="unit-hp-row">
            <span class="unit-hp-bar"><span class="unit-hp-fill" style="width:${hpPct}%"></span></span>
            <span class="unit-hp-num">${active.hp}/${active.maxHp}</span>
          </div>
          <div class="unit-meta-row">
            <span class="ap-group" title="Action Points">AP ${apHtml}</span>
            <span class="u-chip">Elev H${elev}</span>
            <span class="u-chip u-cover-${esc(cover)}">${coverText}</span>
          </div>
        </div>
      </div>

      <div class="dock-abilities">${cardsHtml}</div>

      <div class="dock-controls">
        <button class="ctrl-btn ctrl-undo" data-action="undo" ${canUndo ? '' : 'disabled'} title="Undo Move [Z]">
          Undo <kbd>Z</kbd>
        </button>
        <button class="ctrl-btn ctrl-end" data-action="end-turn" ${isPlayerTurn ? '' : 'disabled'} title="End Unit Turn [Space]">
          End Turn <kbd>Space</kbd>
        </button>
      </div>
    `;
  }

  function renderModals(state) {
    if (state.phase === PHASE.VICTORY || state.phase === PHASE.DEFEAT) {
      const isVictory = state.phase === PHASE.VICTORY;
      const stars = isVictory ? calculateStarRating(state) : 0;
      const totalAllies = state.units.filter((u) => u.team === TEAM.ALLY).length;
      const aliveAllies = state.units.filter((u) => u.team === TEAM.ALLY && u.alive).length;
      const hasNext = isVictory && state.stageIndex < MAP_SPECS.length - 1;
      const starsHtml = [1, 2, 3]
        .map((n) => `<span class="star${n <= stars ? ' is-lit' : ''}">★</span>`)
        .join('');

      elModal.classList.remove('is-hidden');
      elModal.innerHTML = `
        <div class="modal-card summary-card ${isVictory ? 'is-victory' : 'is-defeat'}">
          <div class="modal-kicker">STAGE ${state.map.stageNum} · ${esc(state.map.name)}</div>
          <h2 class="modal-title">${isVictory ? 'VICTORY — STAGE CLEARED' : 'DEFEAT — SQUAD ROUTED'}</h2>
          ${isVictory ? `<div class="star-row" aria-label="${stars} of 3 stars">${starsHtml}</div>` : ''}
          <p class="modal-sub">${
            isVictory
              ? 'All Legion forces have been driven from the travertine heights.'
              : 'Regroup your formation, claim High Ground, and ignite the oil chokes.'
          }</p>

          <div class="summary-grid">
            <div class="sum-cell">
              <span class="sum-label">Turns Taken</span>
              <span class="sum-val">${state.round}</span>
            </div>
            <div class="sum-cell">
              <span class="sum-label">Squad Surviving</span>
              <span class="sum-val">${aliveAllies} / ${totalAllies}</span>
            </div>
            <div class="sum-cell">
              <span class="sum-label">Combos Triggered</span>
              <span class="sum-val">${state.stats.combosTriggered}</span>
            </div>
            <div class="sum-cell">
              <span class="sum-label">Shots Hit / Missed</span>
              <span class="sum-val">${state.stats.shotsHit} / ${state.stats.shotsMissed} <small>(${state.stats.coverBlocks} Cover)</small></span>
            </div>
          </div>

          <div class="modal-actions">
            ${hasNext ? `<button class="modal-btn btn-primary" data-action="next-stage">Next Stage &rarr;</button>` : ''}
            <button class="modal-btn ${hasNext ? 'btn-secondary' : 'btn-primary'}" data-action="restart">Replay Stage</button>
            <button class="modal-btn btn-secondary" data-action="campaign">Campaign Map</button>
          </div>
        </div>
      `;
      return;
    }

    if (state.showCampaignModal) {
      const stagesMeta = [
        { diff: 'Skirmish', terrain: 'River Viaduct · Bridge Oil Choke · Half Cover' },
        { diff: 'Tactical', terrain: '3-Tier Cliffs · Aqueduct Channel · Monolith Pillars' },
        { diff: 'Boss Siege', terrain: 'Fortress Ramparts · Oil Moat · Dread Captain' },
      ];
      const stageCards = MAP_SPECS.map((spec, idx) => {
        const meta = stagesMeta[idx] || { diff: 'Tactical', terrain: spec.subtitle };
        const enemies = spec.spawns.filter((s) => s.id.startsWith('enemy')).length;
        const current = idx === state.stageIndex;
        return `
          <div class="stage-card${current ? ' is-current' : ''}">
            <div class="sc-head">
              <span class="sc-num">STAGE ${spec.stageNum}</span>
              <span class="sc-diff">${esc(meta.diff)} · ${enemies} Foes</span>
            </div>
            <div class="sc-name">${esc(spec.name)}</div>
            <div class="sc-sub">${esc(meta.terrain)}</div>
            <p class="sc-brief">${esc(spec.brief)}</p>
            <button class="modal-btn ${current ? 'btn-secondary' : 'btn-primary'}" data-action="load-stage" data-stage="${idx}">
              ${current ? 'Restart Stage' : 'Deploy Squad'}
            </button>
          </div>
        `;
      }).join('');

      elModal.classList.remove('is-hidden');
      elModal.innerHTML = `
        <div class="modal-card campaign-card">
          <div class="campaign-top">
            <div>
              <div class="modal-kicker">VALE OF BRASS · CAMPAIGN</div>
              <h2 class="modal-title">Select Tactical Battlefield</h2>
            </div>
            <button class="hud-btn" data-action="close-campaign">Close <kbd>Esc</kbd></button>
          </div>
          <div class="stage-grid">${stageCards}</div>
        </div>
      `;
      return;
    }

    elModal.classList.add('is-hidden');
    elModal.innerHTML = '';
  }

  rootEl.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action === 'ability') handlers.onSelectAbility?.(btn.dataset.ability);
    else if (action === 'undo') handlers.onUndo?.();
    else if (action === 'end-turn') handlers.onEndTurn?.();
    else if (action === 'campaign') handlers.onToggleCampaign?.();
    else if (action === 'close-campaign') handlers.onCloseCampaign?.();
    else if (action === 'grid') handlers.onToggleGrid?.();
    else if (action === 'sound') handlers.onToggleSound?.();
    else if (action === 'restart') handlers.onRestart?.();
    else if (action === 'next-stage') handlers.onNextStage?.();
    else if (action === 'load-stage') handlers.onLoadStage?.(Number(btn.dataset.stage));
  });

  return {
    update(state, renderer, force = false) {
      const fp = computeFingerprint(state);
      if (!force && fp === lastFingerprint) return;
      lastFingerprint = fp;
      renderTopRibbon(state);
      renderForecast(state, renderer);
      renderCombatLog(state);
      renderDock(state);
      renderModals(state);
    },
  };
}
