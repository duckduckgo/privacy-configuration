import { CSSInjectFeatureSettings, Feature } from '../feature';

type FaviconSettings = CSSInjectFeatureSettings<{
    /**
     * Set to false to report favicons only once, at DOMContentLoaded,
     * instead of again whenever the page changes its <link> elements.
     */
    monitor?: boolean;
}>;

export type FaviconFeature<VersionType> = Feature<Partial<FaviconSettings>, VersionType>;
