---
name: comms-observing
description: "How messages actually arrive on each channel Agent Comms watches — Slack channels, DMs, threads, replies and edits; Gmail threads, labels and attachments; what one 'new message' event is on each — so a workflow's trigger and conditions fit what really happens. Symptoms: 'when someone replies', 'every new email from the client', 'when they post in the thread', a condition on a field a message may not have. Not for reading the messages themselves — slack-reading and gmail-search do that."
license: MIT
metadata:
  group: describe
  lifecycle: release
---

# How messages arrive

A workflow starts once for each event its trigger matches. What counts as one event differs by channel, and most
surprises in a new workflow come from that difference: a thread reply that started it again, an edit that did not, a
mail thread that is one conversation to the person and six messages to Gmail. Look at a few real messages
(workflow-discovery) and fit the trigger to how they arrive.

## Slack

- **The event is `slack.message.posted`**: one for each message posted in a conversation the trigger names, by its
  id — a channel (`C…`), a private channel or group (`G…`), or a direct message (`D…`).
- **A thread reply is a message too**, posted in the same conversation, its `threadTs` the parent's `ts`; a top-level
  message's `threadTs` is null, or its own `ts` once it has replies. A workflow for "new requests" usually wants
  top-level messages only; one for "when they answer" wants replies. Say which, in a condition on `threadTs`, and
  write a case for the other kind.
- **A direct message** is its own conversation with its own id. "My DMs with Sam" is the DM conversation's id, found
  through the channels list, not Sam's user id.
- **Edits and deletions** are not new messages: a message is one event, by its conversation and `ts`, and an edit
  (`editedTs`) does not start a workflow again.
- **Bots and apps post too**, and an app can post under any display name and avatar. A condition on who posted reads
  `author.userId` or `author.botId`, never `author.name`; `author.app` and `author.external` say an app, or someone
  from outside the workspace.
- **Mentions** are the message's `mentions`, each a kind (`user`, `channel`, `usergroup`) and an id. "When someone
  mentions me" is a condition that `mentions` holds the person's own user id.
- **Files** shared in a message are its `files`, each an id, a name and a type; the names were chosen by whoever
  uploaded them.
- **`mismatch` and `unrenderable`** say a message shows one thing in the channel and another in its notification, or
  that part of it could not be shown. A case from such a message is worth keeping.
- **What reaches a workflow** is what Agent Comms' event source saw: a channel the account is not a member of shows
  nothing, so check that the account is in the conversation (`slack_channels`).

## Gmail

- **The events** are `gmail.message.received` (a new message arrives), `gmail.message.sent` (the person sent one) and
  `gmail.message.labelled` (a label was added). Each is one message, never one thread.
- **A thread is many messages.** "Every new email from the client" starts once per message, replies included; "a new
  conversation" needs a condition that it is the first, or a case that shows what a reply does.
- **Labels** are named by id in the trigger (`in label <id>`), from `gmail_labels_list`. `in the inbox` is mail that
  lands in the inbox; filtered mail that skips it does not.
- **Spam and the bin** are left out unless the trigger says `including spam and trash`.
- **The sender** is `from.address`, and the display name beside it, `from.name`, is the sender's own choice. A
  condition on who wrote reads the address, or its domain with `has domain`; `authentication` and `warnings` say
  whether Google could check it, and whether the reply-to differs.
- **Attachments** are `attachments`, each a name, a type and a size, and `hasAttachments` says whether there are any.
  Nothing in a workflow opens one.
- **A thread** is `threadId`: every message of one conversation has the same one.
- **Automatic mail** — notifications, receipts, newsletters — arrives the same way as a person's. A near-miss case
  from one is worth having.

## What this means for a draft

- Name the trigger's conversation or label by the id you looked up, never by its name.
- Decide, and say, whether replies start it. Write a case for each side.
- Match people by id or address, never by display name.
- Expect a burst: a busy channel starts a workflow many times an hour, and the flow's limits (`at most … runs an
  hour`) are there for that.
- A later message always starts a new run. Nothing in a workflow waits for someone's reply to a message it saw.
