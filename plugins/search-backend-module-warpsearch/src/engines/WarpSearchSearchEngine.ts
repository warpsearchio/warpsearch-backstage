import { randomUUID } from 'node:crypto';
import type { Writable } from 'node:stream';
import type { LoggerService } from '@backstage/backend-plugin-api';
import type { Config } from '@backstage/config';
import {
  MissingIndexError,
  SearchEngine,
} from '@backstage/plugin-search-backend-node';
import type {
  IndexableDocument,
  IndexableResult,
  IndexableResultSet,
  SearchQuery,
} from '@backstage/plugin-search-common';
import { WarpSearchClient, WarpSearchError } from '../client/WarpSearchClient';
import {
  defaultTranslator,
  encodePageCursor,
  WarpSearchQueryTranslator,
} from './query';
import { DOCUMENT_FIELD, TextAnalysis, textFields, TYPE_FIELD } from './schema';
import { WarpSearchSearchEngineIndexer } from './WarpSearchSearchEngineIndexer';

const DEFAULT_BASE_URL = 'https://api.warpsearch.io';
const DEFAULT_COLLECTION = 'backstage';
const DEFAULT_BATCH_SIZE = 100;
const VERSION: string = require('../../package.json').version;

/**
 * Options for {@link WarpSearchSearchEngine}.
 *
 * @public
 */
export type WarpSearchSearchEngineOptions = {
  apiKey: string;
  logger: LoggerService;
  baseUrl?: string;
  collection?: string;
  textAnalysis?: 'english' | 'standard';
  batchSize?: number;
  typoTolerance?: boolean;
};

/**
 * A Backstage search engine backed by one WarpSearch collection.
 *
 * @public
 */
export class WarpSearchSearchEngine implements SearchEngine {
  private readonly client: WarpSearchClient;
  private readonly logger: LoggerService;
  private readonly collection: string;
  private readonly textAnalysis: TextAnalysis;
  private readonly batchSize: number;
  private readonly typoTolerance: boolean;
  private readonly highlightPreTag: string;
  private readonly highlightPostTag: string;
  private translator: WarpSearchQueryTranslator = defaultTranslator;

  /** Reads the `search.warpsearch` configuration. */
  static fromConfig(options: {
    config: Config;
    logger: LoggerService;
  }): WarpSearchSearchEngine {
    const config = options.config.getConfig('search.warpsearch');
    const textAnalysis = config.getOptionalString('textAnalysis') ?? 'english';
    if (textAnalysis !== 'english' && textAnalysis !== 'standard') {
      throw new Error(
        `search.warpsearch.textAnalysis must be 'english' or 'standard', got '${textAnalysis}'`,
      );
    }
    return new WarpSearchSearchEngine({
      logger: options.logger,
      apiKey: config.getString('apiKey'),
      baseUrl: config.getOptionalString('baseUrl'),
      collection: config.getOptionalString('collection'),
      textAnalysis,
      batchSize: config.getOptionalNumber('batchSize'),
      typoTolerance: config.getOptionalBoolean('typoTolerance'),
    });
  }

  constructor(options: WarpSearchSearchEngineOptions) {
    this.logger = options.logger;
    this.collection = options.collection ?? DEFAULT_COLLECTION;
    this.textAnalysis = options.textAnalysis ?? 'english';
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    if (!Number.isInteger(this.batchSize) || this.batchSize < 1) {
      throw new Error('search.warpsearch.batchSize must be a positive integer');
    }
    this.typoTolerance = options.typoTolerance ?? true;
    this.client = new WarpSearchClient({
      baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
      apiKey: options.apiKey,
      userAgent: `WarpSearch.Backstage/${VERSION}`,
    });
    const tag = randomUUID();
    this.highlightPreTag = `<${tag}>`;
    this.highlightPostTag = `</${tag}>`;
  }

  /** Replaces how Backstage queries become search requests. */
  setTranslator(translator: WarpSearchQueryTranslator): void {
    this.translator = translator;
  }

  /** An indexer for one run over the documents of `type`. */
  async getIndexer(type: string): Promise<Writable> {
    const logger = this.logger.child({ documentType: type });
    const indexer = new WarpSearchSearchEngineIndexer({
      type,
      collection: this.collection,
      client: this.client,
      textAnalysis: this.textAnalysis,
      batchSize: this.batchSize,
      logger,
      ensureCollection: () => this.ensureCollection(),
    });
    indexer.on('error', error => {
      logger.error(`Failed to index documents for type ${type}`, error);
    });
    return indexer;
  }

  /** Searches every document type, or those the query names. */
  async query(query: SearchQuery): Promise<IndexableResultSet> {
    // An empty list of types means there is nothing to search.
    if (query.types && query.types.length === 0) {
      return { results: [], numberOfResults: 0 };
    }

    const { request, fallback, page, pageSize } = this.translator(query, {
      textAnalysis: this.textAnalysis,
      typoTolerance: this.typoTolerance,
      highlightPreTag: this.highlightPreTag,
      highlightPostTag: this.highlightPostTag,
    });

    let response;
    try {
      response = await this.client.search(this.collection, request);
      if (fallback && !(response.total ?? response.hits.length)) {
        response = await this.client.search(this.collection, fallback);
      }
    } catch (error) {
      if (error instanceof WarpSearchError && error.status === 404) {
        throw new MissingIndexError(
          `Missing collection ${this.collection}. This means there are no documents to search through.`,
          error,
        );
      }
      throw error;
    }

    const total = response.total ?? response.hits.length;
    const fields = textFields(this.textAnalysis);
    const names: Record<string, string> = {
      [fields.title]: 'title',
      [fields.text]: 'text',
    };

    const results = response.hits.map((hit, index): IndexableResult => {
      const result: IndexableResult = {
        type: String(hit.fields?.[TYPE_FIELD]),
        document: JSON.parse(
          String(hit.fields?.[DOCUMENT_FIELD]),
        ) as IndexableDocument,
        rank: page * pageSize + index + 1,
      };
      const highlighted = Object.entries(hit.highlight ?? {}).filter(
        ([field, fragments]) => names[field] && fragments.length,
      );
      if (highlighted.length) {
        result.highlight = {
          preTag: this.highlightPreTag,
          postTag: this.highlightPostTag,
          fields: Object.fromEntries(
            highlighted.map(([field, fragments]) => [
              names[field],
              fragments.join(' ... '),
            ]),
          ),
        };
      }
      return result;
    });

    return {
      results,
      numberOfResults: total,
      nextPageCursor:
        total > (page + 1) * pageSize ? encodePageCursor(page + 1) : undefined,
      previousPageCursor: page > 0 ? encodePageCursor(page - 1) : undefined,
    };
  }

  /**
   * Creates the collection when it does not exist and the key may. Checked on
   * every run, so a deleted collection is filled again.
   */
  private async ensureCollection(): Promise<void> {
    if (await this.client.hasCollection(this.collection)) {
      return;
    }
    try {
      await this.client.createCollection(this.collection, 'Backstage search');
      this.logger.info(`Created WarpSearch collection ${this.collection}`);
    } catch (error) {
      // Another replica created it first.
      if (await this.client.hasCollection(this.collection)) {
        return;
      }
      throw new Error(
        `WarpSearch collection '${
          this.collection
        }' does not exist or this API key has no role on it, and it could not be created: ${
          (error as Error).message
        }. Create it in the console and give the key the writer role.`,
      );
    }
  }
}
