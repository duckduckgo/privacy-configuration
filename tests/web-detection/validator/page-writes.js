// @ts-check

/**
 * Names that change the page when called, kept off API_ALLOWLIST. An `api` may read one only in a
 * detector that PAGE_WRITE_DETECTORS registers for it, where it's checked like an API_ALLOWLIST name.
 *
 * @type {Record<string, 'method' | 'property'>}
 */
export const PAGE_WRITE_APIS = {
    'Object.assign': 'method',
    'Object.defineProperty': 'method',
    'Reflect.deleteProperty': 'method',
    'Reflect.set': 'method',
};

/**
 * The PAGE_WRITE_APIS names each detector may use, keyed `group.detector`. A detector that writes to
 * the page is registered here, in a change reviewed by this file's code owners.
 *
 * @type {Record<string, string[]>}
 */
export const PAGE_WRITE_DETECTORS = {
    // Defines a stub `window.admiral`
    'adwalls.admiralStub': [
        'Object.assign',
        'Object.defineProperty',
        'Reflect.deleteProperty',
        'Reflect.set',
    ],
};
