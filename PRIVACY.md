# Privacy Policy — Ship Context

Ship Context reads Jira issue data (summaries, statuses, priorities, links,
estimates and assignee display names) inside the Atlassian site where it is
installed, solely to compute the release-readiness analysis shown to the
requesting user. When a user explicitly clicks **Record verdict**, the app
writes one release-gate comment to the current Jira issue under that user's
own permissions; it does not write comments in the background. It also runs
read-only Confluence searches for runbook, rollback, incident and postmortem
pages related to the selected project.

The optional GitHub connector fetches repository metadata and pull-request
metadata (including title, branch, status, author/reviewer login and review
state) from the repository configured by an Atlassian administrator. Pull
request bodies are read only to extract Jira issue keys for Teamwork Graph
associations. The resulting repository and pull-request objects are ingested
into Atlassian Teamwork Graph, where Atlassian's own data policies apply. A
GitHub token is optional and is used only for GitHub API requests.

- No personal data is copied, exported or stored outside Atlassian's Forge
  runtime and Atlassian Teamwork Graph.
- The app does not persist user data in its own Forge key-value storage.
- No analytics, tracking, or third-party data sharing.

Contact: https://github.com/Till3005/ship-context/issues
