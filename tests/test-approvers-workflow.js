import { expect } from 'chai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { run } from '../.github/scripts/approvers-workflow.mjs';
import { ON_BEHALF_MARKER, REBASED_MARKER } from '../.github/scripts/approvers.mjs';
import { FIXTURE_CODEOWNERS, FIXTURE_APPROVERS, fixtureMembers } from './approvers-fixtures.js';

const HEAD = 'head-sha';

function makeWorkspace() {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'approvers-'));
    fs.mkdirSync(path.join(workspace, '.github'));
    fs.writeFileSync(path.join(workspace, 'CODEOWNERS'), FIXTURE_CODEOWNERS);
    fs.writeFileSync(path.join(workspace, '.github/APPROVERS'), FIXTURE_APPROVERS);
    return workspace;
}

const review = (login, state, commitId = HEAD, id = 1, body = '') => ({ id, user: { login }, state, commit_id: commitId, body });

// Runs the workflow against a fake GitHub API and returns the actions it took.
async function simulate({
    reviews = [],
    requested = [],
    files = [
        'overrides/windows-override.json',
    ],
    author = 'pr-author',
    headAuthor = 'pr-author',
    hourly = false,
    events = [],
    pullCount = 1,
    fork = false,
    failFiles = false,
    noWriteAccess = [
        'outside-reviewer',
    ],
    changedFiles = files.length,
    forbiddenTeams = false,
    teamFallback,
    carryOver,
} = {}) {
    const actions = [];
    const members = fixtureMembers();
    members.set('@duckduckgo/platform-windows', [
        ...members.get('@duckduckgo/platform-windows'),
        'outside-reviewer',
    ]);
    const pr = {
        number: 7,
        state: 'open',
        draft: false,
        head: { sha: HEAD, repo: { full_name: fork ? 'someone/privacy-configuration' : 'duckduckgo/privacy-configuration' } },
        user: { login: author },
        requested_reviewers: requested.map((login) => ({ login })),
        updated_at: '2026-01-01T00:00:00Z',
        changed_files: changedFiles,
    };
    const github = {
        rest: {
            pulls: {
                get: async () => ({ data: pr }),
                listFiles: 'listFiles',
                listReviews: 'listReviews',
                list: 'list',
                createReview: async (args) =>
                    actions.push([
                        'approve',
                        args.body.includes(ON_BEHALF_MARKER)
                            ? args.body.includes(REBASED_MARKER)
                                ? 'on behalf, rebased'
                                : 'on behalf'
                            : 'auto',
                    ]),
                dismissReview: async (args) =>
                    actions.push([
                        'dismiss',
                        args.review_id,
                    ]),
                requestReviewers: async (args) =>
                    actions.push([
                        'request',
                        args.reviewers,
                    ]),
            },
            teams: { listMembersInOrg: 'listMembersInOrg' },
            issues: { listEvents: 'listEvents' },
            repos: {
                getCommit: async () => ({ data: { author: { login: headAuthor }, committer: { login: 'web-flow' } } }),
                getCollaboratorPermissionLevel: async ({ username }) => ({
                    data: { permission: noWriteAccess.includes(username) ? 'read' : 'write' },
                }),
            },
        },
        paginate: async (method, args) => {
            if (method === 'listFiles') {
                if (failFiles) throw new Error('API unavailable');
                return files.map((filename) => ({ filename }));
            }
            if (method === 'listReviews') return reviews;
            if (method === 'listEvents') return events;
            if (method === 'list')
                return Array.from({ length: pullCount }, (_, i) => ({
                    ...pr,
                    number: 7 + i,
                    requested_reviewers: [
                        { login: 'windows-lead' },
                    ],
                }));
            if (method === 'listMembersInOrg') {
                if (forbiddenTeams) throw Object.assign(new Error('Resource not accessible by personal access token'), { status: 403 });
                const team = members.get(`@${args.org}/${args.team_slug}`);
                if (!team) throw Object.assign(new Error('Not Found'), { status: 404 });
                return team.map((login) => ({ login }));
            }
            throw new Error(`Unexpected call ${method}`);
        },
    };
    const core = {
        warning: (message) =>
            actions.push([
                'warning',
                message,
            ]),
        error: (message) =>
            actions.push([
                'error',
                message,
            ]),
        setFailed: (message) =>
            actions.push([
                'failed',
                message,
            ]),
    };
    const context = {
        repo: { owner: 'duckduckgo', repo: 'privacy-configuration' },
        payload: hourly
            ? {}
            : {
                  workflow_run: {
                      head_sha: HEAD,
                      pull_requests: [
                          { number: 7 },
                      ],
                  },
              },
    };
    const log = console.log;
    console.log = () => {};
    try {
        await run({ github, context, core, workspace: makeWorkspace(), denyList: 'lead-one, windows-lead', teamFallback, carryOver });
    } finally {
        console.log = log;
    }
    return actions;
}

