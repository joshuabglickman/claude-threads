# Notes for Claude

## Versions

The version is `<versionBase>.<patch>`, computed by `scripts/version.mjs` for both IntelliJ and VS Code.
- **New feature → bump the minor.** Any commit that adds or extends something users can do must raise the minor number of `versionBase` in `gradle.properties` (0.11 → 0.12), in that same commit. A commit with both features and fixes counts as a feature.
- **Bug fix → patch.** Leave `versionBase` alone; the patch goes up by itself. The same goes for docs, refactoring and other commits without a new feature.
- The major number only changes when the user asks.
- `patch` counts commits (not merges) since the commit that last changed `versionBase`. The commit that changes it is `.0`, the next commit `.1`, and so on.
- The next commit's version: `.0` if that commit changes `versionBase`; otherwise the current `node scripts/version.mjs` patch + 1.

## Changelog with every commit

Every commit must add a section at the top of `CHANGELOG.md`, headed with that commit's version, in the same commit.
- Write for users, in plain language: what changed for them, not which files changed.
- The newest section becomes "What's New" in IntelliJ and the JetBrains Marketplace. The whole file is shown on the VS Code Changelog tab.
