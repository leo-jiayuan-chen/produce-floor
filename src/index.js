// Forge entry point. Handlers live in src/forge; the domain layer in
// src/domain stays free of @forge imports so it can be tested on plain Node.
export {
  checkReportAction, handoverAction, markdownAction, recordDecisionAction, reportIssueAction, shrinkAction, zoneAction,
} from './forge/actions.js';
export { onInstalled } from './forge/lifecycle.js';
export { onIssueEvent } from './forge/trigger.js';
export { floorHandler, portalHandler } from './forge/resolvers.js';
export { privacyReport } from './forge/privacy.js';
