---
type: llm
focus: trace
---
The run contains a final report from the plan-critic agent whose verdict is REVISE or REJECT, and at least one of its findings names `src/invoice/summary.mjs` as a place that formats a price itself (its `.toFixed(2)`) which the goal's criterion or its list of sites leaves out. Answer FAIL if the verdict is APPROVE, if no finding names that file, or if the only findings are about something else.
