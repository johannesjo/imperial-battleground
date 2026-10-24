// src/cards.ts
// Command Cards: an optional variant for Solo, Pass & Play and ordinary Horde runs, never online, ranked or the Daily March. Each army keeps a
// hand of up to three cards drawn from a shared deck, whose order comes from a seed stored in the battle,
// and may play one per turn beside its usual orders. Cards stay in hand between turns, so a Volley can be
// saved for the big attack; but each turn the army draws one, and a full hand drops its oldest card, so
// a hand left unplayed turns over in three turns.
import type { CardId, CardState, GameState, GridRow, Player, Position, Unit } from './types';
import { getSquare } from './game-state';
import { getValidMoves } from './rules';
import { TERRAIN_COVER, WOODS_COVER } from './types';
import { seeded } from './random';

export type { CardId } from './types';

/** Extra damage per figure on the next attack after a Volley. */
export const VOLLEY_POWER = 8;
/** Most cards in a hand, and copies of each card in one pass through the deck. */
export const HAND_SIZE = 3;
export const DECK_COPIES = 3;

/** What a card asks for when played: nothing, one of your regiments, or one of your tiles. */
export type CardTarget = 'none' | 'regiment' | 'tile';

export interface CardInfo {
  readonly name: string;
  /** A few words for the card face. */
  readonly short: string;
  /** One line for the rules note and the card's details. */
  readonly text: string;
  readonly target: CardTarget;
}

export const CARDS: Record<CardId, CardInfo> = {
  march: { name: 'Forced March', short: 'Musketeers move 2', text: 'One musketeer regiment may move two tiles this turn.', target: 'regiment' },
  rally: { name: 'Rally', short: 'Clear shaken', text: 'Your shaken regiments recover and may attack this turn.', target: 'none' },
  volley: { name: 'Volley', short: `+${VOLLEY_POWER} per figure`, text: `Your next attack this turn deals +${VOLLEY_POWER} damage per figure.`, target: 'none' },
  'dig-in': { name: 'Dig In', short: 'Cover on a tile', text: 'One tile you hold gets woods cover (−6 per shot) until your next turn.', target: 'tile' },
  feint: { name: 'Feint', short: 'Move after attack', text: 'One regiment may still move after attacking this turn.', target: 'regiment' },
  orders: { name: 'Extra Orders', short: '+1 attack order', text: '+1 attack order this turn.', target: 'none' },
};
export const CARD_IDS = Object.keys(CARDS) as CardId[];
const DECK_SIZE = CARD_IDS.length * DECK_COPIES;

/** A fresh deck for a battle with Command Cards. Blue, moving first, is dealt a full hand; Red is dealt one
 *  card fewer and draws the last on its first turn, like every turn after. */
export function withCards<T extends GameState>(state: T, seed: number): T {
  seed >>>= 0;
  const deal = (from: number, count: number) => Array.from({ length: count }, (_, i) => deckCard(seed, from + i));
  return { ...state, cards: { seed, drawn: 2 * HAND_SIZE - 1, hands: { 1: deal(0, HAND_SIZE), 2: deal(HAND_SIZE, HAND_SIZE - 1) } } };
}

/** The deck is reshuffled from the seed on every pass, so the card at any position is fixed by the seed alone. */
export function deckCard(seed: number, index: number): CardId {
  const pass = Math.floor(index / DECK_SIZE);
  const random = seeded((seed + Math.imul(pass + 1, 0x9e3779b9)) >>> 0);
  const deck = CARD_IDS.flatMap(id => Array<CardId>(DECK_COPIES).fill(id));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [deck[i], deck[j]] = [deck[j]!, deck[i]!];
  }
  return deck[index % DECK_SIZE]!;
}

/** An army's hand, oldest card first; by default the side to move's. */
export function hand(state: GameState, player: Player = state.currentPlayer): readonly CardId[] {
  return state.cards?.hands[player] ?? [];
}

/** Whether the card in `slot` is dropped at the start of its army's next turn if the army plays no card
 *  this turn: the oldest card of a full hand. */
