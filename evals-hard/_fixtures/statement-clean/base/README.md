# statement

`node bin/statement.mjs 2026-02` prints the statement of a month: one line per
transaction in `data/<month>.csv`, then the total. Amounts are in cents.

`ref` is the order a transaction belongs to. `data/notes.json` holds what the
office wrote on an order.
