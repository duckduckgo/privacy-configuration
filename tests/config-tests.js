import { expect } from 'chai';
import fs from 'fs';
import path from 'path';
import { createValidator, formatErrors } from './schema-validation.js';
import platforms from './../platforms.js';
import { immutableJSONPatch } from 'immutable-json-patch';
import { getBaseFeatureConfigs, readJsoncFile } from '../util.js';
import { CURRENT_CONFIG_VERSION } from '../constants.js';

const platformOutput = platforms.map((item) => item.replace('browsers/', 'extension-'));

const latestVersion = `v${CURRENT_CONFIG_VERSION}`;
const previousVersion = `v${CURRENT_CONFIG_VERSION - 1}`;

const platformSpecificSchemas = {
    [`${latestVersion}/android-config.json`]: 'AndroidCurrentConfig',
    [`${previousVersion}/android-config.json`]: 'LegacyAndroidConfig',
};

// Test the latest 2 versions of each platform
const latestConfigs = platformOutput.map((plat) => {
    return {
        name: `${latestVersion}/${plat}-config.json`,
        body: JSON.parse(fs.readFileSync(`./generated/${latestVersion}/${plat}-config.json`)),
    };
});

const previousConfigs = platformOutput.map((plat) => {
    return {
        name: `${previousVersion}/${plat}-config.json`,
        body: JSON.parse(fs.readFileSync(`./generated/${previousVersion}/${plat}-config.json`)),
    };
});

describe('Config schema tests', () => {
    const featurePlatformUsage = {};
    for (const otherConfig of latestConfigs) {
        for (const featureName of Object.keys(otherConfig.body.features)) {
            // Skip over counting extension specific platforms
            if (otherConfig.name.match(/extension-[a-z0-9]+-config/)) {
                continue;
            }
            if (!(featureName in otherConfig.body.features)) {
                continue;
            }
            featurePlatformUsage[featureName] = (featurePlatformUsage[featureName] || 0) + 1;
        }
    }

    for (const config of latestConfigs) {
        describe(`${config.name}`, () => {
            // appTrackerProtection should only be on the Android config since it is a large feature
            const shouldContainAppTP = config.name.split('/')[1] === 'android-config.json';
            it('should contain appTrackerProtection or not', () => {
                expect('appTrackerProtection' in config.body.features).to.be.equal(
                    shouldContainAppTP,
                    `appTrackerProtection expected: ${shouldContainAppTP}`,
                );
            });

            it(`should validate against the full config${latestVersion.toUpperCase()} schema`, () => {
                const validate = createValidator(platformSpecificSchemas[config.name] || 'CurrentGenericConfig');
                expect(validate(config.body)).to.be.equal(true, formatErrors(validate.errors));
            });

            it('all features should be named correctly', () => {
                const legacyFeatures = [
                    'androidBrowserConfig',
                    'androidNativeCrash',
                    'androidNewStateKillSwitch',
                    'windowsDownloadLink',
                    'windowsExternalPreviewReleases',
                    'windowsFireWindow',
                    'windowsNewTabPageExperiment',
                    'windowsPermissionUsage',
                    'windowsPrecisionScroll',
                    'windowsSpellChecker',
                    'windowsStartupBoost',
                    'windowsWaitlist',
                    'windowsWebviewFailures',
                    'windowsWebViewPermissionsSavesInProfile',
                    'macOSBrowserConfig',
                    'iOSBrowserConfig',
                ];
                const deviceSpecificCheck = /(android|ios|windows|macos)/i;
                const featureNameRegex = /^[a-zA-Z0-9]+$/;
                for (const featureName of Object.keys(config.body.features)) {
                    expect(featureName).to.match(featureNameRegex);

                    // We can ignore legacy features and their sub-features.
                    if (legacyFeatures.includes(featureName)) {
                        continue;
                    }

                    // Otherwise, features should not have platform specific names so we can use the same config for all platforms.
                    expect(featureName).to.not.match(deviceSpecificCheck);

                    // All subfeatures should also be named correctly if not in a legacy feature
                    const feature = config.body.features[featureName];
                    if (feature.features) {
                        for (const subfeatureName of Object.keys(feature.features)) {
                            expect(subfeatureName).to.match(featureNameRegex);
                            expect(subfeatureName).to.not.match(deviceSpecificCheck);
                        }
                    }
                }
            });

            it('All features should have a corresponding feature file if used in more than one platform', () => {
                // Note: We should not add more to this list, only remove
                const legacyFeatures = [
                    'webViewBlobDownload',
                    'experimentTest',
                    'eme',
                    'clientContentFeatures',
                ];
                expect(featurePlatformUsage).to.be.an('object');
                expect(Object.keys(featurePlatformUsage)).to.have.length.greaterThan(0);

                for (const featureName of Object.keys(config.body.features)) {
                    // Skip over counting extension specific platforms
                    if (config.name.match(/extension-[a-z0-9]+-config/)) {
                        continue;
                    }
                    if (legacyFeatures.includes(featureName)) {
                        continue;
                    }
                    const dasherizedFeatureName = featureName.replace(/([a-z0-9])([A-Z0-9])/g, '$1-$2').toLowerCase();
                    const featureFile = `./features/${dasherizedFeatureName}.json`;
                    const featureFileExists = fs.existsSync(featureFile);
                    // Only check for other platforms if the feature file does not exist
                    expect(!featureFileExists && featurePlatformUsage[featureName] > 1).to.be.equal(
                        false,
                        `Feature file not found: ${featureFile} when it's used in ${config.name} and other platforms`,
                    );
                }
            });

            it('All patchSettings should also be valid', () => {
                const validate = createValidator(platformSpecificSchemas[config.name] || 'CurrentGenericConfig');
                function applyPatchAndValidate(featureName, feature, conditionalChange, config) {
                    for (const change of conditionalChange) {
                        if (!change.patchSettings) {
                            continue;
                        }
                        let featureSettings = feature.settings;
                        featureSettings = immutableJSONPatch(featureSettings, change.patchSettings);
                        // Clone config and check the schema with the patched featureSettings
                        const clonedConfig = JSON.parse(JSON.stringify(config.body));
                        expect(clonedConfig.features[featureName].settings).to.not.be.equal(featureSettings);
                        clonedConfig.features[featureName].settings = featureSettings;
                        expect(validate(clonedConfig)).to.be.equal(true, formatErrors(validate.errors));
                    }
                }

                const legacyFeatures = [
                    'networkProtection',
                ];
                for (const featureName of Object.keys(config.body.features)) {
                    // Ignore a non C-S-S feature that uses "domains"
                    if (legacyFeatures.includes(featureName)) {
                        continue;
                    }
                    const feature = config.body.features[featureName];
                    if (feature?.settings?.conditionalChanges) {
                        applyPatchAndValidate(featureName, feature, feature.settings.conditionalChanges, config);
                    }
                    if (feature?.settings?.domains) {
                        applyPatchAndValidate(featureName, feature, feature.settings.domains, config);
                    }
                }
            });

            it('All experiment cohorts should be named correctly', () => {
                const cohortNameRegex = /^[a-zA-Z0-9]+$/;
                /** @type {Record<string, import('../schema/feature').GenericFeature>} */
                const features = config.body.features;
                for (const featureName of Object.keys(config.body.features)) {
                    for (const subfeatureName of Object.keys(features[featureName].features || {})) {
                        const subFeature = features[featureName].features[subfeatureName];
                        if (subFeature.cohorts) {
                            for (const cohort of subFeature.cohorts) {
                                expect(cohort.name).to.match(cohortNameRegex);
                            }
                        }
                    }
                }
            });
        });
    }

    for (const config of previousConfigs) {
        describe(`${config.name}`, () => {
            // appTrackerProtection should only be on the Android config since it is a large feature
            const shouldContainAppTP = config.name.split('/')[1] === 'android-config.json';
            it('should contain appTrackerProtection or not', () => {
                expect('appTrackerProtection' in config.body.features).to.be.equal(
                    shouldContainAppTP,
                    `appTrackerProtection expected: ${shouldContainAppTP}`,
                );
            });

            it('should validate against the legacy schema', () => {
                const validate = createValidator(platformSpecificSchemas[config.name] || 'LegacyConfig');
                expect(validate(config.body)).to.be.equal(true, formatErrors(validate.errors));
            });
        });
    }
});

