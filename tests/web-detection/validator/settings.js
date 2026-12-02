import { immutableJSONPatch } from 'immutable-json-patch';
import { isPlainObject } from '../../../util.js';
import { MAX_READ_CACHE_MAX_AGE_MS } from '../../../web-detection-util.js';
import { ruleLink } from './context.js';

/**
 * The values a client can read for a feature setting: the literal one, and the one each
 * `conditionalChanges` patch list gives where it changes it. Each list is applied on its own to the
 * literal settings, as `patchedViews` applies them, and a list that fails to apply is skipped, as C-S-S
 * skips it.
 *
 * @param {Record<string, any>} settings - `webDetection` settings
 * @param {string} key
 * @returns {Array<{ label: string, value: unknown }>}
 */
export function patchedSettingValues(settings, key) {
    /** @type {Array<{ label: string, value: unknown }>} */
    const values = [];
    if (key in settings) values.push({ label: 'settings', value: settings[key] });
    (settings.conditionalChanges ?? []).forEach((/** @type {Record<string, any>} */ entry, /** @type {number} */ index) => {
        const operations = entry.patchSettings ?? [];
        if (!operations.length) return;
        /** @type {unknown} */
        let patched;
        try {
            patched = immutableJSONPatch(settings, operations);
        } catch {
            return;
        }
        if (isPlainObject(patched) && key in patched && patched[key] !== settings[key])
            values.push({ label: `conditionalChanges[${index}]`, value: patched[key] });
    });
    return values;
}

/**
 * Errors on the `readCacheMaxAgeMs` setting, and on the values `conditionalChanges` patches give it:
 * `null`, or an integer from 0 to the cap.
 *
 * @param {Record<string, any> | undefined} settings - `webDetection` settings
 * @returns {string[]}
 */
export function readCacheMaxAgeMsErrors(settings) {
    if (!isPlainObject(settings)) return [];
    return patchedSettingValues(settings, 'readCacheMaxAgeMs')
        .filter(
            ({ value }) =>
                value !== null &&
                (!Number.isInteger(value) ||
                    /** @type {number} */ (value) < 0 ||
                    /** @type {number} */ (value) > MAX_READ_CACHE_MAX_AGE_MS),
        )
        .map(
            ({ label, value }) =>
                `${label}: \`readCacheMaxAgeMs\` is null or an integer from 0 to ${MAX_READ_CACHE_MAX_AGE_MS}, and is ${JSON.stringify(value)}${ruleLink('featureSettings')}`,
        );
}
