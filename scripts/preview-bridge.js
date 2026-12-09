// Local stand-in for @forge/bridge used by `node scripts/build-ui.js --preview`.
// Serves the demo store from memory so the pages can be checked in a browser
// without deploying. Nothing here ships to Forge.

import { createDemoStore } from '../src/domain/seed.js';
import { actingStaffId, decideBatch, decideReport } from '../src/forge/ops.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';
import { doneView, floorView } from '../src/forge/views.js';

const at = new URLSearchParams(globalThis.location?.search ?? '').get('at');
const clock = () => (at ? new Date(at) : new Date());
let state = fresh();
let ledgerSeq = 9000;

function fresh() {
  const now = clock();
  const data = createDemoStore({ now, liveSamples: SAMPLE_FIELDS });
  return { ...data, reports: [...data.reports, ...sampleReports(data, now)], config: {} };
}

const floor = () => {
  const now = clock();
  const linked = Object.entries(state.config.staffAccounts ?? {}).find(([, a]) => a === 'me');
  return { floor: floorView(state, { now, config: state.config }), me: { staffId: linked ? linked[0] : null } };
};

const query = () => new URLSearchParams(globalThis.location?.search ?? '');
const slow = query().has('slow');
// What set-up says on a site where the new request type is not on the portal yet.
const REQUEST_TYPE = {
  id: '21', name: 'Report a floor problem', created: true, onPortal: false, fields: ['summary', 'description'],
  note: '"Report a floor problem" is not on the customer portal yet. Add it to a portal group in Project settings > Request types.',
};

let rev = 1;
const handlers = {
  getFloor: () => ({ ...floor(), rev }),
  floorRev: () => ({ rev }),
  decide: ({ ref, decision }) => {
    const now = clock();
    const by = actingStaffId(state, { accountId: 'me', now });
    const out = decideReport(state, { ref, decision, by, at: now, ledgerId: `L-${ledgerSeq++}` });
    state = {
      ...state,
      reports: state.reports.map((r) => (r.id === out.report.id ? out.report : r)),
      ledger: out.ledgerEntry ? [...state.ledger, out.ledgerEntry] : state.ledger,
    };
    const closed = Boolean(out.report.issueKey) && out.report.status === 'done';
    return { ...floor(), done: { ...doneView(state, out), ref, jira: null, closedInJira: closed } };
  },
  decideBatch: ({ batchId, decision }) => {
    const now = clock();
    const by = actingStaffId(state, { accountId: 'me', now });
    const out = decideBatch(state, { batchId, decision, by, at: now, ledgerId: `L-${ledgerSeq++}` });
    const before = state;
    state = { ...state, batches: out.batches, ledger: [...state.ledger, out.ledgerEntry] };
    return { ...floor(), done: { ...doneView(before, out), ref: batchId } };
  },
  loadDemo: () => { const config = state.config; state = { ...fresh(), config }; return floor(); },
  listProjects: () => ({ projects: [{ id: '10001', key: 'PF', name: 'Produce floor' }] }),
  // ?onportal=1, read on each call, answers as if the type had been put on the portal since set-up.
  requestTypeStatus: () => ({ requestTypeId: REQUEST_TYPE.id, onPortal: query().has('onportal') }),
  // Set-up on a real site takes up to a minute; ?slow=1 waits 50 seconds here.
  createProject: async ({ key, name }) => {
    await new Promise((r) => setTimeout(r, slow ? 50000 : 2500));
    state.config = { ...state.config, projectId: '10001', projectKey: String(key).toUpperCase(), projectName: name, serviceDeskId: '3' };
    return { ...floor(), requestType: { ...REQUEST_TYPE } };
  },
  useProject: ({ id }) => {
    state.config = { ...state.config, projectId: id, projectKey: 'PF', projectName: 'Produce floor', serviceDeskId: '3' };
    return { ...floor(), requestType: { ...REQUEST_TYPE } };
  },
  linkMe: ({ staffId }) => {
    const map = Object.fromEntries(Object.entries(state.config.staffAccounts ?? {}).filter(([, a]) => a !== 'me'));
    if (staffId) map[staffId] = 'me';
    state.config = { ...state.config, staffAccounts: map };
    return floor();
  },
  portalOptions: () => ({ zones: state.zones, products: state.products }),
};

export async function invoke(name, payload = {}) {
  await new Promise((r) => setTimeout(r, 120));
  const fn = handlers[name];
  if (!fn) return { error: `No resolver ${name} in preview` };
  try {
    return structuredClone(await fn(payload));
  } catch (e) {
    return { error: e.message };
  }
}

export const router = { open: async (url) => console.log('[preview] router.open', url) };
export const rovo = {
  isEnabled: async () => true,
  open: async (opts) => console.log('[preview] rovo.open', JSON.stringify(opts)),
};
export const view = {
  submit: async (payload) => console.log('[preview] view.submit', JSON.stringify(payload)),
  getContext: async () => ({ extension: {}, siteUrl: 'https://your-site.atlassian.net' }),
};
