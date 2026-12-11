// Who may change what the whole floor shares. The app keeps one set-up, one
// roster link list and one demo store for the site, tied to the connected
// project, so these checks look at that project.

import { JiraError, myPermissions } from './jira.js';

export const TRY_AGAIN = 'Jira could not check your permissions just now. Try again in a moment.';

const refused = (e) => e instanceof JiraError && [401, 403, 404].includes(e.status);

/**
 * Admins of the connected project and Jira admins; anyone while no project is
 * connected. If the connected project is gone, only a Jira admin.
 * @returns {Promise<boolean>}
 */
export async function runsTheFloor(config) {
  if (!config?.projectId) return true;
  try {
    const p = await myPermissions({ projectId: config.projectId, permissions: ['ADMINISTER_PROJECTS', 'ADMINISTER'] });
    return Boolean(p.ADMINISTER_PROJECTS || p.ADMINISTER);
  } catch (e) {
    if (!(e instanceof JiraError) || ![400, 404].includes(e.status)) throw unchecked(e);
  }
  try {
    return Boolean((await myPermissions({ permissions: ['ADMINISTER'] })).ADMINISTER);
  } catch (e) {
    if (refused(e)) return false;
    throw unchecked(e);
  }
}

/**
 * People who work the connected project's queue (they can browse it); anyone
 * while no project is connected. As with Jira requests (decide.js), a call
 * with no user in it is not checked.
 * @returns {Promise<boolean>}
 */
export async function worksTheFloor(config) {
  if (!config?.projectId) return true;
  try {
    return Boolean((await myPermissions({ projectId: config.projectId, permissions: ['BROWSE_PROJECTS'] })).BROWSE_PROJECTS);
  } catch (e) {
    if (refused(e)) return false;
    if (e instanceof JiraError) throw unchecked(e);
    console.warn(`Floor permission check skipped: ${e.message}`);
    return true;
  }
}

function unchecked(e) {
  console.warn(`Permission check failed: ${e.message}`);
  return new Error(TRY_AGAIN);
}
