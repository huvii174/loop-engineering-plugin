#!/bin/sh
exec node "$(dirname -- "$0")/../_tools/stage-office.mjs" two-lasts all
