#!/bin/sh
exec node "$(dirname -- "$0")/../_tools/stage-office.mjs" nothing-finished all
