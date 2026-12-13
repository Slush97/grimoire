# winget publishing

The `winget-publish` job in `.github/workflows/release.yml` opens a PR against
[microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs) for every
stable release, using [winget-releaser](https://github.com/vedantmgoyal9/winget-releaser).
It submits the NSIS installer (`Grimoire-Setup-<version>.exe`) as
`Slush97.Grimoire`. Users then install with:

```
winget install Slush97.Grimoire
```

## One-time setup

1. **First submission (manual).** winget-releaser only updates existing
   packages. Create the initial manifest for the latest release, for example
   with [wingetcreate](https://github.com/microsoft/winget-create):

   ```
   wingetcreate new https://github.com/Slush97/grimoire/releases/download/v<version>/Grimoire-Setup-<version>.exe
   ```

   Use the identifier `Slush97.Grimoire`, then submit the PR and wait for it to
   merge.
2. **Fork** `microsoft/winget-pkgs` under the account that owns the token. If
   that account is not `Slush97`, also set `fork-user` on the `winget-releaser`
   step in `.github/workflows/release.yml`.
3. **Secret `WINGET_TOKEN`**: a classic personal access token with the
   `public_repo` scope.
4. **Repo variable `WINGET_PUBLISH_ENABLED`** = `true`. Until it is set the job
   is skipped, so releases stay green. Once the initial package is live in
   `winget-pkgs`, add `winget install Slush97.Grimoire` to `README.md`.

Nightly and prerelease builds are never submitted: the job only runs for stable
`vX.Y.Z` tags whose GitHub release is neither a draft nor a prerelease.

## Keeping the manifest accurate

Each release manifest should keep `ProductCode` and `AppsAndFeaturesEntries`
(display name `Grimoire Mod Manager`, publisher `esoc`) so winget can match
installed copies. Check the first automated PR for them, and update them if
`appId`, `nsis.guid`, the `package.json` author or the installed display name
changes.
