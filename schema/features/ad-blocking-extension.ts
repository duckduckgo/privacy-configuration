import { Feature, SubFeature } from '../feature';

type AdblockingExtensionSettings = {
    version: string;
    enabledByDefault: boolean;
    scriptlets: Record<
        string,
        {
            url: string;
            signature: string;
        }
    >;
};

type SubFeatures<VersionType> = {
    adBlockingUXImprovements?: SubFeature<VersionType>;
    enableContingencyMode?: SubFeature<VersionType>;
    enabledByDefault?: SubFeature<VersionType>;
    featureEnabled?: SubFeature<VersionType>;
    featureEnabledByDefault?: SubFeature<VersionType>;
    showAdBlockingOmnibarAnimation?: SubFeature<VersionType>;
    videoSites?: SubFeature<
        VersionType,
        {
            domains: string[];
        }
    >;
};

export type AdBlockingExtensionConfig<VersionType> = Feature<AdblockingExtensionSettings, VersionType, SubFeatures<VersionType>>;
