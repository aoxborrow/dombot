import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryDocStore } from '../storage/doc-store';
import {
  configureStore,
  flushWrites,
  hydrateStores,
} from '../storage/namespace';
import { exportBundle, importBundle } from '../storage/bundle';
import {
  cleanDomainSpelling,
  deleteDomainSpellings,
  getDomainSpellings,
  setDomainSpellings,
} from './domain-spellings';

beforeEach(async () => {
  await flushWrites().catch(() => {});
  configureStore(new MemoryDocStore());
  await hydrateStores();
});

describe('domain spellings', () => {
  it('saves, changes and clears a name’s capitalization', () => {
    expect(
      setDomainSpellings([{ domainName: 'DOMBOT.AI', spelling: 'DomBot.ai' }]),
    ).toEqual(['dombot.ai']);
    expect(getDomainSpellings()).toEqual({ 'dombot.ai': 'DomBot.ai' });
    // The same again changes nothing.
    expect(
      setDomainSpellings([{ domainName: 'dombot.ai', spelling: 'DomBot.ai' }]),
    ).toEqual([]);
    // The plain name clears it, as null does.
    expect(
      setDomainSpellings([{ domainName: 'dombot.ai', spelling: 'dombot.ai' }]),
    ).toEqual(['dombot.ai']);
    expect(getDomainSpellings()).toEqual({});
  });

  it('saves nothing when one spells a different name', () => {
    expect(() =>
      setDomainSpellings([
        { domainName: 'a.com', spelling: 'A.com' },
        { domainName: 'b.com', spelling: 'C.com' },
      ]),
    ).toThrow(/^b\.com: /);
    expect(getDomainSpellings()).toEqual({});
  });

  it('forgets a deleted name', () => {
    setDomainSpellings([{ domainName: 'a.com', spelling: 'A.com' }]);
    deleteDomainSpellings(['A.COM']);
    expect(getDomainSpellings()).toEqual({});
  });

  it('travels in a backup, checked on the way in', async () => {
    setDomainSpellings([{ domainName: 'dombot.ai', spelling: 'DomBot.ai' }]);
    const text = exportBundle({ version: 'test', platform: 'test' });
    configureStore(new MemoryDocStore());
    await hydrateStores();
    await importBundle(text);
    expect(getDomainSpellings()).toEqual({ 'dombot.ai': 'DomBot.ai' });
    expect(
      cleanDomainSpelling('dombot.ai', { spelling: 'Other.ai', updatedAt: 1 }),
    ).toBeNull();
    expect(
      cleanDomainSpelling('dombot.ai', { spelling: 'dombot.ai', updatedAt: 1 }),
    ).toBeNull();
    expect(
      cleanDomainSpelling('DomBot.ai', { spelling: 'DomBot.ai', updatedAt: 1 }),
    ).toBeNull();
  });
});
