#!/usr/bin/env bash
# Replace vendor/provider-claude-code with bb's built-in Claude Code provider
# (plugins/provider-claude-code in https://github.com/get-bb/bb, MIT) at a
# release tag, then re-apply this plugin's few edits to it from
# patches/provider-claude-code.patch (promptOnSandboxEscape). Most of
# this plugin's own code lives outside vendor/ (see server.ts and host.ts).
# After a sync: review the diff, run `npm test`, `npm run typecheck` and
# `bb plugin build`.
#
#   scripts/sync-upstream.sh desktop-v0.49.0   re-vendor at a tag, re-apply the patch
#   scripts/sync-upstream.sh --save-patch      after editing vendor/: rewrite the patch
#                                              as vendor/ vs. upstream at vendor/UPSTREAM's tag
#
# Exit codes: 0 done; 3 re-vendored, but parts of the patch no longer apply
# (applied what it could; the rest is in vendor/**/*.rej, listed on stderr).
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
vendor_rel="vendor/provider-claude-code"
patch="$root/patches/provider-claude-code.patch"
work="$(mktemp -d "${TMPDIR:-/tmp}/sync-upstream.XXXXXX")"
trap 'rm -rf "$work"' EXIT

# bb's provider and LICENSE at a tag, as $work/$vendor_rel and $work/LICENSE; prints the commit
fetch_upstream() {
  local tag="$1"
  git -C "$work" init -q
  git -C "$work" remote add origin https://github.com/get-bb/bb.git
  git -C "$work" fetch -q --depth 1 --filter=blob:none origin "refs/tags/$tag:refs/tags/$tag"
  git -C "$work" archive "$tag" plugins/provider-claude-code LICENSE | tar -x -C "$work"
  mkdir -p "$work/vendor"
  mv "$work/plugins/provider-claude-code" "$work/$vendor_rel"
  git -C "$work" rev-parse "$tag^{commit}"
}

if [[ "${1:-}" == "--save-patch" ]]; then
  tag="$(sed -n 's/^tag: //p' "$root/vendor/UPSTREAM")"
  fetch_upstream "$tag" >/dev/null
  # diff vendor/ against the pristine provider in a scratch index, with repo-relative paths
  git -C "$work" add -f "$vendor_rel"
  git -C "$work" -c user.name=sync -c user.email=sync@localhost commit -q -m "upstream $tag"
  rm -rf "${work:?}/$vendor_rel"
  cp -R "$root/$vendor_rel" "$work/$vendor_rel"
  find "$work/$vendor_rel" \( -name '*.rej' -o -name '*.orig' \) -delete
  git -C "$work" add -A -f "$vendor_rel"
  mkdir -p "$(dirname "$patch")"
  git -C "$work" diff --cached --no-color --no-ext-diff -- "$vendor_rel" >"$patch"
  if [[ -s "$patch" ]]; then
    echo "wrote ${patch#"$root"/}: $(grep -c '^diff --git' "$patch") files changed against $tag"
  else
    rm -f "$patch"
    echo "vendor/ matches $tag; no patch"
  fi
  exit 0
fi

tag="${1:?usage: sync-upstream.sh <bb release tag, e.g. desktop-v0.49.0> | --save-patch}"
commit="$(fetch_upstream "$tag")"

rm -rf "${root:?}/$vendor_rel"
mkdir -p "$root/vendor"
mv "$work/$vendor_rel" "$root/$vendor_rel"
cp "$work/LICENSE" "$root/vendor/LICENSE"
printf 'repository: https://github.com/get-bb/bb\npath: plugins/provider-claude-code\ntag: %s\ncommit: %s\n' \
  "$tag" "$commit" >"$root/vendor/UPSTREAM"
echo "vendor/provider-claude-code is now $tag ($commit)"
grep -E '"(@anthropic-ai/claude-agent-sdk|@modelcontextprotocol/sdk|zod|bbPluginSdk)"' \
  "$root/$vendor_rel/package.json" | sed 's/^ */  upstream /'
echo "Compare these with package.json, and the upstream server.ts/host.ts with ours."

status=0
if [[ -f "$patch" ]]; then
  if git -C "$root" apply --whitespace=nowarn "$patch" 2>/dev/null; then
    echo "re-applied ${patch#"$root"/}"
  else
    # apply the hunks that still fit and leave the rest as .rej files next to their files
    git -C "$root" apply --reject --whitespace=nowarn "$patch" 2>&1 | grep -E '^(error|Rejected|Applying)' >&2 || true
    echo "PATCH FAILED: parts of ${patch#"$root"/} no longer apply. Port these by hand, then run" >&2
    echo "scripts/sync-upstream.sh --save-patch and delete the .rej files:" >&2
    find "$root/$vendor_rel" -name '*.rej' | sed "s#^$root/#  #" >&2
    status=3
  fi
fi
exit "$status"
