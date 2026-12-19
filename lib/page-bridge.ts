/**
 * Talks to KodeKloud's LMS API from *inside* an app.kodekloud.com tab.
 *
 * The KodeKloud web app keeps its Firebase session in the page and exposes an
 * auth facade at `window.__KK_AUTH__`. Running the request in the page (MAIN
 * world) means it's exactly the request the app itself would make: same
 * origin, same headers, token refresh handled by the app. The ID token never
 * leaves the page.
 */

export type PageFetchFailure = 'no-app' | 'signed-out' | 'network' | 'http';

export interface PageFetchResult {
  ok: boolean;
  status: number;
  body?: string;
  reason?: PageFetchFailure;
  message?: string;
}

/**
 * Injected with chrome.scripting.executeScript({ world: 'MAIN' }).
 * It is serialized with Function#toString, so it MUST be self-contained:
 * no imports, no references to module-level values.
 */
export async function pageApiGet(apiOrigin: string, path: string): Promise<PageFetchResult> {
  type Headers = Record<string, string>;
  interface Facade {
    getAuthHeaders(opts?: { forceRefresh?: boolean }): Promise<Headers>;
    getAuthSnapshot?(): { isReady: boolean; user: unknown };
  }
  interface KKAuth {
    facade?: Facade;
    ready?: Promise<Facade>;
  }

  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const kk = (window as unknown as { __KK_AUTH__?: KKAuth }).__KK_AUTH__;
  if (!kk) return { ok: false, status: 0, reason: 'no-app' };

  let facade = kk.facade;
  if (!facade && kk.ready) {
    facade = await Promise.race([kk.ready, sleep(10_000).then(() => undefined)]);
  }
  if (!facade || typeof facade.getAuthHeaders !== 'function') {
    return { ok: false, status: 0, reason: 'no-app' };
  }
  for (let i = 0; i < 50 && facade.getAuthSnapshot && !facade.getAuthSnapshot().isReady; i++) {
    await sleep(200);
  }

  const request = async (forceRefresh: boolean) => {
    const headers = await facade.getAuthHeaders(forceRefresh ? { forceRefresh: true } : undefined);
    if (!headers || !headers.Authorization) return null;
    return fetch(apiOrigin + path, { headers });
  };

  try {
    let res = await request(false);
    if (res && res.status === 401) res = await request(true);
    if (!res) return { ok: false, status: 401, reason: 'signed-out' };
    const body = await res.text();
    return res.ok
      ? { ok: true, status: res.status, body }
      : { ok: false, status: res.status, body: body.slice(0, 500), reason: 'http' };
  } catch (err) {
    return { ok: false, status: 0, reason: 'network', message: String(err) };
  }
}