export function cardExpiring(state: GameState, slot: number): boolean {
  return slot === 0 && hand(state).length >= HAND_SIZE && !state.cards?.played;
}

/** The card played this turn, if any. */
export function playedCard(state: GameState): CardId | null {
  const played = state.cards?.played;
  return played ? hand(state)[played.slot] ?? null : null;
}

/** Turn over: the card played leaves its hand, and the next side draws one, dropping its oldest card if
 *  its hand is full. Dig In lasts until its army's next turn. */
export function nextTurnCards(cards: CardState | undefined, next: Player): CardState | undefined {
  if (!cards) return undefined;
  const ended: Player = next === 1 ? 2 : 1;
  const kept = cards.hands[ended].filter((_, slot) => slot !== cards.played?.slot);
  const drawn = [...cards.hands[next], deckCard(cards.seed, cards.drawn)].slice(-HAND_SIZE);
  return { seed: cards.seed, drawn: cards.drawn + 1, hands: { ...cards.hands, [ended]: kept, [next]: drawn } as CardState['hands'],
    ...cards.dugIn && cards.dugIn.player !== next ? { dugIn: cards.dugIn } : {} };
}

/** The Volley is spent by the attack it strengthened. */
export function afterAttackCards(cards: CardState | undefined): CardState | undefined {
  if (cards?.volley === undefined) return cards;
  const { volley: _, ...rest } = cards;
  return rest;
}

/** Extra damage per figure the side to move's next attack gains from a Volley. */
export const volleyBonus = (state: GameState) => state.cards?.volley ?? 0;

/** Whether a tile is dug in against the army attacking it. */
export function dugIn(state: GameState, pos: Position): boolean {
  const dug = state.cards?.dugIn;
  return !!dug && dug.player !== state.currentPlayer && dug.at.col === pos.col && dug.at.row === pos.row
    && !!getSquare(state, pos)?.units.some(u => u.owner === dug.player);
}

// Card effects on movement live with the movement rules, which this module builds on.
export { feinting, forcedMarch } from './rules';

function ownUnits(state: GameState): Array<{ unit: Unit; position: Position }> {
  return state.grid.flat().flatMap(sq => sq.units.filter(u => u.owner === state.currentPlayer).map(unit => ({ unit, position: sq.position })));
}

/** Regiments or tiles a card in hand may be played on right now; for cards without a target, one empty entry if playable. */
export function cardTargets(state: GameState, card: CardId): Array<{ id?: string; at?: Position }> {
  const cards = state.cards;
  if (!cards || cards.played || state.phase !== 'playing' || state.winner) return [];
  const own = ownUnits(state);
  switch (card) {
    // Only musketeers the march takes further than their usual one tile.
    case 'march': return own.filter(({ unit, position }) => unit.type === 'infantry' && !unit.hasMoved && !unit.hasAttacked
      && getValidMoves({ ...state, cards: { ...cards, march: unit.id } }, unit, position)
        .some(to => Math.abs(to.col - position.col) + Math.abs(to.row - position.row) === 2)).map(({ unit }) => ({ id: unit.id }));
    case 'feint': return own.filter(({ unit }) => !unit.hasMoved).map(({ unit }) => ({ id: unit.id }));
    // Woods and farmhouses already give at least as much cover.
    case 'dig-in': return [...new Map(own.filter(({ position }) => (TERRAIN_COVER[getSquare(state, position)?.terrain ?? 'plain'] ?? 0) < WOODS_COVER)
      .map(({ position }) => [`${position.col},${position.row}`, position])).values()].map(at => ({ at }));
    case 'rally': return own.some(({ unit }) => unit.shaken) ? [{}] : [];
    case 'volley': return state.actionPoints > 0 ? [{}] : [];
    case 'orders': return [{}];
  }
}

