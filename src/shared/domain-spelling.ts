// The capitalization you give a name, like DomBot.ai for dombot.ai
// (docs/storage-model.md, "Capitalization"). Names are still stored, compared
// and looked up by `toAscii`; a spelling only changes how a name is shown, in
// DomBot and on markets that show buyers a capitalized name. Only you set it:
// a registrar or market's own capitals never replace it.

import punycode from 'punycode/punycode.js';
import { toAscii, toUnicode } from './domain-name';

/** The longest spelling kept: a domain name is at most 253 characters. */
const MAX_SPELLING = 253;

/**
 * A typed name tidied the way `normalizeDomain` tidies one, keeping its
 * capitals: trimmed, with no protocol, trailing slash or outer dots, and an
 * ASCII (`xn--`) label shown in Unicode.
 */
export function cleanSpelling(input: string | null | undefined): string {
  if (!input) return '';
  return String(input)
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/\/+$/, '')
    .replace(/^\.+|\.+$/g, '')
    .trim()
    .split('.')
    .map((label) => {
      if (!/^xn--/i.test(label)) return label;
      try {
        return punycode.toUnicode(label.toLowerCase());
      } catch {
        return label;
      }
    })
    .join('.');
}

/** True when the spelling has capitals that its plain form doesn't. */
export function hasCapitals(spelling: string): boolean {
  return spelling !== spelling.toLowerCase();
}

/**
 * The spelling to keep for `name` from what was typed: null when it's just
 * the plain lowercase name (nothing to keep). Throws when it spells a
 * different name: only the capitals can change.
 */
export function spellingToKeep(name: string, typed: string): string | null {
  const key = toAscii(name);
  const spelling = cleanSpelling(typed);
  if (!spelling || toAscii(spelling) !== key) {
    throw new Error(
      `${spelling || 'That'} isn’t ${toUnicode(key)}. Change only which letters are capitals.`,
    );
  }
  if (spelling.length > MAX_SPELLING) throw new Error('That name is too long.');
  return hasCapitals(spelling) ? spelling : null;
}

/**
 * A typed name's spelling, when it has capitals worth keeping and spells
 * `name`; otherwise null. For a name that arrives with the spelling you
 * typed (an import): never throws.
 */
export function typedSpelling(name: string, typed: string): string | null {
  try {
    return spellingToKeep(name, typed);
  } catch {
    return null;
  }
}

/** How a name is shown: your spelling, or its plain Unicode form. */
export function spelledName(
  name: string,
  spellings: Readonly<Record<string, string>>,
): string {
  const key = toAscii(name);
  return spellings[key] ?? toUnicode(key);
}

/**
 * Whether a market already shows a name the way DomBot would send it. A
 * market's plain name (no capitals, in either ASCII or Unicode form) counts
 * as the plain spelling.
 */
export function sameSpelling(
  shown: string | null | undefined,
  wanted: string,
): boolean {
  const have = cleanSpelling(shown ?? '');
  if (!hasCapitals(wanted)) return !hasCapitals(have);
  return have === wanted;
}
