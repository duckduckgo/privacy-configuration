/**
 * Read and edit the JSONC feature and override files, keeping comments and repository formatting.
 */

import { execFile, execFileSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, dirname, join, relative, resolve, sep } from 'path';
import { fileURLToPath } from 'url';
import { promisify } from 'util';
import { applyEdits, modify } from 'jsonc-parser';
import { CONFIG_FILE_EXT, CURRENT_CONFIG_VERSION } from '../constants.js';
import { featureFileName, featureKeyFromFileName, overrideFeatureDir } from '../util.js';
import { parseJsonc } from './set-jsonc-path.mjs';

/**
 * @typedef {import('./config-conditions.mjs').Platform} Platform
 * @typedef {(string | number)[]} JsonPath
 */

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string[]} args
 */
export function git(...args) {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
}

export function isShallowClone() {
    return git('rev-parse', '--is-shallow-repository').trim() === 'true';
}

/**
 * Whether a commit reachable from `ref` added or removed the JSON string `"name"` in `paths`. The quotes are
 * part of the search string, so contentScopeExperiment1 does not match contentScopeExperiment10.
 *
 * @param {string} name
 * @param {string[]} paths
 * @param {string} [ref]
 */
export function usedInHistory(name, paths, ref = 'HEAD') {
    return git('log', '-1', '--format=%h', `-S"${name}"`, ref, '--', ...paths).trim() !== '';
}

/** Top-level entries the build does not read. */
const NOT_BUILT = new Set([
    '.git',
    'node_modules',
    'generated',
]);

/**
 * Copy the working tree to a temporary directory and write `files` over it.
 *
 * @param {Map<string, string | null>} [files] - text by path relative to the repository root; null deletes the file
 * @returns {string} the directory
 */
export function copyWorkingTree(files = new Map()) {
    const dir = mkdtempSync(join(tmpdir(), 'config-build-'));
    cpSync(ROOT, dir, { recursive: true, filter: (source) => !NOT_BUILT.has(relative(ROOT, source).split(sep)[0]) });
    for (const [
        file,
        text,
    ] of files) {
        if (text === null) {
            rmSync(join(dir, file), { force: true });
        } else {
            mkdirSync(dirname(join(dir, file)), { recursive: true });
            writeFileSync(join(dir, file), text);
        }
    }
    return dir;
}

/**
 * Build the config tree in `dir`, read each platform's built config, and delete `dir`.
 *
 * @param {string} dir
 * @param {readonly string[]} platforms
 * @returns {Promise<Map<string, any>>} built config by platform
 */
