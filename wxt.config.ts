import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  modules: ['@wxt-dev/module-react', '@wxt-dev/auto-icons'],
  // All icon sizes are generated from this one SVG at build time.
  autoIcons: {
    baseIconPath: 'assets/icon.svg',
    sizes: [128, 96, 48, 32, 16],
  },
  // Visible folder (not ".output") so it's easy to pick in "Load unpacked".
  outDir: 'dist',
  // dist/chrome (and dist/chrome-dev for `bun run dev`), not WXT's default "chrome-mv3".
  outDirTemplate: '{{browser}}{{modeSuffix}}',
  manifest: {
    name: 'KodeKloud Downloader',
    description:
      'Download KodeKloud course videos, subtitles, articles and outlines using your own signed-in session.',
    minimum_chrome_version: '116',
    // activeTab: read the current tab's URL when you click the icon (e.g. a kodekloud.com course page).
    permissions: ['activeTab', 'scripting', 'downloads', 'storage', 'offscreen', 'declarativeNetRequestWithHostAccess'],
    host_permissions: [
      // Run API requests inside your signed-in KodeKloud tab.
      'https://app.kodekloud.com/*',
      // Read the lesson's Vimeo embed (needs KodeKloud's Referer, set by a session rule).
      'https://player.vimeo.com/*',
    ],
    action: {
      default_title: 'KodeKloud Downloader',
    },
  },
});
