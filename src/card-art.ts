import { drawRegiment, type RegimentFlair } from './art';
import { roundRect } from './theme';
import { CARD_POWER, HORDE_ARMIES, HORDE_COMMANDERS, type HordeArmyId, type HordeCommanderId } from './horde';
import { CANISTER_POWER, type Player, type UnitType, type Weather } from './types';

export interface CardPicture {
  readonly regiments: ReadonlyArray<{ type: UnitType; strength?: number; flair?: RegimentFlair }>;
  /** A short gold seal naming the gain, so the card reads at a glance. */
  readonly badge?: string;
  readonly owner?: Player;
}

const PICTURES: Record<string, CardPicture> = {
  'infantry-power': { regiments: [{ type: 'infantry' }], badge: `+${CARD_POWER} ⚔` },
  'cavalry-power': { regiments: [{ type: 'cavalry' }], badge: `+${CARD_POWER} ⚔` },
  'artillery-power': { regiments: [{ type: 'artillery' }], badge: `+${CARD_POWER} ⚔` },
  figures: { regiments: [{ type: 'infantry', strength: 5 }], badge: '+1 ♟' },
  'infantry-reinforcements': { regiments: [{ type: 'infantry' }, { type: 'infantry' }], badge: '+2' },
  'combined-reinforcements': { regiments: [{ type: 'cavalry' }, { type: 'artillery' }], badge: '+2' },
  'artillery-reinforcements': { regiments: [{ type: 'artillery' }, { type: 'artillery' }], badge: '+2' },
  orders: { regiments: [{ type: 'infantry' }, { type: 'cavalry' }], badge: '+1 ✉' },
  'guard-cavalry': { regiments: [{ type: 'cavalry', flair: 'guard' }], badge: '♛' },
  'conscript-reinforcements': { regiments: [{ type: 'infantry', strength: 1 }, { type: 'infantry', strength: 1 }, { type: 'infantry', strength: 1 }], badge: '+3' },
  barrage: { regiments: [{ type: 'artillery' }, { type: 'artillery' }], badge: '+2 ✉' },
  canister: { regiments: [{ type: 'artillery' }], badge: `${CANISTER_POWER} ⚔` },
};

/** Commanders show their starting army; the seal follows their rules, so it stays true when they change. */
const COMMANDER_REGIMENTS: Record<HordeCommanderId, CardPicture['regiments']> = {
  drillmaster: [{ type: 'infantry' }, { type: 'cavalry' }, { type: 'artillery' }],
  cavalry: [{ type: 'cavalry' }, { type: 'infantry' }, { type: 'cavalry' }],
  gunner: [{ type: 'artillery' }, { type: 'infantry' }, { type: 'artillery' }],
  levy: [{ type: 'infantry', strength: 1 }, { type: 'infantry', strength: 1 }, { type: 'infantry', strength: 1 }],
  guard: [{ type: 'cavalry', flair: 'guard' }, { type: 'infantry' }, { type: 'artillery' }],
};

function commanderPicture(id: HordeCommanderId): CardPicture | undefined {
  const commander = HORDE_COMMANDERS[id], regiments = COMMANDER_REGIMENTS[id];
  if (!commander || !regiments) return undefined;
  const power = Math.max(0, ...Object.values(commander.power ?? {}));
  const badge = commander.army.some(unit => unit.guard) ? '♛' : commander.canister ? `${CANISTER_POWER} ⚔` : power ? `+${power} ⚔`
    : commander.conscripts ? `×${commander.army.filter(unit => unit.type === 'infantry').length}` : undefined;
  return { regiments, ...badge ? { badge } : {} };
}

const WIDTH = 200, HEIGHT = 84;

