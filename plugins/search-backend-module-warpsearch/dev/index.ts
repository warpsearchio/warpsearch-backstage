/*
 * A small backend with a catalog and search, for trying the module:
 *   WARPSEARCH_API_KEY=... yarn start
 */
import { createBackend } from '@backstage/backend-defaults';

const backend = createBackend();

backend.add(import('@backstage/plugin-catalog-backend'));
backend.add(import('@backstage/plugin-search-backend'));
backend.add(import('@backstage/plugin-search-backend-module-catalog'));
backend.add(import('../src'));

backend.start();
