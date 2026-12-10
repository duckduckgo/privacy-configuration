// What dax may approve with no human, shared by auto-respond-pr.yml and approvers.yml so the two cannot disagree.
import fs from 'fs';
import path from 'path';
import { DAX, parseOwnersFile, isAutoApprovable } from './approvers.mjs';

/**
 * @typedef {import('@octokit/rest').Octokit} Octokit
 * @typedef {import('./approvers.mjs').Review} Review
 * @typedef {{ repo: { owner: string, repo: string }, payload: { pull_request?: { number: number, changed_files?: number, head: { sha: string } } } }} Context
 */

// The PR files API lists at most this many files, however it is paged.
const FILES_API_LIMIT = 3000;

/**
 * Every path a PR touches, including the old path of a rename, and whether the API listed them all.
 * @param {Octokit} github
 * @param {{ owner: string, repo: string, pullNumber: number, changedFiles: number }} pull
 * @returns {Promise<{ paths: string[], complete: boolean }>}
 */
export async function listPullFiles(github, { owner, repo, pullNumber, changedFiles }) {
    const changed = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number: pullNumber, per_page: 100 });
    /** @type {Set<string>} */
    const paths = new Set();
    for (const file of changed) {
        paths.add(file.filename);
        if (file.previous_filename) paths.add(file.previous_filename);
    }
    return {
        paths: [
            ...paths,
        ],
        complete: changed.length === changedFiles && changed.length < FILES_API_LIMIT,
    };
}

/**
 * Paths that stop dax approving with no human.
 * @param {import('./approvers.mjs').OwnersRule[]} approverRules
 * @param {string[]} paths
 */
export function filesBlockingAutoApproval(approverRules, paths) {
    return paths.filter((file) => !isAutoApprovable(approverRules, file));
}

/**
 * Whether dax has approved the head, or had that approval dismissed by approvers.yml, so it must not approve again.
 * @param {Review[]} reviews
 * @param {string} headSha
 */
export function daxHandledHead(reviews, headSha) {
    return reviews.some(
        (review) =>
            review.user?.login.toLowerCase() === DAX &&
            [
                'APPROVED',
                'DISMISSED',
            ].includes(review.state) &&
            review.commit_id === headSha,
    );
}

/**
 * For auto-respond-pr.yml: true when every file in the PR is one dax may approve alone.
 * @param {{ github: Octokit, context: Context, workspace: string }} options
 */
export async function checkAutoApprovalFiles({ github, context, workspace }) {
    const pr = context.payload.pull_request;
    if (!pr) throw new Error('Run on a pull_request event');
    const { owner, repo } = context.repo;
    const { data } = await github.rest.pulls.get({ owner, repo, pull_number: pr.number });
    const { paths, complete } = await listPullFiles(github, { owner, repo, pullNumber: pr.number, changedFiles: data.changed_files });
    console.log(`Changed files:\n${paths.join('\n')}`);
    if (!complete) {
        console.log(`❌ The API lists fewer files than the ${data.changed_files} this PR changes, so it cannot be auto-approved`);
        return false;
    }
    const approverRules = parseOwnersFile(fs.readFileSync(path.join(workspace, '.github/APPROVERS'), 'utf8'));
    const blocking = filesBlockingAutoApproval(approverRules, paths);
    if (blocking.length) {
        console.log(`❌ Only JSON files on a @daxtheduck line in .github/APPROVERS can be auto-approved:\n${blocking.join('\n')}`);
        return false;
    }
    console.log('✅ Every changed file can be auto-approved');
    return true;
}

/**
 * For auto-respond-pr.yml: true when dax has already approved the head or seen that approval dismissed.
 * @param {{ github: Octokit, context: Context }} options
 */
export async function checkDaxHandledHead({ github, context }) {
    const pr = context.payload.pull_request;
    if (!pr) throw new Error('Run on a pull_request event');
    const { owner, repo } = context.repo;
    /** @type {Review[]} */
    const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: pr.number, per_page: 100 });
    const handled = daxHandledHead(reviews, pr.head.sha);
    console.log(`dax already approved this head, or had that approval dismissed: ${handled}`);
    return handled;
}
