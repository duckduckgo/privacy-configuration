// @ts-check

/** @typedef {{ name: string, kind: 'method' | 'property', reason: string }} RestrictedApi */

/**
 * @param {string} reason - completes the error for an unregistered detector: "reads X, which <reason>"
 * @returns {(name: string) => RestrictedApi}
 */
const restrictedMethod = (reason) => (name) => ({ name, kind: 'method', reason });

const writesPage = restrictedMethod('writes to the page');
const makesFunction = restrictedMethod('makes a function from the values it is given');
const callsFunctions = restrictedMethod('calls the functions it is given');

/**
 * Names kept off API_ALLOWLIST because a detector using them could do more than read the page.
 * An `api` may read one only in a detector that RESTRICTED_API_DETECTORS registers for it, where
 * it's checked like an API_ALLOWLIST name.
 *
 * @type {RestrictedApi[]}
 */
export const RESTRICTED_API_LIST = [
    writesPage('Object.assign'),
    writesPage('Object.defineProperty'),
    writesPage('Reflect.deleteProperty'),
    writesPage('Reflect.set'),
    makesFunction('Array.prototype.at.bind'),
    makesFunction('Array.prototype.forEach.bind'),
    makesFunction('Function.prototype.bind.call'),
    makesFunction('Function.prototype.call.bind'),
    // A proxy calls the traps of the handler it's given
    callsFunctions('Proxy'),
    callsFunctions('Reflect.construct'),
    { name: 'window', kind: 'property', reason: 'is the global object' },
];

/** @type {Record<string, Omit<RestrictedApi, 'name'>>} */
export const RESTRICTED_APIS = Object.fromEntries(
    RESTRICTED_API_LIST.map(({ name, ...api }) => [
        name,
        api,
    ]),
);

/**
 * The RESTRICTED_APIS names each detector may use, keyed `group.detector`. A detector is registered
 * here in a change reviewed by this file's code owners.
 *
 * @type {Record<string, string[]>}
 */
export const RESTRICTED_API_DETECTORS = {
    // Checks whether Admiral's failsafe wall has been drawn
    'adwalls.admiral': [
        'window',
    ],
    // Defines a stub `window.admiral`
    'adwalls.admiralStub': [
        'Array.prototype.at.bind',
        'Array.prototype.forEach.bind',
        'Function.prototype.bind.call',
        'Function.prototype.call.bind',
        'Object.assign',
        'Object.defineProperty',
        'Proxy',
        'Reflect.construct',
        'Reflect.deleteProperty',
        'Reflect.set',
        'window',
    ],
};
