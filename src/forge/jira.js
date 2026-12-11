// Thin Jira REST helpers. Everything runs as the app unless a caller passes
// asUser explicitly (project setup).

import api, { route } from '@forge/api';
import { panelFields } from './parse.js';

export const TRIAGE_PROPERTY = 'produce-floor-triage';
export const APP_UUID = '59b3e92b-2148-4148-80f9-745e60c6decb';

export class JiraError extends Error {
  constructor(what, status, body) {
    const { said, fields } = jiraSays(body);
    super(`${what} failed (${status}): ${said || PLAIN[status] || (status >= 500 ? PLAIN[500] : 'Jira refused it.')}`);
    this.status = status;
    /** Fields Jira named in a 400, e.g. projectKey when the key is taken. */
    this.fields = fields;
    this.body = String(body ?? '').slice(0, 2000);
  }
}

const PLAIN = {
  401: 'Jira says you do not have permission for this.',
  403: 'Jira says you do not have permission for this.',
  404: 'Jira could not find it, or you cannot see it.',
  429: 'Jira is busy. Try again in a minute.',
  500: 'Jira had a problem. Try again in a minute.',
};

/** What Jira said in words, from its JSON error body; people see this, not the JSON. */
function jiraSays(body) {
  const raw = String(body ?? '').trim();
  let out;
  try {
    out = JSON.parse(raw);
  } catch {
    // A short line of plain text reads fine; an HTML error page does not.
    return { said: raw.length <= 300 && !raw.startsWith('<') ? raw : '', fields: [] };
  }
  const errors = out && typeof out.errors === 'object' && out.errors ? out.errors : {};
  const words = [
    ...(Array.isArray(out?.errorMessages) ? out.errorMessages : []),
    ...Object.values(errors),
    out?.errorMessage,
    out?.message,
  ].filter((s) => typeof s === 'string' && s.trim());
  return { said: [...new Set(words)].join(' ').slice(0, 300), fields: Object.keys(errors) };
}

const json = { Accept: 'application/json', 'Content-Type': 'application/json' };

