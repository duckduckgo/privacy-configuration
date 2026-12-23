import fs from 'fs';
import path from 'path';
import { expect } from 'chai';

/**
 * Size caps on the authored config files in features/ and overrides/. They keep each file small enough
 * to review, merge and edit through tools. Shipped size is checked separately in file-size-tests.js.
 */
const ROOT = path.join(import.meta.dirname, '..');
const KB = 1024;
const DEFAULT_LIMIT = 100 * KB;

// Files already over the default limit. Split a file rather than raising its limit where you can.
const LIMITS = {
    'features/autoconsent.jsonc': Infinity, // CPM rules
    'features/element-hiding.jsonc': 300 * KB,
    'features/event-hub.jsonc': 300 * KB,
    'features/navigator-interface.jsonc': 300 * KB,
    'features/tracker-allowlist.jsonc': 300 * KB,
    'features/web-detection.jsonc': 300 * KB,
};

function authoredFiles() {
    return [
        'features',
        'overrides',
    ].flatMap((dir) =>
        fs
            .readdirSync(path.join(ROOT, dir), { recursive: true })
            .map((file) => path.posix.join(dir, String(file).split(path.sep).join('/')))
            .filter((file) => file.endsWith('.jsonc')),
    );
}

describe('Authored file size limits', () => {
    it('keeps every file in features/ and overrides/ within its limit', () => {
        const over = authoredFiles().flatMap((file) => {
            const limit = LIMITS[file] ?? DEFAULT_LIMIT;
            const size = fs.statSync(path.join(ROOT, file)).size;
            return size > limit
                ? [
                      `${file} is ${(size / KB).toFixed(1)} KB, over its ${limit / KB} KB limit`,
                  ]
                : [];
        });
        expect(over, 'Split these into smaller files, or raise their limit in tests/authored-file-size-tests.js').to.deep.equal([]);
    });

    it('only lists files that exist', () => {
        const missing = Object.keys(LIMITS).filter((file) => !fs.existsSync(path.join(ROOT, file)));
        expect(missing, 'Remove these from LIMITS in tests/authored-file-size-tests.js').to.deep.equal([]);
    });
});
