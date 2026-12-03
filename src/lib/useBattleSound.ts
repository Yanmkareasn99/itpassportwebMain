import { useCallback, useEffect, useRef, useState } from 'react';

const storageKey = 'manabi-battle-sound';
const cues = {
  start: [392, 523, 659],
  correct: [523, 659],
  incorrect: [330, 262],
  victory: [392, 523, 659, 784],
  result: [392, 330],
} as const;

export type BattleSound = keyof typeof cues;

export function useBattleSound() {
  const [enabled, setEnabled] = useState(() => {
    try { return window.localStorage.getItem(storageKey) === 'on'; } catch { return false; }
  });
  const audio = useRef<AudioContext | null>(null);
  const output = useRef<GainNode | null>(null);

  const unlock = useCallback(() => {
    if (!window.AudioContext) return;
    try {
      if (!audio.current) {
        const context = new AudioContext();
        const volume = context.createGain();
        volume.connect(context.destination);
        output.current = volume;
        audio.current = context;
      }
      if (audio.current.state === 'suspended') void audio.current.resume().catch(() => {});
    } catch {
      // Audio can be unavailable under device or browser restrictions.
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener('pointerdown', unlock, { once: true, capture: true });
    window.addEventListener('keydown', unlock, { once: true, capture: true });
    return () => {
      window.removeEventListener('pointerdown', unlock, true);
      window.removeEventListener('keydown', unlock, true);
    };
  }, [enabled, unlock]);

  useEffect(() => () => {
    void audio.current?.close().catch(() => {});
    audio.current = null;
    output.current = null;
  }, []);

  const toggle = () => {
    const next = !enabled;
    if (next) unlock();
    if (output.current) output.current.gain.value = Number(next);
    try { window.localStorage.setItem(storageKey, next ? 'on' : 'off'); } catch { /* Keep session preference. */ }
    setEnabled(next);
  };

  const play = useCallback((cue: BattleSound) => {
    const context = audio.current;
    if (!enabled || context?.state !== 'running' || !output.current) return;
    const volume = output.current;
    cues[cue].forEach((note, index) => {
      const oscillator = context.createOscillator();
      const envelope = context.createGain();
      const start = context.currentTime + index * 0.105;
      oscillator.type = 'sine';
      oscillator.frequency.value = note;
      oscillator.connect(envelope).connect(volume);
      envelope.gain.setValueAtTime(0.001, start);
      envelope.gain.exponentialRampToValueAtTime(0.085, start + 0.025);
      envelope.gain.exponentialRampToValueAtTime(0.001, start + 0.12);
      oscillator.start(start);
      oscillator.stop(start + 0.125);
    });
  }, [enabled]);

  return { enabled, toggle, play };
}
