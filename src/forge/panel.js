// Where the portal report panel shows. Forge cannot limit a request-create
// panel to one portal in the manifest, so the panel asks: once a service
// project is set up, it shows only on that project's portal.

/**
 * @param {{portalId?: string|number|null, config?: {serviceDeskId?: string|null}}} args
 * `portalId` is the service desk id from the panel's extension context.
 * @returns {boolean}
 */
export function panelShows({ portalId, config }) {
  // Not set up yet, or the service desk id could not be read: show it, so a
  // new site can still try the form.
  if (!config?.serviceDeskId) return true;
  if (portalId === undefined || portalId === null || portalId === '') return true;
  return String(portalId) === String(config.serviceDeskId);
}
