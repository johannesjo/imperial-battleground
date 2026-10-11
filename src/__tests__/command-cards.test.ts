import { describe, expect, test } from 'bun:test';
import { attackSquare, checkWinCondition, confirmHandoff, endTurn, moveUnit, previewAttack } from '../actions';
import { computerStep } from '../ai';
import { CARD_IDS, CARDS, DECK_COPIES, HAND_SIZE, VOLLEY_POWER, cardExpiring, cardTargets, cardUnavailable, deckCard, hand, playCard, playedCard, withCards } from '../cards';
import type { CardId } from '../cards';
import { BattleRecording, applyBattleCommand, commandEnvelope, replayBattle, stateFingerprint } from '../commands';
import { createDeploymentState, quickDeployment, readyDeployment } from '../deployment';
import { createInitialState, createUnit } from '../game-state';
import { isFairInitialState, playTurn } from '../online-core';
import { getValidAttacks, getValidMoves } from '../rules';
import { battleEvent, blockedMoveFeedback, selectionFeedback } from '../feedback';
import { randomTerrain, withTerrain } from '../terrain';
import { RULES_VERSION, SCENARIOS, WOODS_COVER } from '../types';
import type { CardState, GameState, GridRow, Unit } from '../types';

const SEED = 20261013;

function field(placements: Array<[number, number, Unit]>, actionPoints = 2): GameState {
  const state = createInitialState();
  return { ...state, phase: 'playing', actionPoints, maxActionPoints: 2, p1Reserve: [], p2Reserve: [],
    grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: 'plain',
      units: placements.filter(([col, rr]) => col === c && rr === r).map(([, , u]) => u) })) as unknown as GridRow) };
}
/** The state with a deck whose side to move holds `card` in slot 0, then two others. */
function holding(state: GameState, card: CardId): GameState {
  const others = CARD_IDS.filter(id => id !== card).slice(0, HAND_SIZE - 1);
  return { ...state, cards: { seed: SEED, drawn: 0, hands: { 1: [], 2: [], [state.currentPlayer]: [card, ...others] } as CardState['hands'] } };
}
const unitAt = (state: GameState, id: string) => state.grid.flat().flatMap(sq => sq.units).find(u => u.id === id)!;
const unit = (type: Unit['type'], owner: 1 | 2, level: number, extra: Partial<Unit> = {}) => ({ ...createUnit(type, owner, level), ...extra });

/** A real battle with cards: Battle Lines after quick formations, Blue to move. */
function cardBattle(seed = SEED): GameState {
  let state = withCards(createDeploymentState(SCENARIOS[1]!), seed);
  state = quickDeployment(state);
  state = quickDeployment({ ...readyDeployment(state), phase: 'deployment' });
  return confirmHandoff(readyDeployment(state));
}

