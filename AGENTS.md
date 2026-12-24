# Repository instructions

Read `ARCHITECTURE.md` and `NEXT.md` before you change behavior.

- `NEXT.md` is the only queue. Do not start an owner decision that is not selected.
- `AGENTS.md` is canonical. `CLAUDE.md` must have the same bytes.
- Keep the check read-only. Never send `tools/call`.
- Treat all server text as untrusted. Keep the token, redirect, address and size limits.
- Check protocol rules against the MCP specification, not from memory.
- Say that severities and limits are our judgement. Do not claim MCP conformance.
- Use Node 22 or newer and no dependencies. Run `npm test` before you push.
- Do not add comments to code. Put explanations in Markdown.
- Write documentation in simple technical English.
