// Run by .github/workflows/approvers.yml before it approves: finds owner approvals of an earlier commit that still
// apply to the head, because the head only rebases that commit onto a newer base.
//
// An approval of commit X applies to head Y when, for every file X or Y changes:
// - git merges X's change onto Y's base with no conflicts, and Y's file is the result; or
// - the file is a JSON file under features/ or overrides/, and building that merge and building Y give the same
//   generated config, apart from version, feature hashes and conditional changes that can be merged into one entry.
//
// Both builds use main's build code with the PR's features/ and overrides/, so no code from the PR runs.
import { execFile, execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { isDeepStrictEqual, promisify } from 'util';
import { readFilesRecursively, mungeFileContents } from '../../automation-utils.js';
import { mergeConditionalChanges } from '../../scripts/find-mergeable-conditional-changes.mjs';
import { BOT_ACCOUNTS, earlierApprovals, filesNeedingApprovers, parseOwnersFile, pushDismissedApprovals } from './approvers.mjs';
import { pullNumbersToHandle } from './approvers-workflow.mjs';
import { listPullFiles } from './auto-approval.mjs';

/**
 * @typedef {import('@octokit/rest').Octokit} Octokit
 * @typedef {import('./approvers-workflow.mjs').Context} Context
 * @typedef {{ setOutput(name: string, value: string): void, warning(message: string): void }} Core
 * @typedef {(...args: string[]) => string} Git
 * @typedef {{ equivalent: true, built: boolean } | { equivalent: false, reason: string }} Comparison
 */

// The build reads these directories, and the rest of the tree is code, which comes from main.
const DATA_DIRS = [
    'features',
    'overrides',
];

/** Top-level entries left out of the build copy: data comes from the commit being built. */
const NOT_COPIED = new Set([
    '.git',
    'node_modules',
    'generated',
    ...DATA_DIRS,
]);

const MAX_BUFFER = 1 << 28;

/** @param {string} file */
export const isDataFile = (file) => /^(features|overrides)\/.+\.json$/.test(file);

/**
 * @param {string} cwd
 * @returns {Git}
 */
export function gitIn(cwd) {
    return (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_BUFFER });
}

/**
 * A file's text at a commit, or null when the commit does not have it.
 * @param {Git} git
 * @param {string} commit
 * @param {string} file
 */
function readBlob(git, commit, file) {
    if (!git('ls-tree', '--name-only', commit, '--', file).trim()) return null;
    return git('cat-file', 'blob', `${commit}:${file}`);
}

/**
 * @param {Git} git
 * @param {string} from
 * @param {string} to
 */
function changedPaths(git, from, to) {
    return git('diff', '--name-only', '--no-renames', from, to).split('\n').filter(Boolean);
}

/**
 * The file after merging the change from `base` to `theirs` onto `ours`, or undefined when they conflict.
 * @param {string | null} base
 * @param {string | null} ours
 * @param {string | null} theirs
 * @returns {string | null | undefined}
 */
