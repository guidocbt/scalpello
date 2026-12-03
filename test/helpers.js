// Utilità per i test: segnali deterministici e controlli su NaN, denormali e livelli.
export const FLT_MIN_NORMAL = 1.1754943508222875e-38;

export function lcg(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296 * 2 - 1;
  };
}

export function sine(n, freq, sr, amp = 0.5, phase = 0) {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * freq * (i / sr) + phase);
  return out;
}

export function noise(n, seed = 1, amp = 0.5) {
  const r = lcg(seed);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * r();
  return out;
}

/** Elabora un intero buffer a blocchi con un modulo che espone process(inL,inR,outL,outR,n). */
export function runBlocks(mod, inL, inR, block = 128, onBlock) {
  const n = inL.length;
  const outL = new Float32Array(n);
  const outR = new Float32Array(n);
  for (let off = 0, b = 0; off < n; off += block, b++) {
    const m = Math.min(block, n - off);
    if (onBlock) onBlock(b, off);
    mod.process(inL.subarray(off, off + m), inR.subarray(off, off + m),
      outL.subarray(off, off + m), outR.subarray(off, off + m), m);
  }
  return [outL, outR];
}

export function stats(buf) {
  let nan = 0, denormal = 0, peak = 0, sumSq = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i];
    if (!Number.isFinite(x)) { nan++; continue; }
    const a = Math.abs(x);
    if (a !== 0 && a < FLT_MIN_NORMAL) denormal++;
    if (a > peak) peak = a;
    sumSq += x * x;
  }
  return { nan, denormal, peak, rms: Math.sqrt(sumSq / Math.max(1, buf.length)) };
}

export function expectClean(expect, ...bufs) {
  for (const b of bufs) {
    const s = stats(b);
    expect(s.nan).toBe(0);
    expect(s.denormal).toBe(0);
  }
}

export function rms(buf, from = 0, to = buf.length) {
  let s = 0;
  for (let i = from; i < to; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / Math.max(1, to - from));
}
