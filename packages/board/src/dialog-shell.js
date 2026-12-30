import { copy as t, escapeHTML as e } from './text.js';
import { icon } from './icons.js';

/**
 * @param {string} action
 * @param {string} label
 * @param {string | null} glyph
 * @param {string} [className]
 * @param {string} [attrs]
 */
export function button(action, label, glyph, className = '', attrs = '') {
  return `<button type="button" data-action="${action}" class="${className}" ${attrs}>${glyph ? icon(glyph) : ''}<span>${e(label)}</span></button>`;
}

/**
 * @param {string} action
 * @param {string} label
 * @param {string | null} glyph
 * @param {string} [attrs]
 * @param {string | null} [tooltip]
 */
export function iconButton(action, label, glyph, attrs = '', tooltip = label) {
  const tooltipAttr = tooltip ? ` data-tooltip="${e(tooltip)}"` : '';
  return button(action, label, glyph, 'icon-button', `aria-label="${e(label)}"${tooltipAttr} ${attrs}`);
}

/**
 * @typedef {{
 *   wide?: boolean, fullscreen?: boolean, form?: boolean, titleId?: string,
 *   headerBack?: boolean, headerClose?: boolean, headerBladeClose?: boolean, closeAction?: string,
 * }} DialogOptions
 */

/**
 * @param {string} title
 * @param {string} body
 * @param {string | null} actions
 * @param {DialogOptions} [options]
 */
export function compactDialogHTML(title, body, actions, {
  wide = false, fullscreen = false, form = false, titleId = 'dialog-title', headerBack = false, headerClose = false, headerBladeClose = false, closeAction = 'dialog.close',
} = {}) {
  const tag = form ? 'form' : 'div';
  const heading = `<h2 id="${titleId}" tabindex="-1">${e(title)}</h2>`;
  const back = headerBack ? iconButton('dialog.back', t.back, 'chevron-left', 'data-dialog-control="back"', null) : '';
  const bladeClose = headerBladeClose ? iconButton(closeAction, t.close, 'chevron-left', 'data-dialog-control="blade-close"', null) : '';
  const close = headerClose ? iconButton(closeAction, t.close, 'close', 'data-dialog-control="close"', null) : '';
  const sizeClass = fullscreen ? ' compact-dialog-fullscreen' : wide ? ' compact-dialog-wide' : '';
  return `<${tag} class="compact-dialog${sizeClass}">
    ${back || bladeClose || close ? `<div class="compact-dialog-heading">${back}${bladeClose}${heading}${close}</div>` : heading}
    <div class="compact-dialog-body">${body}</div>
    ${actions ? `<div class="dialog-actions">${actions}</div>` : ''}
  </${tag}>`;
}