describe('the deck', () => {
  test('its order comes from the seed alone', () => {
    const deal = (seed: number) => Array.from({ length: 60 }, (_, i) => deckCard(seed, i));
    expect(deal(SEED)).toEqual(deal(SEED));
    expect(deal(SEED)).not.toEqual(deal(SEED + 1));
    // Every pass through the deck holds each card the same number of times, shuffled anew.
    const size = CARD_IDS.length * DECK_COPIES;
    for (const pass of [0, 1, 2]) {
      const cards = deal(SEED).slice(pass * size, (pass + 1) * size);
      if (cards.length < size) break;
      for (const id of CARD_IDS) expect(cards.filter(c => c === id)).toHaveLength(DECK_COPIES);
    }
    expect(deal(SEED).slice(0, size)).not.toEqual(deal(SEED).slice(size, 2 * size));
  });

  test('Blue is dealt three and Red two; each turn the side to move draws one', () => {
    let state = cardBattle();
    const deal = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => deckCard(SEED, from + i));
    expect(hand(state)).toEqual(deal(0, 3));
    expect(hand(state, 2)).toEqual(deal(3, 5));
    state = confirmHandoff(endTurn(state));
    expect(state.currentPlayer).toBe(2);
    expect(hand(state)).toEqual(deal(3, 6));
    // Blue played nothing, so its full hand keeps all three until it draws.
    expect(hand(state, 1)).toEqual(deal(0, 3));
    expect(state.cards).toEqual({ seed: SEED, drawn: 6, hands: { 1: deal(0, 3), 2: deal(3, 6) } });
    // The deck survives deployment untouched, and battles without it have no hand.
    expect(hand(confirmHandoff(readyDeployment(quickDeployment({ ...readyDeployment(quickDeployment(createDeploymentState(SCENARIOS[0]!))), phase: 'deployment' }))))).toEqual([]);
  });

  test('cards stay in hand between turns; a played card leaves, and a full hand drops its oldest', () => {
    let state = cardBattle();
    const blue = hand(state);
    // Blue plays nothing: its oldest card is marked, then dropped when it draws.
    expect([0, 1, 2].map(slot => cardExpiring(state, slot))).toEqual([true, false, false]);
    state = confirmHandoff(endTurn(confirmHandoff(endTurn(state))));
    expect(hand(state)).toEqual([blue[1]!, blue[2]!, deckCard(SEED, 6)]);
    // Blue plays its middle card: the other two stay, in order, and the next draw fills the hand again.
    const kept = hand(state);
    state = holding(state, 'orders');
    state = { ...state, cards: { ...state.cards!, hands: { ...state.cards!.hands, 1: [kept[0]!, 'orders', kept[2]!] } } };
    state = playCard(state, 1);
    expect(playedCard(state)).toBe('orders');
    expect([0, 1, 2].map(slot => cardExpiring(state, slot))).toEqual([false, false, false]);
    state = confirmHandoff(endTurn(state));
    expect(hand(state, 1)).toEqual([kept[0]!, kept[2]!]);
    state = confirmHandoff(endTurn(state));
    expect(hand(state)).toEqual([kept[0]!, kept[2]!, deckCard(SEED, state.cards!.drawn - 1)]);
  });

  test('at most one card per turn, and only legal targets', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3);
    const state = holding(field([[0, 0, line], [2, 3, foe]]), 'orders');
    const played = playCard(state, 0);
    expect(played.actionPoints).toBe(3);
    expect(playedCard(played)).toBe('orders');
    for (const slot of [0, 1, 2]) expect(playCard(played, slot, {})).toBe(played);
    expect(cardUnavailable(played, 'orders')).toMatch(/One card per turn/);
    expect(playCard(state, 3)).toBe(state);
    expect(playCard(state, 0, { id: line.id })).toBe(state); // Extra Orders takes no target.
    const march = holding(field([[0, 0, line], [2, 3, foe]]), 'march');
    expect(playCard(march, 0, { id: foe.id })).toBe(march); // Not your regiment.
    expect(playCard(march, 0)).toBe(march); // A target is needed.
    expect(playCard({ ...march, phase: 'handoff' }, 0, { id: line.id })).toEqual({ ...march, phase: 'handoff' });
    expect(playCard(field([[0, 0, line]]), 0)).toEqual(field([[0, 0, line]])); // No deck.
  });

  test('every card has a short name and a one-line rule', () => {
    for (const id of CARD_IDS) {
      expect(CARDS[id].name.length).toBeLessThanOrEqual(12);
      expect(CARDS[id].short.length).toBeLessThanOrEqual(18);
      expect(CARDS[id].text.length).toBeLessThanOrEqual(80);
    }
  });
});

