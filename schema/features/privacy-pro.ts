import { Cohort, Feature, SubFeature } from '../feature';

type PaywallEntryPoint = {
    path: string;
};

type PerfPaywall = {
    entryPoints?: {
        vpn?: PaywallEntryPoint;
        duckai?: PaywallEntryPoint;
        pir?: PaywallEntryPoint;
    };
};

// The apps only read these names; any other cohort would silently enrol nobody.
interface PerfPaywallCohorts extends Cohort {
    name: 'control' | 'treatment';
}

interface PerfPaywallSubFeature<VersionType> extends SubFeature<VersionType, PerfPaywall> {
    cohorts?: PerfPaywallCohorts[];
}

/**
 * Lowercase hostname with at least two labels, each at most 63 characters. No scheme, path, port, wildcard or IP address.
 * @pattern ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$
 */
type AllowedDomain = string;

type SubscriptionWebViewAllowedDomains = {
    /**
     * Hosts the subscription web views may navigate to, added to the app's built-in list. Each entry also allows all
     * of its subdomains, so never list a shared hosting domain such as github.io or pages.dev. Clients use at most 20.
     * @maxItems 20
     * @uniqueItems true
     */
    additionalAllowedDomains: AllowedDomain[];
};

/**
 * Days are counted from the day the app first sees the payment problem, both ends inclusive. The app also rejects a
 * schedule where toDay is below fromDay or two entries overlap, which this schema cannot express.
 */
type FailedPaymentMessageScheduleEntry = {
    /**
     * @asType integer
     * @minimum 1
     */
    fromDay: number;
    /** @asType integer */
    toDay: number;
    /**
     * @asType integer
     * @minimum 1
     */
    minIntervalHours: number;
};

type FailedPaymentMessage = {
    /** False limits the message to the grace period. Missing counts as true. */
    includeAccountHold?: boolean;
    /**
     * Length of the grace period set in the Play Console. When the app first sees the payment problem in account hold, it
     * counts that day as the day after the grace period.
     * @asType integer
     * @minimum 0
     */
    gracePeriodDays: number;
    /** @minItems 1 */
    schedule: FailedPaymentMessageScheduleEntry[];
};

// Add more privacy-pro subfeatures here
type SubFeatures<VersionType> = {
    performanceOptimizedPaywalls?: PerfPaywallSubFeature<VersionType>;
    subscriptionWebViewAllowedDomains?: SubFeature<VersionType, SubscriptionWebViewAllowedDomains>;
    failedPaymentMessage?: SubFeature<VersionType, FailedPaymentMessage>;
};

export type PrivacyProFeature<VersionType> = Feature<any, VersionType, SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>>;
