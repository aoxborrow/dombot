import { describe, expect, it } from 'vitest';
import {
  cleanSpelling,
  sameSpelling,
  spelledName,
  spellingToKeep,
  typedSpelling,
} from './domain-spelling';

describe('domain spelling', () => {
  it('tidies a typed name and keeps its capitals', () => {
    expect(cleanSpelling('  https://DomBot.ai/ ')).toBe('DomBot.ai');
    expect(cleanSpelling('.DomBot.AI.')).toBe('DomBot.AI');
    expect(cleanSpelling('XN--MNICH-KVA.De')).toBe('münich.De');
  });

  it('keeps a spelling with capitals, and none for the plain name', () => {
    expect(spellingToKeep('dombot.ai', 'DomBot.ai')).toBe('DomBot.ai');
    expect(spellingToKeep('DOMBOT.AI', 'dombot.ai')).toBeNull();
    expect(spellingToKeep('xn--mnich-kva.de', 'Münich.de')).toBe('Münich.de');
  });

  it('refuses a spelling of a different name', () => {
    expect(() => spellingToKeep('dombot.ai', 'DomBots.ai')).toThrow(
      /isn’t dombot\.ai/,
    );
    expect(() => spellingToKeep('dombot.ai', '')).toThrow();
    expect(typedSpelling('dombot.ai', 'Other.ai')).toBeNull();
  });

  it('shows your spelling, or the plain Unicode name', () => {
    const spellings = { 'dombot.ai': 'DomBot.ai' };
    expect(spelledName('DOMBOT.AI', spellings)).toBe('DomBot.ai');
    expect(spelledName('Example.COM', spellings)).toBe('example.com');
    expect(spelledName('xn--mnich-kva.de', spellings)).toBe('münich.de');
  });

  it('counts a market’s plain name, in either form, as the plain spelling', () => {
    expect(sameSpelling('dombot.ai', 'dombot.ai')).toBe(true);
    expect(sameSpelling('xn--mnich-kva.de', 'münich.de')).toBe(true);
    expect(sameSpelling(null, 'dombot.ai')).toBe(true);
    expect(sameSpelling('DomBot.ai', 'dombot.ai')).toBe(false);
    expect(sameSpelling('dombot.ai', 'DomBot.ai')).toBe(false);
    expect(sameSpelling('DomBot.ai', 'DomBot.ai')).toBe(true);
  });
});
