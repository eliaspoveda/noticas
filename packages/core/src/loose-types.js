// The kinds of value whose type can't be known here, each under a name that says why, so that an `any` in core is
// always one of these (or model.js's Untrusted, for what nothing has checked yet) and never a type left out.

/**
 * @typedef {any} Caught What a `catch` or a failed request gave. Anything can be thrown, and no error class covers
 *   what comes here (the server's refusals, the network's failures, this app's own errors), so what is read of it
 *   (`code`, `status`, `message`, `cause`) may be missing.
 * @typedef {any} Json A value gone through by the names of its fields, to compare, merge or carry it whatever it is:
 *   fields a newer version added included, which no type here could list.
 * @typedef {{ data?: Json, error?: Caught }} Answer What the server answered a request with. The database's tables
 *   and functions are not described to its client, so `data` is as the request that asked for it knows it to be.
 */

export {};
