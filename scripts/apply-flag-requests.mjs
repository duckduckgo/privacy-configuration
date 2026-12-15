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
import { PLATFORMS, compareVersions, sameVersionFamily } from './config-conditions.mjs';
import { ROOT, Workspace } from './config-files.mjs';
import {
    EXPERIMENTS_FEATURE,
    addSubfeature,
    appendRolloutStep,
    fractionalRolloutWarnings,
    locateSubfeature,
    mergedFeature,
    setSubfeatureState,
    valueAt,
} from './experiment.mjs';

export const REQUESTS_DIR = 'flag-requests';

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const DOTTED_VERSION = /^\d+(\.\d+){1,3}$/;
const APPLE_PLATFORMS = [
    'ios',
    'macos',
];
const STATES = [
    'internal',
    'enabled',
    'disabled',
];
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

/**
 * @typedef {import('./config-conditions.mjs').Platform} Platform
 * @typedef {import('./config-conditions.mjs').Version} Version
 * @typedef {{ platform: Platform, feature: string, subfeature: string, change: 'rollout' | 'disable' | 'add', percent?: number, state?: 'internal' | 'enabled' | 'disabled', minSupportedVersion?: Version, description?: string }} FlagRequest
 */

/** @param {unknown} value */
const isPercent = (value) => typeof value === 'number' && value > 0 && value <= 100;

/**
 * Android gates by build number, the other platforms by a dotted app version.
 *
 * @param {unknown} value
 * @param {Platform} platform
 */
const isVersion = (value, platform) =>
    platform === 'android'
        ? Number.isInteger(value) && /** @type {number} */ (value) > 0
        : typeof value === 'string' && DOTTED_VERSION.test(value);

/**
 * @param {string} text
 * @param {string} file
 * @returns {FlagRequest}
 */
export function parseRequest(text, file) {
    if (!file.endsWith('.json')) throw new Error('request files must end in .json');
    let request;
    try {
        request = JSON.parse(text);
    } catch {
        throw new Error('not valid JSON');
    }
    if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error('must be a JSON object');
    if (typeof request.change !== 'string' || !Object.hasOwn(CHANGE_KEYS, request.change))
        throw new Error('change must be rollout, disable or add');
    const allowed = [
        ...COMMON_KEYS,
        ...CHANGE_KEYS[request.change],
    ];
    const extra = Object.keys(request).filter((key) => !allowed.includes(key));
    if (extra.length > 0) throw new Error(`change "${request.change}" doesn't take ${extra.join(', ')}`);
    if (!PLATFORMS.includes(request.platform)) throw new Error(`platform must be one of ${PLATFORMS.join(', ')}`);
    for (const key of [
        'feature',
        'subfeature',
    ]) {
        if (typeof request[key] !== 'string' || !NAME.test(request[key])) throw new Error(`${key} must be a feature name`);
    }
    if (request.minSupportedVersion !== undefined && !isVersion(request.minSupportedVersion, request.platform))
        throw new Error(`minSupportedVersion must be ${request.platform === 'android' ? 'a build number' : 'a version like 7.220.0'}`);
    if (request.change === 'rollout' && !isPercent(request.percent)) throw new Error('percent must be above 0 and at most 100');
    if (request.change === 'add') {
        if (!STATES.includes(request.state)) throw new Error(`state must be ${STATES.join(', ')}`);
        if (request.percent !== undefined && (request.state !== 'enabled' || !isPercent(request.percent)))
            throw new Error('percent goes only with state "enabled", above 0 and at most 100');
        if (request.description !== undefined && (typeof request.description !== 'string' || request.description.length > 300))
            throw new Error('description must be text of at most 300 characters');
    }
    return request;
}

/** @param {FlagRequest} request */
const requestName = (request) => `${request.platform}: ${request.feature}.${request.subfeature}`;

/**
 * The parent feature's minSupportedVersion on the request's platform.
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @returns {Version | undefined}
 */
const parentVersion = (ws, request) => mergedFeature(ws, request.feature, request.platform)?.minSupportedVersion;

/**
 * Compare a requested minSupportedVersion with the one gating the sub-feature now. iOS (7.x) and macOS (1.x)
 * versions look alike, so one from the other app is refused; other platforms' versions are a single line
 * (extension versions start with the year).
 *
 * @param {FlagRequest} request
 * @param {Version} version
 * @param {Version} gate
 */
function compareToGate(request, version, gate) {
    const mixedApps = APPLE_PLATFORMS.includes(request.platform) && !sameVersionFamily(version, gate);
    if (typeof version !== typeof gate || mixedApps)
        throw new Error(`${requestName(request)}: minSupportedVersion ${version} can't be compared with ${gate}`);
    return compareVersions(version, gate);
}

