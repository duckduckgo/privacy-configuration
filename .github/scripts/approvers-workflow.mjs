// Run by .github/workflows/approvers.yml: approve as dax on behalf of the owners in .github/APPROVERS, or request one of them.
import fs from 'fs';
import path from 'path';
import {
    DAX,
    BOT_ACCOUNTS,
    ON_BEHALF_MARKER,
    REBASED_MARKER,
    parseOwnersFile,
    filesNeedingApprovers,
    ownersToResolve,
    approversOfCommit,
    isAutoApprovable,
    latestReviewStates,
    uncoveredFiles,
    pickReviewers,
    parseDenyList,
    earlierApprovals,
    pushDismissedApprovals,
} from './approvers.mjs';
import { listPullFiles } from './auto-approval.mjs';

/**
 * @typedef {import('@octokit/rest').Octokit} Octokit
 * @typedef {{ warning(message: string): void, error(message: string): void, setFailed(message: string): void }} Core
 * @typedef {{ head_sha: string, pull_requests: { number: number }[] }} WorkflowRun
 * @typedef {{ repo: { owner: string, repo: string }, payload: { workflow_run?: WorkflowRun } }} Context
 * @typedef {import('./approvers.mjs').MembersOf} MembersOf
 */

/** @param {unknown} error */
const statusOf = (error) => (error && typeof error === 'object' && 'status' in error ? error.status : undefined);

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Reads team members to use when the token cannot list a team, as JSON: { "@org/team": ["login", ...] }.
 * A stopgap until the token can read team membership; the live list wins whenever it can be read.
 * @param {string | undefined} value
 * @param {Core} core
 * @returns {Map<string, string[]>}
 */
export function parseTeamFallback(value, core) {
    /** @type {Map<string, string[]>} */
    const fallback = new Map();
    if (!value || !value.trim()) return fallback;
    let parsed;
    try {
        parsed = JSON.parse(value);
    } catch {
        // The message would quote the secret, so it is left out.
        core.warning('The team fallback is not valid JSON, so it is ignored');
        return fallback;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        core.warning('The team fallback is not a JSON object, so it is ignored');
        return fallback;
    }
    for (const [
        team,
        logins,
    ] of Object.entries(parsed)) {
        if (!Array.isArray(logins)) continue;
        fallback.set(
            team.toLowerCase(),
            logins.filter((login) => typeof login === 'string' && login).map((login) => login.toLowerCase()),
        );
    }
    return fallback;
}

/**
 * The PRs a run handles: those of the Auto Respond to PR run, or in the hourly run every open PR that has settled.
 * @param {{ github: Octokit, context: Context }} options
 * @returns {Promise<number[]>}
 */
export async function pullNumbersToHandle({ github, context }) {
    const workflowRun = context.payload.workflow_run;
    // Empty for PRs from forks, which are not supported.
    if (workflowRun) return workflowRun.pull_requests.map((pr) => pr.number);
    // Leave PRs updated in the last half hour to the run after Auto Respond to PR, which may still auto-approve them.
    const settled = Date.now() - 30 * 60 * 1000;
    const open = await github.paginate(github.rest.pulls.list, { ...context.repo, state: 'open', per_page: 100 });
    return open.filter((pr) => !pr.draft && Date.parse(pr.updated_at) < settled).map((pr) => pr.number);
}

/**
 * Reads the approved commits that rebase-carry-over.mjs found each PR head only rebases, as JSON:
 * { "<pull number>": { "head": sha, "approved": [sha, ...] } }.
 * @param {string | undefined} value
 * @param {Core} core
 * @returns {Map<number, { head: string, approved: string[] }>}
 */
export function parseCarryOver(value, core) {
    /** @type {Map<number, { head: string, approved: string[] }>} */
    const carryOver = new Map();
    if (!value || !value.trim()) return carryOver;
    let parsed;
    try {
        parsed = JSON.parse(value);
    } catch {
        core.warning('The carried-over approvals are not valid JSON, so they are ignored');
        return carryOver;
    }
    for (const [
        number,
        entry,
    ] of Object.entries(parsed && typeof parsed === 'object' ? parsed : {})) {
        if (typeof entry?.head !== 'string' || !Array.isArray(entry.approved)) continue;
        carryOver.set(Number(number), {
            head: entry.head,
            approved: entry.approved.filter((/** @type {unknown} */ sha) => typeof sha === 'string'),
        });
    }
    return carryOver;
}

/**
 * @param {{ github: Octokit, context: Context, core: Core, workspace: string, denyList: string | undefined, teamFallback?: string, carryOver?: string, runUrl?: string }} options
 */
