#!/usr/bin/env bash
# Use the actual download names before hashing. GitHub replaces spaces in
# release filenames with dots. Avoid silently overwriting duplicate packages.
set -euo pipefail
shopt -s globstar nullglob
windows=(installers/**/*.exe)
linux=(installers/**/*.deb)
[[ ${#windows[@]} == 1 && ${#linux[@]} == 1 ]]
mkdir release
for source in "${windows[@]}" "${linux[@]}"; do
  name=${source##*/}
  name=${name// /.}
  [[ $name =~ ^[a-zA-Z0-9][a-zA-Z0-9_.+-]*$ ]]
  cp -- "$source" "release/$name"
done
cd release
sha256sum -- *.exe *.deb > SHA256SUMS
sha256sum --check --strict SHA256SUMS
