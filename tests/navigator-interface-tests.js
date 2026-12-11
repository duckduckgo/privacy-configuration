import { expect } from 'chai';
import fs from 'fs';
import platforms from '../platforms.js';
import { CURRENT_CONFIG_VERSION } from '../constants.js';

const platformOutput = platforms.map((item) => item.replace('browsers/', 'extension-'));

/**
 * @param {number} version
 * @param {string} plat
 * @returns {any} the built navigatorInterface feature
 */
function builtFeature(version, plat) {
    return JSON.parse(fs.readFileSync(`./generated/v${version}/${plat}-config.json`, 'utf-8')).features.navigatorInterface;
}

/**
 * The condition blocks of each navigatorInterface patch that turns additionalCheck off.
 *
 * @param {any} feature - the built navigatorInterface feature
 * @returns {any[][]}
 */
function additionalCheckOffConditions(feature) {
    return (feature.settings?.conditionalChanges ?? [])
        .filter((change) => change.patchSettings.some((op) => op.path === '/additionalCheck' && op.value === 'disabled'))
        .map((change) =>
            Array.isArray(change.condition)
                ? change.condition
                : [
                      change.condition,
                  ],
        );
}

/**
 * Domains whose navigatorInterface patches turn additionalCheck off.
 *
 * @param {any} feature - the built navigatorInterface feature
 * @returns {string[]}
 */
function additionalCheckOffDomains(feature) {
    return additionalCheckOffConditions(feature)
        .flat()
        .map((block) => block?.domain)
        .filter((domain) => domain !== undefined);
}

/**
 * @param {any} feature
 * @param {string[]} domains
 * @returns {string[]} the domains that aren't exceptions
 */
function missingExceptions(feature, domains) {
    const exceptions = new Set(feature.exceptions.map((exception) => exception.domain));
    return domains.filter((domain) => !exceptions.has(domain));
}

describe('navigatorInterface additionalCheck domains', () => {
    for (const plat of platformOutput) {
        const feature = builtFeature(CURRENT_CONFIG_VERSION, plat);
        if (!feature) continue;
        const domains = additionalCheckOffDomains(feature);

        if (plat === 'android') {
            // The contentScopeExperiment13 treatmentNavOn cohort turns navigatorInterface back on through additionalCheck,
            // which exceptions would override.
            it(`android v${CURRENT_CONFIG_VERSION} lists none of them as exceptions`, () => {
                expect(missingExceptions(feature, domains)).to.deep.equal(domains);
            });

            // Android fetches v5 before 5.299.0, and older releases there only read the exceptions.
            it('android v5 lists every one as an exception', () => {
                expect(missingExceptions(builtFeature(5, plat), domains)).to.deep.equal([]);
            });

            // The build only turns domain-only conditions into Android's v5 exceptions, because an exception can't
            // express anything narrower.
            it('android patches that turn additionalCheck off only name domains', () => {
                const narrower = additionalCheckOffConditions(feature).filter(
                    (blocks) => !blocks.every((block) => block && Object.keys(block).length === 1 && typeof block.domain === 'string'),
                );
                expect(
                    narrower,
                    'Android before 5.246.0 only reads navigatorInterface exceptions, so these conditions have no effect there',
                ).to.deep.equal([]);
            });
            continue;
        }

        // Older releases on these platforms ignore additionalCheck, so they rely on the exceptions.
        it(`${plat} lists every additionalCheck domain as an exception`, () => {
            expect(
                missingExceptions(feature, domains),
                `the build in index.js should add these to the navigatorInterface exceptions for ${plat}`,
            ).to.deep.equal([]);
        });
    }
});
