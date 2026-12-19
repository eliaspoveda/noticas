// An in-memory stand-in for the Supabase project, as far as shared lists use it: the tables and functions of the
// shared lists migrations with the rules that decide who reads and changes what, the workspace table and the
// images bucket. It follows the SQL closely enough for the tests of the devices' side; the SQL itself is checked
// against a real database.
import {
  accountName, newAccountKeyPair, newSigningKeyPair, newWorkspaceKey, openAccountPrivateKey, openSigningPrivateKey,
} from '../../core/src/core.js';

const DAY = 24 * 60 * 60 * 1000;
const refusal = (code, message, status) => ({ code, message, ...(status ? { status } : {}) });
const NOT_ALLOWED = refusal('42501', 'Not allowed to change this list');
/**
 * The mailbox an address reaches, as noticas_invite_mailbox works it out: without a +tag, and at Gmail without
 * dots. The invite-email limits and the stop list count by it.
 */
export function inviteMailbox(email) {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1) return address;
  const gmail = ['gmail.com', 'googlemail.com'].includes(address.slice(at + 1));
  let local = address.slice(0, at).split('+')[0];
  if (gmail) local = local.replaceAll('.', '');
  return local ? `${local}@${gmail ? 'gmail.com' : address.slice(at + 1)}` : address;
}

