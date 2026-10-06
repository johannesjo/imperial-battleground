// src/renderer.ts
import type { GameState, Player, Position, Scenario, SquarePreview, UnitType } from './types';
import { animatedTroops, troopPoses, IMPACT_TIME } from './battle-animation';
import type { BattleAnimation, TroopPose } from './battle-animation';
import { coordinate } from './feedback';
import { drawTerrain, drawRegiment, regimentLayout, FIGURE_SLOTS, volleyTime } from './art';
import { GRID_COLS, GRID_ROWS, FIGURE_HP } from './types';
import {
  COLORS, themeFont, monoFont, playerColor, playerColorLight,
  drawTextWithShadow, roundRect,
  drawRadialGradientBg, drawLaurelWreath, drawShieldEmblem, drawDecorativeLine,
} from './theme';

// Animation state (set from main.ts)
export let animTime = 0;
export function setAnimTime(t: number): void { animTime = t; }

export interface RenderContext {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  cellSize: number;
  gridOffsetX: number;
  gridOffsetY: number;
  reserveHeight: number;
  statusBarHeight: number;
  buttonBarHeight: number;
}

export function createRenderContext(canvas: HTMLCanvasElement): RenderContext {
  const ctx = canvas.getContext('2d')!;
  const dpr = window.devicePixelRatio || 1;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = canvas.width / dpr;
  const h = canvas.height / dpr;

  const statusBarHeight = 36;
  const buttonBarHeight = 48;
  const reserveHeight = h < 650 ? 34 : 42;

  const availableHeight = h - statusBarHeight * 2 - buttonBarHeight - reserveHeight * 2;
  const availableWidth = w - 28;

  const cellSize = Math.min(
    Math.floor(availableWidth / GRID_COLS),
    Math.max(36, Math.floor(availableHeight / GRID_ROWS))
  );

  const gridWidth = cellSize * GRID_COLS;
  const totalGridHeight = cellSize * GRID_ROWS + reserveHeight * 2;

  const gridOffsetX = Math.floor((w - gridWidth) / 2);
  const gridOffsetY = statusBarHeight + Math.floor((h - statusBarHeight * 2 - buttonBarHeight - totalGridHeight) / 2);

  return { canvas, ctx, width: w, height: h, cellSize, gridOffsetX, gridOffsetY, reserveHeight, statusBarHeight, buttonBarHeight };
}

// --- Main render ---

