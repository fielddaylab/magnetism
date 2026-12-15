// Runtime smoke test for the OGD 1.0 logger port.
//
//   node test/ogdlog.smoke.js        (run `make bundle` first)
//
// Loads the real built bundle (src/utils/ogdlog.bundle.js) with a minimal
// browser stub, logs Magnetism's 5 real events exactly as
// src/scenes/gameplayScene.js does, and asserts the request the logger would
// send. No network call is made: XMLHttpRequest.send is intercepted, so this
// does not depend on the logging server being reachable.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

// The game sets NO transport overrides (David's ruling 2026-12-15: games
// inherit the module default, the package is updated later), so the expected
// endpoint and schema are read out of the INSTALLED package rather than
// hard-coded here. This keeps the test correct across package versions: when
// opengamedata-log-js repoints its default, this test follows it.
const PKG_LOGCONSTS = path.join(__dirname, "..", "node_modules",
    "opengamedata-log-js", "src", "LogConsts.js");
function moduleDefaults() {
    const src = fs.readFileSync(PKG_LOGCONSTS, "utf8");
    const endpoint = /OGDLogEndpoint\s*=\s*"([^"]+)"/.exec(src);
    const schemaKey = /SchemaVersion:\s*OGDSchemaVersion\.(\w+)/.exec(src);
    const schemaVal = schemaKey &&
        new RegExp(schemaKey[1] + ':\\s*"([^"]+)"').exec(src);
    if (!endpoint || !schemaVal) {
        console.error("could not read the module defaults out of " + PKG_LOGCONSTS);
        process.exit(1);
    }
    return { endpoint: endpoint[1], schema: schemaVal[1] };
}
const DEFAULTS = moduleDefaults();
const EXPECTED_ENDPOINT = DEFAULTS.endpoint;
const EXPECTED_SCHEMA = DEFAULTS.schema;

const sent = [];

class FakeXHR {
    constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
    send(body) { sent.push({ method: this.method, url: this.url, headers: this.headers, body }); }
}
FakeXHR.DONE = 4;

