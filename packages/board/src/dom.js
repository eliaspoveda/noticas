// Element lookups that say what they expect. They only name a type: nothing is checked while the app runs, so an element
// that is missing where `part` promised one fails on its first use, as a bare querySelector would.

/**
 * An element the markup always has. It is an HTMLElement unless the variable it goes to asks for another kind.
 * @template {Element} [T=HTMLElement]
 * @param {ParentNode} scope
 * @param {string} selector
 */
export const part = (scope, selector) => /** @type {T} */ (scope.querySelector(selector));

/**
 * An element that may not be there.
 * @template {Element} [T=HTMLElement]
 * @param {ParentNode} scope
 * @param {string} selector
 */
export const find = (scope, selector) => /** @type {T | null} */ (scope.querySelector(selector));

/**
 * Every element that matches.
 * @template {Element} [T=HTMLElement]
 * @param {ParentNode} scope
 * @param {string} selector
 */
export const findAll = (scope, selector) => /** @type {NodeListOf<T>} */ (scope.querySelectorAll(selector));

/**
 * What an event happened in: the closest match at or above its target, which is always an element for pointer, key and
 * form events.
 * @template {Element} [T=HTMLElement]
 * @param {EventTarget | null} target
 * @param {string} selector
 */
export const closestTo = (target, selector) => /** @type {T | null} */ (/** @type {Element} */ (target).closest(selector));
