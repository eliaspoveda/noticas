// Words that look random and are the same wherever the same text seeds them, for IDs that every device of an account
// works out alike. A string hash (cyrb128) seeds a small generator (sfc32): what it makes is spread out, not secret.

/** @param {string} text @returns {() => string} Each call gives the next eight hex digits. */
export function seededWords(text) {
  let h1 = 1779033703, h2 = 3144134277, h3 = 1013904242, h4 = 2773480762;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }
  let a = Math.imul(h3 ^ (h1 >>> 18), 597399067), b = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  let c = Math.imul(h1 ^ (h3 >>> 17), 951274213), d = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return () => {
    const sum = (a + b + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = ((c << 21) | (c >>> 11)) + sum | 0;
    return (sum >>> 0).toString(16).padStart(8, '0');
  };
}

/** A version 4 UUID from the next 32 hex digits. @param {() => string} word */
export function seededUuid(word) {
  const hex = word() + word() + word() + word();
  const variant = '89ab'[Number.parseInt(hex[16], 16) & 3];
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20)}`;
}
