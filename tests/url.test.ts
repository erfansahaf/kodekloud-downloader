import { describe, expect, it } from 'vitest';
import { isAppUrl, lessonPageUrl, parseCourseSlug } from '../lib/url';

describe('parseCourseSlug', () => {
  it.each([
    ['https://app.kodekloud.com/learn/course/docker-training/overview', 'docker-training'],
    ['https://app.kodekloud.com/learn/course/docker-training', 'docker-training'],
    ['https://app.kodekloud.com/learn/course/docker-training/module/m1/lesson/l1', 'docker-training'],
    ['https://learn.kodekloud.com/user/courses/cka-certification/module/x/lesson/y', 'cka-certification'],
    ['https://kodekloud.com/courses/rust', 'rust'],
    ['  docker-training  ', 'docker-training'],
  ])('%s -> %s', (input, slug) => {
    expect(parseCourseSlug(input)).toBe(slug);
  });

  it.each([
    [''],
    [undefined],
    ['https://app.kodekloud.com/learn'],
    ['https://example.com/learn/course/docker'],
    ['https://app.kodekloud.com/learn/course/'],
    ['not a url at all'],
  ])('rejects %s', (input) => {
    expect(parseCourseSlug(input)).toBeNull();
  });
});

describe('isAppUrl', () => {
  it('matches only the app origin', () => {
    expect(isAppUrl('https://app.kodekloud.com/learn/course/x')).toBe(true);
    expect(isAppUrl('https://learn.kodekloud.com/user/courses/x')).toBe(false);
    expect(isAppUrl('https://app.kodekloud.com.evil.test/')).toBe(false);
    expect(isAppUrl(undefined)).toBe(false);
  });
});

it('builds lesson page URLs', () => {
  expect(lessonPageUrl('s', 'm', 'l')).toBe('https://app.kodekloud.com/learn/course/s/module/m/lesson/l');
});
