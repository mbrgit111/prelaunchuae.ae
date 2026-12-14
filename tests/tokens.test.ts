import { describe, expect, it } from 'vitest';
import { buildTokenContext, fillDeep, fillTokens } from '../src/lib/content/tokens';
import type { Project } from '../src/data/types';

const project = (slug: string, status: Project['status'], priceFrom: number | null, communityName = 'Dubai South'): Project => ({ slug, status, priceFrom, communityName } as Project);
const ctx = buildTokenContext(
  [project('a', 'available', 498000), project('b', 'new-launch', 1_250_000), project('c', 'sold-out', 300_000), project('d', 'available', null, 'Majan')],
  [{ slug: 'azizi', projectSlugs: ['a', 'c'] }, { slug: 'empty-dev', projectSlugs: [] }],
  2027,
);

describe('fillTokens', () => {
  it('fills the site-wide numbers', () => {
    expect(fillTokens('{{projects}} projects, {{selling}} selling, {{developers}} developers, {{areas}} areas, {{year}}', ctx)).toBe('4 projects, 3 selling, 2 developers, 2 areas, 2027');
  });
  it('fills area, developer and project numbers, prices as AED with separators', () => {
    expect(fillTokens('{{area:dubai-south.projects}} / {{area:dubai-south.priceFrom}}', ctx)).toBe('3 / AED 498,000');
    expect(fillTokens('{{developer:azizi.projects}} / {{developer:azizi.priceFrom}}', ctx)).toBe('2 / AED 498,000');
    expect(fillTokens('{{project:b.priceFrom}}', ctx)).toBe('AED 1,250,000');
  });
  it('prints an empty string for anything unknown or without a value', () => {
    expect(fillTokens('[{{nothing}}][{{area:nowhere.projects}}][{{project:c.priceFrom}}][{{project:d.priceFrom}}][{{developer:empty-dev.priceFrom}}][{{area:majan.colour}}]', ctx)).toBe('[][][][][][]');
  });
  it('leaves text without tokens alone', () => {
    expect(fillTokens('Plain {text} with {single} braces', ctx)).toBe('Plain {text} with {single} braces');
  });
  it('fills a whole content object without changing the original', () => {
    const original = { h1: '{{projects}} homes', sections: [{ blocks: ['From {{project:a.priceFrom}}', { type: 'ul', items: ['{{year}}'] }], count: 3, flag: true, none: null }] };
    const filled = fillDeep(original, ctx);
    expect(filled).toEqual({ h1: '4 homes', sections: [{ blocks: ['From AED 498,000', { type: 'ul', items: ['2027'] }], count: 3, flag: true, none: null }] });
    expect(original.h1).toBe('{{projects}} homes');
  });
});
