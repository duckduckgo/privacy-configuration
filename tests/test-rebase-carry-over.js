import { expect } from 'chai';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
    canonicalOutput,
    compareFiles,
    compareOutputs,
    firstDifference,
    gitIn,
    mergeText,
    run,
} from '../.github/scripts/rebase-carry-over.mjs';

describe('rebase carry-over', () => {
    describe('mergeText', () => {
        it('takes the side that changed', () => {
            expect(mergeText('a\n', 'b\n', 'a\n')).to.equal('b\n');
            expect(mergeText('a\n', 'a\n', 'c\n')).to.equal('c\n');
            expect(mergeText(null, null, 'c\n')).to.equal('c\n');
        });

        it('merges changes to different lines', () => {
            expect(mergeText('1\n2\n3\n4\n5\n', '0\n2\n3\n4\n5\n', '1\n2\n3\n4\n6\n')).to.equal('0\n2\n3\n4\n6\n');
        });

        it('finds no merge when both sides change the same lines or one deletes the file', () => {
            expect(mergeText('a\n', 'b\n', 'c\n')).to.equal(undefined);
            expect(mergeText('a\n', null, 'c\n')).to.equal(undefined);
        });
    });

    describe('compareFiles', () => {
        /** @type {string} */
        let dir;
        /** @type {(...args: string[]) => string} */
        let git;

        /** @param {Record<string, string>} files */
        function commit(files) {
            for (const [
                file,
                text,
            ] of Object.entries(files)) {
                fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
                fs.writeFileSync(path.join(dir, file), text);
            }
            git('add', '-A');
            git('commit', '--quiet', '-m', 'change');
            return git('rev-parse', 'HEAD').trim();
        }

        const lines = (...values) => values.map((value) => `${value}\n`).join('');

        beforeEach(() => {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebase-carry-over-'));
            git = gitIn(dir);
            git('init', '--quiet', '--initial-branch', 'main');
            git('config', 'user.email', 'test@example.com');
            git('config', 'user.name', 'Test');
            commit({ 'features/a.json': lines(1, 2, 3, 4, 5), 'tests/a.js': lines('x', 'y', 'z', 'w', 'v') });
        });

        afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

        // Approve a change on a branch, add `onMain` to main, and check out the change rebased onto it.
        function approveThenMove(onMain, { rebase = true } = {}) {
            git('checkout', '--quiet', '-b', 'pr');
            const approved = commit({ 'features/a.json': lines(1, 2, 3, 4, 'five'), 'tests/a.js': lines('x', 'y', 'z', 'w', 'vee') });
            git('checkout', '--quiet', 'main');
            commit(onMain);
            if (rebase) {
                git('checkout', '--quiet', '-b', 'rebased');
                git('cherry-pick', approved);
            }
            return approved;
        }

        it('passes a rebase with no other changes', () => {
            const approved = approveThenMove({ 'features/b.json': lines('b') });
            const result = compareFiles(git, { approved, head: 'HEAD', baseRef: 'main' });
            expect(result.ok && result.differing).to.deep.equal([]);
        });

        it('fails a rebase that also changes a file outside features/ and overrides/', () => {
            const approved = approveThenMove({ 'features/b.json': lines('b') });
            commit({ 'tests/a.js': lines('x', 'y', 'z', 'w', 'vee', 'extra') });
            expect(compareFiles(git, { approved, head: 'HEAD', baseRef: 'main' })).to.deep.equal({
                ok: false,
                reason: 'tests/a.js differs from the approved commit rebased onto the new base',
            });
        });

        it('fails a rebase that adds a file', () => {
            const approved = approveThenMove({ 'features/b.json': lines('b') });
            commit({ 'tests/b.js': lines('new') });
            expect(compareFiles(git, { approved, head: 'HEAD', baseRef: 'main' })).to.have.property('ok', false);
        });

        it('leaves a different data file to the build comparison', () => {
            const approved = approveThenMove({ 'features/b.json': lines('b') });
            commit({ 'features/a.json': lines(1, 2, 3, 'four', 'five') });
            const result = compareFiles(git, { approved, head: 'HEAD', baseRef: 'main' });
            expect(result.ok && result.differing).to.deep.equal([
                'features/a.json',
            ]);
        });

        it('fails when the approved change conflicts with the new base', () => {
            const approved = approveThenMove({ 'tests/a.js': lines('x', 'y', 'z', 'w', 'vv') }, { rebase: false });
            expect(compareFiles(git, { approved, head: 'main', baseRef: 'main' })).to.deep.equal({
                ok: false,
                reason: 'tests/a.js does not merge onto the new base without conflicts',
            });
        });
    });

    describe('canonicalOutput', () => {
        const patch = (value = 'disabled') => [
            { op: 'replace', path: '/additionalCheck', value },
        ];
        /** @param {{ conditionalChanges: unknown[], version?: number, hash?: string }} options */
        const config = ({ conditionalChanges, version = 1, hash = 'a' }) =>
            JSON.stringify({ version, features: { navigatorInterface: { state: 'enabled', hash, settings: { conditionalChanges } } } });
        const split = config({
            conditionalChanges: [
                {
                    condition: [
                        { domain: 'a.example' },
                    ],
                    patchSettings: patch(),
                },
                {
                    condition: [
                        { domain: 'b.example' },
                    ],
                    patchSettings: patch(),
                },
            ],
        });

        it('treats conditional changes that can be one entry as one entry, and ignores version and hashes', () => {
            const merged = config({
                conditionalChanges: [
                    {
                        condition: [
                            { domain: 'a.example' },
                            { domain: 'b.example' },
                        ],
                        patchSettings: patch(),
                    },
                ],
                version: 2,
                hash: 'b',
            });
            expect(
                compareOutputs(canonicalOutput({ 'v6/x-config.json': split }), canonicalOutput({ 'v6/x-config.json': merged })),
            ).to.equal(null);
        });

        it('reports where a patch differs', () => {
            const changed = config({
                conditionalChanges: [
                    {
                        condition: [
                            { domain: 'a.example' },
                            { domain: 'b.example' },
                        ],
                        patchSettings: patch('enabled'),
                    },
                ],
            });
            expect(
                compareOutputs(canonicalOutput({ 'v6/x-config.json': split }), canonicalOutput({ 'v6/x-config.json': changed })),
            ).to.equal(
                'generated/v6/x-config.json differs at /features/navigatorInterface/settings/conditionalChanges/0/patchSettings/0/value',
            );
        });

        it('compares other files as text, and reports a file only one build has', () => {
            expect(compareOutputs(canonicalOutput({ 'a.txt': 'a' }), canonicalOutput({ 'a.txt': 'b' }))).to.equal(
                'generated/a.txt differs at /',
            );
            expect(compareOutputs(canonicalOutput({ 'a.txt': 'a' }), canonicalOutput({}))).to.equal('generated/a.txt is only in one build');
        });
    });

    describe('firstDifference', () => {
        it('gives the JSON path of the first difference', () => {
            expect(
                firstDifference(
                    {
                        a: [
                            1,
                            { b: 2 },
                        ],
                    },
                    {
                        a: [
                            1,
                            { b: 3 },
                        ],
                    },
                ),
            ).to.equal('/a/1/b');
            expect(firstDifference({ a: 1 }, { a: 1 })).to.equal(null);
        });
    });

    describe('run', () => {
        /** @type {string} */
        let dir;

        afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

        // An owner approved a PR, whose approval a push dismissed when it was rebased onto main after main moved on.
        async function simulate({
            extraEdit = false,
            files = [
                'tests/a.js',
            ],
        } = {}) {
            dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebase-carry-over-run-'));
            const work = path.join(dir, 'work');
            fs.mkdirSync(work);
            const git = gitIn(work);
            git('init', '--quiet', '--initial-branch', 'main');
            git('config', 'user.email', 'test@example.com');
            git('config', 'user.name', 'Test');
            /** @param {Record<string, string>} changes */
            const commit = (changes) => {
                for (const [
                    file,
                    text,
                ] of Object.entries(changes)) {
                    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
                    fs.writeFileSync(path.join(work, file), text);
                }
                git('add', '-A');
                git('commit', '--quiet', '-m', 'change');
                return git('rev-parse', 'HEAD').trim();
            };
            commit({ CODEOWNERS: '* @daxtheduck\n/*.js @duckduckgo/config-aor\n', 'tests/a.js': 'a\nb\nc\nd\ne\n' });
            git('checkout', '--quiet', '-b', 'pr');
            const approved = commit({ 'tests/a.js': 'a\nb\nc\nd\nE\n' });
            git('checkout', '--quiet', 'main');
            commit({ 'tests/b.js': 'b\n' });
            git('checkout', '--quiet', '-b', 'rebased');
            git('cherry-pick', approved);
            const head = extraEdit ? commit({ 'tests/a.js': 'A\nb\nc\nd\nE\n' }) : git('rev-parse', 'HEAD').trim();
            execFileSync('git', [
                'clone',
                '--quiet',
                '--bare',
                work,
                path.join(dir, 'origin.git'),
            ]);
            execFileSync('git', [
                'clone',
                '--quiet',
                path.join(dir, 'origin.git'),
                path.join(dir, 'root'),
            ]);

            const pr = {
                state: 'open',
                draft: false,
                head: { sha: head, repo: { full_name: 'duckduckgo/privacy-configuration' } },
                base: { ref: 'main' },
                changed_files: files.length,
            };
            const reviews = [
                { id: 3, user: { login: 'owner-one' }, state: 'DISMISSED', commit_id: approved },
            ];
            const events = [
                {
                    event: 'review_dismissed',
                    dismissed_review: { state: 'approved', review_id: 3, dismissal_message: null, dismissal_commit_id: head },
                },
            ];
            const github = {
                rest: {
                    pulls: { get: async () => ({ data: pr }), listReviews: 'listReviews', listFiles: 'listFiles' },
                    issues: { listEvents: 'listEvents' },
                },
                paginate: async (method) =>
                    ({ listReviews: reviews, listEvents: events, listFiles: files.map((filename) => ({ filename })) })[method],
            };
            /** @type {Record<string, string>} */
            const outputs = {};
            const core = {
                setOutput: (name, value) => (outputs[name] = value),
                warning: (message) => {
                    throw new Error(message);
                },
            };
            const context = {
                repo: { owner: 'duckduckgo', repo: 'privacy-configuration' },
                payload: {
                    workflow_run: {
                        head_sha: head,
                        pull_requests: [
                            { number: 7 },
                        ],
                    },
                },
            };
            const log = console.log;
            console.log = () => {};
            try {
                await run({ github, context, core, root: path.join(dir, 'root') });
            } finally {
                console.log = log;
            }
            return { carryOver: JSON.parse(outputs.carry_over), approved, head };
        }

        it('outputs an approved commit that the head rebases', async () => {
            const { carryOver, approved, head } = await simulate();
            expect(carryOver).to.deep.equal({
                7: {
                    head,
                    approved: [
                        approved,
                    ],
                },
            });
        });

        it('reports no approved commit for a head with other changes', async () => {
            const { carryOver, head } = await simulate({ extraEdit: true });
            expect(carryOver).to.deep.equal({ 7: { head, approved: [] } });
        });

        it('reports no approved commit for a PR that changes human-owned files', async () => {
            const { carryOver, head } = await simulate({
                files: [
                    'tests/a.js',
                    'index.js',
                ],
            });
            expect(carryOver).to.deep.equal({ 7: { head, approved: [] } });
        });
    });
});
