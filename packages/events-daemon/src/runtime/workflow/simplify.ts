import type { DatabaseSync } from 'node:sqlite';
import { CommsError } from '@agentcomms/core';
import { type SimplifyResultV1, simplifyFlow } from '@agentcomms/events';
import { type CanonicalFullRuleDocument, canonicalFullRuleDocument } from '../../domain/activation-documents.ts';
import { checkDocumentShape } from './flow-test.ts';

/*
 * A simpler version (0.37.0 round 3, design 2026-10-29-describe-test-bench §4.1, §4.3; plan T4): `simplifyFlow`'s
 * changes for a workflow document, each one kept only when its document reads as the event service reads any — canonical,
 * its flow checked, its events' name free — and `all` with them. Content-free and writing nothing: the document is the
 * caller's own, so the person and an agent alike may ask, as they may check one. Whether the cases still pass is the
 * app's call, `workflow cases run` on each proposal (§4.2). Nothing is saved, enabled or approved (W21).
 */

export type WorkflowSimplifyResultV1 = SimplifyResultV1<CanonicalFullRuleDocument>;

export function simplifyDocument(database: DatabaseSync, document: unknown): WorkflowSimplifyResultV1 {
  let rule: CanonicalFullRuleDocument;
  try {
    rule = canonicalFullRuleDocument(document);
  } catch (error) {
    // A document the domain refuses is the caller's data, as rule create's is (BAD_DATA, 65): the command was used
    // rightly, with a document that does not read.
    throw new CommsError(
      'BAD_DATA',
      `the workflow doesn't read, so there is nothing to simplify: ${(error as Error).message}`,
      { details: { reason: 'VERSION_DOCUMENT_INVALID' }, hint: 'Check it with workflow check first.' },
    );
  }
  const found = simplifyFlow(rule);
  const reads = (candidate: CanonicalFullRuleDocument): CanonicalFullRuleDocument | null => {
    if (!checkDocumentShape(database, candidate).ok) return null;
    return canonicalFullRuleDocument(candidate);
  };
  const proposals = found.proposals.flatMap((proposal) => {
    const made = reads(proposal.document);
    return made === null ? [] : [{ ...proposal, document: made }];
  });
  const all = found.all === null || proposals.length === 0 ? null : reads(found.all);
  return { proposals: proposals.map((proposal, index) => ({ ...proposal, id: `p${index + 1}` })), all };
}
