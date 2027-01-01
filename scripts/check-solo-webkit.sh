#!/usr/bin/env bash
# Use a dedicated WebKitGTK session. Run from the repository root after pnpm build:solo.
set -euo pipefail
[[ $(uname -s) == Linux && -s src-tauri/gen/solo-web/index.html ]] || {
  echo '需要 Linux 和单宠前端资源，请先在仓库根目录运行 pnpm build:solo。' >&2
  exit 1
}
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
root=$(cd "$root" && pwd -P)
# Build normally, then launch only the selected test with an empty environment.
# Do not pass Cargo's environment, the desktop bus or user services to the app.
cargo test --manifest-path src-tauri/Cargo.toml --locked --features solo-host --bin fairy-solo \
  --no-run --message-format=json-render-diagnostics >"$root/artifacts"
testbin=$(node -e '
  const tests = require("node:fs").readFileSync(0, "utf8").trim().split("\n").map(line => JSON.parse(line))
    .filter(m => m.reason === "compiler-artifact" && m.target.name === "fairy-solo" && m.profile.test && m.executable)
  if (tests.length !== 1) throw Error("expected a single fairy-solo test binary")
  console.log(tests[0].executable)
' <"$root/artifacts")
mkdir -m 700 "$root"/{home,config,data,state,cache,runtime,tmp}
cd "$root"
env -i PATH=/usr/bin:/bin LANG=C.UTF-8 HOME="$root/home" TMPDIR="$root/tmp" \
  XDG_CONFIG_HOME="$root/config" XDG_DATA_HOME="$root/data" XDG_STATE_HOME="$root/state" \
  XDG_CACHE_HOME="$root/cache" XDG_RUNTIME_DIR="$root/runtime" FAIRY_SOLO_WEBKIT_TEST=xvfb \
  GDK_BACKEND=x11 LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  timeout -k 5s 120s dbus-run-session -- xvfb-run -a "$testbin" \
    --ignored --exact smoke::linux_offline_webview --nocapture | tee "$root/output"
grep -q 'test result: ok. 1 passed;' "$root/output"
