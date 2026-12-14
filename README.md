# WarpSearch for Backstage

[Backstage](https://backstage.io) plugins for [WarpSearch](https://warpsearch.io).

| Package                                                                      | What it does                                   |
| ---------------------------------------------------------------------------- | ---------------------------------------------- |
| [search-backend-module-warpsearch](plugins/search-backend-module-warpsearch) | Search engine for the Backstage search backend |

## Development

Node 22 or 24, with Yarn through Corepack.

```sh
corepack enable
yarn install
yarn tsc
yarn lint
yarn test
yarn build
```

The tests run against an in-memory fake. To run them against WarpSearch as well,
export `WARPSEARCH_API_KEY` (a key that may create and delete collections; set
`WARPSEARCH_URL` for another deployment). The test uses a collection of its own
and deletes it.

To try the module in a running backend with the example catalog:

```sh
WARPSEARCH_API_KEY=... yarn start
curl 'http://127.0.0.1:7007/api/search/query?term=inventroy'
```

Changes to the public API need `yarn build:api-reports`; releases are described
with `yarn changeset`.

## License

[Apache-2.0](LICENSE)
