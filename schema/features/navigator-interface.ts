import { CSSInjectFeatureSettings, Feature, FeatureState } from '../feature';

type NavigatorInterfaceSettings = CSSInjectFeatureSettings<{
    additionalCheck?: FeatureState;
    privilegedDomains?: { domain: string }[];
}>;

export type NavigatorInterfaceFeature<VersionType> = Feature<NavigatorInterfaceSettings, VersionType>;
