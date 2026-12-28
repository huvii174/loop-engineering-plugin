# access

`shared/` is served to everybody in the company and to contractors. A folder may
hold a `.access` file, JSON: `deny` lists the groups that may not read what is in
the folder or below it; `owner` is who to ask. Everything else is open.