async function call(what, path, { method = 'GET', body, as = 'app', experimental = false } = {}) {
  const client = as === 'user' ? api.asUser() : api.asApp();
  const res = await client.requestJira(path, {
    method,
    // JSM runs methods it marks experimental only with this header.
    headers: experimental ? { ...json, 'X-ExperimentalApi': 'opt-in' } : json,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (res.status === 204) return null;
  const textBody = await res.text();
  if (!res.ok) throw new JiraError(what, res.status, textBody);
  return textBody ? JSON.parse(textBody) : null;
}

export function getIssue(key) {
  return call('Read issue', route`/rest/api/3/issue/${key}?fields=summary,description,created,project,status,resolution,priority,reporter,assignee,issuetype`);
}

/** One comment, with its ADF body and visibility. */
export function getComment(key, id) {
  return call('Read comment', route`/rest/api/3/issue/${key}/comment/${id}`);
}

/**
 * Which of `permissions` the signed-in user has on a project or an issue, or
 * site-wide when neither is given (for ADMINISTER).
 * @returns {Promise<Record<string, boolean>>}
 */
export async function myPermissions({ projectId, projectKey, issueKey, permissions }) {
  const list = permissions.join(',');
  const path = issueKey
    ? route`/rest/api/3/mypermissions?issueKey=${issueKey}&permissions=${list}`
    : projectKey
      ? route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${list}`
      : projectId
        ? route`/rest/api/3/mypermissions?projectId=${projectId}&permissions=${list}`
        : route`/rest/api/3/mypermissions?permissions=${list}`;
  const out = await call('Check permissions', path, { as: 'user' });
  return Object.fromEntries(permissions.map((p) => [p, Boolean(out?.permissions?.[p]?.havePermission)]));
}

export async function listIssuePropertyKeys(key) {
  const out = await call('List issue properties', route`/rest/api/3/issue/${key}/properties`);
  return (out?.keys ?? []).map((k) => k.key);
}

export async function getIssueProperty(key, propertyKey) {
  try {
    const out = await call('Read issue property', route`/rest/api/3/issue/${key}/properties/${propertyKey}`);
    return out?.value;
  } catch (e) {
    if (e instanceof JiraError && e.status === 404) return undefined;
    throw e;
  }
}

export function setIssueProperty(key, propertyKey, value) {
  return call('Write issue property', route`/rest/api/3/issue/${key}/properties/${propertyKey}`, { method: 'PUT', body: value });
}

/**
 * The value the portal panel stored on the request. Jira keeps it as an issue
 * property; the key carries the app id, so look for that and for our marker.
 */
export async function findPanelValue(key) {
  const keys = (await listIssuePropertyKeys(key)).filter((k) => k !== TRIAGE_PROPERTY);
  const ours = keys.filter((k) => k.includes(APP_UUID) || k.includes('produce-floor'));
  for (const k of [...ours, ...keys.filter((k) => !ours.includes(k))]) {
    const value = await getIssueProperty(key, k);
    const v = panelFields(value);
    if (v.pd === 1 || (typeof v.type === 'string' && (v.zoneId || v.productId))) {
      return { propertyKey: k, value };
    }
  }
  return null;
}

/** Comment with an ADF body. Internal notes are hidden from the JSM customer. */
export function addComment(key, body, { internal = true } = {}) {
  return call('Add comment', route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    body: { body, properties: [{ key: 'sd.public.comment', value: { internal } }] },
  });
}

let priorityCache = null;

/** Priority id by name (case-insensitive), from the site's priority list. */
export async function priorityIdByName(name) {
  if (!priorityCache) {
    let list;
    try {
      const page = await call('List priorities', route`/rest/api/3/priority/search?maxResults=50`);
      list = page?.values ?? [];
    } catch {
      list = await call('List priorities', route`/rest/api/3/priority`);
    }
    priorityCache = list.map((p) => ({ id: p.id, name: String(p.name) }));
  }
  const want = name.toLowerCase();
  return priorityCache.find((p) => p.name.toLowerCase() === want)?.id ?? null;
}

export async function setPriority(key, name) {
  const id = await priorityIdByName(name);
  if (!id) throw new JiraError('Set priority', 404, `no priority named ${name}`);
  const body = { fields: { priority: { id } } };
  try {
    await call('Set priority', route`/rest/api/3/issue/${key}?notifyUsers=false`, { method: 'PUT', body });
  } catch (e) {
    // Priority can be missing from the request type's screen; the app may still set it.
    if (!(e instanceof JiraError) || e.status !== 400) throw e;
    await call('Set priority', route`/rest/api/3/issue/${key}?notifyUsers=false&overrideScreenSecurity=true`, { method: 'PUT', body });
  }
  return id;
}

export function assignIssue(key, accountId) {
  return call('Assign issue', route`/rest/api/3/issue/${key}/assignee`, { method: 'PUT', body: { accountId } });
}

/**
 * Add labels, keeping any already there. One call: since Jira dropped the
 * screen check for API edits (Oct 2025), overrideScreenSecurity does nothing,
 * so a project whose issue type has no Labels field still refuses them.
 */
export function addLabels(key, labels) {
  return call('Add labels', route`/rest/api/3/issue/${key}?notifyUsers=false`, {
    method: 'PUT',
    body: { update: { labels: labels.map((add) => ({ add })) } },
  });
}

/** The site's duplicate link type (usually "Duplicate": duplicates / is duplicated by). */
async function duplicateLinkType() {
  const out = await call('List link types', route`/rest/api/3/issueLinkType`);
  const types = out?.issueLinkTypes ?? [];
  const found = types.find((t) => String(t.name).toLowerCase() === 'duplicate' || /duplicat/i.test(String(t.outward ?? '')));
  if (!found) throw new JiraError('Link duplicate', 404, 'no Duplicate link type on this site');
  return found;
}

/** Link `key` as a duplicate of `originalKey`, so `key` "duplicates" `originalKey`. */
export async function linkDuplicate(key, originalKey) {
  const type = await duplicateLinkType();
  // Jira puts the type's outward words ("duplicates") on the inwardIssue of this request.
  return call('Link duplicate', route`/rest/api/3/issueLink`, {
    method: 'POST',
    body: { type: { id: String(type.id) }, inwardIssue: { key }, outwardIssue: { key: originalKey } },
  });
}

/**
 * Move the issue to a Done status. Some service project workflows have no
 * direct way there from the first status (To Do -> In Progress -> Done), so
 * it takes up to three steps through in-progress statuses. Returns the Done
 * status name, or null if the workflow offers no way to it.
 */
// Done-category ways out that say the work was not done. The app closes
// requests whose work was done, so these are never picked.
const NOT_DONE = /\b(cancel\w*|declin\w*|reject\w*|won'?t do|duplicate)\b/i;

export async function closeIssue(key) {
  const visited = new Set();
  for (let step = 0; step < 3; step++) {
    const out = await call('List transitions', route`/rest/api/3/issue/${key}/transitions`);
    const list = out?.transitions ?? [];
    const done = list.find((x) => x.to?.statusCategory?.key === 'done' && !NOT_DONE.test(`${x.name ?? ''} ${x.to?.name ?? ''}`));
    const next = done ?? list.find((x) => x.to?.statusCategory?.key === 'indeterminate' && !visited.has(x.to?.name));
    if (!next) return null;
    visited.add(next.to?.name);
    await transition(key, next.id, Boolean(done));
    if (done) return done.to.name;
  }
  return null;
}

/** Run one transition; a Done transition whose screen wants a resolution gets "Done". */
async function transition(key, id, closing) {
  const path = route`/rest/api/3/issue/${key}/transitions`;
  try {
    await call('Close issue', path, { method: 'POST', body: { transition: { id } } });
  } catch (e) {
    if (!closing || !(e instanceof JiraError) || e.status !== 400) throw e;
    await call('Close issue', path, { method: 'POST', body: { transition: { id }, fields: { resolution: { name: 'Done' } } } });
  }
}

const MAX_PAGES = 20;

export async function listServiceDesks(as = 'user') {
  const projects = [];
  for (let page = 0, startAt = 0; page < MAX_PAGES; page++) {
    const out = await call('List service projects', route`/rest/api/3/project/search?typeKey=service_desk&maxResults=50&startAt=${startAt}`, { as });
    const values = out?.values ?? [];
    projects.push(...values.map((p) => ({ id: p.id, key: p.key, name: p.name })));
    if (out?.isLast !== false || values.length === 0) break;
    startAt += values.length;
  }
  return projects;
}

/** The service desk (portal) id of a service project, or null if it has none yet. */
export async function serviceDeskIdOf(projectId, as = 'app') {
  for (let page = 0, start = 0; page < MAX_PAGES; page++) {
    const out = await call('List service desks', route`/rest/servicedeskapi/servicedesk?limit=100&start=${start}`, { as });
    const values = out?.values ?? [];
    const desk = values.find((v) => String(v.projectId) === String(projectId));
    if (desk) return String(desk.id);
    if (out?.isLastPage !== false || values.length === 0) break;
    start += values.length;
  }
  return null;
}

/** A request type as the app uses it. `groupIds` empty means it is not on the customer portal. */
const typeView = (t) => ({
  id: String(t.id),
  name: t.name,
  issueTypeId: t.issueTypeId == null ? null : String(t.issueTypeId),
  groupIds: (t.groupIds ?? []).map(String),
});

/** Request types on a service desk (first page is plenty). */
export async function requestTypes(serviceDeskId, as = 'user') {
  const out = await call('List request types', route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype?limit=50`, { as });
  return (out?.values ?? []).map(typeView);
}

/** One request type, to see whether it has been put on the portal since set-up. */
export async function getRequestType(serviceDeskId, requestTypeId, as = 'user') {
  return typeView(await call('Read request type', route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype/${requestTypeId}`, { as }));
}

/** The fields a request type shows, and which of them must be filled. */
export async function requestTypeFields(serviceDeskId, requestTypeId, as = 'user') {
  const out = await call('Read request type fields', route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype/${requestTypeId}/field`, { as });
  return (out?.requestTypeFields ?? []).map((f) => ({ fieldId: String(f.fieldId), required: Boolean(f.required) }));
}

/**
 * Add a request type to a service desk, based on one of the project's issue
 * types. Needs a service desk admin; Jira leaves it out of every portal group.
 */
export async function createRequestType({ serviceDeskId, issueTypeId, name, description, helpText }, as = 'user') {
  const out = await call('Create request type', route`/rest/servicedeskapi/servicedesk/${serviceDeskId}/requesttype`, {
    method: 'POST',
    as,
    experimental: true,
    body: { issueTypeId, name, description, helpText },
  });
  return typeView(out);
}

/** Raise a request on the portal as the signed-in user. @returns {Promise<{issueKey: string, issueId: string}>} */
export async function createRequest({ serviceDeskId, requestTypeId, summary, description }) {
  const requestFieldValues = description === undefined ? { summary } : { summary, description };
  return call('Raise request', route`/rest/servicedeskapi/request`, {
    method: 'POST',
    as: 'user',
    body: { serviceDeskId, requestTypeId, requestFieldValues },
  });
}

export async function myself(as = 'user') {
  return call('Read current user', route`/rest/api/3/myself`, { as });
}

export async function createServiceProject({ key, name, leadAccountId }) {
  // Sites offer different templates. A 400 for a missing template comes back
  // in the site's language, so a 400 moves on to the next one, unless Jira
  // names a field of ours (a key or name already taken), which every
  // template would refuse the same way.
  const templates = [
    'com.atlassian.servicedesk:simplified-general-service-desk-business',
    'com.atlassian.servicedesk:simplified-facilities-service-desk',
    'com.atlassian.servicedesk:simplified-general-service-desk-it',
    'com.atlassian.servicedesk:simplified-it-service-management',
  ];
  let last;
  for (const projectTemplateKey of templates) {
    try {
      return await call('Create project', route`/rest/api/3/project`, {
        method: 'POST',
        as: 'user',
        body: { key, name, projectTypeKey: 'service_desk', projectTemplateKey, leadAccountId, assigneeType: 'UNASSIGNED' },
      });
    } catch (e) {
      last = e;
      if (!(e instanceof JiraError) || e.status !== 400) throw e;
      if (e.fields.some((f) => !/template|type/i.test(f))) throw e;
    }
  }
  throw last;
}

export async function getProject(idOrKey, as = 'app') {
  return call('Read project', route`/rest/api/3/project/${idOrKey}`, { as });
}

export async function assignableUsers(projectKey) {
  return call('List assignable users', route`/rest/api/3/user/assignable/search?project=${projectKey}&maxResults=50`);
}
