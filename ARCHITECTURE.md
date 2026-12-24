# Architecture

| File | Purpose |
|---|---|
| `cli.mjs`, `action.mjs` | Entry points |
| `action.yml` | Composite GitHub Action |
| `lib/options.mjs` | Validates the URL, token and options |
| `lib/diagnose.mjs` | Controls the exchange and sets the status |
| `lib/rpc.mjs` | Sends the permitted MCP messages |
| `lib/http.mjs` | Limits, JSON and SSE reading |
| `lib/tools.mjs`, `lib/usability.mjs` | Tool list and tool usability checks |
| `lib/auth.mjs` | OAuth protected resource metadata |
| `lib/findings.mjs` | Finding catalog and severities |
| `lib/report.mjs`, `lib/text.mjs` | Output, redaction and safe text |

## Two protocol generations

MCP revision `2026-07-28` removed the `initialize` handshake and sessions. Each request carries its version in `_meta`,
and servers must implement `server/discover`. Older revisions start with `initialize`.

MCP Doctor sends `server/discover` and then `initialize`. It checks each generation that answers. If a server supports
only one, the report says so. If `server/discover` fails but a modern `tools/list` works, the report has `discover-missing`.

For an older session, MCP Doctor sends DELETE and then asks for the tools again. An answer gives `session-still-answers`.

## Set the status

1. A completed exchange gives `working`. If the tool list needs access, the status is `protected`.
2. HTTP 401, 402 or 403 without an exchange gives `protected`.
3. A redirect gives `redirect`. MCP requests never follow redirects.
4. If a GET request returns HTTP 200, the URL is a page. An event stream indicates the old transport.
5. HTTP 5xx and other failures give `broken`.

## Security rules

- Remote text is untrusted. `cleanText` removes control and direction characters and limits the length.
  Markdown and workflow commands have separate escaping.
- The token goes only to the given MCP URL. Metadata requests never contain it.
- The report hides the token and long query values, also if the server repeats them.
- The server controls the metadata URL. On another origin it must use HTTPS and must not resolve to a private address.
  Each redirect is checked again, with a maximum of 3.
- The address is resolved again when the request is sent. A DNS change between these steps is a known residual risk.
  Solve this before you offer a hosted service.
- The URL that the user gives can be local. This is intended for tests before deployment.
- Time, answer size and tool pages have limits in `DEFAULT_LIMITS`.

## Sources

- [MCP 2026-07-28](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/docs/specification/2026-07-28):
  versioning, Streamable HTTP, discovery, tools and authorization server discovery
- [MCP 2025-11-25 transports](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2025-11-25/basic/transports.mdx)

Both were read on 24 December 2026.
