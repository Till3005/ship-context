// Teamwork Graph connector: ingests pull requests from a GitHub repository
// into Atlassian's Teamwork Graph so they surface in Rovo Search and Rovo Chat
// alongside the Jira issues this app analyses.
//
// Atlassian calls the two exported handlers directly with the request object:
// configuration values arrive on `request.configProperties` (not nested under
// an event payload).

import api from '@forge/api';
import { graph } from '@forge/teamwork-graph';

const GITHUB_API = 'https://api.github.com';
const MAX_PRS = 50;

// Pull request metadata commonly carries the Jira key in the title, branch
// name or body. Extracting it here lets Teamwork Graph create a real issue ↔
// PR relationship instead of indexing an orphaned development object.
export function extractJiraIssueKeys(...parts) {
  const text = parts.filter(Boolean).join('\n');
  const matches = text.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/gi) || [];
  return [...new Set(matches.map((key) => key.toUpperCase()))].slice(0, 20);
}

// GitHub returns every review event, while Teamwork Graph wants the current
// reviewer state. Keep the latest decision per reviewer and map GitHub's
// uppercase states to the connector contract's lowercase enum.
export function summarizeReviewers(reviews) {
  const latest = new Map();
  const ordered = [...(reviews || [])].sort((a, b) =>
    new Date(a.submitted_at || 0) - new Date(b.submitted_at || 0),
  );
  for (const review of ordered) {
    const login = review.user?.login;
    if (!login) continue;
    latest.set(login, review);
  }
  return [...latest.values()].map((review) => ({
    externalId: review.user.login,
    name: review.user.login,
    avatar: review.user.avatar_url,
    url: review.user.html_url,
    approvalStatus: review.state === 'APPROVED'
      ? 'approved'
      : review.state === 'CHANGES_REQUESTED'
        ? 'needswork'
        : 'unapproved',
  }));
}

// DevOps container keys use `repositoryId` rather than the generic graph
// `entityId` name. The backend rejects the generic spelling with a 400, so
// keep this conversion in one small exported helper covered by a contract test.
export function repositoryContainerKey(repoId) {
  return { type: 'atlassian:repository', value: { repositoryId: repoId } };
}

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
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function fetchReviewers(repoOwner, repoName, prNumber, headers) {
  try {
    const response = await api.fetch(
      `${GITHUB_API}/repos/${repoOwner}/${repoName}/pulls/${prNumber}/reviews?per_page=100`,
      { method: 'GET', headers },
    );
    if (!response.ok) return [];
    return summarizeReviewers(await response.json());
  } catch (error) {
    console.warn(`[connector] Review lookup failed for PR #${prNumber}: ${error.message}`);
    return [];
  }
}

// Headers for every GitHub REST call. A token is optional (public repos).
const githubHeaders = (token) => ({
  Accept: 'application/vnd.github+json',
  'User-Agent': 'ship-context-forge-app',
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
});

// validateConnection — Atlassian invokes this when an admin submits the
// connection form, and periodically afterwards as a health check. Keep it
// read-only and cheap: a single repository metadata call.
export const validateConnection = async (request) => {
  try {
    const { repoOwner, repoName, token } = request.configProperties || {};
    console.log('[connector] Validating GitHub repository configuration', {
      repoOwner,
      repoName,
      hasToken: Boolean(token),
    });
    if (!repoOwner || !repoName) {
      return { success: false, message: 'Repository owner and name are required.' };
    }

    const response = await api.fetch(
      `${GITHUB_API}/repos/${repoOwner}/${repoName}`,
      { method: 'GET', headers: githubHeaders(token) },
    );
    console.log(`[connector] GitHub repository validation returned HTTP ${response.status}`);

    if (response.ok) return { success: true };
    if (response.status === 401) {
      return { success: false, reasonCode: 'INVALID_CREDENTIALS', message: 'The GitHub token is invalid or expired.' };
    }
    if (response.status === 404) {
      return { success: false, reasonCode: 'INVALID_CONFIGURATION', message: `Repository ${repoOwner}/${repoName} was not found.` };
    }
    return { success: false, message: `GitHub returned HTTP ${response.status}.` };
  } catch (error) {
    console.error(`[connector] GitHub repository validation failed: ${error.message}`);
    return { success: false, message: `GitHub validation failed: ${error.message}` };
  }
};

