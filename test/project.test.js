import { describe, it, expect } from 'vitest';
import { wavHeader, encodeFloatWav, encodePcm24 } from '../src/io/wav.js';
import { crc32, zipParts, readZip } from '../src/io/zip.js';
import { paramsToJson, applyParams, projectToZip, projectFromZip, validateProject } from '../src/io/project.js';
import { defaultValues, paramIndex } from '../src/params.js';
import { MasterRecorder, RECORDER_CHUNK } from '../src/dsp/recorder.js';
import { noise } from './helpers.js';

const join = async (parts) => new Uint8Array(await new Blob(parts).arrayBuffer());

describe('wav', () => {
  it('intestazione PCM 24 bit coerente', () => {
    const v = new DataView(wavHeader(100, 48000, 24, 1).buffer);
    expect(v.getUint32(4, true)).toBe(36 + 600);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(28, true)).toBe(48000 * 6);
    expect(v.getUint16(34, true)).toBe(24);
    expect(v.getUint32(40, true)).toBe(600);
  });

  it('PCM 24: valori, segno e clip', () => {
    const b = encodePcm24(Float32Array.of(0.5, 2), Float32Array.of(-0.5, -2));
    const read = (o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) << 8 >> 8;
    expect([read(0), read(3), read(6), read(9)]).toEqual([4194304, -4194304, 8388607, -8388608]);
  });

  it('float 32: senza perdite, anche oltre 1', () => {
    const w = encodeFloatWav(Float32Array.of(1.5), Float32Array.of(-0.25), 44100);
    const v = new DataView(w.buffer);
    expect(v.getFloat32(44, true)).toBe(1.5);
    expect(v.getFloat32(48, true)).toBe(-0.25);
  });
});

describe('zip', () => {
  it('crc32 noto', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('scrive e rilegge', async () => {
    const bytes = await join(zipParts([{ name: 'a.txt', data: Uint8Array.of(1, 2, 3) }, { name: 'd/è.bin', data: new Uint8Array(0) }]));
    const files = await readZip(bytes);
    expect([...files.keys()]).toEqual(['a.txt', 'd/è.bin']);
    expect([...files.get('a.txt')]).toEqual([1, 2, 3]);
  });

  it('rifiuta dati alterati e file non zip', async () => {
    const bytes = await join(zipParts([{ name: 'a', data: Uint8Array.of(9, 9, 9) }]));
    bytes[31] ^= 1;
    await expect(readZip(bytes)).rejects.toThrow();
    await expect(readZip(new Uint8Array(100))).rejects.toThrow('non è uno zip');
  });
});

describe('progetto', () => {
  it('parametri: salva solo le differenze e ripristina i default', () => {
    const values = defaultValues();
    const cut = paramIndex('t2.filter.cutoff');
    const def = values[cut];
    values[cut] = 800;
    const json = paramsToJson((i) => values[i]);
    expect(json).toEqual({ 't2.filter.cutoff': 800 });
    const target = defaultValues();
    target[paramIndex('t1.filter.cutoff')] = 123;
    applyParams(json, (i, v) => { target[i] = v; });
    expect(target[cut]).toBe(800);
    expect(target[paramIndex('t1.filter.cutoff')]).toBe(def);
  });

  it('ignora id sconosciuti e limita i valori', () => {
    const target = defaultValues();
    applyParams({ 'x.y': 1, 't1.filter.cutoff': 1e9, bpm: 'ciao' }, (i, v) => { target[i] = v; });
    expect(target[paramIndex('t1.filter.cutoff')]).toBe(20000);
    expect(target[paramIndex('bpm')]).toBe(120);
  });

  it('giro completo nello zip', async () => {
    const L = noise(1000, 1), R = noise(1000, 2);
    const parts = projectToZip({ name: 'prova', params: { bpm: 90 }, midi: [], tracks: [null, { L, R, sampleRate: 48000 }, null, null] });
    const { json, wavs } = await projectFromZip(await join(parts));
    expect(json.name).toBe('prova');
    expect(json.params.bpm).toBe(90);
    expect(wavs.map(Boolean)).toEqual([false, true, false, false]);
    expect(wavs[1]).toEqual(encodeFloatWav(L, R, 48000));
  });

  it('rifiuta formati estranei o futuri', () => {
    expect(() => validateProject({})).toThrow();
    expect(() => validateProject({ format: 'scalpello-project', version: 99 })).toThrow('più nuova');
  });
});

describe('registratore del master', () => {
  it('consegna blocchi pieni e il resto allo stop, senza perdere campioni', () => {
    const got = [];
    const rec = new MasterRecorder((L, R, n) => got.push(...L.subarray(0, n)));
    const input = noise(RECORDER_CHUNK * 2 + 300, 3);
    rec.process(input.subarray(0, 128), input.subarray(0, 128), 128); // fermo: ignorato
    rec.start();
    for (let o = 0; o < input.length; o += 128) {
      const b = input.subarray(o, o + 128);
      rec.process(b, b, b.length);
    }
    rec.stop();
    expect(got.length).toBe(input.length);
    expect(Float32Array.from(got)).toEqual(input);
  });
});
