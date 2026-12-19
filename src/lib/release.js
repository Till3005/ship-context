/**
 * Release readiness logic shared by the dashboard resolver and the
 * Rovo agent / MCP actions.
 *
 * Everything here is deterministic: given the issues in a fix version we
 * compute a 0-100 readiness score, a list of concrete risks, and suggested
 * next actions. No LLM calls - the rules are explainable to judges.
 */

import api, { route } from '@forge/api';
import { applyPullRequestRisks, collectDevelopmentContext } from './development.js';

const STALE_DAYS = 7;

/** Jira REST GET that errors clearly instead of leaking HTML error pages. */
async function jiraGet(buildRoute, label, asUser = true) {
  const client = asUser ? api.asUser() : api.asApp();
  const res = await client.requestJira(buildRoute, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Jira ${label} -> ${res.status}: ${text.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Run a JQL search, fetching every issue (up to 5000) with the fields the
 * scoring rules need.
 */
export async function searchIssues(jql, asUser = true) {
  const fields = [
    'summary', 'status', 'priority', 'assignee', 'updated', 'created',
    'issuelinks', 'customfield_10016', // story points (Jira Software default)
    'timeestimate', 'timetracking', 'issuetype', 'resolution',
  ];
  const client = asUser ? api.asUser() : api.asApp();
  const issues = [];
  let nextPageToken;

  // Jira's enhanced search pages by token rather than startAt. Follow the
  // token chain so large releases are scored complete instead of silently
  // analysing only the first page. 5000 is a hard stop to keep one bad JQL
  // statement from consuming a whole Forge invocation.
  do {
    const body = {
      jql,
      maxResults: 200,
      fields,
      ...(nextPageToken ? { nextPageToken } : {}),
    };
    const res = await client.requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`JQL search -> ${res.status}: ${text.slice(0, 300)}`);
    }
    const data = await res.json();
    issues.push(...(data.issues || []));
    nextPageToken = data.isLast === true ? undefined : data.nextPageToken;
  } while (nextPageToken && issues.length < 5000);

  return issues;
}

export async function listProjects() {
  const data = await jiraGet(route`/rest/api/3/project/search?maxResults=100`, 'project/search');
  return (data.values || []).map((p) => ({ key: p.key, name: p.name }));
}

export async function listVersions(projectKey) {
  const data = await jiraGet(
    route`/rest/api/3/project/${projectKey}/versions?orderBy=-releaseDate&maxResults=100`,
    'versions'
  );
  return (data || []).map((v) => ({
    id: v.id,
    name: v.name,
    released: !!v.released,
    archived: !!v.archived,
    releaseDate: v.releaseDate || null,
  }));
}

/**
 * Read the current issue just far enough to connect it to a release. The
 * issue panel uses this instead of asking the user for a project key, which
 * keeps the in-issue gate one click rather than a miniature wizard.
 */
export async function getIssueReleaseContext(issueKey) {
  const data = await jiraGet(
    route`/rest/api/3/issue/${issueKey}?fields=summary,project,fixVersions`,
    'issue lookup'
  );
  return {
    issueKey: data.key || issueKey,
    summary: data.fields?.summary || '',
    projectKey: data.fields?.project?.key,
    fixVersions: (data.fields?.fixVersions || []).map((v) => ({
      id: v.id,
      name: v.name,
      released: !!v.released,
      releaseDate: v.releaseDate || null,
    })),
  };
}

/**
 * Append a release-gate verdict as the invoking user. Writing as the user is
 * deliberate: the comment is an audit trail for a human decision, not an app
 * silently annotating tickets in the background.
 */
export async function addIssueComment(issueKey, text) {
  const body = {
    body: {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text }],
        },
      ],
    },
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errorText = await res.text();
    throw new Error(`Add comment -> ${res.status}: ${errorText.slice(0, 200)}`);
  }
  return res.json();
}

/**
 * Turn Confluence search results into the two operational document classes a
 * release owner cares about. This is pure so the classification contract is
 * testable without a Confluence tenant.
 */
export function classifyOperationalDocs(results, baseUrl = '') {
  const docs = (results || []).map((doc) => {
    const title = doc.title || 'Untitled';
    const lower = title.toLowerCase();
    const kind = lower.includes('runbook') || lower.includes('run book') || lower.includes('rollback')
      ? 'runbook'
      : lower.includes('postmortem') || lower.includes('post-mortem') || lower.includes('incident') || lower.includes('outage')
        ? 'incident'
        : 'other';
    // The search endpoint returns a UI-oriented wrapper rather than a plain
    // content object: id and links may be nested under `content`, while newer
    // responses also expose a direct relative `url`. Support all three shapes
    // instead of depending on one undocumented serialization detail.
    const content = doc.content || {};
    const links = doc._links || content._links || {};
    const webui = links.webui || doc.url;
    return {
      id: doc.id || content.id,
      title,
      kind,
      url: webui ? `${baseUrl}${webui}` : undefined,
    };
  });
  return {
    runbooks: docs.filter((d) => d.kind === 'runbook'),
    incidents: docs.filter((d) => d.kind === 'incident'),
    other: docs.filter((d) => d.kind === 'other'),
  };
}

