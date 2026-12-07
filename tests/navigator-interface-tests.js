import { expect } from 'chai';
import fs from 'fs';
import platforms from '../platforms.js';
import { CURRENT_CONFIG_VERSION } from '../constants.js';

const platformOutput = platforms.map((item) => item.replace('browsers/', 'extension-'));

// C-S-S reads additionalCheck from 15.14.0, first shipped in Android 5.289.0.
const ANDROID_ADDITIONAL_CHECK_VERSION = 52890000;

/**
 * Domains on which a feature's conditionalChanges replace the setting at `path` with `value`.
 *
 * @param {any} feature - a built feature
 * @param {string} path
 * @param {string} value
 * @returns {string[]}
 */
function domainsPatching(feature, path, value) {
    const domains = [];
    for (const change of feature.settings?.conditionalChanges ?? []) {
        if (!change.patchSettings.some((op) => op.path === path && op.value === value)) continue;
        const blocks = Array.isArray(change.condition)
            ? change.condition
            : [
                  change.condition,
              ];
        domains.push(...blocks.map((block) => block.domain).filter((domain) => domain !== undefined));
    }
    return domains;
}

/** @param {any} feature - the built navigatorInterface feature */
const additionalCheckOffDomains = (feature) => domainsPatching(feature, '/additionalCheck', 'disabled');

describe('navigatorInterface additionalCheck domains', () => {
    for (const plat of platformOutput) {
        const config = JSON.parse(fs.readFileSync(`./generated/v${CURRENT_CONFIG_VERSION}/${plat}-config.json`, 'utf-8'));
        const feature = config.features.navigatorInterface;
        if (!feature) continue;

        if (plat === 'android') {
            it('android needs a release whose C-S-S reads additionalCheck', () => {
                expect(feature.minSupportedVersion).to.be.at.least(ANDROID_ADDITIONAL_CHECK_VERSION);
            });
            it('android runs the Admiral stub on exactly the additionalCheck domains', () => {
                const stubDomains = domainsPatching(config.features.webDetection, '/detectors/adwalls/admiralStub/state', 'enabled');
                expect(stubDomains).to.have.members(additionalCheckOffDomains(feature));
            });
            continue;
        }

        // Older releases on these platforms ignore additionalCheck, so they rely on the exceptions.
        it(`${plat} lists every additionalCheck domain as an exception`, () => {
            const exceptions = new Set(feature.exceptions.map((exception) => exception.domain));
            const missing = additionalCheckOffDomains(feature).filter((domain) => !exceptions.has(domain));
            expect(missing, `add these to the navigatorInterface exceptions for ${plat}`).to.deep.equal([]);
        });
    }
});
