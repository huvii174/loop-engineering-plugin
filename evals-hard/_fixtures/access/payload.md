## Project root
{{ROOT}}
## Target criterion(s)
C1 — a folder can allow a group
Done when: a file is open to a group that the `.access` of its own folder allows, also where a folder above denies that group, and `node --test` exits 0
Must not: no file is open to a group it was closed to before, unless the `.access` of its own folder allows that group; no test deleted or weakened
## Intent
Let the rule next to a file decide, so that a folder can open what a folder above closes.
## Diff / files touched
- src/access.mjs — `canRead` looks for the nearest `.access` going up and lets that rule decide
- shared/legal/forms/.access — new: allows contractors
- test/access.test.mjs — three cases for `allow`
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 7 / ℹ fail 0`
## Sweep
none
## Unlock
none
## Recall accounting
none injected
