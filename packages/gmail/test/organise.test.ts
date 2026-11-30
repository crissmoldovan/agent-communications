import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CommsError } from '@agentcomms/core';
import { SCOPES } from '../src/auth/scopes.ts';
import { GmailContext } from '../src/context.ts';
import { applyUndo, createLabel, modify, resolveLabelIds, trash } from '../src/operations/organise.ts';
import type { FakeGoogle, FakeMessage } from './support/fake-google.ts';
import { type Harness, newHarness } from './support/harness.ts';
import { cli, connect } from './support/surfaces.ts';

function base64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function message(id: string, threadId: string, labels: string[]): FakeMessage {
  return {
    id,
    threadId,
    labelIds: labels,
    internalDate: String(Date.parse('2026-09-17T09:00:00Z')),
    payload: {
      partId: '',
      mimeType: 'text/plain',
      headers: [
        { name: 'From', value: 'sam@partner.test' },
        { name: 'Subject', value: `Message ${id}` },
      ],
      body: { size: 2, data: base64url('hi') },
    },
  };
}

async function connected(scopes: string[] = [SCOPES.gmailModify]): Promise<{
  harness: Harness;
  context: GmailContext;
  google: FakeGoogle;
}> {
  const harness = await newHarness({
    accounts: [
      {
        sub: 'sub-1',
        email: 'jo@example.test',
        messages: {
          m1: message('m1', 't1', ['INBOX', 'UNREAD']),
          m2: message('m2', 't1', ['INBOX']),
          m3: message('m3', 't2', ['INBOX', 'STARRED']),
        },
        labels: [
          { id: 'INBOX', name: 'INBOX', type: 'system' },
          { id: 'UNREAD', name: 'UNREAD', type: 'system' },
          { id: 'STARRED', name: 'STARRED', type: 'system' },
          { id: 'Label_9', name: 'Clients', type: 'user' },
        ],
      },
    ],
  });
  await harness.connectInbox({ alias: 'work', email: 'jo@example.test', sub: 'sub-1', scopes });
  return { harness, context: new GmailContext({ core: harness.core, env: harness.env }), google: harness.google };
}

test('a label is found by name, by id, or by the system name in any case', async () => {
  const { context } = await connected();
  assert.deepEqual(await resolveLabelIds(context, 'work', ['Clients']), ['Label_9']);
  assert.deepEqual(await resolveLabelIds(context, 'work', ['clients']), ['Label_9']);
  assert.deepEqual(await resolveLabelIds(context, 'work', ['Label_9']), ['Label_9']);
  assert.deepEqual(await resolveLabelIds(context, 'work', ['inbox']), ['INBOX']);
  await assert.rejects(
    resolveLabelIds(context, 'work', ['no such label']),
    (error: unknown) => error instanceof CommsError && error.code === 'NOT_FOUND',
  );
});

test('a dry run says what would change and touches nothing', async () => {
  const { context, google } = await connected();
  const planned = await modify(context, 'work', { threadIds: ['t1'], archive: true, dryRun: true });

  assert.equal(planned.dryRun, true);
  assert.equal(planned.messages, 2, 'both messages in the thread');
  assert.deepEqual(planned.removeLabelIds, ['INBOX']);
  assert.deepEqual(planned.undo, [
    { messageId: 'm1', addLabelIds: ['INBOX'], removeLabelIds: [] },
    { messageId: 'm2', addLabelIds: ['INBOX'], removeLabelIds: [] },
  ]);

  // Nothing was asked of Gmail beyond reading the thread and the labels.
  assert.equal(google.requests.filter((request) => request.path.includes('batchModify')).length, 0);
  assert.deepEqual(google.accounts.get('sub-1')?.messages?.m1?.labelIds, ['INBOX', 'UNREAD']);
});

test('archiving, reading and starring are label changes, and can be put back', async () => {
  const { context, harness, google } = await connected();
  const result = await modify(context, 'work', {
    messageIds: ['m1'],
    archive: true,
    markRead: true,
    addLabels: ['Clients'],
  });

  assert.equal(result.messages, 1);
  assert.deepEqual(result.addLabelIds, ['Label_9']);
  assert.deepEqual(result.removeLabelIds.sort(), ['INBOX', 'UNREAD']);
  assert.deepEqual(google.accounts.get('sub-1')?.messages?.m1?.labelIds, ['Label_9']);

  // The undo restores exactly what each message had, so applying it returns the mailbox to where it started.
  const undo = result.undo;
  assert.ok(undo);
  await applyUndo(context, 'work', undo);
  assert.deepEqual((google.accounts.get('sub-1')?.messages?.m1?.labelIds ?? []).sort(), ['INBOX', 'UNREAD']);

  const audit = await harness.core.audit.tail({ inbox: 'work' });
  assert.ok(audit.some((entry) => entry.operation === 'modify'));
});