function paint(picture: CardPicture): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.className = 'card-art';
  canvas.setAttribute('aria-hidden', 'true');
  const ratio = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = WIDTH * ratio; canvas.height = HEIGHT * ratio;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  ctx.scale(ratio, ratio);
  // A soft pool of light keeps the miniatures off the card's dark ground.
  // Squashed into an ellipse so it fades out before reaching the canvas edges.
  ctx.save();
  ctx.translate(WIDTH / 2, HEIGHT * 0.55); ctx.scale(1, HEIGHT / WIDTH);
  const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, WIDTH * 0.48);
  halo.addColorStop(0, '#d7be7b30'); halo.addColorStop(1, '#d7be7b00');
  ctx.fillStyle = halo; ctx.fillRect(-WIDTH / 2, -WIDTH / 2, WIDTH, WIDTH);
  ctx.restore();
  const count = picture.regiments.length, size = count > 2 ? 62 : count > 1 ? 74 : 86;
  picture.regiments.forEach(({ type, strength = 3, flair }, i) => {
    const x = WIDTH * (i + 1) / (count + 1);
    drawRegiment(ctx, type, picture.owner ?? 1, x, HEIGHT * 0.58, size, picture.owner === 2 ? 'east' : 'west', strength,
      undefined, undefined, undefined, flair);
  });
  if (picture.badge) {
    ctx.font = 'bold 15px Cinzel, serif';
    const w = Math.max(30, ctx.measureText(picture.badge).width + 16), h = 24, x = WIDTH - w - 4, y = 4;
    ctx.fillStyle = '#20271ee6'; ctx.strokeStyle = '#ffd36e'; ctx.lineWidth = 1.5;
    roundRect(ctx, x, y, w, h, h / 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#ffe1a0'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(picture.badge, x + w / 2, y + h / 2 + 1);
  }
  return canvas;
}

/** A small painted scene of regiments, such as the tutorial's closing illustration. */
export const regimentArt = (picture: CardPicture): HTMLCanvasElement => paint(picture);

/** The regiments an upgrade card grants or strengthens. */
export function upgradeArt(id: string): HTMLCanvasElement | undefined {
  const picture = id.startsWith('commander-') ? commanderPicture(id.slice(10) as HordeCommanderId) : PICTURES[id];
  return picture && paint(picture);
}

/** The enemy army waiting at the end of a route, in red. */
export function enemyArt(army: HordeArmyId): HTMLCanvasElement {
  const pattern = HORDE_ARMIES[army].pattern;
  const native = HORDE_ARMIES[army].braves;
  return paint({ owner: 2, regiments: pattern.slice(0, 3).map(type => ({ type, ...native && type === 'cavalry' ? { flair: 'native' as const } : {} })) });
}

/** Small line icons for the weather, drawn in the text's colour: drifting mist, a rain cloud, a puddle in churned mud. */
const WEATHER_ICONS: Record<Weather, string> = {
  fog: '<path d="M3 7c2-1.6 4-1.6 6 0s4 1.6 6 0 3-1.2 3-1.2M2 11.5c2-1.6 4-1.6 6 0s4 1.6 6 0 4-1.6 4-1.6M4 16c2-1.6 4-1.6 6 0s4 1.6 6 0"/>',
  rain: '<path d="M6 11.5h8.5a3.5 3.5 0 0 0 .2-7 5 5 0 0 0-9.4 1.3A2.9 2.9 0 0 0 6 11.5z"/><path d="M7.5 14l-1.2 3M11 14l-1.2 3M14.5 14l-1.2 3"/>',
  mud: '<ellipse cx="10" cy="13.5" rx="7.5" ry="3"/><path d="M6.5 13.2c1.5-.9 4-.9 6 .2"/><circle cx="4.5" cy="7.5" r="1.2"/><circle cx="14.5" cy="6" r="1.6"/><circle cx="10" cy="4" r=".9"/>',
};

export function weatherIcon(weather: Weather): HTMLElement {
  const icon = document.createElement('i');
  icon.className = 'weather-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.innerHTML = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${WEATHER_ICONS[weather]}</svg>`;
  return icon;
}
