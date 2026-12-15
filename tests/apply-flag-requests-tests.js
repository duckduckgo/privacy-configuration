import { expect } from 'chai';
import { PLATFORMS } from '../scripts/config-conditions.mjs';
import { ROOT, Workspace, buildConfigs, copyWorkingTree } from '../scripts/config-files.mjs';
import { createValidator, formatErrors } from './schema-validation.js';
import { applyRequest, parseRequest, requestFiles } from '../scripts/apply-flag-requests.mjs';

const IOS = `{
    "features": {
        // comments stay
        "sharedFeature": {
            "state": "enabled"
        },
        "contentScopeExperiments": {
            "state": "enabled",
            "features": {}
        },
        "aiChat": {
            "state": "enabled",
            "minSupportedVersion": "7.155.0",
            "features": {
                "internalOnly": {
                    "state": "internal"
                },
                "internalWithSteps": {
                    "state": "internal",
                    "minSupportedVersion": "7.200.0",
                    "rollout": { "steps": [{ "percent": 5 }] }
                },
                "rolling": {
                    "state": "enabled",
                    "minSupportedVersion": "7.200.0",
                    "rollout": {
                        "steps": [
                            { "percent": 10 }
                        ]
                    }
                },
                "everyone": {
                    "state": "enabled"
                },
                "off": {
                    "state": "disabled"
                },
                "internalLow": {
                    "state": "internal",
                    "minSupportedVersion": "7.100.0"
                },
                "noState": {
                    "rollout": { "steps": [{ "percent": 10 }] }
                }
            }
        }
    }
}
`;

const OTHER_PLATFORMS = `{
    "features": {
        "sharedFeature": {},
        "aiChat": { "state": "enabled", "features": {} }
    }
}
`;

const EXTENSION = `{
    "features": {
        "sharedFeature": {},
        "aiChat": { "state": "enabled", "minSupportedVersion": "2025.7.23", "features": {} }
    }
}
`;

const SHARED = `{
    "state": "enabled",
    "features": {
        "baseSub": {
            "state": "enabled",
            "rollout": { "steps": [{ "percent": 10 }] }
        }
    }
}
`;

function workspace() {
    /** @type {Record<string, string>} */
    const files = { 'features/shared-feature.json': SHARED };
    for (const platform of PLATFORMS)
        files[`overrides/${platform}-override.json`] = { ios: IOS, extension: EXTENSION }[platform] ?? OTHER_PLATFORMS;
    return new Workspace(
        (file) => {
            if (files[file] === undefined) throw new Error(`No fixture for ${file}`);
            return files[file];
        },
        { sharedFeature: 'features/shared-feature.json' },
    );
}

/** @typedef {import('../scripts/apply-flag-requests.mjs').FlagRequest} FlagRequest */

/** @param {Partial<FlagRequest>} fields */
const rollout = (fields) => /** @type {FlagRequest} */ ({ platform: 'ios', feature: 'aiChat', change: 'rollout', percent: 25, ...fields });

/** @param {Partial<FlagRequest>} fields */
const disable = (fields) => /** @type {FlagRequest} */ ({ platform: 'ios', feature: 'aiChat', change: 'disable', ...fields });

/** @param {Partial<FlagRequest>} fields */
const add = (fields) =>
    /** @type {FlagRequest} */ ({
        platform: 'ios',
        feature: 'aiChat',
        subfeature: 'brandNew',
        change: 'add',
        state: 'internal',
        ...fields,
    });

/** @param {Workspace} ws @param {string} slot */
const sub = (ws, slot) => ws.parse('overrides/ios-override.json').features.aiChat.features[slot];

