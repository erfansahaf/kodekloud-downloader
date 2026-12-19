import { browser } from 'wxt/browser';
import { KODEKLOUD_REFERER } from './vimeo';

const RULE_ID = 1;

/**
 * KodeKloud's Vimeo embeds only load for KodeKloud's site. This session rule
 * gives the extension's *own* requests to player.vimeo.com (no tab, initiated
 * by this extension) the Referer a KodeKloud page would send. It never touches
 * requests made by web pages.
 */
export async function ensureRefererRule(): Promise<void> {
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [RULE_ID],
    addRules: [
      {
        id: RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Referer', operation: 'set', value: KODEKLOUD_REFERER }],
        },
        condition: {
          requestDomains: ['player.vimeo.com'],
          initiatorDomains: [browser.runtime.id],
          tabIds: [browser.tabs.TAB_ID_NONE],
          resourceTypes: ['xmlhttprequest'],
        },
      },
    ],
  });
}
