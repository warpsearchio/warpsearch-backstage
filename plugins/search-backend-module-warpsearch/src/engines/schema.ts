import { createHash } from 'node:crypto';
import type { JsonObject, JsonValue } from '@backstage/types';
import type { IndexableDocument } from '@backstage/plugin-search-common';

/*
 * How Backstage documents are laid out in the collection. WarpSearch types a
 * field by its name suffix, so no schema has to be set up:
 *   _t / _un  analyzed text (English / case folding only)
 *   _s / _ss  exact keyword, single / multi-valued
 *   _sc       stored, not indexed
 * Every filterable value is a multi-valued keyword, so two document types
 * that give one field different JSON types cannot collide.
 */

export type TextAnalysis = 'english' | 'standard';

export const TYPE_FIELD = 'ws_type_s';
export const HASH_FIELD = 'ws_hash_s';
export const DOCUMENT_FIELD = 'ws_doc_sc';

export interface TextFields {
  title: string;
  text: string;
  extra: string;
}

export function textFields(analysis: TextAnalysis): TextFields {
  const suffix = analysis === 'standard' ? 'un' : 't';
  return {
    title: `title_${suffix}`,
    text: `text_${suffix}`,
    extra: `ws_extra_${suffix}`,
  };
}

/** Longer values are kept in the stored document but are not filterable. */
const MAX_KEYWORD_LENGTH = 1000;

const UNFILTERABLE = new Set(['title', 'text', 'location', 'authorization']);

/** The keyword field of a Backstage document key, as filters name it. */
export function filterField(key: string): string {
  const name = key
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 100);
  return `f_${name || 'x'}_ss`;
}

/** Keyword values are lower-cased, so filters ignore case. */
export function keyword(value: unknown): string {
  return String(value).toLowerCase();
}

function keywords(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values
    .filter(
      v =>
        ['string', 'number', 'boolean'].includes(typeof v) &&
        String(v).length > 0 &&
        String(v).length <= MAX_KEYWORD_LENGTH,
    )
    .map(keyword);
}

/** JSON with object keys sorted, so that equal documents hash equally. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function documentId(type: string, location: string): string {
  return sha256(`${type}\0${location}`).slice(0, 32);
}

export function toWarpSearchDocument(
  type: string,
  id: string,
  document: IndexableDocument,
  analysis: TextAnalysis,
): JsonObject {
  const fields = textFields(analysis);
  const result: Record<string, JsonValue> = {
    id,
    [TYPE_FIELD]: type,
    [DOCUMENT_FIELD]: stableStringify(document),
  };
  if (document.title) {
    result[fields.title] = String(document.title);
  }
  if (document.text) {
    result[fields.text] = String(document.text);
  }

  const extra = new Set<string>();
  for (const [key, value] of Object.entries(document)) {
    if (UNFILTERABLE.has(key)) {
      continue;
    }
    const values = keywords(value);
    if (!values.length) {
      continue;
    }
    const name = filterField(key);
    const merged = [...((result[name] as string[]) ?? []), ...values];
    result[name] = [...new Set(merged)];
    values.forEach(v => extra.add(v));
  }
  if (extra.size) {
    result[fields.extra] = [...extra].join('\n');
  }

  result[HASH_FIELD] = sha256(stableStringify(result));
  return result;
}
