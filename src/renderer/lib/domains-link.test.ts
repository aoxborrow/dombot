import { describe, expect, it } from 'vitest';
import {
  domainsLink,
  marketStatesForView,
  parseDomainsLink,
} from './domains-link';

describe('domainsLink', () => {
  it('is plain / with no filters', () => {
    expect(domainsLink({})).toBe('/');
    expect(domainsLink({ markets: [] })).toBe('/');
  });

  it('round-trips the view and the Markets and Pricing filters', () => {
    const link = domainsLink({
      view: 'listings',
      markets: ['afternic'],
      states: ['none'],
      comparisons: ['below'],
      asking: ['forSale'],
    });
    const params = new URLSearchParams(link.split('?')[1]);
    expect(parseDomainsLink(params)).toEqual({
      view: 'listings',
      markets: ['afternic'],
      states: ['none'],
      comparisons: ['below'],
      asking: ['forSale'],
    });
  });

  it('drops values it does not know', () => {
    const params = new URLSearchParams(
      'view=bogus&states=active,bogus&prices=lower',
    );
    expect(parseDomainsLink(params)).not.toHaveProperty('view');
    expect(parseDomainsLink(params)).toMatchObject({
      states: ['active'],
      comparisons: [],
    });
  });
});

describe('marketStatesForView', () => {
  it('opens Listings on Active, from Owned or Archive', () => {
    expect(marketStatesForView('owned', 'listings', [])).toEqual(['active']);
    expect(marketStatesForView('owned', 'listings', ['none'])).toEqual([
      'active',
    ]);
    expect(marketStatesForView('archive', 'listings', ['pending'])).toEqual([
      'active',
    ]);
  });

  it('clears the Status leaving Listings, so Owned is every name', () => {
    expect(marketStatesForView('listings', 'owned', ['active'])).toEqual([]);
    expect(marketStatesForView('listings', 'archive', ['none'])).toEqual([]);
  });

  it('keeps a Status picked elsewhere', () => {
    expect(marketStatesForView('owned', 'archive', ['pending'])).toEqual([
      'pending',
    ]);
    expect(marketStatesForView('listings', 'listings', ['none'])).toEqual([
      'none',
    ]);
  });
});
