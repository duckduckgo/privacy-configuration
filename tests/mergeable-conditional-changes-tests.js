import { expect } from 'chai';
import { existsSync, readdirSync } from 'node:fs';
import { overrideFeatureDir, readJsoncFile } from '../util.js';
import platforms from '../platforms.js';
import { applyConditionalChanges } from '../scripts/config-conditions.mjs';
import { findMergeableConditionalChanges, mergeConditionalChanges } from '../scripts/find-mergeable-conditional-changes.mjs';

const lock = [
    { op: 'add', path: '/isLockedPage', value: 'enabled' },
];
const url = (u) => ({
    condition: [
        { urlPattern: u },
    ],
    patchSettings: lock,
});

describe('findMergeableConditionalChanges', () => {
    it('groups entries with the same idempotent patch', () => {
        const settings = {
            conditionalChanges: [
                url('https://a.test/*'),
                url('https://b.test/*'),
                url('https://c.test/*'),
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([
            {
                indexes: [
                    0,
                    1,
                    2,
                ],
                blocks: 3,
            },
        ]);
        expect(mergeConditionalChanges(settings).conditionalChanges).to.deep.equal([
            {
                condition: [
                    { urlPattern: 'https://a.test/*' },
                    { urlPattern: 'https://b.test/*' },
                    { urlPattern: 'https://c.test/*' },
                ],
                patchSettings: lock,
            },
        ]);
    });

    it('skips an entry between them that writes the same path', () => {
        const settings = {
            conditionalChanges: [
                url('https://a.test/*'),
                {
                    condition: [
                        { domain: 'a.test' },
                    ],
                    patchSettings: [
                        { op: 'replace', path: '/isLockedPage', value: 'disabled' },
                    ],
                },
                url('https://b.test/*'),
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([]);
    });

    it('merges past an entry between them that writes elsewhere', () => {
        const settings = {
            conditionalChanges: [
                url('https://a.test/*'),
                {
                    condition: [
                        { domain: 'x.test' },
                    ],
                    patchSettings: [
                        { op: 'add', path: '/other', value: 1 },
                    ],
                },
                url('https://b.test/*'),
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([
            {
                indexes: [
                    0,
                    2,
                ],
                blocks: 2,
            },
        ]);
    });

    it('skips patches that change result when run twice', () => {
        const append = [
            { op: 'add', path: '/list/-', value: 'x' },
        ];
        const settings = {
            list: [],
            conditionalChanges: [
                {
                    condition: [
                        { domain: 'a.test' },
                    ],
                    patchSettings: append,
                },
                {
                    condition: [
                        { domain: 'b.test' },
                    ],
                    patchSettings: append,
                },
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([]);
    });

    it('skips removing an array index, which takes the next element when run twice', () => {
        const removeFirst = [
            { op: 'remove', path: '/list/0' },
        ];
        const settings = {
            list: [
                'a',
                'b',
            ],
            conditionalChanges: [
                {
                    condition: [
                        { domain: 'a.test' },
                    ],
                    patchSettings: removeFirst,
                },
                {
                    condition: [
                        { domain: 'b.test' },
                    ],
                    patchSettings: removeFirst,
                },
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([]);
    });

    it('groups removing a named key', () => {
        const removeKey = [
            { op: 'remove', path: '/key' },
        ];
        const settings = {
            key: 'a',
            conditionalChanges: [
                {
                    condition: [
                        { domain: 'a.test' },
                    ],
                    patchSettings: removeKey,
                },
                {
                    condition: [
                        { domain: 'b.test' },
                    ],
                    patchSettings: removeKey,
                },
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([
            {
                indexes: [
                    0,
                    1,
                ],
                blocks: 2,
            },
        ]);
        const client = { injectName: 'android', version: undefined, cohorts: {}, domain: 'a.test' };
        expect(applyConditionalChanges(mergeConditionalChanges(settings), client).settings.key).to.equal(undefined);
    });

    it('folds legacy domain entries into condition blocks with the same result', () => {
        const patch = [
            { op: 'replace', path: '/state', value: 'enabled' },
        ];
        const settings = {
            state: 'disabled',
            domains: [
                { domain: 'www.youtube.com', patchSettings: patch },
                {
                    domain: [
                        'm.youtube.com',
                        'youtube-nocookie.com',
                    ],
                    patchSettings: patch,
                },
            ],
        };
        const merged = mergeConditionalChanges(settings);
        expect(merged.domains).to.have.length(1);
        for (const domain of [
            'www.youtube.com',
            'm.youtube.com',
            'youtube-nocookie.com',
            'example.com',
        ]) {
            const client = { injectName: 'android', version: undefined, cohorts: {}, domain };
            expect(applyConditionalChanges(merged, client).settings.state).to.equal(
                applyConditionalChanges(settings, client).settings.state,
            );
        }
    });
    it('leaves experiment entries apart, as the experiment scripts find them by condition', () => {
        const settings = {
            conditionalChanges: [
                { condition: { injectName: 'android', internal: true }, patchSettings: lock },
                { condition: { experiment: { experimentName: 'contentScopeExperiment1', cohort: 'treatment' } }, patchSettings: lock },
            ],
        };
        expect(findMergeableConditionalChanges(settings)).to.deep.equal([]);
    });
});

describe('conditional changes in features and overrides', () => {
    // Each file holds one feature: features/<feature>.jsonc and overrides/<platform>/<feature>.jsonc.
    for (const dir of [
        'features',
        ...platforms.map((platform) => overrideFeatureDir(platform)).filter((dir) => existsSync(dir)),
    ]) {
        for (const file of readdirSync(dir).filter((name) => name.endsWith('.jsonc'))) {
            it(`${dir}/${file} has no entries that could be merged into one`, () => {
                const features = { [file.replace(/\.jsonc$/, '')]: readJsoncFile(`${dir}/${file}`) };
                const found = Object.entries(features).flatMap(
                    ([
                        name,
                        feature,
                    ]) =>
                        feature?.settings
                            ? findMergeableConditionalChanges(feature.settings).map(
                                  ({ indexes }) =>
                                      `${name}: entries ${indexes.join(', ')} have the same patch; list their conditions in one entry`,
                              )
                            : [],
                );
                expect(found).to.deep.equal([]);
            });
        }
    }
});
