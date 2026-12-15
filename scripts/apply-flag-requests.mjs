#!/usr/bin/env node

/**
 * Apply the flag change requests in flag-requests/, then delete them.
 *
 * A request is a small JSON file, so tools that can only send small commits (such as a page using GitHub's MCP
 * connector, whose approval dialog refuses whole override files) can still change a rollout. The
 * "Apply flag requests" workflow runs this on the pull request and pushes the result.
 *
 *   { "platform": "ios", "feature": "aiChat", "subfeature": "someFlag", "change": "rollout", "percent": 25 }
 *   { "platform": "ios", "feature": "aiChat", "subfeature": "someFlag", "change": "disable" }
 *   { "platform": "ios", "feature": "aiChat", "subfeature": "newFlag", "change": "add", "state": "internal",
 *     "minSupportedVersion": "7.220.0", "description": "What it does" }
 *
 * A rollout appends a step like `experiment.mjs rollout`. Rolling out an `internal` sub-feature enables it, which
 * needs a higher `minSupportedVersion` in the request (see REVIEW.md). `add` creates a sub-feature with
 * `addSubfeature`, gated at least as high as its parent. Nothing is written unless every request applies.
 */

import { readdirSync, readFileSync, rmSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { PLATFORMS, compareVersions } from './config-conditions.mjs';
import { ROOT, Workspace } from './config-files.mjs';
import {
    EXPERIMENTS_FEATURE,
    addSubfeature,
    appendRolloutStep,
    locateSubfeature,
    mergedFeature,
    setSubfeatureState,
    valueAt,
} from './experiment.mjs';

export const REQUESTS_DIR = 'flag-requests';

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const VERSION = /^\d+(\.\d+){1,3}$/;
const COMMON_KEYS = [
    'platform',
    'feature',
    'subfeature',
    'change',
];
/** Keys each change takes besides the common ones */
const CHANGE_KEYS = {
    rollout: [
        'percent',
        'minSupportedVersion',
    ],
    disable: [],
    add: [
        'state',
        'percent',
        'minSupportedVersion',
        'description',
    ],
};
const ADD_STATES = [
    'internal',
    'enabled',
    'disabled',
];

/**
 * @typedef {import('./config-conditions.mjs').Version} Version
 * @typedef {{ platform: import('./config-conditions.mjs').Platform, feature: string, subfeature: string, change: 'rollout' | 'disable' | 'add', percent?: number, state?: 'internal' | 'enabled' | 'disabled', minSupportedVersion?: Version, description?: string }} FlagRequest
 */

/** @param {unknown} value */
const isPercent = (value) => typeof value === 'number' && value > 0 && value <= 100;

/** @param {unknown} value - a dotted version, or a build number on Android */
const isVersion = (value) =>
    typeof value === 'number' ? Number.isInteger(value) && value > 0 : typeof value === 'string' && VERSION.test(value);

/**
 * @param {string} text
 * @param {string} file
 * @returns {FlagRequest}
 */
export function parseRequest(text, file) {
    if (!file.endsWith('.json')) throw new Error(`${file}: request files must end in .json`);
    let request;
    try {
        request = JSON.parse(text);
    } catch {
        throw new Error(`${file} is not valid JSON`);
    }
    if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error(`${file} must be a JSON object`);
    if (!Object.hasOwn(CHANGE_KEYS, request.change)) throw new Error(`${file}: change must be rollout, disable or add`);
    const allowed = [
        ...COMMON_KEYS,
        ...CHANGE_KEYS[request.change],
    ];
    const extra = Object.keys(request).filter((key) => !allowed.includes(key));
    if (extra.length > 0) throw new Error(`${file}: change "${request.change}" doesn't take ${extra.join(', ')}`);
    if (!PLATFORMS.includes(request.platform)) throw new Error(`${file}: platform must be one of ${PLATFORMS.join(', ')}`);
    for (const key of [
        'feature',
        'subfeature',
    ]) {
        if (typeof request[key] !== 'string' || !NAME.test(request[key])) throw new Error(`${file}: ${key} must be a feature name`);
    }
    if (request.minSupportedVersion !== undefined && !isVersion(request.minSupportedVersion))
        throw new Error(`${file}: minSupportedVersion must look like 7.220.0 (or a build number on Android)`);
    if (request.change === 'rollout' && !isPercent(request.percent)) throw new Error(`${file}: percent must be above 0 and at most 100`);
    if (request.change === 'add') {
        if (!ADD_STATES.includes(request.state)) throw new Error(`${file}: state must be ${ADD_STATES.join(', ')}`);
        if (request.percent !== undefined && (request.state !== 'enabled' || !isPercent(request.percent)))
            throw new Error(`${file}: percent goes only with state "enabled", above 0 and at most 100`);
        if (request.description !== undefined && (typeof request.description !== 'string' || request.description.length > 300))
            throw new Error(`${file}: description must be text of at most 300 characters`);
    }
    return request;
}

/**
 * The override location of the sub-feature on the request's platform.
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function overrideLocation(ws, request) {
    const location = locateSubfeature(ws, request.feature, request.subfeature).find((l) => l.platforms.includes(request.platform));
    if (!location)
        throw new Error(`${request.feature}.${request.subfeature} is not defined for ${request.platform}; to create it, use change "add"`);
    if (location.platforms.length > 1)
        throw new Error(
            `${request.feature}.${request.subfeature} for ${request.platform} is defined in ${location.file}, shared with ${location.platforms.join(', ')}; change it by hand`,
        );
    return location;
}

/** @param {FlagRequest} request */
const requestName = (request) => `${request.platform}: ${request.feature}.${request.subfeature}`;

/**
 * Apply one request to the workspace.
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @returns {string} what changed
 */
export function applyRequest(ws, request) {
    if (request.change === 'add') return addRequest(ws, request);
    if (request.change === 'disable') return disableRequest(ws, request);
    return rolloutRequest(ws, request);
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function disableRequest(ws, request) {
    const location = overrideLocation(ws, request);
    const subfeature = valueAt(ws.parse(location.file), location.path);
    if (subfeature.state === 'disabled') throw new Error(`${requestName(request)} is already disabled`);
    setSubfeatureState(ws, {
        parent: request.feature,
        slot: request.subfeature,
        state: 'disabled',
        platforms: [
            request.platform,
        ],
    });
    return `${requestName(request)} disabled (was ${subfeature.state})`;
}

/**
 * Clients notice internal ↔ enabled only through a higher minSupportedVersion (REVIEW.md).
 *
 * @param {string} name
 * @param {Version | undefined} current
 * @param {Version | undefined} next
 * @returns {Version}
 */
function bumpedVersion(name, current, next) {
    if (next === undefined)
        throw new Error(
            `${name} goes from internal to enabled, which needs a higher minSupportedVersion${current === undefined ? '' : ` than ${current}`} in the request`,
        );
    if (current !== undefined && compareVersions(next, current) <= 0)
        throw new Error(`${name}: minSupportedVersion must be above ${current}`);
    return next;
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function rolloutRequest(ws, request) {
    const name = requestName(request);
    const location = overrideLocation(ws, request);
    const subfeature = valueAt(ws.parse(location.file), location.path);
    const percent = /** @type {number} */ (request.percent);
    const steps = subfeature.rollout?.steps ?? [];
    const enabling = subfeature.state === 'internal';

    if (subfeature.state === 'disabled') throw new Error(`${name} is disabled; turn it back on by hand`);
    if (!enabling && request.minSupportedVersion !== undefined)
        throw new Error(`${name} is already enabled; change its minSupportedVersion by hand`);
    const version = enabling ? bumpedVersion(name, subfeature.minSupportedVersion, request.minSupportedVersion) : undefined;

    /** @type {string[]} */
    let warnings = [];
    if (steps.length > 0) {
        warnings = appendRolloutStep(ws, {
            parent: request.feature,
            slot: request.subfeature,
            percent,
            allowDecrease: false,
            platforms: [
                request.platform,
            ],
        });
    } else if (enabling) {
        ws.edit(
            location.file,
            [
                ...location.path,
                'rollout',
            ],
            {
                steps: [
                    { percent },
                ],
            },
        );
    } else {
        throw new Error(`${name} has no rollout, so it already reaches every user`);
    }
    if (enabling) {
        setSubfeatureState(ws, {
            parent: request.feature,
            slot: request.subfeature,
            state: 'enabled',
            platforms: [
                request.platform,
            ],
        });
        ws.edit(
            location.file,
            [
                ...location.path,
                'minSupportedVersion',
            ],
            version,
        );
    }
    const was = steps.length > 0 ? `${steps[steps.length - 1].percent}%` : 'no rollout';
    return [
        `${name} ${enabling ? `enabled from ${version} and rolled out` : 'raised'} to ${percent}% (was ${enabling ? 'internal, ' : ''}${was})`,
        ...warnings.map((warning) => `Warning: ${warning}`),
    ].join('\n');
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function addRequest(ws, request) {
    const { platform, feature, subfeature: slot, state, percent, description } = request;
    const name = requestName(request);
    if (feature === EXPERIMENTS_FEATURE) throw new Error(`${name}: create experiments with \`node scripts/experiment.mjs create\``);
    if (locateSubfeature(ws, feature, slot).some((l) => l.platforms.includes(platform)))
        throw new Error(`${name} already exists; change it with "rollout" or "disable"`);
    // Sub-features are evaluated on their own, so they carry at least the parent's gating (REVIEW.md)
    const parentVersion = mergedFeature(ws, feature, platform)?.minSupportedVersion;
    if (
        request.minSupportedVersion !== undefined &&
        parentVersion !== undefined &&
        compareVersions(request.minSupportedVersion, parentVersion) < 0
    )
        throw new Error(`${name}: minSupportedVersion is below ${feature}'s ${parentVersion}`);
    const version = request.minSupportedVersion ?? parentVersion;

    /** @type {Record<string, unknown>} */
    const config = { state };
    if (description !== undefined) config.description = description;
    if (version !== undefined) config.minSupportedVersion = version;
    if (percent !== undefined)
        config.rollout = {
            steps: [
                { percent },
            ],
        };
    addSubfeature(ws, feature, platform, slot, /** @type {any} */ (config));

    const reach = state !== 'enabled' ? state : percent === undefined ? 'enabled for everyone' : `enabled for ${percent}%`;
    const from =
        version === undefined ? '' : ` from ${version}${request.minSupportedVersion === undefined ? ` (${feature}'s minimum)` : ''}`;
    return `${name} added, ${reach}${from}`;
}

/**
 * Every file in flag-requests/, so a misnamed one fails instead of being skipped.
 *
 * @param {string} root
 * @returns {string[]} relative to root
 */
export function requestFiles(root) {
    let names;
    try {
        names = readdirSync(resolve(root, REQUESTS_DIR));
    } catch {
        return [];
    }
    return names.sort().map((name) => `${REQUESTS_DIR}/${name}`);
}

async function main() {
    const files = requestFiles(ROOT);
    if (files.length === 0) {
        console.log('No flag requests');
        return;
    }
    const ws = Workspace.fromRepository();
    const lines = [];
    const errors = [];
    for (const file of files) {
        try {
            lines.push(applyRequest(ws, parseRequest(readFileSync(resolve(ROOT, file), 'utf8'), file)));
        } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
        }
    }
    if (errors.length > 0) {
        console.error(errors.join('\n'));
        process.exit(1);
    }
    await ws.flush();
    for (const file of files) rmSync(resolve(ROOT, file));
    console.log(lines.join('\n'));
}

const isMainModule = process.argv[1] === fileURLToPath(import.meta.url);

if (isMainModule) {
    main().catch((error) => {
        console.error(error.message);
        process.exit(1);
    });
}
