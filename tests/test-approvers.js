import { expect } from 'chai';
import fs from 'fs';
import { execSync } from 'child_process';
import {
    parseOwnersFile,
    patternToRegex,
    ownersFor,
    filesNeedingApprovers,
    ownersToResolve,
    uncoveredFiles,
    approversOfCommit,
    isAutoApprovable,
    pickReviewers,
    parseDenyList,
    validateOwnersFile,
} from '../.github/scripts/approvers.mjs';
import { FIXTURE_CODEOWNERS, FIXTURE_APPROVERS, fixtureMembers } from './approvers-fixtures.js';

const codeownersRules = parseOwnersFile(FIXTURE_CODEOWNERS);
const approverRules = parseOwnersFile(FIXTURE_APPROVERS);
const membersOf = fixtureMembers();

describe('approvers', () => {
    describe('validateOwnersFile', () => {
        const repoFiles = execSync('git ls-files', { encoding: 'utf8' }).split('\n').filter(Boolean);

        it('finds no problems in the real APPROVERS', () => {
            expect(validateOwnersFile(fs.readFileSync('./.github/APPROVERS', 'utf8'), repoFiles)).to.deep.equal([]);
        });

        it('finds no problems in the real CODEOWNERS', () => {
            expect(validateOwnersFile(fs.readFileSync('./CODEOWNERS', 'utf8'), repoFiles)).to.deep.equal([]);
        });

        it('reports missing owners, malformed owners and unmatched patterns', () => {
            const text = '# comment\nfeatures/\nindex.js someone@example.com\nmissing/ @example-org/team';
            expect(
                validateOwnersFile(text, [
                    'features/a.jsonc',
                    'index.js',
                ]),
            ).to.deep.equal([
                'line 2 (features/): no owners',
                'line 3 (index.js): "someone@example.com" is not @user or @org/team',
                'line 4 (missing/): matches no files',
            ]);
        });
    });

    describe('patternToRegex', () => {
        const matches = (pattern, file) => patternToRegex(pattern).test(file);

        it('matches everything with *', () => {
            expect(matches('*', 'index.js')).to.equal(true);
            expect(matches('*', 'features/a.jsonc')).to.equal(true);
        });

        it('anchors patterns containing a slash before the end to the root', () => {
            expect(matches('features/a.jsonc', 'features/a.jsonc')).to.equal(true);
            expect(matches('features/a.jsonc', 'schema/features/a.jsonc')).to.equal(false);
            expect(matches('/*.js', 'index.js')).to.equal(true);
            expect(matches('/*.js', 'scripts/experiment.js')).to.equal(false);
        });

        it('matches unanchored names at any depth', () => {
            expect(matches('index.js', 'tests/index.js')).to.equal(true);
            // As on GitHub, which is why APPROVERS writes /features/.
            expect(matches('features/', 'schema/features/a.ts')).to.equal(true);
            expect(matches('/features/', 'schema/features/a.ts')).to.equal(false);
        });

        it('keeps * within one path segment', () => {
            expect(matches('features/fingerprinting-*', 'features/fingerprinting-canvas.jsonc')).to.equal(true);
            expect(matches('features/fingerprinting-*', 'features/other.jsonc')).to.equal(false);
        });
    });

    describe('ownersFor', () => {
        it('uses the last matching line', () => {
            expect(ownersFor(approverRules, 'overrides/windows-override.jsonc')).to.include('@duckduckgo/platform-windows');
            expect(ownersFor(approverRules, 'overrides/android-override.jsonc')).to.not.include('@duckduckgo/platform-windows');
        });
    });

    describe('filesNeedingApprovers', () => {
        it('keeps only files dax owns in CODEOWNERS', () => {
            const files = filesNeedingApprovers(codeownersRules, [
                'features/a.jsonc',
                'features/dax-updates.jsonc',
                'schema/features/a.ts',
                'index.js',
                '.github/APPROVERS',
            ]);
            expect(files).to.deep.equal([
                'features/a.jsonc',
                'features/dax-updates.jsonc',
                'schema/features/a.ts',
            ]);
        });
    });

    describe('ownersToResolve', () => {
        it('lists owners without dax', () => {
            const owners = ownersToResolve(approverRules, [
                'features/fingerprinting-canvas.jsonc',
            ]);
            expect(owners).to.include('@owner-alpha');
            expect(owners).to.not.include('@daxtheduck');
        });
    });

    describe('uncoveredFiles', () => {
        const files = [
            'overrides/windows-override.jsonc',
            'overrides/ios-override.jsonc',
        ];

        it('lists files no approver can approve', () => {
            expect(
                uncoveredFiles(approverRules, membersOf, files, [
                    'windows-one',
                ]),
            ).to.deep.equal([
                'overrides/ios-override.jsonc',
            ]);
        });

        it('is empty when a fallback owner approves', () => {
            expect(
                uncoveredFiles(approverRules, membersOf, files, [
                    'config-one',
                ]),
            ).to.deep.equal([]);
        });

        it('ignores login case', () => {
            expect(
                uncoveredFiles(
                    approverRules,
                    membersOf,
                    [
                        'features/fingerprinting-canvas.jsonc',
                    ],
                    [
                        'Owner-Alpha',
                    ],
                ),
            ).to.deep.equal([]);
        });
    });

    describe('approversOfCommit', () => {
        const review = (login, state, commitId = 'head') => ({ user: { login }, state, commit_id: commitId });

        it('counts only approvals of the head commit', () => {
            expect(
                approversOfCommit(
                    [
                        review('windows-one', 'APPROVED', 'old'),
                    ],
                    'head',
                    [
                        'author',
                    ],
                ),
            ).to.deep.equal([]);
            expect(
                approversOfCommit(
                    [
                        review('windows-one', 'APPROVED'),
                    ],
                    'head',
                    [
                        'author',
                    ],
                ),
            ).to.deep.equal([
                'windows-one',
            ]);
        });

        it('ignores whoever wrote or committed the head commit, the author and dax', () => {
            const reviews = [
                review('Pusher', 'APPROVED'),
                review('Author', 'APPROVED'),
                review('daxtheduck', 'APPROVED'),
            ];
            expect(
                approversOfCommit(reviews, 'head', [
                    'author',
                    'pusher',
                ]),
            ).to.deep.equal([]);
        });

        it('uses the latest verdict, not later comments', () => {
            const commented = [
                review('windows-one', 'APPROVED'),
                review('windows-one', 'COMMENTED'),
            ];
            expect(
                approversOfCommit(commented, 'head', [
                    'author',
                ]),
            ).to.deep.equal([
                'windows-one',
            ]);
            const changesRequested = [
                review('windows-one', 'APPROVED'),
                review('windows-one', 'CHANGES_REQUESTED'),
            ];
            expect(
                approversOfCommit(changesRequested, 'head', [
                    'author',
                ]),
            ).to.deep.equal([]);
        });
    });

    describe('isAutoApprovable', () => {
        it('allows features and overrides but not schema or docs', () => {
            expect(isAutoApprovable(approverRules, 'features/a.jsonc')).to.equal(true);
            expect(isAutoApprovable(approverRules, 'overrides/windows-override.jsonc')).to.equal(true);
            expect(isAutoApprovable(approverRules, 'schema/features/a.ts')).to.equal(false);
            expect(isAutoApprovable(approverRules, 'docs/readme.md')).to.equal(false);
            expect(isAutoApprovable(approverRules, 'features/notes.md')).to.equal(false);
        });
    });

    describe('pickReviewers', () => {
        const pick = (files, excluded = [], openRequests = new Map()) =>
            pickReviewers({ approverRules, membersOf, files, excluded, openRequests });

        it('prefers a platform owner over the fallback teams', () => {
            expect(
                pick([
                    'overrides/windows-override.jsonc',
                ]).reviewers,
            ).to.deep.equal([
                'windows-lead',
            ]);
        });

        it('never picks excluded people', () => {
            expect(
                pick(
                    [
                        'overrides/windows-override.jsonc',
                    ],
                    [
                        'windows-lead',
                        'Windows-One',
                    ],
                ).reviewers,
            ).to.deep.equal([
                'windows-two',
            ]);
        });

        it('picks the owner with the fewest open requests', () => {
            const openRequests = new Map([
                [
                    'windows-lead',
                    3,
                ],
                [
                    'windows-one',
                    2,
                ],
            ]);
            expect(
                pick(
                    [
                        'overrides/windows-override.jsonc',
                    ],
                    [],
                    openRequests,
                ).reviewers,
            ).to.deep.equal([
                'windows-two',
            ]);
        });

        it('picks one specific owner per platform', () => {
            const { reviewers, unassignable } = pick(
                [
                    'overrides/windows-override.jsonc',
                    'overrides/ios-override.jsonc',
                ],
                [
                    'windows-lead',
                ],
            );
            expect(reviewers).to.deep.equal([
                'apple-one',
                'windows-one',
            ]);
            expect(unassignable).to.deep.equal([]);
        });

        it('falls back to the global teams when there is no specific owner', () => {
            const { reviewers } = pick([
                'features/a.jsonc',
            ]);
            expect(reviewers).to.have.lengthOf(1);
            expect(reviewers[0]).to.be.oneOf([
                'config-one',
                'config-two',
                'breakage-one',
            ]);
        });

        it('reports files nobody can be asked to approve', () => {
            const everyone = [
                ...new Set(
                    [
                        ...membersOf.values(),
                    ].flat(),
                ),
            ];
            const { reviewers, unassignable } = pick(
                [
                    'features/a.jsonc',
                ],
                everyone,
            );
            expect(reviewers).to.deep.equal([]);
            expect(unassignable).to.deep.equal([
                'features/a.jsonc',
            ]);
        });
    });

    describe('parseDenyList', () => {
        it('accepts commas, spaces and @', () => {
            expect(parseDenyList('@Lead-One, lead-two\nlead-three')).to.deep.equal([
                'lead-one',
                'lead-two',
                'lead-three',
            ]);
            expect(parseDenyList(undefined)).to.deep.equal([]);
        });
    });
});
