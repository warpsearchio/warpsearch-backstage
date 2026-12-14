import type { LoggerService } from '@backstage/backend-plugin-api';
import { BatchSearchEngineIndexer } from '@backstage/plugin-search-backend-node';
import type { IndexableDocument } from '@backstage/plugin-search-common';
import type { JsonObject } from '@backstage/types';
import { WarpSearchClient, WarpSearchError } from '../client/WarpSearchClient';
import {
  documentId,
  HASH_FIELD,
  TextAnalysis,
  toWarpSearchDocument,
  TYPE_FIELD,
} from './schema';

/** Keeps request bodies well below the API's size limit. */
const MAX_BATCH_BYTES = 5 * 1024 * 1024;

/** @public */
export type WarpSearchSearchEngineIndexerOptions = {
  type: string;
  collection: string;
  client: WarpSearchClient;
  textAnalysis: TextAnalysis;
  batchSize: number;
  logger: LoggerService;
  ensureCollection: () => Promise<void>;
};

/**
 * Brings the documents of one type up to date. Only new and changed documents
 * are written; documents the run no longer produced are deleted when it
 * completes. A run that fails, or produces nothing, deletes nothing.
 *
 * @public
 */
export class WarpSearchSearchEngineIndexer extends BatchSearchEngineIndexer {
  private readonly options: WarpSearchSearchEngineIndexerOptions;
  /** Id to content hash of the documents indexed before this run. */
  private indexed = new Map<string, string>();
  private readonly seen = new Set<string>();
  private readonly occurrences = new Map<string, number>();
  private written = 0;

  constructor(options: WarpSearchSearchEngineIndexerOptions) {
    super({ batchSize: options.batchSize });
    this.options = options;
  }

  /** Reads which documents of this type are already indexed. */
  async initialize(): Promise<void> {
    const { client, collection, type, ensureCollection } = this.options;
    await ensureCollection();
    const hits = await client.export(collection, {
      filter: `${TYPE_FIELD}:"${type.replace(/["\\]/g, '\\$&')}"`,
      fields: [HASH_FIELD],
    });
    this.indexed = new Map(
      hits.map(hit => [hit.id, String(hit.fields?.[HASH_FIELD] ?? '')]),
    );
  }

  /** Writes the documents that are new or changed. */
  async index(documents: IndexableDocument[]): Promise<void> {
    const { type, textAnalysis } = this.options;
    const changed: JsonObject[] = [];
    for (const document of documents) {
      const id = this.nextId(document.location);
      const doc = toWarpSearchDocument(type, id, document, textAnalysis);
      this.seen.add(id);
      if (this.indexed.get(id) !== doc[HASH_FIELD]) {
        changed.push(doc);
      }
    }

    let batch: JsonObject[] = [];
    let bytes = 0;
    for (const doc of changed) {
      const size = Buffer.byteLength(JSON.stringify(doc));
      if (batch.length && bytes + size > MAX_BATCH_BYTES) {
        await this.writeBatch(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(doc);
      bytes += size;
    }
    if (batch.length) {
      await this.writeBatch(batch);
    }
  }

  /** Deletes what the run no longer produced, and commits. */
  async finalize(): Promise<void> {
    const { client, collection, type, batchSize, logger } = this.options;
    if (this.seen.size === 0) {
      logger.warn(
        `Index of ${type} was left as it is: the run produced 0 documents`,
      );
      return;
    }

    const stale = [...this.indexed.keys()].filter(id => !this.seen.has(id));
    for (let i = 0; i < stale.length; i += batchSize) {
      await client.deleteDocuments(collection, stale.slice(i, i + batchSize));
    }
    if (this.written || stale.length) {
      await client.refresh(collection);
    }
    logger.info(
      `Indexed ${type}: ${this.seen.size} documents, ${this.written} written, ${stale.length} deleted`,
    );
  }

  /** A location is normally unique; repeats get their own ids. */
  private nextId(location: string): string {
    const count = (this.occurrences.get(location) ?? 0) + 1;
    this.occurrences.set(location, count);
    const id = documentId(this.options.type, location);
    return count === 1 ? id : `${id}-${count}`;
  }

  private async writeBatch(docs: JsonObject[]): Promise<void> {
    const { client, collection } = this.options;
    try {
      const result = await client.indexDocuments(collection, docs);
      if (result.failed) {
        const first = result.errors?.[0];
        throw new Error(
          `WarpSearch rejected ${result.failed} of ${docs.length} documents: ${
            first?.message ?? first?.code ?? 'unknown error'
          }`,
        );
      }
    } catch (error) {
      // Too large for the plan's request limit: send it in halves.
      if (
        error instanceof WarpSearchError &&
        error.status === 413 &&
        docs.length > 1
      ) {
        const half = Math.ceil(docs.length / 2);
        await this.writeBatch(docs.slice(0, half));
        await this.writeBatch(docs.slice(half));
        return;
      }
      throw error;
    }
    this.written += docs.length;
  }
}
