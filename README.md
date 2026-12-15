# chevron-notes

Typed associative notes: a full-screen canvas of short notes with one command
bar at the bottom. You type notes and their relations on one line, and the
canvas lays them out as clusters, each a tree from top to bottom.

```
Performance issue -improved-by> raising max_connections limit
@raising max -blocked-by> having to restart the server -blocks> better logging -improves> @performance
```

- `@` links an existing note; text that matches a note exactly reuses it.
- ` -name> ` is a relation and needs a space before the `-`. ` -> ` is a plain link.
- `TODO:` in front of a note makes it a TODO (outlined yellow), and a trailing `?`
  makes it a question (filled yellow). Both are labels: untick them in the note
  editor, or press Answered / Done in the overview (`☐` top-right, or Alt+L).
- A `/` before the arrow fans out: `A /-> B /-blocks> C` links both `B` and `C`
  to `A`, the note before the first `/` in a row.
- Relations are pairs (`blocked-by` / `blocks`). They are stored and shown in
  the pair's canonical direction. An unknown name asks you to define it.

### Todos: estimates and times

```
TODO: Book tickets ~5m
TODO: Review PR ~20m @11:00
TODO: Write proposal ~30m -> @better logging
TODO: @better logging ~1h
```

- At the end of a `TODO:` note, `~30m`, `~1h`, `~1h30` or `~1.5h` sets its
  estimate, and `@11:00` (or `@9.30`, 24-hour clock) plans a block today at
  that time, as long as the estimate (30 minutes without one). A `?` or `.`
  may follow them (`TODO: x ~15m?` is a question). Anywhere else they are
  plain text, and so is `~5` or `@0612345678`. Only a bare time like `@10:30`
  is not a note link: `-> @2024 roadmap` links a note.
- A todo with `~` or `@time` is added to today's plan. The bar shows it as
  chips (`~20m` `11:00–11:20` `today`), and a time like `@25:00` as a red chip.
- `TODO: @note` makes an existing note a todo; `-> @note` links to a note, as
  in any chain.
- In the Day view (Alt+D), every todo typed in the bar is added to today. One
  without an `@` link goes to the **Todos** board (made the first time it is
  needed); one with an `@` link goes to the board last open on the canvas.
  There `TODO:` is optional: `Call dentist ~5m` is a todo too. With an `@`
  link only a new first note becomes the todo (`Write proposal -> @better
  logging`).
- The note editor has an estimate field as well.

## The todo system: the Day view

A todo is always a note with the TODO label, on some board. Its estimate is
a field on that note. What happens to it on a day (its block, the time
tracked on it, whether it was finished and whether it moves on) is kept in
one small file per date. Todos typed without a board go to the **Todos**
board, so the backlog, the timer and "done" work the same for every todo.

Press **Alt+D** (or Canvas | Day at the top, or `/today`) to switch views.
The URL is `#<board>/day`, so a reload keeps you there.

- **Backlog** (left): first today's unplanned todos (carried ones show
  "from Wed"), then every open TODO on every board, grouped by board, with
  Todos first. Each row has ▶ start, ✓ done and **+slot**, which plans it in
  the next free slot from now.
- **Timeline** (right): 07:00–20:00, growing to fit any block outside that
  range, with 15-minute snapping and a red line at now. Drag a todo from the
  backlog onto an hour to plan it. Drag a block to move it, pull its bottom
  edge to resize it (15 min minimum), and drag it back to the backlog (or
  press ↩) to unplan it. Resizing a block whose todo has no estimate also
  sets the estimate. Dragging uses the mouse or touch. **Without a pointer,
  plan with +slot, or type `@11:00` after a todo in the bar**: there is no
  keyboard way to move or resize a block yet.
- **Tablet** (under 900px wide): the backlog is a drawer (☰ Backlog).
  **Phone** (under 640px): Canvas and Day are tabs, and Day is one agenda
  column: the running todo, the blocks in time order, the unplanned todos,
  then the backlog. Plan there with +slot or `@time`.

### Working through the day: the timer

Only one todo runs at a time, across boards and devices. Starting one stops
the one that was running, so switching between small tasks costs nothing.
The time spent on a todo is the sum of its sessions. The **now pill** at the
top (in both views) shows the running todo with its elapsed time, ■ stop and
✓ done, or "next X ▶" when nothing runs. ✓ removes the TODO label (wherever
the note is) and offers **Undo** for 6 seconds. The timer lives in the day
file, so a reload or a second device (laptop and iPad) shows it still running.
A timer left running at midnight carries on into the new day if the app is
open. If the app is closed, it stops at midnight and a notice tells you so.