export async function run({ github, context, core, workspace, denyList, teamFallback, carryOver, runUrl }) {
    const { owner, repo } = context.repo;
    const workflowRun = context.payload.workflow_run;

    const codeownersRules = parseOwnersFile(fs.readFileSync(path.join(workspace, 'CODEOWNERS'), 'utf8'));
    const approverRules = parseOwnersFile(fs.readFileSync(path.join(workspace, '.github/APPROVERS'), 'utf8'));
    const denied = parseDenyList(denyList);
    const fallbackMembers = parseTeamFallback(teamFallback, core);
    const carriedOver = parseCarryOver(carryOver, core);

    /** @type {Map<string, string[]>} */
    const teamMembers = new Map();
    /** @type {Map<string, boolean>} */
    const writeAccess = new Map();
    /** @type {Map<string, number> | undefined} */
    let openRequests;

    /**
     * @param {string[]} owners
     * @returns {Promise<MembersOf>}
     */
    async function membersOfOwners(owners) {
        /** @type {MembersOf} */
        const membersOf = new Map();
        for (const entry of owners) {
            const [
                org,
                teamSlug,
            ] = entry.slice(1).split('/');
            if (!teamSlug) {
                membersOf.set(entry, [
                    org,
                ]);
                continue;
            }
            if (!teamMembers.has(entry)) {
                try {
                    const members = await github.paginate(github.rest.teams.listMembersInOrg, { org, team_slug: teamSlug, per_page: 100 });
                    teamMembers.set(
                        entry,
                        members.map((m) => m.login.toLowerCase()),
                    );
                } catch (error) {
                    const fallback = fallbackMembers.get(entry.toLowerCase());
                    if (statusOf(error) === 403 && fallback) {
                        // The token cannot read team membership, so use the list kept in the APPROVERS_TEAM_FALLBACK secret.
                        core.warning(`Cannot list ${entry}, using its ${fallback.length} members from the team fallback`);
                        teamMembers.set(entry, fallback);
                    } else {
                        if (statusOf(error) !== 404) throw error;
                        // A misspelt or deleted team in APPROVERS should not block the other owners.
                        core.warning(`${entry} in .github/APPROVERS was not found, fix or remove it`);
                        teamMembers.set(entry, []);
                    }
                }
            }
            membersOf.set(entry, teamMembers.get(entry) || []);
        }
        return membersOf;
    }

    // GitHub only counts code owner approvals from people with write access, so dax does the same.
    /** @param {string} login */
    async function canWrite(login) {
        if (!writeAccess.has(login)) {
            try {
                const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username: login });
                writeAccess.set(
                    login,
                    [
                        'admin',
                        'write',
                    ].includes(data.permission),
                );
            } catch (error) {
                if (statusOf(error) !== 404) throw error;
                writeAccess.set(login, false);
            }
        }
        return writeAccess.get(login) || false;
    }

    /** @param {string[]} logins */
    async function withWriteAccess(logins) {
        /** @type {string[]} */
        const allowed = [];
        for (const login of logins) {
            if (await canWrite(login)) allowed.push(login);
        }
        return allowed;
    }

    async function openRequestCounts() {
        if (!openRequests) {
            openRequests = new Map();
            const openPulls = await github.paginate(github.rest.pulls.list, { owner, repo, state: 'open', per_page: 100 });
            for (const open of openPulls) {
                for (const user of open.requested_reviewers || []) {
                    const login = user.login.toLowerCase();
                    openRequests.set(login, (openRequests.get(login) || 0) + 1);
                }
            }
        }
        return openRequests;
    }

    /** @param {number} pullNumber */
    async function handlePull(pullNumber) {
        const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: pullNumber });
        if (pr.state !== 'open' || pr.draft) {
            console.log(`#${pullNumber} is closed or a draft, skipping`);
            return;
        }
        // PRs from forks are not supported: dax never approves them or requests reviewers for them.
        if (pr.head.repo?.full_name !== `${owner}/${repo}`) {
            console.log(`#${pullNumber} comes from a fork, skipping`);
            return;
        }
        // A newer push has its own run, which decides for the new head.
        if (workflowRun && pr.head.sha !== workflowRun.head_sha) {
            console.log(`#${pullNumber} head moved to ${pr.head.sha}, skipping`);
            return;
        }

        const { paths, complete } = await listPullFiles(github, { owner, repo, pullNumber, changedFiles: pr.changed_files });
        // The files API has a limit, so a partial list may hide files dax must not approve.
        if (!complete) core.warning(`#${pullNumber} has more files than the API lists, so dax will not approve it`);

        const files = filesNeedingApprovers(codeownersRules, paths);
        if (!files.length) {
            console.log(`#${pullNumber} only touches human owned files, GitHub requests their owners`);
            return;
        }

        // GitHub does not let dax approve its own PR, so only the people CODEOWNERS names next to dax can.
        const daxOpened = pr.user.login.toLowerCase() === DAX;
        const rules = daxOpened ? codeownersRules : approverRules;
        const membersOf = await membersOfOwners(ownersToResolve(rules, files));

        // Whoever wrote or committed the head commit cannot approve it, like GitHub's rule for the most recent push.
        const { data: head } = await github.rest.repos.getCommit({ owner, repo, ref: pr.head.sha });
        const headPushers = [
            pr.user.login,
            head.author?.login,
            head.committer?.login,
        ]
            .filter((login) => typeof login === 'string' && login !== 'web-flow')
            .map((login) => String(login).toLowerCase());

        /** @type {import('./approvers.mjs').Review[]} */
        const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: pullNumber, per_page: 100 });
        const latest = latestReviewStates(reviews);
        const daxReview = latest.get(DAX);
        const daxApprovedHead = daxReview?.state === 'APPROVED' && daxReview.commit_id === pr.head.sha;
        const onBehalf = Boolean(daxReview?.body?.includes(ON_BEHALF_MARKER));
        /** @type {Awaited<ReturnType<typeof listEvents>> | undefined} */
        let events;
        const listEvents = () => github.paginate(github.rest.issues.listEvents, { owner, repo, issue_number: pullNumber, per_page: 100 });

        // Approvals of an earlier commit that the head only rebases, as found by the rebase-check job.
        // GitHub needs a person to approve human-owned files again after a push, so those PRs are left out.
        const carried = carriedOver.get(pullNumber);
        /** @type {Map<string, string>} */
        const rebasedFrom = new Map();
        if (carried?.head === pr.head.sha && files.length === paths.length) {
            events ??= await listEvents();
            for (const [
                login,
                commit,
            ] of earlierApprovals(reviews, pr.head.sha, headPushers, pushDismissedApprovals(events))) {
                if (carried.approved.includes(commit)) rebasedFrom.set(login, commit);
            }
        }
        const approvers = await withWriteAccess([
            ...approversOfCommit(reviews, pr.head.sha, headPushers),
            ...rebasedFrom.keys(),
        ]);

        if (complete && !uncoveredFiles(rules, membersOf, files, approvers).length) {
            if (daxOpened) {
                console.log(`#${pullNumber} approved by ${approvers.join(', ')}, code owners GitHub counts directly`);
                return;
            }
            if (daxApprovedHead) {
                console.log(`#${pullNumber} already approved by dax`);
                return;
            }
            const rebased = approvers
                .filter((login) => rebasedFrom.has(login))
                .map((login) => `@${login} approved ${rebasedFrom.get(login)}`);
            const rebasedNote = rebased.length
                ? `\n\n${rebased.join(' and ')}. This commit rebases ${rebased.length > 1 ? 'those commits' : 'it'} onto a newer base with the same build output and no changes to other files${runUrl ? ` ([check](${runUrl}))` : ''}.`
                : '';
            await github.rest.pulls.createReview({
                owner,
                repo,
                pull_number: pullNumber,
                commit_id: pr.head.sha,
                event: 'APPROVE',
                body: `Approved on behalf of ${approvers.map((login) => `@${login}`).join(', ')}, owners in [APPROVERS](https://github.com/${owner}/${repo}/blob/main/.github/APPROVERS).${rebasedNote}\n\n${ON_BEHALF_MARKER}${rebasedNote ? REBASED_MARKER : ''}`,
            });
            console.log(`#${pullNumber} approved on behalf of ${approvers.join(', ')}`);
            return;
        }

        // An auto-approval of the head stands only for files APPROVERS lets dax approve alone.
        if (complete && daxApprovedHead && !onBehalf && files.every((file) => isAutoApprovable(approverRules, file))) {
            console.log(`#${pullNumber} auto-approved by dax`);
            return;
        }
        // A carried-over approval stays until the rebase check has looked at this head, so a failed check does not undo it.
        if (daxApprovedHead && daxReview?.body?.includes(REBASED_MARKER) && carried?.head !== pr.head.sha) {
            console.log(`#${pullNumber}: the rebase check has no result for this head, so dax keeps its approval`);
            return;
        }
        if (daxReview?.state === 'APPROVED' && daxReview.id) {
            await github.rest.pulls.dismissReview({
                owner,
                repo,
                pull_number: pullNumber,
                review_id: daxReview.id,
                message: 'No owner in APPROVERS has approved the current commit.',
            });
            console.log(`#${pullNumber} dismissed dax approval of ${daxReview.commit_id}`);
        }

        // Any person already asked, or who has reviewed the head in any way, counts before asking someone new.
        // Bots are left out: CODEOWNERS makes GitHub request dax on every PR.
        const engaged = await withWriteAccess(
            [
                ...(pr.requested_reviewers || []).map((u) => u.login.toLowerCase()),
                ...reviews.filter((r) => r.user && r.commit_id === pr.head.sha).map((r) => (r.user ? r.user.login.toLowerCase() : '')),
            ].filter((login) => login && !headPushers.includes(login) && !BOT_ACCOUNTS.includes(login) && !login.endsWith('[bot]')),
        );
        const remaining = uncoveredFiles(rules, membersOf, files, [
            ...approvers,
            ...engaged,
        ]);
        if (!remaining.length) {
            console.log(`#${pullNumber} already has a suitable reviewer requested`);
            return;
        }

        events ??= await listEvents();
        // The hourly run only asks about PRs dax has not asked anyone about yet, so it never keeps asking new people.
        if (!workflowRun && events.some((event) => event.event === 'review_requested' && event.actor?.login.toLowerCase() === DAX)) {
            console.log(`#${pullNumber} already had a reviewer requested by dax`);
            return;
        }
        // Someone who removed their own review request has declined it, so dax does not ask them again on this PR.
        /** @type {string[]} */
        const declined = [];
        for (const event of events) {
            if (event.event !== 'review_request_removed' || !('requested_reviewer' in event)) continue;
            const actor = event.actor?.login.toLowerCase();
            if (actor && event.requested_reviewer?.login.toLowerCase() === actor) declined.push(actor);
        }

        const excluded = [
            ...headPushers,
            ...BOT_ACCOUNTS,
            ...denied,
            ...declined,
        ];
        // Whoever reviewed an earlier commit already knows the PR, so ask them again first.
        const previous = await withWriteAccess(
            [
                ...latest,
            ]
                .filter(
                    ([
                        login,
                        review,
                    ]) => review.commit_id !== pr.head.sha && !excluded.includes(login),
                )
                .map(
                    ([
                        login,
                    ]) => login,
                )
                .filter(
                    (login) =>
                        uncoveredFiles(rules, membersOf, remaining, [
                            login,
                        ]).length < remaining.length,
                ),
        );

        // Team membership does not prove write access here, so drop anyone without it and pick again.
        let picked;
        while (true) {
            picked = pickReviewers({
                approverRules: rules,
                membersOf,
                files: uncoveredFiles(rules, membersOf, remaining, previous),
                excluded,
                openRequests: await openRequestCounts(),
            });
            const withoutAccess = [];
            for (const login of picked.reviewers) {
                if (!(await canWrite(login))) withoutAccess.push(login);
            }
            if (!withoutAccess.length) break;
            excluded.push(...withoutAccess);
        }

        const requested = [
            ...previous,
            ...picked.reviewers,
        ];
        if (requested.length) {
            await github.rest.pulls.requestReviewers({ owner, repo, pull_number: pullNumber, reviewers: requested });
            console.log(`#${pullNumber} requested ${requested.join(', ')}`);
            // Count these straight away, so the rest of an hourly sweep spreads its requests.
            const counts = await openRequestCounts();
            for (const login of requested) counts.set(login, (counts.get(login) || 0) + 1);
        }
        if (picked.unassignable.length) {
            // The hourly run only warns, so the same PR does not fail every run.
            const report = workflowRun ? core.setFailed : core.warning;
            report(
                `#${pullNumber}: nobody outside the deny list with write access can approve ${picked.unassignable.join(', ')}, request a reviewer manually`,
            );
        }
    }

    // One failing PR must not stop the rest, especially in the hourly run.
    /** @type {number[]} */
    const failed = [];
    for (const pullNumber of await pullNumbersToHandle({ github, context })) {
        try {
            await handlePull(pullNumber);
        } catch (error) {
            core.error(`#${pullNumber}: ${messageOf(error)}`);
            failed.push(pullNumber);
        }
    }
    if (failed.length) core.setFailed(`Could not process ${failed.map((n) => `#${n}`).join(', ')}`);
}
