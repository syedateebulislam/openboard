# Release OpenBoardCLI to npm

The existing CI workflow publishes stable, unpublished versions on main after the Windows and Ubuntu unit/integration matrix is green. A normal main merge with an unchanged published version does not publish again.

## One-time npm setup

Open the package settings at https://www.npmjs.com/package/openboard-cli → Trusted publishing → GitHub Actions. Configure account `syedateebulislam`, repo `openboard`, workflow filename `ci.yml`, leave environment empty, and enable **Allow npm publish**. See the [npm trusted publishing guide](https://docs.npmjs.com/trusted-publishers/). Do not create or store a long-lived npm token in GitHub. OIDC direct publishing requires Node 22.14+ and npm 11.5.1+; CI uses Node 24. The first trusted publish must complete within two days of setting up the trusted publisher; if the connection expires, recreate it.

## Release procedure

1. Bump the stable package version and lockfile (for example, `npm version minor --no-git-tag-version`), synchronize the welcome banner in user-manual.md, and update release-facing docs.
2. Open a PR, pass all tests including packaging and smoke-installation for unpublished versions, then merge to main. CI repeats packaging and smoke-installation without npm write credentials; a separate main-only job verifies its checksum and publishes via the npm trusted publisher. It rechecks the registry under a concurrency lock to avoid duplicate versions or downgrade of latest.
3. The separate read-only **Verify public npm package** job waits up to one hour for npm automated review and public registry propagation. It checks the exact version, latest tag for a new publication, downloadable tarball integrity, and equality with the tested artifact. Already-published main versions get an independent public verification without publishing again.
4. If npm accepted the publish but verification times out, check the package Versions page for Validating; wait for review, then rerun only the failed **Verify public npm package** job. Do not rerun publishing, change credentials, or bump the version to recover a pending publication. If upload itself failed before acceptance, investigate the exact error first; retry only after confirming the version is not pending or published. The version gate skips an already-published version, preserves existing versions and fails closed if registry metadata cannot be verified. PR/develop runs never publish.

Version changes are intentional releases; avoid accidental bumps on ordinary changes. A failed publish must not be worked around by republishing an existing version. Keep website and agent documentation aligned with the released version.
