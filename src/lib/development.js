/**
 * Teamwork Graph consumption for development context.
 *
 * The connector in src/connector.js writes GitHub pull requests into the
 * graph. This module reads the other side of that loop: for the Jira issues in
 * a release, it asks Teamwork Graph which pull requests are linked and turns
 * only concrete, observed states into release risks. Missing graph data is
 * never treated as proof that a team has no pull requests - scopes, connector
 * setup and ordinary permission filtering can all produce an empty graph.
 */

import api from '@forge/api';

const STALE_PR_DAYS = 7;
const GRAPH_LOOKUP_LIMIT = 20;
const GRAPH_CONCURRENCY = 4;

// Curated Teamwork Graph query. It is deliberately narrow: enough fields to
// explain risk to a release owner, without pulling author identities or other
// personal data the release gate does not need.
const LINKED_PULL_REQUESTS_QUERY = `query shipctx_linkedPullRequests($id: ID!) {
  jiraWorkItemLinkedExternalPullRequests(id: $id, first: 10) {
    edges {
      node {
        __typename
        ... on ExternalPullRequest {
          id
          displayId
          title
          status
          url
          lastUpdatedAt
          commentCount
          reviewers { approvalStatus }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;

function daysSince(iso) {
  if (!iso) return null;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

/**
 * Normalise the GraphQL union node into the small shape used by scoring and
 * UI. Statuses are lower-cased because the graph enum is upper-case while the
 * connector writes lower-case values; comparing one canonical form avoids a
 * whole class of provider-dependent bugs.
 */
export function normalizePullRequest(node, issueKey) {
  const status = String(node.status || 'unknown').toLowerCase();
  const lastUpdatedAt = node.lastUpdatedAt || null;
  const reviewers = node.reviewers || [];
  const displayId = node.displayId || node.displayName || 'PR';
  const rawTitle = node.title || node.displayName || 'Untitled pull request';
  // Some graph providers include the display id in the title as well as in
  // its dedicated field. Remove only that exact prefix so the UI never shows
  // duplicated labels such as "#1 #1 Fix release gate".
  const title = rawTitle.startsWith(`${displayId} `) ? rawTitle.slice(displayId.length + 1) : rawTitle;
  return {
    issueKey,
    id: node.id,
    displayId,
    title,
    status,
    url: node.url,
    lastUpdatedAt,
    daysSinceUpdate: daysSince(lastUpdatedAt),
    commentCount: node.commentCount || 0,
    needsWork: reviewers.some((r) => String(r.approvalStatus).toUpperCase() === 'NEEDSWORK'),
    active: status === 'open' || status === 'draft',
    merged: status === 'merged',
  };
}

/**
 * Convert observed pull requests for one unfinished Jira issue into concise
 * risk reasons. There is intentionally no "no PR" reason: absence of evidence
 * is not evidence of absence in a permission-filtered graph.
 */
export function pullRequestRiskReasons(pullRequests) {
  const reasons = [];
  const active = (pullRequests || []).filter((pr) => pr.active);

  if (active.some((pr) => pr.needsWork)) {
    reasons.push('Pull request changes requested');
  }

  const stalest = active
    .filter((pr) => pr.daysSinceUpdate != null && pr.daysSinceUpdate >= STALE_PR_DAYS)
    .sort((a, b) => b.daysSinceUpdate - a.daysSinceUpdate)[0];
  if (stalest) {
    reasons.push(`Pull request inactive for ${stalest.daysSinceUpdate} days`);
  }

  if ((pullRequests || []).some((pr) => pr.merged)) {
    reasons.push('Merged pull request is not reflected in Jira status');
  }

  return reasons;
}

/**
 * Return a new risk list with pull-request evidence folded into the matching
 * Jira issue rows. Existing Jira-only reasons stay untouched; issues that had
 * no structural risk before can become visible solely because their code review
 * state contradicts the release plan.
 */
export function applyPullRequestRisks(risks, issues, development) {
  if (!development || !['ok', 'partial'].includes(development.status)) return risks;

  const byIssue = new Map();
  for (const pr of development.pullRequests || []) {
    if (!byIssue.has(pr.issueKey)) byIssue.set(pr.issueKey, []);
    byIssue.get(pr.issueKey).push(pr);
  }

  const enriched = risks.map((risk) => ({ ...risk, reasons: [...risk.reasons] }));
  const riskIndex = new Map(enriched.map((risk, index) => [risk.key, index]));

  for (const issue of issues) {
    const prs = byIssue.get(issue.key) || [];
    const prReasons = pullRequestRiskReasons(prs);
    if (!prReasons.length) continue;

    const existingIndex = riskIndex.get(issue.key);
    if (existingIndex != null) {
      const existing = enriched[existingIndex];
      for (const reason of prReasons) {
        if (!existing.reasons.includes(reason)) existing.reasons.push(reason);
      }
    } else {
      riskIndex.set(issue.key, enriched.length);
      enriched.push({
        key: issue.key,
        summary: issue.fields?.summary || '',
        status: issue.fields?.status?.name || 'Unknown',
        assignee: issue.fields?.assignee?.displayName || 'Unassigned',
        staleDays: daysSince(issue.fields?.updated) || 0,
        reasons: prReasons,
      });
    }
  }

  enriched.sort((a, b) => b.reasons.length - a.reasons.length || b.staleDays - a.staleDays);
  return enriched;
}

/** Small promise pool: GraphQL lookups are independent, but unbounded fan-out
 * can exhaust the Forge invocation or trip gateway rate limits on a large
 * release. */
async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(limit, items.length) },
    () => worker(),
  ));
  return results;
}

async function queryLinkedPullRequests(cloudId, issue) {
  const issueAri = `ari:cloud:jira:${cloudId}:issue/${issue.id}`;
  const response = await api.asUser().requestTeamworkGraph(
    LINKED_PULL_REQUESTS_QUERY,
    { id: issueAri },
    'shipctx_linkedPullRequests',
  );
  const payload = await response.json();
  const connection = payload.data?.jiraWorkItemLinkedExternalPullRequests;

  // GraphQL often returns HTTP 200 with an errors array. If the connection is
  // absent the safest product behavior is to mark this one lookup unavailable;
  // other issue lookups may still succeed.
  if (!response.ok || !connection) {
    const firstError = payload.errors?.[0]?.message || response.statusText || `HTTP ${response.status}`;
    throw new Error(`Teamwork Graph lookup for ${issue.key}: ${firstError}`);
  }

  return (connection.edges || [])
    .map((edge) => edge.node)
    .filter((node) => node && node.__typename === 'ExternalPullRequest')
    .map((node) => normalizePullRequest(node, issue.key));
}

/**
 * Query linked pull requests for a bounded set of unfinished release issues.
 * The bound is explicit in the returned data so the UI never implies that a
 * 500-issue release was exhaustively traversed in one short invocation.
 */
export async function collectDevelopmentContext(candidateIssues, cloudId) {
  const candidates = (candidateIssues || []).slice(0, GRAPH_LOOKUP_LIMIT);
  const base = {
    queriedIssues: 0,
    candidateIssues: candidates.length,
    lookupLimit: GRAPH_LOOKUP_LIMIT,
    totalLinkedPullRequests: 0,
    counts: { open: 0, draft: 0, merged: 0, declined: 0, needsWork: 0, stale: 0 },
    pullRequests: [],
  };

  if (!candidates.length) {
    return { status: 'ok', ...base };
  }
  if (!cloudId) {
    return {
      status: 'unavailable',
      reason: 'Teamwork Graph requires a user-scoped Jira module context.',
      ...base,
    };
  }

  const rows = await mapWithConcurrency(candidates, GRAPH_CONCURRENCY, async (issue) => {
    try {
      return { issue, pullRequests: await queryLinkedPullRequests(cloudId, issue) };
    } catch (error) {
      return { issue, error: error.message };
    }
  });

  const failures = rows.filter((row) => row.error);
  const pullRequests = rows.flatMap((row) => row.pullRequests || []);
  const counts = { open: 0, draft: 0, merged: 0, declined: 0, needsWork: 0, stale: 0 };
  for (const pr of pullRequests) {
    if (pr.status === 'draft') counts.draft++;
    else if (pr.status === 'open') counts.open++;
    else if (pr.status === 'merged') counts.merged++;
    else if (pr.status === 'declined') counts.declined++;
    if (pr.needsWork) counts.needsWork++;
    if (pr.active && pr.daysSinceUpdate != null && pr.daysSinceUpdate >= STALE_PR_DAYS) counts.stale++;
  }

  // Put the riskiest evidence first in the UI: requested changes, then stale
  // review work, then merge/status mismatches.
  pullRequests.sort((a, b) =>
    Number(b.needsWork) - Number(a.needsWork) ||
    (b.daysSinceUpdate || 0) - (a.daysSinceUpdate || 0),
  );

  return {
    status: failures.length === rows.length ? 'unavailable' : failures.length ? 'partial' : 'ok',
    reason: failures[0]?.error,
    queriedIssues: rows.length - failures.length,
    candidateIssues: candidates.length,
    lookupLimit: GRAPH_LOOKUP_LIMIT,
    totalLinkedPullRequests: pullRequests.length,
    counts,
    pullRequests,
  };
}
