import { Feature, SubFeature } from '../feature';

// Selector lists the C-S-S segmentSkip feature reads; in each list the first visible match wins.
type SettingsType = {
    progressBarSelectors?: string[];
    skipButtonHostSelectors?: string[];
    adShowingSelectors?: string[];
    controlsVisibleSelectors?: string[];
    // Matched against the desktop player element itself; a match means its controls are showing.
    desktopControlsVisibleSelectors?: string[];
};

type SubFeatures<VersionType> = {
    mvpEnabled?: SubFeature<VersionType>;
    softLaunchEnabled?: SubFeature<VersionType>;
};

export type SegmentSkipFeature<VersionType> = Feature<
    SettingsType,
    VersionType,
    SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>
>;
