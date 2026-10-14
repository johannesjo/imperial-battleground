// src/haptics.ts
// Short vibrations for the moments that matter on a phone: a volley landing, a regiment lost, your turn,
// victory or defeat, and an order that cannot be given. Native haptics in the Android app, the
// Vibration API in mobile browsers that have it, and nothing elsewhere.
import { Capacitor } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';

export type Buzz = 'invalid' | 'hit' | 'destroyed' | 'turn' | 'victory' | 'defeat';

/** Fallback patterns (ms) for the Vibration API, kept as short as the native effects. */
const PATTERNS: Record<Buzz, number | number[]> = {
  invalid: 12, hit: 25, destroyed: 45, turn: [15, 60, 15], victory: [30, 70, 30, 70, 60], defeat: [80, 90, 80],
};

function native(buzz: Buzz): Promise<void> {
  switch (buzz) {
    case 'invalid': return Haptics.impact({ style: ImpactStyle.Light });
    case 'hit': return Haptics.impact({ style: ImpactStyle.Medium });
    case 'destroyed': return Haptics.impact({ style: ImpactStyle.Heavy });
    case 'turn': return Haptics.notification({ type: NotificationType.Warning });
    case 'victory': return Haptics.notification({ type: NotificationType.Success });
    case 'defeat': return Haptics.notification({ type: NotificationType.Error });
  }
}

export class BattleHaptics {
  enabled = true;
  private timers = new Set<ReturnType<typeof setTimeout>>();

  /** Buzzes now, or after `delay` seconds to land with an animation's impact. */
  buzz(kind: Buzz, delay = 0): void {
    if (!this.enabled) return;
    if (delay > 0) {
      const timer = setTimeout(() => { this.timers.delete(timer); this.buzz(kind); }, delay * 1000);
      this.timers.add(timer);
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) return;
    try {
      if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Haptics')) void native(kind).catch(() => {});
      else globalThis.navigator?.vibrate?.(PATTERNS[kind]);
    } catch { /* haptics are a nicety; never let them break a turn */ }
  }

  /** Drops buzzes still waiting for their moment, e.g. when an animation is skipped. */
  cancel(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
