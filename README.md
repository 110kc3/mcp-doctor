# MCP Doctor

MCP Doctor checks a remote MCP server from its URL. It is read-only and has no dependencies.
Its main purpose is to show how well a model can use your tools. It also checks the protocol.

## Use the web version

Open [index.percall.dev/mcp-doctor.html](https://index.percall.dev/mcp-doctor.html). It needs no installation.
It checks only public HTTPS servers, accepts no token and has lower limits than the CLI.

## Use the CLI

You need Node 22 or newer. Run it without an installation:

```bash
npx github:110kc3/mcp-doctor https://example.com/mcp
```

Or clone this repository and run:

```bash
node cli.mjs https://example.com/mcp
node cli.mjs https://example.com/mcp --json
node cli.mjs https://example.com/mcp --fail-on warning
```

| Exit code | Meaning |
|---|---|
| 0 | No finding at the threshold |
| 1 | One or more findings at the threshold |
| 2 | Wrong option, URL or token format |
| 3 | Internal error in MCP Doctor. The check is not complete |

The default threshold is `error`.
For exit code 3, the status is `check-failed`. The JSON output and the action outputs are still valid.

If the server needs a login, put a bearer token in `MCP_DOCTOR_TOKEN`. Do not put a token in the URL.
MCP Doctor sends the token only to the URL that you give, and only over HTTPS or to your own machine.
The report hides the token and URL query values that have 6 or more characters. It also hides a query key that has no value.
It hides them everywhere, also in the host name and path of the URL. MCP revision dates stay visible.

It finds a secret in upper or lower case, and with percent, JSON or HTML escapes, up to 3 times escaped.
A secret of 6 or 7 characters that itself contains escape codes, such as `%b0`, can also stay visible.
**It does not find** a secret that the server changes in another way: base64, a hash, more escapes, other text between
its characters, or only a part of the secret. Do not publish the report of a server that you do not trust.

## Use the GitHub Action

```yaml
- uses: actions/setup-node@v7
  with:
    node-version: 22
- uses: 110kc3/mcp-doctor@v0.1.0
  with:
    url: https://example.com/mcp
    fail-on: error
    token: ${{ secrets.MCP_TOKEN }}
```

`token` is optional. The outputs are `status`, `errors` and `warnings`.

## Tool checks

| Check | Severity |
|---|---|
| Total size of the tool definitions, a rough token estimate and the largest tools | Note, or warning above 100 KB |
| Parameters without a description | Note, or warning if more than half have none |
| Name with "." or more than 64 characters | Warning |
| No annotations | Note |
| No description, or a name outside the MCP recommendation | Warning |
| Duplicate name, no name, or an invalid `inputSchema` | Error |
| A later page is too slow or too large | Warning |
| A part of the list needs access, but another part is open | Warning |
| A later page has a server fault, or a cursor comes again | Error |

**The severities and limits are our judgement. They are not MCP rules.**

- The token estimate is bytes divided by 4. Real token counts are different for each model.
- Only top-level parameters are counted. A parameter that uses `$ref` counts as described.
- MCP accepts a "." in a name and up to 128 characters. Some model APIs accept only letters, digits, "_" and "-",
  up to 64 characters. For this reason the finding is only a warning.
- MCP says that tool names SHOULD be unique. We report a duplicate as an error, because a call to it is ambiguous.

## Results

| Status | Meaning |
|---|---|
| `working` | The server completed an MCP exchange. The report can still have errors |
| `protected` | HTTP 401, 402 or 403, and no tool list was read |
| `page` | A web page or a document, not a server |
| `redirect` | The URL redirects; the check stops |
| `unsupported-transport` | The URL seems to use the deprecated HTTP+SSE transport |
| `unreachable` | No answer |
| `broken` | An answer, but no MCP exchange |
| `check-failed` | Internal error in MCP Doctor |

For HTTP 401, MCP Doctor also looks for OAuth protected resource metadata (RFC 9728).
Its `resource` value can be the MCP URL or a parent path on the same origin.

If you supply a token and the server refuses it, the result depends on the evidence:

| Answer | Severity |
|---|---|
| HTTP 401, or `invalid_token` in the challenge | Error |
| `insufficient_scope` in the challenge | Error |
| Other HTTP 403 | Warning |

If only a part of the tool list needs access, the status is `working` and the report has the warning `tools-access-partial`.
This can occur on a later page, or if only one protocol generation needs access.

Some web pages refuse POST requests with HTTP 403. If a GET request then shows a page, the status stays `protected`
and the report has the warning `page-behind-refusal`. Use `--fail-on warning` to make this fail.

An answer counts only if the official clients can use it. A result with an HTTP error status or an SSE event without
its final blank line does not count. A wrong `Content-Type` on a successful JSON-RPC answer is an error.

## What it sends

It sends `server/discover`, `initialize`, `notifications/initialized` and `tools/list`.
It can also send a GET request to identify a page, and a DELETE request to end its own session.
It never sends `tools/call`.

## Difference from the official conformance suite

The [official suite](https://github.com/modelcontextprotocol/conformance) tests clients and servers against the
specification. It has many scenarios and validates messages against the MCP schema. Use it to prove conformance.

MCP Doctor is much smaller. It does not prove conformance. It identifies URLs that are not servers, and it reports
tool size, missing parameter descriptions and names that can cause problems in clients.

## Evidence

On 24 December 2026 the official suite was run on 20 listed servers. The stop rule needed at least 5 servers with
real protocol faults. The result was 0, so **the preset need test was not passed**. In the same sample, 7 servers had
more than 100 KB of tool definitions, and 11 had at least one parameter without a description.
The project started by owner decision. **Demand from server owners is not tested.**

## Limits

- It checks remote HTTP servers, not stdio servers.
- It stops after 45 seconds, 10 seconds for one answer or 4 MB in one answer. Time for name lookups is included.
- It asks for no more tool pages after 20 pages, 10,000 tools or 16 MB of tool definitions.
- If a limit stops the tool list after the first page, tool counts are partial and the report has a warning.
  If the first page is too slow or too large, there is no tool count and the report has an error.
- If the 45 seconds end before a check starts or completes, the report has the warning `check-incomplete`.
  If the tool list was not completed, tool counts are partial.
  This can occur if a server supports both protocol generations and answers slowly.
- It does not check resources, prompts, tool results or the login itself.
- It does not resume an SSE stream that the server closes before the answer.
- A 403 answer can come from bot protection and not from the MCP server.

## Test

```bash
npm test
```