export function render(
  rc: RenderContext,
  state: GameState,
  validMoves: Position[],
  validAttacks: Position[],
  flipped: boolean,
  selectedUnitIds: string[] = [],
  selectedSquares: Position[] = [],
  animation: BattleAnimation | null = null,
  animationProgress = 0,
  squarePreviews: Map<string, SquarePreview> = new Map(),
  plannedTarget: Position | null = null,
  computerRunning = false
): void {
  const { ctx, width, height } = rc;

  // Radial gradient background
  drawRadialGradientBg(ctx, width, height);

  const topPlayer: 1 | 2 = flipped ? 1 : 2;
  const bottomPlayer: 1 | 2 = flipped ? 2 : 1;
  renderStatusBar(rc, state, topPlayer, 0, flipped);
  renderStatusBar(rc, state, bottomPlayer, height - rc.buttonBarHeight - rc.statusBarHeight, flipped);

  const topReserveY = rc.gridOffsetY;
  const bottomReserveY = rc.gridOffsetY + rc.reserveHeight + rc.cellSize * GRID_ROWS;


  const gridTop = rc.gridOffsetY + rc.reserveHeight;
  renderGrid(rc, state, gridTop, validMoves, validAttacks, flipped, selectedUnitIds, selectedSquares, squarePreviews);
  renderFlags(rc, gridTop, flipped);
  renderReserve(rc, state, flipped ? 1 : 2, topReserveY, selectedUnitIds);
  renderReserve(rc, state, flipped ? 2 : 1, bottomReserveY, selectedUnitIds);
  const poses = animation ? animatedTroops(animation, animationProgress, flipped) : [...troopPoses(state, flipped).values()];
  renderTroops(rc, poses, gridTop, selectedUnitIds, flipped);
  for (const [key, preview] of squarePreviews) {
    const [col, row] = key.split(',').map(Number);
    const pos = gridCellScreen(rc, { col: col!, row: row! }, gridTop, flipped);
    renderInlinePreview(ctx, preview, pos.x, pos.y, rc.cellSize);
  }



  if (plannedTarget && validAttacks.some(p => p.col === plannedTarget.col && p.row === plannedTarget.row)) {
    const to = gridCellScreen(rc, plannedTarget, gridTop, flipped);
    ctx.save(); ctx.strokeStyle = '#ffe2a0'; ctx.fillStyle = '#ffe2a0'; ctx.lineWidth = 2;
    const sources = squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`)?.attackerSquares ?? [];
    for (const source of sources) {
      const from = gridCellScreen(rc, source, gridTop, flipped);
      const dx = to.x - from.x, dy = to.y - from.y;
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const inset = rc.cellSize * 0.35;
      const tx = to.x + rc.cellSize / 2 - dx / length * inset;
      const ty = to.y + rc.cellSize / 2 - dy / length * inset;
      ctx.setLineDash([5, 5]); ctx.beginPath();
      ctx.moveTo(from.x + rc.cellSize / 2 + dx / length * inset, from.y + rc.cellSize / 2 + dy / length * inset);
      ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]);
      ctx.save(); ctx.translate(tx, ty); ctx.rotate(Math.atan2(dy, dx));
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-8, -4); ctx.lineTo(-8, 4); ctx.closePath(); ctx.fill(); ctx.restore();
    }
    ctx.restore();
  }

  if (animation?.attack) renderBattleEffects(rc, animation, animationProgress, gridTop, flipped);

  // Deployment hint when board is empty and current player has reserve units
  const currentReserve = state.currentPlayer === 1 ? state.p1Reserve : state.p2Reserve;
  const hasUnitsOnGrid = state.grid.some(row =>
    row.some(sq => sq.units.some(u => u.owner === state.currentPlayer))
  );
  if (!hasUnitsOnGrid && currentReserve.length > 0 && !animation && selectedUnitIds.length === 0) {
    const gridCenterX = rc.gridOffsetX + (rc.cellSize * GRID_COLS) / 2;
    const gridCenterY = gridTop + (rc.cellSize * GRID_ROWS) / 2;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Background panel
    const panelW = Math.min(260, width - 40);
    const panelH = 56;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    roundRect(ctx, gridCenterX - panelW / 2, gridCenterY - panelH / 2, panelW, panelH, 8);
    ctx.fill();

    ctx.font = themeFont(14, 'bold');
    drawTextWithShadow(ctx, 'Tap a unit in your reserve', gridCenterX, gridCenterY - 10, COLORS.text);
    ctx.font = themeFont(12);
    ctx.fillStyle = COLORS.textMuted;
    ctx.fillText('then tap your home row to deploy', gridCenterX, gridCenterY + 12);

    ctx.restore();
  }

  renderButtons(rc, state, animation ? 'RESOLVING…' : computerRunning ? 'ENEMY TURN' : null);
}

// --- Status Bar ---

function renderStatusBar(rc: RenderContext, state: GameState, player: Player, y: number, _flipped: boolean): void {
  const { ctx, width } = rc;
  const current = state.currentPlayer === player;
  const left = Math.max(14, rc.gridOffsetX);
  const right = Math.min(width - 14, rc.gridOffsetX + rc.cellSize * GRID_COLS);
  ctx.fillStyle = '#131c18'; ctx.fillRect(0, y, width, rc.statusBarHeight);
  ctx.fillStyle = playerColorLight(player); ctx.fillRect(left, y + 12, 5, 12);
  ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(player === 1 ? 'BLUE ARMY' : 'RED ARMY', left + 13, y + 18);
  ctx.textAlign = 'right'; ctx.fillStyle = current ? '#f3d392' : '#9da591';
  ctx.font = monoFont(11);
  ctx.fillText(current ? `${state.actionPoints} / ${state.maxActionPoints} ORDERS` : `TURN ${state.turnNumber}`, right, y + 18);
}

// --- Reserve Panel ---

function renderReserve(rc: RenderContext, state: GameState, player: Player, y: number, selectedUnitIds: string[] = []): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const gridWidth = cellSize * GRID_COLS;

  ctx.fillStyle = '#1b261ee8';
  ctx.fillRect(gridOffsetX, y, gridWidth, rc.reserveHeight);
  ctx.strokeStyle = '#a59b6930'; ctx.lineWidth = 1;
  ctx.strokeRect(gridOffsetX + 0.5, y + 0.5, gridWidth - 1, rc.reserveHeight - 1);

  const reserve = player === 1 ? state.p1Reserve : state.p2Reserve;

  if (reserve.length === 0) {
    ctx.fillStyle = COLORS.textMuted;
    ctx.font = monoFont(10);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('NO RESERVES', gridOffsetX + gridWidth / 2, y + rc.reserveHeight / 2);
    return;
  }

  const { iconSize, padding, startX } = getReserveLayout(gridOffsetX, gridWidth, reserve.length, rc.reserveHeight);
  const iconCenterY = y + rc.reserveHeight / 2 - 2;

  reserve.forEach((unit, i) => {
    const cx = startX + i * (iconSize + padding) + iconSize / 2;
    const isSelected = selectedUnitIds.includes(unit.id);

    if (isSelected) {
      ctx.fillStyle = '#071f2be6';
      ctx.fillRect(cx - iconSize / 2 - 3, y + 2, iconSize + 6, rc.reserveHeight - 4);
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 2;
      ctx.strokeRect(cx - iconSize / 2 - 3, y + 2, iconSize + 6, rc.reserveHeight - 4);
      // Pulsing glow
      const pulse = 0.6 + 0.4 * Math.sin(animTime * 4);
      ctx.save();
      ctx.shadowColor = COLORS.selectedGlow;
      ctx.shadowBlur = 12 + pulse * 6;
      ctx.fillStyle = COLORS.selectedGlow;
      ctx.globalAlpha = 0.15 + pulse * 0.1;
      ctx.beginPath();
      ctx.arc(cx, iconCenterY, iconSize / 2 + 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    drawRegiment(ctx, unit.type, player, cx, iconCenterY, iconSize, player === 2, unit.level);
  });
}

// --- Grid ---

const COMPACT_BONUS: Record<string, string> = {
  'combined-arms-2': 'CA',
  'combined-arms-3': 'CA+',
  'flanking-2': 'FL',
  'flanking-3': 'FL+',
  'cavalry-charge': 'CH',
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function drawBottomLabel(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number, cellSize: number): void {
  const fontSize = clamp(cellSize * 0.14, 12, 16);
  ctx.font = monoFont(fontSize, 'bold');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  const textWidth = ctx.measureText(text).width;
  const pad = 3;
  const stripH = fontSize + pad * 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  roundRect(ctx, x + (cellSize - textWidth) / 2 - pad, y + cellSize - stripH, textWidth + pad * 2, stripH, 3);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x + cellSize / 2, y + cellSize - pad);
}

function drawTopLabel(ctx: CanvasRenderingContext2D, text: string, color: string, x: number, y: number, cellSize: number): void {
  const fontSize = clamp(cellSize * 0.11, 10, 13);
  ctx.font = monoFont(fontSize, 'bold');
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const textWidth = ctx.measureText(text).width;
  const pad = 2;
  const stripH = fontSize + pad * 2;
  ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
  roundRect(ctx, x + (cellSize - textWidth) / 2 - pad, y, textWidth + pad * 2, stripH, 3);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.fillText(text, x + cellSize / 2, y + pad);
}

function renderInlinePreview(ctx: CanvasRenderingContext2D, preview: SquarePreview, x: number, y: number, cellSize: number): void {
  if (preview.type === 'move') {
    drawBottomLabel(ctx, 'MOVE', '#fff', x, y, cellSize);
  } else if (preview.type === 'attack') {
    const lines = [`${preview.healthDamage ?? 0} damage · ${preview.casualties ?? 0} lost`, `${preview.retreatCount ? `${preview.retreatCount} fall back` : 'No fallback'}`];
    const note = preview.bonuses?.includes('cavalry-charge') ? 'Charge +6 dmg'
      : preview.terrainNotes?.some(n => n.startsWith('Woods')) ? 'Cover −4 dmg'
      : preview.terrainNotes?.some(n => n.startsWith('Hill')) ? 'Hill +4 dmg'
      : preview.bonuses?.some(b => b.startsWith('flanking')) ? 'Flanking bonus' : '';
    if (note) lines.push(note);
    const fontSize = Math.max(7, Math.min(10, cellSize / 11));
    const h = lines.length * (fontSize + 3) + 4;
    ctx.fillStyle = '#17211aee'; ctx.fillRect(x + 3, y + cellSize - h - 2, cellSize - 6, h);
    ctx.font = monoFont(fontSize, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    lines.forEach((line, i) => {
      ctx.fillStyle = i === 0 ? '#fff1ca' : '#ddc898';
      ctx.fillText(line, x + cellSize / 2, y + cellSize - h + i * (fontSize + 3));
    });
  } else if (preview.type === 'selected') {
    const lineShots = preview.lineShots ?? 0;
    const gunShots = preview.gunShots ?? 0;
    const totalShots = preview.totalShots ?? 0;
    if (totalShots > 0) {
      let shotsLabel: string;
      if (lineShots > 0 && gunShots > 0) {
        shotsLabel = `${lineShots} melee ${gunShots} art`;
      } else {
        shotsLabel = `${totalShots} shots`;
      }
      drawBottomLabel(ctx, shotsLabel, '#fff', x, y, cellSize);
    }
    const bonuses = preview.bonuses ?? [];
    if (bonuses.length > 0) {
      const bonusStr = bonuses.map(b => `\u2605${COMPACT_BONUS[b] ?? b}`).join(' ');
      drawTopLabel(ctx, bonusStr, COLORS.textGold, x, y, cellSize);
    }
  }
}

function drawMovePreviewIcon(ctx: CanvasRenderingContext2D, x: number, y: number, cellSize: number): void {
  // Small boot/arrow icon
  const cx = x + cellSize / 2;
  const cy = y + cellSize / 2;
  const s = cellSize * 0.12;
  const pulse = 0.7 + 0.3 * Math.sin(animTime * 3);

  ctx.save();
  ctx.globalAlpha = 0.5 * pulse;
  ctx.strokeStyle = '#76ff03';
  ctx.lineWidth = 2;
  // Arrow pointing up
  ctx.beginPath();
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx + s * 0.7, cy + s * 0.3);
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx - s * 0.7, cy + s * 0.3);
  ctx.moveTo(cx, cy - s);
  ctx.lineTo(cx, cy + s);
  ctx.stroke();
  ctx.restore();
}

function drawAttackPreviewIcon(ctx: CanvasRenderingContext2D, x: number, y: number, cellSize: number): void {
  // Crosshair
  const cx = x + cellSize / 2;
  const cy = y + cellSize / 2;
  const s = cellSize * 0.15;
  const pulse = 0.7 + 0.3 * Math.sin(animTime * 3);

  ctx.save();
  ctx.globalAlpha = 0.4 * pulse;
  ctx.strokeStyle = '#ff5722';
  ctx.lineWidth = 1.5;
  // Circle
  ctx.beginPath();
  ctx.arc(cx, cy, s, 0, Math.PI * 2);
  ctx.stroke();
  // Cross lines
  ctx.beginPath();
  ctx.moveTo(cx - s * 1.4, cy);
  ctx.lineTo(cx - s * 0.5, cy);
  ctx.moveTo(cx + s * 0.5, cy);
  ctx.lineTo(cx + s * 1.4, cy);
  ctx.moveTo(cx, cy - s * 1.4);
  ctx.lineTo(cx, cy - s * 0.5);
  ctx.moveTo(cx, cy + s * 0.5);
  ctx.lineTo(cx, cy + s * 1.4);
  ctx.stroke();
  ctx.restore();
}

function renderGrid(
  rc: RenderContext,
  state: GameState,
  gridTop: number,
  validMoves: Position[],
  validAttacks: Position[],
  flipped: boolean,
  selectedUnitIds: string[] = [],
  selectedSquares: Position[] = [],
  squarePreviews: Map<string, SquarePreview> = new Map()
): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const gridWidth = cellSize * GRID_COLS;
  const gridHeight = cellSize * GRID_ROWS;
  drawTerrain(ctx, gridOffsetX - cellSize * 0.18, gridTop - cellSize * 0.16,
    gridWidth + cellSize * 0.36, gridHeight + cellSize * 0.32);
  ctx.fillStyle = '#81845db0';
  ctx.fillRect(gridOffsetX, gridTop, gridWidth, gridHeight);

  for (let r = 0; r < GRID_ROWS; r++) {
    for (let c = 0; c < GRID_COLS; c++) {
      const displayRow = flipped ? GRID_ROWS - 1 - r : r;
      const displayCol = flipped ? GRID_COLS - 1 - c : c;

      const x = gridOffsetX + displayCol * cellSize;
      const y = gridTop + (GRID_ROWS - 1 - displayRow) * cellSize;
      const terrain = state.grid[r]![c]!.terrain;
      if (terrain === 'woods') {
        ctx.fillStyle = '#3e604b60'; ctx.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
        // Border groves leave the formation's center clear.
        for (const side of [0, 1]) for (let tree = 0; tree < 3; tree++) {
          const tx = x + (side ? cellSize - 13 : 5), ty = y + 26 + tree * cellSize * 0.2;
          ctx.fillStyle = '#61482d'; ctx.fillRect(tx + 4, ty + 9, 3, 8);
          ctx.fillStyle = '#284739'; ctx.fillRect(tx, ty + 3, 12, 9); ctx.fillRect(tx + 3, ty, 7, 15);
          ctx.fillStyle = '#77905a'; ctx.fillRect(tx + 2, ty + 3, 5, 4);
        }
      } else if (terrain === 'hill') {
        ctx.fillStyle = '#b49a6355'; ctx.fillRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
        ctx.strokeStyle = '#d4bf8780'; ctx.lineWidth = 2;
        for (const inset of [0.12, 0.25]) {
          ctx.beginPath(); ctx.ellipse(x + cellSize / 2, y + cellSize * 0.58, cellSize * (0.5 - inset), cellSize * (0.38 - inset / 2), -0.2, 0, Math.PI * 2); ctx.stroke();
        }
      }

      // Move/attack overlays
      const isMove = validMoves.some(p => p.col === c && p.row === r);
      const isAttack = validAttacks.some(p => p.col === c && p.row === r);

      if (isMove) {
        ctx.fillStyle = COLORS.validMove;
        ctx.fillRect(x, y, cellSize, cellSize);
        // Pulsing border
        const pulse = 0.5 + 0.5 * Math.sin(animTime * 3);
        ctx.strokeStyle = COLORS.validMoveStroke;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.4 + pulse * 0.3;
        ctx.strokeRect(x + 2, y + 2, cellSize - 4, cellSize - 4);
        ctx.globalAlpha = 1;
        drawMovePreviewIcon(ctx, x, y, cellSize);
      }
      if (isAttack) {
        ctx.fillStyle = COLORS.validAttack;
        ctx.fillRect(x, y, cellSize, cellSize);
        const pulse = 0.5 + 0.5 * Math.sin(animTime * 3);
        ctx.strokeStyle = COLORS.validAttackStroke;
        ctx.lineWidth = 2;
        ctx.globalAlpha = 0.4 + pulse * 0.3;
        ctx.strokeRect(x + 2, y + 2, cellSize - 4, cellSize - 4);
        ctx.globalAlpha = 1;
        drawAttackPreviewIcon(ctx, x, y, cellSize);
      }

      // Selected square glow
      if (selectedSquares.some(s => s.col === c && s.row === r)) {
        const pulse = 0.7 + 0.3 * Math.sin(animTime * 4);
        ctx.strokeStyle = COLORS.selected;
        ctx.lineWidth = 3;
        ctx.shadowColor = COLORS.selectedGlow;
        ctx.shadowBlur = 8 * pulse;
        ctx.strokeRect(x + 2, y + 2, cellSize - 4, cellSize - 4);
        ctx.shadowBlur = 0;
        ctx.lineWidth = 1;
      }

      // Grid lines
      ctx.strokeStyle = '#25362490';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 5]);
      ctx.strokeRect(x + 0.5, y + 0.5, cellSize - 1, cellSize - 1);
      ctx.setLineDash([]);

      ctx.font = monoFont(9, 'bold'); ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillStyle = '#142119b0'; ctx.fillRect(x + 3, y + 3, 20, 12);
      ctx.fillStyle = '#d7d4ae'; ctx.fillText(coordinate({ col: c, row: r }), x + 5, y + 4);
      if (terrain && terrain !== 'plain') {
        const label = terrain === 'woods' ? 'WOODS −4' : 'HILL +4';
        ctx.font = monoFont(Math.max(7, Math.min(9, cellSize / 12)), 'bold'); ctx.textAlign = 'right';
        const w = ctx.measureText(label).width;
        ctx.fillStyle = '#17251ee0'; ctx.fillRect(x + cellSize - w - 7, y + 3, w + 4, 12);
        ctx.fillStyle = '#f0e3b7'; ctx.fillText(label, x + cellSize - 5, y + 5);
      }

    }
  }

  ctx.strokeStyle = '#3b3424';
  ctx.lineWidth = 3;
  ctx.strokeRect(gridOffsetX - 1, gridTop - 1, gridWidth + 2, gridHeight + 2);
}

// --- Unit rendering in grid ---

/** Planted standards use the same pixel scale as the battlefield. */
function renderFlags(rc: RenderContext, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize } = rc;
  ctx.save();
  for (const owner of [1, 2] as const) {
    const pos = gridCellScreen(rc, { col: 1, row: owner === 1 ? 0 : 3 }, gridTop, flipped);
    ctx.save();
    ctx.translate(Math.round(pos.x + cellSize * 0.43), Math.round(pos.y + 4));
    const scale = Math.min(1.3, Math.max(0.85, cellSize / 95));
    ctx.scale(scale, scale);
    // The pole reaches the ground; a cast shadow anchors it among the troops.
    ctx.fillStyle = '#24251855'; ctx.fillRect(-5, 44, 16, 4); ctx.fillRect(8, 42, 12, 3);
    ctx.fillStyle = '#342a1c'; ctx.fillRect(-2, 5, 5, 41);
    ctx.fillStyle = '#d2ad67'; ctx.fillRect(-1, 5, 2, 40);
    ctx.fillStyle = '#6e4d28'; ctx.fillRect(1, 5, 1, 40);
    // Stepped cloth edge and shaded fold retain the pixel-art treatment.
    ctx.beginPath(); ctx.moveTo(3, 7); ctx.lineTo(17, 5); ctx.lineTo(31, 8);
    ctx.lineTo(31, 27); ctx.lineTo(17, 24); ctx.lineTo(3, 26); ctx.closePath();
    ctx.fillStyle = owner === 1 ? '#398cce' : '#c94e43'; ctx.fill();
    ctx.strokeStyle = '#302b21'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = owner === 1 ? '#1c507d' : '#7d2b29'; ctx.fillRect(16, 7, 4, 16);
    ctx.fillStyle = '#e6c67b'; ctx.fillRect(4, 24, 12, 2); ctx.fillRect(20, 24, 10, 2);
    // A small gold diamond rather than a UI symbol or label.
    ctx.fillRect(9, 11, 4, 11); ctx.fillRect(6, 14, 10, 5);
    ctx.fillStyle = '#f7dda0'; ctx.fillRect(-2, 1, 5, 5); ctx.fillRect(-1, -1, 3, 2);
    ctx.restore();
  }
  ctx.restore();
}

function renderTroops(rc: RenderContext, poses: TroopPose[], gridTop: number, selectedUnitIds: string[], flipped: boolean): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  for (const pose of poses) {
    const unit = pose.unit;
    const cx = gridOffsetX + pose.x * cellSize;
    const cy = gridTop + pose.y * cellSize;
    const size = pose.size * cellSize;
    const selected = selectedUnitIds.includes(unit.id);
    const spent = unit.hasAttacked || (unit.hasMoved && (unit.type !== 'cavalry' || unit.movedSquares !== 1));
    ctx.save();
    ctx.globalAlpha = pose.opacity;
    // A soft contact shadow anchors the sprites directly to the terrain.
    ctx.fillStyle = '#171d1840';
    ctx.beginPath(); ctx.ellipse(cx, cy + size * 0.3, size * 0.38, size * 0.1, 0, 0, Math.PI * 2); ctx.fill();
    if (selected) {
      ctx.beginPath(); ctx.ellipse(cx, cy + size * 0.29, size * 0.45, size * 0.15, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#063449cf'; ctx.fill();
      ctx.strokeStyle = '#07131d'; ctx.lineWidth = 5; ctx.stroke();
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.strokeStyle = '#78f3ff'; ctx.lineWidth = 3;
      const left = cx - size * 0.45, top = cy - size * 0.45, span = size * 0.9;
      for (const [dx, dy, sx, sy] of [[0, 0, 1, 1], [span, 0, -1, 1], [0, span, 1, -1], [span, span, -1, -1]]) {
        ctx.beginPath(); ctx.moveTo(left + dx!, top + dy! + sy! * 7); ctx.lineTo(left + dx!, top + dy!); ctx.lineTo(left + dx! + sx! * 7, top + dy!); ctx.stroke();
      }
      // A solid pointer is readable even over pale terrain and in crowded squares.
      ctx.beginPath(); ctx.moveTo(cx - 5, cy - size * 0.45 - 8);
      ctx.lineTo(cx + 5, cy - size * 0.45 - 8); ctx.lineTo(cx, cy - size * 0.45 - 1); ctx.closePath();
      ctx.strokeStyle = '#07131d'; ctx.lineWidth = 3; ctx.stroke();
      ctx.fillStyle = '#78f3ff'; ctx.fill();
    }
    ctx.globalAlpha = pose.opacity * (selected ? 1 : spent ? 0.65 : selectedUnitIds.length ? 0.75 : 1);
    drawRegiment(ctx, unit.type, unit.owner, cx, cy, size, (unit.owner === 2) !== flipped, unit.level, pose.casualties, pose.motion);
    ctx.globalAlpha = pose.opacity;
    const hpY = Math.min(gridTop + cellSize * GRID_ROWS - 7, cy + size * 0.43);
    if (unit.level > 0 && unit.wounds) {
      ctx.font = monoFont(8, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      ctx.fillStyle = '#251e17'; ctx.fillRect(cx - 16, hpY - 1, 32, 11);
      ctx.fillStyle = '#ffd597'; ctx.fillText(`${FIGURE_HP - unit.wounds}/${FIGURE_HP}`, cx, hpY);
    }
    if (spent) {
      ctx.font = monoFont(9, 'bold'); ctx.fillStyle = '#f9e8bc'; ctx.textAlign = 'center';
      ctx.fillText('✓', cx + size * 0.35, hpY + 5);
    }
    ctx.restore();
  }
}

// --- Attack Result Panel ---

function gridCellScreen(
  rc: RenderContext,
  pos: Position,
  gridTop: number,
  flipped: boolean
): { x: number; y: number } {
  const displayCol = flipped ? GRID_COLS - 1 - pos.col : pos.col;
  const displayRow = flipped ? GRID_ROWS - 1 - pos.row : pos.row;
  const x = rc.gridOffsetX + displayCol * rc.cellSize;
  const y = gridTop + (GRID_ROWS - 1 - displayRow) * rc.cellSize;
  return { x, y };
}

/** Gunfire comes from participating regiments, never every unit in the source square. */
function renderBattleEffects(rc: RenderContext, animation: BattleAnimation, t: number, gridTop: number, flipped: boolean): void {
  const { ctx, cellSize, gridOffsetX } = rc;
  const result = animation.attack!;
  const before = troopPoses(animation.before, flipped);
  const moving = new Map(animatedTroops(animation, t, flipped).map(p => [p.unit.id, p]));
  const target = gridCellScreen(rc, result.targetSquare, gridTop, flipped);
  const tx = target.x + cellSize / 2, ty = target.y + cellSize / 2;
  ctx.save();
  for (const [index, id] of result.attackerIds.entries()) {
    const pose = moving.get(id) ?? before.get(id);
    if (!pose) continue;
    const facesRight = (pose.unit.owner === 2) !== flipped;
    for (let figure = 0; figure < pose.unit.level; figure++) {
      const slot = FIGURE_SLOTS[figure]!;
      const x = gridOffsetX + (pose.x + slot[0] * pose.size * (facesRight ? -1 : 1)) * cellSize;
      const y = gridTop + (pose.y + slot[1] * pose.size) * cellSize;
      const dx = tx - x, dy = ty - y, length = Math.hypot(dx, dy) || 1;
      const muzzleX = x + (facesRight ? 1 : -1) * pose.size * cellSize * 0.55 * 0.34;
      const muzzleY = y - pose.size * cellSize * 0.55 * (pose.unit.type === 'artillery' ? 0.1 : 0.18);
      const shotAt = volleyTime(index, figure);
      const firing = (t - shotAt) / (IMPACT_TIME - shotAt);
      if (pose.unit.type === 'cavalry') {
        if (t > 0.25 && t < 0.55) {
          ctx.strokeStyle = '#fff2bc'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(x - 5, y - 12); ctx.lineTo(x + 7, y + 2); ctx.stroke();
        }
        continue;
      }
      const cannon = pose.unit.type === 'artillery';
      if (t >= shotAt && t < shotAt + 0.035) {
        const flash = cannon ? 6 : 3;
        ctx.fillStyle = '#f9bc4b'; ctx.fillRect(muzzleX - flash, muzzleY - 3, flash * 2, 6);
        ctx.fillStyle = '#fff1b1'; ctx.fillRect(muzzleX - 3, muzzleY - flash, 6, flash * 2);
      }
      if (firing >= 0 && t < 0.78) {
        const smoke = Math.min(1, firing);
        for (let puff = 0; puff < (cannon ? 8 : 5); puff++) {
          ctx.globalAlpha = Math.max(0, (0.78 - t) * 0.9);
          const size = (cannon ? 7 : 4) + smoke * 6;
          ctx.fillStyle = puff % 2 ? '#dfdbc1' : '#aaa996';
          ctx.fillRect(Math.round(muzzleX + ((puff * 17) % 23 - 11) * smoke),
            Math.round(muzzleY - smoke * 15 + ((puff * 11) % 13 - 6)), size, size);
        }
        ctx.globalAlpha = 1;
      }
      if (firing >= 0 && firing <= 1) {
        const px = muzzleX + (tx - muzzleX) * firing;
        const py = muzzleY + (ty - muzzleY) * firing - (cannon ? Math.sin(firing * Math.PI) * cellSize * 0.16 : 0);
        if (cannon) {
          ctx.fillStyle = '#1e241e'; ctx.fillRect(Math.round(px) - 3, Math.round(py) - 3, 6, 6);
        } else {
          ctx.strokeStyle = '#fff3b9'; ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - dx / length * 12, py - dy / length * 12); ctx.stroke();
        }
      }
    }
  }
  if (t >= IMPACT_TIME) {
    const impact = (t - IMPACT_TIME) / (1 - IMPACT_TIME);
    for (const damage of result.unitDamage) {
      const pose = moving.get(damage.unitId) ?? before.get(damage.unitId)!;
      const x = gridOffsetX + pose.x * cellSize, y = gridTop + pose.y * cellSize;
      if (impact < 0.35) {
        for (let i = 0; i < 8; i++) {
          const angle = i * Math.PI / 4;
          ctx.fillStyle = i % 2 ? '#ffc176' : '#fff0b6';
          ctx.fillRect(x + Math.cos(angle) * impact * 65, y + Math.sin(angle) * impact * 65, 3, 3);
        }
      }
      ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const oldPose = before.get(damage.unitId)!;
      const retreated = !damage.destroyed && (Math.abs(pose.y - oldPose.y) > 0.35);
      const text = damage.destroyed ? `−${damage.damage} LOST` : retreated ? `−${damage.damage} FALL BACK` : damage.damage ? `−${damage.damage} FIGURE${damage.damage === 1 ? '' : 'S'}` : `−${damage.healthDamage} HP`;
      const labelY = y - pose.size * cellSize * 0.4 - impact * 10;
      const w = ctx.measureText(text).width + 8;
      ctx.fillStyle = '#231c17e8'; ctx.fillRect(x - w / 2, labelY - 9, w, 18);
      ctx.fillStyle = damage.destroyed ? '#ffb9a0' : '#fff0c1'; ctx.fillText(text, x, labelY);
    }
  }
  ctx.restore();
}

// --- Buttons ---

function battleButtons(rc: RenderContext) {
  const x = Math.max(12, rc.gridOffsetX);
  const width = Math.min(rc.width - 24, rc.cellSize * GRID_COLS);
  const y = rc.height - rc.buttonBarHeight + 5;
  return { x, y, endWidth: width - 88, retreatX: x + width - 80, height: rc.buttonBarHeight - 10 };
}

function renderButtons(rc: RenderContext, _state: GameState, locked: string | null = null): void {
  const { ctx } = rc;
  const buttons = battleButtons(rc);
  ctx.save();
  if (locked) ctx.globalAlpha = 0.55;
  ctx.fillStyle = '#c9b17a'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, buttons.height);
  ctx.fillStyle = '#e7d2a3'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, 2);
  ctx.fillStyle = '#796746'; ctx.fillRect(buttons.x, buttons.y + buttons.height - 3, buttons.endWidth, 3);
  ctx.fillStyle = '#19231c'; ctx.font = monoFont(13, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(locked ?? 'END TURN  →', buttons.x + buttons.endWidth / 2, buttons.y + buttons.height / 2);
  ctx.fillStyle = '#1b261f'; ctx.fillRect(buttons.retreatX, buttons.y, 80, buttons.height);
  ctx.strokeStyle = '#7e80604d'; ctx.lineWidth = 1; ctx.strokeRect(buttons.retreatX + 0.5, buttons.y + 0.5, 79, buttons.height - 1);
  ctx.fillStyle = '#adad96'; ctx.font = monoFont(11);
  ctx.fillText('RETREAT', buttons.retreatX + 40, buttons.y + buttons.height / 2);
  ctx.restore();
}

// --- Handoff Screen ---

export function renderHandoff(rc: RenderContext, player: Player): void {
  const { ctx, width, height } = rc;

  drawRadialGradientBg(ctx, width, height);

  const pColor = playerColor(player);
  const pLight = playerColorLight(player);

  // Shield emblem
  const shieldSize = Math.min(120, width * 0.3);
  drawShieldEmblem(ctx, width / 2, height / 2 - 40, shieldSize, pColor, pLight);

  // Pulsing glow on shield
  const pulse = 0.5 + 0.5 * Math.sin(animTime * 2);
  ctx.save();
  ctx.globalAlpha = 0.15 + pulse * 0.1;
  ctx.shadowColor = pColor;
  ctx.shadowBlur = 30 + pulse * 20;
  ctx.fillStyle = pColor;
  ctx.beginPath();
  ctx.arc(width / 2, height / 2 - 40, shieldSize * 0.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = themeFont(28, 'bold');
  drawTextWithShadow(ctx, `Pass to Player ${player}`, width / 2, height / 2 + shieldSize * 0.5, COLORS.text, 'rgba(0,0,0,0.6)', 2);

  ctx.font = themeFont(16);
  ctx.fillStyle = COLORS.textMuted;
  ctx.fillText('Tap to continue', width / 2, height / 2 + shieldSize * 0.5 + 36);
}

// --- Game Over Screen ---

export function renderGameOver(rc: RenderContext, winner: Player, reason = ''): void {
  const { ctx, width, height } = rc;

  drawRadialGradientBg(ctx, width, height);

  const pColor = playerColor(winner);
  const pLight = playerColorLight(winner);

  // Background glow in winner's color
  const glowGrad = ctx.createRadialGradient(width / 2, height / 2, 0, width / 2, height / 2, height * 0.4);
  glowGrad.addColorStop(0, `${pColor}30`);
  glowGrad.addColorStop(1, 'transparent');
  ctx.fillStyle = glowGrad;
  ctx.fillRect(0, 0, width, height);

  // Laurel wreath
  const wreathR = Math.min(80, width * 0.2);
  drawLaurelWreath(ctx, width / 2, height / 2 - 10, wreathR, COLORS.textGold);

  // VICTORY text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = themeFont(36, 'bold');
  drawTextWithShadow(ctx, 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, 'rgba(0,0,0,0.7)', 3);
  // Second shadow for depth
  drawTextWithShadow(ctx, 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, pColor + '40', 1);

  ctx.font = themeFont(22, 'bold');
  drawTextWithShadow(ctx, `Player ${winner} Wins!`, width / 2, height / 2 + 20, pLight, 'rgba(0,0,0,0.5)', 2);

  // Particle sparkle effect
  const particleCount = 12;
  for (let i = 0; i < particleCount; i++) {
    const seed = i * 137.5;
    const px = width / 2 + Math.sin(seed + animTime * 0.5) * wreathR * 1.2;
    const baseY = height / 2 + 60;
    const py = baseY - ((animTime * 30 + seed * 2) % 120);
    const alpha = Math.max(0, 1 - ((animTime * 30 + seed * 2) % 120) / 120);
    const sparkleSize = 1.5 + Math.sin(animTime * 5 + i) * 0.8;

    ctx.save();
    ctx.globalAlpha = alpha * 0.6;
    ctx.fillStyle = COLORS.textGold;
    ctx.beginPath();
    ctx.arc(px, py, sparkleSize, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Decorative line
  drawDecorativeLine(ctx, width * 0.2, height / 2 + 48, width * 0.6);

  ctx.font = themeFont(14);
  ctx.fillStyle = COLORS.textMuted;
  ctx.textAlign = 'center';
  ctx.font = monoFont(11);
  ctx.fillText(reason, width / 2, height / 2 + 70);
  ctx.fillText('Tap to play again', width / 2, height / 2 + 94);
}

// --- Scenario Select ---

export function renderScenarioSelect(rc: RenderContext, scenarios: readonly Scenario[]): void {
  const { ctx, width, height } = rc;
  drawTerrain(ctx, 0, 0, width, height);
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, '#0e1918f0'); shade.addColorStop(0.45, '#0e191884'); shade.addColorStop(1, '#0e1918db');
  ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = '#d0be8a'; ctx.font = monoFont(10, 'bold');
  ctx.fillText('A BATTLE OF WITS & WILL', width / 2, height * 0.09);
  ctx.font = themeFont(Math.min(48, width / 8), 'bold');
  drawTextWithShadow(ctx, 'IMPERIAL', width / 2, height * 0.16, '#f5e7bf', '#081311', 3);
  ctx.font = themeFont(Math.min(27, width / 15), 'bold');
  drawTextWithShadow(ctx, 'BATTLEGROUND', width / 2, height * 0.16 + 34, '#d2bc7e', '#081311', 2);
  const cardW = Math.min(360, width - 36), cardH = 80, gap = 18;
  const startY = (height - (scenarios.length * cardH + (scenarios.length - 1) * gap)) / 2 + 30;
  scenarios.forEach((scenario, i) => {
    const x = (width - cardW) / 2, y = startY + i * (cardH + gap);
    ctx.fillStyle = '#0e1b18ed'; ctx.fillRect(x, y, cardW, cardH);
    ctx.strokeStyle = '#bfa974a0'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, cardW - 1, cardH - 1);
    ctx.fillStyle = '#d7be7b'; ctx.fillRect(x, y, 3, cardH);
    drawRegiment(ctx, ['infantry', 'cavalry', 'artillery'][i] as UnitType, 1, x + 43, y + 40, 65);
    ctx.textAlign = 'left'; ctx.fillStyle = '#eee4c9'; ctx.font = themeFont(16, 'bold');
    ctx.fillText(scenario.name, x + 83, y + 27);
    ctx.fillStyle = '#a7b39d'; ctx.font = monoFont(10);
    ctx.fillText(scenario.description, x + 83, y + 49);
    ctx.fillStyle = '#c4b57e'; ctx.font = monoFont(16); ctx.textAlign = 'right'; ctx.fillText('›', x + cardW - 13, y + 28);
  });
  ctx.textAlign = 'center'; ctx.fillStyle = '#ded7b6'; ctx.font = monoFont(10);
  ctx.fillText('HOLD THE LINE. TAKE THEIR STANDARD.', width / 2, startY + 3 * (cardH + gap) + 13);
}

export function screenToScenario(rc: RenderContext, x: number, y: number, scenarioCount: number): number | null {
  const { width, height } = rc;
  const cardW = Math.min(360, width - 36);
  const cardH = 80;
  const gap = 18;
  const totalH = scenarioCount * cardH + (scenarioCount - 1) * gap;
  const startY = (height - totalH) / 2 + 30;
  const cardX = (width - cardW) / 2;

  for (let i = 0; i < scenarioCount; i++) {
    const cardY = startY + i * (cardH + gap);
    if (x >= cardX && x <= cardX + cardW && y >= cardY && y <= cardY + cardH) {
      return i;
    }
  }
  return null;
}

// --- Hit testing (preserved exactly) ---

function getReserveLayout(gridOffsetX: number, gridWidth: number, count: number, reserveHeight: number): { iconSize: number; padding: number; startX: number } {
  const iconSize = Math.min(36, reserveHeight - 8);
  const padding = count > 1 ? Math.min(12, (gridWidth - 16 - count * iconSize) / (count - 1)) : 12;
  const totalWidth = count * iconSize + Math.max(0, count - 1) * padding;
  const startX = gridOffsetX + (gridWidth - totalWidth) / 2;
  return { iconSize, padding, startX };
}

function getReserveUnitIndex(screenX: number, gridOffsetX: number, gridWidth: number, count: number, reserveHeight: number): number {
  if (count <= 0) return 0;
  const { iconSize, padding, startX } = getReserveLayout(gridOffsetX, gridWidth, count, reserveHeight);
  const relX = screenX - startX;
  const idx = Math.floor(relX / (iconSize + padding));
  return Math.max(0, Math.min(count - 1, idx));
}

export function screenToGrid(
  rc: RenderContext,
  screenX: number,
  screenY: number,
  flipped: boolean,
  reserveCounts?: { p1: number; p2: number },
  state?: GameState
): { type: 'grid'; pos: Position; unitIndex: number } | { type: 'reserve'; player: Player; unitIndex: number } | { type: 'endTurn' } | { type: 'retreat' } | null {
  const { gridOffsetX, gridOffsetY, cellSize, reserveHeight } = rc;
  const gridTop = gridOffsetY + reserveHeight;
  const gridWidth = cellSize * GRID_COLS;

  const buttons = battleButtons(rc);
  if (screenY >= buttons.y && screenY <= buttons.y + buttons.height) {
    if (screenX >= buttons.retreatX && screenX <= buttons.retreatX + 80) return { type: 'retreat' };
    if (screenX >= buttons.x && screenX <= buttons.x + buttons.endWidth) return { type: 'endTurn' };
    return null;
  }

  if (
    screenX >= gridOffsetX &&
    screenX < gridOffsetX + gridWidth &&
    screenY >= gridOffsetY &&
    screenY < gridOffsetY + reserveHeight
  ) {
    const player: Player = flipped ? 1 : 2;
    const unitIndex = getReserveUnitIndex(screenX, gridOffsetX, gridWidth, reserveCounts ? (player === 1 ? reserveCounts.p1 : reserveCounts.p2) : 0, reserveHeight);
    return { type: 'reserve', player, unitIndex };
  }

  const bottomReserveY = gridOffsetY + reserveHeight + cellSize * GRID_ROWS;
  if (
    screenX >= gridOffsetX &&
    screenX < gridOffsetX + gridWidth &&
    screenY >= bottomReserveY &&
    screenY < bottomReserveY + reserveHeight
  ) {
    const player: Player = flipped ? 2 : 1;
    const unitIndex = getReserveUnitIndex(screenX, gridOffsetX, gridWidth, reserveCounts ? (player === 1 ? reserveCounts.p1 : reserveCounts.p2) : 0, reserveHeight);
    return { type: 'reserve', player, unitIndex };
  }

  if (
    screenX >= gridOffsetX &&
    screenX < gridOffsetX + gridWidth &&
    screenY >= gridTop &&
    screenY < gridTop + cellSize * GRID_ROWS
  ) {
    const displayCol = Math.floor((screenX - gridOffsetX) / cellSize);
    const displayRow = GRID_ROWS - 1 - Math.floor((screenY - gridTop) / cellSize);

    const col = flipped ? GRID_COLS - 1 - displayCol : displayCol;
    const row = flipped ? GRID_ROWS - 1 - displayRow : displayRow;

    const cellX = screenX - gridOffsetX - displayCol * cellSize;
    const cellY = screenY - gridTop - (GRID_ROWS - 1 - displayRow) * cellSize;
    const units = state?.grid[row]?.[col]?.units ?? [];
    const layout = regimentLayout(units.length);
    let unitIndex = -1;
    let nearest = Infinity;
    layout.slice(0, units.length).forEach((slot, i) => {
      const dx = cellX / cellSize - slot.x, dy = cellY / cellSize - slot.y;
      const distance = dx * dx + dy * dy;
      if (Math.abs(dx) <= slot.size * 0.47 && Math.abs(dy) <= slot.size * 0.5 && distance < nearest) {
        nearest = distance;
        unitIndex = i;
      }
    });

    return { type: 'grid', pos: { col, row }, unitIndex };
  }

  return null;
}
