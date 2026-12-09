// The note the floor page keeps after set-up, in this browser's storage. Its
// next step can ask for the request type to be put on the customer portal,
// which is done by hand in Jira; these say when to look again and what the
// note becomes once it is done.

/** True when the note shown for `project` is waiting for its request type to go on the portal. */
export function waitsForPortal(note, project) {
  const rt = note?.requestType;
  return Boolean(project && note?.key === project.key && rt?.id && rt.note && rt.onPortal === false);
}

/**
 * The note after asking the app (requestTypeStatus): without its next step
 * once that same request type is on the portal, otherwise unchanged.
 */
export function afterPortalCheck(note, status) {
  const rt = note?.requestType;
  if (!rt?.id || status?.onPortal !== true || String(status.requestTypeId) !== String(rt.id)) return note;
  return { ...note, requestType: { ...rt, onPortal: true, unassigned: false, note: null } };
}
