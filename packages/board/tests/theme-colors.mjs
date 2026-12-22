// Works out the colours styles.css gives a theme, so tests can measure them: it reads the theme's own values and the
// roles built from them, follows var() and color-mix() as a browser does, and measures contrast as WCAG defines it.
import { readFileSync } from 'node:fs';

const loadCss = url => readFileSync(url, 'utf8')
  .replace(/@import\s+['"]([^'"]+)['"]\s*;/g, (_, rel) => loadCss(new URL(rel, url)));
const css = loadCss(new URL('../src/styles.css', import.meta.url)).replace(/\/\*[\s\S]*?\*\//g, '');

function declarations(selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`styles.css has no "${selector}" rule`);
  const body = match[1];
  const found = {};
  for (const declaration of body.split(';')) {
    const colon = declaration.indexOf(':');
    const name = declaration.slice(0, colon).trim();
    if (colon > 0 && name.startsWith('--')) found[name] = declaration.slice(colon + 1).trim();
  }
  return found;
}

// Splits on a separator that sits outside every pair of brackets.
function splitOutside(text, separator) {
  const parts = [];
  let depth = 0;
  let part = '';
  for (const character of text) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (depth === 0 && separator.test(character)) {
      parts.push(part);
      part = '';
    } else part += character;
  }
  parts.push(part);
  return parts.map(each => each.trim()).filter(Boolean);
}

function closingBracket(text, open) {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')' && (depth -= 1) === 0) return index;
  }
  throw new Error(`Unclosed bracket in "${text}"`);
}

function expand(value, properties) {
  let text = value;
  for (let at = text.indexOf('var('); at >= 0; at = text.indexOf('var(')) {
    const end = closingBracket(text, at + 3);
    const inside = text.slice(at + 4, end);
    const comma = inside.indexOf(',');
    const name = (comma < 0 ? inside : inside.slice(0, comma)).trim();
    const set = properties[name];
    let replacement;
    if (set !== undefined && set !== 'initial') replacement = expand(set, properties);
    else if (comma >= 0) replacement = expand(inside.slice(comma + 1).trim(), properties);
    else throw new Error(`${name} has no value`);
    text = text.slice(0, at) + replacement + text.slice(end + 1);
  }
  return text;
}

// A colour as red, green, blue and alpha, each from 0 to 1.
function parse(text) {
  if (text === 'transparent') return [0, 0, 0, 0];
  const hex = text.match(/^#([0-9a-f]{3,8})$/i)?.[1];
  if (hex) {
    const digits = hex.length < 6 ? [...hex].map(digit => digit + digit).join('') : hex;
    const channel = index => parseInt(digits.slice(index, index + 2), 16) / 255;
    return [channel(0), channel(2), channel(4), digits.length === 8 ? channel(6) : 1];
  }
  if (text.startsWith('color-mix(') && text.endsWith(')')) {
    const [space, ...sides] = splitOutside(text.slice(10, -1), /,/);
    if (space !== 'in srgb' || sides.length !== 2) throw new Error(`Can't read "${text}"`);
    const [first, second] = sides.map(side => {
      const [colour, share] = splitOutside(side, /\s/);
      return { colour: parse(colour), share: share === undefined ? null : parseFloat(share) / 100 };
    });
    const firstShare = first.share ?? (second.share === null ? .5 : 1 - second.share);
    const secondShare = second.share ?? 1 - firstShare;
    const total = firstShare + secondShare;
    const weights = [firstShare / total * first.colour[3], secondShare / total * second.colour[3]];
    const alpha = weights[0] + weights[1];
    return [0, 1, 2].map(index => alpha
      ? (first.colour[index] * weights[0] + second.colour[index] * weights[1]) / alpha : 0).concat(alpha * Math.min(total, 1));
  }
  throw new Error(`Can't read the colour "${text}"`);
}

export function themeColors(palette) {
  const properties = {
    ...declarations(':root'), ...declarations(':root,[data-palette]'), ...declarations(`[data-palette="${palette}"]`),
  };
  return {
    color: role => parse(expand(properties[`--${role}`] ?? `var(--${role})`, properties)),
    literal: parse,
  };
}

// A see-through colour as it shows over a solid one.
export function over(colour, background) {
  const alpha = colour[3];
  return [0, 1, 2].map(index => colour[index] * alpha + background[index] * (1 - alpha)).concat(1);
}

function luminance(colour) {
  const [red, green, blue] = colour.map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
  return .2126 * red + .7152 * green + .0722 * blue;
}

export function contrast(foreground, background) {
  const [lighter, darker] = [luminance(over(foreground, background)), luminance(background)].sort((a, b) => b - a);
  return (lighter + .05) / (darker + .05);
}
