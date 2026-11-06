// src/render/board.ts
// The battlefield itself: cached terrain and grid, the enemy line and move/attack highlights, tile labels and the flags.
import type { GameState, Position } from '../types';
import { FARMHOUSE_COVER, HILL_GUN_POWER, WOODS_COVER } from '../types';
import { boardToScreen, displayCell } from '../battlefield-view';
import { coordinate } from '../feedback';
import { drawTerrain, artRevision } from '../art';
import { COLORS, monoFont, roundRect } from '../theme';
import { animTime, type RenderContext } from './context';
import { gridCellScreen } from './layout';
import { flagColOf } from '../game-state';


function drawMovePreviewIcon(ctx: CanvasRenderingContext2D, x: number, y: number, cellSize: number, angle = 0, halt = false): void {
  // Arrow, pointing up unless turned along the move
  const cx = x + cellSize / 2;
  const cy = y + cellSize / 2;
  const s = cellSize * 0.12;
  const pulse = 0.7 + 0.3 * Math.sin(animTime * 3);

  ctx.save();
  ctx.translate(cx, cy); ctx.rotate(angle);
  ctx.globalAlpha = (halt ? 0.85 : 0.5) * pulse;
  ctx.strokeStyle = '#76ff03';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, -s);
  ctx.lineTo(s * 0.7, s * 0.3);
  ctx.moveTo(0, -s);
  ctx.lineTo(-s * 0.7, s * 0.3);
  ctx.moveTo(0, -s);
  ctx.lineTo(0, s);
  ctx.stroke();
  if (halt) {
    // A bar across the tip: the ride ends here, against the enemy line.
    ctx.globalAlpha = 1; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-s, -s * 1.45); ctx.lineTo(s, -s * 1.45);
    ctx.strokeStyle = COLORS.enemyLineOutline; ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = COLORS.enemyLine; ctx.lineWidth = 3; ctx.stroke();
  }
  ctx.restore();
}

/** Each held tile gets bayonet chevrons on its edges facing enemy troops other than guns, pointing into it: you see who holds it. */
function renderEnemyLine(rc: RenderContext, state: GameState, control: Position[], flipped: boolean): void {
  const ctx = rc.ctx, owner = state.currentPlayer;
  const screen = (bx: number, by: number) => boardToScreen(rc, bx, by);
  const chevrons = new Path2D();
  ctx.save();
  for (const pos of control) {
    const { x, y } = displayCell(rc, pos, flipped);
    for (const d of [{ col: 0, row: -1 }, { col: 0, row: 1 }, { col: -1, row: 0 }, { col: 1, row: 0 }]) {
      const holder = state.grid[pos.row + d.row]?.[pos.col + d.col];
      if (!holder?.units.some(u => u.owner !== owner && u.type !== 'artillery')) continue;
      // Toward the enemy on the board, then the inward normal and the edge direction.
      const dx = flipped ? -d.col : d.col, dy = flipped ? d.row : -d.row;
      const ex = x + 0.5 + dx * 0.5, ey = y + 0.5 + dy * 0.5, nx = -dx, ny = -dy, tx = -dy, ty = dx;
      // A soft shade along the edge reads as the enemy's reach.
      const start = screen(ex, ey), end = screen(ex + nx * 0.3, ey + ny * 0.3);
      const shade = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      shade.addColorStop(0, COLORS.enemyLineShade); shade.addColorStop(1, 'rgba(16, 14, 10, 0)');
      ctx.fillStyle = shade; ctx.beginPath();
      [[0.5, 0], [-0.5, 0], [-0.5, 0.3], [0.5, 0.3]].map(([t, n]) => screen(ex + tx * t! + nx * n!, ey + ty * t! + ny * n!))
        .forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
      ctx.closePath(); ctx.fill();
      for (const t of [-0.28, 0, 0.28]) {
        const bx = ex + tx * t + nx * 0.07, by = ey + ty * t + ny * 0.07, w = 0.075, depth = 0.09;
        const left = screen(bx + tx * w, by + ty * w), tip = screen(bx + nx * depth, by + ny * depth), right = screen(bx - tx * w, by - ty * w);
        chevrons.moveTo(left.x, left.y); chevrons.lineTo(tip.x, tip.y); chevrons.lineTo(right.x, right.y);
      }
    }
  }
  // All chevrons in one path, stroked twice: a dark outline keeps them legible on any terrain.
  const line = Math.max(2, rc.cellSize * 0.022);
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  ctx.strokeStyle = COLORS.enemyLineOutline; ctx.lineWidth = line + 2.5; ctx.stroke(chevrons);
  ctx.strokeStyle = COLORS.enemyLine; ctx.lineWidth = line; ctx.stroke(chevrons);
  ctx.restore();
}

