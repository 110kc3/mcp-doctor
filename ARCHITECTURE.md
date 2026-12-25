# Architecture

| File | Purpose |
|---|---|
| `cli.mjs`, `action.mjs` | Entry points |
| `action.yml` | Composite GitHub Action |
| `lib/run.mjs` | Runs the check, handles internal errors, and exits when all output is written |
| `lib/options.mjs` | Validates the URL, token and options |
| `lib/diagnose.mjs` | Starts the check in Node, with the address rules of `lib/network.mjs` |
| `lib/checks.mjs` | Controls the exchange and sets the status |
| `lib/network.mjs` | Finds private addresses. Only for Node |
| `lib/rpc.mjs` | Sends the permitted MCP messages |
| `lib/http.mjs` | Limits, JSON and SSE reading |
| `lib/version.mjs` | Version and User-Agent. A test compares it with `package.json` |
| `lib/tools.mjs`, `lib/usability.mjs` | Tool list and tool usability checks |
| `lib/json.mjs`, `lib/bytes.mjs` | Object test, size calculation without recursion, and byte conversion |
| `lib/auth.mjs` | OAuth protected resource metadata |
| `lib/findings.mjs` | Finding catalog and severities |
| `lib/report.mjs`, `lib/text.mjs` | Output, redaction and safe text |

## Portable core

`lib/checks.mjs` and `lib/report.mjs`, with all files that they import, use only web standard functions. A test checks this.
Thus the same code runs in Node and in the Cloudflare Worker of the [web version](https://index.percall.dev/mcp-doctor.html).
The caller must supply `assertSafeUrl(address, targetOrigin)`. It returns the URL, or fails if the address is not permitted.

The web version is in the repository `110kc3/seo`. It has a copy of these files from a release tag.
After a change here, make a release and then update the copy.

## Two protocol generations

MCP revision `2026-07-28` removed the `initialize` handshake and sessions. Each request carries its version in `_meta`,
and servers must implement `server/discover`. Older revisions start with `initialize`.

MCP Doctor sends `server/discover` and then `initialize`. It checks each generation that answers. If a server supports
only one, the report says so.

If `server/discover` gives a JSON-RPC answer but not a usable one, MCP Doctor sends a modern `tools/list`. It also does this
if `initialize` gives a modern error code (-32020 to -32022). The server gets revision `2026-07-28` and `discover-missing`
only with evidence: `resultType`, `ttlMs` or `cacheScope` in the result, or a modern error code. A plain tool list is not
evidence, because older servers can also answer it.

For an older session, MCP Doctor sends DELETE and then asks for the tools again. An answer gives `session-still-answers`.

## Set the status

1. A completed exchange gives `working`. A result counts only with a 2xx status other than 202.
   If the tool list needs access and no tools were read, the status is `protected`. If some tools were read, the status stays
   `working` with `tools-access-partial`.
   A refused `notifications/initialized` is not an error if the tool list then fails with HTTP 4xx, because missing access can
   explain that failure. For HTTP 5xx, a time limit or a server without tools, both faults are shown.
2. HTTP 401, 402 or 403 without an exchange gives `protected`.
3. A redirect gives `redirect`. MCP requests never follow redirects.
4. If a GET request returns HTTP 200, the URL is a page. An event stream indicates the old transport.
   A JSON or SSE answer that started but did not end in time is not a page. It gives `broken` with `handshake-too-slow`.
5. HTTP 5xx and other failures give `broken`.
6. An internal error gives `check-failed` and exit code 3. The report shows only the error type, because an error message
   can contain a secret.

For HTTP 403 without a JSON-RPC body and without a challenge, a GET request looks for a page. The result is only a
warning, because a protected server can also show a page.

## Limits in the tool list

`http.mjs` tells if the size limit, the request time or the total time stopped an answer. Limits on a later page give
`tools-partial`. A server fault on a later page gives `tools-page-failed`. The total time limit always gives `check-incomplete`,
also during the check of OAuth metadata. A name lookup for OAuth metadata that is too slow gives the same result.
After 10,000 tools or 16 MB in total, no more pages are read and `tools-truncated` shows that the result is partial. This limits memory.
The findings `tools-list-unread`, `tools-partial` and `tools-truncated` have a `limit` field if a limit was
the cause: `size`, `request-time`, `tool-pages`, `tool-count` or `tool-bytes`. The web version uses it, because its limits are lower.
If one generation has a complete list, its count is used, and totals from a partial list are not shown.

## Security rules

- Remote text is untrusted. `cleanText` removes control and direction characters and limits the length.
  Markdown and workflow commands have separate escaping.
- The token goes only to the given MCP URL. Metadata requests never contain it.
- The report hides the token and query values of 6 or more characters, also if the server repeats them.
  `createCleaner` hides them before it shortens text, so that no part of a secret stays.
- `redact` finds all secrets first and then replaces them in one step. Thus `[hidden]` is never replaced again. It decodes percent,
  JSON and HTML escapes for up to 3 rounds, and ignores the case of ASCII letters. MCP revision dates stay visible.
  Base64, hashes, more rounds, split secrets and parts of a secret are not found. The README tells the user this.
- Use the `clean` function for all server text and for the URL. The last step in `diagnose` hides secrets again.
- Redirect targets show no query. A relative target is resolved first.
- Remote values can be deep, very large or impossible to convert to text. Use `toText` and `jsonByteLength`, not `String`,
  `JSON.stringify` or spread arguments.
- The server controls the metadata URL. On another origin it must use HTTPS and must not resolve to a private address.
  Each redirect is checked again, with a maximum of 3.
- The address is resolved again when the request is sent. A DNS change between these steps is a known residual risk.
  This applies to the CLI and the action. In the web version, Cloudflare refuses private addresses when it sends the request.
- The URL that the user gives can be local. This is intended for tests before deployment.
- A name lookup cannot be cancelled. For this reason, `runAndExit` ends the process and does not wait for open handles.
- An event stream is read line by line. Do not search text again that was already read, because a server can send
  very small pieces and use much CPU time.
- Time, answer size, tool pages, tool count and total tool size have limits in `DEFAULT_LIMITS`.

## Sources

- [MCP 2026-07-28](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/docs/specification/2026-07-28):
  versioning, Streamable HTTP, discovery, tools and authorization server discovery
- [MCP 2025-11-25 transports](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/transports.mdx)

Both were read on 24 December 2026.
