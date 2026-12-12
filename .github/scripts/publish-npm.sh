#!/usr/bin/env bash
# charlotte's `npm` deploy target: builds and packs packages/charlotte, installs
# the tarball in an empty project as a user would, and publishes it. charlotte
# runs it at the release tag with CHARLOTTE_VERSION and CHARLOTTE_PRERELEASE.
#
# In GitHub Actions it publishes with npm trusted publishing and provenance (no
# token). Elsewhere npm asks for its own sign-in: only the first release, since
# npm sets a trusted publisher only on a package that exists.
# DRY_RUN=1 runs everything up to `npm publish --dry-run`.
set -euo pipefail

NAME='@billie-coop/charlotte'
DIR=packages/charlotte
: "${CHARLOTTE_VERSION:?run through charlotte deploy, or set CHARLOTTE_VERSION}"
PRERELEASE="${CHARLOTTE_PRERELEASE:-}"

VERSION=$(node -p "require('./$DIR/package.json').version")
if [[ "$VERSION" != "$CHARLOTTE_VERSION" ]]; then
  echo "$DIR/package.json is $VERSION, not $CHARLOTTE_VERSION" >&2
  exit 1
fi
if npm view "$NAME@$VERSION" version > /dev/null 2>&1; then
  echo "$NAME@$VERSION is already on npm" >&2
  exit 1
fi

bun run --filter "$NAME" build

# devDependencies aren't needed on the registry. Bun's pack writes out catalog:
# versions; the grep makes sure none is left in the packed package.json.
OUT=$(mktemp -d)
cp "$DIR/package.json" "$OUT/package.json.orig"
trap 'cp "$OUT/package.json.orig" "$DIR/package.json"' EXIT
(cd "$DIR" && npm pkg delete devDependencies && bun pm pack --destination "$OUT")
TARBALL=$(ls "$OUT"/*.tgz)
if tar -xOzf "$TARBALL" package/package.json | grep -qE '"(workspace|catalog):'; then
  echo "workspace: or catalog: version left in the packed package.json" >&2
  exit 1
fi

# Install it in an empty project, import it, and run the command it installs.
TRY="$OUT/try"
mkdir -p "$TRY"
(
  cd "$TRY"
  npm init --yes > /dev/null
  npm install --no-audit --no-fund "$TARBALL"
  node --input-type=module -e "await import('$NAME'); console.log('Imported $NAME')"
  ./node_modules/.bin/charlotte --version
)

DIST_TAG=latest
if [[ -n "$PRERELEASE" ]]; then DIST_TAG=next; fi
ARGS=("$TARBALL" --access public --tag "$DIST_TAG")
if [[ -n "${DRY_RUN:-}" ]]; then
  ARGS+=(--dry-run)
elif [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  ARGS+=(--provenance)
fi
npm publish "${ARGS[@]}"