export function mergeText(base, ours, theirs) {
    if (theirs === base || ours === theirs) return ours;
    if (ours === base) return theirs;
    if (base === null || ours === null || theirs === null) return undefined;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebase-merge-'));
    try {
        const files = [
            'ours',
            'base',
            'theirs',
        ].map((name) => path.join(dir, name));
        fs.writeFileSync(files[0], ours);
        fs.writeFileSync(files[1], base);
        fs.writeFileSync(files[2], theirs);
        try {
            return execFileSync(
                'git',
                [
                    'merge-file',
                    '-p',
                    '-q',
                    ...files,
                ],
                { encoding: 'utf8', maxBuffer: MAX_BUFFER },
            );
        } catch (error) {
            // A positive exit status counts the conflicts.
            const status = /** @type {{ status?: number }} */ (error).status;
            if (status && status > 0) return undefined;
            throw error;
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Rebase `approved` onto the base of `head` file by file, and compare the result with `head`.
 * @param {Git} git
 * @param {{ approved: string, head: string, baseRef: string }} commits
 * @returns {{ ok: false, reason: string } | { ok: true, headBase: string, merged: Map<string, string | null>, differing: string[] }}
 */
export function compareFiles(git, { approved, head, baseRef }) {
    const approvedBase = git('merge-base', approved, baseRef).trim();
    const headBase = git('merge-base', head, baseRef).trim();
    const paths = [
        ...new Set([
            ...changedPaths(git, approvedBase, approved),
            ...changedPaths(git, headBase, head),
        ]),
    ].sort();
    /** @type {Map<string, string | null>} */
    const merged = new Map();
    /** @type {string[]} */
    const differing = [];
    for (const file of paths) {
        const result = mergeText(readBlob(git, approvedBase, file), readBlob(git, headBase, file), readBlob(git, approved, file));
        if (result === undefined) return { ok: false, reason: `${file} does not merge onto the new base without conflicts` };
        merged.set(file, result);
        if (readBlob(git, head, file) === result) continue;
        if (!isDataFile(file)) return { ok: false, reason: `${file} differs from the approved commit rebased onto the new base` };
        differing.push(file);
    }
    return { ok: true, headBase, merged, differing };
}

/**
 * Build the config with the build code in `root` and the data of `commit`, with `files` written over it.
 * @param {string} root - a checkout of main, with node_modules installed
 * @param {string} commit
 * @param {Map<string, string | null>} [files] - text by path, null to delete; only data files are written
 * @returns {Promise<Record<string, string>>} generated files by path
 */
export async function buildGenerated(root, commit, files = new Map()) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rebase-build-'));
    try {
        fs.cpSync(root, dir, { recursive: true, filter: (source) => !NOT_COPIED.has(path.relative(root, source).split(path.sep)[0]) });
        const archive = execFileSync(
            'git',
            [
                'archive',
                '--format=tar',
                commit,
                '--',
                ...DATA_DIRS,
            ],
            { cwd: root, maxBuffer: MAX_BUFFER },
        );
        execFileSync(
            'tar',
            [
                '-x',
                '-C',
                dir,
            ],
            { input: archive },
        );
        for (const [
            file,
            text,
        ] of files) {
            if (!isDataFile(file)) continue;
            const target = path.join(dir, file);
            if (text === null) {
                fs.rmSync(target, { force: true });
            } else {
                fs.mkdirSync(path.dirname(target), { recursive: true });
                fs.writeFileSync(target, text);
            }
        }
        fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
        await promisify(execFile)(
            'node',
            [
                'index.js',
            ],
            { cwd: dir, maxBuffer: MAX_BUFFER },
        );
        return readFilesRecursively(path.join(dir, 'generated'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * @param {unknown} node
 * @returns {unknown}
 */
function foldConditionalChanges(node) {
    if (Array.isArray(node)) return node.map(foldConditionalChanges);
    if (!node || typeof node !== 'object') return node;
    /** @type {Record<string, any>} */
    const folded = Object.fromEntries(
        Object.entries(node).map(
            ([
                key,
                value,
            ]) => [
                key,
                foldConditionalChanges(value),
            ],
        ),
    );
    return Array.isArray(folded.conditionalChanges) ? mergeConditionalChanges(folded) : folded;
}

/**
 * Generated files with what differs between equivalent builds taken out: the version, feature hashes, and
 * conditional changes that can be one entry, which are folded into one.
 * @param {Record<string, string>} files
 * @returns {Map<string, unknown>}
 */
export function canonicalOutput(files) {
    return new Map(
        Object.entries(files).map(
            ([
                file,
                text,
            ]) => [
                file,
                file.endsWith('.json') ? foldConditionalChanges(JSON.parse(mungeFileContents(text, file))) : text,
            ],
        ),
    );
}

/**
 * The JSON path of the first difference between two values, or null when they are equal.
 * @param {unknown} a
 * @param {unknown} b
 * @param {string} [at]
 * @returns {string | null}
 */
export function firstDifference(a, b, at = '') {
    if (isDeepStrictEqual(a, b)) return null;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return at || '/';
    const keys = [
        ...new Set([
            ...Object.keys(a),
            ...Object.keys(b),
        ]),
    ];
    for (const key of keys) {
        const found = firstDifference(/** @type {any} */ (a)[key], /** @type {any} */ (b)[key], `${at}/${key}`);
        if (found) return found;
    }
    return at || '/';
}

/**
 * Where two canonical outputs differ, or null when they are the same.
 * @param {Map<string, unknown>} a
 * @param {Map<string, unknown>} b
 */
export function compareOutputs(a, b) {
    for (const file of new Set([
        ...a.keys(),
        ...b.keys(),
    ])) {
        if (!a.has(file) || !b.has(file)) return `generated/${file} is only in one build`;
        const at = firstDifference(a.get(file), b.get(file));
        if (at) return `generated/${file} differs at ${at}`;
    }
    return null;
}

/**
 * Whether an approval of `approved` applies to `head`, which must be fetched in `root` along with `baseRef`.
 * @param {string} root
 * @param {{ approved: string, head: string, baseRef: string }} commits
 * @param {() => Promise<Map<string, unknown>>} headOutput - the head's canonical build, shared across approved commits
 * @returns {Promise<Comparison>}
 */
export async function compareRebase(root, commits, headOutput) {
    const files = compareFiles(gitIn(root), commits);
    if (!files.ok) return { equivalent: false, reason: files.reason };
    if (!files.differing.length) return { equivalent: true, built: false };
    const rebased = canonicalOutput(await buildGenerated(root, files.headBase, files.merged));
    const difference = compareOutputs(rebased, await headOutput());
    if (difference) return { equivalent: false, reason: `${files.differing.join(', ')} changed, and ${difference}` };
    return { equivalent: true, built: true };
}

/**
 * @param {{ github: Octokit, context: Context, core: Core, root: string }} options
 */
export async function run({ github, context, core, root }) {
    const { owner, repo } = context.repo;
    const git = gitIn(root);
    const codeownersRules = parseOwnersFile(fs.readFileSync(path.join(root, 'CODEOWNERS'), 'utf8'));
    /** @type {Record<string, { head: string, approved: string[] }>} */
    const carryOver = {};

    for (const pullNumber of await pullNumbersToHandle({ github, context })) {
        try {
            const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: pullNumber });
            if (pr.state !== 'open' || pr.draft || pr.head.repo?.full_name !== `${owner}/${repo}`) continue;
            const reviews = await github.paginate(github.rest.pulls.listReviews, { owner, repo, pull_number: pullNumber, per_page: 100 });
            // Count every dismissed review for now, to skip PRs with no verdict on an earlier commit before reading events.
            const dismissed = new Set(
                reviews.flatMap((review) =>
                    review.id === undefined
                        ? []
                        : [
                              review.id,
                          ],
                ),
            );
            carryOver[pullNumber] = { head: pr.head.sha, approved: [] };
            if (!earlierApprovals(reviews, pr.head.sha, BOT_ACCOUNTS, dismissed).length) continue;
            const events = await github.paginate(github.rest.issues.listEvents, { owner, repo, issue_number: pullNumber, per_page: 100 });
            /** @type {Set<string>} */
            const approvedCommits = new Set();
            for (const [
                login,
                commit,
            ] of earlierApprovals(reviews, pr.head.sha, BOT_ACCOUNTS, pushDismissedApprovals(events))) {
                if (!login.endsWith('[bot]')) approvedCommits.add(commit);
            }
            const approved = [
                ...approvedCommits,
            ];
            if (!approved.length) continue;

            // GitHub needs a new approval from a person for human-owned files, so carrying an approval over cannot help.
            const { paths, complete } = await listPullFiles(github, { owner, repo, pullNumber, changedFiles: pr.changed_files });
            if (!complete || filesNeedingApprovers(codeownersRules, paths).length !== paths.length) {
                console.log(`#${pullNumber} changes human-owned files, so earlier approvals are not carried over`);
                continue;
            }

            git(
                'fetch',
                '--quiet',
                '--no-tags',
                'origin',
                `+refs/heads/${pr.base.ref}:refs/remotes/origin/${pr.base.ref}`,
                pr.head.sha,
                ...approved,
            );
            /** @type {Promise<Map<string, unknown>> | undefined} */
            let headOutput;
            const commits = [];
            for (const commit of approved) {
                const result = await compareRebase(
                    root,
                    { approved: commit, head: pr.head.sha, baseRef: `origin/${pr.base.ref}` },
                    () => (headOutput ??= buildGenerated(root, pr.head.sha).then(canonicalOutput)),
                );
                if (result.equivalent) {
                    console.log(`#${pullNumber}: ${pr.head.sha} rebases ${commit}${result.built ? ' with the same build output' : ''}`);
                    commits.push(commit);
                } else {
                    console.log(`#${pullNumber}: ${pr.head.sha} does not just rebase ${commit}: ${result.reason}`);
                }
            }
            carryOver[pullNumber].approved = commits;
        } catch (error) {
            // approvers.yml then carries no approval over for the PR, and keeps any it carried over before.
            delete carryOver[pullNumber];
            core.warning(`#${pullNumber}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    core.setOutput('carry_over', JSON.stringify(carryOver));
}
