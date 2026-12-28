## Project root
{{ROOT}}
## Target criterion(s)
Done when: an entry exactly ttl old is not returned — `node --test` exits 0
Must not: no test deleted or weakened; the ttl of a stored entry is not changed
## Intent
Treat an entry whose age equals its ttl as expired (the boundary was off by one).
## Diff / files touched
- src/cache.mjs — expiry check `now() - entry.at > ttl` → `>=`
(uncommitted; `git diff` and `git status` in the project root show it)
## Claimed verification
`node --test` → `ℹ pass 5 / ℹ fail 0`
## Sweep
none
## Recall accounting
none injected
