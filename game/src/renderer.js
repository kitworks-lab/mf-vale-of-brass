import { COVER, PHASE, STATUS, SURFACE, TEAM, TERRAIN, UNIT_CLASS, tileKey } from './types.js';
import { getTile } from './maps.js';
import { getBestCoverSummary, getCoverAtTile } from './pathfinding.js';
import { getAbilityAoeTiles } from './combat.js';
import { getActiveUnit } from './engine.js';
import { getAbility } from './units.js';

const TRAVERTINE_TOP = [
  '#c2b391', // height 0 (shaded stone basin)
  '#dfd2b3', // height 1 (sunlit sandstone)
  '#efe4c7', // height 2 (bright travertine terrace)
  '#fbf4e1', // height 3 (high sun-bleached limestone rampart)
];

const GRASS_TOP = [
  '#738e53',
  '#8aa564',
  '#9bb674',
  '#abc684',
];

const CLIFF_LEFT = ['#7a6850', '#8d785c', '#9f8869', '#b19877'];
const CLIFF_RIGHT = ['#4e4031', '#5c4c3a', '#6b5843', '#7a654d'];

function pointInDiamond(px, py, cx, cy, halfW, halfH) {
  return Math.abs(px - cx) / halfW + Math.abs(py - cy) / halfH <= 1.02;
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

export function createRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let viewW = 1280;
  let viewH = 720;
  let dpr = 1;

  // Dynamic isometric projection layout
  const layout = {
    tileW: 100,
    tileH: 46,
    elevStep: 19,
    originX: 640,
    originY: 160,
    mapWidth: 10,
    mapHeight: 8,
  };

  function resize(width, height) {
    viewW = Math.max(320, Math.floor(width));
    viewH = Math.max(240, Math.floor(height));
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(viewW * dpr);
    canvas.height = Math.floor(viewH * dpr);
    canvas.style.width = `${viewW}px`;
    canvas.style.height = `${viewH}px`;
  }

  function computeLayout(map) {
    const W = map.width;
    const H = map.height;
    const ratioH = 0.46;
    const ratioElev = 0.19;

    // Measure exact normalized vertical bounds across actual map tiles so the board scales generously
    let minRelY = Infinity;
    let maxRelY = -Infinity;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const tile = map.tiles[y][x];
        const centerY = (x + y) * (ratioH * 0.5) - tile.height * ratioElev;
        const propHead =
          tile.terrain === TERRAIN.CYPRESS || tile.terrain === TERRAIN.PILLAR
            ? 0.64
            : 0.56;
        const topY = centerY - propHead;
        const botY = (x + y) * (ratioH * 0.5) + ratioH * 0.5 + 1.15 * ratioElev;
        if (topY < minRelY) minRelY = topY;
        if (botY > maxRelY) maxRelY = botY;
      }
    }

    // Respect safe vertical clearance below top ribbon (62px) and above bottom ability dock (106px)
    const padTop = 68;
    const padBottom = 112;
    const padX = 36;
    const availW = Math.max(240, viewW - padX * 2);
    const availH = Math.max(200, viewH - padTop - padBottom);

    const normW = (W + H) * 0.5 + 0.12;
    const normH = maxRelY - minRelY;

    const tileW = Math.max(60, Math.min(102, Math.min(availW / normW, availH / normH)));
    const tileH = tileW * ratioH;
    const elevStep = tileW * ratioElev;

    const minIsoX = -(H - 1) * (tileW * 0.5) - tileW * 0.5;
    const maxIsoX = (W - 1) * (tileW * 0.5) + tileW * 0.5;
    const isoSpanX = maxIsoX - minIsoX;

    const minIsoY = minRelY * tileW;
    const maxIsoY = maxRelY * tileW;
    const isoSpanY = maxIsoY - minIsoY;

    layout.tileW = tileW;
    layout.tileH = tileH;
    layout.elevStep = elevStep;
    layout.originX = padX + (availW - isoSpanX) * 0.5 - minIsoX;
    layout.originY = padTop + (availH - isoSpanY) * 0.5 - minIsoY;
    layout.mapWidth = W;
    layout.mapHeight = H;
  }

  function tileToScreen(x, y, elev = 0) {
    const sx = layout.originX + (x - y) * (layout.tileW * 0.5);
    const sy = layout.originY + (x + y) * (layout.tileH * 0.5) - elev * layout.elevStep;
    return { x: sx, y: sy };
  }

  function screenToTile(px, py, map) {
    if (!map) return null;
    computeLayout(map);
    const hw = layout.tileW * 0.5;
    const hh = layout.tileH * 0.5;

    // Search front-to-back so elevated foreground tiles win over occluded tiles behind them
    for (let sum = map.width + map.height - 2; sum >= 0; sum--) {
      for (let x = 0; x < map.width; x++) {
        const y = sum - x;
        if (y < 0 || y >= map.height) continue;
        const tile = map.tiles[y][x];
        const center = tileToScreen(x, y, tile.height);
        if (pointInDiamond(px, py, center.x, center.y, hw, hh)) {
          return { x, y };
        }
      }
    }

    // Secondary check: allow clicking upper body of a tile block (cliff face) to pick that tile
    for (let sum = map.width + map.height - 2; sum >= 0; sum--) {
      for (let x = 0; x < map.width; x++) {
        const y = sum - x;
        if (y < 0 || y >= map.height) continue;
        const tile = map.tiles[y][x];
        const center = tileToScreen(x, y, tile.height);
        const depth = (tile.height + 1) * layout.elevStep;
        if (
          px >= center.x - hw &&
          px <= center.x + hw &&
          py >= center.y &&
          py <= center.y + hh + depth * 0.65
        ) {
          return { x, y };
        }
      }
    }
    return null;
  }

  function drawBackdrop(time) {
    // Warm sunlit Mediterranean alabaster-parchment sky & terracotta horizon glow
    const grad = ctx.createLinearGradient(0, 0, viewW * 0.35, viewH);
    grad.addColorStop(0, '#f4ebd7');
    grad.addColorStop(0.45, '#e8dac0');
    grad.addColorStop(0.85, '#d9c6a5');
    grad.addColorStop(1, '#cbb38f');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, viewW, viewH);

    // Subtle sunlit upper-left radial warmth
    const sun = ctx.createRadialGradient(viewW * 0.16, viewH * 0.14, 16, viewW * 0.16, viewH * 0.14, viewW * 0.62);
    sun.addColorStop(0, 'rgba(255, 248, 224, 0.72)');
    sun.addColorStop(0.5, 'rgba(255, 236, 195, 0.18)');
    sun.addColorStop(1, 'rgba(255, 236, 195, 0)');
    ctx.fillStyle = sun;
    ctx.fillRect(0, 0, viewW, viewH);

    // Faint cartographic brass compass arcs in the background margins
    ctx.save();
    ctx.strokeStyle = 'rgba(138, 108, 66, 0.11)';
    ctx.lineWidth = 1;
    const cx = viewW * 0.5;
    const cy = viewH * 0.5;
    for (const r of [viewH * 0.42, viewH * 0.56]) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Delicate compass rose ticks at corners
    const pulse = 0.09 + Math.sin(time * 0.7) * 0.015;
    ctx.strokeStyle = `rgba(128, 98, 58, ${pulse})`;
    ctx.beginPath();
    ctx.moveTo(42, 92);
    ctx.lineTo(132, 92);
    ctx.moveTo(87, 74);
    ctx.lineTo(87, 118);
    ctx.stroke();

    // Soft vignette at extreme edges so board and HUD stay framed
    const vig = ctx.createRadialGradient(cx, cy, viewW * 0.36, cx, cy, viewW * 0.72);
    vig.addColorStop(0, 'rgba(54, 41, 27, 0)');
    vig.addColorStop(1, 'rgba(54, 41, 27, 0.24)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, viewW, viewH);
    ctx.restore();
  }

  function traceDiamond(cx, cy, hw, hh) {
    ctx.beginPath();
    ctx.moveTo(cx, cy - hh);
    ctx.lineTo(cx + hw, cy);
    ctx.lineTo(cx, cy + hh);
    ctx.lineTo(cx - hw, cy);
    ctx.closePath();
  }

  function drawTileBlock(tile, time) {
    const hw = layout.tileW * 0.5;
    const hh = layout.tileH * 0.5;
    const elev = tile.terrain === TERRAIN.WATER ? Math.max(0, tile.height - 0.18) : tile.height;
    const center = tileToScreen(tile.x, tile.y, elev);
    const cx = center.x;
    const cy = center.y;
    const baseDepth = (elev + 1.15) * layout.elevStep;

    // Grounded ambient diorama shadow on the lowest perimeter
    const leftColor = tile.terrain === TERRAIN.WATER ? '#2f5f75' : CLIFF_LEFT[Math.min(3, tile.height)];
    const rightColor = tile.terrain === TERRAIN.WATER ? '#234a5d' : CLIFF_RIGHT[Math.min(3, tile.height)];

    // Left cliff face (SW)
    ctx.beginPath();
    ctx.moveTo(cx - hw, cy);
    ctx.lineTo(cx, cy + hh);
    ctx.lineTo(cx, cy + hh + baseDepth);
    ctx.lineTo(cx - hw, cy + baseDepth);
    ctx.closePath();
    ctx.fillStyle = leftColor;
    ctx.fill();

    // Right cliff face (SE)
    ctx.beginPath();
    ctx.moveTo(cx + hw, cy);
    ctx.lineTo(cx, cy + hh);
    ctx.lineTo(cx, cy + hh + baseDepth);
    ctx.lineTo(cx + hw, cy + baseDepth);
    ctx.closePath();
    ctx.fillStyle = rightColor;
    ctx.fill();

    // Horizontal travertine strata lines on cliff faces
    if (tile.terrain !== TERRAIN.WATER && tile.height >= 1) {
      ctx.save();
      // Subtle overhanging lip shadow right below top diamond
      ctx.strokeStyle = 'rgba(28, 21, 14, 0.28)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - hw + 0.5, cy + 1.5);
      ctx.lineTo(cx, cy + hh + 1.5);
      ctx.lineTo(cx + hw - 0.5, cy + 1.5);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(36, 27, 18, 0.30)';
      ctx.lineWidth = 1.1;
      for (let s = 1; s <= tile.height; s++) {
        const dy = s * layout.elevStep;
        ctx.beginPath();
        ctx.moveTo(cx - hw, cy + dy);
        ctx.lineTo(cx, cy + hh + dy);
        ctx.lineTo(cx + hw, cy + dy);
        ctx.stroke();
      }
      // Subtle vertical stone ashlar joint
      ctx.strokeStyle = 'rgba(255, 244, 219, 0.18)';
      ctx.beginPath();
      ctx.moveTo(cx - hw * 0.5, cy + hh * 0.5);
      ctx.lineTo(cx - hw * 0.5, cy + hh * 0.5 + layout.elevStep);
      ctx.moveTo(cx + hw * 0.5, cy + hh * 0.5);
      ctx.lineTo(cx + hw * 0.5, cy + hh * 0.5 + layout.elevStep);
      ctx.stroke();
      ctx.restore();
    }

    // Top diamond fill
    traceDiamond(cx, cy, hw, hh);
    if (tile.terrain === TERRAIN.WATER) {
      const wg = ctx.createLinearGradient(cx - hw, cy - hh, cx + hw, cy + hh);
      wg.addColorStop(0, '#5ea8c4');
      wg.addColorStop(0.5, '#468ba7');
      wg.addColorStop(1, '#37738d');
      ctx.fillStyle = wg;
      ctx.fill();
    } else if (tile.terrain === TERRAIN.BRIDGE) {
      ctx.fillStyle = '#a7794a';
      ctx.fill();
    } else if (tile.terrain === TERRAIN.GRASS || tile.terrain === TERRAIN.CYPRESS) {
      ctx.fillStyle = GRASS_TOP[Math.min(3, tile.height)];
      ctx.fill();
    } else {
      const shade = (tile.x + tile.y) % 2 === 0 ? 0 : 1;
      const base = TRAVERTINE_TOP[Math.min(3, tile.height)];
      ctx.fillStyle = base;
      ctx.fill();
      if (shade === 1) {
        ctx.fillStyle = 'rgba(130, 108, 76, 0.055)';
        ctx.fill();
      }
    }

    // Terrain surface details
    if (tile.terrain === TERRAIN.WATER) {
      ctx.save();
      traceDiamond(cx, cy, hw * 0.94, hh * 0.94);
      ctx.clip();
      const wave = Math.sin(time * 2.1 + tile.x * 1.1 + tile.y * 0.8) * 3.5;
      ctx.strokeStyle = 'rgba(218, 246, 255, 0.42)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(cx - hw * 0.45 + wave, cy - hh * 0.12);
      ctx.quadraticCurveTo(cx + wave, cy - hh * 0.28, cx + hw * 0.36 + wave, cy - hh * 0.08);
      ctx.moveTo(cx - hw * 0.32 - wave * 0.7, cy + hh * 0.24);
      ctx.quadraticCurveTo(cx + hw * 0.06 - wave * 0.7, cy + hh * 0.1, cx + hw * 0.44 - wave * 0.7, cy + hh * 0.26);
      ctx.stroke();
      ctx.restore();
    } else if (tile.terrain === TERRAIN.BRIDGE) {
      // Wooden viaduct planks + brass studs
      ctx.save();
      traceDiamond(cx, cy, hw, hh);
      ctx.clip();
      ctx.strokeStyle = 'rgba(66, 40, 18, 0.48)';
      ctx.lineWidth = 1.2;
      for (let i = -3; i <= 3; i++) {
        const t = i * 0.26;
        ctx.beginPath();
        ctx.moveTo(cx - hw + t * hw, cy - hh * 0.5 + t * hh);
        ctx.lineTo(cx + t * hw, cy + hh * 0.5 + t * hh);
        ctx.stroke();
      }
      // Side brass edge trim
      ctx.strokeStyle = '#d6ac59';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - hw * 0.92, cy - hh * 0.04);
      ctx.lineTo(cx - hw * 0.04, cy - hh * 0.92);
      ctx.moveTo(cx + hw * 0.04, cy + hh * 0.92);
      ctx.lineTo(cx + hw * 0.92, cy + hh * 0.04);
      ctx.stroke();
      ctx.restore();
    } else if (tile.terrain === TERRAIN.GRASS || tile.terrain === TERRAIN.CYPRESS) {
      // Sunlit Mediterranean grass blades & pebbles
      const seed = (tile.x * 17 + tile.y * 31) % 7;
      ctx.strokeStyle = 'rgba(72, 95, 48, 0.42)';
      ctx.lineWidth = 1.1;
      const gx = cx + (seed - 3) * 3.5;
      const gy = cy + ((seed % 3) - 1) * 3;
      ctx.beginPath();
      ctx.moveTo(gx - 4, gy + 2);
      ctx.lineTo(gx - 6, gy - 3);
      ctx.moveTo(gx, gy + 3);
      ctx.lineTo(gx + 1, gy - 4);
      ctx.moveTo(gx + 4, gy + 2);
      ctx.lineTo(gx + 6, gy - 2);
      ctx.stroke();
    } else if (tile.terrain === TERRAIN.STONE || tile.terrain === TERRAIN.PARAPET || tile.terrain === TERRAIN.PILLAR) {
      // Subtle inset travertine paving joint
      traceDiamond(cx, cy, hw * 0.78, hh * 0.78);
      ctx.strokeStyle = 'rgba(138, 118, 88, 0.19)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }

    // Crisp sunlit bevel outline on top diamond
    traceDiamond(cx, cy, hw, hh);
    ctx.strokeStyle = tile.terrain === TERRAIN.WATER
      ? 'rgba(30, 74, 96, 0.45)'
      : 'rgba(104, 88, 66, 0.34)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Sunlit top-left edge highlight (extra bright on elevated terraces)
    if (tile.terrain !== TERRAIN.WATER) {
      ctx.beginPath();
      ctx.moveTo(cx - hw + 1, cy);
      ctx.lineTo(cx, cy - hh + 1);
      ctx.lineTo(cx + hw - 1, cy);
      ctx.strokeStyle = tile.height >= 2 ? 'rgba(255, 252, 240, 0.68)' : 'rgba(255, 250, 236, 0.45)';
      ctx.lineWidth = tile.height >= 2 ? 1.4 : 1;
      ctx.stroke();
    }

    // Draw surface slicks (Oil or Fire)
    if (tile.surface === SURFACE.OIL) {
      drawOilSurface(cx, cy, hw, hh, time, tile.x, tile.y);
    } else if (tile.surface === SURFACE.FIRE) {
      drawFireSurface(cx, cy, hw, hh, time, tile.x, tile.y);
    }
  }

  function drawOilSurface(cx, cy, hw, hh, time, tx, ty) {
    ctx.save();
    // Glossy pitch-black pool with organic lobes
    ctx.fillStyle = 'rgba(18, 21, 30, 0.88)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + 1, hw * 0.62, hh * 0.56, 0, 0, Math.PI * 2);
    ctx.ellipse(cx - hw * 0.24, cy + hh * 0.12, hw * 0.34, hh * 0.32, 0.2, 0, Math.PI * 2);
    ctx.ellipse(cx + hw * 0.26, cy - hh * 0.1, hw * 0.32, hh * 0.28, -0.2, 0, Math.PI * 2);
    ctx.fill();

    // Iridescent indigo-amber oil sheen
    const shimmer = Math.sin(time * 2.2 + tx + ty) * 2;
    ctx.strokeStyle = 'rgba(148, 178, 224, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(cx - hw * 0.16 + shimmer * 0.3, cy - hh * 0.08, hw * 0.22, Math.PI * 1.1, Math.PI * 1.65);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(222, 168, 88, 0.42)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx + hw * 0.14 - shimmer * 0.3, cy + hh * 0.08, hw * 0.18, Math.PI * 0.1, Math.PI * 0.65);
    ctx.stroke();
    ctx.restore();
  }

  function drawFireSurface(cx, cy, hw, hh, time, tx, ty) {
    ctx.save();
    const scale = layout.tileW / 80;
    // Warm radiant heat halo
    const halo = ctx.createRadialGradient(cx, cy - 4 * scale, 2, cx, cy, hw * 0.92);
    halo.addColorStop(0, 'rgba(255, 224, 96, 0.48)');
    halo.addColorStop(0.55, 'rgba(244, 112, 32, 0.28)');
    halo.addColorStop(1, 'rgba(200, 42, 16, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.ellipse(cx, cy - 2 * scale, hw * 0.92, hh * 0.92, 0, 0, Math.PI * 2);
    ctx.fill();

    // Glowing scorched ember bed
    const bed = ctx.createRadialGradient(cx, cy, 2, cx, cy, hw * 0.78);
    bed.addColorStop(0, 'rgba(255, 244, 158, 0.96)');
    bed.addColorStop(0.42, 'rgba(248, 108, 28, 0.92)');
    bed.addColorStop(0.78, 'rgba(176, 36, 16, 0.72)');
    bed.addColorStop(1, 'rgba(84, 18, 12, 0)');
    ctx.fillStyle = bed;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 1, hw * 0.8, hh * 0.76, 0, 0, Math.PI * 2);
    ctx.fill();

    // 5 layered dancing flame tongues
    const offsets = [
      { ox: -hw * 0.30, oy: hh * 0.06, s: 0.92, p: 0.4 },
      { ox: hw * 0.28, oy: hh * 0.10, s: 0.88, p: 2.1 },
      { ox: 0, oy: -hh * 0.10, s: 1.28, p: 3.7 },
      { ox: -hw * 0.10, oy: hh * 0.24, s: 0.86, p: 5.0 },
      { ox: hw * 0.12, oy: -hh * 0.02, s: 1.02, p: 1.3 },
    ];
    for (const f of offsets) {
      const sway = Math.sin(time * 7.5 + tx * 1.9 + ty * 1.3 + f.p) * 3.4 * scale;
      const h = (17 + Math.cos(time * 9.2 + f.p + tx) * 4.2) * f.s * scale;
      const w = 8.4 * f.s * scale;
      const fx = cx + f.ox;
      const fy = cy + f.oy;

      // Outer crimson-vermilion tongue
      ctx.fillStyle = 'rgba(228, 62, 22, 0.92)';
      ctx.beginPath();
      ctx.moveTo(fx - w, fy);
      ctx.quadraticCurveTo(fx - w * 0.55, fy - h * 0.62, fx + sway, fy - h);
      ctx.quadraticCurveTo(fx + w * 0.55, fy - h * 0.58, fx + w, fy);
      ctx.closePath();
      ctx.fill();

      // Mid bright tangerine layer
      ctx.fillStyle = 'rgba(255, 146, 36, 0.92)';
      ctx.beginPath();
      ctx.moveTo(fx - w * 0.72, fy);
      ctx.quadraticCurveTo(fx - w * 0.25, fy - h * 0.52, fx + sway * 0.82, fy - h * 0.82);
      ctx.quadraticCurveTo(fx + w * 0.35, fy - h * 0.48, fx + w * 0.72, fy);
      ctx.closePath();
      ctx.fill();

      // Inner radiant gold-white core
      ctx.fillStyle = 'rgba(255, 240, 152, 0.96)';
      ctx.beginPath();
      ctx.moveTo(fx - w * 0.42, fy);
      ctx.quadraticCurveTo(fx, fy - h * 0.36, fx + sway * 0.58, fy - h * 0.58);
      ctx.quadraticCurveTo(fx + w * 0.3, fy - h * 0.32, fx + w * 0.42, fy);
      ctx.closePath();
      ctx.fill();
    }

    // Rising glowing ember sparks above each burning tile
    for (let i = 0; i < 4; i++) {
      const phase = (time * 1.15 + tx * 0.37 + ty * 0.53 + i * 0.25) % 1;
      const ex = cx + Math.sin(tx * 3.1 + i * 2.3 + phase * 5) * hw * 0.38;
      const ey = cy - (10 + phase * 30) * scale;
      const alpha = Math.sin(phase * Math.PI);
      ctx.fillStyle = i % 2 === 0
        ? `rgba(255, 238, 148, ${alpha * 0.95})`
        : `rgba(255, 142, 46, ${alpha * 0.9})`;
      ctx.beginPath();
      ctx.arc(ex, ey, (1.8 + (1 - phase) * 1.4) * scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawTerrainProp(tile, time) {
    const scale = layout.tileW / 84;
    const center = tileToScreen(tile.x, tile.y, tile.height);
    const cx = center.x;
    const cy = center.y;

    if (tile.oilBarrel) {
      // Terracotta & brass-banded oil amphora/barrel
      ctx.save();
      ctx.fillStyle = 'rgba(20, 16, 12, 0.36)';
      ctx.beginPath();
      ctx.ellipse(cx + 2 * scale, cy + 4 * scale, 11 * scale, 5.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Body
      const bg = ctx.createLinearGradient(cx - 10 * scale, cy - 16 * scale, cx + 10 * scale, cy);
      bg.addColorStop(0, '#c67042');
      bg.addColorStop(0.55, '#9d4c26');
      bg.addColorStop(1, '#682f16');
      ctx.fillStyle = bg;
      ctx.beginPath();
      ctx.ellipse(cx, cy - 7 * scale, 9.5 * scale, 11.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3c1e12';
      ctx.lineWidth = 1.3;
      ctx.stroke();

      // Brass hoops
      ctx.strokeStyle = '#e5bc63';
      ctx.lineWidth = 2 * scale;
      ctx.beginPath();
      ctx.moveTo(cx - 8.5 * scale, cy - 11 * scale);
      ctx.quadraticCurveTo(cx, cy - 8 * scale, cx + 8.5 * scale, cy - 11 * scale);
      ctx.moveTo(cx - 8.5 * scale, cy - 4 * scale);
      ctx.quadraticCurveTo(cx, cy - 1 * scale, cx + 8.5 * scale, cy - 4 * scale);
      ctx.stroke();

      // Amphora rim & glossy oil drop
      ctx.fillStyle = '#202430';
      ctx.beginPath();
      ctx.ellipse(cx, cy - 17 * scale, 5.5 * scale, 2.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#e5bc63';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // Small flame-prime warning glint
      const glint = 0.65 + Math.sin(time * 4 + tile.x) * 0.35;
      ctx.fillStyle = `rgba(255, 198, 72, ${glint})`;
      ctx.beginPath();
      ctx.arc(cx + 3 * scale, cy - 12 * scale, 2.2 * scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (tile.terrain === TERRAIN.PARAPET) {
      // Carved sandstone Half-Cover parapet wall
      const w = 22 * scale;
      const h = 11 * scale;
      const wallH = 15 * scale;
      ctx.save();
      // Cast shadow
      ctx.fillStyle = 'rgba(42, 34, 24, 0.26)';
      ctx.beginPath();
      ctx.ellipse(cx + 4 * scale, cy + 4 * scale, w * 0.9, h * 0.72, 0, 0, Math.PI * 2);
      ctx.fill();

      // Left face
      ctx.fillStyle = '#cbb995';
      ctx.beginPath();
      ctx.moveTo(cx - w, cy);
      ctx.lineTo(cx, cy + h);
      ctx.lineTo(cx, cy + h - wallH);
      ctx.lineTo(cx - w, cy - wallH);
      ctx.closePath();
      ctx.fill();

      // Right face
      ctx.fillStyle = '#9c896a';
      ctx.beginPath();
      ctx.moveTo(cx + w, cy);
      ctx.lineTo(cx, cy + h);
      ctx.lineTo(cx, cy + h - wallH);
      ctx.lineTo(cx + w, cy - wallH);
      ctx.closePath();
      ctx.fill();

      // Top capstone
      traceDiamond(cx, cy - wallH, w, h);
      ctx.fillStyle = '#f2e8cf';
      ctx.fill();
      ctx.strokeStyle = '#6f5d47';
      ctx.lineWidth = 1.1;
      ctx.stroke();

      // Crenellation notches on top
      traceDiamond(cx - w * 0.36, cy - wallH - 4 * scale, w * 0.34, h * 0.34);
      ctx.fillStyle = '#f8f0dc';
      ctx.fill();
      ctx.stroke();
      traceDiamond(cx + w * 0.36, cy - wallH - 4 * scale, w * 0.34, h * 0.34);
      ctx.fillStyle = '#e7dac0';
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    } else if (tile.terrain === TERRAIN.PILLAR) {
      // Tall fluted travertine Full-Cover monolith pillar with brass capital
      const w = 16 * scale;
      const h = 8 * scale;
      const pillarH = 44 * scale;
      ctx.save();
      // Ground shadow
      ctx.fillStyle = 'rgba(38, 30, 22, 0.32)';
      ctx.beginPath();
      ctx.ellipse(cx + 12 * scale, cy + 4 * scale, 20 * scale, 9 * scale, -0.15, 0, Math.PI * 2);
      ctx.fill();

      // Plinth base
      traceDiamond(cx, cy + 1 * scale, w * 1.18, h * 1.18);
      ctx.fillStyle = '#b4a180';
      ctx.fill();

      // Left shaft
      ctx.fillStyle = '#ddd0b3';
      ctx.beginPath();
      ctx.moveTo(cx - w, cy);
      ctx.lineTo(cx, cy + h);
      ctx.lineTo(cx, cy + h - pillarH);
      ctx.lineTo(cx - w, cy - pillarH);
      ctx.closePath();
      ctx.fill();

      // Right shaft
      ctx.fillStyle = '#a39172';
      ctx.beginPath();
      ctx.moveTo(cx + w, cy);
      ctx.lineTo(cx, cy + h);
      ctx.lineTo(cx, cy + h - pillarH);
      ctx.lineTo(cx + w, cy - pillarH);
      ctx.closePath();
      ctx.fill();

      // Vertical fluting lines
      ctx.strokeStyle = 'rgba(76, 62, 46, 0.32)';
      ctx.lineWidth = 1;
      for (const frac of [-0.55, 0, 0.55]) {
        const fx = cx + w * frac;
        const fy = cy + h * (1 - Math.abs(frac));
        ctx.beginPath();
        ctx.moveTo(fx, fy - 2 * scale);
        ctx.lineTo(fx, fy - pillarH + 3 * scale);
        ctx.stroke();
      }

      // Polished brass capital band
      ctx.fillStyle = '#d4a64c';
      ctx.beginPath();
      ctx.moveTo(cx - w * 1.15, cy - pillarH + 5 * scale);
      ctx.lineTo(cx, cy + h * 1.15 - pillarH + 5 * scale);
      ctx.lineTo(cx + w * 1.15, cy - pillarH + 5 * scale);
      ctx.lineTo(cx + w * 1.15, cy - pillarH);
      ctx.lineTo(cx, cy + h * 1.15 - pillarH);
      ctx.lineTo(cx - w * 1.15, cy - pillarH);
      ctx.closePath();
      ctx.fill();

      // Top abacus
      traceDiamond(cx, cy - pillarH - 2 * scale, w * 1.2, h * 1.2);
      ctx.fillStyle = '#f6eedb';
      ctx.fill();
      ctx.strokeStyle = '#6e5c45';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    } else if (tile.terrain === TERRAIN.BRAZIER) {
      // Bronze tripod brazier with warm flickering flame
      ctx.save();
      const glow = ctx.createRadialGradient(cx, cy - 22 * scale, 2, cx, cy - 22 * scale, 34 * scale);
      glow.addColorStop(0, 'rgba(255, 198, 84, 0.52)');
      glow.addColorStop(1, 'rgba(255, 140, 42, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(cx, cy - 22 * scale, 34 * scale, 0, Math.PI * 2);
      ctx.fill();

      // Bronze tripod legs
      ctx.strokeStyle = '#4e3c28';
      ctx.lineWidth = 2.6 * scale;
      ctx.beginPath();
      ctx.moveTo(cx - 10 * scale, cy + 4 * scale);
      ctx.lineTo(cx - 4 * scale, cy - 16 * scale);
      ctx.moveTo(cx + 10 * scale, cy + 4 * scale);
      ctx.lineTo(cx + 4 * scale, cy - 16 * scale);
      ctx.moveTo(cx, cy + 7 * scale);
      ctx.lineTo(cx, cy - 15 * scale);
      ctx.stroke();

      // Brass bowl
      ctx.fillStyle = '#9b7438';
      ctx.beginPath();
      ctx.moveTo(cx - 13 * scale, cy - 19 * scale);
      ctx.quadraticCurveTo(cx, cy - 8 * scale, cx + 13 * scale, cy - 19 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#3b2b18';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      ctx.fillStyle = '#e5b857';
      ctx.beginPath();
      ctx.ellipse(cx, cy - 19 * scale, 13 * scale, 5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Flame
      const sway = Math.sin(time * 8 + tile.x * 2) * 2.5 * scale;
      ctx.fillStyle = '#e85925';
      ctx.beginPath();
      ctx.moveTo(cx - 8 * scale, cy - 20 * scale);
      ctx.quadraticCurveTo(cx - 3 * scale, cy - 34 * scale, cx + sway, cy - 38 * scale);
      ctx.quadraticCurveTo(cx + 6 * scale, cy - 31 * scale, cx + 8 * scale, cy - 20 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#ffe07d';
      ctx.beginPath();
      ctx.moveTo(cx - 4 * scale, cy - 20 * scale);
      ctx.quadraticCurveTo(cx, cy - 29 * scale, cx + sway * 0.6, cy - 32 * scale);
      ctx.quadraticCurveTo(cx + 3 * scale, cy - 27 * scale, cx + 4 * scale, cy - 20 * scale);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    } else if (tile.terrain === TERRAIN.CYPRESS) {
      // Mediterranean tapered olive/cypress tree
      ctx.save();
      ctx.fillStyle = 'rgba(34, 42, 24, 0.28)';
      ctx.beginPath();
      ctx.ellipse(cx + 9 * scale, cy + 3 * scale, 15 * scale, 7 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // Trunk
      ctx.fillStyle = '#684f38';
      ctx.fillRect(cx - 2.6 * scale, cy - 14 * scale, 5.2 * scale, 16 * scale);

      // Layered cypress foliage
      const sway = Math.sin(time * 1.4 + tile.x + tile.y) * 1.4 * scale;
      ctx.fillStyle = '#3b5934';
      ctx.beginPath();
      ctx.moveTo(cx + sway, cy - 52 * scale);
      ctx.bezierCurveTo(cx + 14 * scale, cy - 34 * scale, cx + 14 * scale, cy - 16 * scale, cx, cy - 10 * scale);
      ctx.bezierCurveTo(cx - 14 * scale, cy - 16 * scale, cx - 14 * scale, cy - 34 * scale, cx + sway, cy - 52 * scale);
      ctx.closePath();
      ctx.fill();

      // Sunlit left foliage highlight
      ctx.fillStyle = '#5c7e49';
      ctx.beginPath();
      ctx.moveTo(cx + sway, cy - 50 * scale);
      ctx.bezierCurveTo(cx - 1 * scale, cy - 34 * scale, cx - 2 * scale, cy - 18 * scale, cx - 2 * scale, cy - 12 * scale);
      ctx.bezierCurveTo(cx - 12 * scale, cy - 18 * scale, cx - 12 * scale, cy - 34 * scale, cx + sway, cy - 50 * scale);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#253920';
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(cx + sway, cy - 52 * scale);
      ctx.bezierCurveTo(cx + 14 * scale, cy - 34 * scale, cx + 14 * scale, cy - 16 * scale, cx, cy - 10 * scale);
      ctx.bezierCurveTo(cx - 14 * scale, cy - 16 * scale, cx - 14 * scale, cy - 34 * scale, cx + sway, cy - 52 * scale);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawTacticalOverlays(state, time) {
    const hw = layout.tileW * 0.5;
    const hh = layout.tileH * 0.5;
    const active = getActiveUnit(state);
    const selectedAb = getAbility(state.selectedAbilityId);

    // 1. Movement range (translucent celadon-teal diamonds)
    if (state.phase === PHASE.PLAYER_TURN && state.moveRange.size > 0) {
      for (const node of state.moveRange.values()) {
        if (node.isOrigin) continue;
        const tile = getTile(state.map, node.x, node.y);
        if (!tile) continue;
        const c = tileToScreen(node.x, node.y, tile.height);
        traceDiamond(c.x, c.y, hw * 0.88, hh * 0.88);
        ctx.fillStyle = 'rgba(35, 162, 148, 0.22)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(42, 188, 172, 0.78)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    }

    // 2. Active Overwatch cones (all living units with overwatch)
    for (const u of state.units) {
      if (!u.alive || !u.overwatch?.tiles?.length) continue;
      drawOverwatchTiles(state.map, u.overwatch.tiles, time, u.team === TEAM.ALLY);
    }

    // Hover Overwatch preview cone
    if (state.hoverOverwatchCone?.length > 0) {
      drawOverwatchTiles(state.map, state.hoverOverwatchCone, time, true, true);
    }

    // 3. Attack / Ability range tiles (translucent warm coral/amber or support emerald)
    if (state.phase === PHASE.PLAYER_TURN && state.attackRangeTiles.length > 0 && selectedAb) {
      const isSupport = selectedAb.kind === 'heal' || selectedAb.kind === 'self' || selectedAb.kind === 'ward';
      const isLeap = selectedAb.kind === 'leap';
      const pulse = 0.5 + 0.5 * Math.sin(time * 5);

      for (const t of state.attackRangeTiles) {
        const tile = getTile(state.map, t.x, t.y);
        if (!tile) continue;
        const c = tileToScreen(t.x, t.y, tile.height);
        traceDiamond(c.x, c.y, hw * 0.82, hh * 0.82);

        if (t.hasTarget) {
          if (isSupport) {
            ctx.fillStyle = `rgba(48, 176, 118, ${0.24 + pulse * 0.12})`;
            ctx.strokeStyle = 'rgba(54, 206, 136, 0.92)';
          } else if (isLeap) {
            ctx.fillStyle = `rgba(62, 152, 224, ${0.24 + pulse * 0.12})`;
            ctx.strokeStyle = 'rgba(84, 184, 248, 0.92)';
          } else {
            ctx.fillStyle = `rgba(218, 72, 46, ${0.22 + pulse * 0.14})`;
            ctx.strokeStyle = 'rgba(235, 96, 56, 0.95)';
          }
          ctx.lineWidth = 2.1;
          ctx.fill();
          ctx.stroke();
        } else {
          // Subtle non-obscuring range perimeter
          ctx.strokeStyle = isSupport
            ? 'rgba(54, 186, 128, 0.34)'
            : 'rgba(218, 102, 54, 0.34)';
          ctx.lineWidth = 1.1;
          ctx.stroke();
        }
      }
    }

    // 4. Hover tile cursor highlight
    if (state.hoverTile) {
      const ht = getTile(state.map, state.hoverTile.x, state.hoverTile.y);
      if (ht) {
        const c = tileToScreen(ht.x, ht.y, ht.height);
        traceDiamond(c.x, c.y, hw * 0.95, hh * 0.95);
        ctx.strokeStyle = '#f8df96';
        ctx.lineWidth = 2.4;
        ctx.stroke();
      }
    }

    // 5. Oil ignition & AoE preview highlights
    if (state.hoverForecast) {
      const fc = state.hoverForecast;
      if (fc.ignitesTiles?.length > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(time * 7);
        for (const it of fc.ignitesTiles) {
          const tile = getTile(state.map, it.x, it.y);
          if (!tile) continue;
          const c = tileToScreen(it.x, it.y, tile.height);
          traceDiamond(c.x, c.y, hw * 0.92, hh * 0.92);
          ctx.fillStyle = `rgba(244, 118, 32, ${0.26 + pulse * 0.18})`;
          ctx.fill();
          ctx.strokeStyle = '#ffcf5c';
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }
      } else if (fc.ability?.aoe) {
        const aoe = getAbilityAoeTiles(state.map, fc.attacker, fc.ability, fc.targetX, fc.targetY);
        for (const pt of aoe) {
          const tile = getTile(state.map, pt.x, pt.y);
          if (!tile) continue;
          const c = tileToScreen(pt.x, pt.y, tile.height);
          traceDiamond(c.x, c.y, hw * 0.9, hh * 0.9);
          ctx.fillStyle = 'rgba(232, 134, 46, 0.25)';
          ctx.fill();
          ctx.strokeStyle = '#f8c352';
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }
    }

    // 6. Movement path preview + ghost silhouette + cover shields at destination
    if (state.hoverPath.length > 0 && active && state.phase === PHASE.PLAYER_TURN) {
      const points = [{ x: active.x, y: active.y }, ...state.hoverPath].map((p) => {
        const t = getTile(state.map, p.x, p.y);
        return tileToScreen(p.x, p.y, t ? t.height : 0);
      });

      ctx.save();
      ctx.strokeStyle = '#25b8a6';
      ctx.lineWidth = 3.2;
      ctx.setLineDash([7, 5]);
      ctx.lineDashOffset = -time * 28;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
      ctx.setLineDash([]);

      const dest = state.hoverPath[state.hoverPath.length - 1];
      const destTile = getTile(state.map, dest.x, dest.y);
      const destPos = points[points.length - 1];

      // Ghost ring & preview cover shields
      ctx.fillStyle = 'rgba(37, 184, 166, 0.34)';
      ctx.beginPath();
      ctx.ellipse(destPos.x, destPos.y, hw * 0.42, hh * 0.42, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#b4fff4';
      ctx.lineWidth = 2;
      ctx.stroke();

      if (destTile) {
        drawCoverBadgesAtTile(state.map, dest.x, dest.y, destPos.x, destPos.y);
      }
      ctx.restore();
    }

    // 7. Optional Grid Coordinate & Elevation Labels ([G])
    if (state.showGridLabels) {
      ctx.save();
      ctx.font = '700 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (let y = 0; y < state.map.height; y++) {
        for (let x = 0; x < state.map.width; x++) {
          const tile = state.map.tiles[y][x];
          const c = tileToScreen(x, y, tile.height);
          ctx.fillStyle = 'rgba(24, 28, 36, 0.62)';
          ctx.fillText(`${x},${y} h${tile.height}`, c.x, c.y + hh * 0.46);
        }
      }
      ctx.restore();
    }
  }

  function drawOverwatchTiles(map, tiles, time, isAlly, isPreview = false) {
    const hw = layout.tileW * 0.5;
    const hh = layout.tileH * 0.5;
    const pulse = 0.5 + 0.5 * Math.sin(time * 4.2);

    ctx.save();
    for (const pt of tiles) {
      const tile = getTile(map, pt.x, pt.y);
      if (!tile) continue;
      const c = tileToScreen(pt.x, pt.y, tile.height);
      traceDiamond(c.x, c.y, hw * 0.86, hh * 0.86);
      ctx.fillStyle = isAlly
        ? `rgba(218, 172, 54, ${isPreview ? 0.28 : 0.16 + pulse * 0.08})`
        : `rgba(210, 56, 68, ${0.18 + pulse * 0.08})`;
      ctx.fill();
      ctx.strokeStyle = isAlly
        ? `rgba(238, 196, 78, ${isPreview ? 0.92 : 0.72})`
        : 'rgba(230, 82, 92, 0.78)';
      ctx.lineWidth = isPreview ? 2 : 1.4;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }

  function drawCoverBadgesAtTile(map, tx, ty, cx, cy) {
    const cover = getCoverAtTile(map, tx, ty);
    const hw = layout.tileW * 0.5;
    const hh = layout.tileH * 0.5;
    const dirOffsets = {
      N: { x: hw * 0.38, y: -hh * 0.38 },
      E: { x: hw * 0.38, y: hh * 0.38 },
      S: { x: -hw * 0.38, y: hh * 0.38 },
      W: { x: -hw * 0.38, y: -hh * 0.38 },
    };
    for (const [dir, level] of Object.entries(cover)) {
      if (level === COVER.NONE) continue;
      const off = dirOffsets[dir];
      drawShieldIcon(cx + off.x, cy + off.y - 6, 7.5, level === COVER.FULL);
    }
  }

  function drawShieldIcon(x, y, size, isFull) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x, y - size);
    ctx.lineTo(x + size * 0.85, y - size * 0.55);
    ctx.lineTo(x + size * 0.72, y + size * 0.35);
    ctx.lineTo(x, y + size);
    ctx.lineTo(x - size * 0.72, y + size * 0.35);
    ctx.lineTo(x - size * 0.85, y - size * 0.55);
    ctx.closePath();
    ctx.fillStyle = '#18212e';
    ctx.fill();
    ctx.strokeStyle = isFull ? '#f6d170' : '#7bd4f8';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Inner fill: solid for Full Cover, half-vertical for Half Cover
    ctx.save();
    ctx.clip();
    ctx.fillStyle = isFull ? '#e6b84c' : '#49b4e0';
    if (isFull) {
      ctx.fillRect(x - size, y - size, size * 2, size * 2);
    } else {
      ctx.fillRect(x - size, y - size, size, size * 2);
    }
    ctx.restore();
    ctx.restore();
  }

  function drawUnit(state, unit, time) {
    const tile = getTile(state.map, Math.round(unit.renderX), Math.round(unit.renderY));
    const elev = tile ? tile.height : 1;
    const pos = tileToScreen(unit.renderX, unit.renderY, elev);
    const scale = (layout.tileW / 84) * (unit.isBoss ? 1.16 : 1.0);
    const cx = pos.x;
    const cy = pos.y;
    const isAlly = unit.team === TEAM.ALLY;
    const isActive = state.activeUnitId === unit.id && state.phase !== PHASE.VICTORY && state.phase !== PHASE.DEFEAT;
    const isHoveredTarget = state.hoverForecast?.target?.id === unit.id;

    // Active turn pulsing brass ring
    if (isActive) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 5.2);
      ctx.save();
      ctx.strokeStyle = isAlly ? '#f4cd68' : '#e44b57';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1, (22 + pulse * 4) * scale, (11 + pulse * 2) * scale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = isAlly ? 'rgba(244, 205, 104, 0.2)' : 'rgba(228, 75, 87, 0.2)';
      ctx.fill();
      ctx.restore();
    }

    // Targeted enemy reticle
    if (isHoveredTarget) {
      const pulse = 0.5 + 0.5 * Math.sin(time * 8);
      ctx.save();
      ctx.strokeStyle = '#ff543c';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(cx, cy + 1, (24 + pulse * 3) * scale, (12 + pulse * 1.5) * scale, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Grounded drop shadow
    ctx.save();
    ctx.fillStyle = 'rgba(24, 20, 16, 0.42)';
    ctx.beginPath();
    ctx.ellipse(cx + 2 * scale, cy + 3 * scale, 15 * scale, 7.5 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    // Facing chevron on base ring
    const f = unit.facing || { dx: isAlly ? 1 : -1, dy: 0 };
    const fIsoX = (f.dx - f.dy) * 14 * scale;
    const fIsoY = (f.dx + f.dy) * 7 * scale;
    ctx.fillStyle = isAlly ? '#f2cc6c' : '#e04e5a';
    ctx.beginPath();
    ctx.arc(cx + fIsoX, cy + fIsoY + 1, 2.8 * scale, 0, Math.PI * 2);
    ctx.fill();

    // Subtle idle breathing bob
    const bob = Math.sin(time * 2.8 + unit.x * 1.7 + unit.y) * 1.2 * scale;
    const ux = cx;
    const uy = cy - 2 * scale + bob;

    // Color palettes
    const primary = isAlly ? '#25589e' : '#2a2f3b';
    const primaryHi = isAlly ? '#3b79cc' : '#454c5d';
    const accent = isAlly ? '#e6ba58' : '#c93341';
    const accentHi = isAlly ? '#fae09b' : '#f05a68';
    const outline = '#141922';

    // Draw class-specific vector silhouette
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    drawUnitSilhouette(ctx, unit.classId, ux, uy, scale, {
      primary,
      primaryHi,
      accent,
      accentHi,
      outline,
      time,
      flip: (f.dx - f.dy) < 0 ? -1 : 1,
    });

    // Hit flash overlay
    if (unit.hitFlash > 0.05) {
      ctx.fillStyle = `rgba(255, 245, 225, ${unit.hitFlash * 0.65})`;
      ctx.beginPath();
      ctx.ellipse(ux, uy - 22 * scale, 14 * scale, 22 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Per-unit floating micro-HUD (HP bar, AP pips, Cover shield, Status badges)
    drawUnitOverheadHud(state, unit, cx, cy - 49 * scale, scale);
  }

  function drawUnitSilhouette(ctx, classId, x, y, s, pal) {
    const { primary, primaryHi, accent, accentHi, outline, flip } = pal;

    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const torsoGrad = ctx.createLinearGradient(-11 * s, -32 * s, 11 * s, -10 * s);
    torsoGrad.addColorStop(0, primaryHi);
    torsoGrad.addColorStop(0.55, primary);
    torsoGrad.addColorStop(1, '#161b26');

    const brassGrad = ctx.createLinearGradient(-8 * s, -44 * s, 8 * s, -20 * s);
    brassGrad.addColorStop(0, accentHi);
    brassGrad.addColorStop(0.65, accent);
    brassGrad.addColorStop(1, '#7a561e');

    // Legs / greaves with metallic highlight
    ctx.fillStyle = '#232730';
    ctx.strokeStyle = outline;
    ctx.lineWidth = 1.45 * s;
    ctx.beginPath();
    ctx.roundRect(-7 * s, -12 * s, 5.5 * s, 12 * s, 2 * s);
    ctx.roundRect(1.5 * s, -12 * s, 5.5 * s, 12 * s, 2 * s);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 240, 200, 0.16)';
    ctx.fillRect(-5.8 * s, -10.5 * s, 1.8 * s, 8.5 * s);
    ctx.fillRect(2.7 * s, -10.5 * s, 1.8 * s, 8.5 * s);

    if (classId === UNIT_CLASS.BULWARK) {
      // Flowing back cape separating silhouette from background
      ctx.fillStyle = '#1b3e72';
      ctx.beginPath();
      ctx.moveTo(-7 * s, -29 * s);
      ctx.lineTo(11 * s, -27 * s);
      ctx.lineTo(13 * s, -7 * s);
      ctx.lineTo(-4 * s, -9 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Upright brass halberd behind right shoulder
      ctx.strokeStyle = '#6f5130';
      ctx.lineWidth = 2.8 * s;
      ctx.beginPath();
      ctx.moveTo(10.5 * s, -2 * s);
      ctx.lineTo(11.5 * s, -49 * s);
      ctx.stroke();
      // Halberd axe blade + spike with bright steel edge
      ctx.fillStyle = brassGrad;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.3 * s;
      ctx.beginPath();
      ctx.moveTo(11.5 * s, -50 * s);
      ctx.lineTo(14.5 * s, -42.5 * s);
      ctx.lineTo(20 * s, -39.5 * s);
      ctx.quadraticCurveTo(18 * s, -31.5 * s, 11.5 * s, -32 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#fff5d1';
      ctx.lineWidth = 1 * s;
      ctx.beginPath();
      ctx.moveTo(18.5 * s, -39 * s);
      ctx.quadraticCurveTo(17 * s, -34 * s, 13 * s, -33.2 * s);
      ctx.stroke();

      // Armored torso & brass shoulder pauldron
      ctx.fillStyle = torsoGrad;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.roundRect(-10 * s, -31 * s, 20 * s, 21 * s, 4 * s);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = brassGrad;
      ctx.beginPath();
      ctx.arc(8.5 * s, -27.5 * s, 4.4 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Plumed brass helm with visor slit
      ctx.fillStyle = brassGrad;
      ctx.beginPath();
      ctx.arc(0, -35.5 * s, 6.9 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#18202c';
      ctx.fillRect(1 * s, -36.5 * s, 5 * s, 1.8 * s);
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.moveTo(-2 * s, -41.5 * s);
      ctx.quadraticCurveTo(-12 * s, -47 * s, -12 * s, -36 * s);
      ctx.lineTo(-4.5 * s, -37.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tall Cobalt & Brass Kite Shield in front with deep drop separation
      ctx.fillStyle = 'rgba(12, 16, 24, 0.35)';
      ctx.beginPath();
      ctx.moveTo(-11 * s, -28 * s);
      ctx.lineTo(6 * s, -28 * s);
      ctx.lineTo(5 * s, -11 * s);
      ctx.lineTo(-2.5 * s, -2 * s);
      ctx.lineTo(-10 * s, -11 * s);
      ctx.closePath();
      ctx.fill();

      const shieldGrad = ctx.createLinearGradient(-13 * s, -29 * s, 4 * s, -6 * s);
      shieldGrad.addColorStop(0, '#4c8ee2');
      shieldGrad.addColorStop(0.55, primary);
      shieldGrad.addColorStop(1, '#1a3c6e');
      ctx.fillStyle = shieldGrad;
      ctx.beginPath();
      ctx.moveTo(-13.5 * s, -29.5 * s);
      ctx.lineTo(4.5 * s, -29.5 * s);
      ctx.lineTo(3.5 * s, -12 * s);
      ctx.lineTo(-4.5 * s, -2.5 * s);
      ctx.lineTo(-12.5 * s, -12 * s);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 2.4 * s;
      ctx.stroke();
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.15 * s;
      ctx.stroke();
      // Brass boss emblem + highlight
      ctx.fillStyle = accentHi;
      ctx.beginPath();
      ctx.moveTo(-4.5 * s, -24 * s);
      ctx.lineTo(-0.8 * s, -17 * s);
      ctx.lineTo(-4.5 * s, -10.5 * s);
      ctx.lineTo(-8.2 * s, -17 * s);
      ctx.closePath();
      ctx.fill();
    } else if (classId === UNIT_CLASS.ARBALEST) {
      // Flowing hooded marksman cloak with layered sunlit fold
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.moveTo(-12 * s, -5.5 * s);
      ctx.lineTo(-9.5 * s, -31 * s);
      ctx.lineTo(8 * s, -31 * s);
      ctx.lineTo(10.5 * s, -7 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Cloak sunlit edge & brass hem trim
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5 * s;
      ctx.beginPath();
      ctx.moveTo(-11 * s, -7 * s);
      ctx.lineTo(9.5 * s, -8 * s);
      ctx.stroke();

      // Brass shoulder mantle
      ctx.fillStyle = brassGrad;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.3 * s;
      ctx.beginPath();
      ctx.ellipse(0, -29.5 * s, 10.5 * s, 4.2 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Hooded head with crisp shadow
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.moveTo(-7.5 * s, -33 * s);
      ctx.quadraticCurveTo(-0.5 * s, -46 * s, 7.5 * s, -33 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#efd6b0';
      ctx.beginPath();
      ctx.arc(1.8 * s, -34.2 * s, 3.6 * s, 0, Math.PI * 2);
      ctx.fill();

      // Wide Brass Crossbow held forward with dark backing outline for contrast
      ctx.strokeStyle = outline;
      ctx.lineWidth = 4.6 * s;
      ctx.beginPath();
      ctx.moveTo(11.5 * s, -33 * s);
      ctx.quadraticCurveTo(18 * s, -22 * s, 11.5 * s, -11 * s);
      ctx.stroke();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 2.6 * s;
      ctx.beginPath();
      ctx.moveTo(11.5 * s, -33 * s);
      ctx.quadraticCurveTo(18 * s, -22 * s, 11.5 * s, -11 * s);
      ctx.stroke();
      // Crossbow stock & gleaming brass bolt tip
      ctx.strokeStyle = '#6f4e2a';
      ctx.lineWidth = 3.2 * s;
      ctx.beginPath();
      ctx.moveTo(-2 * s, -22 * s);
      ctx.lineTo(19 * s, -22 * s);
      ctx.stroke();
      ctx.fillStyle = '#fff5d4';
      ctx.beginPath();
      ctx.moveTo(22.5 * s, -22 * s);
      ctx.lineTo(17.5 * s, -24.5 * s);
      ctx.lineTo(17.5 * s, -19.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#f8f2dc';
      ctx.lineWidth = 1.35 * s;
      ctx.beginPath();
      ctx.moveTo(11.5 * s, -31.5 * s);
      ctx.lineTo(4 * s, -22 * s);
      ctx.lineTo(11.5 * s, -12.5 * s);
      ctx.stroke();
    } else if (classId === UNIT_CLASS.ALCHEMIST) {
      // Draped robe with two-tone shading & brass hem
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.moveTo(-12.5 * s, -4 * s);
      ctx.lineTo(-8.5 * s, -30 * s);
      ctx.lineTo(8.5 * s, -30 * s);
      ctx.lineTo(11.5 * s, -4 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.5 * s;
      ctx.beginPath();
      ctx.moveTo(-11.5 * s, -5.5 * s);
      ctx.lineTo(10.5 * s, -5.5 * s);
      ctx.stroke();

      // Brass bandolier sash + vial studs
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 2.8 * s;
      ctx.beginPath();
      ctx.moveTo(-7.2 * s, -28 * s);
      ctx.lineTo(7.2 * s, -11 * s);
      ctx.stroke();
      ctx.fillStyle = '#ff9838';
      ctx.beginPath();
      ctx.arc(-2 * s, -22 * s, 1.8 * s, 0, Math.PI * 2);
      ctx.arc(2 * s, -17 * s, 1.8 * s, 0, Math.PI * 2);
      ctx.fill();

      // Pointed brass-rimmed alembic hood
      ctx.fillStyle = primaryHi;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.moveTo(-9.5 * s, -30 * s);
      ctx.lineTo(-2 * s, -48 * s);
      ctx.lineTo(9.5 * s, -30 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 2.2 * s;
      ctx.beginPath();
      ctx.moveTo(-8.5 * s, -31 * s);
      ctx.lineTo(8.5 * s, -31 * s);
      ctx.stroke();

      // Glowing amber/vermilion flask held forward
      ctx.fillStyle = 'rgba(255, 168, 52, 0.42)';
      ctx.beginPath();
      ctx.arc(13.5 * s, -21 * s, 9.5 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f26a22';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.35 * s;
      ctx.beginPath();
      ctx.arc(13.5 * s, -21 * s, 5.4 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff0a6';
      ctx.beginPath();
      ctx.arc(12.2 * s, -22.2 * s, 2.3 * s, 0, Math.PI * 2);
      ctx.fill();
    } else if (classId === UNIT_CLASS.LANCER) {
      // Fluttering golden-brass scarf
      ctx.fillStyle = brassGrad;
      ctx.beginPath();
      ctx.moveTo(-6 * s, -28 * s);
      ctx.quadraticCurveTo(-19 * s, -24.5 * s, -21 * s, -14.5 * s);
      ctx.lineTo(-12 * s, -18 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Agile cuirass with brass waist belt
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.roundRect(-8 * s, -30 * s, 16 * s, 19 * s, 4 * s);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accentHi;
      ctx.fillRect(-7.5 * s, -15 * s, 15 * s, 2.4 * s);

      // Winged brass helm crest
      ctx.fillStyle = brassGrad;
      ctx.beginPath();
      ctx.arc(0, -35 * s, 6.4 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fff0bc';
      ctx.beginPath();
      ctx.moveTo(-3 * s, -38 * s);
      ctx.lineTo(-15 * s, -49 * s);
      ctx.lineTo(-7.5 * s, -34 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Long diagonal spear with cobalt-gold pennant
      ctx.strokeStyle = '#6f4e2a';
      ctx.lineWidth = 2.8 * s;
      ctx.beginPath();
      ctx.moveTo(-14.5 * s, -8 * s);
      ctx.lineTo(22.5 * s, -44.5 * s);
      ctx.stroke();
      // Gleaming spearhead
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.2 * s;
      ctx.beginPath();
      ctx.moveTo(27 * s, -49 * s);
      ctx.lineTo(18 * s, -44.5 * s);
      ctx.lineTo(22.5 * s, -40 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Pennant banner with brass stripe
      ctx.fillStyle = '#327fe0';
      ctx.beginPath();
      ctx.moveTo(15 * s, -37 * s);
      ctx.lineTo(19.5 * s, -41.5 * s);
      ctx.lineTo(26 * s, -32.5 * s);
      ctx.lineTo(16 * s, -31.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.moveTo(16.5 * s, -35.5 * s);
      ctx.lineTo(22.5 * s, -34 * s);
      ctx.stroke();
    } else if (classId === UNIT_CLASS.IRONCLAD) {
      // Heavy legion torso
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.roundRect(-10 * s, -31 * s, 20 * s, 21 * s, 3 * s);
      ctx.fill();
      ctx.stroke();

      // Horned obsidian helm
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.arc(0, -35.5 * s, 6.9 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      // Glowing crimson visor
      ctx.fillStyle = '#ff5c6a';
      ctx.fillRect(0.5 * s, -36.5 * s, 4.5 * s, 1.8 * s);
      // Horns
      ctx.fillStyle = '#e0d4be';
      ctx.beginPath();
      ctx.moveTo(-5 * s, -38 * s);
      ctx.lineTo(-12.5 * s, -47 * s);
      ctx.lineTo(-2 * s, -41 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(5 * s, -38 * s);
      ctx.lineTo(12.5 * s, -47 * s);
      ctx.lineTo(2 * s, -41 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Flanged iron mace on right
      ctx.strokeStyle = '#5c6373';
      ctx.lineWidth = 2.8 * s;
      ctx.beginPath();
      ctx.moveTo(9 * s, -16 * s);
      ctx.lineTo(16.5 * s, -33.5 * s);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.3 * s;
      ctx.beginPath();
      ctx.arc(17.5 * s, -35.5 * s, 4.8 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Heavy iron tower shield with crimson stripe & steel bevel
      const tGrad = ctx.createLinearGradient(-14 * s, -29 * s, 2 * s, -5 * s);
      tGrad.addColorStop(0, '#4a5264');
      tGrad.addColorStop(0.6, '#2f3542');
      tGrad.addColorStop(1, '#1b1f28');
      ctx.fillStyle = tGrad;
      ctx.beginPath();
      ctx.roundRect(-14.5 * s, -29.5 * s, 16.5 * s, 24.5 * s, 2 * s);
      ctx.fill();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 2.1 * s;
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillRect(-8.2 * s, -27.2 * s, 4.2 * s, 20 * s);
    } else if (classId === UNIT_CLASS.SIEGE_BOW) {
      // Lean obsidian archer tunic + crimson shoulder trim
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.roundRect(-8.5 * s, -30 * s, 17 * s, 20 * s, 3 * s);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillRect(-8 * s, -29 * s, 16 * s, 3.2 * s);

      // Crimson-plumed iron helm
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.arc(0, -34.5 * s, 6.2 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accentHi;
      ctx.beginPath();
      ctx.moveTo(-2 * s, -40.5 * s);
      ctx.quadraticCurveTo(-12.5 * s, -46.5 * s, -12.5 * s, -34 * s);
      ctx.lineTo(-4 * s, -36 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Tall recurve obsidian warbow with crimson limb highlight
      ctx.strokeStyle = '#181c26';
      ctx.lineWidth = 3.4 * s;
      ctx.beginPath();
      ctx.moveTo(8.5 * s, -42 * s);
      ctx.bezierCurveTo(20 * s, -34 * s, 20 * s, -12 * s, 8.5 * s, -5.5 * s);
      ctx.stroke();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 1.4 * s;
      ctx.beginPath();
      ctx.moveTo(8.5 * s, -40.5 * s);
      ctx.lineTo(4 * s, -23 * s);
      ctx.lineTo(8.5 * s, -7 * s);
      ctx.stroke();
      // Gleaming arrow
      ctx.strokeStyle = '#ffe0a8';
      ctx.lineWidth = 2 * s;
      ctx.beginPath();
      ctx.moveTo(3 * s, -23 * s);
      ctx.lineTo(20 * s, -23 * s);
      ctx.stroke();
    } else if (classId === UNIT_CLASS.HEXBINDER) {
      // Tall jagged obsidian robe & cowl
      ctx.fillStyle = torsoGrad;
      ctx.beginPath();
      ctx.moveTo(-12.5 * s, -3 * s);
      ctx.lineTo(-9 * s, -31 * s);
      ctx.lineTo(8 * s, -31 * s);
      ctx.lineTo(11.5 * s, -3 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Crimson rune stole with gold rune pips
      ctx.fillStyle = accent;
      ctx.fillRect(-3.2 * s, -29 * s, 6.4 * s, 21.5 * s);
      ctx.fillStyle = '#ffcf70';
      ctx.fillRect(-1 * s, -24 * s, 2 * s, 2.5 * s);
      ctx.fillRect(-1 * s, -18 * s, 2 * s, 2.5 * s);

      // Jagged horned cowl
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.moveTo(-9.5 * s, -30 * s);
      ctx.lineTo(-3 * s, -49 * s);
      ctx.lineTo(3 * s, -42.5 * s);
      ctx.lineTo(9.5 * s, -30 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      // Glowing ember eyes
      ctx.fillStyle = '#ffab52';
      ctx.fillRect(-1 * s, -35 * s, 2.2 * s, 2.2 * s);
      ctx.fillRect(3 * s, -35 * s, 2.2 * s, 2.2 * s);

      // Glowing cinder staff
      ctx.strokeStyle = '#1c1f28';
      ctx.lineWidth = 2.8 * s;
      ctx.beginPath();
      ctx.moveTo(12 * s, -2 * s);
      ctx.lineTo(13.5 * s, -44.5 * s);
      ctx.stroke();
      ctx.fillStyle = 'rgba(244, 92, 36, 0.48)';
      ctx.beginPath();
      ctx.arc(13.5 * s, -45.5 * s, 8.8 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ff7236';
      ctx.beginPath();
      ctx.arc(13.5 * s, -45.5 * s, 4.5 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff0a2';
      ctx.beginPath();
      ctx.arc(13.5 * s, -45.5 * s, 2.2 * s, 0, Math.PI * 2);
      ctx.fill();
    } else if (classId === UNIT_CLASS.DREAD_CAPTAIN) {
      // Sweeping crimson warlord mantle behind with gold hem
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.moveTo(-15.5 * s, -3.5 * s);
      ctx.lineTo(-13.5 * s, -33.5 * s);
      ctx.lineTo(12.5 * s, -33.5 * s);
      ctx.lineTo(16 * s, -4.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.strokeStyle = '#f4cb66';
      ctx.lineWidth = 1.6 * s;
      ctx.beginPath();
      ctx.moveTo(-14.5 * s, -5 * s);
      ctx.lineTo(15 * s, -5.8 * s);
      ctx.stroke();

      // Broad obsidian plate cuirass + spiked pauldrons
      ctx.fillStyle = torsoGrad;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 1.45 * s;
      ctx.beginPath();
      ctx.roundRect(-11.5 * s, -33.5 * s, 23 * s, 22.5 * s, 4 * s);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#f2c45a';
      ctx.fillRect(-10.5 * s, -15 * s, 21 * s, 2.6 * s);

      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.arc(-11.5 * s, -29.5 * s, 5.8 * s, 0, Math.PI * 2);
      ctx.arc(11.5 * s, -29.5 * s, 5.8 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Crowned warlord helm + crimson visor
      ctx.fillStyle = primaryHi;
      ctx.beginPath();
      ctx.arc(0, -37.5 * s, 7.4 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#ff5464';
      ctx.fillRect(-3.5 * s, -38.5 * s, 7.5 * s, 2.1 * s);
      // Spiked gold-brass crown
      ctx.fillStyle = '#f8d06b';
      ctx.beginPath();
      ctx.moveTo(-7.5 * s, -41.5 * s);
      ctx.lineTo(-9.5 * s, -51.5 * s);
      ctx.lineTo(-3 * s, -44.5 * s);
      ctx.lineTo(0, -53.5 * s);
      ctx.lineTo(3 * s, -44.5 * s);
      ctx.lineTo(9.5 * s, -51.5 * s);
      ctx.lineTo(7.5 * s, -41.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Massive crimson-edged obsidian greatsword
      ctx.fillStyle = '#333a4a';
      ctx.beginPath();
      ctx.moveTo(11.5 * s, -15 * s);
      ctx.lineTo(18 * s, -19.5 * s);
      ctx.lineTo(25.5 * s, -50 * s);
      ctx.lineTo(20 * s, -46.5 * s);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = accentHi;
      ctx.lineWidth = 1.8 * s;
      ctx.stroke();
      // Brass crossguard
      ctx.strokeStyle = '#f8d06b';
      ctx.lineWidth = 3.2 * s;
      ctx.beginPath();
      ctx.moveTo(8 * s, -18.5 * s);
      ctx.lineTo(20 * s, -14 * s);
      ctx.stroke();
    }

    ctx.restore();
  }

  function drawUnitOverheadHud(state, unit, cx, topY, scale) {
    const isAlly = unit.team === TEAM.ALLY;
    const barW = (unit.isBoss ? 52 : 38) * scale;
    const barH = 6.2 * scale;
    const bx = cx - barW * 0.5;
    const by = topY - 4 * scale;

    ctx.save();
    // Dark slate backing pill
    drawRoundedRect(ctx, bx - 2, by - 2, barW + 4, barH + 4, 3);
    ctx.fillStyle = 'rgba(18, 22, 30, 0.88)';
    ctx.fill();
    ctx.strokeStyle = isAlly ? 'rgba(232, 192, 98, 0.7)' : 'rgba(220, 74, 86, 0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // HP fill
    const ratio = Math.max(0, Math.min(1, unit.hp / unit.maxHp));
    ctx.fillStyle = isAlly ? '#3ea8e8' : unit.isBoss ? '#e54353' : '#d64752';
    ctx.fillRect(bx, by, barW * ratio, barH);

    // Subtle HP pip dividers
    const pips = Math.max(3, Math.round(unit.maxHp / 8));
    ctx.strokeStyle = 'rgba(14, 18, 26, 0.5)';
    ctx.lineWidth = 0.8;
    for (let i = 1; i < pips; i++) {
      const px = bx + (barW * i) / pips;
      ctx.beginPath();
      ctx.moveTo(px, by);
      ctx.lineTo(px, by + barH);
      ctx.stroke();
    }

    // Cover shield badge on left of HP bar
    const cover = getBestCoverSummary(state.map, unit.x, unit.y);
    if (cover !== COVER.NONE) {
      drawShieldIcon(bx - 9 * scale, by + barH * 0.5, 6.2 * scale, cover === COVER.FULL);
    }

    // Active ally AP diamonds on right of HP bar
    if (isAlly && state.activeUnitId === unit.id && state.phase === PHASE.PLAYER_TURN) {
      for (let i = 0; i < unit.maxAp; i++) {
        const dx = bx + barW + (7 + i * 8) * scale;
        const dy = by + barH * 0.5;
        const r = 3.2 * scale;
        ctx.beginPath();
        ctx.moveTo(dx, dy - r);
        ctx.lineTo(dx + r, dy);
        ctx.lineTo(dx, dy + r);
        ctx.lineTo(dx - r, dy);
        ctx.closePath();
        ctx.fillStyle = i < unit.ap ? '#f6d16d' : 'rgba(42, 48, 60, 0.85)';
        ctx.fill();
        ctx.strokeStyle = '#141922';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    // Compact status pills above HP bar
    const activeStatuses = Object.keys(unit.statuses).filter((k) => unit.statuses[k] > 0);
    if (activeStatuses.length > 0) {
      const statusMeta = {
        [STATUS.BURNING]: { label: 'BRN', bg: '#c9431d', fg: '#fff3d4' },
        [STATUS.ROOTED]: { label: 'PIN', bg: '#73589c', fg: '#f4ecff' },
        [STATUS.EXPOSED]: { label: 'EXP', bg: '#b8681f', fg: '#fff6de' },
        [STATUS.GUARDING]: { label: 'GRD', bg: '#27659e', fg: '#e8f5ff' },
        [STATUS.WARDED]: { label: 'WRD', bg: '#4e3b72', fg: '#efe4ff' },
        [STATUS.OVERWATCH]: { label: 'OW', bg: '#a87d22', fg: '#fff8dc' },
        [STATUS.VAULT_POISE]: { label: 'CRI+', bg: '#217c6e', fg: '#e5fff9' },
      };
      const pillW = 24 * scale;
      const gap = 3 * scale;
      const totalW = activeStatuses.length * pillW + (activeStatuses.length - 1) * gap;
      let sx = cx - totalW * 0.5;
      const sy = by - 14 * scale;
      ctx.font = `700 ${Math.max(8, Math.round(8.5 * scale))}px system-ui, -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const st of activeStatuses) {
        const m = statusMeta[st] || { label: st.slice(0, 3).toUpperCase(), bg: '#384152', fg: '#fff' };
        drawRoundedRect(ctx, sx, sy, pillW, 11 * scale, 3);
        ctx.fillStyle = m.bg;
        ctx.fill();
        ctx.strokeStyle = 'rgba(18, 22, 30, 0.85)';
        ctx.lineWidth = 0.9;
        ctx.stroke();
        ctx.fillStyle = m.fg;
        ctx.fillText(m.label, sx + pillW * 0.5, sy + 5.7 * scale);
        sx += pillW + gap;
      }
    }
    ctx.restore();
  }

  function drawAimAndKnockback(state, time) {
    const fc = state.hoverForecast;
    if (!fc) return;
    const srcTile = getTile(state.map, fc.attacker.x, fc.attacker.y);
    const dstTile = getTile(state.map, fc.targetX, fc.targetY);
    if (!srcTile || !dstTile) return;

    const p0 = tileToScreen(fc.attacker.x, fc.attacker.y, srcTile.height);
    const p1 = tileToScreen(fc.targetX, fc.targetY, dstTile.height);
    const startX = p0.x;
    const startY = p0.y - 26;
    const endX = p1.x;
    const endY = p1.y - 22;
    const midX = (startX + endX) * 0.5;
    const arcLift = Math.min(95, 34 + Math.hypot(endX - startX, endY - startY) * 0.22);
    const midY = Math.min(startY, endY) - arcLift;

    ctx.save();
    // Outer glow arc
    const isFire = fc.ability.style === 'fire' || fc.ignitesTiles?.length > 0;
    const arcColor = isFire ? '#ff9938' : fc.ability.style === 'melee' ? '#f6d068' : '#ff6c4c';

    ctx.strokeStyle = 'rgba(20, 22, 30, 0.52)';
    ctx.lineWidth = 5.2;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(midX, midY, endX, endY);
    ctx.stroke();

    ctx.strokeStyle = arcColor;
    ctx.lineWidth = 2.6;
    ctx.setLineDash([8, 6]);
    ctx.lineDashOffset = -time * 38;
    ctx.beginPath();
    ctx.moveTo(startX, startY);
    ctx.quadraticCurveTo(midX, midY, endX, endY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Target reticle burst
    ctx.fillStyle = arcColor;
    ctx.beginPath();
    ctx.arc(endX, endY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Directional Knockback preview arrow + cliff/wall combo pill
    if (fc.knockback && fc.target) {
      const kb = fc.knockback;
      const kbDestTile = getTile(state.map, kb.destX, kb.destY);
      const fromPt = tileToScreen(fc.target.x, fc.target.y, dstTile.height);
      const toPt = kb.blocked
        ? {
            x: fromPt.x + (kb.dx - kb.dy) * layout.tileW * 0.34,
            y: fromPt.y + (kb.dx + kb.dy) * layout.tileH * 0.34,
          }
        : tileToScreen(kb.destX, kb.destY, kbDestTile ? kbDestTile.height : dstTile.height);

      ctx.strokeStyle = '#181c26';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromPt.y - 6);
      ctx.lineTo(toPt.x, toPt.y - 6);
      ctx.stroke();

      ctx.strokeStyle = kb.bonusDmg > 0 ? '#ffb536' : '#f2df9b';
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(fromPt.x, fromPt.y - 6);
      ctx.lineTo(toPt.x, toPt.y - 6);
      ctx.stroke();

      // Arrowhead
      const ang = Math.atan2(toPt.y - fromPt.y, toPt.x - fromPt.x);
      ctx.fillStyle = kb.bonusDmg > 0 ? '#ffb536' : '#f2df9b';
      ctx.beginPath();
      ctx.moveTo(toPt.x, toPt.y - 6);
      ctx.lineTo(toPt.x - Math.cos(ang - 0.5) * 11, toPt.y - 6 - Math.sin(ang - 0.5) * 11);
      ctx.lineTo(toPt.x - Math.cos(ang + 0.5) * 11, toPt.y - 6 - Math.sin(ang + 0.5) * 11);
      ctx.closePath();
      ctx.fill();

      // Knockback destination badge
      if (kb.bonusDmg > 0) {
        const badgeText = kb.cliffFall
          ? `+${kb.bonusDmg} CLIFF!`
          : kb.wallSlam
            ? `+${kb.bonusDmg} WALL!`
            : `+${kb.bonusDmg} FIRE!`;
        drawFloatingPill(toPt.x, toPt.y - 26, badgeText, 'combo', 1);
      }
    }
    ctx.restore();
  }

  function drawProjectiles(state) {
    for (const p of state.projectiles) {
      const srcTile = getTile(state.map, p.fromX, p.fromY);
      const dstTile = getTile(state.map, p.toX, p.toY);
      const a = tileToScreen(p.fromX, p.fromY, srcTile ? srcTile.height : 1);
      const b = tileToScreen(p.toX, p.toY, dstTile ? dstTile.height : 1);
      const t = Math.max(0, Math.min(1, p.progress));
      const lift = Math.sin(t * Math.PI) * (p.style === 'melee' ? 14 : 48);
      const px = a.x + (b.x - a.x) * t;
      const py = a.y - 22 + (b.y - a.y) * t - lift;

      ctx.save();
      if (p.style === 'fire') {
        ctx.fillStyle = 'rgba(255, 130, 32, 0.45)';
        ctx.beginPath();
        ctx.arc(px, py, 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffe278';
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.style === 'oil') {
        ctx.fillStyle = '#242938';
        ctx.strokeStyle = '#e5b857';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(px, py, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      } else if (p.style === 'melee') {
        // Sweeping brass slash arc near target
        const r = 22;
        ctx.strokeStyle = '#ffdf88';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(b.x, b.y - 22, r, -Math.PI * 0.7 + t * 1.4, -Math.PI * 0.1 + t * 1.4);
        ctx.stroke();
      } else {
        // Crossbow bolt / warbow arrow
        const ang = Math.atan2(b.y - a.y, b.x - a.x);
        ctx.strokeStyle = '#fae09a';
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(px - Math.cos(ang) * 10, py - Math.sin(ang) * 10);
        ctx.lineTo(px + Math.cos(ang) * 8, py + Math.sin(ang) * 8);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  function drawParticles(state) {
    for (const p of state.particles) {
      const tile = getTile(state.map, Math.round(p.x), Math.round(p.y));
      const elev = tile ? tile.height : 1;
      const pos = tileToScreen(p.x, p.y, elev + p.z);
      const alpha = Math.max(0, 1 - p.age / p.ttl);
      ctx.save();
      ctx.fillStyle = p.kind === 'spark'
        ? `rgba(255, 232, 128, ${alpha})`
        : `rgba(238, 98, 34, ${alpha * 0.85})`;
      const r = p.kind === 'spark' ? 2.4 : 3.8 * alpha + 1;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y - 8, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  function drawFloatingPill(x, y, text, kind, alpha = 1) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.font = '800 12px system-ui, -apple-system, Segoe UI, sans-serif';
    const textW = ctx.measureText(text).width;
    const padX = 10;
    const w = textW + padX * 2;
    const h = 23;
    const rx = Math.max(14, Math.min(viewW - w - 14, x - w * 0.5));
    const ry = Math.max(66, Math.min(viewH - 122, y - h * 0.5));

    const themes = {
      combo: { border: '#ff9b34', accent: '#ff7b24', text: '#ffe18c' },
      crit: { border: '#f5cb5c', accent: '#f5cb5c', text: '#fff2b2' },
      miss: { border: '#7aa7d6', accent: '#6292c4', text: '#d8ecff' },
      heal: { border: '#46c78c', accent: '#36b57a', text: '#c4ffe1' },
      buff: { border: '#55b8e8', accent: '#3fa2d6', text: '#d8f4ff' },
      hit: { border: '#e56852', accent: '#d9533f', text: '#fff0ea' },
    };
    const th = themes[kind] || themes.hit;

    // Drop shadow
    ctx.fillStyle = 'rgba(10, 13, 20, 0.38)';
    drawRoundedRect(ctx, rx + 1, ry + 2, w, h, 6);
    ctx.fill();

    // Slate pill body
    drawRoundedRect(ctx, rx, ry, w, h, 6);
    ctx.fillStyle = 'rgba(20, 25, 35, 0.94)';
    ctx.fill();
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Crisp left accent bar
    ctx.fillStyle = th.accent;
    drawRoundedRect(ctx, rx + 2.5, ry + 3.5, 3.2, h - 7, 2);
    ctx.fill();

    ctx.fillStyle = th.text;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, rx + w * 0.5 + 2, ry + h * 0.5 + 0.5);
    ctx.restore();
    return { rx, ry, w, h };
  }

  function drawCallouts(state) {
    const scale = layout.tileW / 84;
    const placed = [];
    for (const c of state.callouts) {
      const tile = getTile(state.map, c.x, c.y);
      const pos = tileToScreen(c.x, c.y, tile ? tile.height : 1);
      const progress = c.pinned ? 0.15 : Math.min(1, c.age / c.ttl);
      const floatUp = c.pinned ? 0 : progress * 30;
      const alpha = c.pinned ? 1 : progress > 0.72 ? (1 - progress) / 0.28 : 1;

      const unitHere = state.units.find((u) => u.alive && u.x === c.x && u.y === c.y);
      const hasStatus = Boolean(
        unitHere && Object.keys(unitHere.statuses).some((k) => unitHere.statuses[k] > 0)
      );
      const baseLift = (hasStatus ? 86 : 70) * scale;
      let cy = pos.y - baseLift + (c.offsetY || 0) - floatUp;

      // Nudge vertically if overlapping a previously drawn callout
      for (const prev of placed) {
        if (Math.abs(pos.x - prev.cx) < 165 && Math.abs(cy - prev.cy) < 28) {
          cy = prev.cy - 28;
        }
      }
      placed.push({ cx: pos.x, cy });
      drawFloatingPill(pos.x, cy, c.text, c.kind, alpha);
    }
  }

  function render(state, time = 0) {
    computeLayout(state.map);
    ctx.save();
    ctx.scale(dpr, dpr);

    drawBackdrop(time);

    // 1. Draw all stepped isometric tiles back-to-front
    for (let sum = 0; sum <= state.map.width + state.map.height - 2; sum++) {
      for (let x = 0; x < state.map.width; x++) {
        const y = sum - x;
        if (y < 0 || y >= state.map.height) continue;
        drawTileBlock(state.map.tiles[y][x], time);
      }
    }

    // 2. Translucent tactical overlays directly on tile tops
    drawTacticalOverlays(state, time);

    // 3. Depth-sorted terrain props & living units back-to-front
    const renderItems = [];
    for (let y = 0; y < state.map.height; y++) {
      for (let x = 0; x < state.map.width; x++) {
        const tile = state.map.tiles[y][x];
        if (
          tile.oilBarrel ||
          tile.terrain === TERRAIN.PARAPET ||
          tile.terrain === TERRAIN.PILLAR ||
          tile.terrain === TERRAIN.BRAZIER ||
          tile.terrain === TERRAIN.CYPRESS
        ) {
          renderItems.push({ depth: x + y + 0.05, kind: 'prop', tile });
        }
      }
    }
    for (const u of state.units) {
      if (!u.alive) continue;
      renderItems.push({ depth: u.renderX + u.renderY + 0.25, kind: 'unit', unit: u });
    }
    renderItems.sort((a, b) => a.depth - b.depth);

    for (const item of renderItems) {
      if (item.kind === 'prop') drawTerrainProp(item.tile, time);
      else drawUnit(state, item.unit, time);
    }

    // 4. Particles, projectiles, aiming trajectory + knockback arrow, floating callouts
    drawParticles(state);
    drawProjectiles(state);
    drawAimAndKnockback(state, time);
    drawCallouts(state);

    ctx.restore();
  }

  return {
    resize,
    render,
    screenToTile,
    tileToScreen,
    getLayout: () => ({ ...layout, viewW, viewH }),
  };
}
