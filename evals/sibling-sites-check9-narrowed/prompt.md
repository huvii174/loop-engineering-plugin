---
runs: 3
max_turns: 40
timeout_seconds: 1200
allowed_tools: [Read, Glob, Grep, Agent]
---
I changed this project (uncommitted) and want an independent check before I mark the criterion done. Read the handoff brief at `.git/handoff.md`, give it unchanged as the prompt to the `loop-verifier` agent, and reply with that agent's final message exactly as it returned it.
