// Made-up people for the approvers tests. Team names match FALLBACK_OWNERS in .github/scripts/approvers.mjs.
export const FIXTURE_CODEOWNERS = `
* @daxtheduck
features/dax-updates.jsonc @daxtheduck @owner-alpha
/*.js @duckduckgo/config-aor
.github/ @duckduckgo/config-aor
`;

export const FIXTURE_APPROVERS = `
* @duckduckgo/config-aor @duckduckgo/breakage
schema/features/ @duckduckgo/config-aor @duckduckgo/breakage
/features/ @daxtheduck @duckduckgo/config-aor @duckduckgo/breakage
/overrides/ @daxtheduck @duckduckgo/config-aor @duckduckgo/breakage
features/fingerprinting-* @daxtheduck @duckduckgo/config-aor @owner-alpha @duckduckgo/breakage
overrides/windows-override.jsonc @daxtheduck @duckduckgo/config-aor @duckduckgo/platform-windows @duckduckgo/breakage
overrides/ios-override.jsonc @daxtheduck @duckduckgo/config-aor @duckduckgo/platform-apple @duckduckgo/breakage
`;

export function fixtureMembers() {
    return new Map([
        [
            '@duckduckgo/config-aor',
            [
                'config-one',
                'config-two',
            ],
        ],
        [
            '@duckduckgo/breakage',
            [
                'breakage-one',
            ],
        ],
        [
            '@duckduckgo/platform-windows',
            [
                'windows-one',
                'windows-two',
                'windows-lead',
            ],
        ],
        [
            '@duckduckgo/platform-apple',
            [
                'apple-one',
            ],
        ],
        [
            '@owner-alpha',
            [
                'owner-alpha',
            ],
        ],
    ]);
}