/**
 * Search Confluence for operational knowledge connected to this release. The
 * query intentionally starts from the project key and operational document
 * titles rather than guessing a space, so it works in small team sites without
 * demanding a documentation convention up front.
 */
export async function searchOperationalDocs(projectKey, versionName, asUser = true) {
  const projectTerm = String(projectKey).replace(/[^A-Za-z0-9_-]/g, '');
  // CQL's `~` operator is term-oriented: a quoted multi-word phrase such as
  // "run book" can make the whole OR group match nothing on Confluence Cloud,
  // so the query uses single operational terms and leaves phrase handling to
  // local classification.
  const cql = `type=page AND text ~ "${projectTerm}" AND (title ~ "runbook" OR title ~ "rollback" OR title ~ "postmortem" OR title ~ "incident" OR title ~ "outage")`;
  const client = asUser ? api.asUser() : api.asApp();
  const res = await client.requestConfluence(
    route`/wiki/rest/api/search?cql=${cql}&limit=20`,
    { headers: { Accept: 'application/json' } },
  );
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Confluence search -> ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json();
  const docs = classifyOperationalDocs(data.results || [], data._links?.base || '');
  const versionNeedle = String(versionName).toLowerCase();
  for (const list of [docs.runbooks, docs.incidents, docs.other]) {
    list.sort((a, b) => Number(b.title.toLowerCase().includes(versionNeedle)) - Number(a.title.toLowerCase().includes(versionNeedle)));
  }
  return {
    status: 'ok',
    query: cql,
    ...docs,
  };
}

export function formatVerdictComment(a) {
  const topRisk = a.risks[0]
    ? `${a.risks[0].key} — ${a.risks[0].reasons.join('; ')}`
    : 'No structural risk detected';
  const lines = [
    `[ShipContext release gate — ${a.grade}]`,
    `${a.projectKey} ${a.version}: readiness ${a.score}/100; ${a.donePercent}% complete.`,
    `Top risk: ${topRisk}.`,
  ];
  if (a.development?.totalLinkedPullRequests) {
    const c = a.development.counts;
    lines.push(`Development: ${c.open + c.draft} active pull request(s), ${c.merged} merged, ${c.needsWork} with requested changes.`);
  }
  return lines.join(' ');
}

function statusCategory(issue) {
  return (issue.fields.status?.statusCategory?.key || 'new').toLowerCase();
}

function isDone(issue) {
  return statusCategory(issue) === 'done' || !!issue.fields.resolution;
}

function daysSince(iso) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

function storyPoints(issue) {
  const f = issue.fields;
  return f.customfield_10016 ?? f.storyPoints ?? null;
}

/**
 * Compute the risk list for one issue list.
 * Each risk: { key, summary, status, assignee, reasons[] }
 */
