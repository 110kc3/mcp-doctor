# NEXT

This file is the only queue.

## State on 25 December 2026

Version 0.1.1 has a CLI, a GitHub Action, a web version and local tests. The repository is public since 24 December 2026.
The tag `v0.1.1` exists. Its GitHub release is a draft, and the action is not on GitHub Marketplace yet.
It is not on npm.

Version 0.1.0 was never released, only tagged. Do not publish it: a hostile server can make it use much CPU time.

The preset need test was **not passed**: 0 of 20 listed servers had real protocol faults, and the threshold was 5.
The project started by owner decision. Tool usability is now the main value. Owner demand is not tested.

## Accepted work

- [ ] Owner: publish the draft release `v0.1.1` and select "Publish this Action to the GitHub Marketplace".
  GitHub permits this only on its website, after the owner accepts the Marketplace agreement.
- [ ] Measure use on or after 15 January 2027. Do not add features before this.

## Measure use

On 25 December 2026 there were 0 stars, 0 forks, 0 issues and 0 page views. GitHub counted 39 clones from 17 sources on
24 December, but our own tests, CI and automatic scanners make clones too. **Do not use clones as evidence.**

GitHub keeps traffic for only 14 days. Read it on or after 15 January, so that the first days are not in the data:

```bash
gh api repos/110kc3/mcp-doctor/traffic/views
gh api repos/110kc3/mcp-doctor/traffic/popular/referrers
```

There is demand if at least one of these is true. The limits are our judgement:

1. One issue, pull request or public workflow comes from a person who is not the owner.
2. At least 5 stars come from other people.
3. `by_path.mcp_check` in <https://index.percall.dev/api/stats.json> is at least 100. This counts all requests in 30 days,
   also refused requests and approximately 50 of our own tests.

If none is true, keep the tool as it is and stop the work on it.

## Owner decisions, not selected

1. Test demand with server owners before more features.
2. Publish the package to npm.
