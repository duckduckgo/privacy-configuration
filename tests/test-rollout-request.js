import { expect } from 'chai';
import { buildPlan } from '../.github/scripts/rollout-request.mjs';

/** @type {import('../.github/scripts/rollout-request.mjs').RolloutRequest} */
const RAISE = {
    platform: 'ios',
    feature: 'iOSBrowserConfig',
    subfeature: 'launchBackgroundTask',
    operation: 'rollout',
    percent: '75',
    requester: 'octo-cat',
    runId: '123456-2',
    runUrl: 'https://github.com/duckduckgo/privacy-configuration/actions/runs/123456',
};
const DISABLE = { ...RAISE, operation: 'disable', percent: '' };

describe('buildPlan', () => {
    it('plans a raise', () => {
        const plan = buildPlan(RAISE);
        expect(plan.argv).to.deep.equal([
            'rollout',
            'launchBackgroundTask',
            '--parent',
            'iOSBrowserConfig',
            '--platforms',
            'ios',
            '--percent',
            '75',
        ]);
        expect(plan.title).to.equal('ios: roll out iOSBrowserConfig.launchBackgroundTask to 75%');
        expect(plan.branch).to.equal('rollout/ios/iOSBrowserConfig/launchBackgroundTask-rollout-123456-2');
        expect(plan.body).to.include('@octo-cat');
        expect(plan.body).to.include(RAISE.runUrl);
        expect(plan.body).to.include(
            'node scripts/experiment.mjs rollout launchBackgroundTask --parent iOSBrowserConfig --platforms ios --percent 75',
        );
        expect(plan.body).to.include('dax approves it');
    });

    it('accepts a decimal percent', () => {
        const plan = buildPlan({ ...RAISE, percent: '0.5' });
        expect(plan.argv.at(-1)).to.equal('0.5');
        expect(plan.title).to.equal('ios: roll out iOSBrowserConfig.launchBackgroundTask to 0.5%');
    });

    it('plans a disable', () => {
        const plan = buildPlan(DISABLE);
        expect(plan.argv).to.deep.equal([
            'disable',
            'launchBackgroundTask',
            '--parent',
            'iOSBrowserConfig',
            '--platforms',
            'ios',
        ]);
        expect(plan.title).to.equal('ios: disable iOSBrowserConfig.launchBackgroundTask');
        expect(plan.branch).to.equal('rollout/ios/iOSBrowserConfig/launchBackgroundTask-disable-123456-2');
        expect(plan.body).to.include('needs a human review');
    });

    it('never allows a decrease', () => {
        expect(buildPlan(RAISE).argv).to.not.include('--allow-decrease');
        expect(buildPlan(DISABLE).argv).to.not.include('--allow-decrease');
    });

    const rejected = {
        'an unknown platform': { ...RAISE, platform: 'linux' },
        'a feature with a shell metacharacter': { ...RAISE, feature: 'a;rm' },
        'a subfeature with a shell metacharacter': { ...RAISE, subfeature: 'x$(id)' },
        'a rollout with no percent': { ...RAISE, percent: '' },
        'a rollout to 0%': { ...RAISE, percent: '0' },
        'a rollout to 101%': { ...RAISE, percent: '101' },
        'a rollout to a non-number': { ...RAISE, percent: 'abc' },
        'a rollout to a hex percent': { ...RAISE, percent: '0x10' },
        'a disable with a percent': { ...DISABLE, percent: '50' },
        'an unknown operation': { ...RAISE, operation: 'enable' },
        'a requester that is not a login': { ...RAISE, requester: 'a b' },
        'a run id that is not a number': { ...RAISE, runId: '1/../x' },
        'a run id with no attempt': { ...RAISE, runId: '123456' },
    };
    for (const [
        name,
        request,
    ] of Object.entries(rejected)) {
        it(`rejects ${name}`, () => {
            expect(() => buildPlan(request)).to.throw(Error);
        });
    }
});
