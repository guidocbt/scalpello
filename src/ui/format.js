// Formattazione dei valori per unità.
import { DELAY_DIVISIONS } from '../dsp/space.js';
const MODES = ['LP', 'BP', 'HP', 'NOTCH'];
const SHAPES = ['HANN', 'TRAP', 'PERC'];

export function formatValue(p, v) {
  switch (p.unit) {
    case 'Hz':
      return v >= 1000 ? { text: (v / 1000).toFixed(v >= 10000 ? 1 : 2), unit: 'kHz' } : { text: v.toFixed(0), unit: 'Hz' };
    case 'dB':
      if (p.key.endsWith('level') && v <= -60) return { text: '−∞', unit: 'dB' };
      if (p.key === 'color.drive' && v <= 0) return { text: 'OFF', unit: '' };
      return { text: (v > 0 ? '+' : '') + v.toFixed(1), unit: 'dB' };
    case '%':
      return { text: (v * 100).toFixed(0), unit: '%' };
    case 'ms':
      if (v >= 1000) return { text: (v / 1000).toFixed(2), unit: 's' };
      if (p.key === 'poly.glide' && v <= 1) return { text: 'OFF', unit: '' };
      return { text: v < 10 ? v.toFixed(1) : v.toFixed(0), unit: 'ms' };
    case 'oct': {
      const semis = v * 12;
      return { text: (semis > 0 ? '+' : '') + semis.toFixed(1), unit: 'st' };
    }
    case 'st':
      return { text: (v > 0 ? '+' : '') + v.toFixed(1), unit: 'st' };
    case 'int':
      return { text: v.toFixed(0), unit: '' };
    case 'pan': {
      if (Math.abs(v) < 0.005) return { text: 'C', unit: '' };
      return { text: `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`, unit: '' };
    }
    case 'switch':
      return { text: v >= 0.5 ? 'ON' : 'OFF', unit: '' };
    case 'mode': {
      const i = Math.min(2, Math.floor(v));
      const f = v - i;
      if (f < 0.04) return { text: MODES[i], unit: '' };
      if (f > 0.96) return { text: MODES[i + 1], unit: '' };
      return { text: `${MODES[i]}›${MODES[i + 1]}`, unit: `${Math.round(f * 100)}%` };
    }
    case 'bits':
      return v >= 24 ? { text: 'OFF', unit: '' } : { text: v.toFixed(1), unit: 'bit' };
    case 'x':
      return v <= 1.005 ? { text: 'OFF', unit: '' } : { text: '÷' + (v < 10 ? v.toFixed(1) : v.toFixed(0)), unit: '' };
    case 'ratio':
      return v <= 1.005 ? { text: 'OFF', unit: '' } : { text: (v < 10 ? v.toFixed(1) : v.toFixed(0)) + ':1', unit: '' };
    case 'div':
      return { text: DELAY_DIVISIONS[Math.max(0, Math.min(DELAY_DIVISIONS.length - 1, Math.round(v)))].name, unit: '' };
    case 'tone':
      if (Math.abs(v) < 0.01) return { text: 'PIATTO', unit: '' };
      return { text: `${v < 0 ? 'SCURO' : 'SOTTILE'} ${Math.round(Math.abs(v) * 100)}`, unit: '%' };
    case 'shape':
      return { text: SHAPES[Math.max(0, Math.min(2, Math.round(v)))], unit: '' };
    case 'bpm':
      return { text: v.toFixed(1), unit: 'bpm' };
    default:
      return { text: v.toFixed(2), unit: p.unit || '' };
  }
}