describe('card effects', () => {
  test('Forced March: one musketeer regiment may move two tiles, still without firing', () => {
    const line = unit('infantry', 1, 3), other = unit('infantry', 1, 2), foe = unit('infantry', 2, 2);
    const state = holding(field([[0, 0, line], [2, 0, other], [2, 3, foe]]), 'march');
    expect(getValidMoves(state, line, { col: 0, row: 0 })).toHaveLength(2);
    const marched = playCard(state, 0, { id: line.id });
    expect(getValidMoves(marched, line, { col: 0, row: 0 })).toContainEqual({ col: 0, row: 2 });
    expect(getValidMoves(marched, line, { col: 0, row: 0 })).toContainEqual({ col: 1, row: 1 });
    expect(getValidMoves(marched, other, { col: 2, row: 0 })).toHaveLength(2);
    const moved = moveUnit(marched, line.id, { col: 0, row: 0 }, { col: 0, row: 2 });
    expect(unitAt(moved, line.id)).toMatchObject({ hasMoved: true, movedSquares: 2 });
    expect(getValidAttacks(moved, { col: 0, row: 2 }, line.id)).toEqual([]);
    // The march lasts this turn only.
    const next = confirmHandoff(endTurn(confirmHandoff(endTurn(moved))));
    expect(getValidMoves(next, unitAt(next, line.id), { col: 0, row: 2 })).toHaveLength(3);
    // Only fresh musketeers may march.
    expect(cardTargets(state, 'march').map(t => t.id)).toEqual([line.id, other.id]);
    expect(cardTargets(field([[0, 0, unit('cavalry', 1, 2)]]), 'march')).toEqual([]);
  });

  test('Rally: shaken regiments recover and may attack this turn', () => {
    const line = unit('infantry', 1, 3, { shaken: true }), foe = unit('infantry', 2, 3);
    const state = holding(field([[1, 1, line], [1, 2, foe]]), 'rally');
    expect(getValidAttacks(state, { col: 1, row: 1 })).toEqual([]);
    const rallied = playCard(state, 0);
    expect(unitAt(rallied, line.id).shaken).toBeUndefined();
    expect(getValidAttacks(rallied, { col: 1, row: 1 })).toEqual([{ col: 1, row: 2 }]);
    expect(unitAt(rallied, foe.id)).toBe(foe);
    // Nothing to rally: the card waits.
    const steady = holding(field([[1, 1, unit('infantry', 1, 3)], [1, 2, foe]]), 'rally');
    expect(cardUnavailable(steady, 'rally')).toMatch(/shaken/);
    expect(playCard(steady, 0)).toBe(steady);
  });

  test(`Volley: +${VOLLEY_POWER} damage per figure on the next attack only`, () => {
    const line = unit('infantry', 1, 3), guns = unit('artillery', 1, 2), foe = unit('infantry', 2, 3), rear = unit('infantry', 2, 3);
    const state = holding(field([[1, 1, line], [1, 0, guns], [1, 2, foe], [0, 3, rear]]), 'volley');
    const plain = previewAttack(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [line.id]);
    const volley = playCard(state, 0);
    const boosted = previewAttack(volley, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [line.id]);
    expect(boosted.damagePoints - plain.damagePoints).toBe(3 * VOLLEY_POWER);
    expect(boosted.pools[0]!.modifiers).toContain(`volley +${VOLLEY_POWER}`);
    // Guns firing in that attack gain it too.
    const both = previewAttack(volley, [{ col: 1, row: 1 }, { col: 1, row: 0 }], { col: 1, row: 2 });
    expect(both.damagePoints - previewAttack(state, [{ col: 1, row: 1 }, { col: 1, row: 0 }], { col: 1, row: 2 }).damagePoints).toBe(5 * VOLLEY_POWER);
    const { state: after } = attackSquare(volley, [{ col: 1, row: 1 }], { col: 1, row: 2 }, [line.id]);
    expect(after.cards!.volley).toBeUndefined();
    expect(previewAttack(after, [{ col: 1, row: 0 }], { col: 1, row: 2 }).pools[0]!.modifiers).not.toContain(`volley +${VOLLEY_POWER}`);
    expect(cardUnavailable({ ...state, actionPoints: 0 }, 'volley')).toMatch(/No attack orders/);
  });

  test('Dig In: woods cover on one of your tiles until your next turn', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3), riders = unit('cavalry', 2, 2);
    const state = holding(field([[1, 1, line], [1, 2, foe], [2, 2, riders]]), 'dig-in');
    expect(cardTargets(state, 'dig-in')).toEqual([{ at: { col: 1, row: 1 } }]);
    expect(playCard(state, 0, { at: { col: 1, row: 2 } })).toBe(state); // Not your tile.
    const dug = playCard(state, 0, { at: { col: 1, row: 1 } });
    const redTurn = confirmHandoff(endTurn(dug));
    const open = confirmHandoff(endTurn(state));
    const covered = previewAttack(redTurn, [{ col: 1, row: 2 }], { col: 1, row: 1 }, [foe.id]);
    expect(previewAttack(open, [{ col: 1, row: 2 }], { col: 1, row: 1 }, [foe.id]).damagePoints - covered.damagePoints).toBe(3 * WOODS_COVER);
    expect(covered.terrainNotes).toContain(`Dug in: −${WOODS_COVER} damage per incoming shot.`);
    // Like woods, it stops the cavalry charge bonus.
    const charge = (s: GameState) => previewAttack(moveUnit(s, riders.id, { col: 2, row: 2 }, { col: 2, row: 1 }), [{ col: 2, row: 1 }], { col: 1, row: 1 }, [riders.id]).pools[0]!.modifiers;
    expect(charge(open)).toContain('charge +6');
    expect(charge(redTurn)).not.toContain('charge +6');
    expect(charge(redTurn)).toContain('dug in prevents charge bonus');
    // Blue's next turn ends it; it never covers the enemy.
    const blueAgain = confirmHandoff(endTurn(redTurn));
    expect(blueAgain.cards!.dugIn).toBeUndefined();
    expect(previewAttack(confirmHandoff(endTurn(blueAgain)), [{ col: 1, row: 2 }], { col: 1, row: 1 }, [foe.id]).damagePoints)
      .toBe(previewAttack(open, [{ col: 1, row: 2 }], { col: 1, row: 1 }, [foe.id]).damagePoints);
  });

  test('Dig In is not offered on woods or a farmhouse, which already give that cover', () => {
    const line = unit('infantry', 1, 3), other = unit('infantry', 1, 2), foe = unit('infantry', 2, 3);
    const base = holding(field([[1, 1, line], [0, 0, other], [1, 2, foe]]), 'dig-in');
    for (const terrain of ['woods', 'farmhouse'] as const) {
      const state: GameState = { ...base, grid: base.grid.map(row => row.map(sq => sq.position.row === 1 && sq.position.col === 1 ? { ...sq, terrain } : sq)) as unknown as GridRow[] };
      expect(cardTargets(state, 'dig-in')).toEqual([{ at: { col: 0, row: 0 } }]);
      expect(playCard(state, 0, { at: { col: 1, row: 1 } })).toBe(state);
      const covered: GameState = { ...state, grid: state.grid.map(row => row.map(sq => sq.position.row === 0 ? { ...sq, terrain } : sq)) as unknown as GridRow[] };
      expect(cardUnavailable(covered, 'dig-in')).toMatch(/already give/);
    }
  });

  test('Forced March is only offered to musketeers it takes two tiles', () => {
    // Pinned between enemy lines with every way out blocked, the march would add nothing: it may cross
    // the full tile behind, but the tile beyond is full too.
    const line = unit('infantry', 1, 3), free = unit('infantry', 1, 2);
    const state = holding(field([[1, 2, line], [0, 2, unit('infantry', 2, 1)], [2, 2, unit('infantry', 2, 1)], [1, 3, unit('infantry', 2, 1)],
      [1, 1, unit('cavalry', 1, 1)], [1, 1, unit('cavalry', 1, 1)], [1, 1, unit('cavalry', 1, 1)],
      [1, 0, unit('artillery', 1, 1)], [1, 0, unit('artillery', 1, 1)], [1, 0, unit('artillery', 1, 1)], [0, 0, free]]), 'march');
    expect(cardTargets(state, 'march').map(t => t.id)).toEqual([free.id]);
    expect(playCard(state, 0, { id: line.id })).toBe(state);
  });

  test('Feint: one regiment may still move after attacking', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 1), rear = unit('infantry', 2, 1);
    const state = holding(field([[1, 1, line], [1, 2, foe], [2, 3, rear]]), 'feint');
    const fired = attackSquare(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }).state;
    expect(getValidMoves(fired, unitAt(fired, line.id), { col: 1, row: 1 })).toEqual(getValidMoves(fired, unitAt(fired, line.id), { col: 1, row: 1 }).filter(p => p.row === 2));
    const feint = playCard(fired, 0, { id: line.id });
    const moves = getValidMoves(feint, unitAt(feint, line.id), { col: 1, row: 1 });
    expect(moves).toContainEqual({ col: 1, row: 0 });
    const away = moveUnit(feint, line.id, { col: 1, row: 1 }, { col: 1, row: 0 });
    expect(unitAt(away, line.id)).toMatchObject({ hasAttacked: true, hasMoved: true });
    expect(getValidMoves(away, unitAt(away, line.id), { col: 1, row: 0 })).toEqual([]);
    // Played before the attack, it still lets the regiment move afterwards.
    const early = attackSquare(playCard(state, 0, { id: line.id }), [{ col: 1, row: 1 }], { col: 1, row: 2 }).state;
    expect(getValidMoves(early, unitAt(early, line.id), { col: 1, row: 1 })).toContainEqual({ col: 1, row: 0 });
  });

  test('a regiment on a Feint or Forced March gets the right explanation for a blocked move', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 1), rear = unit('infantry', 2, 1);
    const state = holding(field([[1, 1, line], [1, 2, foe], [2, 3, rear]]), 'feint');
    const fired = playCard(attackSquare(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }).state, 0, { id: line.id });
    expect(blockedMoveFeedback(fired, unitAt(fired, line.id), { col: 1, row: 1 }, { col: 1, row: 3 }).summary).not.toMatch(/already acted/);
    const marching = playCard(holding(field([[0, 0, line], [2, 3, foe]]), 'march'), 0, { id: line.id });
    expect(blockedMoveFeedback(marching, line, { col: 0, row: 0 }, { col: 2, row: 0 }).summary).not.toMatch(/that far/);
  });

  test('Extra Orders: one more attack order this turn', () => {
    const line = unit('infantry', 1, 3), guns = unit('artillery', 1, 2), foe = unit('infantry', 2, 3);
    let state = holding(field([[1, 1, line], [1, 0, guns], [1, 2, foe]], 1), 'orders');
    state = attackSquare(state, [{ col: 1, row: 1 }], { col: 1, row: 2 }).state;
    expect(state.actionPoints).toBe(0);
    state = playCard(state, 0);
    expect(state.actionPoints).toBe(1);
    expect(attackSquare(state, [{ col: 1, row: 0 }], { col: 1, row: 2 }).attackResult.attackerIds).toEqual([guns.id]);
    expect(confirmHandoff(endTurn(state)).actionPoints).toBe(2);
  });
});

