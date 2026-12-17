/**
 * One-off migration: split each platform's overrides/<platform>-override.json into one file per feature,
 * overrides/<platform>/<feature>.jsonc, named like the feature's file in features/. Keys other than
 * `features` (unprotectedTemporary, experimentalVariants) move to overrides/<platform>-override.jsonc,
 * which is left as {} when nothing else is in it. The old .json file is deleted.
 *
 * Each feature's JSONC text, comments included, is moved as it is and reformatted with prettier. The
 * script then reads the result back with the build's own loader and checks that every platform's
 * overrides parse to the same values as before.
 *
 * To redo the split after main changes a monolithic override, take main's overrides and rerun:
 *
 *   git rm -rq --cached overrides && git checkout origin/main -- overrides && git clean -fdq overrides
 *   node scripts/split-overrides.mjs && git add overrides
 *
 * Remove this script once the split has merged.
 *
 * Usage: node scripts/split-overrides.mjs [platform ...]   (default: every platform)
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { isDeepStrictEqual } from 'util';
import { createScanner, parseTree, printParseErrorCode, SyntaxKind } from 'jsonc-parser';
import * as prettier from 'prettier';
import allPlatforms from '../platforms.js';
import { LISTS_DIR, OVERRIDE_DIR } from '../constants.js';
import { editJsonc, ROOT } from './config-files.mjs';
import { featureFileName, overrideFeatureDir, platformOverrideFile, readJsoncFile, readPlatformOverride } from '../util.js';

/**
 * @param {string} file - relative to the repository root
 * @param {string} text
 */
async function format(file, text) {
    const filepath = join(ROOT, file);
    const config = await prettier.resolveConfig(filepath);
    return prettier.format(text, { ...config, filepath });
}

/**
 * @param {string} file
 * @param {string} text
 */
function parse(file, text) {
    /** @type {import('jsonc-parser').ParseError[]} */
    const errors = [];
    const tree = parseTree(text, errors);
    if (errors.length > 0 || tree === undefined) {
        throw new Error(`Failed to parse ${file}: ${errors.map((error) => printParseErrorCode(error.error)).join(', ')}`);
    }
    return tree;
}

/**
 * Comments in [start, end) that are not inside one of `nodes`. Such a comment has no feature to move with.
 *
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {import('jsonc-parser').Node[]} nodes
 * @returns {number[]} offsets
 */
function strayComments(text, start, end, nodes) {
    const scanner = createScanner(text, false);
    scanner.setPosition(start);
    const offsets = [];
    for (let kind = scanner.scan(); kind !== SyntaxKind.EOF && scanner.getTokenOffset() < end; kind = scanner.scan()) {
        if (kind !== SyntaxKind.LineCommentTrivia && kind !== SyntaxKind.BlockCommentTrivia) continue;
        const offset = scanner.getTokenOffset();
        if (!nodes.some((node) => offset >= node.offset && offset < node.offset + node.length)) offsets.push(offset);
    }
    return offsets;
}

/**
 * @param {string} platform
 * @param {string[]} baseFileNames
 * @returns {Promise<string[]>} files written
 */
async function splitPlatform(platform, baseFileNames) {
    // The monolith as main has it, from before the split and the rename to .jsonc.
    const file = `${OVERRIDE_DIR}/${platform}-override.json`;
    const platformFile = platformOverrideFile(platform);
    const dir = overrideFeatureDir(platform);
    if (!existsSync(join(ROOT, file))) {
        console.log(`${platform}: no ${file}, skipping`);
        return [];
    }
    const text = readFileSync(join(ROOT, file), 'utf8');
    const before = readJsoncFile(join(ROOT, file));
    if (before.features === undefined) {
        console.log(`${platform}: ${file} has no features, skipping`);
        return [];
    }

    const tree = parse(file, text);
    const featuresProperty = tree.children?.find((property) => property.children?.[0].value === 'features');
    const featuresNode = featuresProperty?.children?.[1];
    if (featuresNode?.type !== 'object') throw new Error(`${file}: features is not an object`);
    const properties = featuresNode.children ?? [];

    const valueNodes = properties.map((property) => /** @type {import('jsonc-parser').Node} */ (property.children?.[1]));
    const stray = strayComments(text, featuresNode.offset, featuresNode.offset + featuresNode.length, valueNodes);
    if (stray.length > 0) {
        const lines = stray.map((offset) => text.slice(0, offset).split('\n').length);
        throw new Error(`${file}: move the comments on lines ${lines.join(', ')} inside a feature first; they belong to no feature`);
    }

    const written = [];
    for (const property of properties) {
        const key = property.children?.[0].value;
        const value = /** @type {import('jsonc-parser').Node} */ (property.children?.[1]);
        const target = `${dir}/${featureFileName(key, baseFileNames)}`;
        if (existsSync(join(ROOT, target))) {
            throw new Error(`${target} already exists; resolve ${key} by hand, then rerun`);
        }
        mkdirSync(dirname(join(ROOT, target)), { recursive: true });
        writeFileSync(join(ROOT, target), await format(target, text.slice(value.offset, value.offset + value.length)));
        written.push(target);
    }

    if (existsSync(join(ROOT, platformFile))) {
        throw new Error(`${platformFile} already exists; resolve ${platform} by hand, then rerun`);
    }
    writeFileSync(
        join(ROOT, platformFile),
        await format(
            platformFile,
            editJsonc(
                text,
                [
                    'features',
                ],
                undefined,
            ),
        ),
    );
    rmSync(join(ROOT, file));

    // Read it back the way index.js does, from the repository root.
    const cwd = process.cwd();
    process.chdir(ROOT);
    try {
        const after = readPlatformOverride(platform);
        if (!isDeepStrictEqual(after, before)) {
            throw new Error(`${platform}: the split overrides do not parse to the same values as ${file}`);
        }
    } finally {
        process.chdir(cwd);
    }

    console.log(written.length === 0 ? `${platform}: no features to move` : `${platform}: moved ${written.length} features to ${dir}/`);
    return written;
}

const requested = process.argv.slice(2);
const unknown = requested.filter((platform) => !allPlatforms.includes(platform));
if (unknown.length > 0) {
    console.error(`Unknown platforms: ${unknown.join(', ')}. Choose from: ${allPlatforms.join(', ')}`);
    process.exit(1);
}
const baseFileNames = readdirSync(join(ROOT, LISTS_DIR));
for (const platform of requested.length > 0 ? requested : allPlatforms) {
    await splitPlatform(platform, baseFileNames);
}
