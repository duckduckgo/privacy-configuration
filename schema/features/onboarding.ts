import { Feature, SubFeature } from '../feature';

/**
 * Site address without a scheme. It is both the button label and the address the app opens.
 * @pattern ^[^\s:/]+\.[^\s:/]+(/\S*)?$
 */
type SiteAddress = string;

// Android shows its generic set for a country that is missing any of these.
type SiteSuggestions = {
    sports: SiteAddress;
    news: SiteAddress;
    shopping: SiteAddress;
    /** Opened by the "Surprise me" button, so the address itself is not shown. */
    surpriseMe: SiteAddress;
};

type LocalizedSiteSuggestions = {
    /** Keyed by uppercase ISO 3166-1 alpha-2 country code, matched against the device locale. */
    countries: Record<string, SiteSuggestions>;
};

type SubFeatures<VersionType> = {
    localizedSiteSuggestions?: SubFeature<VersionType, LocalizedSiteSuggestions>;
};

export type OnboardingFeature<VersionType> = Feature<any, VersionType, SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>>;