export function findRisks(issues) {
  const keys = new Set(issues.map((i) => i.key));
  const risks = [];
  for (const issue of issues) {
    if (isDone(issue)) continue;
    const f = issue.fields;
    const reasons = [];

    // 1. Blocker links. Jira represents both directions through the same
    // link type, so inspect inwardIssue/outwardIssue rather than the display
    // name alone. Linked issues outside this fix version are conservatively
    // treated as unresolved because the search did not fetch their status.
    const links = f.issuelinks || [];
    let blockedBy = false;
    let blocksDownstream = false;
    for (const link of links) {
      const typeText = [
        link.type?.name,
        link.type?.inward,
        link.type?.outward,
      ].filter(Boolean).join(' ').toLowerCase();
      if (!typeText.includes('block')) continue;

      const linkedIssue = link.inwardIssue || link.outwardIssue;
      const linkedKey = linkedIssue?.key;
      const linkedInsideVersion = linkedKey && keys.has(linkedKey)
        ? issues.find((i) => i.key === linkedKey)
        : null;
      const linkedCategory = linkedIssue?.fields?.status?.statusCategory?.key;
      const resolved = (linkedInsideVersion && isDone(linkedInsideVersion)) ||
        linkedCategory === 'done' || !!linkedIssue?.fields?.resolution;
      if (resolved) continue;

      if (link.inwardIssue) blockedBy = true;
      if (link.outwardIssue) blocksDownstream = true;
    }
    if (blockedBy) reasons.push('Blocked by unresolved issue');
    if (blocksDownstream) reasons.push('Blocks downstream work');

    // 2. Stale: no update in STALE_DAYS.
    const staleDays = daysSince(f.updated);
    if (staleDays >= STALE_DAYS) reasons.push(`No update in ${staleDays} days`);

    // 3. Unestimated.
    if (storyPoints(issue) == null && !f.timeestimate) reasons.push('No estimate');

    // 4. High/highest priority unfinished.
    const prio = (f.priority?.name || '').toLowerCase();
    if (prio === 'highest' || prio === 'high' || prio === 'critical' || prio === 'blocker') {
      reasons.push(`${f.priority.name} priority unfinished`);
    }

    // 5. Nobody owns the work. Unassigned release items are structurally
    // risky even when they are small, because nobody is accountable for the
    // first status update when the release date gets close.
    if (!f.assignee) reasons.push('Unassigned');

    // 6. Flagged as impediment.
    if (f.flagged) reasons.push('Flagged as impediment');

    if (reasons.length) {
      risks.push({
        key: issue.key,
        summary: f.summary,
        status: f.status?.name || 'Unknown',
        assignee: f.assignee?.displayName || 'Unassigned',
        staleDays,
        reasons,
      });
    }
  }
  // Sort: blocked first, then priority, then staleness.
  risks.sort((a, b) => b.reasons.length - a.reasons.length || b.staleDays - a.staleDays);
  return risks;
}

/**
 * Score 0-100.
 * Start at 100 and subtract weighted penalties; done% contributes a floor so
 * a nearly-complete release with minor issues still reads "on track".
 */
export function computeScore(issues, risks) {
  if (!issues.length) {
    return {
      score: 0,
      grade: 'No scope',
      donePercent: 0,
      counts: { blocked: 0, stale: 0, unestimated: 0, priority: 0, unassigned: 0, flagged: 0, pullRequest: 0 },
    };
  }
  const done = issues.filter(isDone).length;
  const donePercent = Math.round((done / issues.length) * 100);

  const counts = { blocked: 0, stale: 0, unestimated: 0, priority: 0, unassigned: 0, flagged: 0, pullRequest: 0 };
  for (const r of risks) {
    if (r.reasons.some((x) => x.includes('Block'))) counts.blocked++;
    if (r.reasons.some((x) => x.includes('No update'))) counts.stale++;
    if (r.reasons.some((x) => x === 'No estimate')) counts.unestimated++;
    if (r.reasons.some((x) => x.includes('priority'))) counts.priority++;
    if (r.reasons.some((x) => x === 'Unassigned')) counts.unassigned++;
    if (r.reasons.some((x) => x === 'Flagged as impediment')) counts.flagged++;
    if (r.reasons.some((x) => x.toLowerCase().includes('pull request'))) counts.pullRequest++;
  }

  let penalty =
    counts.blocked * 15 +
    counts.priority * 12 +
    counts.flagged * 10 +
    counts.unassigned * 8 +
    counts.stale * 6 +
    Math.min(counts.pullRequest * 8, 24) +
    Math.min(counts.unestimated * 3, 15);

  // Completion lifts the floor: 100% done can't be below 85.
  let score = 100 - penalty;
  score = Math.max(score, Math.round(donePercent * 0.85));
  score = Math.min(100, Math.max(0, score));

  const grade =
    score >= 85 ? 'On track' :
    score >= 70 ? 'Minor concerns' :
    score >= 50 ? 'At risk' : 'Off track';

  return { score, grade, donePercent, counts };
}

function suggestedActions(risks, counts) {
  const out = [];
  if (counts.blocked) out.push('Chase the unresolved blockers - they hold up finished work downstream.');
  if (counts.priority) out.push('Get high-priority unfinished items assigned and started now.');
  if (counts.unassigned) out.push('Assign every unowned release item before trusting the forecast.');
  if (counts.flagged) out.push('Review flagged impediments with the team today.');
  if (counts.pullRequest) out.push('Clear pull-request review feedback and reconcile merged code with Jira status.');
  if (counts.stale) out.push('Stale issues need a status update or a fresh owner.');
  if (counts.unestimated) out.push('Run a quick estimation pass on unestimated issues.');
  if (!out.length) out.push('No structural risks - keep tracking and do a final QA pass before release.');
  return out;
}

/**
 * Full release analysis for one project + version. Used by every surface
 * (dashboard resolver, agent actions, MCP tools).
 */