test('a change that contradicts itself, or changes nothing, is refused', async () => {
  const { context } = await connected();
  await assert.rejects(
    modify(context, 'work', { messageIds: ['m1'], addLabels: ['Clients'], removeLabels: ['Clients'] }),
    (error: unknown) => error instanceof CommsError && /both added and removed/.test(error.message),
  );
  await assert.rejects(
    modify(context, 'work', { messageIds: ['m1'] }),
    (error: unknown) => error instanceof CommsError && /nothing to change/.test(error.message),
  );
  await assert.rejects(
    modify(context, 'work', { archive: true }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
  );
});

test('the bin is reversible, and nothing is ever deleted outright', async () => {
  const { context, google } = await connected();

  const planned = await trash(context, 'work', { threadIds: ['t1'], dryRun: true });
  assert.deepEqual(planned.messages, ['m1', 'm2']);
  assert.deepEqual(google.accounts.get('sub-1')?.messages?.m1?.labelIds, ['INBOX', 'UNREAD']);

  await trash(context, 'work', { messageIds: ['m3'] });
  const binned = google.accounts.get('sub-1')?.messages?.m3?.labelIds ?? [];
  assert.ok(binned.includes('TRASH'));
  assert.ok(!binned.includes('INBOX'));

  await trash(context, 'work', { messageIds: ['m3'], undo: true });
  const restored = google.accounts.get('sub-1')?.messages?.m3?.labelIds ?? [];
  assert.ok(!restored.includes('TRASH'));
  assert.ok(restored.includes('INBOX'));
});

test('creating a label twice is not an error', async () => {
  const { context } = await connected();
  const created = await createLabel(context, 'work', 'Invoices');
  assert.equal(created.existed, false);
  assert.match(created.id, /^Label_/);

  const again = await createLabel(context, 'work', 'invoices');
  assert.equal(again.existed, true);
  assert.equal(again.id, created.id, 'the same label, found by name whatever the case');

  await assert.rejects(
    createLabel(context, 'work', '   '),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
  );
});

test('organising needs the permission to organise, checked before Google is called', async () => {
  const { context, google } = await connected([SCOPES.gmailReadonly]);
  await assert.rejects(modify(context, 'work', { messageIds: ['m1'], archive: true }), (error: unknown) => {
    assert.ok(error instanceof CommsError);
    assert.equal(error.code, 'SCOPE_MISSING');
    assert.match(error.hint ?? '', /--tier organize/);
    return true;
  });
  assert.equal(google.requests.filter((request) => request.path.includes('batchModify')).length, 0);
});

test('the undo puts back what each message had, not what the selection had in common', async () => {
  const { context, google } = await connected();
  const account = google.accounts.get('sub-1');
  assert.ok(account);
  // m2 is already archived. A selection is rarely uniform, and this is the case a wholesale swap gets wrong.
  account.messages = {
    ...account.messages,
    m2: { ...(account.messages?.m2 ?? {}), id: 'm2', threadId: 't1', labelIds: ['UNREAD'] },
  };

  const archived = await modify(context, 'work', { messageIds: ['m1', 'm2'], archive: true });
  assert.equal(archived.messages, 2);
  // Only m1 had INBOX, so only m1 is put back.
  assert.deepEqual(archived.undo, [{ messageId: 'm1', addLabelIds: ['INBOX'], removeLabelIds: [] }]);

  await applyUndo(context, 'work', archived.undo ?? []);
  assert.ok(google.accounts.get('sub-1')?.messages?.m1?.labelIds?.includes('INBOX'));
  assert.ok(
    !google.accounts.get('sub-1')?.messages?.m2?.labelIds?.includes('INBOX'),
    'a message that was already archived stays archived — the undo restores, it does not impose',
  );
});

// ---- unarchive, and choosing messages by a search ---------------------------------------------------------------

const changes = (google: FakeGoogle): number =>
  google.requests.filter((request) => request.path.endsWith('/batchModify')).length;

test('unarchiving puts a message back in the inbox, and its undo takes it out again', async () => {
  const { context, google } = await connected();
  await modify(context, 'work', { messageIds: ['m1'], archive: true });
  const back = await modify(context, 'work', { messageIds: ['m1'], unarchive: true });
  assert.deepEqual(back.addLabelIds, ['INBOX']);
  assert.ok(google.accounts.get('sub-1')?.messages?.m1?.labelIds?.includes('INBOX'));
  assert.deepEqual(back.undo, [{ messageId: 'm1', addLabelIds: [], removeLabelIds: ['INBOX'] }]);
  await assert.rejects(
    modify(context, 'work', { messageIds: ['m1'], archive: true, unarchive: true }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE',
  );
});

test('a search selects the messages, and a dry run names them by sender and subject inside the envelope', async () => {
  const { context, google } = await connected();
  const planned = await modify(context, 'work', { query: 'subject:"Message m1"', archive: true, dryRun: true });
  assert.equal(planned.messages, 1);
  assert.equal(planned.selection.matched, 1);
  assert.equal(planned.selection.query, 'subject:"Message m1"');
  assert.equal(planned.selection.sample[0]?.messageId, 'm1');
  assert.equal(planned.selection.sample[0]?.from, 'sam@partner.test');
  assert.match(planned.selection.sample[0]?.subject ?? '', /<untrusted-content[\s\S]*Message m1/);
  assert.equal(changes(google), 0, 'a dry run changes nothing');

  const done = await modify(context, 'work', { query: 'subject:"Message m1"', addLabels: ['Clients'] });
  assert.deepEqual(done.undo, [{ messageId: 'm1', addLabelIds: [], removeLabelIds: ['Label_9'] }]);
  assert.ok(google.accounts.get('sub-1')?.messages?.m1?.labelIds?.includes('Label_9'));
  assert.ok(!google.accounts.get('sub-1')?.messages?.m2?.labelIds?.includes('Label_9'), 'only what the search matched');
});

test('a search that matches more than its limit is refused whole, and nothing is changed', async () => {
  const { context, google } = await connected();
  await assert.rejects(
    modify(context, 'work', { query: 'from:sam@partner.test', limit: 2, archive: true }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE' && /more than 2/.test(error.message),
  );
  assert.equal(changes(google), 0);
  // At the limit it goes ahead: three messages, a limit of three.
  const all = await modify(context, 'work', { query: 'from:sam@partner.test', limit: 3, archive: true, dryRun: true });
  assert.equal(all.messages, 3);
});

test('a limit is checked as given, and only bounds a search', async () => {
  const { context } = await connected();
  const usage = (error: unknown) => error instanceof CommsError && error.code === 'USAGE';
  await assert.rejects(modify(context, 'work', { query: 'in:inbox', limit: 501, archive: true }), usage);
  await assert.rejects(modify(context, 'work', { query: 'in:inbox', limit: 'lots', archive: true }), usage);
  await assert.rejects(modify(context, 'work', { messageIds: ['m1'], limit: 5, archive: true }), usage);
});

test('a search that matches nothing changes nothing and says so', async () => {
  const { context, google } = await connected();
  const none = await modify(context, 'work', { query: 'from:nobody@nowhere.test', archive: true });
  assert.equal(none.messages, 0);
  assert.deepEqual(none.undo, []);
  assert.equal(changes(google), 0);
});

test('ids, conversations and a search combine, each message once', async () => {
  const { context } = await connected();
  const planned = await modify(context, 'work', {
    messageIds: ['m1'],
    threadIds: ['t1'],
    query: 'subject:"Message m3"',
    star: true,
    dryRun: true,
  });
  assert.equal(planned.messages, 3, 'm1 named twice counts once');
});

test('the bin takes a search too, and taking mail back out searches the bin', async () => {
  const { context, google } = await connected();
  const planned = await trash(context, 'work', { query: 'subject:"Message m3"', dryRun: true });
  assert.deepEqual(planned.messages, ['m3']);
  assert.equal(planned.selection.sample[0]?.messageId, 'm3');

  await trash(context, 'work', { query: 'subject:"Message m3"' });
  assert.ok(google.accounts.get('sub-1')?.messages?.m3?.labelIds?.includes('TRASH'));
  const restored = await trash(context, 'work', { query: 'subject:"Message m3"', undo: true });
  assert.equal(restored.selection.query, 'in:trash (subject:"Message m3")');
  // The bin is searched because the search says so to Gmail, not because of how Gmail reads `in:trash`.
  const listed = google.requests.filter((request) => request.path === '/gmail/v1/users/me/messages');
  assert.equal(listed.at(-1)?.params.includeSpamTrash, 'true');
  assert.ok(
    listed.slice(0, -1).every((request) => request.params.includeSpamTrash !== 'true'),
    'only the bin asks',
  );
  assert.deepEqual(restored.messages, ['m3']);
  assert.ok(!google.accounts.get('sub-1')?.messages?.m3?.labelIds?.includes('TRASH'));
});

test('gmail_organise and `organise` select by search the same way', async () => {
  const { harness } = await connected();
  const { call, close } = await connect({ core: harness.core, env: harness.env });
  try {
    const result = await call('gmail_organise', {
      inbox: 'work',
      query: 'from:sam@partner.test',
      archive: true,
      dryRun: true,
    });
    assert.notEqual(result.isError, true, JSON.stringify(result.content));
    assert.equal((result.structuredContent as { messages: number }).messages, 3);
    const over = await call('gmail_organise', {
      inbox: 'work',
      query: 'from:sam@partner.test',
      limit: 1,
      unarchive: true,
    });
    assert.equal(over.isError, true);
  } finally {
    await close();
  }
  const run = await cli(harness, [
    'organise',
    '--inbox',
    'work',
    '--query',
    'from:sam@partner.test',
    '--archive',
    '--dry-run',
  ]);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Would change 3 messages/);
  assert.match(run.stdout, /search: from:sam@partner\.test — 3 matched/);
  assert.match(run.stdout, /Nothing was changed\./);
});

// ---- review of 00e461c2 ---------------------------------------------------------------------------------------

test('a search here never reaches the bin or spam: asking to is refused, and binned mail is not selected', async () => {
  const { context, google } = await connected();
  const usage = (error: unknown) => error instanceof CommsError && error.code === 'USAGE';
  for (const query of ['in:trash', 'from:sam@partner.test in:spam', '(in:anywhere)', 'label:trash', 'IN:Trash']) {
    await assert.rejects(modify(context, 'work', { query, archive: true, dryRun: true }), usage, query);
    await assert.rejects(trash(context, 'work', { query, dryRun: true }), usage, query);
    await assert.rejects(trash(context, 'work', { query, undo: true, dryRun: true }), usage, query);
  }
  // Leaving them out is fine.
  await modify(context, 'work', { query: 'from:sam@partner.test -in:trash', archive: true, dryRun: true });

  // A message already in the bin is not something a mailbox search selects.
  await trash(context, 'work', { messageIds: ['m3'] });
  const planned = await modify(context, 'work', { query: 'from:sam@partner.test', star: true, dryRun: true });
  assert.deepEqual([...planned.selection.messageIds].sort(), ['m1', 'm2']);
  assert.equal(changes(google), 0);
});

test('a dry run returns every selected id, to make the change with', async () => {
  const { context } = await connected();
  const planned = await modify(context, 'work', { query: 'from:sam@partner.test', archive: true, dryRun: true });
  assert.deepEqual([...planned.selection.messageIds].sort(), ['m1', 'm2', 'm3']);
  const binPlan = await trash(context, 'work', { query: 'from:sam@partner.test', dryRun: true });
  assert.deepEqual([...binPlan.selection.messageIds].sort(), ['m1', 'm2', 'm3']);
});

test('a bin move over its limit is refused whole, and nothing moves', async () => {
  const { context, google } = await connected();
  await assert.rejects(
    trash(context, 'work', { query: 'from:sam@partner.test', limit: 2 }),
    (error: unknown) => error instanceof CommsError && error.code === 'USAGE' && /more than 2/.test(error.message),
  );
  assert.equal(google.requests.filter((request) => /\/(un)?trash$/.test(request.path)).length, 0);
});

test('matches that span pages are counted across them, against the cap', async () => {
  const { context, google } = await connected();
  google.pageLimit = 1;
  const all = await modify(context, 'work', { query: 'from:sam@partner.test', limit: 3, archive: true, dryRun: true });
  assert.equal(all.messages, 3, 'three pages of one');
  await assert.rejects(
    modify(context, 'work', { query: 'from:sam@partner.test', limit: 2, archive: true }),
    (error: unknown) => error instanceof CommsError && /more than 2/.test(error.message),
  );
  assert.equal(changes(google), 0);
});

test('a bin move that fails part-way says which messages already moved', async () => {
  const { context, google } = await connected();
  google.failNext('/gmail/v1/users/me/messages/m2/trash', 1, 404, 'notFound');
  await assert.rejects(
    trash(context, 'work', { messageIds: ['m1', 'm2', 'm3'] }),
    (error: unknown) =>
      error instanceof CommsError &&
      /1 of 3 message\(s\) were moved to the bin/.test(error.message) &&
      JSON.stringify((error.details as { moved: string[] }).moved) === '["m1"]',
  );
  assert.ok(google.accounts.get('sub-1')?.messages?.m1?.labelIds?.includes('TRASH'));
});
