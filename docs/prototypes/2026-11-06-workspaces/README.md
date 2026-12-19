# Workspaces clickthrough, 2026-11-06

The whole app as a prototype: 49 boards that work like one app. Prototype only, nothing here is built. Organisation names
are made up. The owner looked through these on 2026-11-06 and said to build them.

- Every sidebar item opens its page. Queue, Overview, People and the other pages this work barely changes say "As the app
  today" at the top: they are there so the sidebar leads somewhere, and to show the workspace filter.
- The workspace picked at the top of the sidebar stays picked from page to page, and each page that names accounts shows
  only that workspace's.
- A board named for a state, such as `WorkflowFolderTaken` or `LinearRefused`, opens in that state. `index.html` lists them.

## Open it on this Mac

```sh
cd docs/prototypes/2026-11-06-workspaces
python3 -m http.server --bind 127.0.0.1 8937
```

Then open http://localhost:8937/.

## Put it back on a canvas

Create a Design canvas, then publish each `*.dc.html` and `canvas.json` under its `project/` folder. Leave out `support.js`,
`index.html` and this README. `support.js` stands in for the canvas's runtime on this Mac. The chosen workspace is kept in
the browser's local storage, so a canvas that blocks it keeps each board's choice to itself.
