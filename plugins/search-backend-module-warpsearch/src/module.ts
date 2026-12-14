import {
  coreServices,
  createBackendModule,
  createExtensionPoint,
} from '@backstage/backend-plugin-api';
import { searchEngineRegistryExtensionPoint } from '@backstage/plugin-search-backend-node/alpha';
import type { WarpSearchQueryTranslator } from './engines/query';
import { WarpSearchSearchEngine } from './engines/WarpSearchSearchEngine';

/**
 * Lets another module replace the query translator.
 *
 * @public
 */
export interface WarpSearchQueryTranslatorExtensionPoint {
  /** Replaces the default translator. Only one module may set it. */
  setTranslator(translator: WarpSearchQueryTranslator): void;
}

/**
 * Extension point for customizing how queries are translated.
 *
 * @public
 */
export const warpsearchTranslatorExtensionPoint =
  createExtensionPoint<WarpSearchQueryTranslatorExtensionPoint>({
    id: 'search.warpsearchEngine.translator',
  });

/**
 * Search backend module for the WarpSearch engine.
 *
 * @public
 */
export default createBackendModule({
  pluginId: 'search',
  moduleId: 'warpsearch-engine',
  register(env) {
    let translator: WarpSearchQueryTranslator | undefined;

    env.registerExtensionPoint(warpsearchTranslatorExtensionPoint, {
      setTranslator(value) {
        if (translator) {
          throw new Error('WarpSearch query translator is already set');
        }
        translator = value;
      },
    });

    env.registerInit({
      deps: {
        searchEngineRegistry: searchEngineRegistryExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
      },
      async init({ searchEngineRegistry, config, logger }) {
        if (!config.has('search.warpsearch')) {
          logger.warn(
            'No search.warpsearch configuration: the WarpSearch search engine is not used',
          );
          return;
        }
        const engine = WarpSearchSearchEngine.fromConfig({ config, logger });
        if (translator) {
          engine.setTranslator(translator);
        }
        searchEngineRegistry.setSearchEngine(engine);
      },
    });
  },
});
