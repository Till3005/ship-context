import React from 'react';
import { Heading, Inline, Link, Lozenge, SectionMessage, Stack, Text } from '@forge/react';

function statusLabel(pr) {
  if (pr.needsWork) return 'changes requested';
  if (pr.active && pr.daysSinceUpdate >= 7) return `inactive ${pr.daysSinceUpdate}d`;
  if (pr.merged) return 'merged — update Jira';
  return pr.status;
}

function PullRequestLine({ pr }) {
  const label = `${pr.displayId} ${pr.title}`;
  return (
    <Text>
      {pr.url ? <Link href={pr.url} openNewTab>{label}</Link> : label}
      {` — ${pr.issueKey} · ${statusLabel(pr)}`}
    </Text>
  );
}

export function DevelopmentContext({ development }) {
  if (!development) return null;

  if (development.status === 'unavailable') {
    return (
      <SectionMessage appearance="warning">
        <Text>Teamwork Graph development context is unavailable for this user or site; the Jira release analysis is still complete.</Text>
      </SectionMessage>
    );
  }

  const counts = development.counts || {};
  const pullRequests = development.pullRequests || [];
  const activeCount = (counts.open || 0) + (counts.draft || 0);
  const visibleRiskCount = pullRequests.filter((pr) =>
    pr.needsWork || pr.merged || (pr.active && pr.daysSinceUpdate >= 7),
  ).length;

  return (
    <Stack space="space.100">
      <Heading size="medium">Development context</Heading>
      <Text>
        {development.queriedIssues}/{development.candidateIssues} unfinished issues checked in Teamwork Graph · {pullRequests.length} linked pull requests visible
      </Text>
      <Inline space="space.100">
        <Lozenge appearance="inprogress">{activeCount} active</Lozenge>
        <Lozenge appearance="success">{counts.merged || 0} merged</Lozenge>
        <Lozenge appearance="removed">{counts.needsWork || 0} changes requested</Lozenge>
        <Lozenge appearance="warning">{counts.stale || 0} inactive</Lozenge>
      </Inline>
      {development.status === 'partial' && (
        <SectionMessage appearance="warning">
          <Text>Some Teamwork Graph lookups were unavailable, so this development context is partial.</Text>
        </SectionMessage>
      )}
      {pullRequests.length === 0 ? (
        <Text>No linked pull requests are visible. Configure the GitHub Pull Requests connector or check Teamwork Graph permissions before relying on this signal.</Text>
      ) : (
        pullRequests.slice(0, 3).map((pr) => <PullRequestLine key={pr.id || `${pr.issueKey}-${pr.displayId}`} pr={pr} />)
      )}
      {visibleRiskCount > 3 && <Text>{visibleRiskCount - 3} additional pull-request risk signals are included in the risk table.</Text>}
    </Stack>
  );
}