describe('presentation', () => {
  test('the deck survives a local battle start: varied ground, then both deployments', () => {
    const ground = withTerrain(createDeploymentState(SCENARIOS[1]!), randomTerrain({ symmetric: true }));
    let state = withCards(ground, SEED);
    state = readyDeployment(quickDeployment({ ...state, currentPlayer: 2 }));
    state = confirmHandoff(readyDeployment(quickDeployment({ ...state, phase: 'deployment', currentPlayer: 1 })));
    expect(state.phase).toBe('playing');
    expect(state.cards).toEqual(withCards(ground, SEED).cards);
  });

  test('the battle log names the card and its target; a selected regiment says what its card allows', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3);
    const state = holding(field([[0, 0, line], [2, 3, foe]]), 'march');
    const marched = playCard(state, 0, { id: line.id });
    expect(battleEvent(state, marched).action).toBe('Blue army played Forced March on Musketeers at A1');
    expect(selectionFeedback(marched, [line], [{ col: 0, row: 0 }]).summary).toStartWith('Forced March: may move two tiles.');
    expect(selectionFeedback(state, [line], [{ col: 0, row: 0 }]).summary).not.toContain('Forced March');
    const dug = playCard(holding(state, 'dig-in'), 0, { at: { col: 0, row: 0 } });
    expect(battleEvent(holding(state, 'dig-in'), dug).action).toBe('Blue army played Dig In at A1');
  });
});

