import { Feature, SubFeature } from '../feature';
import { CuratedExtension } from './extension-management';

// Settings of one extensionsCatalog sub-feature: the extension's catalog listing
export type CatalogExtension = CuratedExtension & {
    // Position in the catalog, ascending. Entries without one sort last.
    order?: number;
    // Brand name without the store's marketing suffix (e.g. `1Password`). Clients fall back to `name`.
    shortName?: string;
    // ID of the same extension on addons.mozilla.org, if it has a Firefox version (e.g. `{446900e4-71c2-419f-a6a7-df9c091e268b}`).
    firefoxId?: string;
    // ID of the same extension in the Edge Add-ons store, if it is listed there under its own ID (e.g. `jbkfoedolllekgbhcbcoahefnbanhhlh`).
    edgeId?: string;
};

// Sub-feature keys are extension names (e.g. `bitwarden`). Clients only read the keys they know about.
export type ExtensionsCatalogFeature<VersionType> = Feature<never, VersionType, Record<string, SubFeature<VersionType, CatalogExtension>>>;
