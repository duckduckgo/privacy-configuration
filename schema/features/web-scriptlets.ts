import { Feature, SubFeature } from '../feature';

type ScriptletArg = boolean | string | number | null | object;

type WebScriptletRule = {
    // Name of a scriptlet in the signed bundle.
    scriptlet: string;
    args?: ScriptletArg[];
    // Hostnames the rule applies to, including their subdomains. "*" matches every site.
    domains: string[];
    // Hostnames the rule never applies to, including their subdomains.
    excludeDomains?: string[];
};

type WebScriptletsSettings = {
    // Written by content-blocker-extension CI when it publishes the bundle.
    version?: string;
    scriptlets?: Record<
        string,
        {
            url: string;
            signature: string;
        }
    >;
    rules: WebScriptletRule[];
};

type SubFeatures<VersionType> = {
    // Apple's remote feature flag for the web scriptlets extension.
    featureEnabled?: SubFeature<VersionType>;
};

export type WebScriptletsFeature<VersionType> = Feature<
    WebScriptletsSettings,
    VersionType,
    SubFeatures<VersionType> & Record<string, SubFeature<VersionType>>
>;