/** A "Pinned" tag on the near edge of the tile a selected regiment cannot slide along the enemy line from. */
export function renderPinnedTag(rc: RenderContext, pos: Position, flipped: boolean): void {
  const ctx = rc.ctx, { x, y } = displayCell(rc, pos, flipped);
  const at = boardToScreen(rc, x + 0.5, y + 0.9);
  const size = Math.max(11, Math.min(13, rc.cellSize * 0.1));
  ctx.save();
  ctx.font = monoFont(size, 'bold');
  const label = 'PINNED', textWidth = ctx.measureText(label).width, icon = size * 0.9, pad = size * 0.5;
  const width = textWidth + icon + pad * 3, height = size * 1.8, left = at.x - width / 2, top = at.y - height / 2;
  ctx.fillStyle = COLORS.enemyLineOutline; roundRect(ctx, left, top, width, height, height / 2); ctx.fill();
  ctx.strokeStyle = COLORS.enemyLine; ctx.lineWidth = 1.5; ctx.stroke();
  // Crossed bayonets
  const ix = left + pad + icon / 2, iy = at.y, r = icon / 2;
  ctx.strokeStyle = COLORS.enemyLine; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.beginPath();
  ctx.moveTo(ix - r, iy + r); ctx.lineTo(ix + r, iy - r); ctx.moveTo(ix + r, iy + r); ctx.lineTo(ix - r, iy - r); ctx.stroke();
  ctx.fillStyle = COLORS.enemyLine; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(label, ix + r + pad, iy + 1);
  ctx.restore();
}

/** Stand to: a dashed ring, in the army's colour, on each tile beside musketeers standing to. */
export function renderStandToCover(rc: RenderContext, state: GameState, flipped: boolean): void {
  const ctx = rc.ctx;
  const covered = new Map<string, { pos: Position; owner: 1 | 2 }>();
  for (const sq of state.grid.flat()) for (const unit of sq.units) if (unit.alert)
    for (const d of [{ col: 0, row: -1 }, { col: 0, row: 1 }, { col: -1, row: 0 }, { col: 1, row: 0 }]) {
      const pos = { col: sq.position.col + d.col, row: sq.position.row + d.row };
      if (state.grid[pos.row]?.[pos.col]) covered.set(`${pos.col},${pos.row}`, { pos, owner: unit.owner });
    }
  if (!covered.size) return;
  ctx.save();
  ctx.lineWidth = 2; ctx.setLineDash([7, 6]); ctx.lineDashOffset = -animTime * 6;
  ctx.globalAlpha = 0.75 + Math.sin(animTime * 2) * 0.15;
  for (const { pos, owner } of covered.values()) {
    const { x, y } = displayCell(rc, pos, flipped), inset = 0.08;
    ctx.strokeStyle = owner === 1 ? '#9fd0ff' : '#ffb19a';
    ctx.beginPath();
    [[x + inset, y + inset], [x + 1 - inset, y + inset], [x + 1 - inset, y + 1 - inset], [x + inset, y + 1 - inset]]
      .map(([bx, by]) => boardToScreen(rc, bx!, by!)).forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.closePath(); ctx.stroke();
  }
  ctx.restore();
}

