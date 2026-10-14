// src/render/screens.ts
// Full-screen canvas screens: the pass-and-play handoff, game over, and the battle select with its hit testing.
import type { Player, Scenario, UnitType } from '../types';
import { armyName } from '../feedback';
import { drawTerrain, drawRegiment } from '../art';
import {
  COLORS, themeFont, monoFont, playerColor, playerColorLight,
  drawTextWithShadow, roundRect,
  drawRadialGradientBg, drawLaurelWreath, drawShieldEmblem, drawDecorativeLine,
} from '../theme';
import { animTime, type RenderContext } from './context';

// --- Handoff Screen ---

export function renderHandoff(rc: RenderContext, player: Player, message = 'Tap to continue'): void {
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
  drawTextWithShadow(ctx, `Pass to ${player === 1 ? 'Blue' : 'Red'}`, width / 2, height / 2 + shieldSize * 0.5, COLORS.text, 'rgba(0,0,0,0.6)', 2);

  ctx.font = themeFont(16);
  ctx.fillStyle = COLORS.textMuted;
  ctx.fillText(message, width / 2, height / 2 + shieldSize * 0.5 + 36);
}

// --- Game Over Screen ---

/** The heading reads Defeat when the only local army lost; pass-and-play always celebrates the winner. */
export function renderGameOver(rc: RenderContext, winner: Player, reason = '', defeat = false): void {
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
  drawTextWithShadow(ctx, defeat ? 'DEFEAT' : 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, 'rgba(0,0,0,0.7)', 3);
  // Second shadow for depth
  drawTextWithShadow(ctx, defeat ? 'DEFEAT' : 'VICTORY', width / 2, height / 2 - 30, COLORS.textGold, pColor + '40', 1);

  ctx.font = themeFont(22, 'bold');
  drawTextWithShadow(ctx, `${armyName(winner)} wins`, width / 2, height / 2 + 20, pLight, 'rgba(0,0,0,0.5)', 2);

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

  ctx.fillStyle = COLORS.textMuted;
  ctx.textAlign = 'center';
  ctx.font = monoFont(12);
  ctx.fillText(reason, width / 2, height / 2 + 72, width - 32);
  ctx.fillText('Tap to continue', width / 2, height / 2 + 98);
}

// --- Scenario Select ---

/** Keep painted cards and their touch targets on the same responsive layout. */
function scenarioLayout(rc: RenderContext, count: number) {
  const wide = rc.width >= 900 && rc.height >= 600;
  if (wide) {
    const gap = 22, cardW = Math.min(300, (rc.width - 120 - gap * (count - 1)) / count);
    return { wide, heading: true, cardW, cardH: 252, gap, x: (rc.width - count * cardW - (count - 1) * gap) / 2,
      startY: Math.max(130, (rc.height - 252) / 2 + 10) };
  }
  const cardW = Math.min(440, rc.width - 36);
  if (rc.height < 420) {
    // Landscape phones leave little height: slim cards, shrinking (to a still legible 44px) and closing up until all
    // of them fit above the frame's bottom edge. The heading gives way only when even that is not enough.
    const bottom = 14, minH = 44, stack = (cardH: number, gap: number) => count * cardH + (count - 1) * gap;
    const heading = rc.height - bottom - 54 >= stack(minH, 4);
    const top = heading ? 54 : 16, room = rc.height - bottom - top;
    const gap = room >= stack(52, 8) ? 8 : room >= stack(minH, 6) ? 6 : 4;
    const cardH = Math.max(minH, Math.min(52, Math.floor((room - (count - 1) * gap) / count))), totalH = stack(cardH, gap);
    return { wide, heading, cardW, cardH, gap, x: (rc.width - cardW) / 2,
      startY: Math.max(top, Math.min((rc.height - totalH) / 2 + 16, rc.height - bottom - totalH)) };
  }
  const cardH = rc.height < 520 ? 64 : rc.height < 600 ? 76 : 92, gap = 12;
  const totalH = count * cardH + (count - 1) * gap;
  return { wide, heading: true, cardW, cardH, gap, x: (rc.width - cardW) / 2,
    startY: rc.height < 520 ? 84 : Math.max(104, (rc.height - totalH) / 2 + 20) };
}

