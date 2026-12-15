import { expect } from 'chai';
import { PLATFORMS } from '../scripts/config-conditions.mjs';
import { ROOT, Workspace } from '../scripts/config-files.mjs';
import { applyRequest, parseRequest, requestFiles } from '../scripts/apply-flag-requests.mjs';

const IOS = `{
    "features": {
        // comments stay
        "sharedFeature": {
            "state": "enabled"
        },
        "aiChat": {
            "state": "enabled",
            "features": {
                "internalOnly": {
                    "state": "internal"
                },
                "internalWithSteps": {
                    "state": "internal",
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
                }
            }
        }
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
        files[`overrides/${platform}-override.json`] = platform === 'ios' ? IOS : '{\n    "features": { "sharedFeature": {} }\n}\n';
    return new Workspace(
        (file) => {
            if (files[file] === undefined) throw new Error(`No fixture for ${file}`);
            return files[file];
        },
        { sharedFeature: 'features/shared-feature.json' },
    );
}

/** @param {Partial<import('../scripts/apply-flag-requests.mjs').FlagRequest>} fields */
const request = (fields) =>
    /** @type {import('../scripts/apply-flag-requests.mjs').FlagRequest} */ ({
        platform: 'ios',
        feature: 'aiChat',
        change: 'rollout',
        percent: 25,
        ...fields,
    });

/** @param {Workspace} ws @param {string} slot */
const sub = (ws, slot) => ws.parse('overrides/ios-override.json').features.aiChat.features[slot];

describe('apply-flag-requests', () => {
    describe('parseRequest', () => {
        const valid = { platform: 'ios', feature: 'aiChat', subfeature: 'rolling', change: 'rollout', percent: 25 };

        it('accepts a rollout and a disable request', () => {
            expect(parseRequest(JSON.stringify(valid), 'r.json')).to.deep.equal(valid);
            expect(parseRequest('{"platform":"macos","feature":"a","subfeature":"b","change":"disable"}', 'r.json').change).to.equal(
                'disable',
            );
        });

        it('refuses anything else', () => {
            const bad = (/** @type {unknown} */ value) => () =>
                parseRequest(typeof value === 'string' ? value : JSON.stringify(value), 'r.json');
            expect(bad('{')).to.throw('not valid JSON');
            expect(
                bad([
                    valid,
                ]),
            ).to.throw('JSON object');
            expect(bad({ ...valid, foo: 1 })).to.throw('unknown keys: foo');
            expect(bad({ ...valid, platform: 'linux' })).to.throw('platform must be');
            expect(bad({ ...valid, feature: '../x' })).to.throw('feature must be');
            expect(bad({ ...valid, subfeature: undefined })).to.throw('subfeature must be');
            expect(bad({ ...valid, percent: 0 })).to.throw('above 0');
            expect(bad({ ...valid, percent: 101 })).to.throw('at most 100');
            expect(bad({ ...valid, percent: '25' })).to.throw('above 0');
            expect(bad({ ...valid, change: 'disable' })).to.throw('takes no percent');
            expect(bad({ ...valid, change: 'enable' })).to.throw('rollout, disable or add');
        });
    });

    describe('applyRequest', () => {
        it('appends a rollout step and keeps the rest of the file', () => {
            const ws = workspace();
            expect(applyRequest(ws, request({ subfeature: 'rolling' }))).to.equal('ios: aiChat.rolling raised to 25% (was 10%)');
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

        it('starts a rollout for an internal sub-feature', () => {
            const ws = workspace();
            expect(applyRequest(ws, request({ subfeature: 'internalOnly', percent: 1 }))).to.contain('was internal only');
            expect(sub(ws, 'internalOnly')).to.deep.equal({
                state: 'enabled',
                rollout: {
                    steps: [
                        { percent: 1 },
                    ],
                },
            });
        });

        it('enables an internal sub-feature that already has steps', () => {
            const ws = workspace();
            applyRequest(ws, request({ subfeature: 'internalWithSteps', percent: 20 }));
            expect(sub(ws, 'internalWithSteps')).to.deep.equal({
                state: 'enabled',
                rollout: {
                    steps: [
                        { percent: 5 },
                        { percent: 20 },
                    ],
                },
            });
        });

        it('disables a sub-feature', () => {
            const ws = workspace();
            expect(applyRequest(ws, request({ subfeature: 'rolling', change: 'disable', percent: undefined }))).to.equal(
                'ios: aiChat.rolling disabled (was enabled)',
            );
            expect(sub(ws, 'rolling').state).to.equal('disabled');
            expect(sub(ws, 'rolling').rollout.steps).to.deep.equal([
                { percent: 10 },
            ]);
        });

        it('refuses changes that would do nothing or need a person', () => {
            const ws = workspace();
            expect(() => applyRequest(ws, request({ subfeature: 'rolling', percent: 10 }))).to.throw('already at 10%');
            expect(() => applyRequest(ws, request({ subfeature: 'rolling', percent: 5 }))).to.throw('--allow-decrease');
            expect(() => applyRequest(ws, request({ subfeature: 'everyone' }))).to.throw('already reaches every user');
            expect(() => applyRequest(ws, request({ subfeature: 'off' }))).to.throw('turn it back on by hand');
            expect(() => applyRequest(ws, request({ subfeature: 'off', change: 'disable', percent: undefined }))).to.throw(
                'already disabled',
            );
            expect(() => applyRequest(ws, request({ subfeature: 'missing' }))).to.throw('not defined for ios');
            expect(() => applyRequest(ws, request({ feature: 'sharedFeature', subfeature: 'baseSub' }))).to.throw('change it by hand');
            expect(ws.changed.size).to.equal(0);
        });
    });

    describe('add', () => {
        /** @param {Partial<import('../scripts/apply-flag-requests.mjs').FlagRequest>} fields */
        const add = (fields) => request({ change: 'add', percent: undefined, subfeature: 'brandNew', state: 'internal', ...fields });

        it('parses only valid add requests', () => {
            const base = { platform: 'ios', feature: 'aiChat', subfeature: 'brandNew', change: 'add' };
            const bad = (/** @type {object} */ fields) => () => parseRequest(JSON.stringify({ ...base, ...fields }), 'r.json');
            expect(bad({ state: 'internal', minSupportedVersion: '7.220.0', description: 'x' })).not.to.throw();
            expect(bad({ state: 'enabled', percent: 10 })).not.to.throw();
            expect(bad({ state: 'on' })).to.throw('state must be');
            expect(bad({ state: 'internal', percent: 10 })).to.throw('only with state "enabled"');
            expect(bad({ state: 'internal', minSupportedVersion: '7.220' + '.0.0.1' })).to.throw('minSupportedVersion');
            expect(bad({ state: 'internal', description: 'x'.repeat(301) })).to.throw('description');
            expect(() => parseRequest(JSON.stringify({ ...base, change: 'disable', state: 'internal' }), 'r.json')).to.throw(
                'only go with change "add"',
            );
        });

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
            expect(applyRequest(ws, add({ subfeature: 'other' }))).to.equal('ios: aiChat.other added, internal');
        });

        it('refuses an existing sub-feature or one that would hide the base ones', () => {
            expect(() => applyRequest(workspace(), add({ subfeature: 'rolling' }))).to.throw('already exists');
            expect(() => applyRequest(workspace(), add({ feature: 'sharedFeature' }))).to.throw('would hide the subfeatures');
            expect(() => applyRequest(workspace(), add({ feature: 'notThere' }))).to.throw('add it before adding subfeatures');
            expect(() => applyRequest(workspace(), request({ subfeature: 'brandNew' }))).to.throw('use change "add"');
        });
    });

    it('no flag requests are left in the repository', () => {
        expect(requestFiles(ROOT), 'apply-flag-requests.yml applies and deletes these; see its run on the PR').to.deep.equal([]);
    });
});
