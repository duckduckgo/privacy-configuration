// Turns the Rollout workflow's inputs into an experiment.mjs command and the pull request that carries its edit.
import { execFileSync } from 'child_process';
import { appendFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { PLATFORMS } from '../../scripts/config-conditions.mjs';

/**
 * Every field is a string as it arrives from a workflow input.
 * @typedef {object} RolloutRequest
 * @property {string} platform
 * @property {string} feature - parent feature key, such as iOSBrowserConfig
 * @property {string} subfeature
 * @property {string} operation - rollout or disable
 * @property {string} percent - required for rollout, empty for disable
 * @property {string} requester - GitHub login of the person who ran the workflow
 * @property {string} runId - run id and attempt, such as 123456-1, which make the branch name unique
 * @property {string} runUrl
 *
 * @typedef {{ argv: string[], branch: string, title: string, body: string }} Plan
 */

const KEY = /^[A-Za-z][A-Za-z0-9_]*$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const PERCENT = /^\d+(?:\.\d+)?$/;

/**
 * @param {RolloutRequest} request
 * @returns {Plan}
 */
export function buildPlan({ platform, feature, subfeature, operation, percent, requester, runId, runUrl }) {
    if (!PLATFORMS.includes(/** @type {import('../../scripts/config-conditions.mjs').Platform} */ (platform)))
        throw new Error(`Unknown platform: ${platform}. Use one of ${PLATFORMS.join(', ')}`);
    if (!KEY.test(feature)) throw new Error(`Feature must be a key of letters, digits and underscores: ${feature}`);
    if (!KEY.test(subfeature)) throw new Error(`Subfeature must be a key of letters, digits and underscores: ${subfeature}`);
    if (!LOGIN.test(requester)) throw new Error(`Requester is not a GitHub login: ${requester}`);
    if (!/^\d+-\d+$/.test(runId)) throw new Error(`Run id must be <run id>-<attempt>: ${runId}`);

    const target = `${feature}.${subfeature}`;
    let argv;
    let title;
    let review;
    if (operation === 'rollout') {
        const value = Number(percent);
        if (!PERCENT.test(percent) || value <= 0 || value > 100)
            throw new Error(`Rollout needs a percent above 0 and at most 100, got: ${percent || '(empty)'}`);
        argv = [
            'rollout',
            subfeature,
            '--parent',
            feature,
            '--platforms',
            platform,
            '--percent',
            String(value),
        ];
        title = `${platform}: roll out ${target} to ${value}%`;
        review = 'This raise appends one rollout step, so dax approves it when the checks pass.';
    } else if (operation === 'disable') {
        if (percent !== '') throw new Error(`Disable takes no percent, got: ${percent}`);
        argv = [
            'disable',
            subfeature,
            '--parent',
            feature,
            '--platforms',
            platform,
        ];
        title = `${platform}: disable ${target}`;
        review = 'Disabling a subfeature needs a human review. dax does not approve it.';
    } else {
        throw new Error(`Operation must be rollout or disable, got: ${operation}`);
    }

    const body = [
        `Requested by @${requester} through the [Rollout workflow](${runUrl}).`,
        '',
        'The workflow ran this command on the latest `main`:',
        '',
        '```sh',
        `node scripts/experiment.mjs ${argv.join(' ')}`,
        '```',
        '',
        review,
        '',
    ].join('\n');
    return { argv, branch: `rollout/${platform}/${feature}/${subfeature}-${operation}-${runId}`, title, body };
}

/** Reads the request from the environment, edits the config through experiment.mjs, and writes the PR details. */
function main() {
    const env = process.env;
    if (!env.GITHUB_OUTPUT || !env.PR_BODY_FILE) throw new Error('GITHUB_OUTPUT and PR_BODY_FILE must be set');
    const plan = buildPlan({
        platform: env.PLATFORM ?? '',
        feature: env.FEATURE ?? '',
        subfeature: env.SUBFEATURE ?? '',
        operation: env.OPERATION ?? '',
        percent: env.PERCENT ?? '',
        requester: env.REQUESTER ?? '',
        runId: env.RUN_ID ?? '',
        runUrl: env.RUN_URL ?? '',
    });
    console.log(`Running: node scripts/experiment.mjs ${plan.argv.join(' ')}`);
    try {
        execFileSync(
            process.execPath,
            [
                'scripts/experiment.mjs',
                ...plan.argv,
            ],
            { stdio: 'inherit' },
        );
    } catch {
        // experiment.mjs has already printed why it refused.
        process.exit(1);
    }
    appendFileSync(env.GITHUB_OUTPUT, `branch=${plan.branch}\ntitle=${plan.title}\n`);
    writeFileSync(env.PR_BODY_FILE, plan.body);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    try {
        main();
    } catch (error) {
        console.error(/** @type {Error} */ (error).message);
        process.exit(1);
    }
}
