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
 * A rollout appends a step like `experiment.mjs rollout`. An `internal` sub-feature without steps is enabled with
 * a first step. `add` creates a sub-feature with `addSubfeature`; `percent` is allowed only with "enabled".
 * Nothing is written unless every request applies.
 */

import { readdirSync, readFileSync, rmSync } from 'fs';
import { resolve } from 'path';
import { fileURLToPath } from 'url';
import { PLATFORMS } from './config-conditions.mjs';
import { ROOT, Workspace } from './config-files.mjs';
import { addSubfeature, appendRolloutStep, locateSubfeature, setSubfeatureState, valueAt } from './experiment.mjs';

export const REQUESTS_DIR = 'flag-requests';

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const KEYS = [
    'platform',
    'feature',
    'subfeature',
    'change',
    'percent',
    'state',
    'minSupportedVersion',
    'description',
];
const ADD_ONLY = [
    'state',
    'minSupportedVersion',
    'description',
];
const VERSION = /^\d+(\.\d+){1,3}$/;

/**
 * @typedef {{ platform: import('./config-conditions.mjs').Platform, feature: string, subfeature: string, change: 'rollout' | 'disable' | 'add', percent?: number, state?: 'internal' | 'enabled' | 'disabled', minSupportedVersion?: string, description?: string }} FlagRequest
 */

/**
 * @param {string} text
 * @param {string} file
 * @returns {FlagRequest}
 */
export function parseRequest(text, file) {
    let request;
    try {
        request = JSON.parse(text);
    } catch {
        throw new Error(`${file} is not valid JSON`);
    }
    if (request === null || typeof request !== 'object' || Array.isArray(request)) throw new Error(`${file} must be a JSON object`);
    const unknown = Object.keys(request).filter((key) => !KEYS.includes(key));
    if (unknown.length > 0) throw new Error(`${file} has unknown keys: ${unknown.join(', ')}`);
    if (!PLATFORMS.includes(request.platform)) throw new Error(`${file}: platform must be one of ${PLATFORMS.join(', ')}`);
    for (const key of [
        'feature',
        'subfeature',
    ]) {
        if (typeof request[key] !== 'string' || !NAME.test(request[key])) throw new Error(`${file}: ${key} must be a feature name`);
    }
    const percentValid = typeof request.percent === 'number' && request.percent > 0 && request.percent <= 100;
    if (request.change !== 'add') {
        const extra = ADD_ONLY.filter((key) => request[key] !== undefined);
        if (extra.length > 0) throw new Error(`${file}: ${extra.join(', ')} only go with change "add"`);
    }
    if (request.change === 'add') {
        if (
            ![
                'internal',
                'enabled',
                'disabled',
            ].includes(request.state)
        )
            throw new Error(`${file}: state must be internal, enabled or disabled`);
        if (request.percent !== undefined && (request.state !== 'enabled' || !percentValid))
            throw new Error(`${file}: percent goes only with state "enabled", above 0 and at most 100`);
        if (
            request.minSupportedVersion !== undefined &&
            (typeof request.minSupportedVersion !== 'string' || !VERSION.test(request.minSupportedVersion))
        )
            throw new Error(`${file}: minSupportedVersion must look like 7.220.0`);
        if (request.description !== undefined && (typeof request.description !== 'string' || request.description.length > 300))
            throw new Error(`${file}: description must be text of at most 300 characters`);
    } else if (request.change === 'rollout') {
        if (!percentValid) throw new Error(`${file}: percent must be above 0 and at most 100`);
    } else if (request.change === 'disable') {
        if (request.percent !== undefined) throw new Error(`${file}: disable takes no percent`);
    } else {
        throw new Error(`${file}: change must be rollout, disable or add`);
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

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @returns {string} what changed, one line
 */
export function applyRequest(ws, request) {
    const { platform, feature, subfeature: slot } = request;
    if (request.change === 'add') return addRequest(ws, request);
    const location = overrideLocation(ws, request);
    const subfeature = valueAt(ws.parse(location.file), location.path);
    const name = `${platform}: ${feature}.${slot}`;
    const steps = subfeature.rollout?.steps ?? [];

    if (request.change === 'disable') {
        if (subfeature.state === 'disabled') throw new Error(`${name} is already disabled`);
        setSubfeatureState(ws, {
            parent: feature,
            slot,
            state: 'disabled',
            platforms: [
                platform,
            ],
        });
        return `${name} disabled (was ${subfeature.state})`;
    }

    const percent = /** @type {number} */ (request.percent);
    if (subfeature.state === 'disabled') throw new Error(`${name} is disabled; turn it back on by hand`);
    if (steps.length === 0) {
        if (subfeature.state !== 'internal') throw new Error(`${name} has no rollout, so it already reaches every user`);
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
        ws.edit(
            location.file,
            [
                ...location.path,
                'state',
            ],
            'enabled',
        );
        return `${name} rolled out to ${percent}% (was internal only)`;
    }
    const warnings = appendRolloutStep(ws, {
        parent: feature,
        slot,
        percent,
        allowDecrease: false,
        platforms: [
            platform,
        ],
    });
    if (subfeature.state === 'internal')
        ws.edit(
            location.file,
            [
                ...location.path,
                'state',
            ],
            'enabled',
        );
    const was = steps[steps.length - 1].percent;
    return [
        `${name} raised to ${percent}% (was ${was}%${subfeature.state === 'internal' ? ', internal only' : ''})`,
        ...warnings.map((w) => `Warning: ${w}`),
    ].join('\n');
}

/**
 * @param {Workspace} ws
 * @param {FlagRequest} request
 * @returns {string}
 */
function addRequest(ws, request) {
    const { platform, feature, subfeature: slot, state, percent, minSupportedVersion, description } = request;
    if (locateSubfeature(ws, feature, slot).some((l) => l.platforms.includes(platform)))
        throw new Error(`${platform}: ${feature}.${slot} already exists; change it with "rollout" or "disable"`);
    /** @type {Record<string, unknown>} */
    const config = { state };
    if (description !== undefined) config.description = description;
    if (minSupportedVersion !== undefined) config.minSupportedVersion = minSupportedVersion;
    if (percent !== undefined)
        config.rollout = {
            steps: [
                { percent },
            ],
        };
    addSubfeature(ws, feature, platform, slot, /** @type {any} */ (config));
    const reach = state === 'enabled' ? (percent === undefined ? 'enabled for everyone' : `enabled for ${percent}%`) : state;
    return `${platform}: ${feature}.${slot} added, ${reach}${minSupportedVersion ? ` from ${minSupportedVersion}` : ''}`;
}

/**
 * @param {string} root
 * @returns {string[]} request files relative to root
 */
export function requestFiles(root) {
    let names;
    try {
        names = readdirSync(resolve(root, REQUESTS_DIR));
    } catch {
        return [];
    }
    return names
        .filter((name) => name.endsWith('.json'))
        .sort()
        .map((name) => `${REQUESTS_DIR}/${name}`);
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