describe('balance', () => {
  /** Each scenario's armies in contact: Red's front regiments stand just in front of Blue's home row. */
  function contact(scenario: number): GameState {
    let state = withCards(createDeploymentState(SCENARIOS[scenario]!), SEED);
    state = quickDeployment(state);
    state = confirmHandoff(readyDeployment(quickDeployment({ ...readyDeployment(state), phase: 'deployment' })));
    const red = state.grid[3]!.map(sq => sq.units);
    return { ...state, p2Reserve: [], grid: state.grid.map((row, r) => row.map((sq, c) => ({ ...sq, terrain: 'plain',
      units: r === 1 ? red[c]!.slice(0, 2) : r === 3 || r === 2 ? [] : sq.units.filter(u => u.owner === 1) }))) as unknown as GridRow[] };
  }
  /** Blue's most damaging single order, as [damage, state after it]. */
  function bestOrder(state: GameState): [number, GameState] {
    const sources = state.grid.flat().filter(sq => sq.units.some(u => u.owner === 1)).map(sq => sq.position);
    let best: [number, GameState] = [0, state];
    for (const sq of state.grid.flat().filter(sq => sq.units.some(u => u.owner === 2))) {
      const { state: after, attackResult } = attackSquare(state, sources, sq.position);
      const damage = attackResult.unitDamage.reduce((n, d) => n + d.healthDamage, 0);
      if (damage > best[0]) best = [damage, after];
    }
    return best;
  }

  test.each([0, 1, 2])('scenario %i: Extra Orders is worth more than Volley, and Volley a fraction of an attack', scenario => {
    const state = contact(scenario);
    const [first, after] = bestOrder(state);
    const [volleyed] = bestOrder(playCard(holding(state, 'volley'), 0));
    const [extra] = bestOrder({ ...after, actionPoints: 1 });
    const volleyGain = volleyed - first;
    expect(first).toBeGreaterThan(0);
    expect(volleyGain).toBeGreaterThan(0);
    expect(volleyGain).toBeLessThan(first * 0.6);
    expect(extra).toBeGreaterThan(volleyGain);
  });
});

