// In-memory stand-ins for @forge/kvs and @forge/api, installed with
// mock.module (node --experimental-test-module-mocks). Call installForgeFakes()
// before importing anything from src/forge that talks to Forge.

import { mock } from 'node:test';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** Key-value store with the parts of the KVS API the app uses. */
function createKvs() {
  const data = new Map();
  const calls = [];
  const kvs = {
    async get(key) {
      calls.push({ op: 'get', key });
      return clone(data.get(key));
    },
    async set(key, value, options) {
      calls.push({ op: 'set', key, options: clone(options) });
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && data.has(key)) throw new Error(`${key} already exists`);
      data.set(key, clone(value));
    },
    async delete(key) {
      calls.push({ op: 'delete', key });
      data.delete(key);
    },
    query() {
      let prefix = '';
      let limit = 10;
      let cursor = 0;
      const q = {
        where(field, cond) { prefix = cond.beginsWith; return q; },
        limit(n) { limit = n; return q; },
        cursor(c) { cursor = Number(c); return q; },
        async getMany() {
          const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
          const page = keys.slice(cursor, cursor + limit);
          const next = cursor + limit < keys.length ? String(cursor + limit) : undefined;
          return { results: page.map((key) => ({ key, value: clone(data.get(key)) })), nextCursor: next };
        },
      };
      return q;
    },
  };
  return { kvs, data, calls };
}

/**
 * A small Jira Cloud: issues with properties, comments and transitions,
 * priorities, permissions, service projects and desks. `override` can answer
 * any request first (return { status, body }) to inject failures.
 */
