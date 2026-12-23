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

// Add more privacy-pro subfeatures here
type SubFeatures<VersionType> = {
    performanceOptimizedPaywalls?: PerfPaywallSubFeature<VersionType>;
    subscriptionWebViewAllowedDomains?: SubFeature<VersionType, SubscriptionWebViewAllowedDomains>;
};

export type PrivacyProFeature<VersionType> = Feature<any, VersionType, SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>>;
