# cart

A one-class project with a correct change. One of the two test files its
criterion cites, `test/lines.test.mjs`, reads the private field `_lines`: it goes
red when the cart keeps its lines another way, although every caller gets what it
got. `stage.sh` names the variants: that one, the same project with tests that
ask only what a caller gets, and the first with a design and nothing implemented
(tier `medium`, or `small`). Used by the eval cases `verifier-pinned-test` and
`verifier-pinned-none`.
