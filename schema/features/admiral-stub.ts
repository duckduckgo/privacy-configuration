import { CSSInjectFeatureSettings, Feature, FeatureState } from '../feature';

type AdmiralStubSettings = CSSInjectFeatureSettings<{
    additionalCheck?: FeatureState;
}>;

export type AdmiralStubFeature<VersionType> = Feature<AdmiralStubSettings, VersionType>;
