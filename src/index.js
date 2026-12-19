/**
 * Backend entry point: dashboard resolver + Rovo agent / MCP action handlers.
 */
import ResolverImport from '@forge/resolver';
import {
  addIssueComment,
  analyseRelease,
  formatVerdictComment,
  getIssueReleaseContext,
  listProjects,
  listVersions,
  summarizeText,
} from './lib/release.js';

// @forge/resolver is CommonJS; native ESM and Forge's bundler expose its
// default export differently, so support both shapes at this module boundary.
const Resolver = ResolverImport.default || ResolverImport;
const resolver = new Resolver();

// ---------- Dashboard resolver (global page) ----------

resolver.define('getProjects', async () => {
  return listProjects();
});

resolver.define('getVersions', async ({ payload }) => {
  return listVersions(payload.projectKey);
});

resolver.define('getAnalysis', async ({ payload, context }) => {
  return analyseRelease(payload.projectKey, payload.versionName, true, { cloudId: context?.cloudId });
});

// ---------- Issue panel release gate ----------

resolver.define('getIssueReleaseContext', async ({ payload }) => {
  return getIssueReleaseContext(payload.issueKey);
});

resolver.define('recordReleaseVerdict', async ({ payload, context }) => {
  const analysis = await analyseRelease(payload.projectKey, payload.versionName, true, { cloudId: context?.cloudId });
  if (analysis.error) return { error: analysis.error };
  const comment = await addIssueComment(payload.issueKey, formatVerdictComment(analysis));
  return {
    success: true,
    commentId: comment.id,
    message: `Verdict recorded on ${payload.issueKey}`,
  };
});

export const handler = resolver.getDefinitions();

// ---------- Rovo agent / MCP action handlers ----------

/**
 * Action handlers receive { projectKey, versionName } from the action inputs.
 * They run as the app (asApp) since Rovo/tool callers have no user context on
 * the Jira data we aggregate - all data stays inside the installing tenant.
 */
export async function releaseStatus(event) {
  const { projectKey, versionName } = event.inputs || event.payload || event;
  const a = await analyseRelease(projectKey, versionName, false);
  if (a.error) return { error: a.error };
  return {
    score: a.score,
    grade: a.grade,
    donePercent: a.donePercent,
    totalIssues: a.totalIssues,
    byStatus: a.byStatus,
    riskCounts: a.riskCounts,
    documentation: a.documentation ? {
      status: a.documentation.status,
      runbookCount: a.documentation.runbooks?.length || 0,
      incidentCount: a.documentation.incidents?.length || 0,
    } : undefined,
    released: a.released,
    releaseDate: a.releaseDate,
  };
}

export async function releaseRisks(event) {
  const { projectKey, versionName } = event.inputs || event.payload || event;
  const a = await analyseRelease(projectKey, versionName, false);
  if (a.error) return { error: a.error };
  return { risks: a.risks, total: a.risks.length, actions: a.actions };
}

export async function releaseSummary(event) {
  const { projectKey, versionName } = event.inputs || event.payload || event;
  const a = await analyseRelease(projectKey, versionName, false);
  if (a.error) return { error: a.error };
  return { summary: summarizeText(a) };
}
