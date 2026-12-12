import { Feature, SiteException } from './feature';
import { AttributedMetricsFeature } from './features/attributed-metrics';
import { AutoconsentFeature } from './features/autoconsent';
import { CookieFeature } from './features/cookie';
import { DbpFeature } from './features/dbp';
import { TrackerAllowlistFeature } from './features/tracker-allowlist';
import { WebCompatFeature } from './features/webcompat';
import { DuckPlayerFeature } from './features/duckplayer';
import { DuckPlayerNativeFeature } from './features/duckplayer-native';
import { AutofillFeature } from './features/autofill';
import { ImportFeature } from './features/import';
import { MessageBridgeFeature } from './features/message-bridge';
import { AndroidBrowserConfig } from './features/android-browser-config';
import { APIManipulationFeature } from './features/api-manipulation';
import { FingerprintingHardwareFeature } from './features/fingerprinting-hardware';
import { FingerprintingCanvasFeature } from './features/fingerprinting-canvas';
import { FingerprintingScreenSizeFeature } from './features/fingerprinting-screen-size';
import { NetworkProtection } from './features/network-protection';
import { AiChatConfig } from './features/ai-chat';
import { ScriptletsFeature } from './features/scriptlets';
import { WindowsWebViewFailures } from './features/windows-webview-failures';
import { WebViewConfig } from './features/webview';
import { CustomUserAgentFeature } from './features/custom-user-agent';
import { BurnFeature } from './features/burn';
import { ClientBrandHintFeature } from './features/client-brand-hint';
import { PreserveHeaderOrderFeature } from './features/preserve-header-order';
import { ChromiumFeatureOverridesFeature } from './features/chromium-feature-overrides';
import { Taskbar } from './features/taskbar';
import { AppHealth } from './features/appHealth';
import { DetectorPerfFeature } from './features/detector-perf';
import { ElementHidingFeature } from './features/element-hiding';
import { EventHubFeature } from './features/event-hub';
import { ContentScopeExperimentsFeature, TdsExperimentsFeature } from './features/experiment-metrics';
import { RequestBlocklistFeature } from './features/request-blocklist';
import { UaChBrandsFeature } from './features/ua-ch-brands';
import { NavigatorInterfaceFeature } from './features/navigator-interface';
import { TrackerProtectionFeature } from './features/tracker-protection';
import { UrlPredictorFeature } from './features/url-predictor';
import { WebDetectionFeature } from './features/web-detection';
import { WebEventsFeature } from './features/web-events';
import { WebInterferenceDetectionFeature } from './features/web-interference-detection';
import { ExtendedCrashReporting } from './features/extendedCrashReporting';
import { MacOSBrowserConfig } from './features/macos-browser-config';
import { IOSBrowserConfig } from './features/ios-browser-config';
import { DownloadManager } from './features/downloadManager';
import { WebExtensionsConfig } from './features/web-extensions';
import { AdBlockingExtensionConfig } from './features/ad-blocking-extension';
import { TabSuspension } from './features/tab-suspension';
import { FaviconFeature } from './features/favicon';
import { SegmentSkipFeature } from './features/segment-skip';
import { ExtensionManagementFeature } from './features/extension-management';
import { ExtensionsCatalogFeature } from './features/extensions-catalog';
import { ChromeWebstorePatchingFeature } from './features/chrome-webstore-patching';
import { PrivacyProFeature } from './features/privacy-pro';
import { AdmiralStubFeature } from './features/admiral-stub';

export { WebCompatSettings } from './features/webcompat';
export { DuckPlayerSettings } from './features/duckplayer';
export { EventHubSettings } from './features/event-hub';
export { ExperimentMetricsSettings } from './features/experiment-metrics';
export { DetectorConfig } from './features/web-detection';

export type ExportedSchemas =
    | 'CurrentGenericConfig'
    | 'AndroidCurrentConfig'
    | 'LegacyConfig'
    | 'LegacyAndroidConfig'
    | 'WebCompatSettings'
    | 'DuckPlayerSettings'
    | 'DuckPlayerNativeSettings'
    | 'EventHubSettings'
    | 'ExperimentMetricsSettings'
    | 'DetectorConfig'
    | 'AttributedMetricsFeature';

/**
 * Defines the structure of the built V6 config output as downloaded by clients.
 */
