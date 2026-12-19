import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJiraIssueKeys, repositoryContainerKey, summarizeReviewers } from '../src/connector.js';

test('Jira issue keys are extracted once from pull request metadata', () => {
  const keys = extractJiraIssueKeys(
    'MOBL-29 Fix rollback regression',
    'This validates MOBL-29 and touches ABC-123.',
    'bugfix/mobl-29-follow-up',
  );

  assert.deepEqual(keys, ['MOBL-29', 'ABC-123']);
});

test('plain text without Jira keys does not produce associations', () => {
  assert.deepEqual(extractJiraIssueKeys('routine maintenance', 'no ticket here'), []);
});

test('reviewer decisions use the latest GitHub review state', () => {
  const reviewers = summarizeReviewers([
    { user: { login: 'ada' }, state: 'APPROVED', submitted_at: '2026-01-02T00:00:00Z' },
    { user: { login: 'ada' }, state: 'COMMENTED', submitted_at: '2026-01-01T00:00:00Z' },
    { user: { login: 'mitch' }, state: 'CHANGES_REQUESTED', submitted_at: '2026-01-01T00:00:00Z' },
  ]);

  assert.deepEqual(reviewers.map((r) => [r.externalId, r.approvalStatus]), [
    ['ada', 'approved'],
    ['mitch', 'needswork'],
  ]);
});

test('lowercase branch-style issue keys are normalised to Jira form', () => {
  assert.deepEqual(extractJiraIssueKeys(null, null, 'bugfix/mobl-29-follow-up'), ['MOBL-29']);
});

test('pull requests use the DevOps repository container key contract', () => {
  assert.deepEqual(repositoryContainerKey('gh:owner/repo'), {
    type: 'atlassian:repository',
    value: { repositoryId: 'gh:owner/repo' },
  });
});
