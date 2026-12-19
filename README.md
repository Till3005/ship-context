# Ship Context

A Forge app for Jira that answers the question every release owner gets asked:
*is this version actually going to ship?*

Ship Context analyses a Jira fix version end-to-end — every issue in it, the
links between them, their recency, estimates and priorities — then connects
that delivery state with Confluence operational knowledge and linked GitHub
development work. It turns those signals into a readiness score (0–100), a
concrete risk list, and recommended next actions.

The same analysis powers every surface:

- **In-issue release gate** — a Jira issue panel (`jira:issuePanel`, UI Kit /
  `render: native`). Open any work item in a fix version and see the release
  verdict where triage already happens, then record that verdict as an audit
  comment written under the invoking user's own permissions.
- **Release readiness dashboard** — a Jira global page (`jira:globalPage`,
  UI Kit / `render: native`). Pick a project and a fix version to get the score,
  completion, status distribution, operational context, linked development
  context, the risky issues behind the counters, and suggested actions.
- **Release Copilot** — a `rovo:agent` that answers release-health questions in
  Rovo Chat using three tools (`get-release-status`, `list-release-risks`,
  `summarize-release`), with strict tool-usage rules so answers stay grounded.
- **Ship Context tools** — a managed MCP server (`rovo:mcp`) exposing the same
  three actions as MCP tools, so any MCP client can invoke them.
- **GitHub Pull Requests connector** — a `graph:connector` that ingests a
  repository and its pull requests into Teamwork Graph with Jira issue
  associations. The dashboard, issue panel and agent/MCP tools then read those
  graph links back to show or summarize active, merged, stale and
  changes-requested pull requests beside the release they affect.

## How the score works

`analyseRelease` (in `src/lib/release.js`) runs one JQL search over the fix
version's issues and computes:

- **Risks** — issues blocked by unresolved work, unfinished issues that block
  downstream work, issues not updated in 7+ days, unestimated issues,
  high/highest-priority unfinished issues, unassigned items, and flagged issues.
- **Development context** — for a bounded set of release issues, Teamwork Graph
  is queried for linked external pull requests. Concrete states can add risk:
  requested changes, an active pull request inactive for 7+ days, or merged
  code while the Jira issue remains unfinished. Missing graph data is never
  treated as a risk by itself; connector setup, scopes and permissions can all
  legitimately hide pull requests.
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

## GitHub connector setup

After installing the app, an Atlassian organization admin can connect a GitHub
repository from **Atlassian Administration → Connected apps → Ship Context →
Connections**. Enter the repository owner and name; a GitHub personal access
token is only needed for private repositories or higher API rate limits.

The connector extracts Jira issue keys from pull request titles, branches and
bodies, then writes repository and pull-request objects plus issue associations
to Teamwork Graph. Re-running a release analysis after ingestion shows the
linked pull requests in the development-context section when the requesting
user has permission to see them.

## Structure

- `manifest.yml` — modules: global page, issue panel, Rovo agent, MCP server,
  three actions, Teamwork Graph connector.
- `src/index.js` — resolver (dashboard and issue-panel data) + the three action
  handlers.
- `src/lib/release.js` — the shared release analysis (JQL, risk finding,
  scoring, summary text). Used by the dashboard, issue panel and agent/MCP tools.
- `src/lib/development.js` — Teamwork Graph pull-request lookup, normalisation
  and pull-request risk rules.
- `src/connector.js` — connector `validateConnection` / `onConnectionChange`
  handlers and GitHub → Teamwork Graph object mapping
  (`atlassian:repository`, `atlassian:pull-request`).
- `src/frontend/index.jsx` — the dashboard (UI Kit).
- `src/frontend/issuePanel.jsx` — the in-issue release gate and audit-comment
  action (UI Kit).
- `src/frontend/OperationalDocs.jsx` — shared Confluence context rendering.
- `src/frontend/DevelopmentContext.jsx` — shared Teamwork Graph development
  context rendering.
- `test/` — behavior tests for blocker semantics, ownership risk, empty
  releases, verdict text, connector mapping and pull-request risk rules.

## Development

```bash
npm test
npm run lint
forge lint
forge deploy --non-interactive -e development
forge install --non-interactive --upgrade --site <site> --product jira --environment development
```

After changing scopes or egress in `manifest.yml`, redeploy and reinstall
(major version upgrade approval required). If the app uses both Jira and
Confluence scopes, upgrade both product installations.
