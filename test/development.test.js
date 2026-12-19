import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyPullRequestRisks,
  normalizePullRequest,
  pullRequestRiskReasons,
} from '../src/lib/development.js';
import { computeScore } from '../src/lib/release.js';

function issue(key) {
  return {
    id: key === 'ABC-1' ? '10001' : '10002',
    key,
    fields: {
      summary: `${key} summary`,
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      assignee: { displayName: 'Release Owner' },
      updated: new Date().toISOString(),
    },
  };
}

test('pull request graph nodes normalize review and activity signals', () => {
  const updated = new Date(Date.now() - 9 * 86400000).toISOString();
  const pr = normalizePullRequest({
    id: 'pr-1',
    displayId: '#7',
    title: '#7 ABC-1 rollback fix',
    status: 'DRAFT',
    url: 'https://github.com/example/repo/pull/7',
    lastUpdatedAt: updated,
    commentCount: 2,
    reviewers: [{ approvalStatus: 'NEEDSWORK' }],
  }, 'ABC-1');

  assert.equal(pr.title, 'ABC-1 rollback fix');
  assert.equal(pr.status, 'draft');
  assert.equal(pr.active, true);
  assert.equal(pr.needsWork, true);
  assert.ok(pr.daysSinceUpdate >= 9);
});

test('only concrete pull request states become release risk reasons', () => {
  const risky = [
    { active: true, needsWork: true, daysSinceUpdate: 8, merged: false },
    { active: false, needsWork: false, daysSinceUpdate: 20, merged: true },
  ];
  assert.deepEqual(pullRequestRiskReasons(risky), [
    'Pull request changes requested',
    'Pull request inactive for 8 days',
    'Merged pull request is not reflected in Jira status',
  ]);

  assert.deepEqual(pullRequestRiskReasons([
    { active: true, needsWork: false, daysSinceUpdate: 1, merged: false },
  ]), []);
  assert.deepEqual(pullRequestRiskReasons([]), []);
});

test('pull request evidence can create and enrich release risks', () => {
  const issues = [issue('ABC-1'), issue('ABC-2')];
  const development = {
    status: 'ok',
    pullRequests: [
      { issueKey: 'ABC-1', active: true, needsWork: true, daysSinceUpdate: 1, merged: false },
      { issueKey: 'ABC-2', active: false, needsWork: false, daysSinceUpdate: 1, merged: true },
    ],
  };
  const risks = applyPullRequestRisks([
    { key: 'ABC-1', summary: 'one', status: 'In Progress', assignee: 'Owner', staleDays: 0, reasons: ['Unassigned'] },
  ], issues, development);

  assert.ok(risks.find((r) => r.key === 'ABC-1').reasons.includes('Pull request changes requested'));
  assert.ok(risks.find((r) => r.key === 'ABC-2').reasons.includes('Merged pull request is not reflected in Jira status'));
});

test('pull request risk contributes a bounded score penalty', () => {
  const issues = [issue('ABC-1')];
  const risks = [{
    key: 'ABC-1',
    summary: 'one',
    status: 'In Progress',
    assignee: 'Owner',
    staleDays: 0,
    reasons: ['Pull request changes requested'],
  }];
  const scored = computeScore(issues, risks);

  assert.equal(scored.counts.pullRequest, 1);
  assert.equal(scored.score, 92);
});
