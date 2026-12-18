# Describe it · Linear — notes for the board

Board: `workflows-describe-linear.html` (owner ask 68, 2026-11-22). Prototype only; every name is made up.

## Why Describe said "Linear is not connected"

Describe never looks at Linear connections. Its names list (`runtime/workflow-describe.ts`, `linear:`) takes team
keys, label names and status names only from the Linear targets already saved on this Mac. With no Linear workflow
yet, it gets "Linear teams: none", even when a connection exists. No Linear read is on its tool list
(`packages/core/src/gateway/describe.ts`, `DESCRIBE_TOOL_ALLOW_LIST`). So it could only say Linear isn't there.

## What exists today, and what is new

| Part | Today | New for this board |
|---|---|---|
| Connections | A workspace holds several; each is one Linear workspace with its own key and its allowed teams (`linear-connections.ts`) | — |
| Connect flow | Workspace settings › Linear: paste a key, check it, pick teams, name it (`LinearPage.tsx`) | The same three steps opened as a sheet from Describe's question |
| Reads in the event service | Viewer, organisation and teams; a team's statuses (`id name type`); a team's labels plus workspace labels; users (`linear-integration.ts`) | Projects per team (not read anywhere yet) |
| Reads Describe may use | None; only names from saved targets | A list of this workspace's connections, plus each allowed team's projects, statuses, labels and people. Read only, on the tool list, said as plain look-up lines |
| Question card | Model-written choices (one pick), Something else, Skip | An app-owned action in the card (Connect Linear…, Connect another Linear…); several choices ticked at once (teams); a "what it read" line per team, opened on tap |
| After connecting | — | The app tells the conversation what was connected; Describe reads it and asks again |
| Create an issue target (`linear`) | Team, connection, title template, description template, labels, assignee (me, one person, nobody) | Project, starting status, priority, due date; a value chosen by a rule ("Urgent when the text says 'urgent', otherwise Medium"); a title written by the judge |
| Update the issue target (`linear-change`) | Status, comment, labels to add and take off, assignee, on the issue an earlier step made | Priority; the status list read live from the team, grouped by Linear's kinds |
| Preview | — | The issue it would make from a real example (Discover's messages or Find real examples), built on this Mac, nothing sent |
| Stale values | Activation checks the team key and label names against Linear | The step and its fields marked when a status or label has gone from Linear, with the current list to pick from |

## Design calls (mine)

- **Connect Linear… is the app's action, not a model answer.** It shows whenever the question is about Linear and the
  workspace has no connection, drawn apart from the model's choices (dashed, with Linear's mark).
- **The connect sheet is Workspace settings' own, unchanged.** Its team step still sets which teams agents may use.
  Describe's question then offers only those teams.
- **Describe only reads Linear.** It never creates a label, project or status. A missing one is a question to the
  person, or "Something else".
- **Each team says what was read in one line** (4 projects · 8 statuses · 22 labels · 9 people). The lists open on
  tap. Statuses show Linear's kind as a small dot.
- **"Read from ACME"** sits beside the fields whose lists came from Linear: project, status, labels, assignee.
- **Field rules are small rows**: a value, the condition, "otherwise". Rules read only kept fields or a judge's
  answer, as an `if` step does.
- **The preview never renders Markdown** (as `linear-target.ts` requires). The quoted message is a framed plain
  block, not a quote bar.
- **A read that fails is said once, with Try again.** The teams still show, marked "not read".
- **The example flow uses "Wait for a time"** before Update the issue, so it needs no session (no Claude Stream for
  now).

## Questions only the owner can answer

1. **When several teams are ticked, what should one message make?** One issue, in the team that fits it (Describe
   adds a step that chooses, by a rule or a judge), or one issue in every ticked team?
2. **Should a later message move the issue on?** For example, the client replies "fixed" in the same thread, or a
   session reports done. This means finding the issue an earlier run made for that conversation. Today only a step in
   the same run can change it.
