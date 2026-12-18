# Screens with their own sidebar, 2026-11-11

The owner, 2026-11-11: Settings and other screens are "way too long and very, very difficult to work with"; rework them
with a secondary sidebar specific to each screen, prototype first, and audit every screen. Asked the same day: group
Messages into threads, filter Messages by account and channel within the workspace, explain why People shows so few
and let it be filtered, and expose the theme and density controls.

Prototype only, nothing here is built. Names are made up. `index.html` is the audit of every screen and links each
board.

- `Settings`, `Account`, `Workspace`, `Workflow`, `Doctor`: a rail of the screen's parts, one shown at a time.
- `Messages`, `People`: a filter rail (channel, account) inside the chosen workspace.
- Every board has "See it in a narrow window", where the rail folds into one Section button.
- Settings → Appearance changes every board (theme, light or dark, typeface, density), through the browser's local
  storage.

## Open it on this Mac

```sh
cd docs/prototypes/2026-11-11-sub-navigation
python3 -m http.server --bind 127.0.0.1 8937
```

Then open http://localhost:8937/.

The boards are built from parts (a board's markup and logic inside one shared app frame) by a script kept outside the
repository; edit the built files directly if the script is gone. `support.js` stands in for the Design canvas's runtime.
