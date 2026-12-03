export const isAndroid = globalThis.document?.documentElement?.dataset?.platform === 'android';
// The phone layout: narrow windows, and phones turned sideways, which are wider but too short for the desktop one.
// Keep in step with the same query in styles.css.
export const phoneLayout = '(width <= 720px), ((pointer: coarse) and (height <= 540px))';
