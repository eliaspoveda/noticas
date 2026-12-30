import { isSharedList } from '../model.js';
import { acceptListHandover, makeListHandover } from '../shared-list-crypto.js';
import { isAccountPublicKey } from '../workspace-crypto.js';
import { changeList, ms, pinnedOf, pointerOf, RENEW_AGAIN, SharedListError, sharedListError } from './helpers.js';

/**
 * @import { Caught } from '../loose-types.js'
 * @import { PinnedMember, SharedListPin } from '../model.js'
 * @import { SharedPin } from '../shared-list-sync.js'
 * @import { HandoverState, Heir, Row } from './state.js'
 */

/**
 * Handover following, repinning, takeover requests, renewals, accepting/declining/withdrawing handovers.
 * @param {import('./state.js').SharedListsContext} ctx
 * @returns {import('./state.js').SharedListsHandoverMethods}
 */
export function createSharedListsHandovers(ctx) {
  const { config, state } = ctx;
  const { sync, client, owner, accountKeys, now, rotates } = config;
  const {
    lists, repinned, held, requestRounds, remembered, taking, answered, toldEnded,
    renewed, yesTried, toldBlocked, endTried, toldNoRoom, rotating,
  } = state;
  let lastRequestsAt = -Infinity;
  /** @type {object | null} */
  let lastRequestsRound = null;

  /**
   * Pins the owner a list was handed to, once the container has followed the handovers to them. For everyone
   * else on the list only who shared it changes. For the new owner the pointer takes the record of the people on
   * the list from the handover, and the person is told that the list is theirs: their devices change its key and
   * carry on with its invites from here.
   * @param {string} sharedId
   * @param {SharedPin} pin
   * @param {PinnedMember[]} members
   */
  function repin(sharedId, pin, members) {
    repinned.set(sharedId, { pin, members });
    const entry = lists.get(sharedId);
    if (entry) entry.own = pin.owner === owner;
    savePin(sharedId);
  }

  // Tried again with every look at the server until the workspace takes it.
  /** @param {string} sharedId */
  function savePin(sharedId) {
    const waiting = repinned.get(sharedId);
    const before = pointerOf(sync.workspace, sharedId);
    if (!waiting || !before) return;
    const { pin, members } = waiting;
    /** @param {SharedListPin} shared */
    const done = shared => (shared.handedOver?.epoch ?? 0) >= (pin.handedOver?.epoch ?? 0);
    if (!done(before.shared)) {
      const mine = pin.owner === owner;
      const heir = members.find(member => member.id === pin.owner);
      const saved = ctx.edit(workspace => changeList(workspace, sharedId, list => {
        if (done(list.shared)) return list;
        const { members: _, email: __, viewer: ___, ...pinned } = list.shared;
        return {
          ...list,
          shared: {
            ...pinned, owner: pin.owner, signingKey: pin.signingKey, epoch: Math.max(pinned.epoch, pin.epoch), handedOver: pin.handedOver,
            ...(mine ? { members: members.filter(member => member.id !== owner) } : heir?.email ? { email: heir.email } : {}),
          },
        };
      }));
      if (!saved) {
        // The list is this person's, but nobody can be invited or removed and its key can't change until their
        // workspace notes who is on it. They are told once; it is tried again with every look at the server.
        if (mine && !toldNoRoom.has(sharedId)) {
          toldNoRoom.add(sharedId);
          ctx.say({ kind: 'owned-no-room', sharedId, name: lists.get(sharedId)?.container.content?.name ?? before.name ?? '' });
        }
        return;
      }
      if (mine) {
        // The device whose person said yes just said so; their other devices tell them.
        if (!taking.delete(sharedId)) ctx.say({ kind: 'owned', sharedId, name: lists.get(sharedId)?.container.content?.name ?? before.name ?? '', from: before.shared.email ?? '' });
        // The key is changed as soon as the list has been read.
        queueMicrotask(() => sync.wake());
      }
      ctx.tell();
    }
    repinned.delete(sharedId);
  }

  /**
   * The people this account can ask to take over a list it owns, the person longest on it first: those who have
   * accepted it and can edit, as the server names them, and only people the owner's record knows. Whether a list
   * fits in their limits is theirs to find out when they say yes, so nothing here says it.
   * @param {string} sharedId
   * @returns {Promise<Heir[]>}
   */
  async function heirs(sharedId) {
    const pointer = ctx.owned(sharedId);
    if (!isSharedList(pointer)) return [];
    const [rows, called] = await Promise.all([
      ctx.ask(client.rpc('noticas_list_heir', { p_list_id: sharedId })).then(found => found ?? []), ctx.names(sharedId),
    ]);
    const record = pinnedOf(ctx.owned(sharedId)).members ?? [];
    return rows.flatMap((/** @type {Row} */ row) => {
      const member = isAccountPublicKey(row?.signing_key) && record.find(each => each.id === row.user_id && !each.pending && !each.removing);
      return member ? [{ id: member.id, email: member.email, name: called.get(member.id) ?? '', signingKey: row.signing_key }] : [];
    });
  }

  /**
   * The first of `heirs`, the person longest on the list who can be asked, or null when nobody can.
   * @param {string} sharedId
   * @returns {Promise<Heir | null>}
   */
  async function heir(sharedId) {
    return (await heirs(sharedId))[0] ?? null;
  }

  function requests(round = {}) {
    let pending = requestRounds.get(round);
    if (!pending) {
      pending = ctx.ask(client.from('noticas_list_handover_requests')
        .select('list_id,from_owner,to_user,epoch,payload,signature,wrapped_challenge,expires_at,accepted_at,declined_at'))
        .then(rows => new Map((rows ?? []).map((/** @type {Row} */ row) => [row.list_id, row])));
      requestRounds.set(round, pending);
    }
    return pending;
  }

  /**
   * The request to take over a list this account owns, as the server has it: who was asked (`to`, with their
   * `email` and `name`), until when (`expires`, in milliseconds), and whether they said yes (`accepted`), said no
   * (`declined`) or let it run out (`expired`). Null when there is none.
   * @param {string} sharedId
   * @returns {Promise<HandoverState | null>}
   */
  async function handoverRequest(sharedId) {
    lastRequestsAt = -Infinity;
    const holder = ctx.owned(sharedId);
    const [found, called] = await Promise.all([requests({}), ctx.names(sharedId)]);
    const row = found.get(sharedId);
    if (!row || row.from_owner !== owner) return null;
    remembered.set(sharedId, row);
    const member = (pinnedOf(holder).members ?? []).find(each => each.id === row.to_user);
    const expires = ms(row.expires_at) ?? 0;
    return {
      to: row.to_user, email: member?.email ?? '', name: called.get(row.to_user) ?? '', expires,
      accepted: Boolean(row.accepted_at), declined: Boolean(row.declined_at), expired: !row.declined_at && expires <= now(),
    };
  }

  /**
   * The shared lists this account owns as the server has them, by ID: also one handed to it that this device has
   * not followed yet, which its board still shows as someone else's.
   * @returns {Promise<string[]>}
   */
  async function ownedLists() {
    // A list in a shared category goes with its category, which doesn't change hands.
    const rows = await ctx.ask(client.from('noticas_shared_lists').select('id').eq('owner_id', owner).is('category_id', null));
    return (rows ?? []).map((/** @type {Row} */ row) => row.id);
  }

  /** Takes back the request to take over a list this account owns. @param {string} sharedId */
  async function withdrawHandover(sharedId) {
    lastRequestsAt = -Infinity;
    await ctx.ask(client.rpc('noticas_withdraw_list_handover', { p_list_id: sharedId }));
    remembered.delete(sharedId);
    ctx.tell();
  }

  // Takes back a request that was declined or has run out, by the server's clock: one this device takes for run
  // out because its own clock is ahead stays. Resolves with whether it was taken back.
  /** @param {string} sharedId @returns {Promise<boolean>} */
  async function endHandover(sharedId) {
    lastRequestsAt = -Infinity;
    const ended = await ctx.ask(client.rpc('noticas_withdraw_list_handover', { p_list_id: sharedId, p_ended: true }));
    if (ended) {
      remembered.delete(sharedId);
      ctx.tell();
    }
    return ended === true;
  }

  // Signs a handover of a list this account owns to `to`, at the epoch of the grant this device holds and with
  // the people in the owner's record, and gives it to the server as the list's request.
  /** @param {string} sharedId @param {{ epoch: number }} granted @param {Heir} to @returns {Promise<Caught>} What the server refused it with, or null. */
  async function sendRequest(sharedId, granted, to, renewing = false) {
    let handover;
    try {
      const keys = await accountKeys();
      handover = await makeListHandover({
        signingKey: keys.signingKey, listId: sharedId, epoch: granted.epoch, fromOwner: owner, toOwner: to.id, toSigningKey: to.signingKey,
        expiresAt: now() + 7 * 86_400_000,
        members: pinnedOf(ctx.owned(sharedId)).members ?? [],
      });
    } catch (error) { throw sharedListError(error); }
    const { error } = await client.rpc('noticas_ask_to_take_list', {
      p_list_id: sharedId, p_to: to.id, p_epoch: granted.epoch, p_payload: handover.payload, p_signature: handover.signature,
      p_wrapped_challenge: handover.wrappedChallenge,
      ...(renewing ? { p_renew: true } : {}),
    }).then(answer => answer, (/** @type {unknown} */ failure) => ({ error: failure }));
    return error ?? null;
  }

  /**
   * Asks `heirId`, one of `heirs`, to take over a list this account owns, which is how its owner deletes it for
   * themself alone. The list stays theirs, on their board, until that person says yes; then it goes from the
   * board on all the owner's devices and the person is its owner. What this device changed and had not sent goes
   * to the list first, and a change of key that was due is made first, since a list changes hands at rest. The
   * owner's device signs the handover now: it names the person, the key they sign with as the server gives it,
   * trusted this once as a public key is when someone is invited, and the people on the list from the owner's
   * record. The person's device checks it before it offers it to them, and their yes sends back the signature
   * it checked. Asking someone else replaces an earlier request. The person is told, as a push or by email
   * (`notify`). Throws 'no-heir' when nobody can be asked, 'heir-changed' when `heirId` can't be asked now, and
   * 'not-now' when the list could not be brought to rest.
   * @param {string} sharedId
   * @param {string} heirId
   */
  async function askToTakeOver(sharedId, heirId) {
    const pointer = ctx.owned(sharedId);
    if (!isSharedList(pointer)) throw new SharedListError('missing');
    const entry = lists.get(sharedId);
    if (!entry) throw new SharedListError('missing');
    held.add(sharedId);
    try {
      const { container } = entry;
      for (let attempt = 0; ; attempt++) {
        for (let round = 0; round < 3 && (!round || container.hasPendingChanges); round++) await container.check({ round: {} });
        if (entry.due || ctx.takingOver(sharedId) || (pinnedOf(ctx.owned(sharedId)).members ?? []).some(member => member.removing)) {
          await rotating.get(sharedId)?.catch(() => {});
          if (!await ctx.rotate(sharedId)) throw new SharedListError('not-now');
          // The list is read back under its new key.
          await container.check({ round: {} });
        }
        const everyone = await heirs(sharedId);
        if (!everyone.length) throw new SharedListError('no-heir');
        const next = everyone.find(each => each.id === heirId);
        if (!next) throw new SharedListError('heir-changed');
        let granted;
        try { granted = await container.grant({ round: {} }); } catch (error) { throw sharedListError(error); }
        if (granted?.role !== 'owner' || container.hasPendingChanges) throw new SharedListError('not-now');
        const error = await sendRequest(sharedId, granted, next);
        if (!error) {
          lastRequestsAt = -Infinity;
          remembered.set(sharedId, { to_user: next.id });
          ctx.notify(sharedId, 'asked', next.id);
          break;
        }
        // Someone left or was added, or the key changed, while this was being put together: once more from the top.
        if (error.code !== 'NS001' || attempt >= 2) throw sharedListError(error);
      }
    } finally {
      held.delete(sharedId);
      ctx.track(sync.workspace);
      ctx.tell();
    }
  }

  // Whether a handover names the people in the owner's record now.
  /** @param {string} payload @param {PinnedMember[]} record */
  const namesRecord = (payload, record) => {
    try {
      /** @param {PinnedMember[]} members */
      const key = members => members.map(member => member.pending === undefined ? `id:${member.id}` : `pending:${member.email}`).sort().join(',');
      return key(JSON.parse(payload).members) === key(record);
    } catch { return false; }
  };

  // The list has moved on from the handover of its request: its key changed, or its people. The owner's device
  // signs it again for the same person, which keeps the request's deadline and their yes, once the list is at
  // rest. One that can't be renewed now is tried again in a minute.
  /** @param {string} sharedId @param {Row} row */
  async function renew(sharedId, row) {
    const entry = lists.get(sharedId);
    if (!entry || held.has(sharedId) || rotating.has(sharedId) || entry.due || ctx.takingOver(sharedId)) return;
    const record = pinnedOf(ctx.owned(sharedId)).members ?? [];
    if (record.some(member => member.removing) || entry.container.hasPendingChanges) return;
    const granted = await entry.container.grant({ round: {} });
    if (granted?.role !== 'owner' || entry.container.hasPendingChanges) return;
    // The key changed a moment ago and this device hasn't read the list under it yet: tried again next time.
    if (granted.epoch !== entry.epoch) {
      renewed.delete(sharedId);
      lastRequestsAt = -Infinity;
      return;
    }
    if (row.epoch === granted.epoch && namesRecord(row.payload, record)) return;
    const to = (await heirs(sharedId)).find(each => each.id === row.to_user);
    if (to) await sendRequest(sharedId, granted, to, true);
  }

  /**
   * Checks a request to take over a list this account is on: the owner this device has pinned for the list
   * signed its handover exactly as it stands, to this account and the key it signs with, and produces this
   * account's co-signature and decrypted challenge. Throws otherwise.
   * @param {string} sharedId
   * @param {Row} row
   */
  async function checkRequest(sharedId, row) {
    const pin = ctx.pins(sharedId);
    if (!pin || pin.owner !== row.from_owner) throw new SharedListError('closed');
    const keys = await accountKeys();
    const accepted = await acceptListHandover({
      payload: row.payload, signature: row.signature, wrappedChallenge: row.wrapped_challenge ?? null,
      listId: sharedId, fromOwner: pin.owner, fromSigningKey: pin.signingKey,
      toOwner: owner, toPublicKey: keys.publicKey, toSigningPublicKey: keys.signingPublicKey,
      privateKey: keys.privateKey, signingKey: keys.signingKey, now: now(),
    });
    if (accepted.handover.epoch !== row.epoch) throw new SharedListError('closed');
    return accepted;
  }

  // Says yes to a request this device has checked, with the handover, owner's signature, and this account's
  // co-signature + decrypted challenge. Resolves with the server's answer: 'taken' when the list is this
  // account's now, 'waiting' when the owner's device has to sign it again.
  /** @param {string} sharedId @param {Row} row @returns {Promise<string>} */
  async function sayYes(sharedId, row) {
    const accepted = await checkRequest(sharedId, row);
    taking.add(sharedId);
    let result;
    try {
      result = await ctx.ask(client.rpc('noticas_answer_list_handover', {
        p_list_id: sharedId, p_accept: true, p_signature: row.signature, p_payload: row.payload,
        ...(accepted.toSignature ? { p_to_signature: accepted.toSignature, p_challenge: accepted.challenge } : {}),
      }));
      // Only a yes the server took counts as given: one that didn't reach it, or didn't fit, is given again.
      answered.set(sharedId, row.signature);
    } finally {
      if (result !== 'taken') taking.delete(sharedId);
    }
    if (result === 'taken') sync.wake();
    return result;
  }

  /**
   * After each look at the server, for a list with a request to take it over. On the owner's devices, a request
   * that was declined or ran out is taken back, and told about once the server has agreed that it ended, and one
   * the list has moved on from is signed again. On the devices of the person asked, a yes they gave that is
   * waiting for a newer handover is sent again once the owner's device has signed one, after this device has
   * checked it, and again a minute later when it didn't go through. One their limits stop is told about once,
   * and goes through by itself once they have made room, while the request lasts.
   * @param {string} sharedId
   * @param {object | undefined} round
   */
  function considerHandover(sharedId, round, force = false) {
    if (!rotates || state.stopped || held.has(sharedId) || !lists.has(sharedId)) return;
    if (!force && round !== lastRequestsRound) {
      if (now() - lastRequestsAt < RENEW_AGAIN) return;
      lastRequestsAt = now();
      lastRequestsRound = round ?? null;
    }
    void requests(round).then(async found => {
      const row = found.get(sharedId);
      const pointer = pointerOf(sync.workspace, sharedId);
      if (!row || !pointer || state.stopped) return;
      remembered.set(sharedId, row);
      const open = !row.declined_at && (ms(row.expires_at) ?? 0) > now();
      if (row.from_owner === owner && pointer.shared.owner === owner) {
        const key = `${sharedId}:${row.to_user}:${row.expires_at}`;
        if (!open && !toldEnded.has(key) && now() - (endTried.get(key) ?? -Infinity) >= RENEW_AGAIN) {
          endTried.set(key, now());
          if (await endHandover(sharedId)) {
            toldEnded.add(key);
            const who = (pointer.shared.members ?? []).find(member => member.id === row.to_user)?.email ?? '';
            const name = lists.get(sharedId)?.container.content?.name ?? pointer.name ?? '';
            ctx.say({ kind: row.declined_at ? 'handover-declined' : 'handover-expired', sharedId, name, to: who });
            return;
          }
        }
        // Open as the server has it, or so it seems: a renewal never starts a request that has ended.
        if (!row.declined_at && now() - (renewed.get(sharedId) ?? -Infinity) >= RENEW_AGAIN) {
          renewed.set(sharedId, now());
          await renew(sharedId, row);
        }
      } else if (row.to_user === owner && row.accepted_at && open && answered.get(sharedId) !== row.signature
        && now() - (yesTried.get(sharedId) ?? -Infinity) >= RENEW_AGAIN) {
        yesTried.set(sharedId, now());
        try { await sayYes(sharedId, row); } catch (error) {
          const { code } = sharedListError(error);
          const key = `${sharedId}:${code}`;
          if (!['no-room', 'list-limit'].includes(code) || toldBlocked.has(key)) return;
          toldBlocked.add(key);
          const name = lists.get(sharedId)?.container.content?.name ?? pointer.name ?? '';
          ctx.say({ kind: 'take-over-blocked', sharedId, name, reason: code });
        }
      }
    }).catch(() => {});
  }

  return {
    repin, savePin, heirs, heir, requests, handoverRequest, ownedLists, withdrawHandover,
    askToTakeOver, checkRequest, sayYes, considerHandover,
  };
}