### Commands

Type these in the bar. A `/word` that isn't a command stays plain text, so
`/etc/hosts` is still a note.

| Command | Does |
| --- | --- |
| `/now [text]` | start the todo that matches the text: today's first, then the backlog, which also adds it to today. Without text: start the next one |
| `/stop` | stop the timer |
| `/next` | stop, then start the next todo |
| `/done` | finish the running todo, then start the next |
| `/today` | open the Day view |
| `/wrap` | open the end-of-day review |

The **next** todo is the earliest block that hasn't ended and isn't done.
If there is none, it is the first unplanned todo of today.

### Block-end reminder

When the running todo's block ends, a notice appears at the top: "'Review PR'
block ended · 25m of ~20m". Its buttons are **+15m** (makes the block longer,
and the reminder comes back at the new end), **✓ Done**, **Next ▸** and
**Dismiss** (or Esc). While the notice is up, the tab title starts with ⏰.
The notice only appears when the end passes while the app is open, so a
reload later doesn't bring an old reminder back.

Where the browser allows it (HTTPS or `localhost`), the 🔔 button in the Day
header turns on OS notifications for when the tab is hidden. It asks for
permission once. Over the LAN (`npm run start:lan`, plain HTTP) browsers
don't allow notifications, so on the iPad the button is hidden and the
in-app notice is the reminder.

### End-of-day review

`/wrap`, or **Review** in the Day header, shows the review in place of the
timeline (**← Plan** or Esc goes back):

- the day in numbers: done of total, time tracked, time planned, and the
  day's estimate against what was tracked on estimated todos
- each todo, done ones first, with a bar of tracked time against its
  estimate (a tick marks the estimate, and the bar is red when over). Time
  from earlier days on a carried todo is shown muted, next to today's. A done
  todo can be **Reopened**.
- the unfinished todos, each with a **Carry** toggle. Ticked ones move to
  the next day, unplanned. Unticked ones stay in the backlog as ordinary open
  TODOs.
- **Close the day**, which stops the timer and marks the day closed. It can
  be opened again.

‹ › go to earlier days that have a file. Those are read-only.

### Carry-over

The next day's file is made the first time the app needs it. Its source is
the most recent earlier day file, so skipped days are fine. A todo is
carried when it isn't done, Carry is ticked, and its note still exists with
the TODO label. It arrives unplanned, keeps its estimate, and brings its
tracked time along as "earlier days".

### Notes and limits

- Done means the TODO label is gone, however it was removed (✓, `/done`,
  the overview or the note editor). Putting the label back reopens the todo.
- A todo whose note (or board) was deleted stays on its day, struck
  through with "note deleted" and a Remove button. Its time still counts,
  and it is never carried.
- In the Day view, typing the exact text of a note that already exists on
  Todos (a todo you finished earlier, say) reuses that note and makes it a
  todo again rather than adding a duplicate. This is intended.
- Each day is stored as `data/days/<YYYY-MM-DD>.json`, and the Todos board as
  `data/boards/todos.json`.
- Later: recurring todos, a week view, priorities and a daily journal note
  (the review has a slot for it). Calendar import is out of scope.

## Run it

