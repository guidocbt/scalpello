import { describe, it, expect } from 'vitest';
import { parseAiff, isAiff } from '../src/io/aiff.js';

// Costruisce un AIFF di prova (PCM big-endian o 'sowt' in AIFC).
function makeAiff({ channels, bits, sampleRate, frames, aifc = false, comp = 'NONE' }) {
  const bytes = bits / 8;
  const dataLen = frames * channels * bytes;
  const commLen = aifc ? 24 : 18;
  const total = 12 + 8 + commLen + 8 + 8 + dataLen;
  const buf = new ArrayBuffer(total);
  const v = new DataView(buf);
  const w4 = (off, s) => { for (let i = 0; i < 4; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  w4(0, 'FORM'); v.setUint32(4, total - 8); w4(8, aifc ? 'AIFC' : 'AIFF');
  let o = 12;
  w4(o, 'COMM'); v.setUint32(o + 4, commLen); o += 8;
  v.setUint16(o, channels); v.setUint32(o + 2, frames); v.setUint16(o + 6, bits);
  // 80-bit extended
  const e = Math.floor(Math.log2(sampleRate));
  v.setUint16(o + 8, 16383 + e);
  const mant = sampleRate / 2 ** e; // 1.xxx
  v.setUint32(o + 10, Math.floor(mant * 2 ** 31));
  v.setUint32(o + 14, 0);
  if (aifc) { w4(o + 18, comp); v.setUint8(o + 22, 0); v.setUint8(o + 23, 0); }
  o += commLen;
  w4(o, 'SSND'); v.setUint32(o + 4, dataLen + 8); v.setUint32(o + 8, 0); v.setUint32(o + 12, 0); o += 16;
  const little = comp === 'sowt';
  const expected = [];
  for (let c = 0; c < channels; c++) expected.push(new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
      const x = Math.sin(i * 0.1 + c) * 0.5;
      if (bits === 16) { const n = Math.round(x * 32767); v.setInt16(o, n, little); expected[c][i] = n / 32768; }
      else if (bits === 24) {
        const n = Math.round(x * 8388607) & 0xffffff;
        const bs = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
        if (little) bs.reverse();
        bs.forEach((b, k) => v.setUint8(o + k, b));
        expected[c][i] = Math.round(x * 8388607) / 8388608;
      }
      o += bytes;
    }
  }
  return { buf, expected };
}

describe('AIFF', () => {
  it('riconosce l\'intestazione', () => {
    expect(isAiff(makeAiff({ channels: 1, bits: 16, sampleRate: 44100, frames: 10 }).buf)).toBe(true);
    expect(isAiff(new ArrayBuffer(16))).toBe(false);
  });

  for (const cfg of [
    { channels: 1, bits: 16, sampleRate: 44100, frames: 1000 },
    { channels: 2, bits: 24, sampleRate: 48000, frames: 777 },
    { channels: 2, bits: 16, sampleRate: 96000, frames: 500, aifc: true, comp: 'sowt' },
  ]) {
    it(`decodifica ${cfg.channels} ch / ${cfg.bits} bit / ${cfg.sampleRate} Hz${cfg.aifc ? ' AIFC ' + cfg.comp : ''}`, () => {
      const { buf, expected } = makeAiff(cfg);
      const r = parseAiff(buf);
      expect(r.sampleRate).toBe(cfg.sampleRate);
      expect(r.channels.length).toBe(cfg.channels);
      for (let c = 0; c < cfg.channels; c++) {
        expect(r.channels[c].length).toBe(cfg.frames);
        for (let i = 0; i < cfg.frames; i += 37) expect(r.channels[c][i]).toBeCloseTo(expected[c][i], 6);
      }
    });
  }
});