export async function buildConfigs(dir, platforms) {
    try {
        symlinkSync(resolve(ROOT, 'node_modules'), join(dir, 'node_modules'));
        await promisify(execFile)(
            'node',
            [
                'index.js',
            ],
            { cwd: dir },
        );
        return new Map(
            platforms.map((platform) => [
                platform,
                JSON.parse(readFileSync(join(dir, 'generated', `v${CURRENT_CONFIG_VERSION}`, `${platform}-config.json`), 'utf8')),
            ]),
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Feature keys mapped to their base files, named as the build names them.
 *
 * @returns {Record<string, string>}
 */
export function listFeatureFiles() {
    /** @type {Record<string, string>} */
    const files = {};
    for (const name of readdirSync(resolve(ROOT, 'features'))) {
        if (!name.endsWith(CONFIG_FILE_EXT)) continue;
        const key = featureKeyFromFileName(name);
        files[key] = `features/${name}`;
    }
    return files;
}

/**
 * @param {string} text
 * @param {JsonPath} path
 * @param {unknown} value - undefined removes the node
 * @param {{ isArrayInsertion?: boolean }} [options]
 */
export function editJsonc(text, path, value, options = {}) {
    const edits = modify(text, path, value, {
        formattingOptions: { tabSize: 4, insertSpaces: true, eol: '\n' },
        ...options,
    });
    return applyEdits(text, edits);
}

/**
 * @param {string} file - relative to the repository root
 * @returns {string | undefined} undefined when there is no such file
 */
export function readRepoFile(file) {
    const filepath = resolve(ROOT, file);
    return existsSync(filepath) ? readFileSync(filepath, 'utf8') : undefined;
}

/**
 * @param {string} dir - relative to the repository root
 * @returns {string[]} the names of the files in it, none when there is no such directory
 */
export function listRepoDir(dir) {
    const dirpath = resolve(ROOT, dir);
    return existsSync(dirpath)
        ? readdirSync(dirpath, { withFileTypes: true })
              .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
              .map((entry) => entry.name)
        : [];
}

/**
 * @param {string} file - relative to the repository root
 * @param {string} text
 */
export async function writeFormatted(file, text) {
    const filepath = resolve(ROOT, file);
    mkdirSync(dirname(filepath), { recursive: true });
    writeFileSync(filepath, text);
    // The CLI applies .oxfmtrc.json, so files it ignores, such as the generated autoconsent.jsonc, keep their layout.
    await promisify(execFile)(resolve(ROOT, 'node_modules/.bin/oxfmt'), ['--no-error-on-unmatched-pattern', filepath], { cwd: ROOT });
}

/**
 * Pending edits to config files, read on first use and written together by `flush`.
 */
export class Workspace {
    /**
     * @param {(file: string) => string | undefined} reader - a file's text, undefined when there is no such file
     * @param {Record<string, string>} featureFiles - feature key to base file
     * @param {(dir: string) => string[]} [lister] - the names of the files in a directory
     */
    constructor(reader, featureFiles, lister = () => []) {
        this.reader = reader;
        this.featureFiles = featureFiles;
        this.lister = lister;
        /** @type {Map<string, string | null>} null marks a removed file */
        this.texts = new Map();
        /** @type {Set<string>} */
        this.changed = new Set();
        /** @type {Map<string, { text: string, value: any }>} */
        this.parsed = new Map();
    }

    /**
     * The workspace over the repository's files.
     */
    static fromRepository() {
        return new Workspace(readRepoFile, listFeatureFiles(), listRepoDir);
    }

    /**
     * A workspace over files held in memory, for tests.
     *
     * @param {Record<string, string>} files - text by path relative to the repository root
     * @param {Record<string, string>} featureFiles - feature key to base file
     */
    static fromFiles(files, featureFiles) {
        return new Workspace(
            (file) => files[file],
            featureFiles,
            (dir) =>
                Object.keys(files)
                    .filter((file) => dirname(file) === dir)
                    .map((file) => basename(file)),
        );
    }

    /**
     * @param {string} file
     * @returns {string | undefined} undefined when there is no such file
     */
    textOf(file) {
        if (this.texts.has(file)) return this.texts.get(file) ?? undefined;
        const text = this.reader(file);
        if (text !== undefined) this.texts.set(file, text);
        return text;
    }

    /**
     * @param {string} file
     */
    exists(file) {
        return this.textOf(file) !== undefined;
    }

    /**
     * @param {string} file
     */
    read(file) {
        const text = this.textOf(file);
        if (text === undefined) throw new Error(`${file} does not exist`);
        return text;
    }

    /**
     * @param {string} file
     * @returns {any}
     */
    parse(file) {
        const text = this.read(file);
        const cached = this.parsed.get(file);
        if (cached?.text === text) return cached.value;
        const value = parseJsonc(text, file);
        this.parsed.set(file, { text, value });
        return value;
    }

    /**
     * @param {string} file
     * @param {string} text
     */
    write(file, text) {
        this.texts.set(file, text);
        this.changed.add(file);
    }

    /**
     * @param {string} file
     * @param {JsonPath} path
     * @param {unknown} value - undefined removes the node
     * @param {{ isArrayInsertion?: boolean }} [options]
     */
    edit(file, path, value, options) {
        this.texts.set(file, editJsonc(this.read(file), path, value, options));
        this.changed.add(file);
    }

    /**
     * @param {string} file
     */
    remove(file) {
        this.texts.set(file, null);
        this.changed.add(file);
    }

    /**
     * @param {string} feature
     * @returns {string | undefined}
     */
    featureFile(feature) {
        return this.featureFiles[feature];
    }

    /**
     * The file holding the platform's override of the feature, whether or not it exists yet.
     *
     * @param {Platform} platform
     * @param {string} feature
     */
    overrideFile(platform, feature) {
        const baseFileNames = Object.values(this.featureFiles).map((file) => basename(file));
        return `${overrideFeatureDir(platform)}/${featureFileName(feature, baseFileNames)}`;
    }

    /**
     * The platform's override of the feature, or undefined when it has none.
     *
     * @param {Platform} platform
     * @param {string} feature
     * @returns {any}
     */
    override(platform, feature) {
        const file = this.overrideFile(platform, feature);
        return this.exists(file) ? this.parse(file) : undefined;
    }

    /**
     * Every feature the platform overrides, mapped to its file.
     *
     * @param {Platform} platform
     * @returns {Record<string, string>}
     */
    overrideFiles(platform) {
        const dir = overrideFeatureDir(platform);
        const names = new Set(this.lister(dir).filter((name) => name.endsWith(CONFIG_FILE_EXT)));
        for (const [
            file,
            text,
        ] of this.texts) {
            if (dirname(file) !== dir) continue;
            if (text === null) names.delete(basename(file));
            else names.add(basename(file));
        }
        /** @type {Record<string, string>} */
        const files = {};
        for (const name of [
            ...names,
        ].sort()) {
            files[featureKeyFromFileName(name)] = `${dir}/${name}`;
        }
        return files;
    }

    /**
     * @returns {Map<string, string | null>} the edited files' text by path, null for a removed file
     */
    pending() {
        return new Map(
            [
                ...this.changed,
            ].map((file) => [
                file,
                /** @type {string | null} */ (this.texts.get(file)),
            ]),
        );
    }

    async flush() {
        for (const file of this.changed) {
            const text = /** @type {string | null} */ (this.texts.get(file));
            if (text === null) rmSync(resolve(ROOT, file), { force: true });
            else await writeFormatted(file, text);
        }
        this.changed.clear();
    }
}