/** A "STAND TO" tag on the near edge of each tile with musketeers on alert. */
export function renderStandToTags(rc: RenderContext, state: GameState, flipped: boolean): void {
  const ctx = rc.ctx;
  for (const sq of state.grid.flat()) {
    const alert = sq.units.find(u => u.alert);
    if (!alert) continue;
    const { x, y } = displayCell(rc, sq.position, flipped);
    const at = boardToScreen(rc, x + 0.5, y + 0.9);
    const size = Math.max(10, Math.min(12, rc.cellSize * 0.1));
    ctx.save();
    ctx.font = monoFont(size, 'bold');
    const label = 'STAND TO', width = ctx.measureText(label).width + size * 1.4, height = size * 1.7;
    ctx.fillStyle = alert.owner === 1 ? '#1d3550f0' : '#4a1f1cf0'; roundRect(ctx, at.x - width / 2, at.y - height / 2, width, height, height / 2); ctx.fill();
    ctx.strokeStyle = '#e6c27a'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.fillStyle = '#fbefd2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, at.x, at.y + 1);
    ctx.restore();
  }
}

let groundBuffer: HTMLCanvasElement | null = null;
let projectedGround: HTMLCanvasElement | null = null;
let groundCacheKey = '';

/** What the enemy line means for the selected regiments: the ground it holds beside them, and move tiles where a ride ends. */
export interface EnemyLineView { control: Position[]; halts: Position[] }

/** Cache static terrain at device resolution; draw animated overlays directly on screen. */
export function renderGround(rc: RenderContext, state: GameState, moves: Position[], attacks: Position[], flipped: boolean, enemyLine: EnemyLineView | null = null, moveFrom: Position | null = null): void {
  const dpr = rc.canvas.width / rc.width;
  const key = JSON.stringify([rc.canvas.width, rc.canvas.height, rc.cellSize, rc.gridOffsetX, rc.gridOffsetY,
    rc.reserveHeight, rc.groundScale, flipped, artRevision, state.grid.map(row => row.map(sq => sq.terrain))]);
  groundBuffer ??= document.createElement('canvas');
  projectedGround ??= document.createElement('canvas');
  if (key !== groundCacheKey) {
    const pad = Math.ceil(Math.max(rc.cellSize * 0.2, rc.reserveHeight / rc.groundScale)), width = rc.cellSize * rc.cols + pad * 2, height = rc.cellSize * rc.rows + pad * 2;
    groundBuffer.width = Math.ceil(width * dpr); groundBuffer.height = Math.ceil(height * dpr);
    const ctx = groundBuffer.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    renderGrid({ ...rc, ctx, gridOffsetX: pad }, state, pad, flipped);
    projectedGround.width = rc.canvas.width; projectedGround.height = rc.canvas.height;
    const projected = projectedGround.getContext('2d')!;
    projected.setTransform(dpr, 0, 0, dpr, 0, 0);
    projected.imageSmoothingEnabled = true; projected.imageSmoothingQuality = 'high';
    // Each slice is one physical screen pixel tall, even on a 3× phone display.
    const step = 1 / (dpr * rc.groundScale);
    for (let line = 0; line < height; line += step) {
      const strip = Math.min(step, height - line);
      const depth = (line + strip / 2 - pad) / rc.cellSize;
      const left = boardToScreen(rc, -pad / rc.cellSize, depth);
      const right = boardToScreen(rc, rc.cols + pad / rc.cellSize, depth);
      projected.drawImage(groundBuffer, 0, line * dpr, width * dpr, strip * dpr,
        left.x, left.y - strip * rc.groundScale / 2, right.x - left.x, strip * rc.groundScale + 0.25 / dpr);
    }
    groundCacheKey = key;
  }
  rc.ctx.save(); rc.ctx.beginPath();
  const reserveDepth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
  [[0, -reserveDepth], [rc.cols, -reserveDepth], [rc.cols, rc.rows + reserveDepth], [0, rc.rows + reserveDepth]]
    .map(([x, y]) => boardToScreen(rc, x!, y!))
    .forEach((p, i) => i ? rc.ctx.lineTo(p.x, p.y) : rc.ctx.moveTo(p.x, p.y));
  rc.ctx.closePath();
  rc.ctx.shadowColor = '#0009'; rc.ctx.shadowBlur = 22; rc.ctx.shadowOffsetY = 8;
  rc.ctx.save(); rc.ctx.translate(0, 6);
  rc.ctx.fillStyle = '#302a1e'; rc.ctx.fill();
  rc.ctx.strokeStyle = '#171b15'; rc.ctx.lineWidth = 7; rc.ctx.stroke(); rc.ctx.restore();
  rc.ctx.fillStyle = '#17221a'; rc.ctx.fill();
  rc.ctx.shadowBlur = 0; rc.ctx.shadowOffsetY = 0;
  rc.ctx.clip(); rc.ctx.drawImage(projectedGround, 0, 0, rc.width, rc.height);
  rc.ctx.strokeStyle = '#d0b783b0'; rc.ctx.lineWidth = 3; rc.ctx.stroke(); rc.ctx.restore();
  // Under the highlights and arrows, so the weather never hides where troops can go.
  renderWeather(rc, state);
  if (enemyLine) renderEnemyLine(rc, state, enemyLine.control, flipped);
  // Each arrow points the way the move goes, from the selected tile; from a pinned tile that is away from the enemy line.
  const origin = moveFrom && displayCell(rc, moveFrom, flipped);
  const from = origin && boardToScreen(rc, origin.x + 0.5, origin.y + 0.5);
  for (const [positions, attack] of [[moves, false], [attacks, true]] as const) {
    for (const pos of positions) {
      const { x, y } = displayCell(rc, pos, flipped);
      const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]].map(([x, y]) => boardToScreen(rc, x!, y!));
      const ctx = rc.ctx;
      ctx.save(); ctx.beginPath();
      corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.closePath();
      ctx.fillStyle = attack ? COLORS.validAttack : COLORS.validMove; ctx.fill();
      ctx.strokeStyle = attack ? COLORS.validAttackStroke : COLORS.validMoveStroke;
      ctx.lineWidth = 2; ctx.globalAlpha = 0.55 + Math.sin(animTime * 3) * 0.15; ctx.stroke(); ctx.restore();
      if (!attack) {
        const center = boardToScreen(rc, x + 0.5, y + 0.5);
        const halt = enemyLine?.halts.some(p => p.col === pos.col && p.row === pos.row) ?? false;
        drawMovePreviewIcon(ctx, center.x - rc.cellSize / 2, center.y - rc.cellSize / 2, rc.cellSize,
          from ? Math.atan2(center.y - from.y, center.x - from.x) + Math.PI / 2 : 0, halt);
      }
    }
  }
}

