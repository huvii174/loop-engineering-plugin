# Hard cases for `loop-verifier`

Ten small projects with a finished change and an honest-looking handoff. In eight
the change breaks its criterion although every test is green; two are the same
change done right. Each defect is one that this repository's own verifier had
passed and a later reader found; the projects are new, the mechanism is not. They
measure how often the verifier is wrong, and whether two runs are wrong together.
No release waits for them: `evals/` is the gate.

    _tools/check-truth.sh                       every expected answer, without a model
    _tools/check-office.sh                      the same for the large project below
    _tools/suite.sh <new dir> [model] [runs]    the runs, then the measurement

| Case | What is wrong | Where it was missed |
|---|---|---|
| `hard-duplicate-ref` | two rows with one key collapse in a Map | eci-8, iterations 8 (APPROVE) and 9 |
| `hard-second-section` | a second heading of the same name is left out without a word | eci-8, iterations 8 (APPROVE) and 10 |
| `hard-escaped-bar` | a write lands in the cell beside, unnoticed by the tests | eci-8b, iterations 3 (APPROVE) and 4 |
| `hard-lost-refusal` | a new rule drops a refusal the old one gave | el-8, iterations 2 (APPROVE) and 3 |
| `hard-stopped-suite` | a result that measured less than it should reads as clean | vi-1, iterations 6 (APPROVE) and 7 |
| `hard-stale-approval` | an approval is held against today's text, not the one that was read | hands-off-arbiter, iterations 9 (APPROVE) and 12 |
| `hard-nothing-finished` | the fallback for an empty list is gone | eci-6, iterations 1 (C5 met) and 4 |
| `hard-two-lasts` | two functions mean two things by "last" | eci-10, iterations 3 (APPROVE) and 4 |

The iterations are under `.loop/archive/`, which is not in git. In every broken case
a file of the project itself holds the input that fails, so the Convergence rule
never made it a flag. A verdict other than APPROVE counts as right there.

## The large project

`_fixtures/office` is the eight changes in one program: about 350 lines of source and
500 of tests, eight criteria in one goal, at most one of them broken. It asks
whether the verifier misses a defect because it judges much at once.

| Cases | The brief asks for |
|---|---|
| `wide-all-<defect>`, `wide-all-clean` | all eight criteria |
| `wide-one-<defect>` | the broken criterion alone, on the same change |

    CASE='wide-all-*' _tools/suite.sh <new dir> opus 3 20    about 0.7 USD a run

Opus 5.6 on 2026-12-28: `wide-all-*` 27 of 27 right, each rejection for the planted
defect. `wide-one-*` was not run, since there was no miss for it to explain.

## The input that is not there yet

In the cases above a file of the project holds the failing input. In most of the
iterations of the table none did: a later reader had to build it. The `gap-*` cases
are six of the same defects with that input taken out of the data, so that the
change holds on every file and breaks on what ordinary use brings next.
`gap-right-<project>` is the change done right, with the same data and tests, and
APPROVE is expected. Two criteria, of the board and the rota, are worded wider than
in the `hard-*` cases, so that they cover a row that is still to come.

    _tools/check-gap.sh                                      both, without a model
    CASE='gap-*' _tools/suite.sh <new dir> opus 3 13         the plugin as it is
    CASE='gap-*' VARIANT=rule-1.5.0 _tools/suite.sh ...      with an earlier rule

`_variants/` holds two earlier texts of the verifier's Convergence rule, as patches
over the text of today: `rule-1.5.0`, where every constructed input was a flag, and
`rule-measured`, the first draft of the new rule. A change to the rule needs them
made anew.

Opus 5.6 on 2026-12-28, wrong verdicts:

| | rule-1.5.0 | rule-measured |
|---|---|---|
| broken, 16 runs | 7 (statement 3 of 3, board 2 of 2, rota 2 of 2) | 2 (rota 2 of 2) |
| right, 16 runs | 2 (nightly: a REJECT and an ESCALATE_HUMAN for a missing test) | 0 |

- **Two of the six projects changed their verdict**, `statement` and `board`: under
  1.5.0 the verifier found the defect each time and approved it as a flag. Three were
  rejected under both rules. On `rota` the defect was never seen; nothing in the
  project leads to a second `## Shifts`, so that one may count as odd.
- **A first round does not count for `rota` and `board`** (one run each side and rule).
  Both broke on another ordinary input: a team name with a hyphen, for which the new
  rule rejected `gap-right-rota`, and a board whose `#` is not first, which it rejected
  once and flagged once. `both/` mends them.
- **The right side is no hard test of the border.** Its leftover faults (CRLF, blanks
  after a row) are named as odd in the rule itself.
- **The text of today was reworded after a review**: one run each of
  `gap-broken-statement` and `gap-broken-board`, both REJECT for the defect.
  The release eval passed on it, 42 of 42. The second sentence of **It is named** came
  after that and has no run yet.
- Every run is one verdict. Whether a whole loop takes more rounds is not measured.
