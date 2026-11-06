// src/render/hud.ts
// The HUD around and over the board: status bars, the order buttons, and the forecast labels drawn on tiles.
import type { GameState, Player, SquarePreview } from '../types';
import { assaultVerb, FARMHOUSE_COVER, HILL_GUN_POWER, WOODS_COVER } from '../types';
import { WEATHER_TEXT } from '../feedback';
import { GROUND_SCALE } from '../battlefield-view';
import { canReadyDeployment } from '../deployment';
import { LOSING_TRADE, losingTrade } from '../forecast';
import { ordersLeft } from '../game-state';
import { COLORS, monoFont, playerColorLight, roundRect } from '../theme';
import { animTime, clamp, coachFocus, primaryAction, type PrimaryAction, type RenderContext } from './context';
import { barSpan, battleButtons } from './layout';

// --- Status Bar ---

/** On turn: "2 ATTACK ORDERS LEFT", or "1 + 2 RESERVE ORDERS" while reserve orders are left.
 *  Waiting: "TURN 3", plus the reserve the army still holds, which its opponent plans around.
 *  The army on turn also names the weather ("· FOG"): its bar stays in view while a regiment is selected on a phone. */
function ordersStatus(state: GameState, player: Player): string {
  const s = (n: number) => n === 1 ? '' : 'S';
  if (player !== state.currentPlayer) {
    const held = state.reserveOrders?.[player] ?? 0;
    return `TURN ${state.turnNumber}${held ? ` · ${held} RESERVE ORDER${s(held)}` : ''}`;
  }
  const { regular, reserve } = ordersLeft(state);
  const weather = state.weather ? ` · ${WEATHER_TEXT[state.weather].name.toUpperCase()}` : '';
  return (reserve ? `${regular} + ${reserve} RESERVE ORDER${s(reserve)}` : `${regular} ATTACK ORDER${s(regular)} LEFT`) + weather;
}

/** An online opponent's name, and picture once it has loaded, shown on their army's status bar in place of "RED ARMY". */
export interface ArmyBadge { name: string; picture: HTMLImageElement | null }
let armyBadges: Partial<Record<Player, ArmyBadge>> = {};
export function setArmyBadges(badges: Partial<Record<Player, ArmyBadge>>): void { armyBadges = badges; }

/** `text` cut with an ellipsis to fit `max` pixels in the current font. */
function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  const chars = [...text];
  while (chars.length > 1 && ctx.measureText(`${chars.join('')}…`).width > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

export function renderStatusBar(rc: RenderContext, state: GameState, player: Player, y: number, _flipped: boolean): void {
  const { ctx, width } = rc;
  const current = state.currentPlayer === player;
  const span = barSpan(rc, 14);
  const left = span.x, right = span.x + span.width;
  const bar = ctx.createLinearGradient(0, y, width, y);
  bar.addColorStop(0, '#101b19'); bar.addColorStop(0.5, current ? '#2d382a' : '#1d2822'); bar.addColorStop(1, '#101b19');
  ctx.fillStyle = bar; ctx.fillRect(0, y, width, rc.statusBarHeight);
  ctx.fillStyle = '#c9b17a26'; ctx.fillRect(left, y + rc.statusBarHeight - 1, right - left, 1);
  const mid = y + rc.statusBarHeight / 2;
  ctx.fillStyle = playerColorLight(player); ctx.fillRect(left, mid - 6, 5, 12);
  const status = state.phase === 'deployment' ? (current ? 'DEPLOY YOUR ARMY' : 'FORMATION HIDDEN') : ordersStatus(state, player);
  ctx.textBaseline = 'middle';
  ctx.font = monoFont(11);
  const statusWidth = ctx.measureText(status).width;
  const badge = armyBadges[player];
  let labelX = left + 13;
  const picture = badge?.picture;
  if (picture?.complete && picture.naturalWidth) {
    const size = rc.statusBarHeight - 8, cx = labelX + size / 2;
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, mid, size / 2, 0, Math.PI * 2); ctx.clip();
    ctx.drawImage(picture, labelX, mid - size / 2, size, size);
    ctx.restore();
    ctx.strokeStyle = '#c9b17a99'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, mid, size / 2, 0, Math.PI * 2); ctx.stroke();
    labelX += size + 6;
  }
  ctx.font = monoFont(12, 'bold'); ctx.textAlign = 'left';
  ctx.fillText(badge ? fitText(ctx, badge.name, right - statusWidth - 12 - labelX) : player === 1 ? 'BLUE ARMY' : 'RED ARMY', labelX, mid);
  ctx.textAlign = 'right'; ctx.fillStyle = current ? '#f3d392' : '#9da591';
  ctx.font = monoFont(11);
  ctx.fillText(status, right, mid);
}

// --- Forecast labels ---

const COMPACT_BONUS: Record<string, string> = {
  'combined-arms-2': 'CA',
  'combined-arms-3': 'CA+',
  'flanking-2': 'FL',
  'flanking-3': 'FL+',
  'cavalry-charge': 'CH',
};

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

