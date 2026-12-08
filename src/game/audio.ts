/**
 * Tiny synthesized SFX engine plus two streamed music beds.
 * The WebAudio context is only created after a user gesture (browser autoplay rules);
 * music uses HTMLAudioElement so the ~4 MB tracks stream instead of being decoded eagerly.
 */

export type MusicTrack =
  | 'city'
  | 'space'
  | 'ice'
  | 'lava'
  | 'acid'
  | 'oasis'
  | 'colosseum'
  | 'breach'
  /** Arenas online: Orbital Belt y Cryo Ring. */
  | 'thrusters'
  | 'frozen';

const MUSIC_SOURCES: Record<MusicTrack, string> = {
  city: 'audio/skyline-ascent.mp3',
  space: 'audio/asteroid-field-sprint.mp3',
  ice: 'audio/beacon-in-the-frost.mp3',
  lava: 'audio/one-heart-left.mp3',
  acid: 'audio/acid-swamp-sprint.mp3',
  oasis: 'audio/beneath-the-monolith.mp3',
  colosseum: 'audio/final-stand-at-noon.mp3',
  breach: 'audio/silent-hull-entry.mp3',
  thrusters: 'audio/thrusters-to-maximum.mp3',
  frozen: 'audio/frozen-podium-sprint.mp3',
};
const MUSIC_VOLUME = 0.32;

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private humOsc: OscillatorNode | null = null;
  private humGain: GainNode | null = null;
  private humFilter: BiquadFilterNode | null = null;
  private muted: boolean;
  private musicLevel = 1;
  private sfxLevel = 1;
  private paused = false;
  private lastLaser = 0;
  private musicEls = new Map<MusicTrack, HTMLAudioElement>();
  private musicFades = new Map<MusicTrack, number>();
  private musicDesired: MusicTrack | null = null;
  private musicTrack: MusicTrack | null = null;

  constructor(muted = false) {
    this.muted = muted;
  }

  unlock(): void {
    try {
      if (!this.ctx) {
        const Ctor: typeof AudioContext | undefined =
          window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        this.ctx = new Ctor();
        this.master = this.ctx.createGain();
        this.master.gain.value = this.muted ? 0 : 0.55 * this.sfxLevel;
        this.master.connect(this.ctx.destination);
        this.noise = this.makeNoise();
      }
      void this.ctx.resume();
    } catch {
      this.ctx = null;
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.55 * this.sfxLevel, this.ctx.currentTime, 0.02);
    }
    const current = this.musicTrack ? this.musicEls.get(this.musicTrack) : undefined;
    if (muted || this.paused) {
      current?.pause();
    } else if (this.musicDesired) {
      this.playMusic(this.musicDesired);
    }
  }

  /** Independent music/SFX levels in the 0..1 range. */
  setLevels(music: number, sfx: number): void {
    this.musicLevel = Math.max(0, Math.min(1, music));
    this.sfxLevel = Math.max(0, Math.min(1, sfx));
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(this.muted ? 0 : 0.55 * this.sfxLevel, this.ctx.currentTime, 0.03);
    }
    const current = this.musicTrack ? this.musicEls.get(this.musicTrack) : undefined;
    if (current && !this.musicFades.has(this.musicTrack!)) {
      current.volume = Math.max(0, Math.min(1, MUSIC_VOLUME * this.musicLevel));
    }
  }

  pauseMusic(): void {
    this.paused = true;
    this.engine(false);
    const current = this.musicTrack ? this.musicEls.get(this.musicTrack) : undefined;
    current?.pause();
  }

  resumeMusic(): void {
    this.paused = false;
    if (!this.muted && this.musicDesired) this.playMusic(this.musicDesired);
  }

  // ------------------------------------------------------------------ music

  /**
   * Plays a looping track, or fades out when passed null. Muted sessions keep the
   * request so turning sound back on resumes the current bed.
   */
  music(track: MusicTrack | null): void {
    this.musicDesired = track;
    if (!track) {
      this.stopMusic(0.45);
      return;
    }
    if (this.muted || this.paused) {
      this.stopMusic(0.2);
      return;
    }
    this.playMusic(track);
  }

  private playMusic(track: MusicTrack): void {
    let el = this.musicEls.get(track);
    if (!el) {
      el = new Audio(`${import.meta.env.BASE_URL}${MUSIC_SOURCES[track]}`);
      el.loop = true;
      el.preload = 'auto';
      el.volume = 0;
      el.hidden = true;
      el.dataset.music = track;
      document.body.appendChild(el);
      this.musicEls.set(track, el);
    }
    if (this.musicTrack && this.musicTrack !== track) {
      this.stopMusic(0.35, this.musicTrack);
    }
    this.musicTrack = track;
    if (el.paused && !this.paused) void el.play().catch(() => undefined);
    this.fade(track, MUSIC_VOLUME * this.musicLevel, 600);
  }

  private stopMusic(seconds: number, only?: MusicTrack): void {
    const track = only ?? this.musicTrack;
    if (!track) return;
    const el = this.musicEls.get(track);
    if (!el) return;
    if (!only) this.musicTrack = null;
    this.fade(track, 0, seconds * 1000, () => {
      if (this.musicTrack === track) return;
      el.pause();
      el.currentTime = 0;
    });
  }

  private fade(track: MusicTrack, target: number, ms: number, done?: () => void): void {
    const el = this.musicEls.get(track);
    if (!el) return;
    const previous = this.musicFades.get(track);
    if (previous !== undefined) window.clearInterval(previous);
    const from = el.volume;
    const start = performance.now();
    const step = (): void => {
      const t = Math.min(1, (performance.now() - start) / Math.max(1, ms));
      el.volume = Math.max(0, Math.min(1, from + (target - from) * t));
      if (t >= 1) {
        window.clearInterval(id);
        this.musicFades.delete(track);
        done?.();
      }
    };
    const id = window.setInterval(step, 16);
    this.musicFades.set(track, id);
  }

  private makeNoise(): AudioBuffer | null {
    if (!this.ctx) return null;
    const length = Math.floor(this.ctx.sampleRate * 0.8);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  private tone(
    from: number,
    to: number,
    duration: number,
    type: OscillatorType,
    volume: number,
    delay = 0,
  ): void {
    if (!this.ctx || !this.master || this.muted) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(from, t0);
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + duration);
      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.exponentialRampToValueAtTime(volume, t0 + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      osc.connect(gain).connect(this.master);
      osc.start(t0);
      osc.stop(t0 + duration + 0.02);
    } catch {
      /* audio is cosmetic */
    }
  }

  private burst(duration: number, volume: number, cutoff: number, delay = 0): void {
    if (!this.ctx || !this.master || !this.noise || this.muted) return;
    try {
      const t0 = this.ctx.currentTime + delay;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noise;
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(cutoff, t0);
      filter.frequency.exponentialRampToValueAtTime(Math.max(80, cutoff * 0.18), t0 + duration);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(volume, t0);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
      src.connect(filter).connect(gain).connect(this.master);
      src.start(t0);
      src.stop(t0 + duration + 0.02);
    } catch {
      /* audio is cosmetic */
    }
  }

  laser(): void {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    if (now - this.lastLaser < 0.05) return;
    this.lastLaser = now;
    this.tone(1100, 320, 0.07, 'square', 0.06);
    this.tone(2200, 900, 0.04, 'sawtooth', 0.025);
  }

  hit(): void {
    this.tone(1400, 700, 0.05, 'triangle', 0.05);
  }

  explosion(big = false): void {
    this.burst(big ? 0.85 : 0.42, big ? 0.4 : 0.22, big ? 900 : 1400);
    this.tone(big ? 110 : 150, 40, big ? 0.6 : 0.3, 'sine', big ? 0.3 : 0.14);
  }

  ring(): void {
    this.tone(720, 720, 0.1, 'sine', 0.1);
    this.tone(1080, 1080, 0.14, 'sine', 0.08, 0.06);
  }

  damage(): void {
    this.tone(180, 55, 0.28, 'sawtooth', 0.22);
    this.burst(0.2, 0.14, 700);
  }

  overheat(): void {
    this.burst(0.5, 0.16, 2400);
    this.tone(420, 120, 0.4, 'sawtooth', 0.1);
  }

  roll(): void {
    this.tone(320, 980, 0.22, 'sine', 0.1);
    this.tone(160, 420, 0.28, 'triangle', 0.06, 0.02);
  }

  missile(): void {
    this.tone(180, 620, 0.18, 'sawtooth', 0.1);
    this.burst(0.35, 0.12, 1800, 0.02);
  }

  ready(): void {
    this.tone(660, 660, 0.08, 'sine', 0.08);
    this.tone(990, 990, 0.12, 'sine', 0.07, 0.08);
  }

  warn(): void {
    this.tone(240, 240, 0.14, 'square', 0.09);
    this.tone(180, 180, 0.16, 'square', 0.08, 0.18);
  }

  siren(): void {
    // Alternating low-high square wave for retro siren effect
    this.tone(200, 200, 0.04, 'square', 0.02);
    this.tone(800, 800, 0.04, 'square', 0.02, 0.06);
  }

  boom(): void {
    this.burst(1.1, 0.5, 1100);
    this.tone(90, 30, 0.9, 'sine', 0.4);
  }

  ui(): void {
    this.tone(620, 780, 0.07, 'sine', 0.06);
  }

  /** Continuous engine drone whose pitch follows ship speed. */
  engine(on: boolean, intensity = 0): void {
    if (!this.ctx || !this.master) return;
    try {
      if (on && !this.humOsc) {
        const osc = this.ctx.createOscillator();
        const filter = this.ctx.createBiquadFilter();
        const gain = this.ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.value = 52;
        filter.type = 'lowpass';
        filter.frequency.value = 260;
        gain.gain.value = 0.0001;
        osc.connect(filter).connect(gain).connect(this.master);
        osc.start();
        gain.gain.setTargetAtTime(0.028, this.ctx.currentTime, 0.4);
        this.humOsc = osc;
        this.humGain = gain;
        this.humFilter = filter;
      } else if (!on && this.humOsc) {
        this.humGain?.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.15);
        const osc = this.humOsc;
        this.humOsc = null;
        this.humGain = null;
        this.humFilter = null;
        setTimeout(() => {
          try {
            osc.stop();
          } catch {
            /* already stopped */
          }
        }, 400);
      }
      if (on && this.humOsc) {
        const target = 48 + Math.min(1, Math.abs(intensity)) * 34;
        this.humOsc.frequency.setTargetAtTime(target, this.ctx.currentTime, 0.15);
        this.humFilter?.frequency.setTargetAtTime(220 + Math.min(1, intensity) * 420, this.ctx.currentTime, 0.2);
      }
    } catch {
      /* audio is cosmetic */
    }
  }

  dispose(): void {
    this.engine(false);
    this.music(null);
    for (const id of this.musicFades.values()) window.clearInterval(id);
    this.musicFades.clear();
    for (const el of this.musicEls.values()) {
      el.pause();
      el.removeAttribute('src');
      el.remove();
    }
    this.musicEls.clear();
    this.musicTrack = null;
    try {
      void this.ctx?.close();
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.master = null;
  }
}