describe('determinism and records', () => {
  test('fingerprints of battles without cards are unchanged; with cards they cover the deck', () => {
    const plain = cardBattle();
    const { cards: _, ...without } = plain;
    expect(stateFingerprint(without)).not.toBe(stateFingerprint(plain));
    expect(stateFingerprint(plain)).not.toBe(stateFingerprint({ ...plain, cards: { ...plain.cards!, seed: SEED + 1 } }));
    const played = playCard(plain, hand(plain).findIndex(c => c === 'orders' || c === 'volley' || c === 'dig-in'),
      cardTargets(plain, hand(plain).find(c => c === 'orders' || c === 'volley' || c === 'dig-in')!)[0]);
    if (played !== plain) expect(stateFingerprint(played)).not.toBe(stateFingerprint(plain));
  });

  /** Plays a whole battle between two computer commanders, recording every order. */
  function selfPlay(seed: number) {
    let state = cardBattle(seed);
    const recording = new BattleRecording();
    const played: string[] = [];
    for (let turn = 0; turn < 30 && !checkWinCondition(state); turn++) {
      for (let actions = 0; actions < 40 && !checkWinCondition(state); actions++) {
        const step = computerStep(state, 'recruit');
        if (!step) break;
        const card = !state.cards?.played && playedCard(step.state);
        if (card) played.push(card);
        const winner = checkWinCondition(step.state);
        const next = winner ? { ...step.state, phase: 'game-over' as const, winner } : step.state;
        recording.capture(state, next, step.attackResult); state = next;
      }
      if (!checkWinCondition(state)) {
        let next = endTurn(state); recording.capture(state, next); state = next;
        next = confirmHandoff(state); recording.capture(state, next); state = next;
      }
    }
    return { state, recording, played };
  }

  test('a battle with cards replays exactly, card orders included', () => {
    const { state, recording, played } = selfPlay(SEED);
    expect(played.length).toBeGreaterThan(0);
    const replay = JSON.parse(JSON.stringify(recording.export()!));
    expect(replay.commands.some((c: { command: { type: string } }) => c.command.type === 'card')).toBe(true);
    const frames = replayBattle(replay);
    expect(stateFingerprint(frames.at(-1)!)).toBe(stateFingerprint(state));
    expect(stateFingerprint(replayBattle(JSON.parse(JSON.stringify(replay))).at(-1)!)).toBe(stateFingerprint(state));
    // The same seed deals and plays the same battle again (unit ids aside, which come from a global counter).
    const again = selfPlay(SEED);
    expect(again.played).toEqual(played);
    expect(again.recording.export()!.commands.map(c => c.command.type)).toEqual(replay.commands.map((c: { command: { type: string } }) => c.command.type));
    // A different deck seed in the record no longer matches.
    expect(() => replayBattle({ ...replay, initial: { ...replay.initial, cards: { ...replay.initial.cards, seed: SEED + 1 } } })).toThrow();
    expect(() => replayBattle({ ...replay, initial: { ...replay.initial, cards: { ...replay.initial.cards, seed: -1 } } })).toThrow('Invalid replay');
    expect(() => replayBattle({ ...replay, initial: { ...replay.initial, cards: { seed: SEED, drawn: 0 } } })).toThrow('Invalid replay');
    expect(() => replayBattle({ ...replay, initial: { ...replay.initial, cards: { ...replay.initial.cards, hands: { 1: ['joker'], 2: [] } } } })).toThrow('Invalid replay');
  });

  test('a replay may start mid-turn after Extra Orders', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3);
    const played = playCard(holding(field([[0, 0, line], [2, 3, foe]]), 'orders'), 0);
    expect(played.actionPoints).toBeGreaterThan(played.maxActionPoints);
    const initial = JSON.parse(JSON.stringify(played));
    expect(replayBattle({ version: 2, rules: RULES_VERSION, initial, commands: [], final: stateFingerprint(played) })).toHaveLength(1);
    // Without the card, so many orders are refused.
    const { cards: _, ...plain } = initial;
    expect(() => replayBattle({ version: 2, rules: RULES_VERSION, initial: plain, commands: [], final: stateFingerprint(plain) })).toThrow('Invalid replay');
  });

  test('card orders go through the command authority', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3);
    const state = holding(field([[0, 0, line], [2, 3, foe]]), 'march');
    const next = applyBattleCommand(state, commandEnvelope(state, 0, { type: 'card', slot: 0, id: line.id }), 0).state;
    expect(next.cards!.march).toBe(line.id);
    expect(() => applyBattleCommand(state, commandEnvelope(state, 0, { type: 'card', slot: 0, id: foe.id }), 0)).toThrow('Illegal order');
    expect(() => applyBattleCommand(next, commandEnvelope(next, 0, { type: 'card', slot: 1 }), 0)).toThrow();
    expect(() => applyBattleCommand(state, commandEnvelope(state, 0, { type: 'card', slot: 7 } as never), 0)).toThrow('Invalid');
    const plain = field([[0, 0, line], [2, 3, foe]]);
    expect(() => applyBattleCommand(plain, commandEnvelope(plain, 0, { type: 'card', slot: 0 }), 0)).toThrow('Illegal order');
  });

  test('online and ranked battles refuse card states and card orders', () => {
    const initial = createDeploymentState(SCENARIOS[0]!);
    expect(isFairInitialState(initial, 0)).toBe(true);
    expect(isFairInitialState(withCards(initial, SEED), 0)).toBe(false);
    const battle = cardBattle();
    const slot = hand(battle).indexOf('orders');
    const orders = slot >= 0 ? slot : 0;
    expect(() => playTurn(battle, 1, [{ type: 'card', slot: orders }, { type: 'endTurn' }])).toThrow('not played online');
  });
});