describe('approvers workflow', () => {
    it('requests one specific owner, never someone on the deny list', async () => {
        expect(await simulate()).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
        ]);
    });

    it('approves on behalf of an owner who approved the head', async () => {
        expect(
            await simulate({
                reviews: [
                    review('windows-two', 'APPROVED'),
                ],
            }),
        ).to.deep.equal([
            [
                'approve',
                'on behalf',
            ],
        ]);
    });

    it('ignores approvals from people without write access', async () => {
        expect(
            await simulate({
                reviews: [
                    review('outside-reviewer', 'APPROVED'),
                ],
            }),
        ).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
        ]);
    });

    it('ignores an approval from whoever wrote the head commit', async () => {
        expect(
            await simulate({
                reviews: [
                    review('windows-two', 'APPROVED'),
                ],
                headAuthor: 'windows-two',
            }),
        ).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
        ]);
    });

    it('dismisses an on-behalf approval once the owner approval is gone', async () => {
        const reviews = [
            review('windows-two', 'DISMISSED'),
            review('daxtheduck', 'APPROVED', HEAD, 9, ON_BEHALF_MARKER),
        ];
        expect(
            await simulate({
                reviews,
                requested: [
                    'windows-two',
                ],
            }),
        ).to.deep.equal([
            [
                'dismiss',
                9,
            ],
        ]);
    });

    it('keeps an auto-approval of files dax may approve alone', async () => {
        expect(
            await simulate({
                reviews: [
                    review('daxtheduck', 'APPROVED', HEAD, 9),
                ],
            }),
        ).to.deep.equal([]);
    });

    it('dismisses an auto-approval that covers other files', async () => {
        const actions = await simulate({
            reviews: [
                review('daxtheduck', 'APPROVED', HEAD, 9),
            ],
            files: [
                'overrides/windows-override.json',
                'schema/features/a.ts',
            ],
        });
        expect(actions[0]).to.deep.equal([
            'dismiss',
            9,
        ]);
        expect(actions[1][0]).to.equal('request');
    });

    it('does not re-request someone who has reviewed the head', async () => {
        const reviews = [
            review('windows-two', 'APPROVED', 'old-sha'),
            review('windows-two', 'COMMENTED'),
        ];
        expect(await simulate({ reviews })).to.deep.equal([]);
    });

    it('re-requests someone who approved an earlier commit', async () => {
        expect(
            await simulate({
                reviews: [
                    review('windows-two', 'APPROVED', 'old-sha'),
                ],
            }),
        ).to.deep.equal([
            [
                'request',
                [
                    'windows-two',
                ],
            ],
        ]);
    });

    describe('approvals of a commit the head rebases', () => {
        const pushDismissed = (reviewId, message = null) => ({
            event: 'review_dismissed',
            dismissed_review: { state: 'approved', review_id: reviewId, dismissal_message: message, dismissal_commit_id: HEAD },
        });
        const carried = (head = HEAD) =>
            JSON.stringify({
                7: {
                    head,
                    approved: [
                        'old-sha',
                    ],
                },
            });

        it('approves on behalf of an owner whose approval a push dismissed', async () => {
            expect(
                await simulate({
                    reviews: [
                        review('windows-two', 'DISMISSED', 'old-sha', 3),
                    ],
                    events: [
                        pushDismissed(3),
                    ],
                    carryOver: carried(),
                }),
            ).to.deep.equal([
                [
                    'approve',
                    'on behalf, rebased',
                ],
            ]);
        });

        it('keeps a carried-over approval until the rebase check has looked at the head', async () => {
            const reviews = [
                review('windows-two', 'DISMISSED', 'old-sha', 3),
                review('daxtheduck', 'APPROVED', HEAD, 9, `${ON_BEHALF_MARKER}${REBASED_MARKER}`),
            ];
            expect(
                await simulate({
                    reviews,
                    events: [
                        pushDismissed(3),
                    ],
                }),
            ).to.deep.equal([]);
            expect(
                await simulate({
                    reviews,
                    events: [
                        pushDismissed(3),
                    ],
                    carryOver: carried('older-head'),
                }),
            ).to.deep.equal([]);
        });

        it('dismisses a carried-over approval once the check finds the head does not just rebase', async () => {
            const actions = await simulate({
                reviews: [
                    review('windows-two', 'DISMISSED', 'old-sha', 3),
                    review('daxtheduck', 'APPROVED', HEAD, 9, `${ON_BEHALF_MARKER}${REBASED_MARKER}`),
                ],
                events: [
                    pushDismissed(3),
                ],
                carryOver: JSON.stringify({ 7: { head: HEAD, approved: [] } }),
            });
            expect(actions[0]).to.deep.equal([
                'dismiss',
                9,
            ]);
        });

        it('ignores an approval a person dismissed', async () => {
            const actions = await simulate({
                reviews: [
                    review('windows-two', 'DISMISSED', 'old-sha', 3),
                ],
                events: [
                    pushDismissed(3, 'Not ready after all'),
                ],
                carryOver: carried(),
            });
            expect(
                actions.map(
                    ([
                        action,
                    ]) => action,
                ),
            ).to.deep.equal([
                'request',
            ]);
        });

        it('ignores the check of an older head', async () => {
            const actions = await simulate({
                reviews: [
                    review('windows-two', 'APPROVED', 'old-sha'),
                ],
                carryOver: carried('older-head'),
            });
            expect(
                actions.map(
                    ([
                        action,
                    ]) => action,
                ),
            ).to.deep.equal([
                'request',
            ]);
        });

        it('ignores it when the PR also changes human-owned files', async () => {
            const actions = await simulate({
                reviews: [
                    review('windows-two', 'APPROVED', 'old-sha'),
                ],
                files: [
                    'overrides/windows-override.json',
                    'index.js',
                ],
                carryOver: carried(),
            });
            expect(
                actions.map(
                    ([
                        action,
                    ]) => action,
                ),
            ).to.deep.equal([
                'request',
            ]);
        });

        it('ignores an approval from whoever wrote the head commit', async () => {
            const actions = await simulate({
                reviews: [
                    review('windows-two', 'APPROVED', 'old-sha'),
                ],
                headAuthor: 'windows-two',
                carryOver: carried(),
            });
            expect(
                actions.map(
                    ([
                        action,
                    ]) => action,
                ),
            ).to.deep.equal([
                'request',
            ]);
        });
    });

    it('still asks a person when only dax is requested', async () => {
        expect(
            await simulate({
                requested: [
                    'daxtheduck',
                ],
            }),
        ).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
        ]);
    });

    it('leaves a PR dax opened to the people CODEOWNERS names', async () => {
        const files = [
            'features/dax-updates.json',
        ];
        expect(await simulate({ author: 'daxtheduck', files })).to.deep.equal([
            [
                'request',
                [
                    'owner-alpha',
                ],
            ],
        ]);
        // A team member's approval is not a code owner approval on dax's own PR, so dax neither approves nor stops asking.
        expect(
            await simulate({
                author: 'daxtheduck',
                files,
                reviews: [
                    review('config-one', 'APPROVED'),
                ],
            }),
        ).to.deep.equal([
            [
                'request',
                [
                    'owner-alpha',
                ],
            ],
        ]);
        expect(
            await simulate({
                author: 'daxtheduck',
                files,
                reviews: [
                    review('owner-alpha', 'APPROVED'),
                ],
            }),
        ).to.deep.equal([]);
    });

    it('never approves when the API cannot list every file', async () => {
        const actions = await simulate({
            reviews: [
                review('windows-two', 'APPROVED'),
            ],
            changedFiles: 3001,
        });
        expect(actions[0][0]).to.equal('warning');
        expect(
            actions.some(
                ([
                    action,
                ]) => action === 'approve',
            ),
        ).to.equal(false);
    });

    it('ignores PRs from forks', async () => {
        expect(
            await simulate({
                fork: true,
                reviews: [
                    review('windows-two', 'APPROVED'),
                ],
            }),
        ).to.deep.equal([]);
        expect(await simulate({ fork: true, hourly: true })).to.deep.equal([]);
    });

    it('picks up PRs in the hourly run', async () => {
        expect(await simulate({ hourly: true })).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
        ]);
    });

    it('does not re-request someone who removed their own request', async () => {
        const events = [
            { event: 'review_request_removed', actor: { login: 'windows-one' }, requested_reviewer: { login: 'windows-one' } },
        ];
        expect(await simulate({ events })).to.deep.equal([
            [
                'request',
                [
                    'windows-two',
                ],
            ],
        ]);
    });

    it('leaves PRs dax already asked about to people in the hourly run', async () => {
        const events = [
            { event: 'review_requested', actor: { login: 'daxtheduck' }, requested_reviewer: { login: 'windows-one' } },
        ];
        expect(await simulate({ events, hourly: true })).to.deep.equal([]);
    });

    it('spreads one hourly sweep across reviewers', async () => {
        expect(await simulate({ hourly: true, pullCount: 2 })).to.deep.equal([
            [
                'request',
                [
                    'windows-one',
                ],
            ],
            [
                'request',
                [
                    'windows-two',
                ],
            ],
        ]);
    });

    it('reports a failing PR without throwing', async () => {
        expect(await simulate({ failFiles: true })).to.deep.equal([
            [
                'error',
                '#7: API unavailable',
            ],
            [
                'failed',
                'Could not process #7',
            ],
        ]);
    });
    describe('when the token cannot list teams', () => {
        const fallback = JSON.stringify({
            '@duckduckgo/config-aor': [
                'Config-One',
            ],
            '@duckduckgo/breakage': [
                'breakage-one',
            ],
            '@duckduckgo/platform-windows': [
                'windows-one',
                'windows-two',
            ],
        });
        const usingFallback = (team, count) => [
            'warning',
            `Cannot list ${team}, using its ${count} members from the team fallback`,
        ];

        it('approves on behalf of an owner listed in the team fallback', async () => {
            const actions = await simulate({
                forbiddenTeams: true,
                teamFallback: fallback,
                reviews: [
                    review('windows-two', 'APPROVED'),
                ],
            });
            expect(actions).to.deep.include([
                'approve',
                'on behalf',
            ]);
            expect(actions).to.deep.include(usingFallback('@duckduckgo/platform-windows', 2));
        });

        it('requests a reviewer from the team fallback', async () => {
            const actions = await simulate({ forbiddenTeams: true, teamFallback: fallback });
            expect(
                actions.filter(
                    ([
                        kind,
                    ]) => kind === 'request',
                ),
            ).to.deep.equal([
                [
                    'request',
                    [
                        'windows-one',
                    ],
                ],
            ]);
        });

        it('fails the PR when a team is missing from the fallback', async () => {
            const actions = await simulate({
                forbiddenTeams: true,
                teamFallback: JSON.stringify({ '@duckduckgo/config-aor': [] }),
            });
            expect(
                actions.filter(
                    ([
                        kind,
                    ]) => kind !== 'warning',
                ),
            ).to.deep.equal([
                [
                    'error',
                    '#7: Resource not accessible by personal access token',
                ],
                [
                    'failed',
                    'Could not process #7',
                ],
            ]);
        });

        it('ignores a fallback that is not JSON without printing it', async () => {
            const actions = await simulate({ forbiddenTeams: true, teamFallback: 'secret-login' });
            expect(actions[0]).to.deep.equal([
                'warning',
                'The team fallback is not valid JSON, so it is ignored',
            ]);
            expect(JSON.stringify(actions)).not.to.include('secret-login');
            expect(actions.at(-1)).to.deep.equal([
                'failed',
                'Could not process #7',
            ]);
        });
    });
});