function renderGrid(rc: RenderContext, state: GameState, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const gridWidth = cellSize * rc.cols;
  const gridHeight = cellSize * rc.rows;
  const reserveDepth = rc.reserveHeight / rc.groundScale;
  // One continuous texture shares the same scale and projection across field and reserves.
  drawTerrain(ctx, gridOffsetX, gridTop - reserveDepth, gridWidth, gridHeight + reserveDepth * 2);
  const daylight = ctx.createLinearGradient(gridOffsetX, gridTop, gridOffsetX + gridWidth, gridTop + gridHeight);
  daylight.addColorStop(0, '#e6dba32e'); daylight.addColorStop(0.48, '#7d966515'); daylight.addColorStop(1, '#173c3238');
  ctx.fillStyle = daylight; ctx.fillRect(gridOffsetX, gridTop, gridWidth, gridHeight);
  // Reserve areas read as shaded staging grounds around the active field.
  ctx.fillStyle = '#172b284a';
  ctx.fillRect(gridOffsetX, gridTop - reserveDepth, gridWidth, reserveDepth);
  ctx.fillRect(gridOffsetX, gridTop + gridHeight, gridWidth, reserveDepth);

  for (let r = 0; r < rc.rows; r++) {
    for (let c = 0; c < rc.cols; c++) {
      const displayRow = flipped ? rc.rows - 1 - r : r;
      const displayCol = flipped ? rc.cols - 1 - c : c;

      const x = gridOffsetX + displayCol * cellSize;
      const y = gridTop + (rc.rows - 1 - displayRow) * cellSize;
      const terrain = state.grid[r]![c]!.terrain;
      // Broad variations break up the grass texture without suggesting new terrain rules.
      const meadow = ctx.createRadialGradient(x + cellSize * 0.3, y + cellSize * 0.22, 0,
        x + cellSize * 0.45, y + cellSize * 0.4, cellSize * 0.72);
      meadow.addColorStop(0, (r + c) % 2 ? '#c4bc7930' : '#42684730');
      meadow.addColorStop(1, '#64805600');
      ctx.fillStyle = meadow; ctx.fillRect(x, y, cellSize, cellSize);
      // Stable, sparse ground detail: leave the central formation area uncluttered.
      for (let detail = 0; detail < 48; detail++) {
        const seed = detail + r * 53 + c * 97;
        const px = ((seed * 73) % 997) / 997, py = ((seed * 137) % 991) / 991;
        if (px > 0.24 && px < 0.76 && py > 0.3 && py < 0.7) continue;
        const gx = x + (0.04 + px * 0.92) * cellSize, gy = y + (0.04 + py * 0.92) * cellSize;
        const size = cellSize * 0.008;
        ctx.strokeStyle = detail % 3 ? '#485d3760' : '#c7bc7b65'; ctx.lineWidth = Math.max(0.6, cellSize * 0.002);
        ctx.beginPath(); ctx.moveTo(gx - size, gy); ctx.lineTo(gx - size * 1.5, gy - size * 2);
        ctx.moveTo(gx, gy); ctx.lineTo(gx + size * 0.4, gy - size * 3); ctx.stroke();
        if (detail % 11 === 0) {
          ctx.fillStyle = '#d3c69b80'; ctx.beginPath(); ctx.ellipse(gx + size * 2, gy, size * 1.2, size * 0.65, 0.4, 0, Math.PI * 2); ctx.fill();
        }
      }
      if (terrain === 'woods') {
        const shade = ctx.createRadialGradient(x + cellSize / 2, y + cellSize / 2, 0, x + cellSize / 2, y + cellSize / 2, cellSize * 0.65);
        shade.addColorStop(0, '#334f3230'); shade.addColorStop(1, '#334f3200');
        ctx.fillStyle = shade; ctx.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
        // Irregular groves share a canopy and leave the formation's middle unobstructed.
        const trees = [[0.12, 0.21], [0.22, 0.27], [0.08, 0.36], [0.16, 0.43], [0.09, 0.65], [0.19, 0.76],
          [0.83, 0.24], [0.93, 0.34], [0.84, 0.43], [0.94, 0.57], [0.85, 0.68], [0.92, 0.8]];
        for (const [tree, position] of trees.entries()) {
          const tx = x + cellSize * position[0]!, ty = y + cellSize * position[1]!;
          const radius = cellSize * (0.045 + (tree % 3) * 0.009);
          ctx.fillStyle = '#172b2355'; ctx.beginPath(); ctx.ellipse(tx + radius, ty + radius, radius * 1.4, radius * 0.6, 0, 0, Math.PI * 2); ctx.fill();
          ctx.fillStyle = '#5d4c37'; ctx.fillRect(tx - 1, ty, 3, radius * 1.4);
          // Low undergrowth makes each grove feel rooted in the ground.
          ctx.fillStyle = '#3b573640'; ctx.beginPath();
          ctx.ellipse(tx, ty + radius * 0.6, radius * 1.65, radius, -0.3, 0, Math.PI * 2); ctx.fill();
          const crown = ctx.createRadialGradient(tx - radius * 0.35, ty - radius * 0.6, 1, tx, ty, radius * 1.35);
          crown.addColorStop(0, '#a4a471'); crown.addColorStop(0.45, '#617951'); crown.addColorStop(1, '#253f32');
          ctx.fillStyle = crown;
          for (let lobe = 0; lobe < 5; lobe++) {
            const angle = lobe * Math.PI * 0.4;
            ctx.beginPath(); ctx.arc(tx + Math.cos(angle) * radius * 0.45, ty + Math.sin(angle) * radius * 0.5, radius * 0.85, 0, Math.PI * 2); ctx.fill();
          }
          for (let leaf = 0; leaf < 17; leaf++) {
            const angle = leaf * 2.4, spread = radius * (0.35 + (leaf % 4) * 0.21);
            ctx.fillStyle = ['#50613f99', '#79815966', '#3c563970', '#89906466'][leaf % 4]!;
            ctx.beginPath(); ctx.arc(tx + Math.cos(angle) * spread, ty + Math.sin(angle) * spread * 0.8,
              radius * (0.16 + (leaf % 3) * 0.07), 0, Math.PI * 2); ctx.fill();
          }
        }
      } else if (terrain === 'farmhouse') {
        // One farmhouse at troop scale: its door is about a figure tall. It stands at the back of the
        // square so the garrison forms up in its yard, in front of it.
        ctx.save(); ctx.translate(x, y); ctx.scale(cellSize, cellSize); ctx.translate(0, 0.07);
        const yard = ctx.createRadialGradient(0.5, 0.42, 0.02, 0.5, 0.45, 0.42);
        yard.addColorStop(0, '#9a845a40'); yard.addColorStop(1, '#9a845a00');
        ctx.fillStyle = yard; ctx.fillRect(0, 0, 1, 1);
        // Low dry-stone wall around the yard, open toward both armies.
        ctx.strokeStyle = '#8f8a7499'; ctx.lineWidth = 0.018; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(0.18, 0.62); ctx.lineTo(0.16, 0.3); ctx.lineTo(0.27, 0.2);
        ctx.moveTo(0.73, 0.2); ctx.lineTo(0.84, 0.3); ctx.lineTo(0.82, 0.62); ctx.stroke();
        const left = 0.3, top = 0.2, w = 0.4, h = 0.15;
        ctx.fillStyle = '#1b1a1450'; ctx.fillRect(left + 0.03, top + 0.03, w, h);
        // Whitewashed walls with a door and shuttered windows.
        ctx.fillStyle = '#ddd0ac'; ctx.fillRect(left, top, w, h);
        ctx.fillStyle = '#b9a984'; ctx.fillRect(left, top + h - 0.02, w, 0.02);
        ctx.fillStyle = '#4a3726'; ctx.fillRect(left + w * 0.44, top + h * 0.35, w * 0.12, h * 0.65);
        for (const wx of [0.12, 0.72]) {
          ctx.fillStyle = '#5b6e78'; ctx.fillRect(left + w * wx, top + h * 0.3, w * 0.13, h * 0.32);
          ctx.fillStyle = '#6a4a2e'; ctx.fillRect(left + w * wx - 0.012, top + h * 0.3, 0.012, h * 0.32);
          ctx.fillRect(left + w * (wx + 0.13), top + h * 0.3, 0.012, h * 0.32);
        }
        // Tiled roof and chimney.
        const roof = ctx.createLinearGradient(0, top - 0.12, 0, top);
        roof.addColorStop(0, '#a5503a'); roof.addColorStop(1, '#7a3526');
        ctx.fillStyle = '#5a5248'; ctx.fillRect(left + w * 0.72, top - 0.13, 0.035, 0.08);
        ctx.fillStyle = roof; ctx.beginPath();
        ctx.moveTo(left - 0.025, top + 0.005); ctx.lineTo(left + 0.05, top - 0.1); ctx.lineTo(left + w - 0.05, top - 0.1); ctx.lineTo(left + w + 0.025, top + 0.005);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#4a221855'; ctx.lineWidth = 0.004;
        for (let row = 1; row < 4; row++) {
          const ry = top - 0.1 + row * 0.026;
          ctx.beginPath(); ctx.moveTo(left + 0.05 - row * 0.019, ry); ctx.lineTo(left + w - 0.05 + row * 0.019, ry); ctx.stroke();
        }
        ctx.restore();
      } else if (terrain === 'hill') {
        ctx.save(); ctx.translate(x, y); ctx.scale(cellSize, cellSize);
        // Feathered relief sits over the continuous grass, without a cut-out silhouette
        // or a second texture crop that makes the hill look like a separate object.
        ctx.translate(0.5, 0.53); ctx.rotate(-0.18); ctx.scale(1, 0.72);
        const slope = ctx.createRadialGradient(0.08, 0.1, 0.02, 0.04, 0.06, 0.45);
        slope.addColorStop(0, '#34462a65');
        slope.addColorStop(0.5, '#495b3538'); slope.addColorStop(1, '#495b3500');
        ctx.fillStyle = slope; ctx.fillRect(-0.5, -0.5, 1, 1);
        const crest = ctx.createRadialGradient(-0.1, -0.13, 0.025, -0.07, -0.09, 0.35);
        crest.addColorStop(0, '#dfd39a78'); crest.addColorStop(0.45, '#c7c08048');
        crest.addColorStop(1, '#c7c08000');
        ctx.fillStyle = crest; ctx.fillRect(-0.5, -0.5, 1, 1);
        ctx.restore();
      }

      // Grid lines
      ctx.strokeStyle = '#263d3066';
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 7]);
      ctx.strokeRect(x + 0.5, y + 0.5, cellSize - 1, cellSize - 1);
      ctx.setLineDash([]);
      ctx.strokeStyle = '#e0ce9555'; ctx.lineWidth = 1;
      const mark = cellSize * 0.035;
      ctx.beginPath(); ctx.moveTo(x + 3, y + mark); ctx.lineTo(x + 3, y + 3); ctx.lineTo(x + mark, y + 3); ctx.stroke();

    }
  }

  ctx.strokeStyle = '#27382be0'; ctx.lineWidth = 5;
  ctx.strokeRect(gridOffsetX, gridTop, gridWidth, gridHeight);
  ctx.strokeStyle = '#d1ba7c99'; ctx.lineWidth = 1;
  ctx.strokeRect(gridOffsetX + 2, gridTop + 2, gridWidth - 4, gridHeight - 4);
  for (const edgeX of [gridOffsetX + 4, gridOffsetX + gridWidth - 4]) {
    for (const edgeY of [gridTop + 4, gridTop + gridHeight - 4]) {
      ctx.fillStyle = '#e0c58a'; ctx.beginPath(); ctx.arc(edgeX, edgeY, 2, 0, Math.PI * 2); ctx.fill();
    }
  }
}

