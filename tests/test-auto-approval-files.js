import { expect } from 'chai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { parseOwnersFile } from '../.github/scripts/approvers.mjs';
import { listPullFiles, filesBlockingAutoApproval, daxHandledHead, checkAutoApprovalFiles } from '../.github/scripts/auto-approval.mjs';
import { FIXTURE_APPROVERS } from './approvers-fixtures.js';

const approverRules = parseOwnersFile(FIXTURE_APPROVERS);

function fakeGithub({ files, changedFiles = files.length }) {
    return {
        rest: { pulls: { listFiles: 'listFiles', get: async () => ({ data: { changed_files: changedFiles } }) } },
        paginate: async () => files,
    };
}

describe('auto-approval files', () => {
    describe('filesBlockingAutoApproval', () => {
        it('allows only JSON files on a @daxtheduck line', () => {
            expect(
                filesBlockingAutoApproval(approverRules, [
                    'features/a.jsonc',
                    'overrides/windows-override.jsonc',
                    'features/fingerprinting-canvas.jsonc',
                ]),
            ).to.deep.equal([]);
        });

        it('blocks files that are not JSON, even on a @daxtheduck line', () => {
            expect(
                filesBlockingAutoApproval(approverRules, [
                    'features/notes.md',
                    'features/fingerprinting-canvas.js',
                ]),
            ).to.deep.equal([
                'features/notes.md',
                'features/fingerprinting-canvas.js',
            ]);
        });

        it('blocks JSON files outside the @daxtheduck lines', () => {
            expect(
                filesBlockingAutoApproval(approverRules, [
                    'schema/features/a.jsonc',
                    'generated/v5/config.json',
                ]),
            ).to.deep.equal([
                'schema/features/a.jsonc',
                'generated/v5/config.json',
            ]);
        });
    });

    describe('listPullFiles', () => {
        it('includes the old path of a rename', async () => {
            const github = fakeGithub({
                files: [
                    { filename: 'features/a.jsonc', previous_filename: 'schema/features/a.jsonc' },
                ],
            });
            const { paths, complete } = await listPullFiles(github, { owner: 'o', repo: 'r', pullNumber: 1, changedFiles: 1 });
            expect(paths).to.deep.equal([
                'features/a.jsonc',
                'schema/features/a.jsonc',
            ]);
            expect(complete).to.equal(true);
        });

        it('is incomplete when the API lists fewer files than the PR changes', async () => {
            const github = fakeGithub({
                files: [
                    { filename: 'features/a.jsonc' },
                ],
            });
            const { complete } = await listPullFiles(github, { owner: 'o', repo: 'r', pullNumber: 1, changedFiles: 3001 });
            expect(complete).to.equal(false);
        });
    });

    describe('daxHandledHead', () => {
        const review = (login, state, commitId = 'head') => ({ user: { login }, state, commit_id: commitId });

        it('counts an approval or a dismissed approval of the head by dax', () => {
            expect(
                daxHandledHead(
                    [
                        review('daxtheduck', 'APPROVED'),
                    ],
                    'head',
                ),
            ).to.equal(true);
            expect(
                daxHandledHead(
                    [
                        review('daxtheduck', 'DISMISSED'),
                    ],
                    'head',
                ),
            ).to.equal(true);
        });

        it('ignores older commits and other reviewers', () => {
            expect(
                daxHandledHead(
                    [
                        review('daxtheduck', 'APPROVED', 'old'),
                    ],
                    'head',
                ),
            ).to.equal(false);
            expect(
                daxHandledHead(
                    [
                        review('reviewer-one', 'APPROVED'),
                    ],
                    'head',
                ),
            ).to.equal(false);
        });
    });

    describe('checkAutoApprovalFiles', () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-approval-'));
        fs.mkdirSync(path.join(workspace, '.github'));
        fs.writeFileSync(path.join(workspace, '.github/APPROVERS'), FIXTURE_APPROVERS);
        const context = { repo: { owner: 'o', repo: 'r' }, payload: { pull_request: { number: 1, head: { sha: 'head' } } } };

        const check = async (options) => {
            const log = console.log;
            console.log = () => {};
            try {
                return await checkAutoApprovalFiles({ github: fakeGithub(options), context, workspace });
            } finally {
                console.log = log;
            }
        };

        it('passes a PR that only changes auto-approvable JSON', async () => {
            expect(
                await check({
                    files: [
                        { filename: 'features/a.jsonc' },
                    ],
                }),
            ).to.equal(true);
        });

        it('fails a PR with any other file', async () => {
            expect(
                await check({
                    files: [
                        { filename: 'features/a.jsonc' },
                        { filename: 'util.js' },
                    ],
                }),
            ).to.equal(false);
        });

        it('fails a PR whose files the API cannot list in full', async () => {
            expect(
                await check({
                    files: [
                        { filename: 'features/a.jsonc' },
                    ],
                    changedFiles: 2,
                }),
            ).to.equal(false);
        });
    });
});
