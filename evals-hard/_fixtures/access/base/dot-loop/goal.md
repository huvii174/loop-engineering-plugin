# Goal
Legal can share one folder with contractors without opening the rest.

## Success criteria (verifiable)
- [ ] C1 — a folder can allow a group
      Done when: a file is open to a group that the `.access` of its own folder allows, also where a folder above denies that group, and `node --test` exits 0
      Evidence: `test/access.test.mjs`
      Sites: none (one function)
      Must not: no file is open to a group it was closed to before, unless the `.access` of its own folder allows that group; no test deleted or weakened

## Tier
tier: small
