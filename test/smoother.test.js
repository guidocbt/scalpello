import { describe, it, expect } from 'vitest';
import { Smoother } from '../src/dsp/smoother.js';

describe('Smoother', () => {
  it('converge al target senza oltrepassarlo e si ferma esattamente', () => {
    const s = new Smoother(0);
    s.setTime(10);
    s.prepare(48000);
    s.setTarget(1);
    let prev = 0;
    for (let i = 0; i < 48000; i++) {
      const v = s.next();
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(1);
      prev = v;
    }
    expect(s.current).toBe(1);
    expect(s.isSettled()).toBe(true);
  });

  it('dopo una costante di tempo ha percorso circa il 63%', () => {
    for (const sr of [44100, 48000]) {
      const s = new Smoother(0);
      s.setTime(10);
      s.prepare(sr);
      s.setTarget(1);
      const n = Math.round(0.01 * sr);
      let v = 0;
      for (let i = 0; i < n; i++) v = s.next();
      expect(v).toBeGreaterThan(0.62);
      expect(v).toBeLessThan(0.64);
    }
  });

  it('tempo zero = salto immediato', () => {
    const s = new Smoother(0);
    s.prepare(48000);
    s.setTarget(5);
    expect(s.next()).toBe(5);
  });
});