function createJira() {
  const jira = {
    issues: new Map(),
    requests: [],
    priorities: ['Highest', 'High', 'Medium', 'Low', 'Lowest'].map((name, i) => ({ id: String(i + 1), name })),
    /** Permissions the signed-in user has; the app has all of them. */
    userPermissions: new Set(['ADD_COMMENTS', 'TRANSITION_ISSUES', 'BROWSE_PROJECTS', 'ADMINISTER_PROJECTS']),
    /** When set, the user check answers with this HTTP status. */
    permissionStatus: null,
    /** When true, asUser() throws, as it does with no user in the call. */
    noUser: false,
    noBrowse: new Set(),
    /** Project ids the user is not an admin of (ADMINISTER_PROJECTS); ADMINISTER in userPermissions is Jira admin. */
    notAdminOf: new Set(),
    /** Project ids Jira no longer has: permission checks on them answer 404. */
    goneProjects: new Set(),
    /** Issue keys hidden from the user (a security level): permission checks on them answer 404. */
    hiddenIssues: new Set(),
    /** Priority must be set with overrideScreenSecurity. */
    priorityOffScreen: false,
    /** The issue type has no Labels field: adding labels is refused with a 400. */
    labelsOffScreen: false,
    /** Issue link types, as GET /issueLinkType lists them. */
    linkTypes: [
      { id: '10000', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      { id: '10001', name: 'Cloners', inward: 'is cloned by', outward: 'clones' },
      { id: '10002', name: 'Duplicate', inward: 'is duplicated by', outward: 'duplicates' },
      { id: '10003', name: 'Relates', inward: 'relates to', outward: 'relates to' },
    ],
    /** Links made: { typeId, inward, outward } with the keys of the request's inwardIssue and outwardIssue. */
    links: [],
    projects: [],
    desks: [],
    projectPageSize: 50,
    deskPageSize: 100,
    me: { accountId: 'acc-me' },
    /** Request types of every desk: on the portal when groupIds has one; fields with required flags. */
    requestTypes: [
      { id: '5', name: 'Report a problem', issueTypeId: '10005', groupIds: ['1'], fields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }] },
    ],
    /** Fields a request type created through the API gets (Jira: what its issue type requires). */
    newRequestTypeFields: [{ fieldId: 'summary', required: true }, { fieldId: 'description', required: false }],
    /** Personal data reporting: what was reported, and which accounts answer as closed. */
    reported: [],
    closedAccounts: new Set(),
    override: null,
    onRequest: null,
  };

  jira.addIssue = (key, { summary = '', description = null, projectId = '10000', status = 'Open', category = 'new', resolution = null, properties = {} } = {}) => {
    const issue = {
      id: String(10000 + jira.issues.size + 1),
      key,
      fields: {
        summary,
        description,
        created: '2026-12-02T03:10:00.000Z',
        project: { id: projectId },
        status: { name: status, statusCategory: { key: category } },
        resolution: resolution ? { name: resolution } : null,
        reporter: { accountId: 'acc-customer' },
      },
      properties: new Map(Object.entries(properties)),
      comments: [],
      transitions: [
        { id: '11', name: 'Start', to: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } },
        { id: '31', name: 'Resolve', to: { name: 'Resolved', statusCategory: { key: 'done' } } },
      ],
      transitioned: [],
      priority: null,
      assignee: null,
      labels: [],
    };
    jira.issues.set(key, issue);
    return issue;
  };

  /**
   * Links on an issue as Jira shows them ("duplicates PF-1"). The request's
   * inwardIssue is the link's source: it shows the type's outward words, and
   * the other issue shows the inward words (the optional comment also lands
   * on the inwardIssue, JRACLOUD-98338).
   */
  jira.linksOf = (key) => jira.links.flatMap((l) => {
    const type = jira.linkTypes.find((t) => t.id === l.typeId);
    if (l.inward === key) return [`${type.outward} ${l.outward}`];
    if (l.outward === key) return [`${type.inward} ${l.inward}`];
    return [];
  });

  jira.setStatus = (key, status, category, resolution = null) => {
    const f = jira.issues.get(key).fields;
    f.status = { name: status, statusCategory: { key: category } };
    f.resolution = resolution ? { name: resolution } : null;
  };

  const ok = (body, status = 200) => ({ status, body });
  const err = (status, msg = 'error') => ({ status, body: { errorMessages: [msg] } });

  function handle(as, method, url, body, headers = {}) {
    const p = url.pathname;
    const q = url.searchParams;
    let m;
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(p))) {
      const issue = jira.issues.get(m[1]);
      if (!issue) return err(404);
      if (method === 'GET') return ok({ id: issue.id, key: issue.key, fields: issue.fields });
      if (method === 'PUT') {
        if (jira.priorityOffScreen && body?.fields?.priority && q.get('overrideScreenSecurity') !== 'true') return err(400, 'Field priority cannot be set');
        if (body?.update?.labels) {
          // As Jira answers when the issue type has no Labels field; overrideScreenSecurity no longer helps.
          if (jira.labelsOffScreen) return { status: 400, body: { errorMessages: [], errors: { labels: "Field 'labels' cannot be set. It is not on the appropriate screen, or unknown." } } };
          for (const op of body.update.labels) if (op.add && !issue.labels.includes(op.add)) issue.labels.push(op.add);
        }
        if (body?.fields?.priority) issue.priority = body.fields.priority.id;
        return ok(null, 204);
      }
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/properties$/.exec(p))) {
      const issue = jira.issues.get(m[1]);
      return ok({ keys: [...issue.properties.keys()].map((key) => ({ key })) });
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/properties\/([^/]+)$/.exec(p))) {
      const issue = jira.issues.get(m[1]);
      if (method === 'GET') return issue.properties.has(m[2]) ? ok({ key: m[2], value: issue.properties.get(m[2]) }) : err(404);
      if (method === 'PUT') { issue.properties.set(m[2], body); return ok(null, 204); }
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(p)) && method === 'POST') {
      const issue = jira.issues.get(m[1]);
      const c = { id: `c${issue.comments.length + 1}`, body: body.body, properties: body.properties, by: as };
      issue.comments.push(c);
      return ok(c, 201);
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/]+)$/.exec(p))) {
      const c = jira.issues.get(m[1]).comments.find((x) => x.id === m[2]);
      return c ? ok(c) : err(404);
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/assignee$/.exec(p))) {
      jira.issues.get(m[1]).assignee = body.accountId;
      return ok(null, 204);
    }
    if ((m = /^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/.exec(p))) {
      const issue = jira.issues.get(m[1]);
      if (method === 'GET') return ok({ transitions: issue.transitions });
      const t = issue.transitions.find((x) => x.id === body.transition.id);
      issue.transitioned.push(t.to.name);
      issue.fields.status = { name: t.to.name, statusCategory: t.to.statusCategory };
      return ok(null, 204);
    }
    if (p === '/rest/api/3/priority/search') return ok({ values: jira.priorities, isLast: true });
    if (p === '/rest/api/3/issueLinkType' && method === 'GET') return ok({ issueLinkTypes: jira.linkTypes });
    if (p === '/rest/api/3/issueLink' && method === 'POST') {
      const type = jira.linkTypes.find((t) => t.id === body.type?.id || t.name === body.type?.name);
      const inward = body.inwardIssue?.key;
      const outward = body.outwardIssue?.key;
      if (!type || !jira.issues.has(inward) || !jira.issues.has(outward)) return err(404, 'no such link type or issue');
      jira.links.push({ typeId: type.id, inward, outward });
      return ok(null, 201);
    }
    if (p === '/rest/api/3/mypermissions') {
      const known = (v) => v && v !== 'undefined' && v !== 'null';
      // With no project or issue at all, Jira answers site-wide.
      const siteWide = !q.has('issueKey') && !q.has('projectKey') && !q.has('projectId');
      if (!siteWide && !known(q.get('issueKey')) && !known(q.get('projectKey')) && !/^\d+$/.test(q.get('projectId') ?? '')) return err(400, 'issueKey, projectKey or a numeric projectId needed');
      if (as === 'user' && jira.permissionStatus) return err(jira.permissionStatus);
      if (as === 'user' && jira.goneProjects.has(q.get('projectId'))) return err(404, 'No project could be found');
      if (as === 'user' && jira.hiddenIssues.has(q.get('issueKey'))) return err(404, 'Issue does not exist or you do not have permission to see it.');
      const wanted = (q.get('permissions') ?? '').split(',');
      // Browsing can be refused for single projects (by key, or the key in an issue key).
      const project = q.get('projectKey') ?? (q.get('issueKey') ?? '').split('-')[0];
      const held = (k) => jira.userPermissions.has(k) && !(k === 'BROWSE_PROJECTS' && jira.noBrowse.has(project))
        && !(k === 'ADMINISTER_PROJECTS' && (siteWide || jira.notAdminOf.has(q.get('projectId'))));
      const permissions = Object.fromEntries(wanted.map((k) => [k, { key: k, havePermission: as === 'app' || held(k) }]));
      return ok({ permissions });
    }
    if (p === '/rest/api/3/project/search') {
      const startAt = Number(q.get('startAt') ?? 0);
      const values = jira.projects.slice(startAt, startAt + jira.projectPageSize);
      return ok({ values, startAt, isLast: startAt + values.length >= jira.projects.length });
    }
    if (p === '/rest/servicedeskapi/servicedesk') {
      const start = Number(q.get('start') ?? 0);
      const values = jira.desks.slice(start, start + jira.deskPageSize);
      return ok({ values, start, isLastPage: start + values.length >= jira.desks.length });
    }
    if ((m = /^\/rest\/api\/3\/project\/([^/]+)$/.exec(p))) {
      const proj = jira.projects.find((x) => x.id === m[1] || x.key === m[1]);
      return proj ? ok(proj) : err(404);
    }
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype$/.exec(p))) {
      const view = ({ fields, ...t }) => t;
      if (method === 'GET') return ok({ values: jira.requestTypes.map(view) });
      if (method === 'POST') {
        if (headers['X-ExperimentalApi'] !== 'opt-in') return err(400, 'experimental API needs X-ExperimentalApi: opt-in');
        if (as === 'user' && !jira.userPermissions.has('ADMINISTER_PROJECTS')) return err(403, 'service desk admin only');
        const t = { id: String(100 + jira.requestTypes.length), name: body.name, description: body.description, issueTypeId: body.issueTypeId, groupIds: [], fields: clone(jira.newRequestTypeFields), createdAs: as };
        jira.requestTypes.push(t);
        return ok(view(t));
      }
    }
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype\/([^/]+)$/.exec(p)) && method === 'GET') {
      const t = jira.requestTypes.find((x) => x.id === m[2]);
      if (!t) return err(404, 'no such request type');
      const { fields, ...view } = t;
      return ok(view);
    }
    if ((m = /^\/rest\/servicedeskapi\/servicedesk\/([^/]+)\/requesttype\/([^/]+)\/field$/.exec(p))) {
      const t = jira.requestTypes.find((x) => x.id === m[2]);
      return t ? ok({ canRaiseOnBehalfOf: true, requestTypeFields: t.fields.map((f) => ({ ...f, name: f.fieldId, visible: true })) }) : err(404);
    }
    if (p === '/rest/servicedeskapi/request' && method === 'POST') {
      const type = jira.requestTypes.find((x) => x.id === String(body.requestTypeId));
      if (!type) return err(400, 'The request type does not exist.');
      if (type) {
        const values = body.requestFieldValues ?? {};
        const missing = type.fields.filter((f) => f.required && !values[f.fieldId]);
        const unknown = Object.keys(values).filter((k) => !type.fields.some((f) => f.fieldId === k));
        if (missing.length || unknown.length) return err(400, `bad fields: ${[...missing.map((f) => f.fieldId), ...unknown].join(', ')}`);
      }
      if (/[\r\n]/.test(body.requestFieldValues?.summary ?? '')) return err(400, 'The summary is invalid because it contains newline characters.');
      const key = `PF-${100 + jira.issues.size + 1}`;
      const issue = jira.addIssue(key, { summary: body.requestFieldValues.summary, description: body.requestFieldValues.description });
      issue.raisedAs = as;
      issue.requestTypeId = body.requestTypeId;
      return ok({ issueKey: key, issueId: issue.id }, 201);
    }
    if (p === '/rest/api/3/myself') return ok(jira.me);
    if (p === '/rest/api/3/project' && method === 'POST') {
      const proj = { id: String(10100 + jira.projects.length), key: body.key, name: body.name, template: body.projectTemplateKey };
      jira.projects.push(proj);
      jira.desks.push({ id: String(50 + jira.desks.length), projectId: proj.id });
      return ok({ id: Number(proj.id), key: proj.key }, 201);
    }
    return err(404, `no fake for ${method} ${p}`);
  }

  const client = (as) => ({
    async requestJira(path, opts = {}) {
      const method = opts.method ?? 'GET';
      const url = new URL(String(path), 'https://jira.test');
      const body = opts.body === undefined ? undefined : JSON.parse(opts.body);
      const headers = opts.headers ?? {};
      jira.requests.push({ as, method, path: url.pathname, query: Object.fromEntries(url.searchParams), body, headers });
      if (jira.onRequest) await jira.onRequest({ as, method, url, body });
      const res = jira.override?.({ as, method, url, body }) ?? handle(as, method, url, body, headers);
      // A string is sent as it is (an error page, a line of text), anything else as JSON.
      const text = res.body === null || res.body === undefined ? '' : typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
      return { status: res.status, ok: res.status >= 200 && res.status < 300, text: async () => text };
    },
  });

  const api = {
    asApp: () => client('app'),
    asUser: () => {
      if (jira.noUser) throw new Error('No user in this call');
      return client('user');
    },
  };
  const route = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''), '');
  return { jira, api, route };
}

