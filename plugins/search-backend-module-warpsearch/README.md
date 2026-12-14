# @warpsearch/backstage-plugin-search-backend-module-warpsearch

A [Backstage search engine](https://backstage.io/docs/features/search/search-engines)
backed by [WarpSearch](https://warpsearch.io): typo-tolerant, search-as-you-type
results with highlighting, with no search cluster to run.

It replaces the Lunr, Postgres or Elasticsearch engine. Collators, decorators and
the search UI stay as they are.

## Install

```sh
yarn --cwd packages/backend add @warpsearch/backstage-plugin-search-backend-module-warpsearch
```

```ts title="packages/backend/src/index.ts"
backend.add(import('@backstage/plugin-search-backend'));
backend.add(
  import('@warpsearch/backstage-plugin-search-backend-module-warpsearch'),
);
```

Remove any other search engine module (`...-module-pg`,
`...-module-elasticsearch`): Backstage uses one engine.

## Configure

```yaml
search:
  warpsearch:
    apiKey: ${WARPSEARCH_API_KEY}
    # collection: backstage
    # baseUrl: https://api.warpsearch.io
    # textAnalysis: english     # or "standard": case folding only
    # typoTolerance: true
    # batchSize: 100
```

Without `search.warpsearch` the module logs a warning and does nothing.

### API key

Create a collection (default name `backstage`) in the
[console](https://warpsearch.io/console/) and give the module a key with the
**writer** role on it. A key that may create collections can skip the first step:
the module creates the collection on its first indexing run.

## How it works

- **One collection** holds every document type, so one search covers all of them
  and ranks them together.
- **Indexing** writes only new and changed documents and deletes the ones a run no
  longer produces. A run that fails or produces no documents deletes nothing. An
  unchanged catalog writes nothing.
- **Filters** ignore case (`kind: component` matches `Component`). Every other
  string, number and boolean property of a document can be filtered on, and is
  searched as well.
- **Documents** are stored whole and returned to the UI as your collators built
  them, including `authorization`, so Backstage permissions apply as usual.

## Limitations

- A word that is still being typed matches as a prefix or, when nothing does,
  with typo tolerance, but not both at once (`paymnet` is found, `paymn` is not).

- Updates are applied to the live collection. While a run is writing, searches can
  see a mix of old and new documents, and there are no earlier versions to roll
  back to.
- A collator type that is removed from your instance leaves its documents behind.
  Delete the collection to start over; the next runs fill it again.
- Each run lists the ids already indexed, so a collection indexed every few
  minutes stays loaded.

## Customizing queries

Another module can replace the translation of Backstage queries into
[WarpSearch requests](https://warpsearch.io/docs) through
`warpsearchTranslatorExtensionPoint`.