export async function analyseRelease(projectKey, versionName, asUser = true, options = {}) {
  const versions = await listVersions(projectKey);
  const version = versions.find((v) => v.name.toLowerCase() === String(versionName).toLowerCase());
  if (!version) {
    return {
      error: `Version "${versionName}" not found in project ${projectKey}. Available: ` +
        versions.slice(0, 10).map((v) => v.name).join(', ') || 'none',
    };
  }
  const jql = `project = "${projectKey}" AND fixVersion = "${version.name.replace(/"/g, '\\"')}" ORDER BY status ASC, priority DESC`;
  const issues = await searchIssues(jql, asUser);
  const developmentCandidates = issues.filter((issue) => !isDone(issue));

  // Confluence and Teamwork Graph are valuable signals but genuinely optional:
  // some sites do not run Confluence, graph scopes may not be granted, and a
  // user may not have permission to see either data source. Fetch them in
  // parallel and degrade explicitly rather than pretending empty means absent.
  const documentationPromise = searchOperationalDocs(projectKey, version.name, asUser)
    .catch((error) => ({
      status: 'unavailable',
      reason: error.message,
      runbooks: [],
      incidents: [],
      other: [],
    }));
  const developmentPromise = asUser
    ? collectDevelopmentContext(developmentCandidates, options.cloudId)
      .catch((error) => ({
        status: 'unavailable',
        reason: error.message,
        queriedIssues: 0,
        candidateIssues: Math.min(developmentCandidates.length, 20),
        lookupLimit: 20,
        totalLinkedPullRequests: 0,
        counts: { open: 0, draft: 0, merged: 0, declined: 0, needsWork: 0, stale: 0 },
        pullRequests: [],
      }))
    : Promise.resolve(undefined);
  const [documentation, development] = await Promise.all([documentationPromise, developmentPromise]);

  const structuralRisks = findRisks(issues);
  const risks = applyPullRequestRisks(structuralRisks, developmentCandidates, development);
  const { score, grade, donePercent, counts } = computeScore(issues, risks);

  const byStatus = { todo: 0, inprogress: 0, done: 0, other: 0 };
  for (const i of issues) {
    const c = statusCategory(i);
    if (c === 'done') byStatus.done++;
    else if (c === 'indeterminate' || c === 'in-progress' || c === 'inprogress') byStatus.inprogress++;
    else if (c === 'new' || c === 'undefined' || c === 'todo') byStatus.todo++;
    else byStatus.other++;
  }

  const actions = suggestedActions(risks, counts);
  if (documentation.status === 'ok' && documentation.runbooks.length === 0) {
    actions.push('Create or link a rollback runbook before release day; no matching runbook was found in Confluence.');
  }
  if (documentation.status === 'ok' && documentation.incidents.length > 0) {
    actions.push(`Review ${documentation.incidents.length} related incident/postmortem page${documentation.incidents.length === 1 ? '' : 's'} for repeated failure modes.`);
  }

  return {
    projectKey,
    version: version.name,
    released: version.released,
    releaseDate: version.releaseDate,
    score,
    grade,
    donePercent,
    totalIssues: issues.length,
    byStatus,
    riskCounts: counts,
    risks: risks.slice(0, 25),
    documentation,
    development,
    actions,
    jql,
  };
}

export function summarizeText(a) {
  if (a.error) return a.error;
  const lines = [
    `Release ${a.version} (${a.projectKey}) - readiness ${a.score}/100 (${a.grade}).`,
    `${a.donePercent}% complete (${a.byStatus.done}/${a.totalIssues} issues done, ${a.byStatus.inprogress} in progress, ${a.byStatus.todo} to do).`,
  ];
  const top = a.risks.slice(0, 3);
  if (top.length) {
    lines.push('Top risks:');
    for (const r of top) lines.push(`- ${r.key} ${r.summary} [${r.reasons.join('; ')}] (${r.assignee})`);
  } else {
    lines.push('No structural risks detected.');
  }
  if (a.documentation?.status === 'ok') {
    lines.push(`Operational context: ${a.documentation.runbooks.length} runbook/rollback page(s), ${a.documentation.incidents.length} incident/postmortem page(s) found in Confluence.`);
  }
  if (a.development?.totalLinkedPullRequests) {
    const c = a.development.counts;
    lines.push(`Development context: ${c.open + c.draft} active pull request(s), ${c.merged} merged, ${c.needsWork} with requested changes across ${a.development.queriedIssues} issue(s) checked in Teamwork Graph.`);
  }
  lines.push('Next actions:');
  for (const s of a.actions) lines.push(`- ${s}`);
  return lines.join('\n');
}
