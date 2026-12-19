/**
 * Vimeo player config + DASH playlist handling.
 *
 * KodeKloud lessons are Vimeo videos whose embeds only load for KodeKloud's
 * site (player.vimeo.com checks the Referer). The embed page carries
 * `window.playerConfig`, which links to a DASH playlist (`playlist.json`)
 * with separate H.264 video and AAC/Opus audio streams split into fMP4
 * segments, plus signed caption (.vtt) URLs. There are no progressive MP4s.
 *
 * Everything here is environment-agnostic (no extension APIs) so it can be
 * unit-tested and exercised outside the browser.
 */

import type { QualityPreference } from './types';

export const VIMEO_PLAYER_ORIGIN = 'https://player.vimeo.com';
/** Referer the KodeKloud embeds are whitelisted for. */
export const KODEKLOUD_REFERER = 'https://app.kodekloud.com/';

export interface VimeoRef {
  id: string;
  /** Privacy hash for unlisted videos (vimeo.com/<id>/<hash> or ?h=<hash>). */
  hash?: string;
}

export interface TextTrack {
  lang: string;
  label?: string;
  kind?: string;
  url: string;
}

interface DashCdn {
  url?: string;
  avc_url?: string;
}

export interface PlayerConfig {
  video?: { id?: number; title?: string; duration?: number; width?: number; height?: number };
  request?: {
    files?: {
      dash?: { default_cdn?: string; cdns?: Record<string, DashCdn> };
      hls?: { default_cdn?: string; cdns?: Record<string, { url?: string }> };
      progressive?: { url: string; quality?: string; width?: number; height?: number }[];
    };
    text_tracks?: TextTrack[];
  };
}

export interface DashSegment {
  start: number;
  end: number;
  url: string;
  size?: number;
}

export interface DashRepresentation {
  id: string;
  base_url?: string;
  mime_type?: string;
  codecs?: string;
  bitrate?: number;
  width?: number;
  height?: number;
  /** Base64 init segment. */
  init_segment?: string;
  init_segment_url?: string;
  segments: DashSegment[];
}

export interface DashPlaylist {
  clip_id?: string;
  base_url?: string;
  video: DashRepresentation[];
  audio: DashRepresentation[];
}

/** "Best" or a maximum height such as 1080. */
export type VideoQuality = QualityPreference;

export function parseVimeoUrl(input: string | null | undefined): VimeoRef | null {
  if (!input) return null;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return /^\d+$/.test(input.trim()) ? { id: input.trim() } : null;
  }
  if (!/(^|\.)vimeo\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  const idIndex = parts.findIndex((p) => /^\d+$/.test(p));
  if (idIndex === -1) return null;
  const id = parts[idIndex]!;
  const next = parts[idIndex + 1];
  const hash = url.searchParams.get('h') ?? (next && /^[0-9a-f]{6,}$/i.test(next) ? next : undefined);
  return hash ? { id, hash } : { id };
}

export function embedUrl(ref: VimeoRef): string {
  return `${VIMEO_PLAYER_ORIGIN}/video/${ref.id}${ref.hash ? `?h=${encodeURIComponent(ref.hash)}` : ''}`;
}

/** Pulls the JSON object assigned to `window.playerConfig` out of the embed page HTML. */
export function extractPlayerConfig(html: string): PlayerConfig {
  const marker = html.indexOf('window.playerConfig');
  if (marker === -1) {
    if (/<title>\s*Sorry/i.test(html) || /privacy settings/i.test(html)) {
      throw new Error('Vimeo refused to load this video (domain-restricted or private).');
    }
    throw new Error('Could not find the player configuration on the Vimeo page.');
  }
  const start = html.indexOf('{', marker);
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(html.slice(start, i + 1)) as PlayerConfig;
  }
  throw new Error('The Vimeo player configuration was truncated.');
}

/** URL of the DASH playlist.json, preferring the H.264 ("avc") variant. */
export function dashPlaylistUrl(config: PlayerConfig): string {
  const dash = config.request?.files?.dash;
  const cdns = dash?.cdns ?? {};
  const ordered = [dash?.default_cdn, ...Object.keys(cdns)].filter((k): k is string => !!k && !!cdns[k]);
  for (const key of ordered) {
    const cdn = cdns[key]!;
    const url = cdn.avc_url ?? cdn.url;
    if (url) return url;
  }
  throw new Error('This Vimeo video has no downloadable (DASH) stream.');
}

export function pickVideo(reps: DashRepresentation[], quality: VideoQuality): DashRepresentation {
  const video = reps.filter((r) => (r.height ?? 0) > 0);
  if (video.length === 0) throw new Error('The playlist has no video streams.');
  const sorted = [...video].sort((a, b) => (a.height! - b.height!) || ((a.bitrate ?? 0) - (b.bitrate ?? 0)));
  if (quality === 'best') return sorted[sorted.length - 1]!;
  const fitting = sorted.filter((r) => r.height! <= quality);
  return fitting.length > 0 ? fitting[fitting.length - 1]! : sorted[0]!;
}

/** Prefers AAC (plays everywhere in MP4), then the highest bitrate. */
export function pickAudio(reps: DashRepresentation[]): DashRepresentation | null {
  if (reps.length === 0) return null;
  const score = (r: DashRepresentation) => (r.codecs?.startsWith('mp4a') ? 1e9 : 0) + (r.bitrate ?? 0);
  return [...reps].sort((a, b) => score(b) - score(a))[0]!;
}

export interface StreamPlan {
  /** Init segment bytes, or a URL to fetch them from. */
  init: Uint8Array | string;
  segments: string[];
  /** Sum of the segment sizes the playlist reports (0 if unknown). */
  bytes: number;
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function streamPlan(playlistUrl: string, playlist: DashPlaylist, rep: DashRepresentation): StreamPlan {
  const base = new URL(rep.base_url ?? '', new URL(playlist.base_url ?? '', playlistUrl));
  let init: Uint8Array | string;
  if (rep.init_segment) init = decodeBase64(rep.init_segment);
  else if (rep.init_segment_url) init = new URL(rep.init_segment_url, base).href;
  else throw new Error('The stream has no init segment.');
  return {
    init,
    segments: rep.segments.map((s) => new URL(s.url, base).href),
    bytes: rep.segments.reduce((n, s) => n + (s.size ?? 0), 0),
  };
}

/** The caption track for `lang` ("en" matches "en-US"), preferring real captions over auto-generated ones. */
export function pickTextTrack(config: PlayerConfig, lang = 'en'): TextTrack | null {
  const tracks = (config.request?.text_tracks ?? []).filter(
    (t) => t.lang === lang || t.lang.toLowerCase().startsWith(`${lang.toLowerCase()}-`),
  );
  if (tracks.length === 0) return null;
  const track = tracks.find((t) => !/auto/i.test(t.kind ?? '') && !/auto/i.test(t.label ?? '')) ?? tracks[0]!;
  return { ...track, url: new URL(track.url, VIMEO_PLAYER_ORIGIN).href };
}
