# Releasing PRSH

A release is a git tag. `scripts/freeze-version.py` reads the version from `git describe`, so there is no version number to bump anywhere. Pushing a `v*` tag runs `.github/workflows/build-release.yml`, which builds macOS arm64, macOS x86_64 and the Windows installer, launches each one (`--selftest`), and publishes the GitHub Release. Everything below is what happens before and after that push.

## Branches

| Branch | Holds |
|---|---|
| `main` | The latest release, exactly. Nothing lands here except a release. |
| `X.Y.Z` (e.g. `2.2.0`) | The next release, where work collects. Named for the version it becomes, so `test.yml` runs CI on it without being edited. |
| feature branches | Branch off the release branch and merge back into it, never into `main`. |

There is only ever one open release branch. A hotfix to the current release is just a patch release branch (`2.1.1`) cut from `main`. If a minor release branch is also open, merge the hotfix into it after it ships.

## Tags

- `vX.Y.Z` is a release. It is tagged on `main`, becomes GitHub's **Latest**, and every install sees it: 2.1+ through the in-app updater, older builds through the update toast.
- `vX.Y.Z-prerelease.N` is a prerelease. It is tagged on the release branch, and any hyphen makes the workflow publish it as a GitHub pre-release. `/releases/latest` skips prereleases, so **no install is told about one**. That makes a prerelease safe for checking real artifacts, but useless for testing the in-app updater (use `PRSH_UPDATE_FEED` for that; see CLAUDE.md, In-app updater).

Tags are annotated (`git tag -a`).

## Release notes

They are written **before** tagging, in `docs/releases/vX.Y.Z.md` on the release branch. The workflow uses that file as the release body for the release and for each of its prereleases, and GitHub appends its generated changelog link. A tag with no file gets the generated notes alone.

Write them for producers, not for us: what they can now do and what changed under them, plus an **Upgrading** section whenever anything needs a hand. Images go in `docs/images/` and are linked at the tag (`raw.githubusercontent.com/…/vX.Y.Z/docs/images/…`), so a later edit can't change a published release.

## Cutting a release

From the release branch's worktree:

1. **Green.** CI is green on the branch tip (`gh run list --branch X.Y.Z`). Run `./venv/bin/python scripts/check-submodule-pins.py`: a pin that only exists on this machine fails the build's checkout.
2. **Notes.** Commit `docs/releases/vX.Y.Z.md` and set `package.json`'s `version` (cosmetic, since nothing reads it, but it shouldn't lie). Push, and wait for green again.
3. **Prerelease** (optional, but do it whenever the release carries a dependency move, a new platform path or a packaging change):
   ```bash
   git tag -a vX.Y.Z-prerelease.1 -m "PRSH X.Y.Z prerelease 1"
   git push origin vX.Y.Z-prerelease.1
   ```
   When the workflow finishes, download an artifact and launch it against an isolated data folder (`PRSH_USER_DATA_DIR` · `PRSH_PORT` · `PRSH_NO_BROWSER`; see the `run-and-verify` skill). A fix goes on the branch, followed by `-prerelease.2`.
4. **Land on main.** `main` is always an ancestor of the release branch, so fast-forward it. The commit that gets tagged is then the exact one CI and the prerelease tested:
   ```bash
   git push origin X.Y.Z:main
   ```
   `git push` refuses this if `main` has moved, and it never should have.
5. **Tag.**
   ```bash
   git tag -a vX.Y.Z -m "PRSH X.Y.Z" origin/main
   git push origin vX.Y.Z
   ```
   `verify-version` fails the run before building if the tag and the resolved version disagree. The commit now carries both `vX.Y.Z` and its last prerelease tag, and `freeze-version.py` resolves an exactly-tagged commit to its highest version tag, so the release wins.
6. **Check what shipped.** `gh release view vX.Y.Z`: it is marked Latest, carries the three assets (`PRSH-macOS-arm64.zip`, `PRSH-macOS-x86_64.zip`, `PRSH-Setup.exe`) under **exactly those names**, because `server/updater.py` looks them up by name, and the body is the notes file.
7. **Tidy.** Delete the release branch and any feature branches it absorbed, close their PRs as merged, and open the next release branch from `main` when work starts on it.

## When a build breaks on a dependency

The builds `pip install .` with nothing locked, so a dependency's new release can break a platform overnight. 2.1.0's first prerelease failed on macOS x86_64 because caio 1.0.0 stopped shipping an Intel wheel. Pin around it in `build-constraints.txt`, which every build installs under, with the reason beside the pin, and tag the next prerelease. Remove the pin once the reason is gone.

## Re-releasing the same version

Prefer a patch release. If a just-published build has to be replaced (2.0.0 was, for the gc-overlay orphan fix), commit the fix to `main`, then **force-update** the tag. Never delete it: deleting a published release's tag can turn the release into a draft and make the workflow create a duplicate. Back up the body first.

```bash
gh release view vX.Y.Z --json body -q .body > /tmp/body.md
git tag -f -a vX.Y.Z -m "PRSH X.Y.Z" main && git push -f origin vX.Y.Z
# the workflow replaces same-named assets in place
gh release edit vX.Y.Z --notes-file /tmp/body.md
```

## Announcements

A release needs no announcement: the update toast is built from `/releases/latest`. The `announcements` branch is for anything else, and a release card there must carry a `max_version` so it disappears once a user is past that release.
