import { readFileSync } from 'node:fs';

// Works out each theme's colours from styles.css the way the browser does: the theme's block, then the role layer,
// resolving var() and color-mix(in srgb, …). Only what the colour layers use is supported.
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

function declarations(selector) {
  const escaped = selector.replace(/[[\]().*+?^$|\\]/g, '\\$&');
  const body = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1];
  if (!body) throw new Error(`No block for ${selector}`);
  const result = {};
  for (const part of body.split(';')) {
    const at = part.indexOf(':');
    const name = part.slice(0, at).trim();
    if (name.startsWith('--')) result[name] = part.slice(at + 1).trim();
  }
  return result;
}

const roles = declarations(':root,[data-palette]');
const rootTokens = declarations(':root');

// Splits on commas that are not inside parentheses.
function splitArguments(text) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

function parseHex(hex) {
  const digits = hex.slice(1);
  const full = digits.length <= 4 ? [...digits].map(d => d + d).join('') : digits;
  const [r, g, b] = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16));
  const a = full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

/** @typedef {{ r: number, g: number, b: number, a: number }} Colour */

/** Each colour role of a theme as an sRGB colour, where it resolves to one. */
export function themeColours(palette) {
  const tokens = { ...rootTokens, ...roles, ...declarations(`[data-palette="${palette}"]`) };
  const cache = new Map();

  function variable(name, fallback) {
    // The role layer resets the optional overrides to `initial`, which makes var() take its fallback.
    const value = tokens[name];
    if (value === undefined || value === 'initial') {
      if (fallback === undefined) throw new Error(`${palette}: ${name} is not set`);
      return evaluate(fallback);
    }
    if (!cache.has(name)) cache.set(name, evaluate(value));
    return cache.get(name);
  }

  /** @returns {Colour | number} */
  function evaluate(text) {
    text = text.trim();
    if (text.startsWith('#')) return parseHex(text);
    if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
    if (/^-?[\d.]+%$/.test(text)) return parseFloat(text);
    const call = text.match(/^([a-z-]+)\(([\s\S]*)\)$/);
    if (call?.[1] === 'var') {
      const [name, ...fallback] = splitArguments(call[2]);
      return variable(name, fallback.length ? fallback.join(',') : undefined);
    }
    if (call?.[1] === 'color-mix') {
      const [space, ...stops] = splitArguments(call[2]);
      if (space !== 'in srgb' || stops.length !== 2) throw new Error(`${palette}: unsupported ${text}`);
      return mix(stops.map(stop => {
        const parts = stop.match(/^([\s\S]*?)(?:\s+([^\s]+))?$/);
        const colour = /** @type {Colour} */ (evaluate(parts[1]));
        const amount = parts[2] === undefined ? undefined : /** @type {number} */ (evaluate(parts[2]));
        return { colour, amount };
      }));
    }
    throw new Error(`${palette}: unsupported ${text}`);
  }

  const colours = {};
  for (const name of Object.keys(tokens)) {
    try {
      const value = variable(name);
      if (typeof value === 'object') colours[name] = value;
    } catch { /* Not a colour this resolver understands, such as a size or a font. */ }
  }
  return colours;
}

// color-mix() in sRGB with premultiplied alpha, as CSS Color 5 defines it.
function mix([first, second]) {
  let p1 = first.amount;
  let p2 = second.amount;
  if (p1 === undefined && p2 === undefined) [p1, p2] = [50, 50];
  else if (p1 === undefined) p1 = 100 - p2;
  else if (p2 === undefined) p2 = 100 - p1;
  const total = p1 + p2;
  const w1 = p1 / total;
  const w2 = p2 / total;
  const a = first.colour.a * w1 + second.colour.a * w2;
  const channel = key => a === 0 ? 0
    : (first.colour[key] * first.colour.a * w1 + second.colour[key] * second.colour.a * w2) / a;
  const scale = Math.min(total, 100) / 100;
  return { r: channel('r'), g: channel('g'), b: channel('b'), a: a * scale };
}

/** A translucent colour drawn over an opaque one. */
export function over(top, bottom) {
  const blend = key => top[key] * top.a + bottom[key] * (1 - top.a);
  return { r: blend('r'), g: blend('g'), b: blend('b'), a: 1 };
}

function luminance({ r, g, b }) {
  const linear = value => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