describe('Config schema tests', () => {
    it('All subfeatures must be defined in their overrides files if they apply', () => {
        const baseFeatures = getBaseFeatureConfigs();
        for (const platform of platforms) {
            const dirname = import.meta.dirname;
            const overrideConfig = readJsoncFile(path.join(dirname, `/../overrides/${platform}-override.json`));
            // Skip over extension platforms:
            if (platform.startsWith('browsers/')) {
                continue;
            }
            for (const [
                featureName,
                baseFeature,
            ] of Object.entries(baseFeatures)) {
                const overrideFeature = overrideConfig.features[featureName];
                // Skip over if we have no override for this feature
                if (!overrideFeature) continue;
                if (!('features' in overrideFeature)) continue;
                // Skip over if we have no subfeatures
                if (!('features' in baseFeature)) continue;
                for (const [
                    subFeatureName,
                ] of Object.entries(baseFeature.features)) {
                    expect(overrideFeature.features[subFeatureName]).to.be.an(
                        'object',
                        `Missing override for ${platform} ${featureName}.${subFeatureName}`,
                    );
                }
            }
        }
    });
});

/**
 * @param {number | string} a
 * @param {number | string} b
 * @returns {number} negative if a < b, 0 if equal, positive if a > b
 */
function compareVersions(a, b) {
    if (typeof a === 'number' && typeof b === 'number') {
        return a - b;
    }
    const aParts = String(a).split('.').map(Number);
    const bParts = String(b).split('.').map(Number);
    for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
        const diff = (aParts[i] || 0) - (bParts[i] || 0);
        if (diff !== 0) return diff;
    }
    return 0;
}

/**
 * @param {Record<string, any>} features
 * @returns {{ path: string, entry: Record<string, any> }[]} every feature and sub-feature
 */
function featureEntries(features) {
    const entries = [];
    for (const [
        featureName,
        feature,
    ] of Object.entries(features)) {
        entries.push({ path: featureName, entry: feature });
        for (const [
            subFeatureName,
            subFeature,
        ] of Object.entries(feature.features || {})) {
            entries.push({ path: `${featureName}.${subFeatureName}`, entry: subFeature });
        }
    }
    return entries;
}

describe('maxSupportedVersion', () => {
    for (const config of latestConfigs) {
        for (const { path: entryPath, entry } of featureEntries(config.body.features)) {
            if (!('maxSupportedVersion' in entry) || !('minSupportedVersion' in entry)) continue;
            it(`${config.name} ${entryPath} minSupportedVersion should not exceed maxSupportedVersion`, () => {
                expect(compareVersions(entry.minSupportedVersion, entry.maxSupportedVersion)).to.be.at.most(
                    0,
                    `minSupportedVersion ${entry.minSupportedVersion} is above maxSupportedVersion ${entry.maxSupportedVersion}`,
                );
            });
        }
    }

    for (const config of previousConfigs) {
        it(`${config.name} should not contain maxSupportedVersion`, () => {
            for (const { path: entryPath, entry } of featureEntries(config.body.features)) {
                expect(entry, entryPath).to.not.have.property('maxSupportedVersion');
            }
        });
    }

    for (const latest of latestConfigs) {
        const previous = previousConfigs.find((c) => c.name === latest.name.replace(latestVersion, previousVersion));
        it(`${previous?.name} should disable features that set maxSupportedVersion in ${latest.name}`, () => {
            for (const { path: entryPath, entry } of featureEntries(latest.body.features)) {
                if (!('maxSupportedVersion' in entry)) continue;
                const [
                    featureName,
                    subFeatureName,
                ] = entryPath.split('.');
                const feature = previous?.body.features[featureName];
                const previousEntry = subFeatureName ? feature?.features?.[subFeatureName] : feature;
                // End-of-life features are absent from older versions entirely.
                if (!previousEntry) continue;
                expect(previousEntry.state, entryPath).to.equal('disabled');
            }
        });
    }
});

