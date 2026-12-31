import { CSSInjectFeatureSettings, Feature, SubFeature } from '../feature';

// Ordered selector lists for the C-S-S segmentSkip feature.
type SettingsType = CSSInjectFeatureSettings<{
    progressBarSelectors?: string[];
    skipButtonHostSelectors?: string[];
    adShowingSelectors?: string[];
    controlsVisibleSelectors?: string[];
    // Matched against buttons in the visible controls layer's parent, including hidden accessibility buttons.
    controlsToggleSelectors?: string[];
    // Matched against the desktop player element itself; a match means its controls are showing.
    desktopControlsVisibleSelectors?: string[];
}>;

type SubFeatures<VersionType> = {
    softLaunchEnabled?: SubFeature<VersionType>;
    enabledByDefault?: SubFeature<VersionType>;
};

export type SegmentSkipFeature<VersionType> = Feature<
    SettingsType,
    VersionType,
    SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>
>;
