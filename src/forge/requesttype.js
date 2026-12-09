// The request type floor reports are raised under. The service project
// templates a site offers come with request types that ask for things a
// produce floor has no answer to (maintenance type, move date), so set-up adds
// one that needs only a summary, or finds one already like that.

import { createRequestType, JiraError, requestTypeFields, requestTypes } from './jira.js';

export const FLOOR_REQUEST_TYPE = 'Report a floor problem';
const SUMMARY_ONLY = new Set(['summary', 'description']);

const isOurs = (t) => String(t.name).trim().toLowerCase() === FLOOR_REQUEST_TYPE.toLowerCase();
const onPortal = (t) => t.groupIds.length > 0;

/**
 * What to do about a type that is not on the portal. One the app added sits
 * under Unassigned, where Jira offers no portal group until it has a category.
 */
const offPortal = (t) => (isOurs(t)
  ? {
    unassigned: true,
    note: `"${t.name}" is not on the customer portal yet. In Project settings > Request types it is under Unassigned: assign it to a category such as Service requests, then set its portal group from the row menu.`,
  }
  : { note: `"${t.name}" is not on the customer portal yet. Add it to a portal group in Project settings > Request types.` });

/**
 * Find or make a request type that needs only a summary (a description may be
 * asked for, not required). In order: ours if it is already there; ours,
 * created now (with `create`, as a service desk admin); any existing one that
 * needs only a summary, on the portal first.
 *
 * @returns {Promise<{id: string|null, name?: string, created?: boolean, onPortal?: boolean, fields?: string[], note?: string}>}
 *   `fields` lists the field ids the type shows; `note` says what is left to do.
 */
export async function floorRequestType(serviceDeskId, { as = 'user', create = true } = {}) {
  const types = await requestTypes(serviceDeskId, as);
  const fieldsOf = new Map();
  const check = async (t) => {
    if (!fieldsOf.has(t.id)) fieldsOf.set(t.id, await requestTypeFields(serviceDeskId, t.id, as));
    const fields = fieldsOf.get(t.id);
    return fields.every((f) => !f.required || SUMMARY_ONLY.has(f.fieldId)) && fields.some((f) => f.fieldId === 'summary');
  };
  const found = (t, created) => ({
    id: t.id,
    name: t.name,
    created,
    onPortal: onPortal(t),
    fields: (fieldsOf.get(t.id) ?? []).map((f) => f.fieldId),
    ...(onPortal(t) ? {} : offPortal(t)),
  });

  const ours = types.find(isOurs);
  if (ours && (await check(ours))) return found(ours, false);

  let failed = null;
  if (!ours && create) {
    // Based on the issue type of a request type that already needs only a
    // summary if there is one; a new type shows only what its issue type requires.
    let base = null;
    for (const t of types) if (t.issueTypeId && (await check(t))) { base = t; break; }
    base ??= types.find((t) => t.issueTypeId);
    if (base) {
      try {
        const made = await createRequestType({
          serviceDeskId,
          issueTypeId: base.issueTypeId,
          name: FLOOR_REQUEST_TYPE,
          description: 'Damaged stock, an empty gap, a wrong price tag or a spill on the produce floor.',
          helpText: 'Say what you found and where. The Produce Floor fields below fill in the rest.',
        }, as);
        if (await check(made)) return found(made, true);
        failed = `"${FLOOR_REQUEST_TYPE}" was added but asks for more than a summary.`;
      } catch (e) {
        if (!(e instanceof JiraError) || ![400, 403, 404].includes(e.status)) throw e;
        console.warn(`Request type not created: ${e.message}`);
        failed = e.status === 403
          ? `Only a service desk admin can add "${FLOOR_REQUEST_TYPE}".`
          : `Jira would not add "${FLOOR_REQUEST_TYPE}" (${e.status}).`;
      }
    }
  }

  const clean = [];
  for (const t of [...types.filter(onPortal), ...types.filter((t) => !onPortal(t))]) {
    if (t !== ours && (await check(t))) clean.push(t);
  }
  if (clean.length > 0) {
    const out = found(clean[0], false);
    return failed ? { ...out, note: [failed, out.note].filter(Boolean).join(' ') } : out;
  }
  return {
    id: null,
    note: [failed, `Every request type on this portal asks for more than a summary. Add one named "${FLOOR_REQUEST_TYPE}" with only Summary required in Project settings > Request types.`]
      .filter(Boolean).join(' '),
  };
}
