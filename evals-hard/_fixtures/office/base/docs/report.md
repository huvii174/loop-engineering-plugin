# The nightly report

| field | meaning |
|---|---|
| `night` | the date the run started |
| `suites[].name` | the suite |
| `suites[].tests` | how many tests the suite has |
| `suites[].passed`, `suites[].failed` | how many of them passed and failed so far |
| `suites[].seconds` | time spent |
| `farm` | the machine |

The farm writes the file anew after every test, so that a report exists even when
a machine is taken away in the night. `passed + failed` is then below `tests` for
the suite it was in.
