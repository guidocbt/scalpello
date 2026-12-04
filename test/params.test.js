import { describe, it, expect } from 'vitest';
import {
  PARAMS, PARAM_COUNT, paramIndex, toNormalized, fromNormalized, clampParam, trackParamsForPage,
} from '../src/params.js';

describe('registro parametri', () => {
  it('id unici, indici consecutivi, default nel range', () => {
    const ids = new Set();
    PARAMS.forEach((p, i) => {
      expect(p.index).toBe(i);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(p.def).toBeGreaterThanOrEqual(p.min);
      expect(p.def).toBeLessThanOrEqual(p.max);
      expect(['lin', 'exp']).toContain(p.curve);
      if (p.curve === 'exp') expect(p.min).toBeGreaterThan(0);
      expect(p.smoothMs).toBeGreaterThanOrEqual(0);
    });
    expect(PARAMS.length).toBe(PARAM_COUNT);
  });

  it('normalizzazione andata e ritorno', () => {
    for (const p of PARAMS) {
      for (const n of [0, 0.25, 0.5, 0.75, 1]) {
        const v = fromNormalized(p, n);
        expect(v).toBeGreaterThanOrEqual(p.min);
        expect(v).toBeLessThanOrEqual(p.max);
        if (!p.step) expect(toNormalized(p, v)).toBeCloseTo(n, 5);
      }
    }
  });

  it('curva esponenziale del cutoff: metà corsa ≈ 632 Hz', () => {
    const p = PARAMS[paramIndex('t1.filter.cutoff')];
    expect(fromNormalized(p, 0.5)).toBeCloseTo(Math.sqrt(20 * 20000), 0);
  });

  it('clamp gestisce NaN e step', () => {
    const p = PARAMS[paramIndex('t1.tape.reverse')];
    expect(clampParam(p, NaN)).toBe(0);
    expect(clampParam(p, 0.7)).toBe(1);
  });

  it('ogni pagina (e modalità della sorgente) ha slot unici', () => {
    for (const [page, mode] of [['sorgente', 0], ['sorgente', 1], ['sorgente', 2], ['filtro', 0]]) {
      const slots = [...trackParamsForPage(0, page, mode, 0), ...trackParamsForPage(0, page, mode, 1)];
      const used = PARAMS.filter((p) => p.track === 0 && p.page === page && (p.mode === undefined || p.mode === mode));
      expect(slots.filter(Boolean).length).toBe(used.length);
    }
  });

  it('la pagina MIX mostra volume e pan delle 4 tracce', () => {
    const slots = trackParamsForPage(0, 'mix');
    expect(slots.map((p) => p.id)).toEqual([
      't1.track.level', 't2.track.level', 't3.track.level', 't4.track.level',
      't1.track.pan', 't2.track.pan', 't3.track.pan', 't4.track.pan',
    ]);
  });
});

describe('banchi e pulsanti di pagina', () => {
  it('GRANI ha due banchi: A con 8 encoder, B con REVERSE e FORMA', async () => {
    const { trackParamsForPage, pageBanks, pageButtons } = await import('../src/params.js');
    expect(pageBanks('grani')).toBe(2);
    expect(pageBanks('filtro')).toBe(1);
    const a = trackParamsForPage(2, 'grani', 0, 0);
    expect(a.every((p) => p && p.track === 2)).toBe(true);
    const b = trackParamsForPage(2, 'grani', 0, 1);
    expect(b[0].key).toBe('grains.reverse');
    expect(b[1].key).toBe('grains.shape');
    expect(b.slice(2).every((p) => p === null)).toBe(true);
    expect(pageButtons(1, 'grani').map((p) => p.key)).toEqual(['grains.on', 'grains.freeze']);
  });

  it('INGRESSO e MONITOR sono raggiungibili in tutte le modalità della sorgente', async () => {
    const { trackParamsForPage, pageBanks } = await import('../src/params.js');
    expect(pageBanks('sorgente', 0)).toBe(1);
    const tape = trackParamsForPage(0, 'sorgente', 0, 0).map((p) => p && p.key);
    expect(tape.slice(6)).toEqual(['tape.inGain', 'tape.monitor']);
    for (const mode of [1, 2]) {
      expect(pageBanks('sorgente', mode)).toBe(2);
      const a = trackParamsForPage(0, 'sorgente', mode, 0).map((p) => p && p.key);
      expect(a).not.toContain('tape.monitor');
      const b = trackParamsForPage(0, 'sorgente', mode, 1).map((p) => p && p.key);
      expect(b.slice(0, 2)).toEqual(['tape.inGain', 'tape.monitor']);
    }
  });
});