export type ConfigV6<VersionType> = {
    readme: string;
    version: number;
    features: Record<string, Feature<any, VersionType>> & {
        // These features have typed settings
        adBlockingExtension?: AdBlockingExtensionConfig<VersionType>;
        aiChat?: AiChatConfig<VersionType>;
        apiManipulation?: APIManipulationFeature<VersionType>;
        appHealth?: AppHealth<VersionType>;
        attributedMetrics?: AttributedMetricsFeature<VersionType>;
        autoconsent?: AutoconsentFeature<VersionType>;
        autofill?: AutofillFeature<VersionType>;
        burn?: BurnFeature<VersionType>;
        clientBrandHint?: ClientBrandHintFeature<VersionType>;
        preserveHeaderOrder?: PreserveHeaderOrderFeature<VersionType>;
        chromiumFeatureOverrides?: ChromiumFeatureOverridesFeature<VersionType>;
        taskbar?: Taskbar<VersionType>;
        import?: ImportFeature<VersionType>;
        cookie?: CookieFeature<VersionType>;
        dbp?: DbpFeature<VersionType>;
        duckPlayer?: DuckPlayerFeature<VersionType>;
        duckPlayerNative?: DuckPlayerNativeFeature<VersionType>;
        trackerAllowlist?: TrackerAllowlistFeature<VersionType>;
        webCompat?: WebCompatFeature<VersionType>;
        messageBridge?: MessageBridgeFeature<VersionType>;
        androidBrowserConfig?: AndroidBrowserConfig<VersionType>;
        fingerprintingHardware?: FingerprintingHardwareFeature<VersionType>;
        fingerprintingCanvas?: FingerprintingCanvasFeature<VersionType>;
        fingerprintingScreenSize?: FingerprintingScreenSizeFeature<VersionType>;
        networkProtection?: NetworkProtection<VersionType>;
        scriptlets?: ScriptletsFeature<VersionType>;
        webDetection?: WebDetectionFeature<VersionType>;
        webEvents?: WebEventsFeature<VersionType>;
        windowsWebviewFailures?: WindowsWebViewFailures<VersionType>;
        webview?: WebViewConfig<VersionType>;
        customUserAgent?: CustomUserAgentFeature<VersionType>;
        downloadManager?: DownloadManager<VersionType>;
        blockList?: TdsExperimentsFeature<VersionType>;
        contentBlocking?: TdsExperimentsFeature<VersionType>;
        contentScopeExperiments?: ContentScopeExperimentsFeature<VersionType>;
        detectorPerf?: DetectorPerfFeature<VersionType>;
        elementHiding?: ElementHidingFeature<VersionType>;
        eventHub?: EventHubFeature<VersionType>;
        requestBlocklist?: RequestBlocklistFeature<VersionType>;
        navigatorInterface?: NavigatorInterfaceFeature<VersionType>;
        trackerProtection?: TrackerProtectionFeature<VersionType>;
        uaChBrands?: UaChBrandsFeature<VersionType>;
        urlPredictor?: UrlPredictorFeature<VersionType>;
        webInterferenceDetection?: WebInterferenceDetectionFeature<VersionType>;
        extendedCrashReporting?: ExtendedCrashReporting<VersionType>;
        macOSBrowserConfig?: MacOSBrowserConfig<VersionType>;
        iOSBrowserConfig?: IOSBrowserConfig<VersionType>;
        tabSuspension?: TabSuspension<VersionType>;
        favicon?: FaviconFeature<VersionType>;
        segmentSkip?: SegmentSkipFeature<VersionType>;
        webExtensions?: WebExtensionsConfig<VersionType>;
        extensionManagement?: ExtensionManagementFeature<VersionType>;
        extensionsCatalog?: ExtensionsCatalogFeature<VersionType>;
        chromeWebstorePatching?: ChromeWebstorePatchingFeature<VersionType>;
        privacyPro?: PrivacyProFeature<VersionType>;
        admiralStub?: AdmiralStubFeature<VersionType>;
    };
    unprotectedTemporary: SiteException[];
};

/**
 * Android:
 *  - Uses integer version numbers for minSupportedVersion
 *  - Adds 'experimentalVariants' top level property
 */
export type AndroidCurrentConfig = ConfigV6<number> & {
    experimentalVariants: {
        variants: {
            desc: string;
            variantKey: string;
            weight: number;
            filters?: {
                privacyProEligible?: boolean;
            };
        }[];
    };
};

/**
 * Generic spec: covers mac, iOS, windows and extension configs
 *  - Use string version numbers for minSupportedVersion
 */
export type CurrentGenericConfig = ConfigV6<string>;

export type LegacyConfig = CurrentGenericConfig;
export type LegacyAndroidConfig = AndroidCurrentConfig;