describe('apply-flag-requests', () => {
    describe('parseRequest', () => {
        const valid = { platform: 'ios', feature: 'aiChat', subfeature: 'rolling', change: 'rollout', percent: 25 };
        const parse = (/** @type {unknown} */ value, file = 'flag-requests/r.json') =>
            parseRequest(typeof value === 'string' ? value : JSON.stringify(value), file);

        it('accepts each kind of request', () => {
            expect(parse(valid)).to.deep.equal(valid);
            expect(parse({ ...valid, minSupportedVersion: '7.300.0' }).minSupportedVersion).to.equal('7.300.0');
            expect(parse({ platform: 'android', feature: 'a', subfeature: 'b', change: 'disable' }).change).to.equal('disable');
            const androidAdd = {
                ...valid,
                platform: 'android',
                change: 'add',
                state: 'enabled',
                percent: 10,
                minSupportedVersion: 52700000,
                description: 'x',
            };
            expect(parse(androidAdd)).to.deep.equal(androidAdd);
        });

        it('refuses anything else', () => {
            expect(() => parse(valid, 'flag-requests/r.jsonc')).to.throw('must end in .json');
            expect(() => parse('{')).to.throw('not valid JSON');
            expect(() =>
                parse([
                    valid,
                ]),
            ).to.throw('JSON object');
            expect(() => parse({ ...valid, change: 'enable' })).to.throw('change must be rollout, disable or add');
            expect(() =>
                parse({
                    ...valid,
                    change: [
                        'rollout',
                    ],
                }),
            ).to.throw('change must be rollout, disable or add');
            expect(() => parse({ ...valid, foo: 1 })).to.throw('change "rollout" doesn\'t take foo');
            expect(() => parse({ ...valid, state: 'enabled' })).to.throw("doesn't take state");
            expect(() => parse({ ...valid, change: 'disable' })).to.throw('change "disable" doesn\'t take percent');
            expect(() => parse({ ...valid, platform: 'linux' })).to.throw('platform must be');
            expect(() => parse({ ...valid, feature: '../x' })).to.throw('feature must be');
            expect(() => parse({ ...valid, subfeature: undefined })).to.throw('subfeature must be');
            expect(() => parse({ ...valid, percent: 0 })).to.throw('above 0');
            expect(() => parse({ ...valid, percent: '25' })).to.throw('above 0');
            expect(() => parse({ ...valid, minSupportedVersion: '7.300' + '.0.0.1' })).to.throw('a version like 7.220.0');
            expect(() => parse({ ...valid, minSupportedVersion: 52700000 })).to.throw('a version like 7.220.0');
            expect(() => parse({ ...valid, platform: 'android', minSupportedVersion: '7.300.0' })).to.throw('a build number');
            expect(() => parse({ ...valid, change: 'add', state: 'on' })).to.throw('state must be');
            expect(() => parse({ ...valid, change: 'add', state: 'internal' })).to.throw('only with state "enabled"');
            expect(() => parse({ ...valid, change: 'add', state: 'enabled', description: 'x'.repeat(301) })).to.throw('description');
        });
    });

    describe('rollout', () => {
        it('appends a step and keeps the rest of the file', () => {
            const ws = workspace();
            expect(applyRequest(ws, rollout({ subfeature: 'rolling' }))).to.equal('ios: aiChat.rolling raised to 25% (was 10%)');
            expect(sub(ws, 'rolling')).to.deep.equal({
                state: 'enabled',
                minSupportedVersion: '7.200.0',
                rollout: {
                    steps: [
                        { percent: 10 },
                        { percent: 25 },
                    ],
                },
            });
            expect(ws.read('overrides/ios-override.json')).to.contain('// comments stay');
            expect([
                ...ws.changed,
            ]).to.deep.equal([
                'overrides/ios-override.json',
            ]);
        });

        it('enables an internal sub-feature only with a higher minSupportedVersion', () => {
            const ws = workspace();
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalWithSteps' }))).to.throw(
                'needs a higher minSupportedVersion than 7.200.0',
            );
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalWithSteps', minSupportedVersion: '7.200.0' }))).to.throw(
                'must be above 7.200.0',
            );
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalWithSteps', minSupportedVersion: '1.300.0' }))).to.throw(
                "can't be compared",
            );
            expect(applyRequest(ws, rollout({ subfeature: 'internalWithSteps', percent: 20, minSupportedVersion: '7.210.0' }))).to.equal(
                'ios: aiChat.internalWithSteps enabled from 7.210.0 at 20% (was internal, 5%)',
            );
            expect(sub(ws, 'internalWithSteps')).to.deep.equal({
                state: 'enabled',
                minSupportedVersion: '7.210.0',
                rollout: {
                    steps: [
                        { percent: 5 },
                        { percent: 20 },
                    ],
                },
            });
        });

        it("keeps an enabled sub-feature at least at the parent's minimum", () => {
            const ws = workspace();
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalLow', minSupportedVersion: '7.120.0' }))).to.throw(
                "below aiChat's 7.155.0",
            );
            expect(applyRequest(ws, rollout({ subfeature: 'internalLow', minSupportedVersion: '7.160.0' }))).to.contain(
                'enabled from 7.160.0',
            );
        });

        it('rejects an unknown change', () => {
            expect(() =>
                applyRequest(
                    workspace(),
                    /** @type {any} */ (
                        rollout({
                            subfeature: 'rolling',
                            change: [
                                'rollout',
                            ],
                        })
                    ),
                ),
            ).to.throw('unknown change');
        });

        it('enables an internal sub-feature at its current percent without a new step', () => {
            const ws = workspace();
            expect(applyRequest(ws, rollout({ subfeature: 'internalWithSteps', percent: 5, minSupportedVersion: '7.210.0' }))).to.equal(
                'ios: aiChat.internalWithSteps enabled from 7.210.0 at 5% (was internal, 5%)',
            );
            expect(sub(ws, 'internalWithSteps').rollout.steps).to.deep.equal([
                { percent: 5 },
            ]);
        });

        it('gates an internal sub-feature without its own version above the parent', () => {
            const ws = workspace();
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalOnly' }))).to.throw(
                'needs a higher minSupportedVersion than 7.155.0',
            );
            expect(() => applyRequest(ws, rollout({ subfeature: 'internalOnly', minSupportedVersion: '7.100.0' }))).to.throw(
                'must be above 7.155.0',
            );
            expect(applyRequest(ws, rollout({ subfeature: 'internalOnly', percent: 1, minSupportedVersion: '7.220.0' }))).to.equal(
                'ios: aiChat.internalOnly enabled from 7.220.0 at 1% (was internal, no rollout)',
            );
            expect(sub(ws, 'internalOnly')).to.deep.equal({
                state: 'enabled',
                rollout: {
                    steps: [
                        { percent: 1 },
                    ],
                },
                minSupportedVersion: '7.220.0',
            });
        });

        it('refuses changes that would do nothing or need a person', () => {
            const ws = workspace();
            expect(() => applyRequest(ws, rollout({ subfeature: 'rolling', percent: 10 }))).to.throw('already at 10%');
            expect(() => applyRequest(ws, rollout({ subfeature: 'rolling', percent: 5 }))).to.throw(
                'lowering a rollout needs a manual edit',
            );
            expect(() => applyRequest(ws, rollout({ subfeature: 'rolling', minSupportedVersion: '7.300.0' }))).to.throw(
                'change its minSupportedVersion by hand',
            );
            expect(() => applyRequest(ws, rollout({ subfeature: 'everyone' }))).to.throw('already reaches every user');
            expect(() => applyRequest(ws, rollout({ subfeature: 'off' }))).to.throw('turn it back on by hand');
            expect(() => applyRequest(ws, rollout({ subfeature: 'noState' }))).to.throw('has no state of its own');
            expect(() => applyRequest(ws, rollout({ subfeature: 'missing' }))).to.throw('use change "add"');
            expect(() => applyRequest(ws, rollout({ feature: 'sharedFeature', subfeature: 'baseSub' }))).to.throw('change it by hand');
            expect(ws.changed.size).to.equal(0);
        });
    });

    describe('disable', () => {
        it('disables a sub-feature and keeps its steps', () => {
            const ws = workspace();
            expect(applyRequest(ws, disable({ subfeature: 'rolling' }))).to.equal('ios: aiChat.rolling disabled (was enabled)');
            expect(sub(ws, 'rolling').state).to.equal('disabled');
            expect(sub(ws, 'rolling').rollout.steps).to.deep.equal([
                { percent: 10 },
            ]);
            expect(() => applyRequest(ws, disable({ subfeature: 'off' }))).to.throw('already disabled');
            expect(() => applyRequest(ws, disable({ subfeature: 'noState' }))).to.throw('has no state of its own');
        });
    });

    describe('add', () => {
        it('adds a sub-feature next to the existing ones', () => {
            const ws = workspace();
            expect(applyRequest(ws, add({ state: 'enabled', percent: 1, minSupportedVersion: '7.220.0', description: 'Test' }))).to.equal(
                'ios: aiChat.brandNew added, enabled for 1% from 7.220.0',
            );
            expect(sub(ws, 'brandNew')).to.deep.equal({
                state: 'enabled',
                description: 'Test',
                minSupportedVersion: '7.220.0',
                rollout: {
                    steps: [
                        { percent: 1 },
                    ],
                },
            });
            expect(sub(ws, 'rolling').state).to.equal('enabled');
        });

        it('gates it at least as high as the parent', () => {
            const ws = workspace();
            expect(applyRequest(ws, add({ subfeature: 'other' }))).to.equal(
                "ios: aiChat.other added, internal from 7.155.0 (aiChat's minimum)",
            );
            expect(sub(ws, 'other')).to.deep.equal({ state: 'internal', minSupportedVersion: '7.155.0' });
            expect(() => applyRequest(ws, add({ subfeature: 'low', minSupportedVersion: '7.100.0' }))).to.throw("below aiChat's 7.155.0");
        });

        it('compares extension versions across years', () => {
            expect(applyRequest(workspace(), add({ platform: 'extension', minSupportedVersion: '2026.12.1' }))).to.equal(
                'extension: aiChat.brandNew added, internal from 2026.12.1',
            );
            expect(() => applyRequest(workspace(), add({ platform: 'extension', minSupportedVersion: '2024.1.1' }))).to.throw(
                "below aiChat's 2025.7.23",
            );
        });

        it('warns when Windows rounds the percent down', () => {
            expect(applyRequest(workspace(), add({ platform: 'windows', state: 'enabled', percent: 0.5 }))).to.contain(
                'Windows enrols rollouts by a whole percent',
            );
        });

        it('refuses experiments, existing sub-features and unsafe parents', () => {
            expect(() => applyRequest(workspace(), add({ feature: 'contentScopeExperiments' }))).to.throw('experiment.mjs create');
            expect(() => applyRequest(workspace(), add({ subfeature: 'rolling' }))).to.throw('already exists');
            expect(() => applyRequest(workspace(), add({ feature: 'sharedFeature' }))).to.throw('would hide the subfeatures');
            expect(() => applyRequest(workspace(), add({ feature: 'notThere' }))).to.throw('add it before adding subfeatures');
        });
    });

    describe('on the real repository', () => {
        /** The first iOS feature with its own sub-feature list, so new ones can be added under it */
        function iosParent(/** @type {Workspace} */ ws) {
            const [
                feature,
                config,
            ] = /** @type {[string, any]} */ (
                Object.entries(ws.parse('overrides/ios-override.json').features).find(
                    ([
                        ,
                        f,
                    ]) => Object.keys(f.features ?? {}).length > 0,
                )
            );
            return { feature, version: /** @type {string | undefined} */ (config.minSupportedVersion) };
        }

        /** A version one minor step above `version` */
        const nextVersion = (/** @type {string | undefined} */ version) => {
            const [
                major = '7',
                minor = '0',
            ] = (version ?? '').split('.');
            return `${major}.${Number(minor) + 1}.0`;
        };

        it('builds a valid iOS config with every kind of request applied', async function () {
            this.timeout(120000);
            const ws = Workspace.fromRepository();
            const { feature, version } = iosParent(ws);
            const bumped = nextVersion(version);
            const request = (/** @type {Partial<FlagRequest>} */ fields) =>
                /** @type {FlagRequest} */ ({ platform: 'ios', feature, ...fields });

            // Arrange each starting state explicitly with the script itself, then change it
            for (const [
                subfeature,
                state,
            ] of [
                [
                    'testInternal',
                    'internal',
                ],
                [
                    'testRolling',
                    'enabled',
                ],
                [
                    'testOff',
                    'enabled',
                ],
            ]) {
                applyRequest(ws, request({ subfeature, change: 'add', state, ...(state === 'enabled' ? { percent: 5 } : {}) }));
            }
            applyRequest(ws, request({ subfeature: 'testNew', change: 'add', state: 'enabled', percent: 1 }));
            applyRequest(ws, request({ subfeature: 'testInternal', change: 'rollout', percent: 10, minSupportedVersion: bumped }));
            applyRequest(ws, request({ subfeature: 'testRolling', change: 'rollout', percent: 25 }));
            applyRequest(ws, request({ subfeature: 'testOff', change: 'disable' }));

            const built = (
                await buildConfigs(copyWorkingTree(ws.pending()), [
                    'ios',
                ])
            ).get('ios');
            const validate = createValidator('CurrentGenericConfig');
            expect(validate(built)).to.equal(true, formatErrors(validate.errors));

            const subfeatures = built.features[feature].features;
            expect(subfeatures.testInternal).to.deep.include({
                state: 'enabled',
                minSupportedVersion: bumped,
                rollout: {
                    steps: [
                        { percent: 10 },
                    ],
                },
            });
            expect(subfeatures.testRolling).to.deep.include({
                state: 'enabled',
                rollout: {
                    steps: [
                        { percent: 5 },
                        { percent: 25 },
                    ],
                },
            });
            expect(subfeatures.testOff.state).to.equal('disabled');
            expect(subfeatures.testNew).to.deep.include({
                state: 'enabled',
                rollout: {
                    steps: [
                        { percent: 1 },
                    ],
                },
            });
            for (const name of [
                'testInternal',
                'testRolling',
                'testOff',
                'testNew',
            ])
                expect(subfeatures[name].minSupportedVersion, name).to.equal(name === 'testInternal' ? bumped : version);
        });
    });

    it('no flag requests are left in the repository', () => {
        expect(
            requestFiles(ROOT),
            'apply-flag-requests.yml applies and deletes these on PRs from branches in this repository (not forks); see its run and comment on the PR',
        ).to.deep.equal([]);
    });
});
