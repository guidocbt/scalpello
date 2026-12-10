import { describe, it, expect } from 'vitest';
import { parseMidi, MSG } from '../src/midi/parse.js';
import { BpmEstimator } from '../src/midi/clockIn.js';
import { ClockOutScheduler, unwrapNear } from '../src/midi/clockOut.js';
import { MidiMap, ccToValue } from '../src/midi/learn.js';
import { PARAMS, paramIndex } from '../src/params.js';
import { CLOCK_PPQN } from '../src/dsp/clock.js';

describe('parseMidi', () => {
  it('note, CC e messaggi di sistema', () => {
    expect(parseMidi([0x92, 60, 100])).toMatchObject({ kind: MSG.NOTE_ON, ch: 2, a: 60, b: 100 });
    expect(parseMidi([0x90, 60, 0]).kind).toBe(MSG.NOTE_OFF);
    expect(parseMidi([0x81, 61, 40])).toMatchObject({ kind: MSG.NOTE_OFF, ch: 1, a: 61 });
    expect(parseMidi([0xbf, 74, 127])).toMatchObject({ kind: MSG.CC, ch: 15, a: 74, b: 127 });
    expect(parseMidi([0xf8]).kind).toBe(MSG.CLOCK);
    expect(parseMidi([0xfa]).kind).toBe(MSG.START);
    expect(parseMidi([0xfb]).kind).toBe(MSG.CONTINUE);
    expect(parseMidi([0xfc]).kind).toBe(MSG.STOP);
    expect(parseMidi([0xf2, 0x10, 0x01])).toMatchObject({ kind: MSG.SPP, a: 0x10 + 128 });
  });
  it('ignora messaggi incompleti o non gestiti', () => {
    expect(parseMidi([0x90, 60]).kind).toBe(MSG.NONE);
    expect(parseMidi([0xe0, 0, 64]).kind).toBe(MSG.NONE); // pitch bend
    expect(parseMidi([0xf0, 1, 2, 0xf7]).kind).toBe(MSG.NONE);
    expect(parseMidi([]).kind).toBe(MSG.NONE);
  });
});

describe('BpmEstimator', () => {
  const feed = (e, bpm, n, t0 = 0, jitter = 0) => {
    const dt = 60000 / (bpm * CLOCK_PPQN);
    let r = 0;
    for (let i = 0; i < n; i++) r = e.tick(t0 + i * dt + (jitter ? ((i * 37) % 7 - 3) * jitter / 3 : 0));
    return r;
  };
  it('stima il BPM entro 0.1 anche con ±1 ms di jitter', () => {
    expect(feed(new BpmEstimator(), 120, 100)).toBeCloseTo(120, 1);
    expect(Math.abs(feed(new BpmEstimator(), 97.3, 200, 0, 1) - 97.3)).toBeLessThanOrEqual(0.2);
  });
  it('si azzera dopo una pausa lunga e serve qualche tick per ripartire', () => {
    const e = new BpmEstimator();
    feed(e, 120, 50);
    expect(e.tick(1e6)).toBe(0);
    expect(feed(e, 90, 30, 1e6 + 60000 / (90 * CLOCK_PPQN))).toBeCloseTo(90, 1);
  });
  it('limita all\'intervallo 40–240', () => {
    expect(feed(new BpmEstimator(), 300, 60)).toBe(240);
  });
});

