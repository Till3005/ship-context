# Ship Context

A Forge app for Jira that answers the question every release owner gets asked:
*is this version actually going to ship?*

Ship Context analyses a Jira fix version end-to-end — every issue in it, the
links between them, their recency, estimates and priorities — then connects
that delivery state with Confluence operational knowledge (rollback/runbook
coverage and incident or postmortem history). It turns both into a readiness
score (0–100), a concrete risk list, and recommended next actions.
The same analysis powers four surfaces:

- **In-issue release gate** — a Jira issue panel (`jira:issuePanel`, UI Kit /
  `render: native`). Open any work item in a fix version and see the release
  verdict where triage already happens, then record that verdict as an audit
  comment written under the invoking user's own permissions.
- **Release readiness dashboard** — a Jira global page (`jira:globalPage`,
  UI Kit / `render: native`). Pick a project and a fix version to get the score,
  completion, status distribution, the risky issues behind the counters, and
  suggested actions.
- **Release Copilot** — a `rovo:agent` that answers release-health questions in
  Rovo Chat using three tools (`get-release-status`, `list-release-risks`,
  `summarize-release`), with strict tool-usage rules so answers stay grounded.
- **Ship Context tools** — a managed MCP server (`rovo:mcp`) exposing the same
  three actions as MCP tools, so any MCP client can invoke them.
- **GitHub Pull Requests connector** — a `graph:connector` that ingests a
  repository's pull requests into the Teamwork Graph, letting Rovo reason over
  Jira releases and the code behind them together.

## How the score works

`analyseRelease` (in `src/lib/release.js`) runs one JQL search over the fix
version's issues and computes:

- **Risks** — issues blocked by unresolved work, unfinished issues that block
  downstream work, issues not updated in 7+ days, unestimated issues,
  high/highest-priority unfinished issues, unassigned items, and flagged issues.
- **Score** — 100 minus weighted penalties per risk class, floored by a
  completion factor (`donePercent × 0.85`). Grades: On track ≥ 85,
  Minor concerns ≥ 70, At risk ≥ 50, Off track below that.
- **Operational context** — a Confluence CQL search for project-related
  runbook/rollback pages and incident/postmortem pages. Missing runbook
  coverage and relevant incident history become explicit recommended actions;
  if Confluence is unavailable or unauthorised, the UI says so rather than
  pretending no documents exist.
- **Suggested actions** — derived from the dominant risk classes and document
  coverage so the team knows where to start.

## Structure

- `manifest.yml` — modules: global page, Rovo agent, MCP server, three actions,
  Teamwork Graph connector.
- `src/index.js` — resolver (dashboard data) + the three action handlers.
- `src/lib/release.js` — the shared release analysis (JQL, risk finding,
  scoring, summary text). Used by the dashboard and all agent/MCP tools.
- `src/connector.js` — connector `validateConnection` / `onConnectionChange`
  handlers and GitHub → Teamwork Graph object mapping
  (`atlassian:repository`, `atlassian:pull-request`).
- `src/frontend/index.jsx` — the dashboard (UI Kit).
- `src/frontend/issuePanel.jsx` — the in-issue release gate and audit-comment
  action (UI Kit).
- `test/release.test.js` — behavior tests for blocker semantics, ownership
  risk, empty releases and verdict text.

## Development

```bash
npm test
npm run lint
forge deploy --non-interactive -e development
forge install --non-interactive --upgrade --site <site> --product jira
```

After changing scopes or egress in `manifest.yml`, redeploy and reinstall
(major version upgrade approval required).
