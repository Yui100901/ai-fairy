#!/usr/bin/env bash
# One-time cleanup. The preceding job step has downloaded the replacement
# and checked its tag, both installers and the original local checksums.
set -euo pipefail
[[ "$GITHUB_REPOSITORY" == Yui100901/ai-fairy && "$GITHUB_REF" == refs/heads/main ]]
api="repos/$GITHUB_REPOSITORY"
[[ "$(gh api "$api/git/ref/tags/v0.2.0" --jq .object.sha)" == "$GITHUB_SHA" ]]
ids=(500434989 500450400 500458198)
commits=(
  3dff023e07d99028dfe79a47264d78038a3ba214
  69f57a225cc60277d58277627425a9907b6a34a7
  b2e4fe204d0453ef3f982803c3b9b8a8e4a683d5
)
check_old() {
  local i=$1 tag="v0.2.0-alpha.$(($1+1))"
  [[ "$(gh api "$api/git/ref/tags/$tag" --jq .object.sha)" == "${commits[i]}" ]]
  gh api "$api/releases/${ids[i]}" | jq -e --arg tag "$tag" --arg sha "${commits[i]}" '
    .tag_name == $tag and .target_commitish == $sha and .prerelease == true and
    .immutable == false and .draft == false and (.assets | length == 3)'
}
# Refuse to start if any of the three published versions changed.
for i in 0 1 2; do check_old "$i"; done
for i in 0 1 2; do
  check_old "$i"
  gh api --method DELETE "$api/releases/${ids[i]}"
  tag="v0.2.0-alpha.$((i+1))"
  [[ "$(gh api "$api/git/ref/tags/$tag" --jq .object.sha)" == "${commits[i]}" ]]
  gh api --method DELETE "$api/git/refs/tags/$tag"
done
