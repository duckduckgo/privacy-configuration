import { Feature, CSSInjectFeatureSettings, FeatureState } from '../feature';

/**
 * Threshold bin edges in milliseconds, ascending. These are discovery bins,
 * not performance budgets. Edges are encoded into emitted event-type names
 * (e.g. `detectorPerf_adwalls_over16ms`), which must have matching eventHub
 * telemetry parameter sources — enforced by tests/detector-perf-tests.js.
 */
type DetectorThresholds = {
    singleRunThresholdsMs?: number[];
    totalPerPageThresholdsMs?: number[];
    /**
     * Edges for one synchronous slice of a run. A run that waits is evaluated in several slices, and a
     * run that never waits is one slice, so set these only for groups whose detectors wait.
     */
    sliceThresholdsMs?: number[];
};

type DetectorPerfGroup =
    | 'adwalls'
    | 'captcha'
    | 'commentsDisabled'
    | 'video'
    | 'login'
    | 'other'
    | 'blockPage'
    | 'errorPage'
    | 'geoblocks'
    | 'verification'
    | 'blankPage'
    | 'pageLoad'
    | 'unresponsive';

type DetectorPerfSettings = CSSInjectFeatureSettings<{
    /** Threshold edges applied to every detector group unless overridden. */
    defaults?: DetectorThresholds;
    /** Threshold edges for the combined all-detector total per frame. */
    combinedThresholdsMs?: number[];
    /** Single-run edges at or above this cutoff also emit immediate severe telemetry. */
    singleRunSevereThresholdMs?: number;
    /** Per-group total edges at or above this cutoff also emit immediate severe telemetry. */
    totalPerPageSevereThresholdMs?: number;
    /** Combined total edges at or above this cutoff also emit immediate severe telemetry. */
    combinedSevereThresholdMs?: number;
    /** Threshold edges for the detector work in one dispatch, a call into Web Detection that runs detectors. */
    dispatchThresholdsMs?: number[];
    /** Dispatch edges at or above this cutoff also emit immediate severe telemetry. */
    dispatchSevereThresholdMs?: number;
    /** Slice edges at or above this cutoff also emit immediate severe telemetry, for groups with slice edges. */
    sliceSevereThresholdMs?: number;
    /** Per-group threshold overrides, keyed by Web Detection group. */
    detectorOverrides?: Partial<Record<DetectorPerfGroup, DetectorThresholds>>;
    /**
     * Cap on severe (immediate) emissions per frame. Each (detector, kind) pair
     * still fires at most once; the cap bounds fleet-wide pixel volume if a
     * bad config push makes every detector cross.
     */
    maxSeverePerPage?: number;
    /** The `detectorPerf` data in breakage reports. */
    breakageReport?: {
        /** How many slices `worstDispatch` lists, or `null` to list every slice. C-S-S lists 20 without it. */
        maxDispatchSlices?: number | null;
    };
    /** Generic C-S-S load gate, patched per experiment cohort via conditionalChanges. */
    additionalCheck?: FeatureState;
}>;

export type DetectorPerfFeature<VersionType> = Feature<DetectorPerfSettings, VersionType>;