/**
 * The sub-feature in its override on the request's platform.
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function readSubfeature(ws, request) {
    const name = requestName(request);
    const location = locateSubfeature(ws, request.feature, request.subfeature).find((l) => l.platforms.includes(request.platform));
    if (!location) throw new Error(`${name} is not defined; to create it, use change "add"`);
    if (location.platforms.length > 1)
        throw new Error(`${name} is defined in ${location.file}, shared with ${location.platforms.join(', ')}; change it by hand`);
    const subfeature = valueAt(ws.parse(location.file), location.path);
    if (!STATES.includes(subfeature.state)) throw new Error(`${name} has no state of its own; change it by hand`);
    return { name, location, subfeature };
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @param {'enabled' | 'disabled'} state
 */
function setState(ws, request, state) {
    setSubfeatureState(ws, {
        parent: request.feature,
        slot: request.subfeature,
        state,
        platforms: [
            request.platform,
        ],
    });
}

/**
 * Apply one request to the workspace.
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @returns {string} what changed
 */
export function applyRequest(ws, request) {
    switch (request.change) {
        case 'add':
            return addRequest(ws, request);
        case 'disable':
            return disableRequest(ws, request);
        case 'rollout':
            return rolloutRequest(ws, request);
        default:
            throw new Error(`unknown change ${JSON.stringify(request.change)}`);
    }
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function disableRequest(ws, request) {
    const { name, subfeature } = readSubfeature(ws, request);
    if (subfeature.state === 'disabled') throw new Error(`${name} is already disabled`);
    setState(ws, request, 'disabled');
    return `${name} disabled (was ${subfeature.state})`;
}

/**
 * Sub-features are evaluated on their own, so they carry at least the parent's gating (REVIEW.md).
 *
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @param {Version} version
 */
function checkParentGate(ws, request, version) {
    const parent = parentVersion(ws, request);
    if (parent !== undefined && compareToGate(request, version, parent) < 0)
        throw new Error(`${requestName(request)}: minSupportedVersion is below ${request.feature}'s ${parent}`);
}

/**
 * Clients notice internal → enabled only through a higher minSupportedVersion (REVIEW.md), so the request must
 * give one above the version gating the sub-feature now: its own, or else its parent's.
 *
 * @param {FlagRequest} request
 * @param {Version | undefined} gate
 * @param {Version | undefined} requested
 * @returns {Version}
 */
function bumpedVersion(request, gate, requested) {
    const name = requestName(request);
    if (requested === undefined)
        throw new Error(
            `${name} goes from internal to enabled, which needs a higher minSupportedVersion${gate === undefined ? '' : ` than ${gate}`} in the request`,
        );
    if (gate !== undefined && compareToGate(request, requested, gate) <= 0)
        throw new Error(`${name}: minSupportedVersion must be above ${gate}`);
    return requested;
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 */
function rolloutRequest(ws, request) {
    const { name, location, subfeature } = readSubfeature(ws, request);
    const percent = /** @type {number} */ (request.percent);
    const last = subfeature.rollout?.steps?.at(-1)?.percent;
    const enabling = subfeature.state === 'internal';

    if (subfeature.state === 'disabled') throw new Error(`${name} is disabled; turn it back on by hand`);
    if (!enabling && request.minSupportedVersion !== undefined)
        throw new Error(`${name} is already enabled; change its minSupportedVersion by hand`);
    if (last === undefined && !enabling) throw new Error(`${name} has no rollout, so it already reaches every user`);
    if (last !== undefined && percent < last) throw new Error(`${name} is at ${last}%; lowering a rollout needs a manual edit`);
    if (last === percent && !enabling) throw new Error(`${name} is already at ${percent}%`);
    const version = enabling
        ? bumpedVersion(request, subfeature.minSupportedVersion ?? parentVersion(ws, request), request.minSupportedVersion)
        : undefined;
    if (version !== undefined) checkParentGate(ws, request, version);

    if (last === undefined) {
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
    } else if (percent > last) {
        appendRolloutStep(ws, {
            parent: request.feature,
            slot: request.subfeature,
            percent,
            allowDecrease: false,
            platforms: [
                request.platform,
            ],
        });
    }
    if (enabling) {
        setState(ws, request, 'enabled');
        ws.edit(
            location.file,
            [
                ...location.path,
                'minSupportedVersion',
            ],
            version,
        );
    }
    const was = last === undefined ? 'no rollout' : `${last}%`;
    const line = enabling
        ? `${name} enabled from ${version} at ${percent}% (was internal, ${was})`
        : `${name} raised to ${percent}% (was ${was})`;
    return withWarnings(line, percent, request.platform);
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
    if (request.minSupportedVersion !== undefined) checkParentGate(ws, request, request.minSupportedVersion);
    const version = request.minSupportedVersion ?? parentVersion(ws, request);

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
    return withWarnings(`${name} added, ${reach}${from}`, percent, platform);
}

/**
 * @param {string} line
 * @param {number | undefined} percent - the percent written, if any
 * @param {Platform} platform
 */
function withWarnings(line, percent, platform) {
    const warnings =
        percent === undefined
            ? []
            : fractionalRolloutWarnings(percent, [
                  platform,
              ]);
    return [
        line,
        ...warnings.map((warning) => `Warning: ${warning}`),
    ].join('\n');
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
            errors.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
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