/** The Dig In tag on every tile; the coordinate and terrain tag, faint, only on tiles the selection can move to. */
export function renderCellLabels(rc: RenderContext, state: GameState, flipped: boolean, moves: Position[] = []): void {
  const { ctx } = rc;
  ctx.save();
  for (const square of state.grid.flat()) {
    const { x, y } = displayCell(rc, square.position, flipped);
    const left = boardToScreen(rc, x, y), right = boardToScreen(rc, x + 1, y);
    ctx.textBaseline = 'top';
    const target = moves.some(p => p.col === square.position.col && p.row === square.position.row);
    if (target) {
      ctx.font = monoFont(8); ctx.textAlign = 'left'; ctx.fillStyle = '#e3dfbd80';
      ctx.fillText(coordinate(square.position), left.x + 6, left.y + 5);
      if (square.terrain === 'woods' || square.terrain === 'hill' || square.terrain === 'farmhouse') {
        // Narrow Open Field tiles get the short name, clear of the tile's coordinate.
        const label = square.terrain === 'woods' ? `WOODS −${WOODS_COVER}` : square.terrain === 'hill' ? `HILL +${HILL_GUN_POWER}` : `${rc.cols > 3 && rc.cellSize < 90 ? 'FARM' : 'FARMHOUSE'} −${FARMHOUSE_COVER}`;
        ctx.font = monoFont(Math.max(7, Math.min(9, rc.cellSize / 12)), 'bold'); ctx.textAlign = 'right';
        ctx.fillStyle = '#f0e3b799'; ctx.fillText(label, right.x - 6, right.y + 5);
      }
    }
  }
  ctx.restore();
}

