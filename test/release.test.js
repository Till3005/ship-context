import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyOperationalDocs, computeScore, findRisks, formatVerdictComment } from '../src/lib/release.js';

function issue(key, overrides = {}) {
  return {
    key,
    fields: {
      summary: `${key} summary`,
      status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } },
      priority: { name: 'Medium' },
      assignee: { displayName: 'Release Owner' },
      updated: new Date().toISOString(),
      created: new Date().toISOString(),
      issuelinks: [],
      timeestimate: 3600,
      issuetype: { name: 'Story' },
      resolution: null,
      ...overrides,
    },
  };
}

test('unassigned unfinished work is a named release risk', () => {
  const risks = findRisks([issue('ABC-1', { assignee: null })]);
  assert.equal(risks.length, 1);
  assert.ok(risks[0].reasons.includes('Unassigned'));

  const scored = computeScore([issue('ABC-1', { assignee: null })], risks);
  assert.equal(scored.counts.unassigned, 1);
  assert.ok(scored.score < 100);
});

test('inward blocker links are risks and downstream block links are visible', () => {
  const blocked = issue('ABC-1', {
    issuelinks: [{
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      inwardIssue: { key: 'ABC-2' },
    }],
  });
  const blocker = issue('ABC-2');
  const downstream = issue('ABC-3', {
    issuelinks: [{
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      outwardIssue: { key: 'ABC-4' },
    }],
  });

  const risks = findRisks([blocked, blocker, downstream]);
  assert.ok(risks.find((r) => r.key === 'ABC-1').reasons.includes('Blocked by unresolved issue'));
  assert.ok(risks.find((r) => r.key === 'ABC-3').reasons.includes('Blocks downstream work'));
});

test('a blocker inside the version that is done no longer counts as unresolved', () => {
  const blocked = issue('ABC-1', {
    issuelinks: [{
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      inwardIssue: { key: 'ABC-2' },
    }],
  });
  const doneBlocker = issue('ABC-2', {
    status: { name: 'Done', statusCategory: { key: 'done' } },
    resolution: { name: 'Done' },
  });

  const risks = findRisks([blocked, doneBlocker]);
  assert.equal(risks.find((r) => r.key === 'ABC-1'), undefined);
});

test('a linked blocker outside the version uses the status embedded in the link', () => {
  const blocked = issue('ABC-1', {
    issuelinks: [{
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      inwardIssue: {
        key: 'EXT-7',
        fields: { status: { statusCategory: { key: 'done' } }, resolution: { name: 'Done' } },
      },
    }],
  });

  assert.equal(findRisks([blocked]).length, 0);
});

test('empty releases expose zero risk counts instead of an incomplete shape', () => {
  const scored = computeScore([], []);
  assert.equal(scored.grade, 'No scope');
  assert.deepEqual(scored.counts, {
    blocked: 0,
    stale: 0,
    unestimated: 0,
    priority: 0,
    unassigned: 0,
    flagged: 0,
    pullRequest: 0,
  });
});

test('operational documents are classified into runbooks and incident history', () => {
  const docs = classifyOperationalDocs([
    { id: '1', title: 'ABC rollback runbook', _links: { webui: '/spaces/ABC/pages/1' } },
    { title: 'ABC outage postmortem', content: { id: '2', _links: { webui: '/spaces/ABC/pages/2' } } },
    { title: 'ABC architecture notes', url: '/spaces/ABC/pages/3' },
  ], 'https://example.atlassian.net/wiki');

  assert.equal(docs.runbooks.length, 1);
  assert.equal(docs.incidents.length, 1);
  assert.equal(docs.other.length, 1);
  assert.equal(docs.runbooks[0].url, 'https://example.atlassian.net/wiki/spaces/ABC/pages/1');
  assert.equal(docs.incidents[0].id, '2');
  assert.equal(docs.incidents[0].url, 'https://example.atlassian.net/wiki/spaces/ABC/pages/2');
  assert.equal(docs.other[0].url, 'https://example.atlassian.net/wiki/spaces/ABC/pages/3');
});

test('verdict comments carry the decision, score and leading risk', () => {
  const text = formatVerdictComment({
    grade: 'At risk',
    projectKey: 'ABC',
    version: '1.0',
    score: 62,
    donePercent: 70,
    risks: [{ key: 'ABC-9', reasons: ['Unassigned'] }],
  });
  assert.match(text, /At risk/);
  assert.match(text, /62\/100/);
  assert.match(text, /ABC-9/);
});
