![Demo usage](./assets/APLREFDemo.png)

# apl-ref-mzir

Personal enhanced fork of [applearon/apl-ref](https://github.com/applearon/apl-ref) — an osu!lazer referee client.

> Development takes place on the `mzir-enhance` branch while `main` stays aligned with upstream. The Electron package name remains `apl_ref` so existing local OAuth credentials (`config.json` / `token.json`) continue to work without re-setup.

## Download

- [Latest Release](https://github.com/MizuIro-H/apl-ref-mzir/releases/latest) (Windows & Linux)

## Highlights (Fork Additions & Fixes)

- **Refresh**: Use the persistent top-bar Refresh button on Home or in a room to reconnect the referee service, check chat and sync all open rooms, including detached windows. Hold Shift on Home to clear the shared profile cache and reload all open rosters. Hold Shift in a room to reload just its players and referees. Existing names remain visible during reload.
- **Player profiles**: Rooms and detached windows share an in-memory cache of up to 512 IDs, usernames and avatar URLs. Entries expire after 30 minutes for new requests. Roster lookups are batched, and each room tracks its own teams, status and mods.
- **Multi-Window Tabs & Unread Alerts**: Pop room tabs out into standalone windows via button or drag, dock them back with `↙ Dock` (or by closing the detached window), with tiered unread indicators and a global mute toggle.
- **Scores & Local Lazer PP**: Calculates per-play Lazer PP locally via an updated `rosu-pp` WASM build (2026 Q2 rework for osu!standard/catch/mania, including unranked maps, custom speed rates, Difficulty Adjust, and full-map failed plays), marks locally calculated PP with `~`, displays red/blue team total PP, mirrors team columns cleanly across the center axis, formats PP to up to 3 decimals / 6 significant digits, and lets referees click individual or team scores and PP to copy plain numbers. The Copy menu offers tab-separated red and blue totals or full results. Check any roster or play-order warnings before recording results.
- **Room Overview & Native Countdowns**: Choose `Match Type` (`Head-To-Head` / `Team Versus`) directly when creating a room, view room summary pills (ready count excludes spectators and referees), slot numbers with semantic status badges, and live remaining time for native server `timer` (with optional reason text and tournament Red/Blue Ban, Pick, Timeout, and Ready Phase quick presets) alongside `match_start` and `server_shutting_down` countdowns.
- **Referee & Mod Tools**: Referee list modal with removal & `!mp listrefs`, editable quick Mod Presets (defaults to `NM`, `HD`, `HR`, `DT`, `FM` with one-click reset and JSON import/export for sharing tournament pools), custom mod settings parsing in playlist modals, and a cleaner Mod Settings panel.
- **Chat Improvements**: Team/referee sender coloring, toolbar toggles (`AutoScroll`, `Time`, `Local`/`UTC`, `Save Log`), optimistic send clearing to prevent duplicate sends on slow networks, and osu!-style `↑` / `↓` sent-message history navigation with draft restoration.
- **Reliability & Layout**: Silent `refresh_token` OAuth renewal on startup, non-blocking score rendering while local Lazer PP calculates in the background, periodic chat WebSocket heartbeat recovery, viewport-adaptive three-column layout, room-scoped event logs with sticky header and Expand/Collapse, and non-intrusive startup update checks against this fork's GitHub Releases.

## Setup

See [SETUP.md](SETUP.md).

## Running

```bash
npm i
npm run gensources
npm run css
npm start
```

## Testing & Linting

```bash
npm test
npm run lint
```

## Compile

```bash
npm run gensources # downloads mods.json
npm run css
npm run make -- --platform=win32
```

You can change or omit `-- --platform=win32` depending on your target platform. By default, Electron Forge packages a bundled zip archive.

For live CSS editing during development:

```bash
npx @tailwindcss/cli -i ./src/renderer/css/tailwind-input.css -o ./src/renderer/css/tailwind.css --watch
```

## License

Based on [applearon/apl-ref](https://github.com/applearon/apl-ref), licensed under the MIT license (see the [LICENSE](LICENSE) file). Some SFX are taken from [osu-resources](https://github.com/ppy/osu-resources), licensed under a Creative Commons license.