export function sharedListsServer({ now = Date.now } = {}) {
  /** @type {Map<string, any>} */
  const users = new Map();
  const tables = { noticas_workspaces: [], noticas_shared_lists: [], noticas_list_members: [], noticas_list_invites: [], noticas_list_notices: [], noticas_list_handovers: [], noticas_list_handover_requests: [],
    // The shared_categories migration.
    noticas_shared_categories: [], noticas_category_members: [], noticas_category_invites: [], noticas_category_notices: [], noticas_invite_blocks: [] };
  /** @type {Map<string, { bytes: Uint8Array, created_at: string }>} */
  const files = new Map();
  /** Every request, for tests that count them. */
  const calls = [];
  const server = {
    users, tables, files, calls, now,
    /** Set to a function of a request that returns an error to answer it with. */
    failure: null,
    schedules: new Map(),
    limits: { owned: 20, people: 10, joined: 50, imageBytes: 104857600, imageFiles: 2000, generationStep: 1000, handoverDays: 7,
      ownedCategories: 5, joinedCategories: 25, categoryPeople: 10, categoryLists: 30, categoryDeleted: 30 },
    /**
     * The invite emails sent, the addresses that asked for none, the notices sent to people with an account,
     * the invites to people with an account told by push, which go by push only, and `down` for a function that
     * can't be reached.
     */
    mail: {
      sent: [], stopped: new Set(), notices: [], pushes: [], down: false,
      /** What the stop link of an email to `email` does. */
      stop(email) { server.mail.stopped.add(inviteMailbox(email)); },
    },
    /** When each owner last had someone told they were asked to take a list over, by `owner:person`. */
    askedTold: new Map(),
  };

  const list = id => tables.noticas_shared_lists.find(row => row.id === id);
  const member = (listId, userId) => tables.noticas_list_members.find(row => row.list_id === listId && row.user_id === userId);
  const category = id => tables.noticas_shared_categories.find(row => row.id === id);
  const categoryMember = (categoryId, userId) => tables.noticas_category_members.find(row => row.category_id === categoryId && row.user_id === userId);
  const isCategoryMember = (categoryId, caller) => {
    const row = categoryMember(categoryId, caller);
    return Boolean(row && (row.accepted_at || row.expires_at > now()));
  };
  const isCategoryEditor = (categoryId, caller) => Boolean(categoryMember(categoryId, caller)?.accepted_at);
  // Someone in a list's shared category is on the list.
  const isMember = (listId, caller) => {
    const row = member(listId, caller);
    const categoryId = list(listId)?.category_id;
    return Boolean(row && (row.accepted_at || row.expires_at > now())) || Boolean(categoryId && isCategoryMember(categoryId, caller));
  };
  const isEditor = (listId, caller) => {
    const row = member(listId, caller);
    const categoryId = list(listId)?.category_id;
    return Boolean(row && ['owner', 'editor'].includes(row.role) && row.accepted_at) || Boolean(categoryId && isCategoryEditor(categoryId, caller));
  };
  const idTaken = id => users.has(id) || Boolean(list(id)) || Boolean(category(id));
  const inCategory = listId => Boolean(list(listId)?.category_id);
  const THROUGH_CATEGORY = refusal('22023', 'This list is shared through its category');
  const NOT_ALLOWED_CATEGORY = refusal('42501', 'Not allowed to change this category');
  const categoryNotice = (userId, categoryId, reason) => {
    tables.noticas_category_notices = tables.noticas_category_notices.filter(row => !(row.user_id === userId && row.category_id === categoryId));
    tables.noticas_category_notices.push({ user_id: userId, category_id: categoryId, reason });
  };
  const removeCategoryMember = (row, caller) => {
    tables.noticas_category_members.splice(tables.noticas_category_members.indexOf(row), 1);
    const shared = category(row.category_id);
    if (shared) shared.rotation_due = true;
    if (shared && row.accepted_at && row.role !== 'owner' && caller !== row.user_id && users.has(row.user_id)) categoryNotice(row.user_id, row.category_id, 'removed');
  };
  const dropCategory = (id, reason) => {
    const saved = category(id);
    for (const row of tables.noticas_category_members) {
      if (row.category_id === id && row.user_id !== saved.owner_id && row.accepted_at && users.has(row.user_id)) categoryNotice(row.user_id, id, reason);
    }
    tables.noticas_shared_categories = tables.noticas_shared_categories.filter(row => row.id !== id);
    tables.noticas_category_members = tables.noticas_category_members.filter(row => row.category_id !== id);
    tables.noticas_category_invites = tables.noticas_category_invites.filter(row => row.category_id !== id);
    tables.noticas_shared_lists = tables.noticas_shared_lists.filter(row => row.category_id !== id);
  };
  const categoryLists = (id, deleted) => tables.noticas_shared_lists.filter(row => row.category_id === id && Boolean(row.deleted_at) === deleted);
  const emailOf = id => users.get(id)?.email;
  // What an account wrote as its name, as noticas_account_name hands it out: only one that fits the rules.
  const nameOf = id => accountName(users.get(id)?.name) || null;
  const generationOf = ciphertext => Number(/^v2\.([1-9][0-9]{0,14})\./.exec(ciphertext ?? '')?.[1]);
  const folderHasFiles = folder => [...files.keys()].some(name => name.startsWith(`${folder}/`));
  // Why a list went away, for the person it went away from, until their app has shown it.
  const leaveNotice = (userId, listId, reason, otherUser = null) => {
    tables.noticas_list_notices = tables.noticas_list_notices.filter(row => !(row.user_id === userId && row.list_id === listId));
    tables.noticas_list_notices.push({ user_id: userId, list_id: listId, reason, other_user: otherUser });
  };
  // A member row that goes marks the list for a change of key. Someone who had the list on their board and
  // didn't take themself off it is told.
  const removeMember = (row, caller) => {
    tables.noticas_list_members.splice(tables.noticas_list_members.indexOf(row), 1);
    // The handover_consent migration: someone asked to take a list who goes from it ends the request.
    endRequest(row.list_id, row.user_id);
    const shared = list(row.list_id);
    if (shared) shared.rotation_due = true;
    if (shared && row.accepted_at && row.role !== 'owner' && caller !== row.user_id && users.has(row.user_id)) leaveNotice(row.user_id, row.list_id, 'removed');
  };

  const endRequest = (listId, userId) => {
    tables.noticas_list_handover_requests = tables.noticas_list_handover_requests.filter(row => !(row.list_id === listId && row.to_user === userId));
  };

  const readable = {
    noticas_workspaces: (row, caller) => row.user_id === caller,
    noticas_shared_lists: (row, caller) => isMember(row.id, caller),
    noticas_list_members: (row, caller) => row.user_id === caller || list(row.list_id)?.owner_id === caller,
    noticas_list_invites: (row, caller) => list(row.list_id)?.owner_id === caller || row.accepted_by === caller || row.email === emailOf(caller),
    noticas_list_notices: (row, caller) => row.user_id === caller,
    // The handover_readers migration: only the handovers made since this account was given the list.
    noticas_list_handovers: (row, caller) => isMember(row.list_id, caller) && member(row.list_id, caller).joined_at <= row.created_at,
    noticas_list_handover_requests: (row, caller) => row.from_owner === caller || row.to_user === caller,
    noticas_shared_categories: (row, caller) => isCategoryMember(row.id, caller),
    noticas_category_members: (row, caller) => row.user_id === caller || category(row.category_id)?.owner_id === caller,
    noticas_category_invites: (row, caller) => category(row.category_id)?.owner_id === caller || row.accepted_by === caller || row.email === emailOf(caller),
    noticas_category_notices: (row, caller) => row.user_id === caller,
  };
  // The bytes of images an account keeps: its own folder and the folders of the lists it owns.
  const imageBytesOf = account => {
    const owned = new Set([account, ...tables.noticas_shared_lists.filter(row => row.owner_id === account).map(row => row.id)]);
    return [...files].reduce((sum, [name, file]) => sum + (owned.has(name.split('/')[0]) ? file.bytes.length : 0), 0);
  };
  const imageFilesOf = account => {
    const owned = new Set([account, ...tables.noticas_shared_lists.filter(row => row.owner_id === account).map(row => row.id)]);
    return [...files.keys()].filter(name => owned.has(name.split('/')[0])).length;
  };
  // The image_file_limit migration: an account's storage takes another file while under both limits.
  const imageRoom = account => imageFilesOf(account) < server.limits.imageFiles && imageBytesOf(account) < server.limits.imageBytes;
  const folderFiles = folder => [...files.keys()].filter(name => name.startsWith(`${folder}/`)).length;
  const folderBytes = folder => [...files].reduce((sum, [name, file]) => sum + (name.startsWith(`${folder}/`) ? file.bytes.length : 0), 0);
  // The handover_consent migration: the people an owner can ask to take a list, the person longest on it first.
  const heirsOf = (listId, caller) => {
    const saved = list(listId);
    if (!saved || saved.owner_id !== caller) return [];
    return tables.noticas_list_members
      .filter(row => row.list_id === listId && row.user_id !== caller && row.accepted_at && row.role === 'editor' && users.get(row.user_id)?.signingPublicKey)
      .sort((a, b) => a.accepted_at < b.accepted_at ? -1 : a.accepted_at > b.accepted_at ? 1 : a.user_id < b.user_id ? -1 : 1)
      .map(row => ({ user_id: row.user_id, signing_key: users.get(row.user_id).signingPublicKey }));
  };
  // What keeps a handover from going through now, as noticas_list_handover_problem says it, or null.
  const handoverProblem = (listId, from, to, epoch, payload) => {
    const saved = list(listId);
    const own = member(listId, from);
    if (!saved || saved.owner_id !== from || saved.rotation_due || saved.epoch !== epoch || own?.role !== 'owner' || own.epoch !== saved.epoch) return 'rest';
    const heir = member(listId, to);
    const heirKey = to !== from && heir?.accepted_at && heir.role === 'editor' ? users.get(to)?.signingPublicKey : null;
    if (!heirKey) return 'heir';
    let handover;
    try { handover = JSON.parse(payload); } catch { return 'invalid'; }
    if (!handover || typeof handover !== 'object' || handover.list !== listId || handover.epoch !== saved.epoch || handover.from !== from
      || handover.to !== to || handover.signingKey !== heirKey || !Array.isArray(handover.members)) return 'invalid';
    const others = tables.noticas_list_members.filter(row => row.list_id === listId && row.user_id !== from).map(row => row.user_id);
    const named = handover.members.filter(each => each.pending === undefined).map(each => each.id);
    if (others.some(id => !named.includes(id)) || named.some(id => !others.includes(id))) return 'people';
    return null;
  };
  const request = listId => tables.noticas_list_handover_requests.find(row => row.list_id === listId);

  const functions = {
    // The sync_heads_rpc migration: workspace revision + shared category/list heads in one round-trip.
    noticas_sync_heads(caller) {
      if (!caller) return { workspace_revision: null, shared_categories: [], shared_lists: [] };
      const ws = tables.noticas_workspaces.find(row => row.user_id === caller);
      return {
        workspace_revision: ws?.revision ?? null,
        shared_categories: tables.noticas_shared_categories
          .filter(row => isCategoryMember(row.id, caller))
          .map(({ id, owner_id, epoch, revision, rotation_due }) => ({ id, owner_id, epoch, revision, rotation_due })),
        shared_lists: tables.noticas_shared_lists
          .filter(row => isMember(row.id, caller))
          .map(({ id, owner_id, epoch, revision, rotation_due, category_id = null, deleted_at = null }) => ({
            id, owner_id, epoch, revision, rotation_due, category_id, deleted_at,
          })),
      };
    },
    // The account_shared_lists migration: what deleting the caller's account takes from the lists it shares.
    noticas_account_shared_lists(caller) {
      if (!caller) return [];
      const owned = tables.noticas_shared_lists.filter(row => row.owner_id === caller && !row.category_id).map(row => row.id);
      const people = new Set(tables.noticas_list_members.filter(row => owned.includes(row.list_id) && row.user_id !== caller && row.accepted_at).map(row => row.user_id));
      const joined = tables.noticas_list_members.filter(row => row.user_id === caller && row.accepted_at && list(row.list_id)?.owner_id !== caller);
      const categories = tables.noticas_shared_categories.filter(row => row.owner_id === caller).map(row => row.id);
      const categoryPeople = new Set(tables.noticas_category_members.filter(row => categories.includes(row.category_id) && row.user_id !== caller && row.accepted_at).map(row => row.user_id));
      const joinedCategories = tables.noticas_category_members.filter(row => row.user_id === caller && row.accepted_at && category(row.category_id)?.owner_id !== caller);
      return [{
        owned_lists: owned.length, owned_people: people.size, joined_lists: joined.length,
        owned_categories: categories.length, category_people: categoryPeople.size, joined_categories: joinedCategories.length,
      }];
    },
    noticas_create_shared_list(caller, { p_id, p_revision, p_ciphertext, p_wrapped_key, p_signature }) {
      const existing = list(p_id);
      if (existing) {
        if (existing.owner_id === caller && !existing.category_id) return null;
        throw refusal('23505', 'Shared list already exists');
      }
      if (idTaken(p_id) || folderHasFiles(p_id) || !generationOf(p_ciphertext)) throw refusal('22023', 'Invalid shared list');
      if (tables.noticas_shared_lists.filter(row => row.owner_id === caller && !row.category_id).length >= server.limits.owned) throw refusal('NL001', 'Shared list limit reached');
      tables.noticas_shared_lists.push({
        id: p_id, owner_id: caller, epoch: 1, revision: p_revision, generation: generationOf(p_ciphertext), ciphertext: p_ciphertext, rotation_due: false,
      });
      tables.noticas_list_members.push({
        list_id: p_id, user_id: caller, epoch: 1, role: 'owner', wrapped_key: p_wrapped_key, signature: p_signature,
        accepted_at: new Date(now()).toISOString(), expires_at: null, joined_at: now(),
      });
      return null;
    },
    noticas_save_shared_list(caller, { p_id, p_expected_revision, p_new_revision, p_epoch, p_ciphertext }) {
      const saved = list(p_id);
      if (!saved || !isEditor(p_id, caller)) throw NOT_ALLOWED;
      if (saved.revision === p_new_revision) return [];
      if (saved.revision !== p_expected_revision) return [{ ...saved }];
      // The shared_categories migration: a list in a shared category is saved under the category's epoch.
      if (p_epoch !== (saved.category_id ? category(saved.category_id).epoch : saved.epoch)) throw refusal('22023', 'Wrong list key epoch');
      const generation = generationOf(p_ciphertext);
      if (!(generation > saved.generation && generation <= saved.generation + server.limits.generationStep)) throw refusal('22023', 'Invalid shared list');
      Object.assign(saved, { revision: p_new_revision, generation, ciphertext: p_ciphertext, epoch: p_epoch });
      return [];
    },
    noticas_invite_to_list(caller, { p_list_id, p_email, p_role }) {
      const address = String(p_email ?? '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(address) || !['editor', 'viewer'].includes(p_role)) throw refusal('22023', 'Invalid invite');
      const saved = list(p_list_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED;
      if (saved.category_id) throw THROUGH_CATEGORY;
      if (tables.noticas_list_members.some(row => row.list_id === p_list_id && emailOf(row.user_id) === address)) throw refusal('23505', 'Already on this list');
      if (tables.noticas_invite_blocks.some(row => row.blocked_id === caller && emailOf(row.blocker_id) === address)) throw refusal('NL009', 'Blocked by recipient');
      const open = tables.noticas_list_invites.find(row => row.list_id === p_list_id && row.email === address && row.expires_at > now());
      if (open) open.role = p_role;
      else {
        const people = tables.noticas_list_members.filter(row => row.list_id === p_list_id).length
          + tables.noticas_list_invites.filter(row => row.list_id === p_list_id && row.expires_at > now()).length;
        if (people >= server.limits.people) throw refusal('NL002', 'List is full');
        tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !(row.list_id === p_list_id && row.email === address));
        tables.noticas_list_invites.push({ list_id: p_list_id, email: address, role: p_role, invited_by: caller, accepted_by: null, expires_at: now() + 30 * DAY });
      }
      // The invite_accepted_account migration: someone who said yes to the invite is named, whatever their address is now.
      const accepted = tables.noticas_list_invites.find(row => row.list_id === p_list_id && row.email === address && row.expires_at > now())?.accepted_by;
      const found = accepted ? users.get(accepted) : [...users.values()].find(user => user.email === address && user.publicKey);
      return found?.publicKey ? [{ user_id: found.id, public_key: found.publicKey }] : [];
    },
    noticas_add_list_member(caller, { p_list_id, p_user_id, p_epoch, p_role, p_wrapped_key, p_signature }) {
      const saved = list(p_list_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED;
      if (saved.category_id) throw THROUGH_CATEGORY;
      if (p_epoch !== saved.epoch) throw refusal('22023', 'Wrong list key epoch');
      if (member(p_list_id, p_user_id)) return null;
      const invites = tables.noticas_list_invites.filter(row => row.list_id === p_list_id && row.expires_at > now()
        && (row.accepted_by === p_user_id || (!row.accepted_by && row.email === emailOf(p_user_id))));
      const invite = invites.find(row => row.accepted_by) ?? invites[0];
      if (!invite || invite.role !== p_role) throw refusal('22023', 'No open invite for that account');
      const accepted = invite.accepted_by === p_user_id;
      tables.noticas_list_members.push({
        list_id: p_list_id, user_id: p_user_id, epoch: saved.epoch, role: invite.role, wrapped_key: p_wrapped_key, signature: p_signature,
        accepted_at: accepted ? new Date(now()).toISOString() : null, expires_at: accepted ? null : invite.expires_at, joined_at: now(),
      });
      tables.noticas_list_invites.splice(tables.noticas_list_invites.indexOf(invite), 1);
      return null;
    },
    noticas_cancel_list_invite(caller, { p_list_id, p_email }) {
      if (list(p_list_id)?.owner_id !== caller) throw NOT_ALLOWED;
      const address = String(p_email ?? '').trim().toLowerCase();
      tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !(row.list_id === p_list_id && row.email === address));
      return null;
    },
    noticas_respond_to_invite(caller, { p_list_id, p_accept }) {
      if (typeof p_accept !== 'boolean') throw refusal('22023', 'Invalid answer');
      const address = emailOf(caller);
      const grant = member(p_list_id, caller);
      const mine = row => row.list_id === p_list_id && (row.accepted_by === caller || (!row.accepted_by && row.email === address));
      if (!p_accept) {
        if (grant && !grant.accepted_at) removeMember(grant, caller);
        tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !mine(row));
        return null;
      }
      if (grant?.accepted_at || tables.noticas_list_invites.some(row => row.list_id === p_list_id && row.accepted_by === caller)) return null;
      const joined = tables.noticas_list_members.filter(row => row.user_id === caller && row.role !== 'owner' && row.accepted_at).length
        + tables.noticas_list_invites.filter(row => row.accepted_by === caller && row.expires_at > now()).length;
      if (joined >= server.limits.joined) throw refusal('NL004', 'Joined list limit reached');
      if (grant && grant.expires_at > now()) {
        Object.assign(grant, { accepted_at: new Date(now()).toISOString(), expires_at: null });
        return null;
      }
      const invite = tables.noticas_list_invites.find(row => row.list_id === p_list_id && !row.accepted_by && row.email === address && row.expires_at > now());
      if (!invite) throw refusal('22023', 'That invite is no longer open');
      invite.accepted_by = caller;
      return null;
    },
    noticas_leave_list(caller, { p_list_id }) {
      if (list(p_list_id)?.owner_id === caller) throw refusal('22023', 'The owner deletes the list instead');
      const grant = member(p_list_id, caller);
      if (grant) removeMember(grant, caller);
      tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !(row.list_id === p_list_id && row.accepted_by === caller));
      return null;
    },
    noticas_delete_shared_list(caller, { p_id }) {
      if (inCategory(p_id)) throw THROUGH_CATEGORY;
      const saved = list(p_id);
      if (!saved) return null;
      if (saved.owner_id !== caller) throw NOT_ALLOWED;
      for (const row of tables.noticas_list_members) {
        if (row.list_id === p_id && row.user_id !== saved.owner_id && row.accepted_at) leaveNotice(row.user_id, p_id, 'list_deleted');
      }
      tables.noticas_shared_lists.splice(tables.noticas_shared_lists.indexOf(saved), 1);
      tables.noticas_list_members = tables.noticas_list_members.filter(row => row.list_id !== p_id);
      tables.noticas_list_invites = tables.noticas_list_invites.filter(row => row.list_id !== p_id);
      tables.noticas_list_handovers = tables.noticas_list_handovers.filter(row => row.list_id !== p_id);
      tables.noticas_list_handover_requests = tables.noticas_list_handover_requests.filter(row => row.list_id !== p_id);
      return null;
    },
    noticas_list_heir(caller, { p_list_id }) {
      return heirsOf(p_list_id, caller);
    },
    // The list_people_keys migration: for the list's owner, the account, address and public key of everyone else on it.
    noticas_list_people_keys(caller, { p_list_id }) {
      if (list(p_list_id)?.owner_id !== caller) return [];
      return tables.noticas_list_members.filter(row => row.list_id === p_list_id && row.user_id !== caller)
        .map(row => ({ user_id: row.user_id, email: emailOf(row.user_id) ?? null, public_key: users.get(row.user_id)?.publicKey ?? null }));
    },
    noticas_ask_to_take_list(caller, { p_list_id, p_to, p_epoch, p_payload, p_signature, p_renew, p_wrapped_challenge = null }) {
      const saved = list(p_list_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED;
      if (saved.category_id) throw THROUGH_CATEGORY;
      if (!/^v1\.[\w-]{86}$/.test(p_signature ?? '') || typeof p_payload !== 'string') throw refusal('22023', 'Invalid handover');
      const problem = handoverProblem(p_list_id, caller, p_to, p_epoch, p_payload);
      if (problem === 'heir') throw refusal('NS003', 'That person can\'t take this list');
      if (problem === 'invalid') throw refusal('22023', 'Invalid handover');
      if (problem) throw refusal('NS001', 'The list is not at rest');
      const existing = request(p_list_id);
      if (existing && existing.from_owner === caller && existing.to_user === p_to && !existing.declined_at && existing.expires_at > now()) {
        Object.assign(existing, { epoch: p_epoch, payload: p_payload, signature: p_signature, wrapped_challenge: p_wrapped_challenge });
        return null;
      }
      if (p_renew) throw refusal('NS005', 'That request is no longer open');
      tables.noticas_list_handover_requests = tables.noticas_list_handover_requests.filter(row => row.list_id !== p_list_id);
      tables.noticas_list_handover_requests.push({
        list_id: p_list_id, from_owner: caller, to_user: p_to, epoch: p_epoch, payload: p_payload, signature: p_signature,
        wrapped_challenge: p_wrapped_challenge,
        created_at: now(), expires_at: now() + server.limits.handoverDays * DAY, accepted_at: null, declined_at: null, told_at: null,
      });
      return null;
    },
    noticas_withdraw_list_handover(caller, { p_list_id, p_ended }) {
      const ends = row => row.list_id === p_list_id && row.from_owner === caller && (!p_ended || row.declined_at || row.expires_at <= now());
      const before = tables.noticas_list_handover_requests.length;
      tables.noticas_list_handover_requests = tables.noticas_list_handover_requests.filter(row => !ends(row));
      return tables.noticas_list_handover_requests.length < before;
    },
    noticas_answer_list_handover(caller, { p_list_id, p_accept, p_signature, p_payload, p_to_signature = null, p_challenge = null }) {
      if (typeof p_accept !== 'boolean') throw refusal('22023', 'Invalid answer');
      const saved = list(p_list_id);
      const asked = request(p_list_id);
      if (!saved || !asked || asked.to_user !== caller || asked.from_owner !== saved.owner_id || asked.declined_at || asked.expires_at <= now()) {
        throw refusal('NS005', 'That request is no longer open');
      }
      if (!p_accept) {
        asked.declined_at = now();
        return 'declined';
      }
      if (tables.noticas_shared_lists.filter(row => row.owner_id === caller && !row.category_id).length >= server.limits.owned) throw refusal('NL001', 'Shared list limit reached');
      if (imageBytesOf(caller) + folderBytes(p_list_id) > server.limits.imageBytes || imageFilesOf(caller) + folderFiles(p_list_id) > server.limits.imageFiles) {
        throw refusal('NL005', 'Image storage is full');
      }
      asked.accepted_at ??= now();
      if (p_signature !== asked.signature || p_payload !== asked.payload || handoverProblem(p_list_id, asked.from_owner, caller, asked.epoch, asked.payload)) return 'waiting';
      if (asked.wrapped_challenge && (!/^v1\.[\w-]{86}$/.test(p_to_signature ?? '') || !/^[\w-]{43}$/.test(p_challenge ?? ''))) {
        throw refusal('22023', 'Invalid handover acceptance');
      }
      tables.noticas_list_handovers.push({
        list_id: p_list_id, epoch: asked.epoch, from_owner: asked.from_owner, to_owner: caller,
        payload: asked.payload, signature: asked.signature, to_signature: p_to_signature, challenge: p_challenge, created_at: now(),
      });
      saved.owner_id = caller;
      tables.noticas_list_handover_requests = tables.noticas_list_handover_requests.filter(row => row.list_id !== p_list_id);
      removeMember(member(p_list_id, asked.from_owner), caller);
      tables.noticas_list_invites = tables.noticas_list_invites.filter(row => row.list_id !== p_list_id || row.accepted_by);
      leaveNotice(asked.from_owner, p_list_id, 'handed_over', caller);
      return 'taken';
    },
    noticas_clear_list_notice(caller, { p_list_id }) {
      tables.noticas_list_notices = tables.noticas_list_notices.filter(row => !(row.user_id === caller && row.list_id === p_list_id));
      return null;
    },
    noticas_rotate_list_key(caller, { p_id, p_expected_revision, p_new_revision, p_new_epoch, p_ciphertext, p_grants, p_removed }) {
      const saved = list(p_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED;
      if (saved.category_id) throw THROUGH_CATEGORY;
      if (saved.revision === p_new_revision) return [];
      if (saved.revision !== p_expected_revision) return [{ ...saved }];
      if (p_new_epoch !== saved.epoch + 1) throw refusal('22023', 'Wrong list key epoch');
      const generation = generationOf(p_ciphertext);
      if (!(generation > saved.generation && generation <= saved.generation + server.limits.generationStep)) throw refusal('22023', 'Invalid shared list');
      const removed = p_removed ?? [];
      const named = Array.isArray(p_grants) ? p_grants.map(grant => grant.user_id) : null;
      if (!named || named.length < 1 || named.length > server.limits.people || new Set(named).size !== named.length || !named.includes(caller)
        || p_grants.some(grant => !['owner', 'editor', 'viewer'].includes(grant.role) || (grant.role === 'owner') !== (grant.user_id === caller)
          || !grant.wrapped_key || !grant.signature || removed.includes(grant.user_id))
        || removed.includes(caller) || removed.includes(null)) throw refusal('22023', 'Invalid grants');
      const rows = tables.noticas_list_members.filter(row => row.list_id === p_id);
      if (rows.some(row => !removed.includes(row.user_id) && !named.includes(row.user_id)) || named.some(id => !rows.some(row => row.user_id === id))) {
        throw refusal('NS001', 'The people on this list have changed');
      }
      for (const row of rows) if (removed.includes(row.user_id)) removeMember(row, caller);
      for (const grant of p_grants) {
        if (grant.role !== 'editor') endRequest(p_id, grant.user_id);
        Object.assign(member(p_id, grant.user_id), { epoch: p_new_epoch, role: grant.role, wrapped_key: grant.wrapped_key, signature: grant.signature });
      }
      Object.assign(saved, { epoch: p_new_epoch, revision: p_new_revision, generation, ciphertext: p_ciphertext, rotation_due: false });
      return [];
    },
    noticas_list_owner_signing_key(caller, { p_list_id }) {
      const saved = list(p_list_id);
      return saved && isMember(p_list_id, caller) ? users.get(saved.owner_id)?.signingPublicKey ?? null : null;
    },
    noticas_list_owner_email(caller, { p_list_id }) {
      const saved = list(p_list_id);
      return saved && isMember(p_list_id, caller) ? emailOf(saved.owner_id) ?? null : null;
    },
    // The account_names migration: the owner's name for whoever may know whose list it is, and the names of
    // everyone who has accepted the list for the others who have.
    noticas_list_names(caller, { p_list_id }) {
      const saved = list(p_list_id);
      if (!saved) return [];
      const address = emailOf(caller);
      const invited = tables.noticas_list_invites.some(row => row.list_id === p_list_id && row.expires_at > now()
        && (row.accepted_by === caller || (!row.accepted_by && row.email === address)));
      const people = new Set(saved.owner_id === caller || isMember(p_list_id, caller) || invited ? [saved.owner_id] : []);
      if (member(p_list_id, caller)?.accepted_at) {
        for (const row of tables.noticas_list_members) if (row.list_id === p_list_id && row.accepted_at) people.add(row.user_id);
      }
      return [...people].flatMap(id => nameOf(id) ? [{ user_id: id, name: nameOf(id) }] : []);
    },
    noticas_list_invite_sender(caller, { p_list_id }) {
      const address = emailOf(caller);
      const invite = tables.noticas_list_invites.find(row => row.list_id === p_list_id && row.expires_at > now()
        && (row.accepted_by === caller || (!row.accepted_by && row.email === address)));
      return invite ? emailOf(invite.invited_by) ?? null : null;
    },
    // The shared_categories migration.
    noticas_create_shared_category(caller, { p_id, p_revision, p_ciphertext, p_wrapped_key, p_signature }) {
      const existing = category(p_id);
      if (existing) {
        if (existing.owner_id === caller) return null;
        throw refusal('23505', 'Shared category already exists');
      }
      if (idTaken(p_id) || !generationOf(p_ciphertext)) throw refusal('22023', 'Invalid shared category');
      if (tables.noticas_shared_categories.filter(row => row.owner_id === caller).length >= server.limits.ownedCategories) throw refusal('NL006', 'Shared category limit reached');
      tables.noticas_shared_categories.push({
        id: p_id, owner_id: caller, epoch: 1, revision: p_revision, generation: generationOf(p_ciphertext), ciphertext: p_ciphertext, rotation_due: false,
      });
      tables.noticas_category_members.push({
        category_id: p_id, user_id: caller, epoch: 1, role: 'owner', wrapped_key: p_wrapped_key, signature: p_signature,
        accepted_at: new Date(now()).toISOString(), expires_at: null, joined_at: now(),
      });
      return null;
    },
    noticas_save_shared_category(caller, { p_id, p_expected_revision, p_new_revision, p_epoch, p_ciphertext }) {
      const saved = category(p_id);
      if (!saved || !isCategoryEditor(p_id, caller)) throw NOT_ALLOWED_CATEGORY;
      if (saved.revision === p_new_revision) return [];
      if (saved.revision !== p_expected_revision) return [{ ...saved }];
      if (p_epoch !== saved.epoch) throw refusal('22023', 'Wrong category key epoch');
      const generation = generationOf(p_ciphertext);
      if (!(generation > saved.generation && generation <= saved.generation + server.limits.generationStep)) throw refusal('22023', 'Invalid shared category');
      Object.assign(saved, { revision: p_new_revision, generation, ciphertext: p_ciphertext });
      return [];
    },
    noticas_rotate_category_key(caller, { p_id, p_expected_revision, p_new_revision, p_new_epoch, p_ciphertext, p_grants, p_removed }) {
      const saved = category(p_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED_CATEGORY;
      if (saved.revision === p_new_revision) return [];
      if (saved.revision !== p_expected_revision) return [{ ...saved }];
      if (p_new_epoch !== saved.epoch + 1) throw refusal('22023', 'Wrong category key epoch');
      const generation = generationOf(p_ciphertext);
      if (!(generation > saved.generation && generation <= saved.generation + server.limits.generationStep)) throw refusal('22023', 'Invalid shared category');
      const removed = p_removed ?? [];
      const named = Array.isArray(p_grants) ? p_grants.map(grant => grant.user_id) : null;
      if (!named || named.length < 1 || named.length > server.limits.categoryPeople || new Set(named).size !== named.length || !named.includes(caller)
        || p_grants.some(grant => !['owner', 'editor'].includes(grant.role) || (grant.role === 'owner') !== (grant.user_id === caller)
          || !grant.wrapped_key || !grant.signature || removed.includes(grant.user_id))
        || removed.includes(caller) || removed.includes(null)) throw refusal('22023', 'Invalid grants');
      const rows = tables.noticas_category_members.filter(row => row.category_id === p_id);
      if (rows.some(row => !removed.includes(row.user_id) && !named.includes(row.user_id)) || named.some(id => !rows.some(row => row.user_id === id))) {
        throw refusal('NS001', 'The people in this category have changed');
      }
      for (const row of rows) if (removed.includes(row.user_id)) removeCategoryMember(row, caller);
      for (const grant of p_grants) {
        Object.assign(categoryMember(p_id, grant.user_id), { epoch: p_new_epoch, role: grant.role, wrapped_key: grant.wrapped_key, signature: grant.signature });
      }
      Object.assign(saved, { epoch: p_new_epoch, revision: p_new_revision, generation, ciphertext: p_ciphertext, rotation_due: false });
      return [];
    },
    noticas_invite_to_category(caller, { p_category_id, p_email }) {
      const address = String(p_email ?? '').trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+$/.test(address)) throw refusal('22023', 'Invalid invite');
      const saved = category(p_category_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED_CATEGORY;
      if (tables.noticas_category_members.some(row => row.category_id === p_category_id && emailOf(row.user_id) === address)) throw refusal('23505', 'Already in this category');
      if (tables.noticas_invite_blocks.some(row => row.blocked_id === caller && emailOf(row.blocker_id) === address)) throw refusal('NL009', 'Blocked by recipient');
      const open = tables.noticas_category_invites.find(row => row.category_id === p_category_id && row.email === address && row.expires_at > now());
      if (!open) {
        const people = tables.noticas_category_members.filter(row => row.category_id === p_category_id).length
          + tables.noticas_category_invites.filter(row => row.category_id === p_category_id && row.expires_at > now()).length;
        if (people >= server.limits.categoryPeople) throw refusal('NL002', 'Category is full');
        tables.noticas_category_invites = tables.noticas_category_invites.filter(row => !(row.category_id === p_category_id && row.email === address));
        tables.noticas_category_invites.push({ category_id: p_category_id, email: address, invited_by: caller, accepted_by: null, expires_at: now() + 30 * DAY });
      }
      const accepted = tables.noticas_category_invites.find(row => row.category_id === p_category_id && row.email === address && row.expires_at > now())?.accepted_by;
      const found = accepted ? users.get(accepted) : [...users.values()].find(user => user.email === address && user.publicKey);
      return found?.publicKey ? [{ user_id: found.id, public_key: found.publicKey }] : [];
    },
    noticas_block_invite_sender(caller, { p_sender_id }) {
      if (!p_sender_id || p_sender_id === caller || !users.has(p_sender_id)) throw refusal('22023', 'Invalid sender');
      if (!tables.noticas_invite_blocks.some(row => row.blocker_id === caller && row.blocked_id === p_sender_id)) {
        tables.noticas_invite_blocks.push({ blocker_id: caller, blocked_id: p_sender_id, created_at: new Date(now()).toISOString() });
      }
      const callerEmail = emailOf(caller);
      tables.noticas_list_members = tables.noticas_list_members.filter(row => !(row.user_id === caller && !row.accepted_at && list(row.list_id)?.owner_id === p_sender_id));
      tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !(row.invited_by === p_sender_id && (row.accepted_by === caller || (callerEmail && row.email === callerEmail))));
      tables.noticas_category_members = tables.noticas_category_members.filter(row => !(row.user_id === caller && !row.accepted_at && category(row.category_id)?.owner_id === p_sender_id));
      tables.noticas_category_invites = tables.noticas_category_invites.filter(row => !(row.invited_by === p_sender_id && (row.accepted_by === caller || (callerEmail && row.email === callerEmail))));
      return null;
    },
    noticas_unblock_invite_sender(caller, { p_sender_id }) {
      tables.noticas_invite_blocks = tables.noticas_invite_blocks.filter(row => !(row.blocker_id === caller && row.blocked_id === p_sender_id));
      return null;
    },
    noticas_blocked_invite_senders(caller) {
      return tables.noticas_invite_blocks
        .filter(row => row.blocker_id === caller)
        .map(row => {
          const user = users.get(row.blocked_id);
          return { user_id: row.blocked_id, email: user?.email ?? '', name: user?.name ?? '', blocked_at: row.created_at };
        });
    },
    noticas_add_category_member(caller, { p_category_id, p_user_id, p_epoch, p_wrapped_key, p_signature }) {
      const saved = category(p_category_id);
      if (!saved || saved.owner_id !== caller) throw NOT_ALLOWED_CATEGORY;
      if (p_epoch !== saved.epoch) throw refusal('22023', 'Wrong category key epoch');
      if (categoryMember(p_category_id, p_user_id)) return null;
      const invites = tables.noticas_category_invites.filter(row => row.category_id === p_category_id && row.expires_at > now()
        && (row.accepted_by === p_user_id || (!row.accepted_by && row.email === emailOf(p_user_id))));
      const invite = invites.find(row => row.accepted_by) ?? invites[0];
      if (!invite) throw refusal('22023', 'No open invite for that account');
      const accepted = invite.accepted_by === p_user_id;
      tables.noticas_category_members.push({
        category_id: p_category_id, user_id: p_user_id, epoch: saved.epoch, role: 'editor', wrapped_key: p_wrapped_key, signature: p_signature,
        accepted_at: accepted ? new Date(now()).toISOString() : null, expires_at: accepted ? null : invite.expires_at, joined_at: now(),
      });
      tables.noticas_category_invites.splice(tables.noticas_category_invites.indexOf(invite), 1);
      return null;
    },
    noticas_cancel_category_invite(caller, { p_category_id, p_email }) {
      if (category(p_category_id)?.owner_id !== caller) throw NOT_ALLOWED_CATEGORY;
      const address = String(p_email ?? '').trim().toLowerCase();
      tables.noticas_category_invites = tables.noticas_category_invites.filter(row => !(row.category_id === p_category_id && row.email === address));
      return null;
    },
    noticas_respond_to_category_invite(caller, { p_category_id, p_accept }) {
      if (typeof p_accept !== 'boolean') throw refusal('22023', 'Invalid answer');
      const address = emailOf(caller);
      const grant = categoryMember(p_category_id, caller);
      const mine = row => row.category_id === p_category_id && (row.accepted_by === caller || (!row.accepted_by && row.email === address));
      if (!p_accept) {
        if (grant && !grant.accepted_at) removeCategoryMember(grant, caller);
        tables.noticas_category_invites = tables.noticas_category_invites.filter(row => !mine(row));
        return null;
      }
      if (grant?.accepted_at || tables.noticas_category_invites.some(row => row.category_id === p_category_id && row.accepted_by === caller)) return null;
      const joined = tables.noticas_category_members.filter(row => row.user_id === caller && row.role !== 'owner' && row.accepted_at).length
        + tables.noticas_category_invites.filter(row => row.accepted_by === caller && row.expires_at > now()).length;
      if (joined >= server.limits.joinedCategories) throw refusal('NL004', 'Joined category limit reached');
      if (grant && grant.expires_at > now()) {
        Object.assign(grant, { accepted_at: new Date(now()).toISOString(), expires_at: null });
        return null;
      }
      const invite = tables.noticas_category_invites.find(row => row.category_id === p_category_id && !row.accepted_by && row.email === address && row.expires_at > now());
      if (!invite) throw refusal('22023', 'That invite is no longer open');
      invite.accepted_by = caller;
      return null;
    },
    noticas_leave_category(caller, { p_category_id }) {
      if (category(p_category_id)?.owner_id === caller) throw refusal('22023', 'The owner deletes the category instead');
      const grant = categoryMember(p_category_id, caller);
      if (grant) removeCategoryMember(grant, caller);
      tables.noticas_category_invites = tables.noticas_category_invites.filter(row => !(row.category_id === p_category_id && row.accepted_by === caller));
      return null;
    },
    noticas_delete_shared_category(caller, { p_id }) {
      const saved = category(p_id);
      if (!saved) return null;
      if (saved.owner_id !== caller) throw NOT_ALLOWED_CATEGORY;
      dropCategory(p_id, 'category_deleted');
      return null;
    },
    noticas_clear_category_notice(caller, { p_category_id }) {
      tables.noticas_category_notices = tables.noticas_category_notices.filter(row => !(row.user_id === caller && row.category_id === p_category_id));
      return null;
    },
    noticas_category_invite_sender(caller, { p_category_id }) {
      const address = emailOf(caller);
      const invite = tables.noticas_category_invites.find(row => row.category_id === p_category_id && row.expires_at > now()
        && (row.accepted_by === caller || (!row.accepted_by && row.email === address)));
      return invite ? emailOf(invite.invited_by) ?? null : null;
    },
    noticas_category_owner_signing_key(caller, { p_category_id }) {
      const saved = category(p_category_id);
      return saved && isCategoryMember(p_category_id, caller) ? users.get(saved.owner_id)?.signingPublicKey ?? null : null;
    },
    noticas_category_owner_email(caller, { p_category_id }) {
      const saved = category(p_category_id);
      return saved && isCategoryMember(p_category_id, caller) ? emailOf(saved.owner_id) ?? null : null;
    },
    noticas_category_names(caller, { p_category_id }) {
      const saved = category(p_category_id);
      if (!saved) return [];
      const address = emailOf(caller);
      const invited = tables.noticas_category_invites.some(row => row.category_id === p_category_id && row.expires_at > now()
        && (row.accepted_by === caller || (!row.accepted_by && row.email === address)));
      const people = new Set(saved.owner_id === caller || isCategoryMember(p_category_id, caller) || invited ? [saved.owner_id] : []);
      if (categoryMember(p_category_id, caller)?.accepted_at) {
        for (const row of tables.noticas_category_members) if (row.category_id === p_category_id && row.accepted_at) people.add(row.user_id);
      }
      return [...people].flatMap(id => nameOf(id) ? [{ user_id: id, name: nameOf(id) }] : []);
    },
    noticas_category_people_keys(caller, { p_category_id }) {
      if (category(p_category_id)?.owner_id !== caller) return [];
      return tables.noticas_category_members.filter(row => row.category_id === p_category_id && row.user_id !== caller)
        .map(row => ({ user_id: row.user_id, email: emailOf(row.user_id) ?? null, public_key: users.get(row.user_id)?.publicKey ?? null }));
    },
    noticas_create_category_list(caller, { p_category_id, p_list_id, p_revision, p_epoch, p_ciphertext }) {
      const saved = category(p_category_id);
      if (!saved || !isCategoryEditor(p_category_id, caller)) throw NOT_ALLOWED_CATEGORY;
      const existing = list(p_list_id);
      if (existing) {
        if (existing.category_id === p_category_id && existing.revision === p_revision && !existing.deleted_at) return null;
        throw refusal('23505', 'Shared list already exists');
      }
      if (p_epoch !== saved.epoch) throw refusal('22023', 'Wrong category key epoch');
      const generation = generationOf(p_ciphertext);
      if (idTaken(p_list_id) || folderHasFiles(p_list_id) || !generation || generation > server.limits.generationStep) {
        throw refusal('22023', 'Invalid shared list');
      }
      if (categoryLists(p_category_id, false).length >= server.limits.categoryLists) throw refusal('NL007', 'Category is full');
      tables.noticas_shared_lists.push({
        id: p_list_id, owner_id: saved.owner_id, epoch: p_epoch, revision: p_revision, generation: generationOf(p_ciphertext),
        ciphertext: p_ciphertext, rotation_due: false, category_id: p_category_id, deleted_at: null,
      });
      return null;
    },
    noticas_delete_category_list(caller, { p_list_id }) {
      const saved = list(p_list_id);
      if (!saved) return null;
      if (!saved.category_id || !isCategoryEditor(saved.category_id, caller)) throw NOT_ALLOWED;
      if (saved.deleted_at) return null;
      if (categoryLists(saved.category_id, true).length >= server.limits.categoryDeleted) throw refusal('NL008', 'Recently deleted is full');
      saved.deleted_at = new Date(now()).toISOString();
      return null;
    },
    noticas_restore_category_list(caller, { p_list_id }) {
      const saved = list(p_list_id);
      if (!saved?.category_id || !isCategoryEditor(saved.category_id, caller)) throw NOT_ALLOWED;
      if (!saved.deleted_at) return null;
      if (categoryLists(saved.category_id, false).length >= server.limits.categoryLists) throw refusal('NL007', 'Category is full');
      saved.deleted_at = null;
      return null;
    },
    noticas_purge_category_list(caller, { p_list_id }) {
      const saved = list(p_list_id);
      if (!saved) return null;
      if (!saved.category_id || saved.owner_id !== caller) throw NOT_ALLOWED;
      if (!saved.deleted_at) throw refusal('22023', 'Delete the list first');
      tables.noticas_shared_lists.splice(tables.noticas_shared_lists.indexOf(saved), 1);
      return null;
    },
    noticas_image_bytes: caller => imageBytesOf(caller),
    noticas_image_files: caller => imageFilesOf(caller),
    noticas_replace_reminder_schedule(caller, { p_revision, p_reminders }) {
      server.schedules.set(caller, { revision: p_revision, reminders: p_reminders });
      return null;
    },
  };

  function answer(call, run) {
    calls.push(call);
    return Promise.resolve().then(() => {
      const failed = server.failure?.(call);
      if (failed) return { data: null, error: failed };
      try {
        return { data: run(), error: null };
      } catch (error) {
        if (error instanceof Error) throw error;
        return { data: null, error };
      }
    });
  }

  function query(caller, table) {
    const filters = [];
    /** @type {any} */
    let write = null;
    let columns = '*';
    const project = row => columns === '*' ? { ...row } : Object.fromEntries(columns.split(',').map(column => [column.trim(), row[column.trim()]]));
    const run = () => answer({ caller, table, kind: write?.kind ?? 'select', filters: filters.map(({ column, value }) => [column, value]) }, () => {
      const rows = tables[table];
      const matches = row => filters.every(filter => filter.test(row));
      if (write?.kind === 'insert') {
        // Only the workspace is written this way, one row for each account.
        if (table !== 'noticas_workspaces' || write.values.user_id !== caller) throw refusal('42501', 'new row violates row-level security policy');
        if (rows.some(row => row.user_id === caller)) throw refusal('23505', 'duplicate key value');
        rows.push({ ...write.values });
        return [project(write.values)];
      }
      if (write?.kind === 'update') {
        if (table !== 'noticas_workspaces') throw refusal('42501', 'permission denied');
        const changed = rows.filter(row => readable[table](row, caller) && matches(row));
        for (const row of changed) Object.assign(row, write.values);
        return changed.map(project);
      }
      return rows.filter(row => readable[table](row, caller) && matches(row)).map(project);
    });
    const filter = (column, value, test) => { filters.push({ column, value, test }); return builder; };
    const builder = {
      select(names = '*') { columns = names; return builder; },
      insert(values) { write = { kind: 'insert', values }; return builder; },
      update(values) { write = { kind: 'update', values }; return builder; },
      eq: (column, value) => filter(column, value, row => row[column] === value),
      is: (column, value) => filter(column, value, row => (row[column] ?? null) === value),
      in: (column, values) => filter(column, values, row => values.includes(row[column])),
      async maybeSingle() {
        const { data, error } = await run();
        return { data: data?.[0] ?? null, error };
      },
      then: (resolve, reject) => run().then(resolve, reject),
    };
    return builder;
  }

  function bucket(caller) {
    const folderOf = name => name.split('/')[0];
    const canRead = name => folderOf(name) === caller || isMember(folderOf(name), caller);
    const canChange = name => folderOf(name) === caller || isEditor(folderOf(name), caller);
    return {
      upload: (name, blob) => answer({ caller, storage: 'upload', name }, () => null).then(async result => {
        if (result.error) return result;
        const owner = list(folderOf(name))?.owner_id ?? folderOf(name);
        if (!canChange(name) || !imageRoom(owner)) return { data: null, error: { statusCode: '403', message: 'new row violates row-level security policy' } };
        if (files.has(name)) return { data: null, error: { statusCode: '409', message: 'The resource already exists' } };
        files.set(name, { bytes: new Uint8Array(await blob.arrayBuffer()), created_at: new Date(now()).toISOString() });
        return { data: { path: name }, error: null };
      }),
      download: name => answer({ caller, storage: 'download', name }, () => {
        const file = files.get(name);
        if (!file || !canRead(name)) throw { statusCode: '404', message: 'Object not found' };
        return new Blob([file.bytes]);
      }),
      list: (folder, { limit = 100, offset = 0 } = {}) => answer({ caller, storage: 'list', folder }, () =>
        [...files].filter(([name]) => folderOf(name) === folder && canRead(name)).sort(([a], [b]) => a < b ? -1 : 1)
          .slice(offset, offset + limit).map(([name, file]) => ({ name: name.slice(folder.length + 1), created_at: file.created_at }))),
      remove: names => answer({ caller, storage: 'remove', names }, () => {
        for (const name of names) if (canChange(name)) files.delete(name);
        return [];
      }),
    };
  }

  /** The Supabase client of a signed-in account. */
  server.client = caller => ({
    from: table => query(caller, table),
    rpc: (name, args = {}) => answer({ caller, rpc: name, args }, () => {
      if (!functions[name]) throw new Error(`No function ${name}`);
      return functions[name](caller, args);
    }),
    storage: { from: () => bucket(caller) },
    // The invite-email function, with the rules of the list_invite_emails migration.
    functions: {
      invoke: async (name, { body } = {}) => {
        calls.push({ caller, invoke: name, body });
        if (name !== 'invite-email' || server.mail.down) return { data: null, error: new Error('The function could not be reached') };
        // The two notices of the share_notices migration: each is sent once.
        if (body.notice === 'accepted') {
          const invite = tables.noticas_list_invites.find(row => row.list_id === body.listId && row.accepted_by === caller && row.expires_at > now() && !row.owner_told_at);
          if (!invite) return { data: { sent: false }, error: null };
          // Once an hour between the two people, as for the other notices.
          const recent = tables.noticas_list_invites.some(row => row.invited_by === invite.invited_by && row.accepted_by === caller && row.owner_told_at > now() - 60 * 60 * 1000);
          invite.owner_told_at = now();
          if (recent) return { data: { sent: false }, error: null };
          server.mail.notices.push({ kind: 'accepted', to: emailOf(invite.invited_by), from: emailOf(caller), ...(nameOf(caller) ? { name: nameOf(caller) } : {}) });
          return { data: { sent: 'email' }, error: null };
        }
        if (body.notice === 'ready') {
          const row = member(body.listId, body.userId);
          if (list(body.listId)?.owner_id !== caller || !row || row.role === 'owner' || !row.accepted_at || row.ready_told_at) return { data: { sent: false }, error: null };
          const recent = tables.noticas_list_members.some(each => each.user_id === body.userId && list(each.list_id)?.owner_id === caller && each.ready_told_at > now() - 60 * 60 * 1000);
          row.ready_told_at = now();
          if (recent) return { data: { sent: false }, error: null };
          server.mail.notices.push({ kind: 'ready', to: emailOf(body.userId), from: emailOf(caller), ...(nameOf(caller) ? { name: nameOf(caller) } : {}) });
          return { data: { sent: 'email' }, error: null };
        }
        // The invite_notices migration: for an unanswered grant on a list the caller owns, once, and once an hour
        // between the same two people. A push only, never an email.
        if (body.notice === 'invited') {
          const row = member(body.listId, body.userId);
          if (list(body.listId)?.owner_id !== caller || !row || row.role === 'owner' || row.accepted_at || !(row.expires_at > now()) || row.invited_told_at) {
            return { data: { sent: false }, error: null };
          }
          const recent = tables.noticas_list_members.some(each => each.user_id === body.userId && list(each.list_id)?.owner_id === caller && each.invited_told_at > now() - 60 * 60 * 1000);
          row.invited_told_at = now();
          if (recent) return { data: { sent: false }, error: null };
          server.mail.pushes.push({ kind: 'invited', to: emailOf(body.userId), from: emailOf(caller), ...(nameOf(caller) ? { name: nameOf(caller) } : {}) });
          return { data: { sent: 'push' }, error: null };
        }
        // The handover_consent migration: for an open request the caller made in the last hour, to the person it
        // names, once, and once an hour between the same two people, counted apart from the requests.
        if (body.notice === 'asked') {
          const asked = tables.noticas_list_handover_requests.find(row => row.list_id === body.listId && row.from_owner === caller && row.to_user === body.userId
            && !row.told_at && !row.declined_at && row.created_at > now() - 60 * 60 * 1000 && list(body.listId)?.owner_id === caller);
          if (!asked) return { data: { sent: false }, error: null };
          const pair = `${caller}:${body.userId}`;
          const recent = server.askedTold.get(pair) > now() - 60 * 60 * 1000;
          asked.told_at = now();
          if (recent) return { data: { sent: false }, error: null };
          server.askedTold.set(pair, now());
          server.mail.notices.push({ kind: 'asked', to: emailOf(body.userId), from: emailOf(caller), ...(nameOf(caller) ? { name: nameOf(caller) } : {}) });
          return { data: { sent: 'email' }, error: null };
        }
        const invite = tables.noticas_list_invites.find(row => row.list_id === body.listId && row.email === body.email
          && row.invited_by === caller && row.expires_at > now() && !row.accepted_by && !row.emailed_at);
        if (!invite || [...users.values()].some(user => user.email === body.email)) return { data: { sent: false }, error: null };
        // The invite_email_mailbox migration: the limits and the stop list count the mailbox the address reaches.
        const box = inviteMailbox(body.email);
        const recent = server.mail.sent.some(mail => mail.box === box && mail.sender === caller && mail.at > now() - 3 * DAY);
        if (server.mail.stopped.has(box) || server.mail.stopped.has(body.email) || recent) {
          invite.emailed_at = now();
          return { data: { sent: false }, error: null };
        }
        // Too many today from everyone together: the invite stays as it is, and a later try may send.
        if (server.mail.sent.filter(mail => mail.box === box && mail.at > now() - DAY).length >= 3) return { data: { sent: false }, error: null };
        invite.emailed_at = now();
        server.mail.sent.push({ to: body.email, box, from: emailOf(caller), sender: caller, at: now(), ...(nameOf(caller) ? { name: nameOf(caller) } : {}) });
        return { data: { sent: true }, error: null };
      },
    },
  });

  /**
   * A new account with its key pairs, as its own devices hold it once unlocked: `keys` is what the app's
   * ensureAccountKeyPairs gives.
   */
  server.account = async (email = `${crypto.randomUUID()}@example.com`) => {
    const workspaceKey = await newWorkspaceKey();
    const [exchange, signature] = await Promise.all([newAccountKeyPair(workspaceKey), newSigningKeyPair(workspaceKey)]);
    const id = crypto.randomUUID();
    users.set(id, { id, email, publicKey: exchange.publicKey, signingPublicKey: signature.publicKey });
    return {
      id, email, workspaceKey, client: server.client(id),
      // The key pairs as the account's auth metadata holds them, sealed with the workspace key.
      metadata: {
        noticas_public_key: exchange.publicKey, noticas_private_key: exchange.privateKey,
        noticas_signing_public_key: signature.publicKey, noticas_signing_private_key: signature.privateKey,
      },
      keys: {
        user: { id, email },
        publicKey: exchange.publicKey,
        privateKey: await openAccountPrivateKey(workspaceKey, exchange.publicKey, exchange.privateKey),
        signingPublicKey: signature.publicKey,
        signingKey: await openSigningPrivateKey(workspaceKey, signature.publicKey, signature.privateKey),
      },
    };
  };

  /**
   * Deletes an account as far as these tests need it: the lists it owns and its invites go with it, and the
   * emails it sent stay counted against their mailboxes, with no sender.
   */
  server.deleteAccount = id => {
    for (const row of tables.noticas_shared_categories.filter(each => each.owner_id === id)) {
      users.delete(id);
      dropCategory(row.id, 'owner_deleted');
    }
    for (const row of tables.noticas_category_members.filter(each => each.user_id === id)) removeCategoryMember(row, id);
    tables.noticas_category_invites = tables.noticas_category_invites.filter(row => row.invited_by !== id);
    const owned = new Set(tables.noticas_shared_lists.filter(row => row.owner_id === id).map(row => row.id));
    tables.noticas_shared_lists = tables.noticas_shared_lists.filter(row => !owned.has(row.id));
    tables.noticas_list_members = tables.noticas_list_members.filter(row => !owned.has(row.list_id) && row.user_id !== id);
    tables.noticas_list_invites = tables.noticas_list_invites.filter(row => !owned.has(row.list_id) && row.invited_by !== id);
    for (const mail of server.mail.sent) if (mail.sender === id) mail.sender = null;
    users.delete(id);
  };

  /** The daily job of the shared_categories migration: lists deleted in a category more than 30 days ago go. */
  server.clearExpiredCategoryRows = () => {
    tables.noticas_category_invites = tables.noticas_category_invites.filter(row => row.expires_at >= now());
    for (const row of tables.noticas_category_members.filter(each => !each.accepted_at && each.expires_at < now())) removeCategoryMember(row, null);
    tables.noticas_shared_lists = tables.noticas_shared_lists.filter(row => !(row.deleted_at && Date.parse(row.deleted_at) < now() - 30 * DAY));
  };

  return server;
}
