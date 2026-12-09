import fs from 'fs';
import fetch from 'node-fetch';

import {
    addCnameEntriesToAllowlist,
    collapseEventHubTelemetryPeriods,
    inlineReasonArrays,
    mergeAllowlistedTrackers,
    mergeEventHubTelemetry,
    mergeInterferenceTypes,
    renameEventHubImmediateTriggers,
    sequenceWebDetectionActions,
    addHashToFeatures,
    stripReasons,
    getBaseFeatureConfigs,
    readJsoncFile,
} from './util.js';
import { arrayWebDetectionBuckets } from './web-detection-util.js';

import {
    OVERRIDE_DIR,
    GENERATED_DIR,
    LISTS_DIR,
    BROWSERS_SUBDIR,
    CURRENT_CONFIG_VERSION,
    UNPROTECTED_LIST_NAME,
    TDS_PATH_FOR_PLATFORM,
} from './constants.js';

import platforms from './platforms.js';
import { additionalCheckDisabledDomains, compatFunctions, removeEolFeatures } from './compatibility.js';

const defaultConfig = {
    readme: 'https://github.com/duckduckgo/privacy-configuration',
    version: Date.now(),
    features: getBaseFeatureConfigs(),
    unprotectedTemporary: [],
};

// Env flag that can be used to override stripping of 'reason' strings from the config.
const keepReasons = process.argv.includes('--keep-reasons');

// Add this near the top, after other flag definitions
const debugOutput = process.argv.includes('--debug');

const tdsPath = 'live';

/**
 * Load the TDS each platform's clients use, keyed by platform.
 */
async function getTdsByPlatform() {
    const tdsByPlatform = {};
    if (tdsPath !== 'live') {
        console.log('Using local TDS');
        const tds = JSON.parse(fs.readFileSync(tdsPath));
        for (const platform of platforms) {
            tdsByPlatform[platform] = tds;
        }
        return tdsByPlatform;
    }

    const tdsByPath = {};
    for (const platform of platforms) {
        const path = TDS_PATH_FOR_PLATFORM[platform];
        if (!path) {
            throw new Error(`No TDS path for platform ${platform}`);
        }
        if (!tdsByPath[path]) {
            const url = `https://staticcdn.duckduckgo.com/trackerblocking/${path}`;
            console.log(`Fetching remote TDS ${url}`);
            const response = await fetch(url);
            if (!response.ok) {
                throw new Error(`Failed to fetch ${url}: ${response.status}`);
            }
            tdsByPath[path] = await response.json();
        }
        tdsByPlatform[platform] = tdsByPath[path];
    }
    return tdsByPlatform;
}

/**
 * Write a config file to disk
 *
 * @param {string} platform - platform to write
 * @param {object} config - the object to write
 */
function writeConfigToDisk(platform, config) {
    let configName = platform;
    if (platform.includes(BROWSERS_SUBDIR)) {
        configName = platform.replace(BROWSERS_SUBDIR, 'extension-');
    }

    // Write config and convert to backwards compatible versions
    let prevConfig = null;
    const unmodifiedConfig = JSON.parse(JSON.stringify(config));
    const MIN_SUPPORTED_VERSION = 2;
    for (let i = CURRENT_CONFIG_VERSION; i > MIN_SUPPORTED_VERSION; i--) {
        const version = `v${i}`;
        mkdirIfNeeded(`${GENERATED_DIR}/${version}`);

        if (i === CURRENT_CONFIG_VERSION && !keepReasons) {
            stripReasons(config);
        }

        if (!prevConfig) {
            prevConfig = config;
        } else {
            if (!compatFunctions[version]) {
                throw new Error(`No compat function for config version ${version}`);
            }

            prevConfig = compatFunctions[version](prevConfig, unmodifiedConfig, platform);
        }

        const compatConfig = JSON.parse(JSON.stringify(prevConfig));
        addHashToFeatures(compatConfig);

        removeEolFeatures(compatConfig, i);
        fs.writeFileSync(
            `${GENERATED_DIR}/${version}/${configName}-config.json`,
            debugOutput ? JSON.stringify(compatConfig, null, 2) : JSON.stringify(compatConfig),
        );
    }
}