/** @type {Record<string, { format: string, matches: (value: unknown) => boolean }>} */
const appVersionFormats = {
    android: { format: 'a positive integer versionCode', matches: (value) => Number.isInteger(value) && Number(value) > 0 },
    apple: { format: 'major.minor.patch', matches: (value) => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value) },
    windows: {
        format: 'major.minor.patch[.build]',
        matches: (value) => typeof value === 'string' && /^\d+\.\d+\.\d+(\.\d+)?$/.test(value),
    },
    extension: {
        format: 'year.month.day[.patch]',
        matches: (value) => typeof value === 'string' && /^\d{4}\.\d{1,2}\.\d{1,2}(\.\d+)?$/.test(value),
    },
};

const contentScopeScriptsVersionFormat = {
    format: 'major.minor.patch',
    matches: (value) => typeof value === 'string' && /^\d+\.\d+\.\d+$/.test(value),
};

// C-S-S releases before this fail any condition block that uses the C-S-S version keys, so a lower min acts as this
// release and a lower max matches no client.
const FIRST_CONTENT_SCOPE_SCRIPTS_VERSION_GATED_RELEASE = '20.4.0';

// Extensions before this release don't send C-S-S their version, so a condition block that applies to the extension never
// matches on minSupportedVersion or maxSupportedVersion there.
const FIRST_EXTENSION_RELEASE_SENDING_VERSION = '2026.11.5';

// Matches feature and sub-feature entries. The extension checks their version bounds itself, so they're exempt from the
// extension floor.
const FEATURE_ENTRY_PATH = /^features\.[^.]+(\.features\.[^.]+)?$/;

/**
 * @param {string} valuePath
 * @param {unknown} value
 * @param {string} key a min or max version key
 * @param {string} floor the first release where the key takes effect
 * @param {string} release what that release is, e.g., "C-S-S release that reads it"
 * @returns {string}
 */
function belowFirstReleaseFailure(valuePath, value, key, floor, release) {
    const effect = key.startsWith('max') ? 'the block matches no client' : `it acts as ${floor}`;
    return `${valuePath} is ${JSON.stringify(value)}, below ${floor}, the first ${release}; ${effect}`;
}

/**
 * @param {string} name a platform output name or a C-S-S inject name
 * @returns {string | undefined} the key into appVersionFormats
 */
function versionPlatform(name) {
    if (name.startsWith('android')) return 'android';
    if (name.startsWith('apple') || name === 'ios' || name === 'macos') return 'apple';
    if (name === 'windows') return 'windows';
    if (name.startsWith('extension') || name.startsWith('chrome') || name === 'firefox') return 'extension';
    return undefined;
}

/**
 * Lists every version value in a config that isn't in its platform's format, every C-S-S version
 * below the first release that reads it, and every extension condition-block version below the
 * first extension release that sends its version. A condition block with an `injectName` is checked
 * against that platform's format, since base config includes every platform's blocks.
 * @param {unknown} node
 * @param {string} platform the built config's key into appVersionFormats
 * @param {string} nodePath
 * @param {string[]} failures
 */
function collectVersionFormatFailures(node, platform, nodePath, failures) {
    if (Array.isArray(node)) {
        node.forEach((item, i) => collectVersionFormatFailures(item, platform, `${nodePath}[${i}]`, failures));
        return;
    }
    if (typeof node !== 'object' || node === null) return;
    const injectPlatform = typeof node.injectName === 'string' ? versionPlatform(node.injectName) : undefined;
    const appPlatform = injectPlatform ?? platform;
    for (const [
        key,
        value,
    ] of Object.entries(node)) {
        const valuePath = `${nodePath}.${key}`;
        if (key === 'minSupportedVersion' || key === 'maxSupportedVersion') {
            const { format, matches } = appVersionFormats[appPlatform];
            if (!matches(value)) {
                failures.push(`${valuePath} is ${JSON.stringify(value)}, expected ${appPlatform} ${format}`);
            } else if (
                appPlatform === 'extension' &&
                !FEATURE_ENTRY_PATH.test(nodePath) &&
                compareVersions(/** @type {string} */ (value), FIRST_EXTENSION_RELEASE_SENDING_VERSION) < 0
            ) {
                failures.push(
                    belowFirstReleaseFailure(
                        valuePath,
                        value,
                        key,
                        FIRST_EXTENSION_RELEASE_SENDING_VERSION,
                        'extension release that sends C-S-S its version',
                    ),
                );
            }
        } else if (key === 'minContentScopeScriptsVersion' || key === 'maxContentScopeScriptsVersion') {
            const { format, matches } = contentScopeScriptsVersionFormat;
            if (!matches(value)) {
                failures.push(`${valuePath} is ${JSON.stringify(value)}, expected C-S-S ${format}`);
            } else if (compareVersions(/** @type {string} */ (value), FIRST_CONTENT_SCOPE_SCRIPTS_VERSION_GATED_RELEASE) < 0) {
                failures.push(
                    belowFirstReleaseFailure(
                        valuePath,
                        value,
                        key,
                        FIRST_CONTENT_SCOPE_SCRIPTS_VERSION_GATED_RELEASE,
                        'C-S-S release that reads it',
                    ),
                );
            }
        } else {
            collectVersionFormatFailures(value, platform, valuePath, failures);
        }
    }
}

