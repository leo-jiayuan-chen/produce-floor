// Resolvers behind the floor map (jira:globalPage). Every call that changes
// something returns the fresh floor, so the page redraws from one response.

import * as resolverModule from '@forge/resolver';
import { applyBatchDecision, applyReportDecision } from './decide.js';
import { createServiceProject, getProject, listServiceDesks, myself, serviceDeskIdOf } from './jira.js';
import { panelShows } from './panel.js';
import { getConfig, loadCatalog, loadDemoStore, loadState, setConfig } from './storage.js';
import { floorView } from './views.js';

// @forge/resolver is CommonJS. Under "type": "module" its default import is
// the whole exports object, so take the class from exports.default.
const Resolver = resolverModule.default?.default ?? resolverModule.default;

const PROJECT_KEY = /^[A-Z][A-Z0-9]{1,9}$/;

async function floorFor(accountId) {
  const now = new Date();
  const state = await loadState({ now });
  const config = state.config ?? {};
  const linked = Object.entries(config.staffAccounts ?? {}).find(([, acc]) => acc && acc === accountId);
  return {
    floor: floorView(state, { now, config }),
    me: { staffId: linked ? linked[0] : null },
  };
}

/** Wrap a handler so failures come back as { error } instead of a rejected invoke. */
const safe = (name, fn) => async (req) => {
  try {
    return await fn(req.payload ?? {}, req.context ?? {});
  } catch (e) {
    console.warn(`${name} failed: ${e.message}`);
    return { error: e.message };
  }
};

const floor = new Resolver();

floor.define('getFloor', safe('getFloor', async (_p, ctx) => floorFor(ctx.accountId)));

floor.define('decide', safe('decide', async ({ ref, decision }, ctx) => {
  if (!ref) return { error: 'No item given' };
  const out = await applyReportDecision({ ref, decision, accountId: ctx.accountId, via: 'on the floor map' });
  return { ...(await floorFor(ctx.accountId)), done: { ref, label: out.label, jira: out.sync?.error ?? null } };
}));

floor.define('decideBatch', safe('decideBatch', async ({ batchId, decision }, ctx) => {
  if (!batchId) return { error: 'No batch given' };
  const out = await applyBatchDecision({ batchId, decision, accountId: ctx.accountId });
  return { ...(await floorFor(ctx.accountId)), done: { ref: batchId, label: out.label } };
}));

floor.define('loadDemo', safe('loadDemo', async (_p, ctx) => {
  await loadDemoStore(new Date());
  return floorFor(ctx.accountId);
}));

floor.define('listProjects', safe('listProjects', async () => ({ projects: await listServiceDesks('user') })));

floor.define('createProject', safe('createProject', async ({ key, name }, ctx) => {
  const k = String(key ?? '').trim().toUpperCase();
  const n = String(name ?? '').trim();
  if (!PROJECT_KEY.test(k)) return { error: 'Project key must be 2 to 10 letters or digits, starting with a letter' };
  if (!n) return { error: 'Give the project a name' };
  const me = await myself('user');
  const created = await createServiceProject({ key: k, name: n, leadAccountId: me.accountId });
  await setConfig({ projectId: String(created.id), projectKey: created.key ?? k, projectName: n, serviceDeskId: await deskOf(created.id) });
  return floorFor(ctx.accountId);
}));

floor.define('useProject', safe('useProject', async ({ id }, ctx) => {
  if (!id) return { error: 'Pick a project' };
  const p = await getProject(id, 'user');
  await setConfig({ projectId: String(p.id), projectKey: p.key, projectName: p.name, serviceDeskId: await deskOf(p.id) });
  return floorFor(ctx.accountId);
}));

/** Best effort: a just-created project's service desk can take a moment to appear; the portal looks again later. */
async function deskOf(projectId) {
  try {
    return await serviceDeskIdOf(projectId);
  } catch (e) {
    console.warn(`Service desk lookup failed: ${e.message}`);
    return null;
  }
}

floor.define('linkMe', safe('linkMe', async ({ staffId }, ctx) => {
  const state = await loadState();
  const map = { ...(state.config?.staffAccounts ?? {}) };
  for (const [sid, acc] of Object.entries(map)) if (acc === ctx.accountId) delete map[sid];
  if (staffId) {
    if (!state.staff.some((s) => s.id === staffId)) return { error: 'Unknown team member' };
    map[staffId] = ctx.accountId;
  }
  await setConfig({ staffAccounts: map });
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
    if (serviceDeskId) config = await setConfig({ serviceDeskId });
  }
  const portalId = ctx.extension?.portal?.id;
  const show = panelShows({ portalId, config });
  console.log(`Report panel on portal ${portalId ?? '?'}: ${show ? 'shown' : 'hidden'} (project portal ${config.serviceDeskId ?? 'unknown'})`);
  return show ? { show, ...(await loadCatalog()) } : { show };
}));
export const portalHandler = portal.getDefinitions();
