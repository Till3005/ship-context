/**
 * In-issue release gate.
 *
 * The global dashboard is useful for release owners, but the decision usually
 * happens while someone is looking at one ticket. This panel reads that ticket's
 * fix version, computes the same deterministic readiness analysis, and lets the
 * user write the verdict back onto the ticket as an audit comment.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  EmptyState,
  Heading,
  Inline,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { OperationalDocs } from './OperationalDocs';
import { DevelopmentContext } from './DevelopmentContext';

const GRADE_APPEARANCE = {
  'On track': 'success',
  'Minor concerns': 'inprogress',
  'At risk': 'warning',
  'Off track': 'removed',
  'No scope': 'default',
};

function riskRows(risks) {
  return risks.slice(0, 5).map((r) => ({
    key: r.key,
    cells: [
      { content: r.key },
      { content: r.summary },
      { content: r.reasons.join('; ') },
    ],
  }));
}

function IssuePanel() {
  const productContext = useProductContext();
  const issueKey = productContext?.extension?.issue?.key;

  const [details, setDetails] = useState(null);
  const [version, setVersion] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);

  useEffect(() => {
    if (!issueKey) return;
    let cancelled = false;
    invoke('getIssueReleaseContext', { issueKey })
      .then((result) => {
        if (cancelled) return;
        setDetails(result);
        const firstOpen = (result.fixVersions || []).find((v) => !v.released) || (result.fixVersions || [])[0];
        if (firstOpen) setVersion(firstOpen.name);
      })
      .catch((e) => !cancelled && setError(String(e)));
    return () => { cancelled = true; };
  }, [issueKey]);

  useEffect(() => {
    if (!details?.projectKey || !version) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setAnalysis(null);
    invoke('getAnalysis', { projectKey: details.projectKey, versionName: version })
      .then((result) => {
        if (cancelled) return;
        if (result.error) setError(result.error);
        else setAnalysis(result);
      })
      .catch((e) => !cancelled && setError(String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => { cancelled = true; };
  }, [details?.projectKey, version]);

  const recordVerdict = () => {
    setRecording(true);
    setNotice(null);
    setError(null);
    invoke('recordReleaseVerdict', {
      issueKey,
      projectKey: details.projectKey,
      versionName: version,
    })
      .then((result) => {
        if (result.error) setError(result.error);
        else setNotice(result.message);
      })
      .catch((e) => setError(String(e)))
      .finally(() => setRecording(false));
  };

  if (!productContext || (!details && !error)) {
    return <Inline alignBlock="center"><Spinner size="large" /></Inline>;
  }

  if (error && !details) {
    return <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>;
  }

  const versions = details?.fixVersions || [];

  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading size="medium">Release gate</Heading>
        {analysis && <Lozenge appearance={GRADE_APPEARANCE[analysis.grade] || 'default'}>{analysis.grade}</Lozenge>}
      </Inline>

      {versions.length === 0 ? (
        <EmptyState
          header="No fix version"
          description="Add this work item to a fix version to compute whether that release is safe to ship."
        />
      ) : (
        <Stack space="space.150">
          <Inline space="space.100" alignBlock="end">
            <Box>
              <Select
                label="Fix version"
                options={versions.map((v) => ({ label: v.name, value: v.name }))}
                value={version ? { label: version, value: version } : null}
                onChange={(option) => {
                  setNotice(null);
                  setVersion(option && option.value);
                }}
              />
            </Box>
            {analysis && (
              <Button appearance="primary" isDisabled={recording} onClick={recordVerdict}>
                {recording ? 'Recording...' : 'Record verdict'}
              </Button>
            )}
          </Inline>

          {loading && <Inline alignBlock="center"><Spinner size="medium" /></Inline>}
          {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
          {notice && <SectionMessage appearance="success"><Text>{notice}</Text></SectionMessage>}

          {analysis && (
            <Stack space="space.150">
              <Inline space="space.300" alignBlock="center">
                <Heading size="xlarge">{analysis.score}</Heading>
                <Stack space="space.050">
                  <Text>readiness for {analysis.projectKey} {analysis.version}</Text>
                  <Text>{analysis.donePercent}% complete · {analysis.byStatus.done}/{analysis.totalIssues} done</Text>
                </Stack>
              </Inline>

              <Inline space="space.100">
                <Lozenge appearance="removed">{analysis.riskCounts.blocked} blocked</Lozenge>
                <Lozenge appearance="warning">{analysis.riskCounts.stale} stale</Lozenge>
                <Lozenge appearance="inprogress">{analysis.riskCounts.unestimated} unestimated</Lozenge>
                <Lozenge>{analysis.riskCounts.priority} high priority</Lozenge>
              </Inline>

              <OperationalDocs documentation={analysis.documentation} />
          <DevelopmentContext development={analysis.development} />

              {analysis.risks.length > 0 && (
                <DynamicTable
                  head={{ cells: [
                    { content: 'Issue' },
                    { content: 'Summary' },
                    { content: 'Gate risk' },
                  ] }}
                  rows={riskRows(analysis.risks)}
                />
              )}

              <Box>
                <Text>{analysis.actions[0]}</Text>
              </Box>
            </Stack>
          )}
        </Stack>
      )}
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanel />
  </React.StrictMode>
);
