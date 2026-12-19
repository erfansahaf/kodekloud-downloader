import { describe, expect, it } from 'vitest';
import { baseName, formatDuration, formatTotalDuration, padWidth, sanitizeSegment } from '../lib/filenames';

describe('sanitizeSegment', () => {
  it('replaces characters chrome.downloads rejects', () => {
    expect(sanitizeSegment('Docker: Run / Stop? <now> "a|b" *c* ~d')).toBe("Docker - Run - Stop now 'a-b' c d");
    expect(sanitizeSegment('C:\\Windows')).toBe('C - -Windows');
  });
  it('strips leading dots and trailing dots/spaces', () => {
    expect(sanitizeSegment('..hidden. ')).toBe('hidden');
    expect(sanitizeSegment('../../etc')).toBe('etc');
  });
  it('collapses whitespace and control characters', () => {
    expect(sanitizeSegment('a\n\tb   c')).toBe('a b c');
  });
  it('truncates long names', () => {
    expect(sanitizeSegment('x'.repeat(200), 20)).toHaveLength(20);
  });
  it('never returns empty or reserved names', () => {
    expect(sanitizeSegment('   ')).toBe('untitled');
    expect(sanitizeSegment('CON')).toBe('_CON');
  });
});

describe('durations', () => {
  it('formats lesson length', () => {
    expect(formatDuration(105)).toBe('1:45');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatDuration(null)).toBe('');
  });
  it('formats course length', () => {
    expect(formatTotalDuration(45 * 60)).toBe('45 min');
    expect(formatTotalDuration(2 * 3600)).toBe('2 h');
    expect(formatTotalDuration(9600)).toBe('2 h 40 min');
  });
});

it('pads numbers so they sort', () => {
  expect(padWidth(9)).toBe(2);
  expect(padWidth(120)).toBe(3);
});

describe('characters chrome.downloads rejects or rewrites', () => {
  it('drops invisible format characters instead of failing the download', () => {
    expect(sanitizeSegment('Intro\u00ADduction')).toBe('Introduction'); // soft hyphen
    expect(sanitizeSegment('Docker\u200BBasics')).toBe('DockerBasics'); // zero-width space
    expect(sanitizeSegment('\u200FRTL\u200E mark')).toBe('RTL mark'); // bidi marks
    expect(sanitizeSegment('Dev 👩\u200D💻 setup')).toBe('Dev 👩💻 setup'); // ZWJ
    expect(sanitizeSegment('next\u0085line')).toBe('next line'); // C1 control
    expect(sanitizeSegment('bad\uFFFEchar')).toBe('badchar'); // noncharacter
  });

  it('replaces % like Chrome does, so links match the saved file', () => {
    expect(sanitizeSegment('Achieving 99.9% uptime')).toBe('Achieving 99.9_ uptime');
  });

  it('never cuts an emoji in half when truncating', () => {
    const out = sanitizeSegment(`${'x'.repeat(79)}🚀 rocket`, 80);
    expect(out).toBe(`${'x'.repeat(79)}🚀`);
    expect(() => encodeURIComponent(out)).not.toThrow();
  });

  it('repairs lone surrogates in titles', () => {
    expect(() => encodeURIComponent(sanitizeSegment('broken \uD83D title'))).not.toThrow();
  });
});

it('rounds course length without "60 min"', () => {
  expect(formatTotalDuration(7190)).toBe('2 h');
  expect(formatTotalDuration(3570)).toBe('1 h');
});

it('takes the last path component from either separator', () => {
  expect(baseName('C:\\Users\\me\\Downloads\\KodeKloud\\a (1).mp4')).toBe('a (1).mp4');
  expect(baseName('/Users/me/Downloads/KodeKloud/b.mp4')).toBe('b.mp4');
});