export function renderScenarioSelect(rc: RenderContext, scenarios: readonly Scenario[], hovered: number | null = null): void {
  const { ctx, width, height } = rc;
  ctx.save();
  drawTerrain(ctx, 0, 0, width, height);
  const shade = ctx.createRadialGradient(width / 2, height * 0.46, 20, width / 2, height * 0.46, Math.max(width, height) * 0.7);
  shade.addColorStop(0, '#142620a0'); shade.addColorStop(0.55, '#101c1bdf'); shade.addColorStop(1, '#070f12fa');
  ctx.fillStyle = shade; ctx.fillRect(0, 0, width, height);
  const { wide, heading, cardW, cardH, gap, x: originX, startY } = scenarioLayout(rc, scenarios.length);
  // A section heading rather than a logo: the title screen owns the branding.
  ctx.strokeStyle = '#d5bd7d30'; ctx.lineWidth = 1; ctx.strokeRect(12.5, 12.5, width - 25, height - 25);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if (heading) {
    const headingY = startY - (wide ? 44 : 38);
    ctx.font = themeFont(wide ? 26 : width < 380 ? 18 : 21, 'bold');
    drawTextWithShadow(ctx, 'Choose your battle', width / 2, headingY, '#eed6a1', '#081311', 2);
    drawDecorativeLine(ctx, width / 2 - (wide ? 110 : 80), headingY + (wide ? 22 : 18), wide ? 220 : 160);
  }
  // Cards slimmer than 52px draw their two lines of text closer together.
  const squeeze = Math.min(0, cardH - 52) / 8;
  scenarios.forEach((scenario, i) => {
    const x = originX + (wide ? i * (cardW + gap) : 0);
    const y = startY + (wide ? 0 : i * (cardH + gap));
    const active = hovered === i;
    const card = ctx.createLinearGradient(x, y, x + cardW, y + cardH);
    card.addColorStop(0, active ? '#4d5540' : '#2e3c32f5'); card.addColorStop(1, '#101e1cf5');
    ctx.shadowColor = '#0007'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 5;
    ctx.fillStyle = card; roundRect(ctx, x, y, cardW, cardH, 5); ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.strokeStyle = active ? '#edce8c' : '#bfa97470'; ctx.lineWidth = 1; ctx.stroke();
    ctx.strokeStyle = '#ddc78c18'; ctx.strokeRect(x + 5.5, y + 5.5, cardW - 11, cardH - 11);
    ctx.fillStyle = '#d7be7b'; ctx.fillRect(x, y + 15, 2, cardH - 30);
    const type = ['infantry', 'cavalry', 'artillery'][i] as UnitType;
    if (wide) {
      ctx.textAlign = 'left'; ctx.font = monoFont(10); ctx.fillStyle = '#bba779';
      ctx.fillText(`0${i + 1}  /  ${['SKIRMISH', 'TACTICAL BATTLE', 'TOTAL WAR'][i]}`, x + 22, y + 25);
      // A quiet halo separates the painted miniatures from the card surface.
      const halo = ctx.createRadialGradient(x + cardW / 2, y + 100, 0, x + cardW / 2, y + 100, 95);
      halo.addColorStop(0, '#c5b77c24'); halo.addColorStop(1, '#c5b77c00');
      ctx.fillStyle = halo; ctx.fillRect(x + 12, y + 35, cardW - 24, 130);
      drawRegiment(ctx, type, 1, x + cardW / 2, y + 90, 132);
      ctx.textAlign = 'center'; ctx.fillStyle = '#f4e7c8'; ctx.font = themeFont(22, 'bold');
      ctx.fillText(scenario.name, x + cardW / 2, y + 166, cardW - 32);
      ctx.fillStyle = '#b9c2af'; ctx.font = monoFont(10);
      ctx.fillText(scenario.description, x + cardW / 2, y + 192, cardW - 32);
      ctx.strokeStyle = '#cfb37730'; ctx.beginPath(); ctx.moveTo(x + 22, y + 211); ctx.lineTo(x + cardW - 22, y + 211); ctx.stroke();
      ctx.fillStyle = active ? '#ffe2a5' : '#ceb984'; ctx.font = monoFont(10, 'bold');
      ctx.fillText('TAKE COMMAND  →', x + cardW / 2, y + 232);
    } else {
      drawRegiment(ctx, type, 1, x + 48, y + cardH / 2, Math.min(79, cardH * 1.25));
      ctx.textAlign = 'left'; ctx.fillStyle = '#f4e7c8'; ctx.font = themeFont(width < 380 ? 16 : 18, 'bold');
      ctx.fillText(scenario.name, x + 96, y + cardH / 2 - 9 - 2 * squeeze, cardW - 128);
      ctx.fillStyle = '#b4bfaa'; ctx.font = monoFont(width < 380 ? 10 : 11);
      ctx.fillText(scenario.description, x + 96, y + cardH / 2 + 15 + 4 * squeeze, cardW - 125);
      ctx.fillStyle = '#cdb782'; ctx.font = themeFont(23); ctx.textAlign = 'right'; ctx.fillText('›', x + cardW - 16, y + cardH / 2);
    }
  });
  const footerY = startY + (wide ? cardH + 24 : scenarios.length * (cardH + gap)) + (height < 520 ? 6 : 18);
  if (footerY + 30 < height) {
    drawDecorativeLine(ctx, width / 2 - 80, footerY, 160);
    ctx.textAlign = 'center'; ctx.fillStyle = '#c4c5a7'; ctx.font = monoFont(10);
    ctx.fillText('HOLD THE LINE. TAKE THEIR FLAG.', width / 2, footerY + 24);
  }
  ctx.restore();
}

export function screenToScenario(rc: RenderContext, x: number, y: number, scenarioCount: number): number | null {
  const { wide, cardW, cardH, gap, x: originX, startY } = scenarioLayout(rc, scenarioCount);
  for (let i = 0; i < scenarioCount; i++) {
    const cardX = originX + (wide ? i * (cardW + gap) : 0);
    const cardY = startY + (wide ? 0 : i * (cardH + gap));
    if (x >= cardX && x <= cardX + cardW && y >= cardY && y <= cardY + cardH) return i;
  }
  return null;
}
