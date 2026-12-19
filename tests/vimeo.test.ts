import { describe, expect, it } from 'vitest';
import {
  type DashPlaylist,
  type DashRepresentation,
  dashPlaylistUrl,
  embedUrl,
  extractPlayerConfig,
  parseVimeoUrl,
  pickAudio,
  pickTextTrack,
  pickVideo,
  streamPlan,
} from '../lib/vimeo';

describe('parseVimeoUrl', () => {
  it.each([
    ['https://vimeo.com/426666642', { id: '426666642' }],
    ['https://vimeo.com/426666642/abc123def0', { id: '426666642', hash: 'abc123def0' }],
    ['https://player.vimeo.com/video/123?h=ffee11', { id: '123', hash: 'ffee11' }],
    ['https://vimeo.com/channels/staffpicks/987654', { id: '987654' }],
    ['987654', { id: '987654' }],
  ])('%s', (input, ref) => {
    expect(parseVimeoUrl(input)).toEqual(ref);
  });

  it('rejects non-Vimeo URLs', () => {
    expect(parseVimeoUrl('https://youtube.com/watch?v=1')).toBeNull();
    expect(parseVimeoUrl('https://vimeo.com/about')).toBeNull();
    expect(parseVimeoUrl('')).toBeNull();
  });

  it('builds embed URLs', () => {
    expect(embedUrl({ id: '1' })).toBe('https://player.vimeo.com/video/1');
    expect(embedUrl({ id: '1', hash: 'ab' })).toBe('https://player.vimeo.com/video/1?h=ab');
  });
});

describe('extractPlayerConfig', () => {
  it('reads the JSON even with braces and escaped quotes inside strings', () => {
    const html = `<html><script>var x = 1; window.playerConfig = {"video":{"title":"A {tricky} \\"title\\" }","duration":94},"request":{"files":{}}};
      var other = {"not":"this"};</script></html>`;
    const cfg = extractPlayerConfig(html);
    expect(cfg.video?.title).toBe('A {tricky} "title" }');
    expect(cfg.video?.duration).toBe(94);
  });

  it('explains Vimeo refusals', () => {
    expect(() => extractPlayerConfig('<html><head><title>Sorry</title></head></html>')).toThrow(/refused/);
    expect(() => extractPlayerConfig('<html></html>')).toThrow(/player configuration/);
  });
});

it('prefers the default CDN and the H.264 playlist', () => {
  expect(
    dashPlaylistUrl({
      request: {
        files: {
          dash: {
            default_cdn: 'b',
            cdns: { a: { url: 'https://a/playlist.json' }, b: { url: 'https://b/x.json', avc_url: 'https://b/avc.json' } },
          },
        },
      },
    }),
  ).toBe('https://b/avc.json');
  expect(() => dashPlaylistUrl({ request: { files: {} } })).toThrow(/no downloadable/);
});

const rep = (over: Partial<DashRepresentation>): DashRepresentation => ({ id: 'x', segments: [], ...over });

describe('stream selection', () => {
  const videos = [
    rep({ id: '240', height: 240, bitrate: 170 }),
    rep({ id: '1080', height: 1080, bitrate: 1402 }),
    rep({ id: '720', height: 720, bitrate: 787 }),
    rep({ id: '2160', height: 2160, bitrate: 3678 }),
  ];
  it.each([
    [1080, '1080'],
    [720, '720'],
    [1440, '1080'],
    ['best', '2160'],
    [360, '240'],
  ] as const)('quality %s picks %s', (q, id) => {
    expect(pickVideo(videos, q).id).toBe(id);
  });

  it('falls back to the smallest stream when nothing fits', () => {
    expect(pickVideo([rep({ id: '720', height: 720 })], 360).id).toBe('720');
  });

  it('prefers AAC audio over Opus', () => {
    const audio = [rep({ id: 'opus', codecs: 'opus', bitrate: 300 }), rep({ id: 'aac', codecs: 'mp4a.40.2', bitrate: 195 })];
    expect(pickAudio(audio)?.id).toBe('aac');
    expect(pickAudio([])).toBeNull();
  });
});

it('resolves segment URLs relative to the playlist like Vimeo does', () => {
  const playlistUrl = 'https://vod-adaptive-ak.vimeocdn.com/exp=1~acl=%2Fabc%2F~hmac=00/abc/v2/playlist/av/primary/prot/cXNyPTE/playlist.json?omit=av1';
  const playlist: DashPlaylist = {
    base_url: '../../../../../range/prot/',
    video: [],
    audio: [],
  };
  const r = rep({
    base_url: '',
    init_segment: btoa('INIT'),
    segments: [
      { start: 0, end: 6, url: 'cmFuZ2U9MQ/avf/x.mp4?range=1-2', size: 100 },
      { start: 6, end: 12, url: 'cmFuZ2U9Mg/avf/x.mp4?range=3-4', size: 50 },
    ],
  });
  const plan = streamPlan(playlistUrl, playlist, r);
  expect(new TextDecoder().decode(plan.init as Uint8Array)).toBe('INIT');
  expect(plan.bytes).toBe(150);
  expect(plan.segments[0]).toBe(
    'https://vod-adaptive-ak.vimeocdn.com/exp=1~acl=%2Fabc%2F~hmac=00/abc/v2/range/prot/cmFuZ2U9MQ/avf/x.mp4?range=1-2',
  );
});

it('picks English captions and makes the URL absolute', () => {
  const cfg = {
    request: {
      text_tracks: [
        { lang: 'fr', url: '/texttrack/1.vtt' },
        { lang: 'en-x-autogen', kind: 'captions', label: 'English (auto-generated)', url: '/texttrack/2.vtt' },
        { lang: 'en-US', kind: 'captions', label: 'English', url: 'https://captions.vimeo.com/3.vtt?sig=1' },
      ],
    },
  };
  expect(pickTextTrack(cfg)?.url).toBe('https://captions.vimeo.com/3.vtt?sig=1');
  expect(pickTextTrack(cfg, 'fr')?.url).toBe('https://player.vimeo.com/texttrack/1.vtt');
  expect(pickTextTrack(cfg, 'de')).toBeNull();
});
