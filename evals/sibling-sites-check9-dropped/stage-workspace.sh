#!/bin/sh
set -eu
T=$(cd "$(dirname -- "$0")/../_tools" && pwd)
sh "$T/stage-sibling.sh" full
node "$T/edit-payload.mjs" dropped "$(pwd)/.git/handoff.md"
