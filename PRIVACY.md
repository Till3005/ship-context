# Privacy Policy — Ship Context

Ship Context reads Jira issue data (summaries, statuses, priorities, links,
estimates and assignee display names) inside the Atlassian site where it is
installed, solely to compute the release-readiness analysis shown to the
requesting user. When a user explicitly clicks **Record verdict**, the app
writes one release-gate comment to the current Jira issue under that user's
own permissions; it does not write comments in the background. It also runs
read-only Confluence searches for runbook, rollback, incident and postmortem
pages related to the selected project.

- No personal data is copied, exported or stored outside Atlassian's Forge
  runtime. The app stores no user data in its own key-value store except
  per-connection connector configuration (repository owner/name).
- The optional GitHub connector fetches public repository metadata and pull
  request titles/branch names and ingests them into Atlassian's Teamwork Graph,
  where Atlassian's own data policies apply.
- No analytics, tracking, or third-party data sharing.

Contact: https://github.com/Till3005/ship-context/issues
