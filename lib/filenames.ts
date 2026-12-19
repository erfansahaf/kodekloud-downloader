const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/** Unicode noncharacters: U+FDD0–U+FDEF and the last two code points of every plane. */
const isNonCharacter = (cp: number) => (cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xfffe) === 0xfffe;

/**
 * Turns arbitrary text into a single safe path segment for chrome.downloads.
 *
 * Chrome rejects a filename component that contains control (Cc) or format
 * (Cf) characters, reserved characters, a leading dot, or a reserved Windows
 * name, and it silently turns "%" into "_". Normalizing all of that here means
 * the name we link from the index is the name Chrome actually writes.
 */
export function sanitizeSegment(name: string, maxLength = 80): string {
  let s = name
    .toWellFormed() // lone surrogates → U+FFFD
    .normalize('NFC')
    .replace(/\p{Cc}/gu, ' ') // tabs, newlines, other controls
    .replace(/\p{Cf}/gu, '') // zero-width chars, soft hyphen, bidi marks, ZWJ
    .replace(/\s*:\s*/g, ' - ')
    .replace(/[/\\|]/g, '-')
    .replace(/"/g, "'")
    .replace(/%/g, '_')
    .replace(/[<>?*~]/g, '');
  s = Array.from(s)
    .filter((ch) => !isNonCharacter(ch.codePointAt(0)!))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+/, '')
    .replace(/[.\s]+$/, '');

  // Truncate by code points so an emoji is never cut in half.
  const chars = Array.from(s);
  if (chars.length > maxLength) s = chars.slice(0, maxLength).join('').replace(/[.\s-]+$/, '');
  if (!s) s = 'untitled';
  if (WINDOWS_RESERVED.has(s.toLowerCase())) s = `_${s}`;
  return s;
}

export function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** Width needed so that numbers sort correctly (01..09 vs 001..120). */
export function padWidth(count: number): number {
  return Math.max(2, String(count).length);
}

export function joinPath(...segments: string[]): string {
  return segments.join('/');
}

/** Last component of a path, with either separator (chrome.downloads reports native paths). */
export function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || seconds < 0) return '';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatTotalDuration(seconds: number): string {
  const totalMinutes = Math.round(seconds / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}
