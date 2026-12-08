// Local stand-in for @forge/bridge used by `node scripts/build-ui.js --preview`.
// Serves the demo store from memory so the pages can be checked in a browser
// without deploying. Nothing here ships to Forge.

import { createDemoStore } from '../src/domain/seed.js';
import { actingStaffId, decideBatch, decideReport } from '../src/forge/ops.js';
import { SAMPLE_FIELDS, sampleReports } from '../src/forge/samples.js';
import { floorView } from '../src/forge/views.js';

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
    return { ...floor(), done: { ref, label: out.label, jira: null } };
  },
  decideBatch: ({ batchId, decision }) => {
    const now = clock();
    const by = actingStaffId(state, { accountId: 'me', now });
    const out = decideBatch(state, { batchId, decision, by, at: now, ledgerId: `L-${ledgerSeq++}` });
    state = { ...state, batches: out.batches, ledger: [...state.ledger, out.ledgerEntry] };
    return { ...floor(), done: { ref: batchId, label: out.label } };
  },
  loadDemo: () => { const config = state.config; state = { ...fresh(), config }; return floor(); },
  listProjects: () => ({ projects: [{ id: '10001', key: 'PF', name: 'Produce floor' }] }),
  createProject: ({ key, name }) => {
    state.config = { ...state.config, projectId: '10001', projectKey: String(key).toUpperCase(), projectName: name };
    return floor();
  },
  useProject: ({ id }) => {
    state.config = { ...state.config, projectId: id, projectKey: 'PF', projectName: 'Produce floor' };
    return floor();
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
    return structuredClone(fn(payload));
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
  getContext: async () => ({ extension: {} }),
};
