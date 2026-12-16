# Magnetism

A Yard game about magnetic fields. Players deploy compasses, iron filings and
magnetic film to infer where an invisible magnet's poles are, then drag the poles
to their guess. Three modes: tutorial, open playground, and scored
find-the-magnet.

    make bundle   # build the OGD logger bundle (esbuild)
    make test     # logger smoke test: asserts the real wire format, no network
    make bytes    # byte budget: baseline vs enriched POST bodies
    make build    # produce dist/ for the Vault CDN
    make server   # play locally at http://localhost:8000

## Telemetry / data schema

Magnetism logs to OpenGameData through the `opengamedata-log-js` package
(`src/utils/ogdlog.entry.js`, bundled to `src/utils/ogdlog.bundle.js`). The
endpoint and schema version are inherited from the package — the game sets
neither.

Schema: **OGD 1.0**. `game_id` is **`MAGNET`** (not `MAGNETISM` — that is what
the game has always logged as and what the database expects), app version `2`,
log version `1`.

### Elements sent on every event

| Element | Source | Value |
| --- | --- | --- |
| `game_id` | package | `MAGNET` |
| `session_id` | package | 17-digit session identifier |
| `timestamp` | package | local time with UTC offset |
| `session_sequence_index` | package | 0-based counter within the session |
| `game_time` | package | seconds since the logger was constructed |
| `source_version` / `game_version` | package | `2` |
| `schema_version` | package | `1.0` |
| `log_version` | package | `1` |
| `platform` | package | `{ user_agent }` |
| `event_id` | game | standard catalog code, see below |
| `event_name` | game | unchanged from the pre-1.0 era |
| `event_data` | game | per-event fields, see below |
| `game_segment` | game | `{ level }` — see below |
| `game_state` | game | `{ md, nt }` — see below |

Not sent, left at the schema default: `player_id`, `instance_id`, `condition`,
`game_configuration`, `player_history`, `authoritative_timestamp`,
`private_metadata`.

### `game_state`

The context an action happened in, **in the instant before the event**. Two
scalars, short keys, because this object is serialised into every event:

| Key | Meaning |
| --- | --- |
| `md` | mode: `0` tutorial, `1` playground, `2` find-the-magnet (`-1` before a mode is chosen) |
| `nt` | tools deployed on the field so far (`numToolsUsed`) |

`nt` is the real state of a game whose pedagogy is "deploy apparatus to infer an
invisible field". `md` matters because the same `DRAG_TOOL` means something
different in the free playground than in a scored level.

`DRAG_TOOL` passes the pre-event count explicitly, since the game increments
`numToolsUsed` before the log call runs; the tool's own index is in
`event_data.toolNum`.

Deliberately **not** here: the compass count and pole-move count. `COMPLETE`
already reports `numCompasses` and `numTimesPolesMoved`, and `DRAG_POLE` reports
`numTimesMoved`, so adding them measured a further +3.48% to repeat `event_data`.

### `game_segment`

`{ "level": <int> }` — the attempt number in find-the-magnet mode, or the mode
value itself for the playground/tutorial exit events, which is what simplelog
logged as `level` for those. Preserved exactly.

### Events

Event ids are reserved codes from the OpenGameData event catalog
(`opengamedata/ogd-standards`), read from the package's generated `OGDEvents.js`.

| `event_name` | `event_id` | Catalog type | Fires when |
| --- | --- | --- | --- |
| `DRAG_TOOL` | 4101 | Player Action → Puzzle/Constructed Response → PlaceObjectValid | a compass / iron filings / film is dragged onto the field |
| `DRAG_POLE` | 4107 | Player Action → Puzzle/Constructed Response → ModifyObject | the player moves a magnet pole (refines their answer) |
| `COMPLETE` | 3101 | Segmentation → Exclusive Topological Segments → EndSegmentLevel | a find-the-magnet level is finished |
| `PLAYGROUND_EXIT` | 3001 | Segmentation → Global Gameplay Segments → EndGlobalSegment | the player leaves the open playground |
| `TUTORIAL_EXIT` | 2202 | Dialog → Prompting/Tutorialization → ExitTutorial | the player leaves the tutorial |

`event_data` fields, unchanged from the pre-1.0 era:

- `DRAG_TOOL` — `toolType`, `dragTime`, `location` (`{x,y}`), `toolNum`
- `DRAG_POLE` — `poleType`, `dragTime`, `location` (`{x,y}`), `numTimesMoved`,
  `distToPole`, `numToolsUsed`
- `COMPLETE` — `guessScore`, `guessScoreIfSwitched`, `numCompasses`,
  `ironFilingsUsed`, `magneticFilmUsed`, `levelTime`, `numLevels`,
  `numTimesPolesMoved`, `magnetLocation`
- `PLAYGROUND_EXIT` — `timeSpent`, `numThingsDragged`
- `TUTORIAL_EXIT` — `timeSpent`

### Data volume

`make bytes` captures real POST bodies from the built bundle and compares the
enriched build against the pre-enrichment baseline. For a representative session
of 44 events (1 `TUTORIAL_EXIT`, 22 `DRAG_TOOL`, 1 `PLAYGROUND_EXIT`,
16 `DRAG_POLE`, 4 `COMPLETE`):

| | total | mean bytes/event |
| --- | --- | --- |
| baseline (`event_id` + `game_segment` only) | 30,374 B | 690.3 |
| enriched (adds `game_state`) | 32,448 B | 737.5 |

**+2,074 B, +6.83%.** The budget is under 20%, so this is implemented. CI fails
the build if the figure reaches 20%.

Two further candidates (compass count, pole-move count) were measured at +3.48%
combined and **dropped** as duplicates of `event_data`. They are still reported
by `make bytes` as rejected candidates, so the cost stays reproducible.
