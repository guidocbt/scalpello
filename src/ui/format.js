// Formattazione dei valori per unità.
import { DELAY_DIVISIONS } from '../dsp/space.js';
import { MOD_DIVISIONS } from '../dsp/modulators.js';
import { MOD_TARGETS, PARAMS, PAGES } from '../params.js';
const MODES = ['LP', 'BP', 'HP', 'NOTCH'];
const SHAPES = ['HANN', 'TRAP', 'PERC'];
const MOD_TYPES = ['LFO', 'ENV', 'SEQ'];
const LFO_SHAPES = ['SENO', 'TRIANG', 'DENTE', 'QUADRA', 'S&H', 'CASUALE'];
const PAGE_SHORT = { sorgente: 'SRC', grani: 'GRN', filtro: 'FLT', colore: 'COL', spazio: 'SPZ', mix: 'MIX' };

/** Nome breve di una destinazione di modulazione (indice nella tabella dei target). */
export function targetLabel(t) {
  if (t < 0 || t >= MOD_TARGETS.length) return '—';
  const p = PARAMS[PARAMS.findIndex((q) => q.track === 0) + MOD_TARGETS[t]];
  const page = p.page || (p.key.startsWith('track.') ? 'mix' : 'sorgente');
  return `${PAGE_SHORT[page] || page.toUpperCase()} ${p.short}`;
}

/** Nome completo di una destinazione (per i messaggi). */
export function targetName(t) {
  if (t < 0 || t >= MOD_TARGETS.length) return 'nessuna';
  const p = PARAMS[PARAMS.findIndex((q) => q.track === 0) + MOD_TARGETS[t]];
  const page = PAGES.find((g) => g.id === p.page);
  return page ? `${page.name} · ${p.name}` : p.name;
}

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
    case 'modtype':
      return { text: MOD_TYPES[Math.max(0, Math.min(2, Math.round(v)))], unit: '' };
    case 'lfoshape':
      return { text: LFO_SHAPES[Math.max(0, Math.min(5, Math.round(v)))], unit: '' };
    case 'moddiv':
      return { text: MOD_DIVISIONS[Math.max(0, Math.min(MOD_DIVISIONS.length - 1, Math.round(v)))].name, unit: '' };
    case 'deg':
      return { text: Math.round(v * 360).toString(), unit: '°' };
    case 'bip':
      return { text: (v > 0.005 ? '+' : '') + Math.round(v * 100), unit: '%' };
    case 'dest':
      return { text: targetLabel(Math.round(v)), unit: '' };
    case 'shape':
      return { text: SHAPES[Math.max(0, Math.min(2, Math.round(v)))], unit: '' };
    case 'bpm':
      return { text: v.toFixed(1), unit: 'bpm' };
    default:
      return { text: v.toFixed(2), unit: p.unit || '' };
  }
}
