#!/usr/bin/env bash
# Project worktree hook — creates / removes Claude agent worktrees.
#
# Your user-level Claude settings (~/.claude/settings.json) configure this
# hook at WorktreeCreate / WorktreeRemove. The runtime expects this script
# to actually CREATE the git worktree (on `create`) and echo its absolute
# path to stdout — that path is what the runtime uses to launch the agent.
# On `remove`, the path is passed as $2 (or $WORKTREE_PATH env var) and the
# hook tears down the worktree.
#
# Worktrees live next to the project repo (not inside it) so they don't
# pollute the main repo's working tree or pnpm node_modules layout. Path
# layout: `<parent-of-repo>/.<repo-name>-worktrees/agent-<ts>-<rand>/`.
#
# Each worktree starts from the repo's current HEAD in DETACHED state.
# The agent inside is expected to create / switch to whatever branch name
# it wants for its work.
#
# STDOUT contract: exactly one line — the worktree path — for `create`.
# Diagnostic / setup output must go to stderr (>&2) so it doesn't pollute
# the runtime's hookSpecificOutput parsing.

set -euo pipefail

action="${1:-}"

case "$action" in
  create)
    repo_root="$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel)"
    parent_dir="$(dirname "$repo_root")"
    repo_name="$(basename "$repo_root")"
    wt_dir="${parent_dir}/.${repo_name}-worktrees"
    mkdir -p "$wt_dir"

    # Unique, sortable id so parallel agents don't collide. Branch and
    # path share the id — handy for `git worktree list` triage.
    ts=$(date +%s)
    rand=$(od -An -N4 -i /dev/urandom | tr -d ' ')
    id="agent-${ts}-${rand}"
    worktree_path="${wt_dir}/${id}"

    base_ref=$(git -C "$repo_root" rev-parse HEAD)
    git -C "$repo_root" worktree add --detach "$worktree_path" "$base_ref" >&2

    echo "$worktree_path"
    ;;
  remove)
    worktree_path="${2:-${WORKTREE_PATH:-}}"
    if [ -z "$worktree_path" ]; then
      echo "worktree.sh remove: no path provided" >&2
      exit 1
    fi
    repo_root="$(git -C "$CLAUDE_PROJECT_DIR" rev-parse --show-toplevel)"
    git -C "$repo_root" worktree remove --force "$worktree_path" >&2 || true
    ;;
  *)
    echo "worktree.sh: unknown action '$action' (expected create|remove)" >&2
    exit 1
    ;;
esac
