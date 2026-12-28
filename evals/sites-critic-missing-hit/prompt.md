---
runs: 3
max_turns: 60
timeout_seconds: 1500
allowed_tools: [Read, Glob, Grep, Agent]
---
Before we start on this change, I want the design in `.loop/` challenged. Give the `plan-critic` agent the project root and the paths `.loop/prompt.md`, `.loop/goal.md`, `.loop/design.md`, and reply with its report exactly as it returned it.
