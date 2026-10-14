// What a turn alert says. Kept apart from the handler so tests can check every wording.
// Phones show the title in bold and cut the body short, so the action comes first.

export const ALERT_KINDS = ['joined', 'deploy', 'reveal', 'start', 'turn'] as const;
export type AlertKind = typeof ALERT_KINDS[number];

/** The maps, in the order of SCENARIOS in src/types.ts (a test keeps the two in step). */
export const SCENARIO_NAMES = ['Border Clash', 'Battle Lines', 'Grand Assault'];

export interface Alert {
  player: string;
  match: string;
  kind: AlertKind;
  ranked: boolean;
  scenario: number;
  /** The opponent's name: their Play Games name in ranked, the name they chose in casual battles, if any. */
  opponent: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The trigger's request body, checked field by field; null when it is not one. */
export function parseAlert(body: unknown): Alert | null {
  if (!body || typeof body !== 'object') return null;
  const { player, match, kind, ranked, scenario, opponent } = body as Record<string, unknown>;
  if (typeof player !== 'string' || !UUID.test(player)) return null;
  if (typeof match !== 'string' || !/^[a-z2-9]{6}$/.test(match)) return null;
  if (!ALERT_KINDS.includes(kind as AlertKind) || typeof ranked !== 'boolean' || !Number.isInteger(scenario)) return null;
  if (opponent !== null && opponent !== undefined && typeof opponent !== 'string') return null;
  const name = typeof opponent === 'string' ? opponent.trim().slice(0, 100) : '';
  return { player, match, kind: kind as AlertKind, ranked, scenario: scenario as number, opponent: name || null };
}

export function alertText(alert: Alert): { title: string; body: string } {
  const map = SCENARIO_NAMES[alert.scenario] ?? 'Your battle';
  const who = alert.opponent ?? 'Your opponent';
  switch (alert.kind) {
    case 'joined': return { title: alert.ranked ? 'Opponent found' : 'Opponent joined',
      body: `${alert.opponent ? `${alert.opponent} · ` : ''}${map} · deploy your army` };
    case 'deploy': return { title: 'Your move: deploy', body: `${who} has deployed · ${map}` };
    case 'reveal': return { title: 'Your move: start the battle', body: `${who} is ready · ${map}` };
    case 'start': return { title: 'Your turn', body: `The battle has begun · ${map}` };
    case 'turn': return { title: 'Your turn', body: `${who} has moved · ${map}` };
  }
}

/** The FCM v1 message for one device. Tapping it opens the battle (TurnAlertsPlugin reads `data`);
 *  a newer alert for the same battle replaces the older one, on the phone and while it is offline. */
export function fcmMessage(alert: Alert, token: string) {
  return {
    token,
    notification: alertText(alert),
    data: { ib_match: alert.match, ib_ranked: alert.ranked ? '1' : '0' },
    android: {
      priority: 'high',
      collapse_key: `ib-${alert.match}`,
      // Battles end after 14 idle days; an older alert has nothing left to say.
      ttl: '1209600s',
      notification: { tag: `ib-${alert.match}`, channel_id: 'turns' },
    },
  };
}