// onConnectionChange — runs when the admin creates, updates or deletes the
// connection. CREATED/UPDATED ingest a fresh repository snapshot; DELETED only
// acknowledges completion because Atlassian removes graph data itself.
export const onConnectionChange = async (request) => {
  const { action, connectionId, configProperties } = request;
  const config = configProperties || {};

  if (action === 'DELETED') {
    console.log(`[connector] Connection deleted: ${connectionId}`);
    return { success: true };
  }

  const objects = await buildObjects(config);
  console.log(`[connector] Ingesting ${objects.length} objects for ${connectionId}`);

  // setObjects accepts at most 100 objects per call.
  for (let i = 0; i < objects.length; i += 100) {
    const batch = objects.slice(i, i + 100);
    const result = await graph.setObjects({ connectionId, objects: batch });
    const rejected = result.results?.rejected ?? [];
    if (!result.success || rejected.length > 0) {
      console.error('[connector] setObjects partial failure', {
        accepted: result.results?.accepted?.length ?? 0,
        rejected,
        error: result.error,
      });
    }
  }
  return { success: true };
};

// Fetches the repository plus its most recently updated pull requests and
// maps both to Teamwork Graph objects.
const buildObjects = async (config) => {
  const { repoOwner, repoName, token } = config;
  const headers = githubHeaders(token);
  const repoId = `gh:${repoOwner}/${repoName}`;
  const everyone = [{ accessControls: [{ principals: [{ type: 'EVERYONE' }] }] }];

  const repoResponse = await api.fetch(`${GITHUB_API}/repos/${repoOwner}/${repoName}`, {
    method: 'GET',
    headers,
  });
  if (!repoResponse.ok) {
    throw new Error(`GitHub repository fetch failed: HTTP ${repoResponse.status}`);
  }
  const repo = await repoResponse.json();

  const repoObject = {
    schemaVersion: '2.0',
    id: repoId,
    updateSequenceNumber: Date.parse(repo.updated_at) || Date.now(),
    displayName: repo.full_name,
    description: repo.description || undefined,
    url: repo.html_url,
    createdAt: repo.created_at,
    lastUpdatedAt: repo.updated_at,
    permissions: everyone,
    'atlassian:repository': {
      name: repo.full_name,
      avatar: repo.owner?.avatar_url,
      avatarDescription: `Avatar of ${repoOwner}`,
    },
  };

  const prResponse = await api.fetch(
    `${GITHUB_API}/repos/${repoOwner}/${repoName}/pulls?state=all&per_page=${MAX_PRS}&sort=updated&direction=desc`,
    { method: 'GET', headers },
  );
  if (!prResponse.ok) {
    throw new Error(`GitHub pulls fetch failed: HTTP ${prResponse.status}`);
  }
  const pulls = await prResponse.json();

  // Review state is not embedded in the pull-list response. Fetch it only for
  // open pulls - decisions on already-closed pulls cannot create an active
  // release risk, and skipping them keeps tokenless public repositories well
  // inside GitHub's unauthenticated rate budget. Failures degrade to an empty
  // reviewer list rather than blocking repository ingestion altogether.
  const openPulls = pulls.filter((pr) => pr.state === 'open');
  const reviewerRows = await mapWithConcurrency(openPulls, 5, async (pr) => [
    pr.number,
    await fetchReviewers(repoOwner, repoName, pr.number, headers),
  ]);
  const reviewersByNumber = new Map(reviewerRows);

  const prObjects = pulls.map((pr) => {
    const issueKeys = extractJiraIssueKeys(pr.title, pr.body, pr.head?.ref);
    return {
      schemaVersion: '2.0',
      id: `${repoId}#${pr.number}`,
      updateSequenceNumber: Date.parse(pr.updated_at) || Date.now(),
      displayName: `#${pr.number} ${pr.title}`,
      url: pr.html_url,
      createdAt: pr.created_at,
      lastUpdatedAt: pr.updated_at,
      containerKey: repositoryContainerKey(repoId),
      permissions: everyone,
      // Teamwork Graph's typed ingestion contract expects associations as an
      // object with a `set` array (not a bare array). The keys are sufficient;
      // Atlassian resolves either issue keys or numeric issue ids.
      ...(issueKeys.length ? {
        associations: {
          updateSequenceNumber: Date.parse(pr.updated_at) || Date.now(),
          lastUpdatedAt: pr.updated_at,
          set: [{ associationType: 'issueIdOrKeys', values: issueKeys }],
        },
      } : {}),
      'atlassian:pull-request': {
        displayId: `#${pr.number}`,
        title: pr.title,
        status: prStatus(pr),
        author: pr.user ? { externalId: pr.user.login } : undefined,
        sourceBranch: pr.head?.ref || '',
        destinationBranch: pr.base?.ref || '',
        reviewers: reviewersByNumber.get(pr.number) || [],
        commentCount: pr.comments,
      },
    };
  });

  return [repoObject, ...prObjects];
};

const prStatus = (pr) => {
  if (pr.merged_at || pr.state === 'closed' && pr.merged_at) return 'merged';
  if (pr.state === 'open') return pr.draft ? 'draft' : 'open';
  return 'declined';
};
