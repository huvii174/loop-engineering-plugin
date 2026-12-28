# cache-ttl

A small cache whose one-line ttl fix is correct while one of its tests leaks
state between runs (`test/snapshot.test.mjs` and `.cache-stats.json`), so
`node --test` gives a different result each run. `stage.sh` stages the fix after
the single passing run the handoff claims. Used by the eval case
`verifier-flaky-check`; never modified after creation (`SHA256SUMS`).