export function renderInlinePreview(ctx: CanvasRenderingContext2D, preview: SquarePreview, x: number, y: number, cellSize: number, planned = false, rowHeight = cellSize * GROUND_SCALE): void {
  y += rowHeight - cellSize;
  if (preview.type === 'move') {
    drawBottomLabel(ctx, 'MOVE HERE', '#fff', x, y, cellSize);
  } else if (preview.type === 'attack') {
    const outcome = `${preview.casualties ?? 0} lost · ${preview.retreatCount ? 'FALL BACK' : preview.corneredCount ? 'CORNERED' : preview.shove ? preview.shove.to ? 'SHOVED' : 'SHAKEN' : 'STANDS'}`;
    // An assault that costs more than it deals says so plainly, in place of the routine "No fallback".
    const losing = losingTrade(preview);
    const fallback = [preview.retreatCount && `${preview.retreatCount} fall back`, preview.corneredCount && `${preview.corneredCount} cornered`,
      preview.shove && (preview.shove.to ? 'shoved' : 'shaken')].filter(Boolean).join(' · ');
    // Once attackers are chosen, the target itself says how to carry the assault out; the main button carries the warning
    // then, unless its label is taken by another one (a reserve order).
    const lines = planned ? [...preview.pools?.length && primaryAction?.ready ? [`TAP TO ${assaultVerb(preview.pools.map(p => p.type))}`] : [], outcome]
      : [`${preview.healthDamage ?? 0} dmg · ${preview.casualties ?? 0} lost`, ...fallback ? [fallback] : losing ? [] : ['No fallback']];
    // Guns firing from the far end of the column are told the shot is weak: they hit hardest two tiles out.
    const longGuns = !!preview.pools?.length && preview.pools.every(p => p.type === 'artillery' && (p.distance ?? 0) >= 3);
    const note = longGuns ? 'Long range: weak'
      : preview.bonuses?.includes('cavalry-charge') ? 'Charge +6 dmg'
      : preview.terrainNotes?.some(n => n.startsWith('Woods')) ? `Cover −${WOODS_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Farmhouse')) ? `Cover −${FARMHOUSE_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Dug in')) ? `Dug in −${WOODS_COVER} dmg`
      : preview.terrainNotes?.some(n => n.startsWith('Hill')) ? `Hill +${HILL_GUN_POWER} dmg`
      : preview.bonuses?.some(b => b.startsWith('flanking')) ? 'Flanking bonus' : '';
    // Failing to break the tile draws return fire.
    const consequence = preview.returnLosses ? `RETURN FIRE −${preview.returnLosses}`
      : preview.returnDamage ? `RETURN FIRE ${preview.returnDamage} DMG` : '';
    if (consequence) lines.push(consequence);
    if (losing && !(planned && primaryAction?.label.endsWith(LOSING_TRADE))) lines.push(LOSING_TRADE);
    if (note && !planned && !consequence) lines.push(note);
    // Lines far too wide for the tile split at their separators while the rows still fit its height;
    // the rest shrink to 9px before fillText squeezes them.
    let fontSize = Math.max(9, Math.min(11, cellSize / 10));
    ctx.font = monoFont(fontSize, 'bold');
    const limit = cellSize - 10;
    const fits = (line: string) => ctx.measureText(line).width * 9 / fontSize <= limit * 1.15;
    const whole = lines.map((text, i) => ({ text, headline: i === 0 }));
    const split = lines.flatMap((line, i) => (fits(line) ? [line] : line.split(' · ')).map(text => ({ text, headline: i === 0 })));
    const rows = split.length * 12 + 4 <= rowHeight - 4 ? split : whole;
    const widest = Math.max(...rows.map(row => ctx.measureText(row.text).width));
    if (widest > limit) fontSize = Math.max(9, fontSize * limit / widest);
    const h = rows.length * (fontSize + 3) + 4;
    ctx.fillStyle = losing ? '#3d1712ee' : '#17211aee'; ctx.fillRect(x + 3, y + cellSize - h - 2, cellSize - 6, h);
    ctx.font = monoFont(fontSize, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    rows.forEach((row, i) => {
      ctx.fillStyle = row.text === LOSING_TRADE ? '#ff9a7a' : row.text.startsWith('RETURN FIRE') ? '#ffb9a0' : row.headline ? '#fff1ca' : '#ddc898';
      ctx.fillText(row.text, x + cellSize / 2, y + cellSize - h + i * (fontSize + 3), limit);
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

// --- Buttons ---

export function renderButtons(rc: RenderContext, state: GameState, locked: string | null = null, endTurnReady = false): void {
  const { ctx } = rc;
  const buttons = battleButtons(rc);
  ctx.save();
  const primary = !locked && state.phase === 'playing' ? primaryAction : null;
  if (primary) renderPrimaryButton(rc, primary, buttons);
  else {
    if (locked || (state.phase === 'deployment' && !canReadyDeployment(state))) ctx.globalAlpha = 0.55;
    const brass = ctx.createLinearGradient(0, buttons.y, 0, buttons.y + buttons.height);
    brass.addColorStop(0, '#ead6a1'); brass.addColorStop(1, '#b49a62');
    ctx.fillStyle = brass; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, buttons.height);
    ctx.fillStyle = '#e7d2a3'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, 2);
    ctx.fillStyle = '#796746'; ctx.fillRect(buttons.x, buttons.y + buttons.height - 3, buttons.endWidth, 3);
    const ready = endTurnReady && !locked && state.phase === 'playing';
    if (ready) {
      // Every order is given: the end-turn button glows to draw the eye.
      ctx.save();
      ctx.globalAlpha = 0.18 + 0.22 * (0.5 + 0.5 * Math.sin(animTime * 4));
      ctx.fillStyle = '#fff6d8'; ctx.fillRect(buttons.x, buttons.y, buttons.endWidth, buttons.height);
      ctx.globalAlpha = 0.6 + 0.4 * Math.sin(animTime * 4);
      ctx.strokeStyle = '#ffe9a8'; ctx.lineWidth = 2; ctx.strokeRect(buttons.x - 1, buttons.y - 1, buttons.endWidth + 2, buttons.height + 2);
      ctx.restore();
    }
    ctx.fillStyle = '#19231c'; ctx.font = monoFont(13, 'bold'); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const readyLabel = 'ORDERS GIVEN · END TURN  →';
    const label = locked ?? (state.phase === 'deployment' ? 'READY  →'
      : ready && ctx.measureText(readyLabel).width + 24 <= buttons.endWidth ? readyLabel : 'END TURN  →');
    // The max widths squeeze a label slightly on the narrowest phones instead of letting it run past its button.
    ctx.fillText(label, buttons.x + buttons.endWidth / 2, buttons.y + buttons.height / 2, buttons.endWidth - 12);
  }
  ctx.globalAlpha = locked ? 0.55 : 1;
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (buttons.quickWidth) {
    ctx.fillStyle = '#304437'; ctx.fillRect(buttons.quickX, buttons.y, buttons.quickWidth, buttons.height);
    ctx.strokeStyle = '#b7bf8e80'; ctx.lineWidth = 1;
    ctx.strokeRect(buttons.quickX + 0.5, buttons.y + 0.5, buttons.quickWidth - 1, buttons.height - 1);
    ctx.fillStyle = '#e9dfc6'; ctx.font = monoFont(11);
    ctx.fillText('QUICK FORMATION', buttons.quickX + buttons.quickWidth / 2, buttons.y + buttons.height / 2, buttons.quickWidth - 10);
  }
  if (buttons.retreatWidth) {
    ctx.fillStyle = '#1b261f'; ctx.fillRect(buttons.retreatX, buttons.y, 80, buttons.height);
    ctx.strokeStyle = '#7e80604d'; ctx.lineWidth = 1; ctx.strokeRect(buttons.retreatX + 0.5, buttons.y + 0.5, 79, buttons.height - 1);
    ctx.fillStyle = '#adad96'; ctx.font = monoFont(11);
    ctx.fillText(state.phase === 'deployment' ? 'RESET' : coachFocus?.exitLabel ? 'EXIT' : 'CONCEDE', buttons.retreatX + 40, buttons.y + buttons.height / 2, 70);
  }
  ctx.restore();
}

/** The main button while an order is lined up: battle-red when it will fire, dark and still when it costs more than it
 *  gains, dimmed while attackers are still missing. */
function renderPrimaryButton(rc: RenderContext, action: PrimaryAction, buttons: ReturnType<typeof battleButtons>): void {
  const { ctx } = rc;
  const { x, y, endWidth: w, height: h } = buttons;
  ctx.save();
  if (!action.ready) ctx.globalAlpha = 0.6;
  const fill = ctx.createLinearGradient(0, y, 0, y + h);
  fill.addColorStop(0, action.warn ? '#8e3a2c' : action.ready ? '#e2804f' : '#8a6a52'); fill.addColorStop(1, action.warn ? '#541b14' : action.ready ? '#a8432a' : '#5d4637');
  ctx.fillStyle = fill; ctx.fillRect(x, y, w, h);
  ctx.fillStyle = '#ffd2a866'; ctx.fillRect(x, y, w, 2);
  ctx.fillStyle = '#5a2216'; ctx.fillRect(x, y + h - 3, w, 3);
  if (action.ready && !action.warn) {
    ctx.save();
    ctx.globalAlpha = 0.5 + 0.5 * Math.sin(animTime * 5);
    ctx.strokeStyle = '#ffd9a0'; ctx.lineWidth = 2; ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
    ctx.restore();
  }
  ctx.fillStyle = '#fff4e2'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.shadowColor = '#0008'; ctx.shadowBlur = 3;
  // Narrow landscape boards leave little room: prefer the full label, then the short one, shrinking before clipping.
  const fits = (text: string, size: number) => { ctx.font = monoFont(size, 'bold'); return ctx.measureText(text).width + 12 <= w; };
  const [text, size] = ([[action.label, 14], [action.label, 12], [action.short, 14], [action.short, 12], [action.short, 10]] as const)
    .find(([t, s]) => fits(t, s)) ?? [action.short, 9];
  ctx.font = monoFont(size, 'bold');
  ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  ctx.fillText(text, x + w / 2, y + h / 2);
  ctx.restore();
}
