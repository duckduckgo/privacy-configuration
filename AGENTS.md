# Privacy Remote Configuration

This repository contains the privacy configuration files used by DuckDuckGo's Apps and Browser Extensions to control which privacy protections are enabled or disabled.

## Debugging

**Debugging guide:** `.cursor/rules/debugging.mdc` - Comprehensive debugging steps for remote config, including:
- Config version and hash validation (critical: clients ignore updates without version/hash bumps)
- Required fields (unprotectedTemporary, etc.)
- Config structure validation
- Using tooling to build and validate config
- PR automation for test links

## Choosing a fix

Before proposing a site fix, read the matching rule in `.cursor/rules/`:

| Fix | Rule |
|-----|------|
| Tracker allowlist | `tracker-allowlist.mdc` |
| Element hiding | `element-hiding.mdc` |
| Request blocklist | `request-blocklist.mdc` |
| User agent or client hints | `user-agent-client-hints.mdc` |

Files in `features/` and `overrides/` are JSONC (JSON with comments) and end in `.jsonc`. Read them with `readJsoncFile` from `util.js`, not `JSON.parse`.

## Experiments and rollouts

Change rollouts and run content scope experiments with `scripts/experiment.mjs`; split web detection detectors across cohorts with `scripts/web-detection-experiment.mjs`. Read [Rollouts and Experiments](docs/rollouts-and-experiments.md) first.

## Key Concepts

- **Features**: Files in `features/` directory control privacy protection enable/disable
- **Overrides**: Platform-specific configurations, one file per feature in `overrides/<platform>/`, named like the feature's file in `features/` (`overrides/ios/ai-chat.jsonc` overrides `features/ai-chat.jsonc`). Keys that are not features, such as `unprotectedTemporary`, stay in `overrides/<platform>-override.jsonc`
- **Exceptions**: Site-specific exceptions to disable features when they break site functionality
- **Unprotected entries**: Disable all protections (use only for severe breakage)

## Documentation

See `README.md` for full documentation including:
- Config maintainer documentation
- Feature implementer guides
- Schema writing guides
- Incremental rollout implementation