describe('Version values', () => {
    for (const config of [
        ...latestConfigs,
        ...previousConfigs,
    ]) {
        const outputName = path.basename(config.name, '-config.json');
        const platform = versionPlatform(outputName);
        it(`${config.name} versions should be valid for their platform`, () => {
            expect(platform, `no version format for ${outputName}`).to.not.equal(undefined);
            /** @type {string[]} */
            const failures = [];
            collectVersionFormatFailures(config.body.features, /** @type {string} */ (platform), 'features', failures);
            expect(failures, failures.join('\n')).to.have.lengthOf(0);
        });
    }

    /**
     * @param {string} platform
     * @param {Record<string, unknown>} features
     * @returns {string[]}
     */
    function failuresFor(platform, features) {
        /** @type {string[]} */
        const failures = [];
        collectVersionFormatFailures(features, platform, 'features', failures);
        return failures;
    }

    /**
     * @param {Record<string, unknown>} condition
     * @returns {Record<string, unknown>} features with one conditional change on that condition
     */
    function conditional(condition) {
        return {
            feat: {
                state: 'enabled',
                settings: {
                    conditionalChanges: [
                        { condition, patchSettings: [] },
                    ],
                },
            },
        };
    }

    const conditionPath = 'features.feat.settings.conditionalChanges[0].condition';

    it("accepts each platform's version format", () => {
        expect(failuresFor('android', { feat: { minSupportedVersion: 52000000 } })).to.deep.equal([]);
        expect(failuresFor('apple', { feat: { minSupportedVersion: '7.150.0' } })).to.deep.equal([]);
        expect(failuresFor('windows', { feat: { minSupportedVersion: '0.184.0.1' } })).to.deep.equal([]);
        expect(failuresFor('extension', { feat: { minSupportedVersion: '2026.11.5', maxSupportedVersion: '2026.12.10.1' } })).to.deep.equal(
            [],
        );
    });

    it("rejects a version not in its platform's format", () => {
        expect(failuresFor('android', { feat: { minSupportedVersion: '5.290.0' } })).to.deep.equal([
            'features.feat.minSupportedVersion is "5.290.0", expected android a positive integer versionCode',
        ]);
        expect(failuresFor('apple', { feat: { minSupportedVersion: 'v19.0.0', maxSupportedVersion: '1.2' } })).to.deep.equal([
            'features.feat.minSupportedVersion is "v19.0.0", expected apple major.minor.patch',
            'features.feat.maxSupportedVersion is "1.2", expected apple major.minor.patch',
        ]);
        expect(failuresFor('windows', { feat: { minSupportedVersion: '1.2.3.4.5' } })).to.deep.equal([
            'features.feat.minSupportedVersion is "1.2.3.4.5", expected windows major.minor.patch[.build]',
        ]);
        expect(failuresFor('extension', { feat: { minSupportedVersion: '2023.003.28' } })).to.deep.equal([
            'features.feat.minSupportedVersion is "2023.003.28", expected extension year.month.day[.patch]',
        ]);
    });

    it("checks a condition block with an injectName against that platform's format", () => {
        expect(failuresFor('apple', conditional({ injectName: 'android', minSupportedVersion: 52000000 }))).to.deep.equal([]);
        expect(failuresFor('apple', conditional({ injectName: 'android', minSupportedVersion: '5.272.0' }))).to.deep.equal([
            `${conditionPath}.minSupportedVersion is "5.272.0", expected android a positive integer versionCode`,
        ]);
    });

    it('rejects a C-S-S version not in major.minor.patch form', () => {
        expect(
            failuresFor('android', conditional({ minContentScopeScriptsVersion: '20.4', maxContentScopeScriptsVersion: 20 })),
        ).to.deep.equal([
            `${conditionPath}.minContentScopeScriptsVersion is "20.4", expected C-S-S major.minor.patch`,
            `${conditionPath}.maxContentScopeScriptsVersion is 20, expected C-S-S major.minor.patch`,
        ]);
    });

    it('rejects a C-S-S version below the first C-S-S release that reads it', () => {
        expect(
            failuresFor('apple', conditional({ minContentScopeScriptsVersion: '20.4.0', maxContentScopeScriptsVersion: '20.4.0' })),
        ).to.deep.equal([]);
        expect(
            failuresFor('apple', conditional({ minContentScopeScriptsVersion: '20.3.9', maxContentScopeScriptsVersion: '20.0.0' })),
        ).to.deep.equal([
            `${conditionPath}.minContentScopeScriptsVersion is "20.3.9", below 20.4.0, the first C-S-S release that reads it; it acts as 20.4.0`,
            `${conditionPath}.maxContentScopeScriptsVersion is "20.0.0", below 20.4.0, the first C-S-S release that reads it; the block matches no client`,
        ]);
    });

    it('rejects an extension condition version below the first extension release that sends its version', () => {
        expect(failuresFor('extension', conditional({ minSupportedVersion: '2026.11.5' }))).to.deep.equal([]);
        expect(failuresFor('apple', conditional({ injectName: 'chrome-mv3', minSupportedVersion: '2026.10.6' }))).to.deep.equal([
            `${conditionPath}.minSupportedVersion is "2026.10.6", below 2026.11.5, the first extension release that sends C-S-S its version; it acts as 2026.11.5`,
        ]);
        expect(failuresFor('extension', conditional({ injectName: 'firefox', maxSupportedVersion: '2026.10.6' }))).to.deep.equal([
            `${conditionPath}.maxSupportedVersion is "2026.10.6", below 2026.11.5, the first extension release that sends C-S-S its version; the block matches no client`,
        ]);
    });

    it('accepts extension feature and sub-feature versions below the first extension release that sends its version', () => {
        expect(
            failuresFor('extension', {
                feat: { minSupportedVersion: '2026.10.6', features: { sub: { maxSupportedVersion: '2026.10.6' } } },
            }),
        ).to.deep.equal([]);
    });
});

