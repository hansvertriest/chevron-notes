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

```sh
npm test         # Vitest: domain, parser, layout, storage, API, store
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
| `Alt+L` | anywhere | open questions and TODOs |
| `Alt+G` | anywhere | sketch pad |

Drag to pan, scroll to zoom.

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
