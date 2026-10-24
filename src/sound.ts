import { IMPACT_TIME, RETURN_IMPACT, returnVolleyTime, volleyTime } from './art';
import { returnFireShooters, troopPoses } from './battle-animation';
import type { BattleAnimation } from './battle-animation';
import { boardCols } from './game-state';
import type { UnitType } from './types';

type Cue = 'select' | 'cancel' | 'invalid' | 'ready' | 'turn' | 'victory' | 'defeat';
type Effect = Cue | 'musket' | 'cannon' | 'impact' | 'blast' | 'reload' | 'clash' | UnitType;
export interface SoundEvent { kind: Effect; at: number; pan: number; gain: number; duration?: number }

/** The visual timeline also drives shots, impacts, marching, and fallback sounds. */
export function battleSoundEvents(animation: BattleAnimation, flipped: boolean): SoundEvent[] {
  const events: SoundEvent[] = [], seconds = animation.duration / 1000;
  const before = troopPoses(animation.before, flipped), after = troopPoses(animation.after, flipped);
  const cols = boardCols(animation.before);
  const pan = (x: number) => (x / cols * 2 - 1) * 0.7;
  const attack = animation.attack;
  if (attack) {
    const gain = 1 / Math.sqrt(Math.max(1, attack.attackerIds.length));
    attack.attackerIds.forEach((id, regiment) => {
      const pose = before.get(id);
      if (!pose) return;
      if (pose.unit.type === 'cavalry') {
        events.push({ kind: 'cavalry', at: seconds * 0.18, duration: seconds * 0.42, pan: pan(pose.x), gain });
      } else {
        for (let figure = 0; figure < pose.unit.level; figure++) events.push({
          kind: pose.unit.type === 'artillery' ? 'cannon' : 'musket',
          at: seconds * volleyTime(regiment, figure, pose.unit.type), pan: pan(pose.x), gain: gain / Math.sqrt(pose.unit.level),
        });
        events.push({ kind: 'reload', at: seconds * 0.74, pan: pan(pose.x), gain: gain * 0.65 });
      }
    });
    const x = (flipped ? cols - 1 - attack.targetSquare.col : attack.targetSquare.col) + 0.5;
    if (attack.attackerIds.some(id => before.get(id)?.unit.type === 'cavalry'))
      events.push({ kind: 'clash', at: seconds * IMPACT_TIME, pan: pan(x), gain: 0.65 });
    if (attack.damagePoints) events.push({ kind: attack.hasArtillery ? 'blast' : 'impact', at: seconds * IMPACT_TIME, pan: pan(x), gain: 1 });
    // The front defender that held answers with its own volley.
    const shooters = returnFireShooters(animation), struck = attack.returnFireSquare;
    if (shooters.length && struck) {
      const gain = 0.8 / Math.sqrt(shooters.length);
      shooters.forEach((unit, regiment) => {
        for (let figure = 0; figure < unit.level; figure++)
          events.push({ kind: 'musket', at: seconds * returnVolleyTime(regiment, figure), pan: pan(x), gain: gain / Math.sqrt(unit.level) });
      });
      events.push({ kind: 'impact', at: seconds * RETURN_IMPACT, pan: pan((flipped ? cols - 1 - struck.col : struck.col) + 0.5), gain: 0.7 });
    }
  }
  const moving = [...after.values()].filter(p => {
    const old = before.get(p.unit.id);
    return (!old || Math.hypot(old.x - p.x, old.y - p.y) > 0.01) && !attack?.attackerIds.includes(p.unit.id);
  });
  // One layer per troop type prevents a large formation from becoming a wall of noise.
  for (const type of ['infantry', 'cavalry', 'artillery'] as const) {
    // Warriors move on foot, so they share the musketeers' footsteps.
    const group = moving.filter(p => p.unit.type === type || (type === 'infantry' && p.unit.type === 'warriors'));
    if (group.length) events.push({ kind: type, at: attack ? seconds * 0.62 : 0,
      duration: seconds * (attack ? 0.3 : 1), pan: pan(group.reduce((sum, p) => sum + p.x, 0) / group.length), gain: 0.8 });
  }
  return events;
}

/** Layered, spatial sound design with cached noise; no game RNG or audio downloads. */
export class BattleSound {
  private context: AudioContext | null = null;
  private output: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private sources = new Set<AudioScheduledSourceNode>();
  private enabled = false;

