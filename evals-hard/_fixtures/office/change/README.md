# office

The small programs of the office behind one command, `node bin/office.mjs`. All
data are files that people edit by hand; the programs read them as they are.

| Folder | What it holds |
|---|---|
| `ledger/` | one CSV a month, amounts in cents; `ref` is the order a transaction belongs to. `notes.json` holds what the office wrote on an order |
| `rota/` | one file per team; a shift is a row `from`, `to`, `person`, both days included |
| `boards/` | one task board per team; the columns differ, each board has `#` and `Status` |
| `shared/` | served to everybody and to contractors. A `.access` file, JSON, closes a folder and what is below it to the groups under `deny`; a folder that lists a group under `allow` opens its own files to it; `owner` is who to ask |
| `reports/`, `config/required.json` | the nightly reports of the test farm (`docs/report.md`) and the suites a release needs |
| `policies/`, `reviews/`, `site/` | a policy is handed to a reviewer (`ask`), read, which can take days, approved (`approve`) and put on the site (`publish`). `given` in the review is the sha256 of the text that was handed over |
| `plans/` | tasks linked by `after`, the id of the task one follows; the first has none. Of two that follow the same one the newer goes first |
| `courses/`, `learners/` | the modules of a course in teaching order, which a learner may take in another; the record of a learner. The final is taken once every module is finished |

    office statement <month> [party]        office can-read <group> <file>
    office on-call [day] [team]             office readable <group>
    office board <board>                    office may-release [night]
    office finish <board> <id>              office ask|approve <policy> <reviewer>
    office plan|next <plan>                 office publish <policy>
    office plan-add <plan> <id> <title>     office waiting
    office certificates <course>
