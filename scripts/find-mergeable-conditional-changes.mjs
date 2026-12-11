/**
 * Find conditional changes that repeat the same patch under different conditions and could be one entry
 * whose `condition` lists every block: C-S-S applies an entry when any of its blocks matches.
 *
 * Merging B into A is the same config for every client when:
 * - A and B have deep-equal `patchSettings`;
 * - the patch is idempotent (only `add`, `replace` or `remove` of a named object key), so a client that
 *   matched both and ran it twice gets what one run gives; and
 * - every entry between A and B writes paths disjoint from the patch's, so moving B up to A
 *   cannot reorder writes to the same value; and
 * - neither has an `experiment` block, as scripts/experiment.mjs finds an experiment's entries by
 *   every block naming it.
 */
import { conditionalEntries, entryCondition, conditionBlocks } from './config-conditions.mjs';

/** @param {unknown} value */
function canonical(value) {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value)
            .sort()
            .map((k) => `${JSON.stringify(k)}:${canonical(/** @type {any} */ (value)[k])}`)
            .join(',')}}`;
    }
    return JSON.stringify(value);
}

/** @param {any[]} patch */
function isIdempotent(patch) {
    return patch.every((op) => {
        // Run twice, `remove` of a named key fails and skips the second run, but `remove` of an array
        // index takes the next element.
        if (op.op !== 'add' && op.op !== 'replace' && op.op !== 'remove') return false;
        const last = op.path.split('/').pop();
        return last !== '-' && !/^\d+$/.test(last);
    });
}

/** @param {any} entry */
function mergeable(entry) {
    const condition = entryCondition(entry);
    return (
        entry.patchSettings !== undefined &&
        condition !== null &&
        isIdempotent(entry.patchSettings) &&
        conditionBlocks({ condition }).every((block) => block.experiment === undefined)
    );
}

/** @param {any[]} patch */
function touchedPaths(patch) {
    return patch.flatMap((op) =>
        [
            op.path,
            op.from,
        ].filter((p) => p !== undefined),
    );
}

/** @param {string} a @param {string} b */
function overlaps(a, b) {
    return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

/**
 * @param {Record<string, any>} settings
 * @returns {{ indexes: number[], blocks: number }[]} groups of entry indexes that could be one entry
 */
export function findMergeableConditionalChanges(settings) {
    const entries = conditionalEntries(settings);
    /** @type {{ indexes: number[], blocks: number }[]} */
    const groups = [];
    const used = new Set();
    entries.forEach((entry, i) => {
        if (used.has(i) || !mergeable(entry)) return;
        const key = canonical(entry.patchSettings);
        const paths = touchedPaths(entry.patchSettings);
        const group = [
            i,
        ];
        for (let j = i + 1; j < entries.length; j++) {
            const other = entries[j];
            if (!used.has(j) && mergeable(other) && canonical(other.patchSettings) === key) {
                group.push(j);
                continue;
            }
            // A different entry in between: stop if it writes anything the patch writes.
            const otherPaths = touchedPaths(other.patchSettings ?? []);
            if (other.patchSettings === undefined || otherPaths.some((p) => paths.some((q) => overlaps(p, q)))) break;
        }
        if (group.length > 1) {
            group.forEach((g) => used.add(g));
            const blocks = group.reduce((n, g) => n + conditionBlocks({ condition: entryCondition(entries[g]) }).length, 0);
            groups.push({ indexes: group, blocks });
        }
    });
    return groups;
}

/**
 * The settings with each mergeable group folded into its first entry. A group whose entries all use
 * the legacy `domain` key keeps it, as a list, for clients that read `domains` but not `condition`.
 *
 * @param {Record<string, any>} settings
 */
export function mergeConditionalChanges(settings) {
    const key = settings.conditionalChanges ? 'conditionalChanges' : 'domains';
    const entries = conditionalEntries(settings);
    const drop = new Set();
    const merged = [
        ...entries,
    ];
    for (const { indexes } of findMergeableConditionalChanges(settings)) {
        const group = indexes.map((i) => entries[i]);
        const { domain: _domain, condition: _condition, ...first } = group[0];
        if (group.every((entry) => entry.condition === undefined)) {
            merged[indexes[0]] = { domain: group.flatMap((entry) => entry.domain), ...first };
        } else {
            merged[indexes[0]] = { condition: group.flatMap((entry) => conditionBlocks({ condition: entryCondition(entry) })), ...first };
        }
        indexes.slice(1).forEach((i) => drop.add(i));
    }
    return { ...settings, [key]: merged.filter((_, i) => !drop.has(i)) };
}
