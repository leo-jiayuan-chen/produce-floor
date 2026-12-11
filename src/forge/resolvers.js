// Resolvers behind the floor map (jira:globalPage). Every call that changes
// something returns the fresh floor, so the page redraws from one response.

import * as resolverModule from '@forge/resolver';
import { applyBatchDecision, applyReportDecision } from './decide.js';
import { runsTheFloor } from './guard.js';
import { createServiceProject, getProject, getRequestType, listServiceDesks, myPermissions, myself, serviceDeskIdOf } from './jira.js';
import { panelShows } from './panel.js';
import { floorRequestType } from './requesttype.js';
import { getConfig, getRev, loadCatalog, loadDemoStore, loadState, reloadStaleDemo, setConfig } from './storage.js';
import { doneView, floorView } from './views.js';

// @forge/resolver is CommonJS. Under "type": "module" its default import is
// the whole exports object, so take the class from exports.default.
const Resolver = resolverModule.default?.default ?? resolverModule.default;

const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

async function floorFor(accountId) {
  const now = new Date();
  const state = await loadState({ now });
  const config = state.config ?? {};
  const linked = Object.entries(config.staffAccounts ?? {}).find(([, acc]) => acc && acc === accountId);
  const floor = floorView(state, { now, config });
  floor.items = await withoutHiddenNotes(floor.items, config);
  // Which demo store the page is showing: its ids are given again when it is reloaded.
  return { floor, me: { staffId: linked ? linked[0] : null }, rev: state.rev, gen: state.meta?.gen ?? null };
}

/**
 * What people wrote on a request is only for those who can see that request
 * in Jira: checked per request, so a security level on it, or a move to
 * another project, counts. Notes on demo items follow the connected project.
 */
async function withoutHiddenNotes(items, config) {
  const keys = [...new Set(items.filter((i) => i.note && i.issueKey).map((i) => String(i.issueKey).toUpperCase()))];
  const [own, ...seen] = await Promise.all([
    config.projectId ? canBrowse({ projectId: config.projectId }) : true,
    ...keys.map((issueKey) => canBrowse({ issueKey })),
  ]);
  const allowed = new Map(keys.map((k, n) => [k, seen[n]]));
  return items.map((i) => {
    if (i.issueKey ? allowed.get(String(i.issueKey).toUpperCase()) : own) return i;
    const { note, ...rest } = i;
    return rest;
  });
}

async function canBrowse(project) {
  try {
    return (await myPermissions({ ...project, permissions: ['BROWSE_PROJECTS'] })).BROWSE_PROJECTS;
  } catch (e) {
    console.warn(`Browse check skipped: ${e.message}`);
    return false;
  }
}

/** Wrap a handler so failures come back as { error } instead of a rejected invoke. */
const safe = (name, fn) => async (req) => {
  try {
    return await fn(req.payload ?? {}, req.context ?? {});
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e ?? '')) || `${name} failed`;
    console.warn(`${name} failed: ${message}`);
    return { error: message };
  }
};

const floor = new Resolver();

floor.define('getFloor', safe('getFloor', async (_p, ctx) => {
  // A demo store opened hours after it was loaded shows everything overdue;
  // start it again unless someone has been using it lately.
  try {
    await reloadStaleDemo();
  } catch (e) {
    console.warn(`Demo refresh skipped: ${e.message}`);
  }
  return floorFor(ctx.accountId);
}));

// One small read: an open page asks this each minute and reloads only on a change.
floor.define('floorRev', safe('floorRev', async () => ({ rev: await getRev() })));

floor.define('decide', safe('decide', async ({ ref, decision, gen }, ctx) => {
  if (!ref) return { error: 'No item given' };
  const out = await applyReportDecision({ ref, decision, gen, accountId: ctx.accountId, via: 'on the floor map' });
  const done = { ...doneView(out.state, out), ref, jira: out.sync?.error ?? null, closedInJira: Boolean(out.sync?.closedAs) };
  return { ...(await floorFor(ctx.accountId)), done };
}));

floor.define('decideBatch', safe('decideBatch', async ({ batchId, decision, gen }, ctx) => {
  if (!batchId) return { error: 'No batch given' };
  const out = await applyBatchDecision({ batchId, decision, gen, accountId: ctx.accountId });
  return { ...(await floorFor(ctx.accountId)), done: { ...doneView(out.state, out), ref: batchId } };
}));

floor.define('loadDemo', safe('loadDemo', async (_p, ctx) => {
  // It wipes the demo stock and its bookings for everyone on the site.
  if (!(await runsTheFloor(await getConfig()))) return { error: 'Only an admin of the connected project, or a Jira admin, can load the demo store again.' };
  await loadDemoStore(new Date());
  return floorFor(ctx.accountId);
}));

floor.define('listProjects', safe('listProjects', async () => ({ projects: await listServiceDesks('user') })));

floor.define('createProject', safe('createProject', async ({ key, name }, ctx) => {
  const k = String(key ?? '').trim().toUpperCase();
  const n = String(name ?? '').trim();
  if (!PROJECT_KEY.test(k)) return { error: 'Project key must be 2 to 10 letters or digits, starting with a letter' };
  if (!n) return { error: 'Give the project a name' };
  const moving = await mayMoveFloor();
  if (moving) return { error: moving };
  // Said plainly here, rather than as Jira's refusal after trying each template.
  const taken = await getProject(k, 'user').then(() => true, () => false);
  if (taken) return { error: `There is already a project with the key ${k}. Pick another key, or connect that project with Use project.` };
  const me = await myself('user');
  const created = await createServiceProject({ key: k, name: n, leadAccountId: me.accountId });
  const projectKey = created.key ?? k;
  const serviceDeskId = await deskOf(created.id, { tries: 3 });
  await setConfig({ projectId: String(created.id), projectKey, projectName: n, serviceDeskId, requestTypeId: null, requestTypeFields: null });
  const requestType = await setUpRequestType(serviceDeskId ?? projectKey);
  return { ...(await floorFor(ctx.accountId)), requestType };
}));

