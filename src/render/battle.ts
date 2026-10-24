// src/render/battle.ts
// The battle screen draw pass: composes board, troops, previews, effects and HUD in order, plus the tutorial coach outlines.
import type { GameState, Position, SquarePreview, Unit } from '../types';
import { animatedTroops, troopPoses, troopFacing } from '../battle-animation';
import type { BattleAnimation, TroopPose } from '../battle-animation';
import { boardToScreen, screenToBoard } from '../battlefield-view';
import { sortedReserve } from '../game-state';
import { enemyControl, feinting, forcedMarch, isFast } from '../rules';
import type { MoveForecast } from '../forecast';
import { defenceOrder, isNative } from '../combat';
import { regimentBounds, regimentLayout } from '../art';
import { COLORS, themeFont, drawTextWithShadow, roundRect, drawRadialGradientBg } from '../theme';
import { animTime, coachFocus, type CoachFocus, type RenderContext } from './context';
import { battleButtons, gridCellScreen, reserveUnitLayout } from './layout';
import { renderCellLabels, renderFlags, renderGround, renderPinnedTag, renderStandToCover, renderStandToTags } from './board';
import { renderFiringPreview, renderReserve, renderRetreatPreview, renderTroops } from './troops';
import { renderBattleEffects } from './effects';
import { renderButtons, renderInlinePreview, renderStatusBar } from './hud';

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
  computerRunning = false,
  movePreview: MoveForecast | null = null,
  assaultCandidates: string[] = [],
  endTurnReady = false
): void {
  const { ctx, width, height } = rc;

  // Radial gradient background
  drawRadialGradientBg(ctx, width, height);

  const topPlayer: 1 | 2 = flipped ? 1 : 2;
  const bottomPlayer: 1 | 2 = flipped ? 2 : 1;
  renderStatusBar(rc, state, topPlayer, 0, flipped);
  renderStatusBar(rc, state, bottomPlayer, height - rc.buttonBarHeight - rc.statusBarHeight, flipped);

  const topReserveY = rc.gridOffsetY;
  const bottomReserveY = rc.gridOffsetY + rc.reserveHeight + rc.cellSize * rc.rows * rc.groundScale;


  const gridTop = rc.gridOffsetY + rc.reserveHeight;
  // While one of your regiments on the field is selected, show the enemy line: the ground it holds and what that means for them.
  const selectedField = state.phase === 'playing' && !animation && !computerRunning && !plannedTarget && selectedSquares.length > 0
    ? state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer && selectedUnitIds.includes(u.id)).map(unit => ({ unit, pos: sq.position })))
    : [];
  const control = selectedField.length ? enemyControl(state, state.currentPlayer) : [];
  const held = (pos: Position) => control.some(p => p.col === pos.col && p.row === pos.row);
  const canMove = (u: Unit) => !u.hasMoved && (!u.hasAttacked || feinting(state, u));
  // A two-tile move ends where it enters held ground.
  const halts = selectedField.some(({ unit }) => canMove(unit) && (isFast(unit) || forcedMarch(state, unit))) ? validMoves.filter(held) : [];
  // Regiments on held ground that could still move are pinned; native troops never are.
  const pinned = selectedField.filter(({ unit, pos }) => canMove(unit) && !isNative(unit) && held(pos)).map(({ pos }) => pos);
  const pinnedFrom = pinned.length && pinned.every(p => p.col === pinned[0]!.col && p.row === pinned[0]!.row) ? pinned[0]! : null;
  // Move arrows point away from the tile the selection stands on, or else from the one tile it is pinned on.
  const origins = selectedField.map(({ pos }) => pos);
  const moveFrom = origins.length && origins.every(p => p.col === origins[0]!.col && p.row === origins[0]!.row) ? origins[0]! : pinnedFrom;
  // The enemy line is marked only where it touches the selection: the tiles it stands on or may move to.
  const nearby = control.filter(p => [...origins, ...validMoves].some(q => q.col === p.col && q.row === p.row));
  renderGround(rc, state, plannedTarget ? [] : validMoves, plannedTarget ? [plannedTarget] : validAttacks, flipped,
    nearby.length ? { control: nearby, halts } : null, moveFrom);
  renderCellLabels(rc, state, flipped, plannedTarget || animation ? [] : validMoves);
  if (state.openField) renderStandToCover(rc, state, flipped);
  if (movePreview && !animation) {
    const points = movePreview.route.map(p => boardToScreen(rc, (flipped ? rc.cols - 1 - p.col : p.col) + 0.5, (flipped ? p.row : rc.rows - 1 - p.row) + 0.5));
    ctx.save(); ctx.strokeStyle = ctx.fillStyle = movePreview.exposed || movePreview.volley ? '#f5b277' : '#d1ecc0'; ctx.lineWidth = 3;
    ctx.setLineDash([6, 5]); ctx.beginPath();
    points.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)); ctx.stroke(); ctx.setLineDash([]);
    const end = points.at(-1)!, previous = points.at(-2);
    if (previous) {
      ctx.save(); ctx.translate(end.x, end.y); ctx.rotate(Math.atan2(end.y - previous.y, end.x - previous.x));
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-11, -6); ctx.lineTo(-11, 6); ctx.closePath(); ctx.fill(); ctx.restore();
    }
    ctx.restore();
  }
  renderFlags(rc, gridTop, flipped);
  const reserveStarts = new Map<string, TroopPose>();
  const entering = animation ? new Set(animation.after.grid.flat().flatMap(sq => sq.units.map(u => u.id))) : new Set<string>();
  const reserveState = animation && !animation.attack ? animation.before : state;
  for (const top of [true, false]) {
    const player = top ? topPlayer : bottomPlayer;
    const reserve = sortedReserve(reserveState, player);
    if (animation) for (const slot of reserveUnitLayout(rc, reserve.length, top)) {
      const unit = reserve[slot.index]!;
      const point = screenToBoard(rc, slot.x, slot.y);
      reserveStarts.set(unit.id, { unit, ...point, size: slot.size / (rc.cellSize * rc.unitScale), opacity: 1, facing: top ? 'south' : 'north' });
    }
    renderReserve(rc, reserveState, player, top ? topReserveY : bottomReserveY, selectedUnitIds, entering, animation && !animation.attack ? state : undefined, animationProgress);
  }
  const poses = animation ? animatedTroops(animation, animationProgress, flipped, reserveStarts) : [...troopPoses(state, flipped).values()];
  if (!animation && plannedTarget) {
    const tx = (flipped ? rc.cols - 1 - plannedTarget.col : plannedTarget.col) + 0.5;
    const ty = (flipped ? plannedTarget.row : rc.rows - 1 - plannedTarget.row) + 0.5;
    for (const pose of poses) if (squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`)?.pools?.some(p => p.unitId === pose.unit.id)) {
      pose.facing = troopFacing(tx - pose.x, ty - pose.y, pose.facing);
    }
  }
  const targetPreview = plannedTarget ? squarePreviews.get(`${plannedTarget.col},${plannedTarget.row}`) : undefined;
  if (targetPreview && !animation) for (const ghost of targetPreview.retreatGhosts ?? []) {
    // Make room in the forecast formation so incoming ghosts do not overlap its occupants.
    const layout = regimentLayout(ghost.formationSize);
    state.grid[ghost.to.row]![ghost.to.col]!.units.forEach((unit, index) => {
      const pose = poses.find(p => p.unit.id === unit.id), slot = layout[index];
      if (pose && slot) {
        pose.x = (flipped ? rc.cols - 1 - ghost.to.col : ghost.to.col) + slot.x;
        pose.y = (flipped ? ghost.to.row : rc.rows - 1 - ghost.to.row) + slot.y;
      }
    });
  }
  const frontId = plannedTarget ? defenceOrder(state.grid[plannedTarget.row]![plannedTarget.col]!.units)[0]?.id : undefined;
  if (targetPreview && plannedTarget && !animation) renderFiringPreview(rc, poses, targetPreview, plannedTarget, flipped);
  renderTroops(rc, poses, gridTop, selectedUnitIds, flipped, animation ? undefined : targetPreview, frontId, animation ? [] : assaultCandidates, state.cards?.feint);
  if (targetPreview && !animation) renderRetreatPreview(rc, poses, targetPreview, flipped);
  if (pinnedFrom) renderPinnedTag(rc, pinnedFrom, flipped);
  if (state.openField && !animation) renderStandToTags(rc, state, flipped);
  // The tutorial outline goes under the forecast labels so it never hides their numbers.
  if (coachFocus && !animation) renderCoachFocus(rc, coachFocus, flipped, poses);
  for (const [key, preview] of squarePreviews) {
    const [col, row] = key.split(',').map(Number);
    if (plannedTarget && (col !== plannedTarget.col || row !== plannedTarget.row)) continue;
    const pos = gridCellScreen(rc, { col: col!, row: row! }, gridTop, flipped);
    renderInlinePreview(ctx, preview, pos.x, pos.y, rc.cellSize * (0.9 + 0.1 * ((flipped ? row! : rc.rows - 1 - row!) + 0.5) / rc.rows), !!plannedTarget && col === plannedTarget.col && row === plannedTarget.row, rc.cellSize * rc.groundScale);
  }




  if (animation?.attack) renderBattleEffects(rc, animation, animationProgress, gridTop, flipped, poses);

  // Deployment hint when board is empty and current player has reserve units
  const currentReserve = state.currentPlayer === 1 ? state.p1Reserve : state.p2Reserve;
  const hasUnitsOnGrid = state.grid.some(row =>
    row.some(sq => sq.units.some(u => u.owner === state.currentPlayer))
  );
  if (!hasUnitsOnGrid && currentReserve.length > 0 && !animation && selectedUnitIds.length === 0 && !coachFocus) {
    const gridCenterX = rc.gridOffsetX + (rc.cellSize * rc.cols) / 2;
    const gridCenterY = gridTop + (rc.cellSize * rc.rows * rc.groundScale) / 2;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Background panel
    const panelW = Math.min(300, width - 40);
    const panelH = 62;
    ctx.fillStyle = '#14231ef2';
    roundRect(ctx, gridCenterX - panelW / 2, gridCenterY - panelH / 2, panelW, panelH, 8);
    ctx.fill();
    ctx.strokeStyle = '#cbb27c80'; ctx.lineWidth = 1; ctx.stroke();

    // Scale with the panel so narrow screens keep a margin around the text.
    const hintSize = Math.min(16, panelW / 18.5);
    ctx.font = themeFont(hintSize, 'bold');
    drawTextWithShadow(ctx, 'Tap a regiment in your reserve', gridCenterX, gridCenterY - 12, COLORS.text);
    ctx.font = themeFont(hintSize - 2);
    ctx.fillStyle = COLORS.textMuted;
    ctx.fillText('then tap your home row to deploy', gridCenterX, gridCenterY + 14, panelW - 16);

    ctx.restore();
  }

  renderButtons(rc, state, animation ? 'RESOLVING…' : computerRunning ? 'ENEMY TURN' : null, endTurnReady);
}

/** Pulsing gold outlines with a bobbing pointer on whatever the tutorial asks the player to tap. */
function renderCoachFocus(rc: RenderContext, focus: CoachFocus, flipped: boolean, poses: TroopPose[]): void {
  const { ctx } = rc;
  const pulse = 0.5 + 0.5 * Math.sin(animTime * 4);
  const outline = (corners: Array<{ x: number; y: number }>, pointer: boolean) => {
    ctx.save();
    ctx.beginPath();
    corners.forEach((p, i) => i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y));
    ctx.closePath();
    ctx.shadowColor = '#ffd36e'; ctx.shadowBlur = 10 + pulse * 10;
    ctx.strokeStyle = `rgba(255, 216, 120, ${0.65 + pulse * 0.35})`; ctx.lineWidth = 2.5 + pulse * 1.5;
    ctx.setLineDash([10, 6]); ctx.lineDashOffset = -animTime * 18; ctx.stroke();
    ctx.restore();
    if (!pointer) return;
    const x = (corners[0]!.x + corners[1]!.x) / 2, y = corners[0]!.y - 14 + pulse * 6;
    ctx.save();
    ctx.shadowColor = '#000a'; ctx.shadowBlur = 6;
    ctx.fillStyle = '#ffd877'; ctx.strokeStyle = '#3b2f17'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(x, y + 12); ctx.lineTo(x - 10, y); ctx.lineTo(x - 4, y); ctx.lineTo(x - 4, y - 9);
    ctx.lineTo(x + 4, y - 9); ctx.lineTo(x + 4, y); ctx.lineTo(x + 10, y); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  };
  // Individual regiments, so the right one is tapped on a crowded tile.
  for (const pose of poses) if (focus.units?.includes(pose.unit.id)) {
    const { unit } = pose;
    const { x: cx, y: cy } = boardToScreen(rc, pose.x, pose.y);
    const b = regimentBounds(unit.type, unit.owner, pose.size * rc.cellSize * rc.unitScale, pose.facing, unit.level, unit.square);
    const left = Math.round(cx) + b.left - 6, top = Math.round(cy) + b.top - 6, right = Math.round(cx) + b.right + 6, bottom = Math.round(cy) + b.bottom + 6;
    outline([{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }], true);
  }
  const inset = 0.05;
  for (const tile of focus.tiles) {
    const x = flipped ? rc.cols - 1 - tile.col : tile.col, y = flipped ? tile.row : rc.rows - 1 - tile.row;
    outline([[x + inset, y + inset], [x + 1 - inset, y + inset], [x + 1 - inset, y + 1 - inset], [x + inset, y + 1 - inset]]
      .map(([bx, by]) => boardToScreen(rc, bx!, by!)), true);
  }
  if (focus.reserve) {
    const depth = rc.reserveHeight / (rc.cellSize * rc.groundScale);
    outline([[0.04, rc.rows + 0.08], [rc.cols - 0.04, rc.rows + 0.08], [rc.cols - 0.04, rc.rows + depth - 0.08], [0.04, rc.rows + depth - 0.08]]
      .map(([bx, by]) => boardToScreen(rc, bx!, by!)), true);
  }
  if (focus.endTurn) {
    const b = battleButtons(rc);
    outline([{ x: b.x - 3, y: b.y - 3 }, { x: b.x + b.endWidth + 3, y: b.y - 3 }, { x: b.x + b.endWidth + 3, y: b.y + b.height + 3 }, { x: b.x - 3, y: b.y + b.height + 3 }], false);
  }
}
