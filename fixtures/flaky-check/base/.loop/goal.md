# Goal
Cache entries expire exactly at their time-to-live, so a value is never served past its ttl.

## Success criteria (verifiable)
- [ ] C1 an entry exactly ttl old is not returned
      Done when: `node --test` exits 0
      Must not: no test deleted or weakened; the ttl of a stored entry is not changed

## Tier
tier: small
