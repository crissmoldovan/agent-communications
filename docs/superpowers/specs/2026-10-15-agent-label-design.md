# Labelling what an agent sends — design

2026-10-15. Builds on the Slack design ([2026-09-19](2026-09-19-slack-design.md)), the parity design
([2026-09-25](2026-09-25-cli-mcp-parity-design.md)), the channel plugins design
([2026-09-26](2026-09-26-channel-plugins-design.md)) and Slack edit and delete
([2026-10-06](2026-10-06-slack-edit-delete-design.md)). Where this document says nothing, they hold unchanged. **It
reverses one decision of the Slack design, D7's "We never request `chat:write.customize`"** (§4).

## 1. What was asked

The owner, 2026-10-15: "Right now, when I'm sending messages, people that receive my message see it in my name. How
would it be possible for them to know that the messages that are sent are sent from my agent? Instead of having my
name, it should have my name and a little thing next to it saying 'agent' or 'minion' or 'twin'." And: "The goal is
that this one will not impersonate me." Agents reading Slack "send acknowledgments back and then send responses back,
but they send them as me". The ask is to make that visible to the people who receive them, and to let the person
decide when an agent speaks as itself and when as them: "I should be able to tell the agent to behave one way or
another."

They decided, the same day:

- **Slack posts as the app, named after the person.** "I would prefer the bot token version": the message carries
  their name, the word in parentheses, and the APP badge that Slack adds to every app message.
- **The icon is their own photo with a small robot badge on it.**
- **The app also reacts where it can post,** and **an agent's edit of a message the person typed is labelled**.
- **Where the app cannot post, the message goes out as the person, labelled in its text.** This covers a direct
  message between two people, and a private channel the app is not in. The preview says that this is the fallback.
  Files always take this route in this release.
- **Gmail and Resend show the name and the word in the From line:** "Cristian Moldovan (agent)".
- **The word comes from a fixed list:** `agent` (the default), `assistant`, `twin`, `minion`, `bot`, `fake`, `AI`.
  Nobody types their own word.
- **The person chooses who a message appears to come from, at four levels:**
  - per message;
  - per account;
  - per conversation;
  - by kind of message (a reaction, a reply, a new post…).

  Whatever the level, the preview shows the result before anything is sent.
- **A change that could make any message unlabelled, and any change of word or name, applies only after the person
  confirms it.** The change flow shows a preview first. A change that only adds labelling applies at once.

Success:
- someone who receives a message an agent sent through these tools can tell, without opening anything, that the
  person's agent sent it and not the person, unless the person chose otherwise for that message;
- the person can always see, before it is sent, which of the two it will be.

### Out of this document, in this order

The owner also asked for rules on how an agent behaves. Each gets its own design, after this one:

1. **Behaviour rules:**
   - how it writes: tone, language, length, sign-off, always in the thread. This builds on the compose profiles the
     core already has;
   - what it may do at all: for example, react and reply, but never start a conversation, edit or delete.
2. **Sending some messages without asking**, for example acknowledgements. It changes the rule that nothing is sent
   without the person's yes to its exact content, so it needs a threat model of its own. It is not designed here, and
   nothing here weakens that rule.

## 2. What is true about the platforms

The sources were read on 2026-10-15.