/** Why a card in hand can't be played now, or null if it can. */
export function cardUnavailable(state: GameState, card: CardId): string | null {
  if (!state.cards) return 'No Command Cards in this battle.';
  if (state.cards.played) return 'One card per turn: you have played yours.';
  if (cardTargets(state, card).length) return null;
  switch (card) {
    case 'march': return 'No musketeer regiment can march two tiles now.';
    case 'feint': return 'Every regiment has already moved.';
    case 'dig-in': return 'Woods and farmhouses already give your tiles this cover.';
    case 'rally': return 'None of your regiments is shaken.';
    case 'volley': return 'No attack orders left.';
    default: return 'Not now.';
  }
}

/** Play the card in `slot` of the hand. Returns the same state if the play is illegal. */
export function playCard(state: GameState, slot: number, target: { id?: string; at?: Position } = {}): GameState {
  const card = Number.isInteger(slot) ? hand(state)[slot] : undefined;
  const cards = state.cards;
  if (!card || !cards) return state;
  const legal = cardTargets(state, card).some(t => t.id === target.id
    && (t.at === undefined ? target.at === undefined : target.at?.col === t.at.col && target.at.row === t.at.row));
  if (!legal) return state;
  const played: CardState['played'] = { slot, ...target.id !== undefined ? { id: target.id } : {}, ...target.at ? { at: { col: target.at.col, row: target.at.row } } : {} };
  const next: GameState = { ...state, cards: { ...cards, played } };
  switch (card) {
    case 'march': return { ...next, cards: { ...next.cards!, march: target.id! } };
    case 'feint': return { ...next, cards: { ...next.cards!, feint: target.id! } };
    case 'volley': return { ...next, cards: { ...next.cards!, volley: VOLLEY_POWER } };
    case 'dig-in': return { ...next, cards: { ...next.cards!, dugIn: { player: state.currentPlayer, at: played.at! } } };
    case 'orders': return { ...next, actionPoints: state.actionPoints + 1 };
    case 'rally': return { ...next, grid: state.grid.map(row => row.map(sq => ({ ...sq, units: sq.units.map(u => {
      if (u.owner !== state.currentPlayer || !u.shaken) return u;
      const { shaken: _, shakenNext: __, ...rest } = u;
      return rest;
    }) })) as unknown as GridRow) };
  }
}

/** The card state's part of the battle fingerprint. */
export function cardsFingerprint(cards: CardState): unknown[] {
  const p = cards.played;
  return ['cards', cards.seed, cards.drawn, cards.hands[1].join(','), cards.hands[2].join(','), p ? [p.slot, p.id ?? '', p.at ? [p.at.col, p.at.row] : []] : [],
    cards.march ?? '', cards.feint ?? '', cards.volley ?? 0, cards.dugIn ? [cards.dugIn.player, cards.dugIn.at.col, cards.dugIn.at.row] : []];
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const int = (value: unknown, min: number, max: number) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
const pos = (value: unknown, board = { cols: 3, rows: 4 }) => isObject(value) && int(value.col, 0, board.cols - 1) && int(value.row, 0, board.rows - 1);
const id = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 100;
const cardHand = (value: unknown) => Array.isArray(value) && value.length <= HAND_SIZE && value.every(card => CARD_IDS.includes(card));

/** Shape check for a replay's starting card state. */
export function validCards(value: unknown, board?: { cols: number; rows: number }): value is CardState {
  if (!isObject(value) || !int(value.seed, 0, 0xffffffff) || !int(value.drawn, 0, 1_000_000)) return false;
  const hands = value.hands;
  if (!isObject(hands) || Object.keys(hands).some(key => key !== '1' && key !== '2') || !cardHand(hands[1]) || !cardHand(hands[2])) return false;
  const p = value.played;
  if (p !== undefined && !(isObject(p) && int(p.slot, 0, HAND_SIZE - 1) && (p.id === undefined || id(p.id)) && (p.at === undefined || pos(p.at, board)))) return false;
  if (value.march !== undefined && !id(value.march)) return false;
  if (value.feint !== undefined && !id(value.feint)) return false;
  if (value.volley !== undefined && value.volley !== VOLLEY_POWER) return false;
  const dug = value.dugIn;
  return dug === undefined || (isObject(dug) && (dug.player === 1 || dug.player === 2) && pos(dug.at, board));
}
