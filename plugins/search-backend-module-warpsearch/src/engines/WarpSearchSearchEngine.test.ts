import { mockServices } from '@backstage/backend-test-utils';
import {
  MissingIndexError,
  TestPipeline,
} from '@backstage/plugin-search-backend-node';
import type { IndexableDocument } from '@backstage/plugin-search-common';
import { FakeWarpSearch } from './fakeWarpSearch.test-util';
import { decodePageCursor, encodePageCursor } from './query';
import { WarpSearchSearchEngine } from './WarpSearchSearchEngine';

const component: IndexableDocument & Record<string, any> = {
  title: 'petstore',
  text: 'The pet store API',
  location: '/catalog/default/component/petstore',
  kind: 'Component',
  componentType: 'service',
  authorization: { resourceRef: 'component:default/petstore' },
};
const other = {
  title: 'payments',
  text: 'Takes payments',
  location: '/catalog/default/component/payments',
  kind: 'API',
};

describe('WarpSearchSearchEngine', () => {
  let fake: FakeWarpSearch;
  let engine: WarpSearchSearchEngine;
  const originalFetch = global.fetch;

  beforeEach(() => {
    fake = new FakeWarpSearch();
    global.fetch = fake.fetch as typeof fetch;
    engine = new WarpSearchSearchEngine({
      apiKey: 'key',
      logger: mockServices.logger.mock({
        child: () => mockServices.logger.mock(),
      }),
    });
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  async function run(
    documents: IndexableDocument[],
    type = 'software-catalog',
  ) {
    const indexer = await engine.getIndexer(type);
    const result = await TestPipeline.fromIndexer(indexer)
      .withDocuments(documents)
      .execute();
    if (result.error) {
      throw result.error;
    }
  }

  describe('indexing', () => {
    it('writes documents with filterable, case-folded fields', async () => {
      await run([component]);

      const [doc] = fake.takeWritten();
      expect(doc).toMatchObject({
        ws_type_s: 'software-catalog',
        title_t: 'petstore',
        text_t: 'The pet store API',
        f_kind_ss: ['component'],
        f_componenttype_ss: ['service'],
        ws_extra_t: 'component\nservice',
      });
      expect(JSON.parse(doc.ws_doc_sc)).toEqual(component);
    });

    it('writes only what changed and deletes what is gone', async () => {
      await run([component, other]);
      expect(fake.takeWritten()).toHaveLength(2);

      await run([component, other]);
      expect(fake.requests.some(r => r.path.endsWith('/refresh'))).toBe(false);
      expect(fake.takeWritten()).toHaveLength(0);

      await run([{ ...component, text: 'changed' }]);
      expect(fake.takeWritten().map(d => d.title_t)).toEqual(['petstore']);
      expect([...fake.docs.values()].map(d => d.title_t)).toEqual(['petstore']);
    });

    it('leaves other types alone', async () => {
      await run([component]);
      await run([other], 'techdocs');

      expect(fake.docs.size).toBe(2);
    });

    it('keeps the index when a run produces nothing', async () => {
      await run([component]);
      await run([]);

      expect(fake.docs.size).toBe(1);
    });

    it('keeps documents apart that share a location', async () => {
      await run([component, { ...component, title: 'again' }]);

      expect(fake.docs.size).toBe(2);
    });

    it('deletes nothing when a write fails', async () => {
      await run([component]);
      fake.failures = [{ path: '/documents', status: 400 }];

      await expect(run([other])).rejects.toThrow('failed with 400');
      expect(fake.docs.size).toBe(1);
    });

    it('splits a request that is too large', async () => {
      await run([component]);
      fake.takeWritten();
      fake.failures = [{ path: '/documents', status: 413 }];

      await run([other, { ...other, location: '/other' }]);

      expect(fake.docs.size).toBe(2);
    });

    it('creates a missing collection', async () => {
      fake.exists = false;

      await run([component]);

      expect(fake.requests.some(r => r.method === 'PUT')).toBe(true);
      expect(fake.docs.size).toBe(1);
    });
  });

  it('creates the collection again after it was deleted', async () => {
    await run([component]);
    fake.exists = false;
    fake.docs.clear();

    await run([component]);

    expect(fake.exists).toBe(true);
    expect(fake.docs.size).toBe(1);
  });

  describe('query', () => {
    it('translates types, filters and paging', async () => {
      await engine.query({
        term: ' pet "store" ',
        types: ['techdocs', 'software-catalog'],
        filters: { kind: 'Component', lifecycle: ['a"b', 'c\\d'], owner: [] },
        pageLimit: 10,
        pageCursor: encodePageCursor(2),
      });

      expect(fake.requests[0].path).toBe('/v1/search/backstage');
      expect(fake.requests[0].body).toMatchObject({
        language: 'text',
        query: { text: 'pet "store"' },
        filters: [
          'ws_type_s:("techdocs" OR "software-catalog")',
          'f_kind_ss:("component")',
          'f_lifecycle_ss:("a\\"b" OR "c\\\\d")',
        ],
        offset: 20,
        limit: 10,
      });
    });

    it('returns the stored documents, highlights and cursors', async () => {
      await engine.query({ term: 'pet' });
      const { pre_tag: preTag, post_tag: postTag } =
        fake.requests[0].body.highlight;
      fake.searchResponse = {
        total: 3,
        hits: [
          {
            id: '1',
            fields: {
              ws_type_s: 'software-catalog',
              ws_doc_sc: JSON.stringify(component),
            },
            highlight: { title_t: [`${preTag}pet${postTag}store`] },
          },
        ],
      };

      const result = await engine.query({ term: 'pet', pageLimit: 1 });

      expect(result).toEqual({
        numberOfResults: 3,
        nextPageCursor: encodePageCursor(1),
        previousPageCursor: undefined,
        results: [
          {
            type: 'software-catalog',
            rank: 1,
            document: component,
            highlight: {
              preTag,
              postTag,
              fields: { title: `${preTag}pet${postTag}store` },
            },
          },
        ],
      });
    });

    it('matches the last word as a prefix first, then with typos', async () => {
      await engine.query({ term: 'Pet Stro' });

      expect(fake.requests.map(r => r.body.query.fuzziness)).toEqual([
        { disable_on_words: ['stro'] },
        undefined,
      ]);
    });

    it('does not search again when the prefix search matched', async () => {
      fake.searchResponse = { total: 3, hits: [] };

      await engine.query({ term: 'pet' });

      expect(fake.requests).toHaveLength(1);
    });

    it('answers no types with no results', async () => {
      await expect(engine.query({ term: 'x', types: [] })).resolves.toEqual({
        results: [],
        numberOfResults: 0,
      });
      expect(fake.requests).toHaveLength(0);
    });

    it('rejects a filter it cannot express', async () => {
      await expect(
        engine.query({ term: 'x', filters: { kind: { a: 1 } } }),
      ).rejects.toThrow("Failed to add filter 'kind'");
    });

    it('reports a missing collection as a missing index', async () => {
      fake.exists = false;

      await expect(engine.query({ term: 'x' })).rejects.toThrow(
        MissingIndexError,
      );
    });

    it('retries while the collection warms up', async () => {
      jest.useFakeTimers();
      fake.failures = [{ path: '/backstage', status: 503 }];
      const result = engine.query({ term: 'x' });
      await jest.advanceTimersByTimeAsync(1000);

      await expect(result).resolves.toMatchObject({ numberOfResults: 0 });
      // Refused, retried, then the typo-tolerant search.
      expect(fake.requests).toHaveLength(3);
      jest.useRealTimers();
    });
  });

  it('ignores a cursor it did not make', () => {
    expect(decodePageCursor('nonsense')).toBe(0);
  });
});
