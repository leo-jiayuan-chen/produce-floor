import { loadDemoStore } from './storage.js';

/** On install the demo store is generated with its history ending now. */
export async function onInstalled() {
  const result = await loadDemoStore(new Date());
  console.log(`Demo store loaded as of ${result.asOf}: ${result.live} live reports`);
}
