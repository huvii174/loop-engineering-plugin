# policies

A policy is a text under `policies/`. `ask(name, reviewer)` hands its text to a
reviewer and notes that in `reviews/<name>.json`: who, when, and the sha256 of the
text that was handed over. The reviewer reads it, which can take days, and calls
`approve(name, reviewer)`. `publish(name)` copies the policy to `site/`.