describe('ClockOutScheduler', () => {
  it('unwrapNear', () => {
    expect(unwrapNear(10, 64, 10 + 64 * 5 + 3)).toBe(10 + 64 * 5);
    expect(unwrapNear(63, 64, 64 * 3 + 1)).toBe(64 * 2 + 63);
  });

  it('Start sulla battuta, poi 24 tick per quarto equidistanti', () => {
    const s = new ClockOutScheduler();
    s.observe(1.5);
    s.begin(1.5);
    const out = [];
    // posizione 1.5 al tempo 0, 120 BPM: la battuta 4 cade a 1250 ms
    s.schedule(1.5, 0, 120, 0, 1990, (k, t) => out.push([k, t]));
    expect(out[0][0]).toBe('start');
    expect(out[0][1]).toBeCloseTo(1250, 6);
    const ticks = out.filter((x) => x[0] === 'tick').map((x) => x[1]);
    expect(ticks[0]).toBeCloseTo(1250, 6);
    expect(ticks.length).toBe(36); // ceil((1990 − 1250) / (500/24))
    for (let i = 1; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeCloseTo(500 / 24, 6);
  });

  it('chiamate successive non duplicano né saltano tick', () => {
    const s = new ClockOutScheduler();
    s.begin(0);
    const times = [];
    for (let now = 0; now < 3000; now += 25) {
      s.schedule(now / 500, now, 120, now, now + 120, (k, t) => { if (k === 'tick') times.push(t); });
    }
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeCloseTo(500 / 24, 3);
  });

  it('un riferimento che oscilla di ±4 ms non si trasforma in jitter dei tick', () => {
    const s = new ClockOutScheduler();
    s.begin(0);
    const times = [];
    let k = 0;
    for (let now = 0; now < 10000; now += 25) {
      const noise = ((k++ * 7919) % 9 - 4); // ±4 ms deterministico
      s.schedule(now / 500, now + noise, 120, now, now + 120, (kind, t) => { if (kind === 'tick') times.push(t); });
    }
    let maxDev = 0;
    for (let i = 1; i < times.length; i++) maxDev = Math.max(maxDev, Math.abs(times[i] - times[i - 1] - 500 / 24));
    expect(maxDev).toBeLessThan(0.6);
    // e non deriva: l'ultimo tick resta entro pochi ms dalla posizione vera
    const last = times.length - 1;
    expect(Math.abs(times[last] - last * 500 / 24)).toBeLessThan(5);
  });

  it('observe ricostruisce la posizione oltre il modulo e segnala i salti indietro', () => {
    const s = new ClockOutScheduler();
    s.observe(60);
    expect(s.observe(2)).toBe(false); // 60 → 66 attraverso il modulo 64
    expect(s.beatAbs).toBeCloseTo(66, 9);
    expect(s.observe(0)).toBe(true); // Start esterno: indietro
  });

  it('dopo una lunga sospensione riparte senza una raffica di tick', () => {
    const s = new ClockOutScheduler();
    s.begin(0);
    s.startPending = false;
    let n = 0;
    s.schedule(100, 50000, 120, 50000, 50120, () => { n++; });
    expect(n).toBeLessThanOrEqual(7);
  });
});

describe('MidiMap', () => {
  it('un CC per parametro e un parametro per CC', () => {
    const m = new MidiMap();
    const a = paramIndex('t1.filter.cutoff');
    const b = paramIndex('t2.filter.cutoff');
    m.learn(0, 74, a);
    expect(m.lookup(0, 74)).toBe(a);
    expect(m.lookup(1, 74)).toBe(-1);
    m.learn(0, 74, b); // lo stesso CC passa a un altro parametro
    expect(m.lookup(0, 74)).toBe(b);
    m.learn(0, 71, b); // lo stesso parametro passa a un altro CC
    expect(m.lookup(0, 74)).toBe(-1);
    expect(m.ccOf(b)).toEqual({ ch: 0, cc: 71 });
    expect(m.size).toBe(1);
  });
  it('salvataggio per id e ripristino; ignora voci non valide', () => {
    const m = new MidiMap();
    m.learn(3, 1, paramIndex('t3.grains.mix'));
    const json = JSON.parse(JSON.stringify(m));
    expect(json).toEqual([{ ch: 3, cc: 1, id: 't3.grains.mix' }]);
    const n = new MidiMap();
    n.fromJSON([...json, { ch: 0, cc: 2, id: 'non.esiste' }, { ch: 99, cc: 1, id: 't1.filter.cutoff' }, null]);
    expect(n.size).toBe(1);
    expect(n.lookup(3, 1)).toBe(paramIndex('t3.grains.mix'));
  });
  it('ccToValue segue la curva e gli interruttori', () => {
    const cut = PARAMS[paramIndex('t1.filter.cutoff')];
    expect(ccToValue(cut, 0)).toBeCloseTo(20, 6);
    expect(ccToValue(cut, 127)).toBeCloseTo(20000, 1);
    expect(ccToValue(cut, 64)).toBeGreaterThan(600); // esponenziale: metà corsa ≈ 640 Hz
    expect(ccToValue(cut, 64)).toBeLessThan(700);
    const sw = PARAMS[paramIndex('t1.grains.on')];
    expect(ccToValue(sw, 63)).toBe(0);
    expect(ccToValue(sw, 64)).toBe(1);
    const shape = PARAMS[paramIndex('t1.grains.shape')];
    for (let v = 0; v < 128; v++) expect(Number.isInteger(ccToValue(shape, v))).toBe(true);
  });
});
