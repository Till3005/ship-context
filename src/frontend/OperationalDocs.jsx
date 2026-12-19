import React from 'react';
import { Heading, Link, SectionMessage, Stack, Text } from '@forge/react';

function DocLine({ doc }) {
  if (!doc.url) return <Text>{doc.title}</Text>;
  return (
    <Text>
      <Link href={doc.url} openNewTab>{doc.title}</Link>
    </Text>
  );
}

/**
 * Shared rendering for the optional Confluence operational context. Keeping
 * the empty and unavailable states explicit matters: a missing runbook is a
 * release risk, while an inaccessible Confluence is only a visibility limit.
 */
export function OperationalDocs({ documentation }) {
  if (!documentation) return null;

  if (documentation.status !== 'ok') {
    return (
      <SectionMessage appearance="warning">
        <Text>Confluence operational context is unavailable for this user or site; the Jira release analysis above is still complete.</Text>
      </SectionMessage>
    );
  }

  const runbooks = documentation.runbooks || [];
  const incidents = documentation.incidents || [];

  return (
    <Stack space="space.100">
      <Heading size="medium">Operational context</Heading>
      <Text>{runbooks.length} runbook/rollback pages · {incidents.length} incident/postmortem pages</Text>
      {runbooks.slice(0, 3).map((doc) => <DocLine key={doc.id || doc.title} doc={doc} />)}
      {incidents.slice(0, 3).map((doc) => <DocLine key={doc.id || doc.title} doc={doc} />)}
      {runbooks.length === 0 && incidents.length === 0 && (
        <Text>No matching operational pages were found in Confluence.</Text>
      )}
    </Stack>
  );
}
