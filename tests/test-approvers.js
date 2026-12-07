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
    pickReviewers,
    parseDenyList,
    validateOwnersFile,
    isAutoApprovable,
} from '../.github/scripts/approvers.mjs';

const codeownersRules = parseOwnersFile(fs.readFileSync('./CODEOWNERS', 'utf8'));
const approverRules = parseOwnersFile(fs.readFileSync('./.github/APPROVERS', 'utf8'));

const membersOf = new Map([
    [
        '@duckduckgo/config-aor',
        [
            'config1',
            'config2',
        ],
    ],
    [
        '@duckduckgo/breakage-aor',
        [
            'breakage1',
        ],
    ],
    [
        '@duckduckgo/breakage',
        [
            'breakage1',
            'breakage2',
        ],
    ],
    [
        '@duckduckgo/content-scope-scripts-owners',
        [
            'css1',
        ],
    ],
    [
        '@duckduckgo/team-windows-development',
        [
            'win1',
            'win2',
            'senior',
        ],
    ],
    [
        '@duckduckgo/apple-devs',
        [
            'apple1',
        ],
    ],
    [
        '@englehardt',
        [
            'englehardt',
        ],
    ],
]);

describe('approvers', () => {
    describe('validateOwnersFile', () => {
        const repoFiles = execSync('git ls-files', { encoding: 'utf8' }).split('\n').filter(Boolean);

        it('finds no problems in APPROVERS', () => {
            expect(validateOwnersFile(fs.readFileSync('./.github/APPROVERS', 'utf8'), repoFiles)).to.deep.equal([]);
        });

        it('finds no problems in CODEOWNERS', () => {
            expect(validateOwnersFile(fs.readFileSync('./CODEOWNERS', 'utf8'), repoFiles)).to.deep.equal([]);
        });

        it('reports missing owners, malformed owners and unmatched patterns', () => {
            const text = '# comment\nfeatures/\nindex.js someone@example.com\nmissing/ @duckduckgo/config-aor';
            expect(
                validateOwnersFile(text, [
                    'features/autofill.json',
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
            expect(matches('*', 'features/autofill.json')).to.equal(true);
        });

        it('anchors patterns containing a slash before the end to the root', () => {
            expect(matches('features/ad-click-attribution.json', 'features/ad-click-attribution.json')).to.equal(true);
            expect(matches('features/ad-click-attribution.json', 'schema/features/ad-click-attribution.json')).to.equal(false);
            expect(matches('/*.js', 'index.js')).to.equal(true);
            expect(matches('/*.js', 'scripts/experiment.js')).to.equal(false);
        });

        it('matches unanchored names at any depth', () => {
            expect(matches('index.js', 'index.js')).to.equal(true);
            expect(matches('index.js', 'tests/index.js')).to.equal(true);
            // As on GitHub, which is why APPROVERS writes /features/.
            expect(matches('features/', 'schema/features/autofill.ts')).to.equal(true);
            expect(matches('/features/', 'schema/features/autofill.ts')).to.equal(false);
        });

        it('keeps * within one path segment', () => {
            expect(matches('features/fingerprinting-*', 'features/fingerprinting-canvas.json')).to.equal(true);
            expect(matches('features/fingerprinting-*', 'features/other.json')).to.equal(false);
        });
    });

    describe('ownersFor', () => {
        it('uses the last matching line', () => {
            expect(ownersFor(approverRules, 'overrides/windows-override.json')).to.include('@duckduckgo/team-windows-development');
            expect(ownersFor(approverRules, 'overrides/android-override.json')).to.not.include('@duckduckgo/team-windows-development');
        });
    });

    describe('filesNeedingApprovers', () => {
        it('keeps only files dax owns in CODEOWNERS', () => {
            const files = filesNeedingApprovers(codeownersRules, [
                'features/autofill.json',
                'schema/features/autofill.ts',
                'index.js',
                'util.js',
                'package-lock.json',
                '.github/APPROVERS',
                '.github/workflows/approvers.yml',
                'CODEOWNERS',
            ]);
            expect(files).to.deep.equal([
                'features/autofill.json',
                'schema/features/autofill.ts',
            ]);
        });
    });

    describe('ownersToResolve', () => {
        it('lists owners without dax', () => {
            const owners = ownersToResolve(approverRules, [
                'features/ad-click-attribution.json',
            ]);
            expect(owners).to.include('@englehardt');
            expect(owners).to.not.include('@daxtheduck');
        });
    });

    describe('uncoveredFiles', () => {
        const files = [
            'overrides/windows-override.json',
            'overrides/ios-override.json',
        ];

        it('lists files no approver can approve', () => {
            expect(
                uncoveredFiles(approverRules, membersOf, files, [
                    'win1',
                ]),
            ).to.deep.equal([
                'overrides/ios-override.json',
            ]);
        });

        it('is empty when a fallback owner approves', () => {
            expect(
                uncoveredFiles(approverRules, membersOf, files, [
                    'config1',
                ]),
            ).to.deep.equal([]);
        });

        it('ignores login case', () => {
            expect(
                uncoveredFiles(
                    approverRules,
                    membersOf,
                    [
                        'features/ad-click-attribution.json',
                    ],
                    [
                        'Englehardt',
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
                        review('win1', 'APPROVED', 'old'),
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
                        review('win1', 'APPROVED'),
                    ],
                    'head',
                    [
                        'author',
                    ],
                ),
            ).to.deep.equal([
                'win1',
            ]);
        });

        it('ignores whoever wrote or committed the head commit', () => {
            expect(
                approversOfCommit(
                    [
                        review('pusher', 'APPROVED'),
                    ],
                    'head',
                    [
                        'author',
                        'Pusher',
                    ],
                ),
            ).to.deep.equal([]);
        });

        it('ignores the author and dax', () => {
            const reviews = [
                review('Author', 'APPROVED'),
                review('daxtheduck', 'APPROVED'),
            ];
            expect(
                approversOfCommit(reviews, 'head', [
                    'author',
                ]),
            ).to.deep.equal([]);
        });

        it('uses the latest verdict, not later comments', () => {
            expect(
                approversOfCommit(
                    [
                        review('win1', 'APPROVED'),
                        review('win1', 'COMMENTED'),
                    ],
                    'head',
                    [
                        'author',
                    ],
                ),
            ).to.deep.equal([
                'win1',
            ]);
            expect(
                approversOfCommit(
                    [
                        review('win1', 'APPROVED'),
                        review('win1', 'CHANGES_REQUESTED'),
                    ],
                    'head',
                    [
                        'author',
                    ],
                ),
            ).to.deep.equal([]);
        });
    });

    describe('isAutoApprovable', () => {
        it('allows features and overrides but not schema', () => {
            expect(isAutoApprovable(approverRules, 'features/autofill.json')).to.equal(true);
            expect(isAutoApprovable(approverRules, 'overrides/windows-override.json')).to.equal(true);
            expect(isAutoApprovable(approverRules, 'schema/features/autofill.ts')).to.equal(false);
            expect(isAutoApprovable(approverRules, 'docs/readme.md')).to.equal(false);
        });
    });

    describe('pickReviewers', () => {
        const pick = (files, excluded = [], openRequests = new Map()) =>
            pickReviewers({ approverRules, membersOf, files, excluded, openRequests });

        it('prefers a platform owner over the fallback teams', () => {
            expect(
                pick([
                    'overrides/windows-override.json',
                ]).reviewers,
            ).to.deep.equal([
                'senior',
            ]);
        });

        it('never picks excluded people', () => {
            expect(
                pick(
                    [
                        'overrides/windows-override.json',
                    ],
                    [
                        'senior',
                        'win1',
                    ],
                ).reviewers,
            ).to.deep.equal([
                'win2',
            ]);
        });

        it('picks the owner with the fewest open requests', () => {
            const openRequests = new Map([
                [
                    'senior',
                    3,
                ],
                [
                    'win1',
                    2,
                ],
            ]);
            expect(
                pick(
                    [
                        'overrides/windows-override.json',
                    ],
                    [],
                    openRequests,
                ).reviewers,
            ).to.deep.equal([
                'win2',
            ]);
        });

        it('picks one specific owner per platform', () => {
            const { reviewers, unassignable } = pick(
                [
                    'overrides/windows-override.json',
                    'overrides/ios-override.json',
                ],
                [
                    'senior',
                ],
            );
            expect(reviewers).to.deep.equal([
                'apple1',
                'win1',
            ]);
            expect(unassignable).to.deep.equal([]);
        });

        it('falls back to the global teams when there is no specific owner', () => {
            expect(
                pick([
                    'features/autofill.json',
                ]).reviewers,
            ).to.have.lengthOf(1);
            expect(
                pick([
                    'features/autofill.json',
                ]).reviewers[0],
            ).to.be.oneOf([
                'config1',
                'config2',
                'breakage1',
                'breakage2',
                'css1',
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
                    'features/autofill.json',
                ],
                everyone,
            );
            expect(reviewers).to.deep.equal([]);
            expect(unassignable).to.deep.equal([
                'features/autofill.json',
            ]);
        });
    });

    describe('parseDenyList', () => {
        it('accepts commas, spaces and @', () => {
            expect(parseDenyList('@MarkIngramUK, jdjackson\nother')).to.deep.equal([
                'markingramuk',
                'jdjackson',
                'other',
            ]);
            expect(parseDenyList(undefined)).to.deep.equal([]);
        });
    });
});