describe('computer opponent', () => {
  test('plays Extra Orders when out of orders with an attack left', () => {
    const line = unit('infantry', 1, 3), guns = unit('artillery', 1, 3), foe = unit('infantry', 2, 2), rear = unit('cavalry', 2, 2);
    let state = holding(field([[1, 1, line], [1, 0, guns], [1, 2, foe], [0, 3, rear]], 0), 'orders');
    state = { ...state, currentPlayer: 1 };
    const step = computerStep(state, 'recruit')!;
    expect(playedCard(step.state)).toBe('orders');
    const attack = computerStep(step.state, 'recruit')!;
    expect(attack.attackResult?.attackerIds.length).toBeGreaterThan(0);
  });

  test('plays Volley before an attack it strengthens', () => {
    const line = unit('infantry', 1, 3), foe = unit('infantry', 2, 3), rear = unit('cavalry', 2, 3);
    const state = holding(field([[1, 1, line], [1, 2, foe], [0, 3, rear]], 1), 'volley');
    for (const level of ['recruit', 'veteran'] as const) {
      const step = computerStep(state, level)!;
      expect(playedCard(step.state)).toBe('volley');
      const attack = computerStep(step.state, level)!;
      expect(attack.attackResult?.damagePoints).toBe(3 * (16 + VOLLEY_POWER));
    }
  });

  test('rallies shaken regiments that can then attack', () => {
    const line = unit('infantry', 1, 3, { shaken: true }), foe = unit('infantry', 2, 2), rear = unit('cavalry', 2, 2);
    const state = holding(field([[1, 1, line], [1, 2, foe], [0, 3, rear]]), 'rally');
    expect(playedCard(computerStep(state, 'veteran')!.state)).toBe('rally');
  });

  test('a Forced March that takes the flag is played and marched', () => {
    const line = unit('infantry', 1, 2), foe = unit('cavalry', 2, 2);
    const state = holding(field([[1, 1, line], [0, 3, foe]]), 'march');
    const step = computerStep(state, 'veteran')!;
    expect(playedCard(step.state)).toBe('march');
    const marched = computerStep(step.state, 'veteran')!;
    expect(checkWinCondition(marched.state)).toBe(1);
  });

  test('digs in where the enemy would strike hardest, and keeps cards it has no use for', () => {
    const line = unit('infantry', 1, 3, { hasMoved: true }), second = unit('infantry', 1, 3, { hasMoved: true }), guns = unit('artillery', 1, 2, { hasMoved: true });
    const foe = unit('infantry', 2, 3), riders = unit('cavalry', 2, 3);
    const state = holding(field([[1, 1, line], [1, 1, second], [0, 0, guns], [1, 2, foe], [0, 2, riders]], 0), 'dig-in');
    const step = computerStep(state, 'veteran');
    expect(step && playedCard(step.state)).toBe('dig-in');
    expect(step!.state.cards!.dugIn).toEqual({ player: 1, at: { col: 1, row: 1 } });
    // Nothing threatened and nothing to attack: the card is not wasted on a whim.
    const quiet = holding(field([[0, 0, unit('infantry', 1, 3, { hasMoved: true })], [2, 3, unit('infantry', 2, 3)]], 0), 'dig-in');
    expect(computerStep(quiet, 'veteran')).toBeNull();
  });
});