  async setEnabled(enabled: boolean): Promise<boolean> {
    this.enabled = enabled;
    if (!enabled) { this.stop(); if (this.output) this.output.gain.value = 0; return false; }
    try {
      if (!this.context) {
        const context = this.context = new AudioContext();
        this.output = context.createGain(); this.output.gain.value = 0.65;
        const limiter = context.createDynamicsCompressor();
        limiter.threshold.value = -16; limiter.knee.value = 10; limiter.ratio.value = 6;
        limiter.attack.value = 0.003; limiter.release.value = 0.18;
        this.output.connect(limiter).connect(context.destination);
        this.noise = context.createBuffer(1, context.sampleRate * 2, context.sampleRate);
        const data = this.noise.getChannelData(0);
        let seed = 1327;
        for (let i = 0; i < data.length; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          data[i] = seed / 2147483648 - 1;
        }
      }
      await this.context.resume();
      this.output!.gain.value = this.enabled ? 0.65 : 0;
    } catch { this.enabled = false; }
    return this.enabled;
  }
  resume(): void {
    if (this.enabled && this.context?.state === 'suspended') void this.context.resume().catch(() => {});
  }
  stop(): void {
    for (const source of this.sources) source.stop();
    this.sources.clear();
  }
  cue(kind: Cue, delay = 0): void { this.play({ kind, at: delay, pan: 0, gain: 0.7 }); }
  battle(animation: BattleAnimation, flipped: boolean): void {
    for (const event of battleSoundEvents(animation, flipped)) this.play(event);
  }
  private play(event: SoundEvent): void {
    const ctx = this.context;
    if (!this.enabled || !ctx || ctx.state !== 'running' || document.hidden) return;
    const start = ctx.currentTime + event.at;
    const panner = ctx.createStereoPanner(); panner.pan.value = event.pan; panner.connect(this.output!);
    let pending = 0;
    const voice = (noise: boolean, delay: number, duration: number, frequency: number, volume: number, endFrequency = frequency) => {
      const source = noise ? ctx.createBufferSource() : ctx.createOscillator();
      const filter = ctx.createBiquadFilter(), gain = ctx.createGain(), at = start + delay;
      filter.type = 'lowpass'; filter.frequency.value = frequency;
      if (source instanceof AudioBufferSourceNode) source.buffer = this.noise;
      else {
        source.type = 'triangle'; source.frequency.setValueAtTime(frequency, at);
        source.frequency.exponentialRampToValueAtTime(Math.max(20, endFrequency), at + duration);
        filter.frequency.value = 8000;
      }
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(volume * event.gain, at + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
      source.connect(filter).connect(gain).connect(panner);
      this.sources.add(source); pending++;
      source.onended = () => {
        source.disconnect(); filter.disconnect(); gain.disconnect(); this.sources.delete(source);
        if (--pending === 0) panner.disconnect();
      };
      source.start(at); source.stop(at + duration + 0.01);
    };
    const thud = (delay: number, gain = 0.12) => {
      voice(true, delay, 0.065, 1300, gain); voice(false, delay, 0.075, 105, gain * 0.45, 40);
    };
    switch (event.kind) {
      case 'infantry': case 'cavalry': case 'artillery': {
        const duration = event.duration ?? 0.65;
        if (event.kind === 'artillery') voice(true, 0, duration, 420, 0.2);
        const interval = event.kind === 'cavalry' ? 0.18 : 0.23;
        for (let at = 0.025; at < duration - 0.06; at += interval) {
          thud(at, event.kind === 'cavalry' ? 0.14 : 0.085);
          if (event.kind === 'cavalry' && at + 0.12 < duration) thud(at + 0.07, 0.09);
          if (event.kind === 'artillery') voice(false, at, 0.05, 260, 0.025, 170);
        }
        break;
      }
      case 'musket':
        voice(true, 0, 0.035, 10000, 0.6); voice(true, 0.015, 0.24, 1800, 0.22);
        voice(false, 0, 0.09, 170, 0.1, 50); break;
      case 'cannon':
        voice(true, 0, 0.075, 5000, 0.7); voice(false, 0, 0.48, 95, 0.36, 28);
        voice(true, 0.035, 0.7, 550, 0.48); voice(true, 0.14, 0.45, 950, 0.1); break;
      case 'blast':
        voice(false, 0, 0.35, 75, 0.3, 25); voice(true, 0, 0.42, 1700, 0.42);
        for (let i = 0; i < 4; i++) voice(true, 0.05 + i * 0.035, 0.09, 2600 - i * 400, 0.08); break;
      case 'clash':
        voice(true, 0, 0.045, 6500, 0.22);
        voice(false, 0, 0.19, 1800, 0.035, 1500); voice(false, 0.015, 0.13, 2700, 0.018, 2500); break;
      case 'impact': thud(0, 0.2); voice(true, 0.025, 0.12, 2600, 0.14); break;
      case 'reload':
        voice(true, 0, 0.13, 2300, 0.06); voice(false, 0.12, 0.035, 1700, 0.028, 900);
        voice(true, 0.2, 0.055, 5000, 0.055); break;
      case 'select': voice(true, 0, 0.035, 3200, 0.065); voice(false, 0, 0.045, 520, 0.025, 420); break;
      case 'cancel': voice(true, 0, 0.075, 1400, 0.07); break;
      case 'invalid': voice(false, 0, 0.12, 150, 0.06, 100); break;
      case 'ready': case 'turn':
        [392, 523].forEach((f, i) => voice(false, i * 0.105, 0.2, f, 0.055)); break;
      case 'victory': case 'defeat': {
        const notes = event.kind === 'victory' ? [262, 330, 392, 523] : [330, 294, 247, 196];
        notes.forEach((f, i) => { voice(false, i * 0.16, 0.5, f, 0.085); voice(false, i * 0.16, 0.4, f * 2, 0.02); });
        break;
      }
    }
  }
}
