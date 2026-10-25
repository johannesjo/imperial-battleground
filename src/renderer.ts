// src/renderer.ts
// Public entry point for canvas rendering; the drawing code lives in src/render/.
export {
  animTime, setAnimTime, setBarOrders, setCoachFocus, setPrimaryAction, pixelRatio,
  LANDSCAPE_PHONE_QUERY, PHONE_QUERY, createRenderContext,
} from './render/context';
export type { CoachFocus, PrimaryAction, RenderContext } from './render/context';
export { render } from './render/battle';
export { battleButtons, upperStrip, reserveUnitLayout, screenToGrid } from './render/layout';
export { renderHandoff, renderGameOver, renderScenarioSelect, screenToScenario } from './render/screens';
export { setArmyBadges } from './render/hud';
export type { ArmyBadge } from './render/hud';