/** Upright cloth standards with folds, a slender pole, and a ground shadow. */
export function renderFlags(rc: RenderContext, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  ctx.save();
  for (const owner of [1, 2] as const) {
    const pos = gridCellScreen(rc, { col: flagColOf(rc.cols, owner), row: owner === 1 ? 0 : rc.rows - 1 }, gridTop, flipped);
    ctx.save();
    ctx.translate(Math.round(pos.x + cellSize * 0.43), Math.round(pos.y + 4));
    const scale = Math.min(1.3, Math.max(0.85, cellSize / 95));
    ctx.scale(scale, scale);
    // The pole reaches the ground; a cast shadow anchors it among the troops.
    ctx.save(); ctx.translate(0, 46); ctx.transform(1, 0, -0.62, 0.26, 0, 0);
    ctx.fillStyle = '#17201840'; ctx.filter = 'blur(0.8px)';
    ctx.fillRect(-1, -42, 3, 42); ctx.beginPath(); ctx.moveTo(3, -39); ctx.lineTo(31, -39);
    ctx.lineTo(31, -19); ctx.lineTo(3, -20); ctx.closePath(); ctx.fill(); ctx.restore();
    const pole = ctx.createLinearGradient(-1, 0, 1.5, 0);
    pole.addColorStop(0, '#58432c'); pole.addColorStop(0.45, '#d0b982'); pole.addColorStop(1, '#746040');
    ctx.fillStyle = pole; ctx.fillRect(-1, 3, 2.5, 43);
    // A shaped fly edge and continuous lighting read as folded cloth, not a flat icon.
    ctx.beginPath(); ctx.moveTo(2, 7);
    ctx.bezierCurveTo(11, 3, 20, 12, 31, 7);
    ctx.bezierCurveTo(29, 13, 30, 21, 31, 27);
    ctx.bezierCurveTo(21, 32, 12, 22, 2, 26); ctx.closePath();
    const cloth = ctx.createLinearGradient(2, 0, 31, 2);
    const shades = owner === 1 ? ['#36658a', '#6ba8ca', '#2c618a', '#204869', '#528bb0']
      : ['#8d3832', '#d78367', '#a44439', '#702d2b', '#b85f4c'];
    shades.forEach((color, i) => cloth.addColorStop(i / 4, color));
    ctx.fillStyle = cloth; ctx.fill();
    ctx.strokeStyle = '#ead7a37a'; ctx.lineWidth = 0.65; ctx.stroke();
    ctx.save(); ctx.clip();
    ctx.strokeStyle = '#ecd59d99'; ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.moveTo(3, 24);
    ctx.bezierCurveTo(13, 20, 22, 30, 30, 25); ctx.stroke();
    // Small embroidered diamond and branches remain legible without blocky symbols.
    ctx.fillStyle = '#ead7a0'; ctx.beginPath();
    ctx.moveTo(12, 10); ctx.lineTo(15, 16); ctx.lineTo(12, 22); ctx.lineTo(9, 16); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = '#e5cb8c'; ctx.lineWidth = 0.55;
    for (const side of [-1, 1]) {
      ctx.beginPath(); ctx.moveTo(12 + side * 2, 22);
      ctx.quadraticCurveTo(12 + side * 8, 18, 12 + side * 5, 12); ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = '#d9bd77'; ctx.beginPath(); ctx.moveTo(0.2, -2);
    ctx.lineTo(2.2, 2); ctx.lineTo(0.2, 5); ctx.lineTo(-1.8, 2); ctx.closePath(); ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

/** The battle's weather laid over the ground, under the highlights and troops: a haze thickening into the distance for fog, grey
 *  streaks for rain, a brown wash for mud. Static, so it costs one fill per frame on a phone. */
function renderWeather(rc: RenderContext, state: GameState): void {
  const weather = state.weather;
  if (!weather) return;
  const { ctx } = rc;
  const corners = [boardToScreen(rc, 0, 0), boardToScreen(rc, rc.cols, 0), boardToScreen(rc, rc.cols, rc.rows), boardToScreen(rc, 0, rc.rows)];
  const top = corners[0]!.y, bottom = corners[2]!.y;
  ctx.save();
  ctx.beginPath();
  corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
  ctx.closePath();
  ctx.clip();
  const wash = ctx.createLinearGradient(0, top, 0, bottom);
  if (weather === 'fog') { wash.addColorStop(0, '#dfe6e4a0'); wash.addColorStop(0.55, '#dfe6e450'); wash.addColorStop(1, '#dfe6e426'); }
  else if (weather === 'rain') { wash.addColorStop(0, '#5d6f8040'); wash.addColorStop(1, '#5d6f8026'); }
  else { wash.addColorStop(0, '#5a3f2246'); wash.addColorStop(1, '#5a3f2238'); }
  ctx.fillStyle = wash;
  ctx.fill();
  if (weather === 'rain') {
    // Fixed streaks from a small seeded sequence, so the rain does not flicker between frames.
    const left = Math.min(...corners.map(p => p.x)), span = Math.max(...corners.map(p => p.x)) - left;
    const length = rc.cellSize * 0.22;
    let seed = 7;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    ctx.strokeStyle = '#d7e3ee38'; ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < rc.cols * rc.rows * 7; i++) {
      const x = left + next() * span, y = top + next() * (bottom - top);
      ctx.moveTo(x, y); ctx.lineTo(x - length * 0.35, y + length);
    }
    ctx.stroke();
  }
  ctx.restore();
}
