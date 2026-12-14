/**
 * A module for the search backend that implements search using WarpSearch.
 *
 * @packageDocumentation
 */

export { default, warpsearchTranslatorExtensionPoint } from './module';
export type { WarpSearchQueryTranslatorExtensionPoint } from './module';
export { WarpSearchSearchEngine } from './engines/WarpSearchSearchEngine';
export type { WarpSearchSearchEngineOptions } from './engines/WarpSearchSearchEngine';
export type {
  WarpSearchConcreteQuery,
  WarpSearchQueryTranslator,
  WarpSearchQueryTranslatorOptions,
} from './engines/query';
