/*
 * Runs against a real WarpSearch when WARPSEARCH_API_KEY is set (and
 * WARPSEARCH_URL for another deployment). The key needs to create and delete
 * a collection; the test makes its own and removes it.
 */
import { randomUUID } from 'node:crypto';
import { mockServices } from '@backstage/backend-test-utils';
import { TestPipeline } from '@backstage/plugin-search-backend-node';
import type { IndexableDocument } from '@backstage/plugin-search-common';
import { WarpSearchSearchEngine } from './WarpSearchSearchEngine';

const apiKey = process.env.WARPSEARCH_API_KEY;
const baseUrl = process.env.WARPSEARCH_URL ?? 'https://api.warpsearch.io';
const collection = `backstage_itest_${randomUUID().slice(0, 8)}`;

const documents = [
  {
    title: 'petstore-api',
    text: 'The Pet Store service handles orders and inventory.',
    location: '/catalog/default/component/petstore',
    kind: 'Component',
    lifecycle: 'production',
    owner: 'group:default/shop',
  },
  {
    title: 'Payments',
    text: `Takes card payments and issues refunds. ${'Filler words. '.repeat(
      200,
    )}`,
    location: '/catalog/default/api/payments',
    kind: 'API',
    lifecycle: 'experimental',
    owner: 'group:default/money',
  },
];

(apiKey ? describe : describe.skip)('WarpSearch (live)', () => {
  const engine = new WarpSearchSearchEngine({
    apiKey: apiKey!,
    baseUrl,
    collection,
    logger: mockServices.logger.mock({
      child: () => mockServices.logger.mock(),
    }),
  });

  async function run(type: string, docs: IndexableDocument[]) {
    const indexer = await engine.getIndexer(type);
    const result = await TestPipeline.fromIndexer(indexer)
      .withDocuments(docs)
      .execute();
    if (result.error) {
      throw result.error;
    }
  }

  const titles = async (query: Parameters<typeof engine.query>[0]) =>
    (await engine.query(query)).results.map(r => r.document.title);

  beforeAll(async () => {
    await run('software-catalog', documents);
    await run('techdocs', [
      {
        title: 'Runbook',
        text: 'How to restart the pet store.',
        location: '/docs/default/component/petstore/runbook',
        kind: 'component',
      } as IndexableDocument,
    ]);
  }, 120_000);

  afterAll(async () => {
    await fetch(`${baseUrl}/v1/collections/${collection}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${apiKey}` },
    });
  }, 60_000);

  it('tolerates typos and matches the word being typed', async () => {
    expect(await titles({ term: 'inventroy' })).toEqual(['petstore-api']);
    expect(await titles({ term: 'refu' })).toEqual(['Payments']);
    expect(await titles({ term: 'paym' })).toEqual(['Payments']);
    expect(await titles({ term: 'inventroy ord' })).toEqual(['petstore-api']);
  });

  it('searches every type at once, or the ones asked for', async () => {
    expect((await titles({ term: 'pet store' })).sort()).toEqual([
      'Runbook',
      'petstore-api',
    ]);
    expect(await titles({ term: 'pet store', types: ['techdocs'] })).toEqual([
      'Runbook',
    ]);
  });

  it('filters regardless of case, and by fields a type lacks', async () => {
    expect(
      (await titles({ term: '', filters: { kind: 'Component' } })).sort(),
    ).toEqual(['Runbook', 'petstore-api']);
    expect(
      await titles({
        term: '',
        filters: { lifecycle: ['experimental', 'deprecated'] },
      }),
    ).toEqual(['Payments']);
    expect(
      await titles({ term: '', filters: { owner: 'group:default/shop' } }),
    ).toEqual(['petstore-api']);
    expect(await titles({ term: '', filters: { nothing: 'x' } })).toEqual([]);
  });

  it('accepts any input as a search term', async () => {
    for (const term of ['"', 'a AND (', 'foo:bar', '-', '*', '\\']) {
      await expect(engine.query({ term })).resolves.toBeDefined();
    }
  });

  it('highlights titles and snippets', async () => {
    const { results } = await engine.query({ term: 'refunds' });
    const { highlight } = results[0];
    expect(highlight?.fields.text).toContain(
      `${highlight?.preTag}refunds${highlight?.postTag}`,
    );
    expect(highlight!.fields.text.length).toBeLessThan(600);
  });

  it('pages', async () => {
    const first = await engine.query({ term: '', pageLimit: 2 });
    const second = await engine.query({
      term: '',
      pageLimit: 2,
      pageCursor: first.nextPageCursor,
    });
    expect(first.numberOfResults).toBe(3);
    expect(second.results).toHaveLength(1);
    expect(second.results[0].rank).toBe(3);
  });

  it('applies changes and deletions on the next run', async () => {
    await run('software-catalog', [
      { ...documents[0], text: 'Now it sells hamsters.' },
    ]);

    expect(await titles({ term: 'hamsters' })).toEqual(['petstore-api']);
    expect(await titles({ term: 'refunds' })).toEqual([]);
    expect(await titles({ term: 'restart' })).toEqual(['Runbook']);
  }, 60_000);
});