floor.define('useProject', safe('useProject', async ({ id }, ctx) => {
  if (!id) return { error: 'Pick a project' };
  // Every new request in the connected project gets triaged, so only its admins may connect it.
  const perms = await myPermissions({ projectId: id, permissions: ['ADMINISTER_PROJECTS'] });
  if (!perms.ADMINISTER_PROJECTS) return { error: 'Only an admin of that project can connect it' };
  const moving = await mayMoveFloor();
  if (moving) return { error: moving };
  const p = await getProject(id, 'user');
  const serviceDeskId = await deskOf(p.id);
  await setConfig({ projectId: String(p.id), projectKey: p.key, projectName: p.name, serviceDeskId, requestTypeId: null, requestTypeFields: null });
  const requestType = await setUpRequestType(serviceDeskId ?? p.key);
  return { ...(await floorFor(ctx.accountId)), requestType };
}));

/**
 * The site has one floor. Once it is connected, only those who run it may
 * point it at another project. @returns {Promise<string|null>} why not, if not.
 */
async function mayMoveFloor() {
  const config = await getConfig();
  if (await runsTheFloor(config)) return null;
  const name = config.projectName ?? config.projectKey ?? 'a project';
  return `The floor is connected to ${name}. Only its admins, or a Jira admin, can move it to another project.`;
}

/**
 * Best effort: a just-created project's service desk can take a moment to
 * appear, so set-up may look a few times; the portal looks again later.
 */
async function deskOf(projectId, { tries = 1 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const id = await serviceDeskIdOf(projectId);
      if (id) return id;
    } catch (e) {
      console.warn(`Service desk lookup failed: ${e.message}`);
    }
    if (i + 1 < tries) await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

/**
 * Set-up, as the admin running it: make sure the portal has a request type
 * that needs only a summary, and keep it for floor reports raised from Rovo.
 * The project stays connected whatever happens here.
 */
async function setUpRequestType(serviceDeskId) {
  try {
    const type = await floorRequestType(serviceDeskId, { as: 'user', create: true });
    if (type.id) await setConfig({ requestTypeId: type.id, requestTypeFields: type.fields ?? null });
    if (type.note) console.warn(`Request type: ${type.note}`);
    return type;
  } catch (e) {
    console.warn(`Request type set-up failed: ${e.message}`);
    return { id: null, note: `Could not check the portal's request types: ${e.message}` };
  }
}

/**
 * Whether the request type set-up picked is on the customer portal now. Jira
 * leaves a new one off the portal and the admin adds it by hand, so the
 * set-up note asks this to know when its next step is done. Read as the
 * person on the page; onPortal is null when that cannot be told.
 */
floor.define('requestTypeStatus', safe('requestTypeStatus', async () => {
  const { serviceDeskId, projectKey, requestTypeId } = await getConfig();
  const desk = serviceDeskId ?? projectKey;
  if (!desk || !requestTypeId) return { requestTypeId: requestTypeId ?? null, onPortal: null };
  try {
    const type = await getRequestType(desk, requestTypeId, 'user');
    return { requestTypeId, onPortal: type.groupIds.length > 0 };
  } catch (e) {
    console.warn(`Request type check skipped: ${e.message}`);
    return { requestTypeId, onPortal: null };
  }
}));

floor.define('linkMe', safe('linkMe', async ({ staffId }, ctx) => {
  const state = await loadState();
  const map = { ...(state.config?.staffAccounts ?? {}) };
  const linkedAt = { ...(state.config?.staffLinkedAt ?? {}) };
  for (const [sid, acc] of Object.entries(map)) if (acc === ctx.accountId) { delete map[sid]; delete linkedAt[sid]; }
  if (staffId) {
    const member = state.staff.find((s) => s.id === staffId);
    if (!member) return { error: 'Unknown team member' };
    // Work and bookings follow the link, so taking someone else's needs an admin.
    const holder = map[staffId];
    if (holder && holder !== ctx.accountId && !(await runsTheFloor(state.config ?? {}))) {
      return { error: `${member.name} is already linked to another Jira account. They can change it on their floor page, or ask a project admin.` };
    }
    map[staffId] = ctx.accountId;
    // Kept for personal data reporting (src/forge/privacy.js).
    linkedAt[staffId] = new Date().toISOString();
  }
  await setConfig({ staffAccounts: map, staffLinkedAt: linkedAt });
  return floorFor(ctx.accountId);
}));

export const floorHandler = floor.getDefinitions();

// Portal form: zones and products for the pickers, and whether the panel
// belongs on this portal at all. Runs for portal customers, so it returns
// the catalog only.
const portal = new Resolver();
portal.define('portalOptions', safe('portalOptions', async (_p, ctx) => {
  let config = await getConfig();
  if (config.projectId && !config.serviceDeskId) {
    const serviceDeskId = await deskOf(config.projectId);
    // Only if the project was not changed while we looked.
    const now = await getConfig();
    if (serviceDeskId && now.projectId === config.projectId) config = await setConfig({ serviceDeskId });
    else config = now;
  }
  const portalId = ctx.extension?.portal?.id;
  const show = panelShows({ portalId, config });
  console.log(`Report panel on portal ${portalId ?? '?'}: ${show ? 'shown' : 'hidden'} (project portal ${config.serviceDeskId ?? 'unknown'})`);
  return show ? { show, ...(await loadCatalog()) } : { show };
}));
export const portalHandler = portal.getDefinitions();