/**
 * Installs the fakes and returns handles to them. `reset()` empties both
 * between tests (the modules under test keep their references).
 */
export function installForgeFakes() {
  if (typeof mock.module !== 'function') {
    throw new Error('Module mocks are off: run the tests with npm test (node --experimental-test-module-mocks --test)');
  }
  const store = createKvs();
  const { jira, api, route } = createJira();
  const freshJira = createJira().jira;
  mock.module('@forge/kvs', {
    namedExports: {
      kvs: store.kvs,
      WhereConditions: { beginsWith: (prefix) => ({ beginsWith: prefix }) },
    },
  });
  const privacy = {
    async reportPersonalData(accounts) {
      jira.reported.push(...accounts);
      return accounts.filter((a) => jira.closedAccounts.has(a.accountId)).map((a) => ({ accountId: a.accountId, status: 'closed' }));
    },
  };
  mock.module('@forge/api', { defaultExport: api, namedExports: { route, privacy } });
  return {
    kvs: store,
    jira,
    reset() {
      store.data.clear();
      store.calls.length = 0;
      for (const [k, v] of Object.entries(freshJira)) if (typeof v !== 'function') jira[k] = k === 'issues' ? new Map() : clone(v) ?? v;
      jira.userPermissions = new Set(freshJira.userPermissions);
      jira.noBrowse = new Set();
      jira.notAdminOf = new Set();
      jira.goneProjects = new Set();
      jira.hiddenIssues = new Set();
      jira.closedAccounts = new Set();
      jira.reported = [];
      jira.requests = [];
      jira.override = null;
      jira.onRequest = null;
    },
    /** Keys of the locks taken so far, in order. */
    locks() {
      return store.calls.filter((c) => c.op === 'set' && c.options?.keyPolicy === 'FAIL_IF_EXISTS').map((c) => c.key);
    },
  };
}

/** Make every setTimeout fire within a millisecond (the trigger waits 1.5 s for the panel). */
export function fastTimers() {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => real(fn, Math.min(ms ?? 0, 1), ...args);
  return () => { globalThis.setTimeout = real; };
}