- **Slack has no agent marker for a message posted with a user token.** Such a message "is attributed to the user and
  shows their profile photo" ([chat.postMessage](https://docs.slack.dev/reference/methods/chat.postMessage)). The
  "Sent using @Claude" line people see is plain text that Slack's MCP server appends
  ([slackapi/slack-skills-plugin#25](https://github.com/slackapi/slack-skills-plugin/issues/25)). It is not a
  platform feature that an app could use.
- **An app's bot token with `chat:write.customize` sets `username`, and `icon_url` or `icon_emoji`, per message.**
  `icon_emoji` overrides `icon_url`. Slack asks that customisation be used only "when the user themselves gives
  permission" and be signposted ([chat:write.customize](https://docs.slack.dev/reference/scopes/chat.write.customize)).
  Its developer policy forbids "allowing impersonation of Users or otherwise allowing for false representations"
  ([developer policy](https://docs.slack.dev/developer-policy)).
  - A customised app message still shows the APP badge after the name. Only a third party
    ([Push Security, 2023-10-24](https://pushsecurity.com/blog/phishing-slack-persistence)) states this, so §10's live
    check must see it.
- **Icons.**
  - `icon_url` must be an image anyone on the internet can fetch. Slack's image proxy fetches and caches it
    ([robots](https://api.slack.com/robots)), and its caching period is undocumented.
  - An app has one icon for everyone ([apps.icon.set](https://docs.slack.dev/reference/methods/apps.icon.set)), and
    organisation apps here are shared by several people, so the app icon cannot be one person's face.
  - A custom workspace emoji is hosted by Slack and published nowhere else: square, under 128 KB
    ([custom emoji](https://slack.com/help/articles/206870177-Add-custom-emoji-and-aliases-to-your-workspace)).
  - Whether `icon_emoji` accepts a *custom* emoji is not documented. §10 checks it.
- **"Bot users cannot post to a direct message conversation between two users"**
  ([conversations.open](https://docs.slack.dev/reference/methods/conversations.open)).
  - With `chat:write.public` an app posts in any public channel without joining it.
  - In a private channel, or a channel shared with another organisation, it posts only once it is a member.
- **A notification shows a message's `text`, not its blocks** — `text` is "used as a fallback string to display in
  notifications" ([context block](https://docs.slack.dev/reference/block-kit/blocks/context-block)). A label shown
  only in a block is missing from the notification.
- **Resend's From is free-form**, `Name <address>` on a verified domain
  ([send email](https://resend.com/docs/api-reference/emails/send-email)).
- **Gmail does not document what it does with a From display name sent through the API.**
  - Reports say it rewrites only an address the account does not own and leaves the name as written
    ([2012](https://lee-phillips.org/gmailRewriting/)).
  - A From with no name goes out with no name ([gogcli#436](https://github.com/steipete/gogcli/issues/436), 2026-03).
  - Unconfirmed until §10.
- **No header that mail clients display marks a message as sent by an agent.** RFC 3834's
  `Auto-Submitted: auto-generated` "MUST NOT be used on manually generated messages", and it stops out-of-office
  replies ([RFC 3834](https://www.rfc-editor.org/rfc/rfc3834.html)), so it is not used here.
- **WhatsApp cannot change the sender's name per message.** These tools only draft a click-to-chat link that the
  person sends themselves (`packages/whatsapp/src/operations/draft.ts`). It is out of scope.

What these tools do today:
- **Slack:** the app requests user scopes only (`packages/slack/src/manifest.ts`). Sign-in refuses a reply that
  carries a bot token (`packages/slack/src/auth/authorize.ts`).
- **Gmail:** From is the bare address (`packages/gmail/src/operations/drafts.ts`). The approval binds the address but
  not a display name (`packages/gmail/src/domain/outbound.ts`).
- **Resend:** the caller supplies From on every send, and the approval binds all of it.
- **Core:** nothing records the person's name, and a channel may not add a safety setting of its own
  (`packages/core/src/config.ts`, the comment on `AccountConfig`).

## 3. The label

### L1 — One phrase, the same everywhere: `<name> (<word>)`

(Since 2026-11-16 the phrase may lead with one emoji, L7, and leaves the name out where Slack shows it beside a post
made as the person, if the person says so, L8. Every channel makes it with the one function, the core's `labelPhrase`.)

The **word** is one setting for the person, from L2's list, and the default is `agent`. The **name** comes from the
channel itself where it has one:
- Slack: the signed-in user's display name, or their real name when they have none, read with `users.info`;
- Gmail: the send-as display name of the From address;
- Resend: the name the caller put in From.

Where the channel has no name, a **name** setting in the core fills the gap. Nothing guesses a name: with neither, the
prepare is refused and says how to set it. A channel's own name beats the setting, so a Resend sender named for a
product ("Acme Billing") reads "Acme Billing (agent)". A name that already ends with ` (<word>)` is not labelled twice.

### L2 — The word list

The words are `agent`, `assistant`, `twin`, `minion`, `bot`, `fake` and `AI`, written exactly so. The list lives in
the core's code, and adding a word is a code change with its own review. With the word fixed, the phrase's only free
part is the name. It must fit each platform: 80 characters for a Slack `username`, and 100 for a Resend name. A
phrase that does not fit is refused at prepare, naming the limit, and is never cut short. The name may not contain
parentheses, `<>"@,;:\`, or any control, bidirectional or invisible character (the core's `isDangerous`).

### L3 — Who a message appears to come from

Every outgoing act has an **identity**, one of two:
- **`agent`:** labelled. In Slack that is the app's post (S4), or the labelled fallback (S3) where the app cannot post.
  In mail it is the labelled From.
- **`me`:** as the person, unlabelled, as these tools sent everything before this release.

The identity is settled at prepare, in this order. The first that applies wins:
1. **The message itself.** The person tells the agent, and the agent passes `as: "me"` or `as: "agent"` to the
   prepare. `as: "agent"` is always allowed.
2. **The most specific rule that matches** (L4).
3. **The default, `agent`.**

The preview's first line states the result in plain words. For `me` it reads: `Sent as you, with no label: it will
look as if you wrote it yourself`. The approval binds the identity with the rest of the content, so nothing can change
it between the preview and the send. An unlabelled message therefore always rests on the person's yes to a preview
that says it is unlabelled, whether the identity came from the message or from a rule.

### L4 — Rules

A rule names an account, and optionally a conversation and the kinds of act it covers, and gives an identity:

| Field | Meaning |
|---|---|
| `account` | an account name, e.g. `cue/slack` or `cue/gmail` |
| `conversation` | Slack: a channel or DM id (`C…`, `G…`, `D…`) or a person (`U…`, for DMs with them). Mail: an address or `@domain`, matching when every recipient matches |
| `kinds` | some of `post`, `reply`, `reaction`, `edit`, `file`, `send`; absent means all |
| `as` | `agent` or `me` |

- **Matching.** A rule with a conversation and kinds is more specific than one with only a conversation, which is
  more specific than one with only kinds, which is more specific than the bare account rule.
- **Ties.** Between rules equally specific, `agent` wins.
- **The account-wide switch** the owner asked for is the bare rule `{account, as: "me"}`: "switch the label off for
  this account".

### L5 — Settings, and who may change them

`agentLabel: { word?, name?, rules?: [...], slackIcons?: {...} }` sits at the top of `config.json` and is judged by
the core's `classifyChange`:

- **Confirmed before it applies** (a loosening): adding a rule with `as: "me"`, removing a rule with `as: "agent"`,
  changing the word, changing the name, changing a Slack icon (S4). Each of these could make a message unlabelled, or
  change how the label looks.
- **At once** (a tightening): adding an `agent` rule, or removing a `me` rule.
- Each confirmed change goes through the change flow (`GatedChange`) under the person's change policy. Its preview
  shows the phrase exactly as recipients will see it, or the identity each affected kind of message will now have. An
  agent cannot approve one under `confirm`.

**A Slack workspace's style** (added 2026-10-17, the owner's decision). Slack's APP tag on an app post cannot be hidden
or renamed, so the person chooses, per workspace, how an `agent` message looks there:
`agentLabel.slackStyles: { <accountId>: "app" | "labelled" }`.
- **`app`**, the default, is S2 as written. A workspace with no entry is `app`, and so is one whose entry this release
  cannot read: the stronger disclosure.
- **`labelled`** posts every `agent` act as the person, labelled as S3's fallback is, even where the app could post
  (S2).
- **`app` → `labelled` is a loosening.** Its preview says it trades Slack's own tag, which no one can fake, for words in
  the message. **`labelled` → `app` tightens**, and applies at once.
- It is keyed by the account's id, as `slackIcons` is, so it follows a rename and never reaches another account.

**When an older release meets these keys.** Every config schema is a `looseObject`, so releases before this one read
the keys and ignore them. If one drops them when it writes, every message goes back to `agent` with the word `agent`,
which is a tightening. Older runtimes still send unlabelled, until `agentcomms update` reaches them (§11).

### L6 — The CLI and the MCP tool

One capability in the core: `agentcomms label` on the CLI, and `comms_label` as an MCP tool. Both run one operation,
`packages/core/src/operations/label.ts`, with a row in `capabilities.json`.
- **With no change**, it shows the word, the name, every rule, and each account's identity per kind, as recipients
  would see it. Reading needs nobody.
- **A change** sets the word or the name, adds or removes a rule, or sets or clears a Slack icon, and each goes
  through L5.
- **A Slack workspace's style** (added 2026-10-17): `agentcomms label style <account> app|labelled`, and `comms_label`
  with `style: { account, style }`. It is the same operation, through `GatedChange`, with its own row in
  `capabilities.json`. It refuses an account that is not a Slack workspace. With no change, the report shows each Slack
  workspace's style.

Each prepare tool on Slack, Gmail and Resend gains an optional `as` parameter, and its CLI command gains `--as`.

### L7 — The icon (added 2026-11-16, the owner's decision; screens spec 2026-11-16 §6a)

The owner: "apart from choosing a word: I should be able to choose an icon, as an emoji, like a robot emoji … so we
can know that's the agent."

- **One emoji leads the phrase**, on every channel: `🤖 Jo Example (agent)`. It is stored as `agentLabel.icon`, or is
  absent for none. It is not the Slack app's `icon_emoji` (S4, `slackIcons`): that is the picture beside an app post;
  this is part of the words of the label, wherever they go — the app post's `username`, the fallback's words and
  notification (S3), an edit's new words (S5), and the From name in mail (G1, R1).
- **What an icon is.** Exactly one grapheme cluster that is pictographic: `\p{Extended_Pictographic}`, each with an
  optional VS16 and skin tone, joined by ZWJ into one emoji (`👩🏽‍💻`, `🏳️‍🌈`), at most 12 code points. Nothing else: no
  letter, digit or space, no flag (regional indicators) or keycap, no tag character, no code point this release's
  Unicode does not know, and no hidden or control character but VS16 and ZWJ (the core's `isDangerous`). The check is
  the core's `labelIconProblem`; the desktop app checks the same before it builds a word.
- **It counts toward each platform's limit** (L2), as the rest of the phrase does, in code points. A phrase that would
  no longer fit is refused, never cut: at prepare for a channel's own name, and when the icon, the word or the name
  setting is changed for the name setting (80 characters, the shortest limit).
- **Not led twice.** A name that already begins with the icon and a space is not given it again, as a name that already
  ends with ` (<word>)` is not labelled twice (L1). (With the word off, L9, it is led again, after review.)
- **Read fail-safe.** A stored icon that is not one emoji is no icon: the label keeps the name and the word, and the
  report lists it as ignored.
- **Previews show the bytes.** A preview makes every hidden character visible (the shared table in `chars.ts`), so an
  icon with ZWJ or VS16 shows them there — `👩🏽<U+200D>💻` — as it would any other. What is approved is exactly what
  goes.

### L8 — The name once (added 2026-11-16, the owner's decision)

The owner: in an account's Look, when Slack posts as the person, "Slack shows their name and the label repeats it — I
should be able to toggle on/off if my name is repeated".

- **Where it applies: only where the platform already shows the person's name beside the message** — a Slack act the
  person's token makes, labelled (S3): the labelled fallback wherever it is taken (a DM, a room the app is not in, every
  file, the `labelled` style, an app whose token cannot be read), and an agent's edit of the person's own message (S5).
  There the label is the icon and the word only: `🤖 (agent): …`, or `(agent): …` with no icon. The preview's first
  line still names who it appears to come from (S7): `Jo Example · labelled "🤖 (agent):" at the start of the message ·
  <reason>` — or `you · …` when Slack has no name for the person, which a post with the name left out does not need.
- **The app's own post keeps the name.** Its `username` is the only place its readers see whose agent it is (S4).
- **Mail keeps the name.** The From line is the only place a recipient sees it, so mail never reads the switch, and a
  change of it for a mail account is refused (USAGE, saying so). WhatsApp labels nothing (§2).
- Stored per Slack account id as `agentLabel.repeatName: { <accountId>: false }`. Absent, or anything but `false`,
  repeats the name: the stronger disclosure. Keyed by id, as `slackStyles` is.
- A label with no name is still a label: `beginsAsAgentLabelled` (standing approvals, S4 there) knows `🤖 (agent): ` and
  `(agent): ` at the start of a message, as it knows `<name> (<word>): `.

### L5 for L7 and L8 — which changes wait

Judged as the word is: by the values in force (`readAgentLabelSettings`), so writing down what is already so changes
nothing, and every change goes through the one change flow and the app's approval path (0.34.0). The owner chose one
difference from the word: **a change that only adds to the label applies at once.**

| Change | Classified | Why |
|---|---|---|
| an icon where there was none | at once | the name and the word stay; it only adds a mark |
| the icon taken away | waits | it changes how the label looks, as a new word does |
| the icon changed for another | waits | the same: a new mark could read as something else |
| a Slack workspace's name left out (`off`) | waits | what goes out as the person no longer names them in its words |
| the name repeated again (`on`) | at once | it only adds the name back |

The preview of one that waits shows each account's look **now → after**, from what the core knows — the channel's own
name as `<your name in Slack>` — e.g. `acme/slack: as you, beginning "🤖 <your name in Slack> (agent):" → as you,
beginning "🤖 (agent):"`. An icon added at once has nothing to approve and no preview, as every tightening.

### L6 for L7 and L8 — the CLI and the MCP tool

The same capability, the same operation (`labelChange`), each with its own row in `capabilities.json`:
- `agentcomms label --icon <emoji|none>`, and `comms_label` with `labelIcon: "🤖"`, or `null` for none. The tool's field
  is `labelIcon` because `comms_label`'s `icon` already names the Slack app post's emoji (`label icon <account>`).
- `agentcomms label --repeat-name on|off --account <account>`, and `comms_label` with `repeatName: { account, on }`.
- Both take `--approval`/`approvalId` and the app's `--app-approval`, as `label word` does. `--account` is refused on
  every other `label` command, and `--icon` and `--repeat-name` on every other command.
- The report adds `icon` (null for none) and, for each Slack workspace, `repeatName`.

### L9 — Which parts show, and an account's own values (added 2026-11-17, the lead's and the owner's decisions)

Each part of the label — the name, the word, the icon — can be switched off, by default and for one account. An account
can also have its own name, word and icon, in place of the defaults' (the owner's update, the same day: "just like the
main"). This section changes three things L8 said; each is marked where it does.

**Settings.**
- `agentLabel.show: { name?, word?, icon? }` holds the default switches; a part left out is on. The default values are
  the settings that were already there: `name`, `word`, `icon`.
- `agentLabel.accounts: { <accountId>: { name?: { on?, value? }, word?: { on?, value? }, icon?: { on?, value? } } }`
  holds one account's own switches and values. Whatever an account leaves out follows the defaults, part by part and
  field by field. It is keyed by the account's stable id, as `slackIcons` is, so it follows a rename and never reaches
  another account.
- A value is checked as the default is: a name the label can use (L2), a word from L2's list, one emoji (L7). In a Slack
  workspace an icon may also be an emoji by its name, `:jo-agent:`.
- Settings from before L9 are still read, and nothing on disk is migrated:
  - a Slack workspace's `repeatName[id] === false` (L8) reads as its name switched off, until its own `name.on` says
    otherwise. Mail never reads it, as L8 said;
  - a Slack workspace's `slackIcons[id]` (S4) reads as its icon value, until its own `icon.value` says otherwise;
  - writing an account's `name` switch takes its `repeatName` entry away, so one switch says it. `label icon` still
    writes `slackIcons`.

**The look of one account** (the core's `accountLabelLook` and `labelValuesOf`, which every channel and the report
call):
- **name** on: the account's own name if it has one. That leads over the channel's own name for the person, because the
  person chose it for this account. Otherwise the channel's own name, else the name setting (L1). Off: no name, and none
  is needed, so a prepare that had no name to label is no longer refused there.
- **word** on: ` (<word>)`, the account's own word, else the default. Off: no word.
- **icon** on: the account's icon leads the words. That is its own value, else a Slack workspace's `slackIcons` emoji,
  else the default icon (L7). With none set, there is no icon. An emoji by its name is no icon outside Slack.

`labelPhrase` makes `🤖 Name (agent)`, `Name (agent)`, `🤖 (agent)`, `(agent)`, `🤖 Name` and `🤖`. It refuses a label
with neither the word nor an icon, and still refuses rather than cuts one over the limit (L2). An account's own values
are held to the name setting's 80 characters when they are set, as the defaults are.

After the security review (2026-11-17):
- **With the word off, the icon always leads**, even before a name that begins with it (`🤖 🤖 Jo`). The label then
  never reads as the person's own name.
- **A name holds no tab or line break**, the defaults' or an account's.
- **An icon set from now on must show as an emoji** (`newLabelIconProblem`). Its first character must be
  `\p{Emoji_Presentation}`, or be followed by VS16. Symbols such as ™, ©, ✔ and ↔ can draw as plain text, so they are
  refused. A stored one is still read, and still leads the label while the word is on.

**A label keeps the word or an icon that marks it alone.** With the word off, only an icon that shows as an emoji is a
mark (`iconMarksAlone`). An emoji by its Slack name is not: its image is the workspace's to change. Nor is a stored
symbol that can read as text. An account whose look has neither has no label to give. There, `resolveIdentity`
turns what a rule or the default makes `agent` into `me`, with the source `switches`, and every preview shows L3's
unlabelled line. A message that asks for `as: "agent"` there is refused (USAGE, reason `label-switched-off`): the person
asked for that one to be labelled, and it cannot be. A Slack reaction a standing approval makes asks for `agent`, so it
is refused there too.

**Where each channel puts it.**
- **Gmail and Resend:** the From name is the account's look. *Changed from L8:* mail no longer always keeps the name; its
  `name` switch, or the default's, can take it out. The account's own name leads over the send-as name or the caller's.
- **Slack, as the person** (the fallback, S3, and an edit, S5): the words begin with the look, led by the account's icon,
  an emoji by its name included.
- **Slack, as the app** (S4):
  - The `username` has the name and the word where they are on. It is led by the account's icon where that is one
    emoji.
  - Where the icon is an emoji by its name, Slack would show that name in a post's name as plain text. So that emoji
    is the post's picture instead, and the default icon leads the name.
  - With the icon off, the picture is the person's plain photo.
  - The preview's first line names the picture where it is such an emoji: `… · posted by the app Acme Agent · its
    picture :jo-agent:`. A label change's preview says it too: `as the app "…" beside :jo-agent:`.
  - Slack's APP tag and the picture sit beside the name, so the name may stand alone there. With the name and the word
    off and no icon in the name, it would be empty, so the prepare is refused, naming the switches.
  - *Changed from L8:* the app's post no longer always keeps the name. A workspace with `repeatName` off now leaves it out
    of the app's posts too.
- `beginsAsAgentLabelled` also recognises a label with no word: one emoji, or a Slack emoji's name, then a name or
  nothing, then `: `. A person's own message that starts that way is read as made by a machine, so it is only
  acknowledged less.

**Which changes wait** (L5). Each change is judged by the switches and values in force on each side: for the defaults,
and for each account that has its own.

| Change | Classified | Why |
|---|---|---|
| the word or the icon switched off, by default or on an account | waits | it takes a mark away; an account left with neither goes as you |
| the icon switched off while no icon is set | waits | the switch is judged, not the icon behind it |
| an account's own name or word set, changed or taken away | waits | as the defaults' name and word |
| an account's own icon changed or taken away, or set where its emoji from before L9 was | waits | as the default icon |
| an account's own icon where there was none | at once | it only adds a mark, as the default icon does |
| any change to an icon that is an emoji by its Slack name: set, changed, taken away, or switched on or off | waits | it is the app post's picture, as `slackIcons` always waited (after review) |
| an account left with no mark, e.g. its only icon now one that marks nothing alone | waits | it goes as you |
| an account back to the defaults (`reset`) | by what it then shows | waits if a mark goes or the name, word or icon changes; else at once |
| any part switched on | at once | it only adds |
| the name switched off where a Slack workspace's agent posts as the app (`app` style), by default, `show`, `--repeat-name` or a reset | waits | there the name is the only word that says whose agent it is (after review; as L8) |
| the name switched on, or off anywhere else (mail, a `labelled` workspace) | at once | the name is not the mark there |

Changing the default word or name text still waits, as before. Within one request, a part that only adds is applied at
once, even beside a part that waits. It is written before the rest is planned, the preview lists it as done already, and
a claim finds it done. A change that waits shows each account's look now → after, including `as you, with no label` for
an account left with neither mark. The approval binds the stored `show`, `accounts`, `repeatName` and `slackIcons`, as it
binds every label setting.

**Read fail-safe, toward on.** In the defaults, any value but `false` is on. If anything in an account's entry cannot be
read, the whole account reads as every part on, with the defaults' values. That covers a switch that is neither `true`
nor `false`, a value it cannot use, or an entry that is not an object. The account never takes the looser reading of the
rest of its entry. If the record of accounts cannot be read at all, every part reads on everywhere, the defaults' too,
since it cannot say which account holds what. The report lists each of these under `ignored`.

**The CLI and the MCP tool** (L6). One operation (`labelChange`), three new change kinds:
- **`show`**, an account's or the defaults' switches:
  - `agentcomms label show <name|word|icon> on|off|default [<part> on|off|default …] [--account <account>]`. Without
    `--account` it sets the defaults, where `default` means on. With it, it sets that account, where `default` follows
    the defaults again.
  - `comms_label` takes `show: { account?, name?, word?, icon? }`, each `true`, `false` or `null`.
- **`values`**, an account's own values:
  - `agentcomms label word <word|default> --account <account>`.
  - `agentcomms label name <name>|--clear --account <account>`.
  - `agentcomms label --icon <emoji|default> --account <account>`. `--icon none` with `--account` is refused, and points
    to `label show icon off`.
  - `comms_label` takes `values: { account, name?, word?, icon? }`, each a value or `null`, which follows the defaults.
- **`reset`**, one account back to the defaults: every switch and value of its own, its `repeatName` and its
  `slackIcons`.
  - `agentcomms label show reset --account <account>`.
  - `comms_label` takes `reset: { account }`.
- **`custom`** (added 2026-11-18, the owner's default-and-custom: the defaults are the main setting, and the accounts
  that override them are a list the person adds to), one account given a label of its own: an empty record,
  `accounts[id] = {}`, that follows the defaults part by part until one is changed.
  - `agentcomms label custom <account>`.
  - `comms_label` takes `custom: { account }`.
  - It changes nothing that goes out, so `classifyAgentLabelChange` finds nothing and it applies at once. An account that
    has a record already is left so.
  - A record stays once it is stored: setting an account's parts back to the defaults leaves `{}`, so the account stays in
    the list. Only `reset` takes the record away.
  - The report gives each labelled account `custom`: true where it has a record, or anything of its own, a `repeatName`
    or `slackIcons` entry from before L9 included.
- `capabilities.json` has the rows `core.label.show`, `core.label.show.reset`, `core.label.custom`,
  `core.label.values.word`, `core.label.values.name` and `core.label.values.icon`.
- `--repeat-name on|off --account <workspace>` stays as the Slack form of the name switch, and writes where `show`
  writes. It is still refused for a mail account, and points to `label show name … --account`.
- The report adds `show`, the defaults. Each account a channel labels gets:
  - `show`: its switches in force;
  - `values`: its name, word and icon in force, with a null name where the channel's own is used;
  - `own`: what it sets itself;
  - `labelled`;
  - `look` (added 2026-11-17, for the desktop app's one preview): the label as it goes out — `phrase`, a mail's From
    name or what begins a Slack message sent as the person, null where it goes as you; `yourName`, the words that stand
    for the channel's own name for the person in it (`<your name in Slack>`), where that is the name; and, in a Slack
    workspace whose app posts there, `app`: the app post's name and its picture. A screen shows these, and makes none.

  A kind of message sent as you because of the switches says `source: "switches"`.

### L10 — Several changes, one review (added 2026-11-18, the owner's decision)

The owner, looking at a switch that opened its approve box at once: "This should not immediately ask me to apply or
approve. I make the changes and then a banner says 'Apply your changes', and it prevents me from navigating away … When I
say 'Review and approve', it shows me what it's going to do in a pop-up. Then, when I approve, it shows a spinner, and
then everything is approved."

**The operation** (`labelApply`, `labelApplyPreview`; rows `core.label.apply` and `core.label.apply.preview`):
- `agentcomms label apply <change>… [--dry-run]`, each change one word: `show.<part>=on|off`, `word=<word>`,
  `name=<name>` (`name=` clears it), `icon=<emoji>|none`; for one account `<account>:show.<part>=on|off|default`,
  `<account>:word=<word>|default`, `<account>:name=<name>` (`name=` follows the defaults), `<account>:icon=<emoji>|default`,
  `<account>:style=app|labelled`, `<account>:custom`, `<account>:reset`. An account's name holds no `:` or `=`.
- `comms_label` takes `apply`: a list of the changes `comms_label` takes alone — `word`, `name`, `labelIcon`, `show`,
  `values`, `reset`, `custom`, `style` — one key each; `dryRun: true` with it only reads. A rule, a Slack app icon and the
  name once go on their own.
- At most 64 changes, and each thing once: a part's switch, a part's value, an account's style, custom, or its reset beside
  anything else of it. A batch that changes one thing twice is refused whole.

**Which changes wait.** Each part of each change is judged alone, against the settings in force, as L5 and L9 judge one
change. What only adds is written at once, before the rest is planned, without consent — the store refuses it if it
loosens after all — and the preview lists it as done; a claim finds it done. If what only adds would loosen once written
together, all of it waits — checked whether or not anything else waits (after review: a Slack workspace's name off, then
back to the app, is two parts that only add alone); if what waits would not loosen once written together, all of it
applies at once. A batch with nothing that waits applies whole, at once, and asks nobody. The call that claims the
approval writes nothing before the approval is checked (`PlanContext.claiming`), so a claim for another set is refused
with nothing of it written.

A Slack workspace moved back to the app (`style app`) while its name is off waits too (after review): its app posts would
then carry no word of whose agent it is, as the name switched off there already waits.

**One approval, bound to the set.** What waits is one change through the change flow: one preview, one approval, one
write. Its effects are each waiting change in core's words, a Slack style's trade where there is one, and each account's
look now → after; its digest binds those, every setting the write moves and what was applied at once. A claim for another
set — a change more or fewer, one value moved, the changes reordered — makes another digest, and is refused with nothing
written. Each change written is audited on its own line, saying it was one of a batch.

**The dry run** plans the same way and writes nothing: each change's words, whether it waits, and the lines its approval
would bind. The desktop app's review shows it before the person approves.

**In the desktop app** (How agents sign and an account's Agents part): every switch, ✓, Add custom, Remove custom and
Posts change a local draft; a banner counts what is not applied; every way out asks Stay or Discard and leave; Review
and approve lists each change Now → After with the dry run's words under Exact change, and Approve sends the set once.
Rust allows one call for it (`labelApply`), answered in the app only for the batch the app prepared (`Prepared::holds`)
and after one macOS prompt. Its words are core's, for every part that waits: the pending result's `labelWaits`, which
Rust reads from core's answer to the prepare and records beside the batch, never from the window — "change how agents
sign: what the agent label shows on acme/gmail: name off; the agent label on acme/gmail: the name Jo Ops", each part
cut to 60 characters, as many as fit and then "and N more"; the count alone if core said none. The app answers only
when the pending result's `labelEffects` are the dry run's the person reviewed, word for word; otherwise it revokes the
approval and reads core's words again.

## 4. Slack

### S1 — The send app gets a bot user with posting scopes only, and the read app none

The `send` manifest adds a bot user and exactly four bot scopes:
- `chat:write`;
- `chat:write.customize`;
- `chat:write.public`;
- `reactions:write`.

It asks for no bot scope that reads or uploads. The `read` manifest is unchanged, and has no bot user.

**How the bot token reaches this machine: two local ways, no server.** Slack's PKCE guide says "Desktop redirects are
not allowed to request bot scopes" ([using PKCE](https://docs.slack.dev/authentication/using-pkce), read 2026-10-15).
Our sign-in is a PKCE `localhost` redirect, so it can never create the bot token. On 2026-10-15 the owner decided
against a hosted sign-in page, and asked for both local ways:

1. **Paste once.**
   - The person updates the app from the new manifest, presses "Install to Workspace" on the app's Slack settings
     page, and pastes its Bot User OAuth Token at `workspace bot <workspace>`. That command takes it at a hidden
     prompt, at a terminal only. It refuses agents and non-TTY input, as `agent-events approve` does. It has no MCP
     tool: an agent never handles a secret.
   - The token is verified before it is stored. `auth.test` must name this workspace's team. The granted scopes must
     be exactly the four. An expiring, rotated token is refused.
2. **Local sign-in with the app's client secret**, for a Slack app that has never enabled PKCE.
   - Slack's guide says such an app's `localhost` redirect is "treated like a server redirect", which may request bot
     scopes.
   - The person enters the client secret once, at a hidden terminal prompt. It is kept in the secret store.
   - Sign-in then asks for `scope` (the four) and `user_scope` together, and exchanges the code with the secret.
   - Slack's OAuth guide also says "The `redirect_uri` must use HTTPS"
     ([installing with OAuth](https://docs.slack.dev/authentication/installing-with-oauth), read 2026-10-15). Whether
     `http://localhost` is accepted for a non-PKCE app is §10's live check. If Slack refuses it, this way does not
     ship, and its refusal points to paste-once.

The PKCE sign-in itself asks for user scopes only, as before this release. A `read` app's exchange still refuses any
bot token. The read-mode guarantee stays as it was: on this machine, no stored token for a read workspace can post. A
bot token, however it arrives, is stored under `slack/bot-token/<accountId>`, with the bot's user id, and is never
printed.

**This reverses D7's first bullet,** which said: "We never request `chat:write.customize`. Our messages go out as the
person, with their own name." D7 was written against an app choosing any name and avatar, so that the channel cannot
tell. Here no caller supplies the name or icon. The `username` is always L1's phrase, with a word from L2's list, and
Slack adds its APP badge, so the customisation discloses the agent instead of hiding one. D7's reading rules are
unchanged: attribution comes from `bot_id` and `user`, and a `username` is shown only as a display name the app
chose. D7 gets a note pointing here.

**An existing `send` workspace keeps working without a new sign-in.** Until a bot token reaches this machine by
either way above, an `agent` message takes the labelled fallback (S3). `doctor` names both ways to switch to the app's
identity. Nothing is silently unlabelled. (Amended 2026-10-16, after the owner's live check: `doctor` names only a way
that can work. Paste-once refuses a rotating token, so it is not offered for an app whose credential rotates. A
workspace connected through an organisation profile gets a note, with no command, since paste-once refuses its
rotating tokens and the client-secret sign-in refuses a profile account. A person's own app connected by PKCE is not
offered the client-secret sign-in, since Slack refuses bot scopes to a PKCE app and PKCE cannot be turned off on it:
it gets the steps the live check proved, a new app from the client-secret manifest, `workspace remove`, then
`workspace add … --with-client-secret`. Only an own app already connected with its client secret is offered the
client-secret sign-in again.)

### S2 — The route is chosen before the preview, and never changed after it

For identity `agent`, prepare decides who posts:
- **The app posts** in a public channel not shared with another organisation, and in a private or shared channel
  whose members include the app's bot user. Membership is checked with the person's token
  (`conversations.members`, paged until the bot is found, at most ten pages).
- **The person posts, labelled (S3)** in a direct message, a group direct message, the person's own DM, a channel the
  app is not in, any channel whose membership could not be settled, and for every file.

The route is part of what the approval binds. At send, a refusal such as `not_in_channel`, from an app removed
meanwhile, ends that send as refused. Nothing is posted under the other identity: posting it that way would be a
different message, so it needs a new preview and a new yes.

(Added 2026-10-17, the owner's decision, L5.) **In a workspace whose style is `labelled`, the person posts every
`agent` act, labelled (S3), even where the app could post.**
- The style is read before the room, so nothing asks Slack whether the app could have posted.
- A file and an edit keep their own reasons, since what they are fixes their route whatever the style: the app posts
  no files in this release, and an edit is made by whoever posted the message (S5). So an app message posted before
  the switch is still edited and deleted by the app.
- A reaction is the person's, unlabelled, as in the fallback (S6), and its preview says so.
- The digest binds the route, as it does for every other route. A style changed between the preview and the send
  refuses the act.
- An `as: "me"` act is unchanged.

Identity `me` posts with the person's token, as before this release.

### S3 — The labelled fallback

When the person's token posts an `agent` message, the label is in the message, in both places a reader meets it, and
the same in both:
- `text`, which notifications show: `<name> (<word>): <message>`;
- `blocks`: the message's one section, whose text is that same `<name> (<word>): <message>`.

The two halves must agree. Reading compares the rendered blocks with `text` and reports a difference as `mismatch`
(Slack design, D4), the signal of a message that says one thing in the room and another in its notification. A
context block `Sent by <name> (<word>)` above the section, as this section first said, made every labelled post read
back as a mismatch, so every agent reading it would take our own label for a deception (amended 2026-10-15).

A file post carries the same prefix in its `initial_comment`; one with no words is labelled `Sent by <name> (<word>)`. An edit sends `text` only, because Slack shows
"(edited)" only on a text update (the edit design, §2), so the prefix goes in its new text.

### S4 — The app's message: the phrase, the icon, and nothing a caller supplies

An app post is `chat.postMessage` with the bot token, with `username` set to L1's phrase, and an icon chosen in this
order:

1. **`icon_emoji`: the person's own agent emoji,** when one is set for this account (`agentLabel.slackIcons`).
   - The Slack package makes it: `agent-slack icon make <workspace>` on the CLI, `slack_icon_make` as an MCP tool. It
     reads the person's Slack photo (`profile.image_512`) with their token, puts a small robot badge on the lower right
     corner, and writes a square PNG under 128 KB to the data directory. It changes nothing in Slack or in the
     configuration, so it asks nobody.
   - It prints the workspace's emoji page, `https://<team>.slack.com/customize/emoji`, and a suggested name such as
     `:criss-agent:`.
   - The person uploads it there once. Then `agentcomms label icon <account> :criss-agent:` (or `comms_label`)
     records the name in `slackIcons`, through L5.
   - Nothing is published outside Slack. The image is hosted by Slack as a workspace emoji, as any other emoji is.
2. **`icon_url`: the person's plain Slack photo** (`profile.image_192`), until an emoji is set. `doctor` says how to
   make one.

Nobody can pass a `username`, an icon or blocks to a tool. The phrase and the icon come from the account's own
profile and settings, read at prepare, and the approval binds them with the rest of the payload.

*The rejected alternative* was to host the composed image at a public URL (`icon_url`): an R2 bucket, a public
GitHub repository, or a Slack public file link. Each publishes the person's photo on the open internet, and the Slack
link depends on an admin setting.

### S5 — Edits and deletes use the identity that posted

`chat.update` and `chat.delete` act only on the caller's own messages, so an edit goes out with the token that
posted.
- **An app message** may be edited or deleted only when **this account's own send record** holds its channel and
  `ts`. The bot token belongs to the workspace, and others who installed the same organisation app hold it too.
  Slack cannot tell one person's agent from another's, so the local record decides. An app message this account did
  not post is refused before the preview.
- **A message posted as the person**, typed by hand or posted through the fallback, is edited with the user token.
  When the edit's identity (L3) is `agent`, its new text carries S3's prefix, because an agent wrote the change.

### S6 — Reactions

A reaction's identity comes from L3 like any other act's, with kind `reaction`:
- **`agent`:** the app reacts where S2 says it can post; elsewhere the person reacts.
- **`me`:** the person reacts.

When the person reacts for an `agent` reaction, the reaction is unlabelled, because a reaction has no text. Its
preview says so in plain words.

### S7 — The preview says who will appear to post

The first line names the identity exactly:
- an app post: `Cristian Moldovan (agent) · posted by the app <the app's name in Slack>`;
- the labelled fallback: `Cristian Moldovan · labelled "Cristian Moldovan (agent):" at the start of the message ·
  <the reason, e.g. the app cannot post in a direct message between two people>`;
- `me`: `Sent as you, with no label: it will look as if you wrote it yourself` (L3).

(Added 2026-10-17.) Under the `labelled` style (L5, S2), the fallback's line names the person's choice as its reason:
`Cristian Moldovan · labelled "Cristian Moldovan (agent):" at the start of the message · you chose labelled posts for
this workspace`.

## 5. Gmail

### G1 — A draft is labelled when it is written

For identity `agent`, `draft create`, `draft reply` and `draft update` write From as `"<name> (<word>)" <address>`,
with the name from L1. For `me`, From stays as it is today. The composer's own address formatter encodes the display
name. The kind is `send` for a new message and `reply` for a reply.

### G2 — A draft whose From does not match its identity is rewritten at prepare, header only

A draft can reach `send prepare` with a From that does not fit its identity: one written in Gmail, one from before
the upgrade, or one whose identity a rule or `as` changed. Prepare then rewrites only its From header, and replaces
the draft with the result. Every other byte of the raw message is unchanged, and a test proves it on plain, HTML and
attachment drafts. The preview shows the new From and says it was rewritten. A From whose address the inbox may not
send as is refused exactly as now.

### G3 — The approval binds the whole From

The digest stores only the From address (`outbound.ts`), so a name could change between preview and send unnoticed.
It now binds the From header as the preview shows it, and `send.execute` refuses a draft whose From differs.
`send.execute` is still the only path to Gmail's send endpoints.

## 6. Resend

R1 — For identity `agent`, prepare composes From from L1: the caller's name, or the core's name setting when the
caller gave only an address, followed by ` (<word>)`. For `me`, From is as the caller gave it. The preview shows it,
and the approval already binds the whole From. `executeSend` is unchanged, and still the only path to Resend's send
endpoint.

## 7. What does not change

- Nothing is sent without a person's yes to its exact content. The identity and the label are part of that content,
  not something added after it.
- Anything a sender controls still passes through the sanitiser and the envelope.
- Reading is unchanged. A Slack message posted by this account's app reads back with `bot_id` set, labelled as an
  app's, with its `username` shown as a display name the app chose (D7).
- The events daemon sends nothing to recipients, so it has nothing to label.
- No `Auto-Submitted` or custom header is added (§2).

## 8. Out of scope

- **WhatsApp:** these tools draft a link, and the person presses send.
- **A footer in mail bodies.** It is not needed if Gmail keeps the From name (§10). If the live check shows Gmail
  does not keep it, this document is amended first and a body footer added before release.
- **An app identity for files** (S2).
- **The behaviour rules and the sending-without-asking design** (§1).

## 9. Tests

Every test runs against the fakes: Slack's loopback (`packages/slack/test/support/fake-slack.ts`), Gmail's transport
(`packages/gmail/test`) and Resend's loopback. Nothing reaches a real service.

- **Slack's fake learns:**
  - bot tokens;
  - `username`, `icon_emoji` and `icon_url`;
  - `not_in_channel` for a private channel the bot is not in;
  - the refusal of a bot post into a DM;
  - membership paging.
- **Tests cover:**
  - L3's order: `as` over rule over default;
  - L4's specificity and its tie rule;
  - L5's classification of every kind of change;
  - L2's list and the name's limits;
  - every route of S2, that the route is bound, and that no fallback follows a refused app post;
  - S3's label in both `text` and `blocks`;
  - S4's icon order and the emoji maker's output (square PNG, under 128 KB, with the badge);
  - S5's own-record rule;
  - S6;
  - sign-in refusing a bot token with the wrong scopes, and a read app refusing any;
  - G2's byte-for-byte rewrite, and G3's binding;
  - R1's composition.
- **The parity drive** runs `label` on both sides.

## 10. Live checks, each only with the owner's yes to the exact preview

1. The owner updates their `send` Slack app from the new manifest, presses "Install to Workspace", and pastes the bot
   token at `workspace bot`. Separately, on a new app that never enabled PKCE, they try the client-secret sign-in. This
   settles whether Slack accepts `http://localhost` there.
2. They make their agent emoji with `agent-slack icon make`, upload it, and record its name with
   `agentcomms label icon`.
3. An app post in a test channel: the phrase, the emoji icon and the APP badge appear as S4 says. **This settles
   whether `icon_emoji` takes a custom emoji.** If it does not, S4 falls back to the plain photo, and this document
   is amended.
4. A labelled fallback post in the owner's own DM, and an `as: "me"` post with its preview.
5. A Gmail send from an inbox the owner allows to send, to their own address: the From name arrives as G1 writes it.

Resend gets no live check: no real key is used while developing.

**Results, 2026-10-16**, each step with the owner's yes, from a local build of the branch:
- **The client-secret sign-in works.** Slack accepted the `http://localhost` redirect for a new app with PKCE off,
  and returned the bot token with the four scopes. `doctor` reported the app's bot user.
- **One connection per person per workspace.** The new app could not be added beside the existing `cue/slack`
  ("already connected"), and `reauth` cannot switch apps. The connection was removed and added again through the new
  app.
- **Slack's free plan holds at most 10 apps per workspace.** CUE++ was full, so the owner removed an unused app first.
- **An app post** in #codex-test read back with `app: true`, the chosen name "Cristian Moldovan (agent)" and
  `mismatch: false`. The owner confirmed the name and the APP badge in Slack.
- **A labelled fallback post** in the owner's own DM read back with `mismatch: false`. Slack also tags a user-token
  post with the app that made it (`app: true`, app name).
- **Gmail kept the From name.** A send to the owner's own address arrived as `"Cristian Moldovan (agent)"
  <criss@cueplusplus.com>`. The name came from `label name`, because the address has no send-as name. No body footer
  is needed (§8).
- **The agent emoji was skipped by the owner's choice.** Whether `icon_emoji` takes a custom emoji is not yet seen
  live. Until one is set, the post shows the profile photo.
- **A gap:** a workspace connected through an **organisation profile** cannot post as the app in this release.
  Organisation apps have PKCE on, so the secret sign-in is refused for them, and their tokens rotate, so paste-once
  refuses them. They get the labelled fallback. Posting as the app through an organisation's shared app needs its
  own design, perhaps an organisation app made with PKCE off whose administrator connects the bot once.
  (Decided 2026-10-16, CUE-493, for 0.20.0: one extra bot-only **agent app** per organisation — no user scopes, token
  rotation off, made from `manifest --mode agent` — installed once by its administrator, whose `xoxb-` token is shared
  privately and pasted by each member with `workspace bot`. Nobody's connection changes. The profile may name the app
  in a companion file, `<profile>.agent-app.json` (organisation profiles design, §D2), so that `workspace bot` checks a
  pasted token's app with `bots.info` and refuses another's, and `doctor` tells a member to ask the admin for it. Every
  member holds the same token, which can post under any name with the APP badge; S5's own-record rule still decides
  edits and deletes. A token Slack refuses on an act made with it — `token_revoked`, `invalid_auth` or
  `account_inactive` — ends that act as refused, never sent under the other identity; the token is then deleted, as
  narrowing deletes it, the account stops naming the bot user and records when and why (`appTokenRevoked`), so the next
  prepare takes the labelled fallback (S2) and `doctor` says what brings a token back. Any other refusal keeps it.)

## 11. Release

A minor release: a new capability, and a change in what recipients see by default.

The changelog's **Upgrading** section says plainly:
- after updating, every message an agent sends is labelled unless the person chooses otherwise;
- to post as the app, a Slack send app needs its bot token on this machine, pasted once from the app's settings page,
  or through the client-secret sign-in; until then its messages go out as the person, labelled;
- older runtimes still running in other clients send unlabelled until `agentcomms update` reaches them.