const sandbox = {
    console, setTimeout, clearTimeout,
    XMLHttpRequest: FakeXHR,
    TextEncoder,
    btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    performance: { now: () => 1234.5 },
    navigator: { userAgent: "node-smoke-test" },
    Date, Math, JSON, encodeURIComponent,
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

const bundle = path.join(__dirname, "..", "src", "utils", "ogdlog.bundle.js");
if (!fs.existsSync(bundle)) {
    console.error("missing " + bundle + " -- run `make bundle` first");
    process.exit(1);
}
vm.runInContext(fs.readFileSync(bundle, "utf8"), sandbox);

const { OGDLogger, OGDEvents, MagnetismEvents, makeOGDLogger } = sandbox;

let failures = 0;
function check(cond, label) {
    if (cond) { console.log("  ok   " + label); }
    else { console.log("  FAIL " + label); failures++; }
}

check(!!OGDLogger, "bundle exposes window.OGDLogger");
check(!!OGDEvents, "bundle exposes window.OGDEvents");
check(!!MagnetismEvents, "bundle exposes window.MagnetismEvents");
check(typeof makeOGDLogger === "function", "bundle exposes window.makeOGDLogger");
check(Object.values(MagnetismEvents).every(e => typeof e.id === "number"),
    "every mapped event has a real numeric OGDEvents code (no undefined paths)");

// exactly how src/scenes/gameplayScene.js constructs it
const logger = makeOGDLogger("MAGNET", "2", "1");

// --- transport settings: inherited, never set by the game ------------------
check(logger.getSchemaVersion() === EXPECTED_SCHEMA,
    "schema version is the module default \"" + EXPECTED_SCHEMA +
    "\" (the game calls no setSchemaVersion())");

logger.setGameSegment({ level: 1 });
logger.logEvent(MagnetismEvents.DRAG_TOOL.id, MagnetismEvents.DRAG_TOOL.name,
    { toolType: "COMPASS", dragTime: 1.2, location: { x: 100, y: 200 }, toolNum: 1 });
logger.logEvent(MagnetismEvents.DRAG_POLE.id, MagnetismEvents.DRAG_POLE.name,
    { poleType: "NORTH", dragTime: 0.8, location: { x: 140, y: 210 },
      numTimesMoved: 1, distToPole: 35.2, numToolsUsed: 1 });
logger.logEvent(MagnetismEvents.COMPLETE.id, MagnetismEvents.COMPLETE.name,
    { guessScore: { northDist: 12, southDist: 18 },
      guessScoreIfSwitched: { northPoleToSouthGuess: 90, southPoleToNorthGuess: 88 },
      numCompasses: 2, ironFilingsUsed: true, magneticFilmUsed: false,
      levelTime: 61.4, numLevels: 1, numTimesPolesMoved: 3,
      magnetLocation: { xNorth: 1, yNorth: 2, xSouth: 3, ySouth: 4 } });
logger.logEvent(MagnetismEvents.PLAYGROUND_EXIT.id, MagnetismEvents.PLAYGROUND_EXIT.name,
    { timeSpent: 120.0, numThingsDragged: 7 });
logger.logEvent(MagnetismEvents.TUTORIAL_EXIT.id, MagnetismEvents.TUTORIAL_EXIT.name,
    { timeSpent: 33.0 });
logger.flush();

check(sent.length === 1, "logger produced exactly one batched request");
const req = sent[0];
const params = new URLSearchParams(req.body);
const events = JSON.parse(Buffer.from(params.get("data"), "base64").toString("utf8"));
const url = new URL(req.url);

check(req.method === "POST", "POSTs");
check(url.origin + url.pathname === EXPECTED_ENDPOINT,
    "endpoint is the module default " + EXPECTED_ENDPOINT +
    " (the game calls no setEndpoint())");
check(url.searchParams.get("game_id") === "MAGNET", "game_id=MAGNET");
check(params.get("log_version") === "1", "log_version sent as a session form field");
check(params.get("game_version") === "2", "game_version preserves the slog app version (2)");
check(params.get("session_id") && params.get("session_id").length === 17, "17-digit session_id");
check(events.length === 5, "all 5 events in the batch");
check(JSON.stringify(events.map(e => e.event_name)) ===
      JSON.stringify(["DRAG_TOOL", "DRAG_POLE", "COMPLETE", "PLAYGROUND_EXIT", "TUTORIAL_EXIT"]),
      "event names unchanged from the simplelog era");
check(events.every(e => typeof e.event_id === "number"), "every event carries a numeric event_id");
check(events.every(e => "event_data" in e), "every event carries event_data (log.php rejects v1.0 events without it)");
check(events.every(e => "game_segment" in e), "game_segment carries the level");
check(events.every(e => "session_sequence_index" in e), "session_sequence_index present");

check(url.searchParams.get("game_id") === "MAGNET" && url.searchParams.get("game_id") !== "MAGNETISM",
    "app id is MAGNET (not MAGNETISM) -- what the game has always logged as");

// The wire schema_version must equal the module default too, since the game
// configures nothing. (Historical note: LogUtils.BuildOGDUrl() writes the
// constant OGDSchemaVersion.V1_0 rather than the configured value; with the
// game setting no override, configured and wire values agree either way.)
const onWire = url.searchParams.get("schema_version");
check(onWire === EXPECTED_SCHEMA,
    "schema_version=" + EXPECTED_SCHEMA + " on the query string (module default)");

console.log("\nendpoint in use (module default, not overridden): " + url.origin + url.pathname);
console.log("schema configured: " + logger.getSchemaVersion() + " / on the wire: " + onWire);

console.log(failures === 0 ? "\nPASS" : "\n" + failures + " FAILURE(S)");
process.exit(failures === 0 ? 0 : 1);