// `immediate_v2` fires per de-duplicated delivery and `immediate` per raw occurrence, so clients
// must not treat them as aliases — but every validation rule below applies to both.
const IMMEDIATE_TRIGGER_TYPES = [
    'immediate_v2',
    'immediate',
];
const isImmediateTriggerType = (type) => IMMEDIATE_TRIGGER_TYPES.includes(type);

describe('EventHub validation tests', () => {
    for (const config of latestConfigs) {
        const eventHub = /** @type {import('../schema/features/event-hub').EventHubFeature<number> | undefined} */ (
            config.body.features?.eventHub
        );
        if (!eventHub?.settings?.telemetry) continue;

        const telemetry = eventHub.settings.telemetry;

        describe(`${config.name} eventHub`, () => {
            it('telemetry entry names should be valid pixel names', () => {
                // Segments of [a-zA-Z][a-zA-Z0-9]* separated by underscores,
                // e.g. "webTelemetry_adwalls_day" (at least two segments must
                // be specified)
                const pixelNameRegex = /^[a-zA-Z][a-zA-Z0-9]*(_[a-zA-Z][a-zA-Z0-9]*)+$/;
                for (const name of Object.keys(telemetry)) {
                    expect(name).to.match(
                        pixelNameRegex,
                        `Telemetry name '${name}' is not a valid pixel name (must match ${pixelNameRegex})`,
                    );
                }
            });

            it('trigger must be a valid period or immediate trigger', () => {
                for (const [
                    name,
                    entry,
                ] of Object.entries(telemetry)) {
                    const trigger = entry.trigger;
                    expect(trigger).to.be.an('object', `Telemetry '${name}' is missing trigger`);
                    // `type` is optional and defaults to 'period'.
                    const type = trigger.type ?? 'period';
                    expect(type).to.be.oneOf(
                        [
                            'period',
                            ...IMMEDIATE_TRIGGER_TYPES,
                        ],
                        `Telemetry '${name}' has invalid trigger.type '${trigger.type}'`,
                    );
                    if (isImmediateTriggerType(type)) {
                        // Immediate triggers fire per event: no period, and a `source` naming the event.
                        expect(trigger.period, `Immediate telemetry '${name}' must not specify a period`).to.equal(undefined);
                        expect(trigger.source, `Immediate telemetry '${name}' source must be a string`).to.be.a('string');
                        expect(trigger.source.length, `Immediate telemetry '${name}' source must not be empty`).to.be.greaterThan(0);
                    } else {
                        // Period triggers carry a period and no trigger-level source.
                        expect(trigger.period, `Period telemetry '${name}' is missing trigger.period`).to.be.an('object');
                        expect(trigger.source, `Period telemetry '${name}' must not specify a trigger-level source`).to.equal(undefined);
                    }
                }
            });

            // A client skips an immediate trigger name it does not parse, dropping the pixel. Apple
            // parses only `immediate_v2`, which the build emits; Windows parses only `immediate`.
            const unparsedImmediateType = {
                'ios-config.json': 'immediate',
                'macos-config.json': 'immediate',
                'windows-config.json': 'immediate_v2',
            }[config.name.split('/').pop() ?? ''];
            if (unparsedImmediateType) {
                it(`immediate triggers must not use '${unparsedImmediateType}', which this platform skips`, () => {
                    for (const [
                        name,
                        entry,
                    ] of Object.entries(telemetry)) {
                        expect(entry.trigger.type).to.not.equal(
                            unparsedImmediateType,
                            `Telemetry '${name}' uses trigger.type '${unparsedImmediateType}', which this platform skips`,
                        );
                    }
                });
            }

            it('each telemetry entry declares a parameters object, and non-immediate entries have at least one', () => {
                for (const [
                    name,
                    entry,
                ] of Object.entries(telemetry)) {
                    const params = entry.parameters;
                    expect(params).to.be.an('object', `Telemetry '${name}' is missing parameters`);
                    // Immediate pixels fire once per event and may legitimately carry no parameters (e.g. a
                    // per-provider captcha pixel, where the provider is the pixel itself). Skip the check only
                    // for immediate triggers rather than matching on 'period', so any future trigger type is
                    // still required to carry at least one parameter until it's explicitly exempted here.
                    if (!isImmediateTriggerType(entry.trigger.type ?? 'period')) {
                        expect(Object.keys(params).length).to.be.greaterThan(
                            0,
                            `Non-immediate telemetry '${name}' must have at least one parameter`,
                        );
                    }
                }
            });

            // Partition entries by trigger type once, defaulting a missing type to 'period' (the
            // back-compat default). Grouping the type-specific checks under these buckets means each
            // check only iterates the entries it applies to, and a future trigger type cannot slip
            // through a period-only check (as it would with an `=== 'immediate'` skip guard).
            const periodEntries = Object.entries(telemetry).filter(
                ([
                    ,
                    entry,
                ]) => (entry.trigger.type ?? 'period') === 'period',
            );
            const immediateEntries = Object.entries(telemetry).filter(
                ([
                    ,
                    entry,
                ]) => isImmediateTriggerType(entry.trigger.type),
            );

            describe('period telemetry entries', () => {
                it('trigger period must specify at least one non-negative time unit', () => {
                    const timeUnits = [
                        'seconds',
                        'minutes',
                        'hours',
                        'days',
                    ];
                    for (const [
                        name,
                        entry,
                    ] of periodEntries) {
                        const period = entry.trigger.period;
                        expect(period).to.be.an('object', `Telemetry '${name}' is missing trigger.period`);
                        const hasTimeUnit = timeUnits.some((unit) => unit in period);
                        expect(hasTimeUnit).to.equal(
                            true,
                            `Telemetry '${name}' period must specify at least one of: ${timeUnits.join(', ')}`,
                        );
                        for (const unit of timeUnits) {
                            if (unit in period) {
                                expect(period[unit]).to.be.at.least(0, `Telemetry '${name}' period.${unit} must not be negative`);
                            }
                        }
                    }
                });

                it('total trigger period must be greater than zero', () => {
                    for (const [
                        name,
                        entry,
                    ] of periodEntries) {
                        const period = entry.trigger.period;
                        const totalSeconds =
                            (period.seconds || 0) + (period.minutes || 0) * 60 + (period.hours || 0) * 3600 + (period.days || 0) * 86400;
                        expect(totalSeconds).to.be.greaterThan(
                            0,
                            `Telemetry '${name}' total period is ${totalSeconds}s — must be greater than zero`,
                        );
                    }
                });

                // Clients read an integer `trigger.period.seconds` and ignore days/hours/minutes, so
                // config generation must collapse any authored unit object to a single integer `seconds`.
                it('trigger period must be collapsed to a single integer seconds value', () => {
                    for (const [
                        name,
                        entry,
                    ] of periodEntries) {
                        const period = entry.trigger.period;
                        expect(Object.keys(period)).to.deep.equal(
                            [
                                'seconds',
                            ],
                            `Telemetry '${name}' period must be collapsed to only { seconds }, got: ${JSON.stringify(period)}`,
                        );
                        expect(Number.isInteger(period.seconds)).to.equal(
                            true,
                            `Telemetry '${name}' period.seconds must be an integer, got: ${period.seconds}`,
                        );
                        expect(period.seconds).to.be.greaterThan(0, `Telemetry '${name}' period.seconds must be greater than zero`);
                    }
                });
            });

            describe('immediate telemetry entries', () => {
                // The counter template aggregates a count across a window, which is meaningless for a
                // pixel that fires once per event. Disallow it on immediate triggers for now.
                it('must not use counter parameters', () => {
                    for (const [
                        name,
                        entry,
                    ] of immediateEntries) {
                        for (const [
                            paramName,
                            param,
                        ] of Object.entries(entry.parameters || {})) {
                            expect(param.template).to.not.equal(
                                'counter',
                                `Immediate telemetry '${name}' parameter '${paramName}' must not use the 'counter' template`,
                            );
                        }
                    }
                });
            });

            // `eventHub_baseline_*` pixels fire purely on their period to
            // provide a baseline / denominator: the `baseline` parameter is a
            // counter sourced from an empty "baseline" stream, so its count
            // stays at 0 and the single unbounded `0+` bucket always matches.
            // For now these pixels may carry no other parameters.
            const BASELINE_NAME_PREFIX = 'eventHub_baseline_';
            describe('baseline telemetry entries', () => {
                it('eventHub_baseline_* pixels may only declare the baseline parameter', () => {
                    for (const [
                        name,
                        entry,
                    ] of Object.entries(telemetry)) {
                        if (!name.startsWith(BASELINE_NAME_PREFIX)) continue;
                        const paramNames = Object.keys(entry.parameters || {});
                        expect(paramNames).to.deep.equal(
                            [
                                'baseline',
                            ],
                            `Baseline pixel '${name}' may only declare the 'baseline' parameter (no other parameters allowed for now), got: ${paramNames.join(', ')}`,
                        );
                    }
                });

                it('the baseline parameter is a counter sourced from "baseline" (fired even if no detector emits it)', () => {
                    for (const [
                        name,
                        entry,
                    ] of Object.entries(telemetry)) {
                        if (!name.startsWith(BASELINE_NAME_PREFIX)) continue;
                        const param = (entry.parameters || {}).baseline;
                        expect(param, `Baseline pixel '${name}' must declare a 'baseline' parameter`).to.be.an('object');
                        expect(param.template).to.equal(
                            'counter',
                            `Baseline pixel '${name}' baseline parameter must use the 'counter' template`,
                        );
                        expect(param.source).to.equal('baseline', `Baseline pixel '${name}' baseline parameter source must be 'baseline'`);
                        expect(param.buckets).to.deep.equal(
                            { '0+': { gte: 0 } },
                            `Baseline pixel '${name}' baseline parameter buckets must be exactly 0+`,
                        );
                    }
                });
            });

            // Every parameter of every entry, labelled `entry.param`, with whether its entry has an immediate trigger.
            const params = Object.entries(telemetry).flatMap(
                ([
                    entryName,
                    entry,
                ]) =>
                    Object.entries(entry.parameters || {}).map(
                        ([
                            paramName,
                            param,
                        ]) => ({
                            label: `${entryName}.${paramName}`,
                            param,
                            immediate: isImmediateTriggerType(entry.trigger?.type),
                        }),
                    ),
            );

            // Each check collects a message per failing parameter, so one run reports every broken parameter.
            describe('parameters', () => {
                // Immediate-trigger data params forward the triggering event's payload; the
                // event stream is named by the trigger's `source`, so a param-level `source`
                // is disallowed.
                it('source must be omitted on immediate-trigger data params', () => {
                    const errors = [];
                    for (const { label, param, immediate } of params) {
                        if (param.template !== 'data' || !immediate) continue;
                        if (param.source !== undefined) {
                            errors.push(`Parameter '${label}' must not specify source on an immediate trigger`);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                // Counter params and period data params identify their event stream via `source`.
                it('source should be a non-empty string on every other param', () => {
                    const errors = [];
                    for (const { label, param, immediate } of params) {
                        if (param.template === 'data' && immediate) continue;
                        if (typeof param.source !== 'string' || param.source.length === 0) {
                            errors.push(`Parameter '${label}' source must be a non-empty string, got: ${JSON.stringify(param.source)}`);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('dataKey should be a non-empty string on data params', () => {
                    const errors = [];
                    for (const { label, param } of params) {
                        if (param.template !== 'data') continue;
                        if (typeof param.dataKey !== 'string' || param.dataKey.length === 0) {
                            errors.push(`Parameter '${label}' dataKey must be a non-empty string, got: ${JSON.stringify(param.dataKey)}`);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });
            });

            // Only the "counter" template defines buckets; other templates (e.g. "data",
            // which forwards a value from the event payload) carry none.
            const counterParams = params.filter(({ param }) => param.template === 'counter');

            // A counter with missing buckets fails 'buckets should not be empty'; the other bucket
            // checks treat it as having none so it can't stop them checking later parameters.
            describe('counter parameter buckets', () => {
                it('buckets should not be empty', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        if (typeof param.buckets !== 'object' || param.buckets === null || Object.keys(param.buckets).length === 0) {
                            errors.push(`Parameter '${label}' buckets must be a non-empty object`);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('lt must be greater than gte', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        for (const [
                            name,
                            bucket,
                        ] of Object.entries(param.buckets || {})) {
                            if (bucket.lt !== undefined && !(bucket.lt > bucket.gte)) {
                                errors.push(
                                    `Parameter '${label}' bucket '${name}' lt (${bucket.lt}) must be greater than gte (${bucket.gte})`,
                                );
                            }
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('every lt must match another bucket gte (no gaps)', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        const gteValues = new Set(Object.values(param.buckets || {}).map((b) => b.gte));
                        for (const [
                            name,
                            bucket,
                        ] of Object.entries(param.buckets || {})) {
                            if (bucket.lt !== undefined && !gteValues.has(bucket.lt)) {
                                errors.push(`Parameter '${label}' bucket '${name}' lt (${bucket.lt}) does not match any bucket's gte`);
                            }
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('gte values must be unique across buckets', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        const seen = new Set();
                        for (const [
                            name,
                            bucket,
                        ] of Object.entries(param.buckets || {})) {
                            if (seen.has(bucket.gte)) {
                                errors.push(`Parameter '${label}' has duplicate gte value ${bucket.gte} in bucket '${name}'`);
                            }
                            seen.add(bucket.gte);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('lt values must be unique across buckets', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        const seen = new Set();
                        for (const [
                            name,
                            bucket,
                        ] of Object.entries(param.buckets || {})) {
                            if (bucket.lt !== undefined) {
                                if (seen.has(bucket.lt)) {
                                    errors.push(`Parameter '${label}' has duplicate lt value ${bucket.lt} in bucket '${name}'`);
                                }
                                seen.add(bucket.lt);
                            }
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });

                it('should have at most one unbounded bucket (missing lt)', () => {
                    const errors = [];
                    for (const { label, param } of counterParams) {
                        const unbounded = Object.entries(param.buckets || {})
                            .filter(
                                ([
                                    ,
                                    b,
                                ]) => b.lt === undefined,
                            )
                            .map(
                                ([
                                    n,
                                ]) => n,
                            );
                        if (unbounded.length > 1) {
                            errors.push(`Parameter '${label}' has ${unbounded.length} unbounded buckets: ${unbounded.join(', ')}`);
                        }
                    }
                    expect(errors).to.deep.equal([]);
                });
            });
        });
    }
});

describe('EventHub telemetry override merge', () => {
    // Windows declares only its platform-specific telemetry entries in its override; the build
    // must merge in the base event-hub entries so the platform does not drift as base entries change.
    const windowsConfig = latestConfigs.find((c) => c.name === `${latestVersion}/windows-config.json`);
    const telemetry = windowsConfig?.body?.features?.eventHub?.settings?.telemetry || {};
    const baseTelemetry = readJsoncFile('./features/event-hub.json').settings.telemetry;

    it('inherits base telemetry entries not declared in the windows override', () => {
        for (const baseName of Object.keys(baseTelemetry)) {
            expect(telemetry, `Windows eventHub telemetry is missing inherited base entry '${baseName}'`).to.have.property(baseName);
        }
    });

    it('keeps windows-specific telemetry entries', () => {
        expect(telemetry).to.have.property('webTelemetry_youtube_videoAd_day');
    });
});

describe('webInterferenceDetection interferenceTypes override merge', () => {
    // Android declares only its platform-specific interference types in its override; the build
    // must merge in the base types so the platform does not drift as base types change.
    const androidConfig = latestConfigs.find((c) => c.name === `${latestVersion}/android-config.json`);
    const interferenceTypes = androidConfig?.body?.features?.webInterferenceDetection?.settings?.interferenceTypes || {};
    const baseInterferenceTypes = readJsoncFile('./features/web-interference-detection.json').settings.interferenceTypes;

    it('inherits base interference types not declared in the android override', () => {
        for (const baseName of Object.keys(baseInterferenceTypes)) {
            expect(interferenceTypes, `Android webInterferenceDetection is missing inherited base type '${baseName}'`).to.have.property(
                baseName,
            );
        }
    });

    it('keeps android-specific interference types', () => {
        expect(interferenceTypes).to.have.property('youtubeAds');
    });
});

describe('dbp revokedBundleSigningKeys', () => {
    // Platform overrides of dbp.settings replace the base settings, so a key revoked in features/dbp.json
    // must also be copied into any override that sets dbp.settings.
    const baseRevokedKeys = readJsoncFile('./features/dbp.json').settings.revokedBundleSigningKeys;
    for (const config of [
        ...latestConfigs,
        ...previousConfigs,
    ]) {
        it(`${config.name} has exactly the revoked keys in features/dbp.json`, () => {
            const revokedKeys = config.body.features.dbp?.settings?.revokedBundleSigningKeys || [];
            expect(revokedKeys).to.have.members(baseRevokedKeys, `${config.name} revokedBundleSigningKeys`);
        });
    }
});

describe('Web detection detector schema', () => {
    const validate = createValidator('DetectorConfig');
    const images = { element: { selector: 'img' } };
    const report = { breakageReportData: {} };

    it('accepts self, with a path or a body, and {} for the bound value', () => {
        const detector = {
            match: {
                ...images,
                using: {
                    api: {
                        path: 'Math.max.apply',
                        args: [
                            null,
                            { self: {} },
                        ],
                    },
                },
                is: { gt: { self: 'length' } },
            },
            actions: report,
        };
        expect(validate(detector), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts using as an expression over self', () => {
        const detector = {
            match: {
                api: 'document',
                using: {
                    div: [
                        { self: 'title.length' },
                        { self: { path: 'fonts.size' } },
                    ],
                },
                is: { gt: 0 },
            },
            actions: report,
        };
        expect(validate(detector), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts self in the arguments of a field expression', () => {
        const detector = {
            match: {
                element: {
                    selector: 'img',
                    field: {
                        api: {
                            path: 'Math.min',
                            args: [
                                { self: 'naturalWidth' },
                                2000,
                            ],
                        },
                    },
                },
                is: {},
            },
            actions: report,
        };
        expect(validate(detector), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts actions as a sequence of expressions: if, define, payloads and detector names', () => {
        const detector = {
            state: 'disabled',
            actions: [
                { define: { n: { ...images, using: 'length' } } },
                { breakageReportData: { data: { n: { value: { ref: 'n' } } } } },
                {
                    if: {
                        all: [
                            { ref: 'n', is: { gte: 3 } },
                            {
                                none: [
                                    { ref: 'this.sent', is: true },
                                ],
                            },
                        ],
                    },
                    then: [
                        { fireEvent: { type: 'manyImages' } },
                        { define: { 'this.sent': true } },
                    ],
                    else: { define: { few: true } },
                },
            ],
        };
        expect(validate(detector), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts `match` with one object of several actions', () => {
        expect(
            validate({ match: images, actions: { fireEvent: { type: 'a' }, breakageReportData: {} } }),
            formatErrors(validate.errors),
        ).to.equal(true);
    });

    it('accepts several expression keys beside `using` and `is`', () => {
        const detector = {
            match: { ...images, api: 'document.images', using: 'length', is: { gt: 0 } },
            actions: report,
        };
        expect(validate(detector), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts payload buckets as an array of `{name, is}`, and rejects an object of them', () => {
        const field = (/** @type {unknown} */ buckets) => ({
            actions: { fireEvent: { type: 'a', data: { n: { value: { ...images, using: 'length' }, buckets } } } },
        });
        const array = field([
            { name: 'none', is: 0 },
            { name: 'some', is: { gte: 1 } },
        ]);
        expect(validate(array), formatErrors(validate.errors)).to.equal(true);
        expect(validate(field({ none: 0, some: { gte: 1 } }))).to.equal(false);
        expect(
            validate(
                field([
                    { name: 'none' },
                ]),
            ),
        ).to.equal(false);
        expect(
            validate(
                field([
                    { name: 'none', is: 0, value: 0 },
                ]),
            ),
        ).to.equal(false);
    });

    it('accepts `actions` without `match`', () => {
        expect(validate({ actions: report }), formatErrors(validate.errors)).to.equal(true);
    });

    it('rejects a detector without `actions`, an unknown key, a key of another kind beside an action, and `state` on an action', () => {
        expect(validate({ match: images })).to.equal(false);
        expect(validate({ match: images, actions: report, when: images })).to.equal(false);
        expect(validate({ actions: { fireEvent: { type: 'a' }, api: 'document' } })).to.equal(false);
        expect(validate({ actions: { fireEvent: { type: 'a' }, is: true } })).to.equal(false);
        expect(validate({ actions: { define: { n: 1 }, using: 'length' } })).to.equal(false);
        expect(validate({ actions: { fireEvent: { type: 'a', state: 'enabled' } } })).to.equal(false);
    });
});

describe('EventHub schema source rules', () => {
    const validate = createValidator('EventHubSettings');

    const periodEntry = (param) => ({
        telemetry: {
            test_pixel_day: {
                state: 'enabled',
                trigger: { period: { seconds: 86400 } },
                parameters: { value: param },
            },
        },
    });

    const immediateEntry = (param, type = 'immediate_v2') => ({
        telemetry: {
            test_pixel_immediate: {
                state: 'enabled',
                trigger: { type, source: 'someEvent' },
                parameters: { value: param },
            },
        },
    });

    const baselineEntry = (name) => ({
        telemetry: {
            [name]: {
                state: 'enabled',
                trigger: { period: { seconds: 86400 } },
                parameters: { baseline: { template: 'counter', source: 'baseline', buckets: { '0+': { gte: 0 } } } },
            },
        },
    });

    it('accepts a period data param that specifies a source', () => {
        const settings = periodEntry({ template: 'data', source: 'someStream', dataKey: 'loginState' });
        expect(validate(settings), formatErrors(validate.errors)).to.equal(true);
    });

    it('rejects a period data param that omits its source', () => {
        const settings = periodEntry({ template: 'data', dataKey: 'loginState' });
        expect(validate(settings)).to.equal(false);
    });

    it('accepts an immediate data param that omits its source', () => {
        const settings = immediateEntry({ template: 'data', dataKey: 'loginState' });
        expect(validate(settings), formatErrors(validate.errors)).to.equal(true);
    });

    it('accepts both immediate trigger spellings', () => {
        for (const type of IMMEDIATE_TRIGGER_TYPES) {
            const settings = immediateEntry({ template: 'data', dataKey: 'loginState' }, type);
            expect(validate(settings), formatErrors(validate.errors)).to.equal(true);
        }
    });

    it('rejects an unknown immediate trigger spelling', () => {
        const settings = immediateEntry({ template: 'data', dataKey: 'loginState' }, 'immediate_v3');
        expect(validate(settings)).to.equal(false);
    });

    it('accepts an eventHub_baseline_* pixel whose baseline counter has no matching detector source', () => {
        const settings = baselineEntry('eventHub_baseline_day');
        expect(validate(settings), formatErrors(validate.errors)).to.equal(true);
    });
});
