export interface Config {
  search?: {
    /**
     * Options for the WarpSearch search engine.
     */
    warpsearch?: {
      /**
       * API key. Needs the writer role on the collection, or permission to
       * create it.
       * @visibility secret
       */
      apiKey: string;
      /**
       * Collection holding every document type. Default: `backstage`.
       */
      collection?: string;
      /**
       * API address, for self-hosted or bring-your-own-cloud deployments.
       * Default: `https://api.warpsearch.io`.
       */
      baseUrl?: string;
      /**
       * Text analysis of titles and bodies. `english` folds accents and stems
       * English words; `standard` only folds case. Changing it rewrites every
       * document on the next run. Default: `english`.
       */
      textAnalysis?: 'english' | 'standard';
      /**
       * Documents per write request. Default: 100.
       */
      batchSize?: number;
      /**
       * Whether searches tolerate typos. Default: true.
       */
      typoTolerance?: boolean;
    };
  };
}