Needs Node 22.18 or newer (the API runs TypeScript through Node's built-in type stripping).

```sh
npm install
npm start        # the API on :5174 and the app on http://localhost:5173
```

To open it on another device on the same network (a tablet, say), run
`npm run start:lan` and use the Network URL Vite prints. Only the app is exposed;
the API stays on 127.0.0.1 behind Vite's proxy.

Or run them separately with `npm run api` and `npm run dev`. Each board is
stored as `data/boards/<id>.json` and each day plan as
`data/days/<YYYY-MM-DD>.json`; set `CHEVRON_DATA_DIR` or `CHEVRON_API_PORT`
to change that. A `data/board.json` from before multiple boards is moved into
`data/boards/` when the API starts.

## Local API

`server/app.ts` stores what the app sends and checks little beyond the shape:

| Request | Answer |
| --- | --- |
| `GET /api/boards` | `[{ id, name, updatedAt }]`, most recent first |
| `GET /api/boards/:id` | the board, or 404 |
| `PUT /api/boards/:id` | 204; the body's `id` must match |
| `DELETE /api/boards/:id` | 204, or 404 |
| `GET /api/todos` | `[{ boardId, boardName, noteId, text, estimate?, createdAt }]`: every note with the TODO label, on any board |
| `GET /api/days` | `['2026-12-05', …]`, newest first |
| `GET /api/days/:date` | the day plan, or 404 |
| `PUT /api/days/:date` | 204; 400 when the date isn't `YYYY-MM-DD` or the body's `date` doesn't match |

```sh
curl -X PUT localhost:5174/api/days/2026-12-05 \
  -d '{"schemaVersion":1,"date":"2026-12-05","ownerId":null,"items":[],"wrappedAt":null}'
curl localhost:5174/api/days/2026-12-05
curl localhost:5174/api/todos
```

## Boards

The board name in the top-left opens the board list: switch boards, or create,
rename and delete one. The open board's id is in the URL (`#<id>`), so a link
or a reload opens the same board.

## Inboxes

A board covers a topic. Two inboxes keep loose thoughts out of the way until
you know where they go:

- **The Inbox board** is the home page: the app opens on it unless the URL
  names another board. It is built in, always first in the board list, and
  can't be renamed or deleted. The round `+` at the bottom right (Alt+N) adds a note
  to it from any board.
- **Every board's inbox** is a dashed box below the graph holding the board's
  notes that aren't linked to anything yet (Alt+I pans to it). Open one and
  press *Link from the bar* to start a chain from it, or *Move to…* to send it
  to another board's inbox. Once it has a relation it joins the graph.

## Links between boards

Any note can link to a note on another board: open the note and choose
*Link to another board…*, then pick a relation, a board and a note. The note
from the other board shows up as a faded ghost card with its board's name;
tap it to go there. A dotted line is a cross-board link.

*Move to…* works on any note, or on its whole graph (every note it is connected to on this board). Relations inside a moved graph stay relations. Relations to notes that stay behind don't get lost: they become
cross-board links to the notes they pointed to, and its cross-board links go
with it. A link that ends up within one board becomes a normal relation again.
A todo on today's plan follows its note to the other board.

Cross-board links are stored in their own file next to the boards,
`data/boards/cross-board.links.json`.

```sh
npm test         # Vitest: domain, parser, layout, storage, API, stores, reminders
npm run typecheck
```

## Keyboard

| Key | Where | Does |
| --- | --- | --- |
| `↵` | bar | add the chain (or pick the highlighted suggestion) |
| `↑` `↓` `Tab` | suggestions | move, pick |
| `Tab` | empty bar | go to the notes |
| `↵` / `⌫` | note | edit / delete (asks again when relations go too) |
| `/` `Esc` | anywhere | back to the bar |
| `Alt+L` | canvas | open questions and TODOs |
| `Alt+G` | canvas | sketch pad |
| `Alt+I` | canvas | pan to the board's inbox |
| `Alt+N` | canvas | quick note to the Inbox |
| `Alt+D` | anywhere | switch between Canvas and Day |
| `Esc` | Day view | dismiss the block-end reminder, then close the review |
| `/now` `/stop` `/next` `/done` `/today` `/wrap` | bar | the todo commands (see above) |

Drag to pan, scroll to zoom. Drag a note that has siblings (notes under the
same parent) to put it before or after one of them; with touch, hold it a
moment first. A blue line shows where it will go.

## Layout of the code

| Folder | What | Depends on |
| --- | --- | --- |
| `src/domain` | Board, notes, relation pairs, day plans; pure commands such as `applyChain` and `carryOver` | nothing |
| `src/parser` | Command-bar syntax, resolving it against a board, autocomplete | domain |
| `src/layout` | Cluster tree layout and edge geometry, as pure functions | nothing |
| `src/storage` | `BoardRepository` and `DayRepository`, and their HTTP implementations for the PoC | domain |
| `src/ui` | Vue components, the board store, camera and animation | all of the above |
| `server` | The local JSON-file API | nothing |

To swap storage (a database, a multi-user API), implement `BoardRepository` and
pass it in `src/main.ts` (likewise `DayRepository` for day plans). The board
and day JSON both have a `schemaVersion` and an `ownerId` (null for now);
`src/storage/serialize.ts` is where migrations go. A note's optional
`estimate` (minutes) came with board schema 3.