/**
 * Create the specified directory if it doesn't exist
 *
 * @param {string} dir - directory path to create
 */
function mkdirIfNeeded(dir) {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir);
    }
}

const unprotectedDomains = new Set();
function addExceptionsToUnprotected(exceptions) {
    for (const exception of exceptions) {
        unprotectedDomains.add(exception.domain);
    }
    return exceptions.map((obj) => obj.domain);
}

const listData = readJsoncFile(`${LISTS_DIR}/${UNPROTECTED_LIST_NAME}`);
addExceptionsToUnprotected(listData.exceptions);
addExceptionsToUnprotected(defaultConfig.features.contentBlocking.exceptions);

// Include global unprotected-temporary.json exceptions into selected features domain exceptions
const featuresToIncludeTempUnprotectedExceptions = [
    'ampLinks',
    'autoconsent',
    'breakageReporting',
    'clickToLoad',
    'clickToPlay',
    'contentBlocking',
    'cookie',
    'elementHiding',
    'exceptionHandler',
    'fingerprintingAudio',
    'fingerprintingBattery',
    'fingerprintingCanvas',
    'fingerprintingHardware',
    'fingerprintingScreenSize',
    'fingerprintingTemporaryStorage',
    'googleRejected',
    'gpc',
    'harmfulApis',
    'https',
    'navigatorInterface',
    'nonTracking3pCookies',
    'performanceMetrics',
    'referrer',
    'requestFilterer',
    'runtimeChecks',
    'serviceworkerInitiatedRequests',
    'trackerAllowlist',
    'trackingCookies1p',
    'trackingCookies3p',
    'trackingParameters',
    'uaChBrands',
    'unprotectedTemporary',
    'webCompat',
];
function applyGlobalUnprotectedTempExceptionsToFeatures(key, baseConfig, globalExceptions) {
    if (featuresToIncludeTempUnprotectedExceptions.includes(key)) {
        baseConfig.features[key].exceptions = baseConfig.features[key].exceptions.concat(globalExceptions);
    }
}
for (const key of Object.keys(defaultConfig.features)) {
    applyGlobalUnprotectedTempExceptionsToFeatures(key, defaultConfig, listData.exceptions);
}

// Create generated directory
mkdirIfNeeded(GENERATED_DIR);

function isFeatureMissingState(feature) {
    return !('state' in feature);
}

// We previously rolled out all features to all platforms, so this is a safety whilst we deprecate that behavior.
// Don't add new items to this list, we should just add fearures to overrides/ files instead with explicit state.
const legacyDisabledFeatures = [
    'adBlockExtension',
    'androidBrowserConfig',
    'androidNewStateKillSwitch',
    'ampLinks',
    'appTrackerProtection',
    'auraExperiment',
    'autoconsent',
    'autofillService',
    'bookmarksSorting',
    'brokenSiteReportExperiment',
    'changeOmnibarPosition',
    'clickToLoad',
    'clickToPlay',
    'clientBrandHint',
    'contextMenu',
    'contextualOnboarding',
    'cookie',
    'customUserAgent',
    'duckPlayer',
    'exceptionHandler',
    'extendedOnboarding',
    'fingerprintingBattery',
    'fingerprintingCanvas',
    'fingerprintingTemporaryStorage',
    'googleRejected',
    'harmfulApis',
    'hover',
    'incontextSignup',
    'mediaPlaybackRequiresUserGesture',
    'messageBridge',
    'newTabContinueSetUp',
    'nonTracking3pCookies',
    'pageObserver',
    'privacyDashboard',
    'referrer',
    'serviceworkerInitiatedRequests',
    'settingsPage',
    'showOnAppLaunch',
    'swipingTabs',
    'tabManager',
    'textZoom',
    'trackingCookies1p',
    'trackingCookies3p',
    'voiceSearch',
    'webViewBlobDownload',
    'windowsDownloadLink',
    'windowsExternalPreviewReleases',
    'windowsFireWindow',
    'windowsPermissionUsage',
    'windowsPrecisionScroll',
    'windowsSpellChecker',
    'windowsStartupBoost',
    'windowsWaitlist',
    'windowsWebViewPermissionsSavesInProfile',
    'windowsWebviewFailures',
];

