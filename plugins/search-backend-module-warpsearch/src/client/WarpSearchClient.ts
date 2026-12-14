import type { JsonObject } from '@backstage/types';

/** An error answered by the WarpSearch API. */
export class WarpSearchError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly requestId?: string;

  constructor(options: {
    message: string;
    status: number;
    code?: string;
    requestId?: string;
  }) {
    super(options.message);
    this.name = 'WarpSearchError';
    this.status = options.status;
    this.code = options.code;
    this.requestId = options.requestId;
  }
}

export interface SearchHit {
  id: string;
  fields?: Record<string, unknown>;
  highlight?: Record<string, string[]>;
}

export interface SearchResponse {
  total?: number;
  hits: SearchHit[];
}

export interface IndexResponse {
  failed?: number;
  errors?: Array<{ id?: string; code?: string; message?: string }>;
}

export interface WarpSearchClientOptions {
  baseUrl: string;
  apiKey: string;
  userAgent: string;
  fetch?: typeof fetch;
  /** Delay before retry `attempt` (0-based); overridable for tests. */
  retryDelayMs?: (attempt: number) => number;
}

const RETRYABLE = new Set([429, 502, 503, 504]);
const MAX_ATTEMPTS = 5;
const REQUEST_TIMEOUT_MS = 30_000;
const EXPORT_TIMEOUT_MS = 300_000;
const MAX_RETRY_DELAY_MS = 30_000;

function defaultRetryDelay(attempt: number): number {
  return Math.min(500 * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

/**
 * The part of the WarpSearch native API this module uses. Every request it
 * sends is idempotent, so all of them are retried.
 */
export class WarpSearchClient {
  private readonly options: WarpSearchClientOptions;

  constructor(options: WarpSearchClientOptions) {
    this.options = options;
  }

  async hasCollection(collection: string): Promise<boolean> {
    try {
      await this.json('GET', this.path(collection));
      return true;
    } catch (error) {
      if (error instanceof WarpSearchError && error.status === 404) {
        return false;
      }
      throw error;
    }
  }

  async createCollection(
    collection: string,
    description: string,
  ): Promise<void> {
    await this.json('PUT', this.path(collection), { description });
  }

  async indexDocuments(
    collection: string,
    docs: JsonObject[],
  ): Promise<IndexResponse> {
    return this.json('POST', `${this.path(collection)}/documents`, { docs });
  }

  async deleteDocuments(collection: string, ids: string[]): Promise<void> {
    await this.json('POST', `${this.path(collection)}/documents/_delete`, {
      ids,
    });
  }

  /** Commits pending writes, waiting for a commit still running. */
  async refresh(collection: string): Promise<void> {
    for (let attempt = 0; attempt < MAX_ATTEMPTS * 4; attempt++) {
      const response = await this.send(
        'POST',
        `${this.path(collection)}/refresh`,
      );
      await response.arrayBuffer();
      if (response.status !== 202) {
        return;
      }
      await this.sleep(response, attempt);
    }
    throw new Error(`The commit of collection ${collection} did not finish`);
  }

  async search(collection: string, body: JsonObject): Promise<SearchResponse> {
    return this.json(
      'POST',
      `/v1/search/${encodeURIComponent(collection)}`,
      body,
    );
  }

  /** Every document matching `filter` (Lucene syntax), with `fields`. */
  async export(
    collection: string,
    options: { filter: string; fields: string[] },
  ): Promise<SearchHit[]> {
    const query = new URLSearchParams({
      filter: options.filter,
      fields: options.fields.join(','),
    });
    const response = await this.send(
      'GET',
      `${this.path(collection)}/export?${query}`,
      undefined,
      EXPORT_TIMEOUT_MS,
    );
    const hits: SearchHit[] = [];
    for (const line of (await response.text()).split('\n')) {
      if (!line.trim()) {
        continue;
      }
      const item = JSON.parse(line);
      // A failure after the first line arrives as a final error line.
      if (item.error) {
        throw new WarpSearchError({
          message: `Export of ${collection} failed: ${item.error.message}`,
          status: response.status,
          code: item.error.code,
        });
      }
      hits.push(item);
    }
    return hits;
  }

  private path(collection: string): string {
    return `/v1/collections/${encodeURIComponent(collection)}`;
  }

  private async json<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.send(method, path, body);
    return (await response.json()) as T;
  }

  private async send(
    method: string,
    path: string,
    body?: unknown,
    timeoutMs: number = REQUEST_TIMEOUT_MS,
  ): Promise<Response> {
    const fetchImpl = this.options.fetch ?? fetch;
    const url = `${this.options.baseUrl.replace(/\/+$/, '')}${path}`;

    for (let attempt = 0; ; attempt++) {
      const last = attempt >= MAX_ATTEMPTS - 1;
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.options.apiKey}`,
            'User-Agent': this.options.userAgent,
            ...(body === undefined
              ? {}
              : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        if (last) {
          throw error;
        }
        await this.sleep(undefined, attempt);
        continue;
      }

      if (response.ok) {
        return response;
      }
      if (RETRYABLE.has(response.status) && !last) {
        await response.arrayBuffer();
        await this.sleep(response, attempt);
        continue;
      }
      throw await toError(method, path, response);
    }
  }

  private async sleep(
    response: Response | undefined,
    attempt: number,
  ): Promise<void> {
    const retryAfter = Number(response?.headers.get('retry-after'));
    const delay = this.options.retryDelayMs
      ? this.options.retryDelayMs(attempt)
      : Math.min(
          retryAfter > 0 ? retryAfter * 1000 : defaultRetryDelay(attempt),
          MAX_RETRY_DELAY_MS,
        );
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

async function toError(
  method: string,
  path: string,
  response: Response,
): Promise<WarpSearchError> {
  // Errors are RFC 9457 problem details.
  const problem = await response.json().catch(() => ({}));
  const detail = problem.detail ?? problem.title ?? response.statusText;
  return new WarpSearchError({
    message: `WarpSearch ${method} ${path.split('?')[0]} failed with ${
      response.status
    }: ${detail}${
      problem.request_id ? ` (request ${problem.request_id})` : ''
    }`,
    status: response.status,
    code: problem.code,
    requestId: problem.request_id,
  });
}
