import type { JsonObject, JsonValue } from '@backstage/types';
import type { SearchQuery } from '@backstage/plugin-search-common';
import {
  DOCUMENT_FIELD,
  filterField,
  keyword,
  TextAnalysis,
  textFields,
  TYPE_FIELD,
} from './schema';

/**
 * A search request the WarpSearch engine understands.
 *
 * @public
 */
export type WarpSearchConcreteQuery = {
  /** Body of the search request: `POST /v1/search/{collection}`. */
  request: JsonObject;
  /** Sent instead when `request` matches nothing. */
  fallback?: JsonObject;
  pageSize: number;
  page: number;
};

/**
 * Options passed to the query translator.
 *
 * @public
 */
export type WarpSearchQueryTranslatorOptions = {
  textAnalysis: 'english' | 'standard';
  typoTolerance: boolean;
  highlightPreTag: string;
  highlightPostTag: string;
};

/**
 * Translates a Backstage query into a WarpSearch request.
 *
 * @public
 */
export type WarpSearchQueryTranslator = (
  query: SearchQuery,
  options: WarpSearchQueryTranslatorOptions,
) => WarpSearchConcreteQuery;

const DEFAULT_PAGE_SIZE = 25;

export function encodePageCursor(page: number): string {
  return Buffer.from(String(page), 'utf-8').toString('base64');
}

export function decodePageCursor(cursor?: string): number {
  if (!cursor) {
    return 0;
  }
  const page = Number(Buffer.from(cursor, 'base64').toString('utf-8'));
  return Number.isInteger(page) && page >= 0 ? page : 0;
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function anyOf(field: string, values: string[]): string {
  return `${field}:(${values.map(quote).join(' OR ')})`;
}

function toFilter(key: string, value: JsonValue): string | undefined {
  const values = Array.isArray(value) ? value : [value];
  if (!values.every(v => ['string', 'number', 'boolean'].includes(typeof v))) {
    throw new Error(
      `Failed to add filter '${key}' to query. Unrecognized filter type`,
    );
  }
  return values.length
    ? anyOf(filterField(key), values.map(keyword))
    : undefined;
}

/** The word still being typed, as the engine would normalize it. */
function lastWord(term: string): string | undefined {
  return term
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.pop();
}

export const defaultTranslator: WarpSearchQueryTranslator = (
  query,
  options,
) => {
  const { term, filters = {}, types, pageCursor } = query;
  const fields = textFields(options.textAnalysis as TextAnalysis);
  const pageSize = query.pageLimit || DEFAULT_PAGE_SIZE;
  const page = decodePageCursor(pageCursor);

  const clauses: string[] = [];
  if (types?.length) {
    clauses.push(anyOf(TYPE_FIELD, types));
  }
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    const clause = toFilter(key, value);
    if (clause) {
      clauses.push(clause);
    }
  }

  const text = term.trim();
  const search = (matching: JsonObject): JsonObject => ({
    language: 'text',
    query: {
      text,
      fields: [`${fields.title}^4`, fields.text, fields.extra],
      typo_tolerance: options.typoTolerance,
      advanced_syntax: true,
      ...matching,
    },
    filters: clauses,
    fields: [TYPE_FIELD, DOCUMENT_FIELD],
    highlight: {
      fields: {
        // The whole title, and one snippet of the body.
        [fields.title]: { fragments: 0 },
        [fields.text]: { fragments: 1, fragment_size: 300 },
      },
      encoder: 'none',
      pre_tag: options.highlightPreTag,
      post_tag: options.highlightPostTag,
    },
    offset: page * pageSize,
    limit: pageSize,
    track_total: true,
  });

  // Fall back to partial matches rather than answer nothing.
  const lenient = search({ remove_words_if_no_results: 'all_optional' });
  const word = lastWord(text);
  if (!options.typoTolerance || !word) {
    return { pageSize, page, request: lenient };
  }
  // The engine cannot yet match a prefix and tolerate typos in one word, so
  // the word being typed is first matched as a plain prefix, and with typo
  // tolerance only when that finds nothing.
  return {
    pageSize,
    page,
    request: search({ fuzziness: { disable_on_words: [word] } }),
    fallback: lenient,
  };
};