// Handle platform specific overrides and write configs to disk
async function buildPlatforms() {
    const platformConfigs = {};
    const tdsByPlatform = await getTdsByPlatform();
    let extensionConfigBeforeCnames;

    for (const platform of platforms) {
        let platformConfig = JSON.parse(JSON.stringify(defaultConfig));
        const overridePath = `${OVERRIDE_DIR}/${platform}-override.json`;

        // Use extension config as the base for browser configs
        // Extension comes first in the list of platforms so its config should be defined
        if (platform.includes(BROWSERS_SUBDIR)) {
            platformConfig = JSON.parse(JSON.stringify(extensionConfigBeforeCnames));
        }

        // Handle feature overrides
        const platformOverride = readJsoncFile(overridePath); // throws error on missing platform file
        for (const key of Object.keys(platformConfig.features)) {
            if (platformOverride.features[key]) {
                // Override existing keys
                for (const platformKey of Object.keys(platformOverride.features[key])) {
                    if (platformKey === 'exceptions') {
                        continue;
                    }

                    // ensure certain settings are treated as additive, and aren't overwritten
                    if (
                        [
                            'customUserAgent',
                            'trackerAllowlist',
                        ].includes(key) &&
                        platformKey === 'settings'
                    ) {
                        const settings = {};
                        const overrideSettings = platformOverride.features[key][platformKey];
                        for (const settingsKey in overrideSettings) {
                            const baseSettings = platformConfig.features[key].settings[settingsKey];
                            if (settingsKey === 'allowlistedTrackers') {
                                settings[settingsKey] = mergeAllowlistedTrackers(baseSettings || {}, overrideSettings[settingsKey]);
                                continue;
                            } else if (
                                [
                                    'omitVersionSites',
                                    'omitApplicationSites',
                                ].includes(settingsKey)
                            ) {
                                settings[settingsKey] = baseSettings.concat(overrideSettings[settingsKey]);
                                continue;
                            }
                            settings[settingsKey] = overrideSettings[settingsKey];
                        }
                        platformConfig.features[key][platformKey] = settings;
                    } else if (key === 'eventHub' && platformKey === 'settings') {
                        // Merge telemetry entries per key so platforms inherit base entries and
                        // only declare the ones they override or add. This keeps platform configs
                        // from drifting as base entries change, and picks up new entries
                        // automatically. Other eventHub settings keys still override wholesale.
                        const baseSettings = platformConfig.features[key].settings || {};
                        const overrideSettings = platformOverride.features[key][platformKey];
                        platformConfig.features[key][platformKey] = {
                            ...baseSettings,
                            ...overrideSettings,
                            telemetry: mergeEventHubTelemetry(baseSettings.telemetry || {}, overrideSettings.telemetry || {}),
                        };
                    } else if (key === 'webInterferenceDetection' && platformKey === 'settings') {
                        // Merge interferenceTypes per key so platforms inherit base types and
                        // only declare the ones they override or add. This keeps platform configs
                        // from drifting as base types change, and picks up new types
                        // automatically. Other webInterferenceDetection settings keys still
                        // override wholesale.
                        const baseSettings = platformConfig.features[key].settings || {};
                        const overrideSettings = platformOverride.features[key][platformKey];
                        platformConfig.features[key][platformKey] = {
                            ...baseSettings,
                            ...overrideSettings,
                            interferenceTypes: mergeInterferenceTypes(
                                baseSettings.interferenceTypes || {},
                                overrideSettings.interferenceTypes || {},
                            ),
                        };
                    } else if ((key === 'clickToLoad' || key === 'clickToPlay') && platformKey === 'settings') {
                        // Handle Click to Load settings override later, so that individual entities
                        // are disabled/enabled correctly (and disabled by default).
                        continue;
                    } else {
                        platformConfig.features[key][platformKey] = platformOverride.features[key][platformKey];
                    }
                }

                // C-S-S ignores additionalCheck before 11.7.0, so we list the domains whose navigatorInterface patches turn
                // it off as exceptions too. Android's v6 config leaves them out so the contentScopeExperiment13 cohorts
                // determine whether navigatorInterface runs there, and compatibility.js adds them to its v5 config.
                if (key === 'navigatorInterface' && platform !== 'android') {
                    const adBlockWallExceptions = additionalCheckDisabledDomains(platformConfig.features[key].settings)
                        .sort()
                        .map((domain) => ({ domain }));
                    platformConfig.features[key].exceptions = platformConfig.features[key].exceptions.concat(adBlockWallExceptions);
                }

                if (platformOverride.features[key].exceptions) {
                    if (key === 'contentBlocking') {
                        addExceptionsToUnprotected(platformOverride.features[key].exceptions);
                    }
                    platformConfig.features[key].exceptions = platformConfig.features[key].exceptions.concat(
                        platformOverride.features[key].exceptions,
                    );
                }
            }

            // Ensure the correct enabled state for Click to Load entities.
            if (key === 'clickToLoad' || key === 'clickToPlay') {
                const clickToLoadSettings = platformConfig?.features?.[key]?.settings;
                if (clickToLoadSettings) {
                    const clickToLoadSettingsOverride = platformOverride?.features?.[key]?.settings;
                    for (const entity of Object.keys(clickToLoadSettings)) {
                        clickToLoadSettings[entity].state =
                            clickToLoadSettingsOverride?.[entity]?.state || clickToLoadSettings[entity].state || 'disabled';
                    }
                }
            }

            if (isFeatureMissingState(platformConfig.features[key], key)) {
                if (legacyDisabledFeatures.includes(key)) {
                    platformConfig.features[key].state = 'disabled';
                } else {
                    // Remove the feature if we're not explicitly enabling it in overrides/
                    delete platformConfig.features[key];
                }
            }
        }

        // Add platform specific features
        for (const key of Object.keys(platformOverride.features)) {
            if (platformConfig.features[key]) {
                continue;
            }

            platformConfig.features[key] = { ...platformOverride.features[key] };
        }

        // Remove appTP feature from platforms that don't use it since it's a large feature
        if ('appTrackerProtection' in platformConfig.features && platformConfig.features.appTrackerProtection.state === 'disabled') {
            delete platformConfig.features.appTrackerProtection;
        }

        if (platformOverride.unprotectedTemporary) {
            addExceptionsToUnprotected(platformOverride.unprotectedTemporary);
            for (const key of Object.keys(platformConfig.features)) {
                applyGlobalUnprotectedTempExceptionsToFeatures(key, platformConfig, platformOverride.unprotectedTemporary);
            }
        }

        if (platformOverride.experimentalVariants) {
            platformConfig.experimentalVariants = platformOverride.experimentalVariants;
        }

        // Browser configs copy this before CNAME entries are added, so each gets entries only from its own TDS
        if (platform === 'extension') {
            extensionConfigBeforeCnames = JSON.parse(JSON.stringify(platformConfig));
        }
        addCnameEntriesToAllowlist(tdsByPlatform[platform], platformConfig.features.trackerAllowlist.settings.allowlistedTrackers);
        platformConfig = inlineReasonArrays(platformConfig);

        // Clients read eventHub periods as integer seconds; collapse any authored unit object
        // (days/hours/minutes) to seconds so period pixels are not silently dropped.
        collapseEventHubTelemetryPeriods(platformConfig);
        // Authors write `immediate`; emit the immediate trigger name this platform parses.
        renameEventHubImmediateTriggers(platformConfig, platform);
        // Authors may write webDetection payload buckets as an object; clients read an array.
        arrayWebDetectionBuckets(platformConfig);

        if (platform === 'ios' || platform === 'macos') {
            sequenceWebDetectionActions(platformConfig);
        }

        platformConfigs[platform] = platformConfig;

        // Write config to disk
        // Make a copy to avoid mutating the original object
        writeConfigToDisk(platform, JSON.parse(JSON.stringify(platformConfig)));
    }
    return platformConfigs;
}

buildPlatforms().then((platformConfigs) => {
    // Generate legacy Safari format
    const legacyTextDomains = [
        ...unprotectedDomains,
    ].join('\n');
    fs.writeFileSync(`${GENERATED_DIR}/trackers-unprotected-temporary.txt`, legacyTextDomains);
});
