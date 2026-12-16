// OGD 1.0 enrichment measurement for Magnetism.
//
//   node test/ogdlog.bytes.js            (run `make bundle` first)
//
// Measures MEAN BYTES PER EVENT ON THE WIRE, baseline vs enriched, by driving a
// representative Magnetism session through the REAL built bundle
// (src/utils/ogdlog.bundle.js) with a fake XMLHttpRequest and summing the
// actual POST bodies the logger produces. Nothing here is estimated: every
// number printed is the byte length of request bodies log.php would receive.
//
// Percentage = (enriched - baseline) / baseline * 100.
//
// The per-field table is a DIFFERENTIAL CAPTURE: each field is measured by
// re-running the whole session with that field removed and diffing the totals.
// That is why it accounts for base64 expansion (4/3) and the urlencoding of the
// `data=` payload, which hand-counting the raw JSON would miss.
//
// Wire shape of opengamedata-log-js 3.0.0-rc1, verified by reading
// node_modules/opengamedata-log-js/src/{OGDLogger,LogUtils}.js:
//   * game_state and game_segment are serialised INTO EACH EVENT, then the
//     whole batch is JSON'd, base64'd and urlencoded into the `data=` field.
//   * log_version, game_version, source_version, session_id, platform,
//     player_history, game_configuration, condition, player_id and instance_id
//     are session form fields written ONCE PER POST.
//   * At human pace each logEvent() flushes on its own 0ms timer, so real play
//     is ~1 event per POST and the "once per POST" fields are paid on
//     effectively every event. This harness reproduces that pacing rather than
//     logging synchronously, which would batch everything and understate the
//     per-POST cost.
//
// BASELINE NOTE: the OGD1.0 migration (PR #5) already added event_id and
// game_segment, and the package always sends platform. Those are in the
// baseline. This round measures only what is added on top.
//
// App id is MAGNET (not MAGNETISM) and app version is 2, preserved from the
// simplelog era.
const fs = require("fs");
const vm = require("vm");
const path = require("path");

// ---------------------------------------------------------------------------
// Representative session (also recorded on the Planka card).
//
// Derived from Magnetism's actual logging call sites, not guessed:
//   * The game has three modes (GAME_TUT, GAME_PLAYGROUND, GAME_FIND - lines
//     30-32, selected at 206-208). Only GAME_FIND increments `attempt` (213).
//   * log_drag_tool fires each time a compass / iron filings / film is dragged
//     onto the field - the dominant exploratory action.
//   * log_drag_pole fires each time the player moves a magnet pole, i.e. each
//     refinement of their answer.
//   * log_level_complete fires once per solved find-the-magnet level (333).
//   * log_tutorial_exit and log_playground_exit fire once each on leaving
//     those open-ended modes.
// A session that does the tutorial, explores the playground, then solves four
// find-the-magnet levels:
const SESSION = [
    { evt: "TUTORIAL_EXIT", n: 1 },
    { evt: "DRAG_TOOL", n: 22 },
    { evt: "PLAYGROUND_EXIT", n: 1 },
    { evt: "DRAG_POLE", n: 16 },
    { evt: "COMPLETE", n: 4 },
];
const TOTAL_EVENTS = SESSION.reduce((a, s) => a + s.n, 0); // 44

const TOOLS = ["COMPASS", "IRON_FILINGS", "MAGNETIC_FILM"];

// Realistic payloads, field-for-field what the real call sites pass.
const PAYLOADS = {
    DRAG_TOOL: (i) => ({
        toolType: TOOLS[i % TOOLS.length], dragTime: 0.92 + (i % 5) * 0.3,
        location: { x: 210 + (i % 17) * 11, y: 160 + (i % 13) * 9 }, toolNum: i + 1,
    }),
    DRAG_POLE: (i) => ({
        poleType: i % 2 === 0 ? "NORTH" : "SOUTH", dragTime: 1.3 + (i % 4) * 0.25,
        location: { x: 245 + (i % 11) * 7, y: 185 + (i % 9) * 6 },
        numTimesMoved: i + 1, distToPole: 42.7 - (i % 8) * 3.1, numToolsUsed: 3 + (i % 5),
    }),
    COMPLETE: (i) => ({
        guessScore: 0.72 + i * 0.05,
        guessScoreIfSwitched: { northPoleToSouthGuess: 0.31, southPoleToNorthGuess: 0.28 },
        numCompasses: 2 + i, ironFilingsUsed: true, magneticFilmUsed: i % 2 === 0,
        levelTime: 61.4 + i * 14, numLevels: i + 1, numTimesPolesMoved: 4 + i * 2,
        magnetLocation: { xNorth: 240, yNorth: 180, xSouth: 290, ySouth: 210 },
    }),
    PLAYGROUND_EXIT: () => ({ timeSpent: 128.5, numThingsDragged: 22 }),
    TUTORIAL_EXIT: () => ({ timeSpent: 46.2 }),
};

// ---------------------------------------------------------------------------
// Enrichment fields, each independently switchable so each one's real cost can
// be captured by difference.
const FIELDS = {
    // --- game_state: which mode the player is in, and how much apparatus they
    // have deployed. Magnetism's whole pedagogy is "use tools to infer an
    // invisible field", so tools-deployed is the state that makes any action
    // interpretable. Mode matters because the same DRAG_TOOL means something
    // different in free playground than in a scored find-the-magnet level.
    md: { scope: "state", why: "mode: 0=tutorial 1=playground 2=find-the-magnet" },
    nt: { scope: "state", why: "tools deployed on the field so far (numToolsUsed)" },
    // --- candidates measured and reported, see the card for the verdict
    nc: { scope: "state", why: "compasses placed so far (numCompasses)" },
    np: { scope: "state", why: "pole moves made so far this level (numPoleDrags)" },
};

function runSession(enabled) {
    const on = (k) => enabled.has(k);
    const sent = [];

    class FakeXHR {
        constructor() { this.readyState = 0; this.status = 0; this.responseText = ""; }
        open(method, url) { this.method = method; this.url = url; }
        setRequestHeader(k, v) { this.headers = Object.assign(this.headers || {}, { [k]: v }); }
        send(body) {
            sent.push(body);
            // OGDLogger assigns onreadystatechange AFTER send(), so the response
            // must land on a later turn or the queue never drains.
            setTimeout(() => {
                this.readyState = 4; this.status = 200; this.responseText = "ok";
                if (this.onreadystatechange) this.onreadystatechange();
            }, 0);
        }
    }
    FakeXHR.DONE = 4;

    const sandbox = {
        console, setTimeout, clearTimeout,
        XMLHttpRequest: FakeXHR,
        TextEncoder,
        btoa: (s) => Buffer.from(s, "binary").toString("base64"),
        performance: { now: () => 1234.5 },
        // a real desktop Chrome UA: platform.user_agent rides every POST
        navigator: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36" },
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

    const { makeOGDLogger, MagnetismEvents } = sandbox;
    const logger = makeOGDLogger("MAGNET", "2", "1");

    // Simulated game variables the enriched game_state reads from.
    let mode = 0, attempt = 1, tools = 0, compasses = 0, poleDrags = 0;
    const tick = () => new Promise((r) => setTimeout(r, 2));

    const logOne = (name, i) => {
        if (name === "TUTORIAL_EXIT") mode = 0;
        // pre-event snapshot: numToolsUsed is incremented before log_drag_tool
        // runs, so the state BEFORE the event had one fewer tool.
        if (name === "DRAG_TOOL") { mode = 1; tools = i; compasses = (i / 3) | 0; }
        if (name === "PLAYGROUND_EXIT") mode = 1;
        if (name === "DRAG_POLE") { mode = 2; poleDrags = i; }
        if (name === "COMPLETE") { mode = 2; attempt = i + 1; }

        // The playground/tutorial events log level:game_mode, the find levels
        // log level:attempt - exactly as the baseline migration established.
        const segLevel = (name === "PLAYGROUND_EXIT" || name === "TUTORIAL_EXIT") ? mode : attempt;
        logger.setGameSegment({ level: segLevel });

        const gs = {};
        if (on("md")) gs.md = mode;
        if (on("nt")) gs.nt = tools;
        if (on("nc")) gs.nc = compasses;
        if (on("np")) gs.np = poleDrags;
        // an empty object is truthy and WOULD be serialised, so only set a real one
        if (Object.keys(gs).length > 0) logger.setGameState(gs);

        const e = MagnetismEvents[name];
        logger.logEvent(e.id, e.name, PAYLOADS[name](i));
    };

    return (async () => {
        for (const step of SESSION) {
            for (let i = 0; i < step.n; i++) {
                logOne(step.evt, i);
                await tick(); // human pacing: one flush per event
            }
        }
        logger.flush();
        await tick(); await tick();
        return {
            posts: sent.length,
            bytes: sent.reduce((a, b) => a + Buffer.byteLength(b, "utf8"), 0),
            sample: sent[sent.length - 1],
        };
    })();
}

(async () => {
    const ALL = Object.keys(FIELDS);

    console.log("Magnetism (MAGNET, app version 2) - OGD 1.0 enrichment, bytes on the wire");
    console.log("CAPTURED from the real built bundle via a fake XMLHttpRequest.\n");
    console.log("representative session: " + SESSION.map(s => s.n + " " + s.evt).join(", ")
        + "   (" + TOTAL_EVENTS + " events)\n");

    const base = await runSession(new Set());
    const full = await runSession(new Set(ALL));

    // Differential capture: drop one field, re-run the whole session, diff.
    const costs = [];
    for (const k of ALL) {
        const without = await runSession(new Set(ALL.filter((x) => x !== k)));
        costs.push({ k, bytes: full.bytes - without.bytes, ...FIELDS[k] });
    }

    const report = (label, r) => {
        const d = r.bytes - base.bytes;
        const pct = (d / base.bytes) * 100;
        console.log("  " + label.padEnd(28)
            + String(r.bytes).padStart(6) + " B  "
            + (r.bytes / TOTAL_EVENTS).toFixed(1).padStart(7) + " B/event  "
            + (d === 0 ? "     -" : ("+" + d).padStart(6)) + "  "
            + (d === 0 ? "       -" : ((pct >= 0 ? "+" : "") + pct.toFixed(2) + " %").padStart(8)));
        return pct;
    };

    console.log("                                total   mean/event    delta        pct");
    report("baseline (OGD1.0 head)", base);
    const fullPct = report("enriched (all 4 candidates)", full);

    console.log("\nper-field contribution (differential capture - field removed, session re-run):");
    for (const c of costs.sort((a, b) => b.bytes - a.bytes)) {
        console.log("  " + (c.k + " (" + c.scope + ")").padEnd(18)
            + String(c.bytes).padStart(5) + " B  "
            + ((c.bytes / base.bytes) * 100).toFixed(2).padStart(5) + " %   " + c.why);
    }

    // Whichever game_state fields survive still pay for the shared wrapper (the
    // "game_state":"{...}" key, braces, and the escaping of JSON-inside-JSON),
    // so the marginal costs above do not sum to the total.
    const marginalSum = costs.reduce((a, c) => a + c.bytes, 0);
    const wrapper = (full.bytes - base.bytes) - marginalSum;
    console.log("  " + "game_state wrapper".padEnd(18)
        + String(wrapper).padStart(5) + " B  "
        + ((wrapper / base.bytes) * 100).toFixed(2).padStart(5)
        + " %   shared cost of the key+braces+JSON-in-JSON escaping, paid once per event");
    console.log("  " + "".padEnd(18) + String(marginalSum + wrapper).padStart(5) + " B  "
        + (((marginalSum + wrapper) / base.bytes) * 100).toFixed(2).padStart(5) + " %   = total delta");

    // The SHIPPED plan: mode + tools deployed. nc/np are already carried by the
    // events that report them (COMPLETE.numCompasses / numTimesPolesMoved and
    // DRAG_POLE.numTimesMoved), so they would duplicate event_data.
    const SHIPPED = ["md", "nt"];
    const ship = await runSession(new Set(SHIPPED));
    console.log("");
    const shipPct = report("enriched (SHIPPED: md+nt)", ship);

    console.log("\n20% GATE  (threshold: <20%)");
    console.log("  rev 1  all 4 candidates       : +"
        + fullPct.toFixed(2) + " %  -> " + (fullPct < 20 ? "PASS" : "FAIL"));
    console.log("  rev 2  mode + tools [SHIPPED] : +"
        + shipPct.toFixed(2) + " %  -> " + (shipPct < 20 ? "PASS" : "FAIL"));

    console.log("\nlast enriched POST body (truncated):\n  " + ship.sample.slice(0, 200) + " ...");

    fs.writeFileSync(path.join(__dirname, "bytes.json"), JSON.stringify({
        game: "MAGNET",
        measured: "captured POST bodies from the real built bundle",
        session: SESSION, events: TOTAL_EVENTS,
        baseline: { bytes: base.bytes, posts: base.posts, bytes_per_event: +(base.bytes / TOTAL_EVENTS).toFixed(2) },
        enriched_rev1_all_candidates: { bytes: full.bytes, posts: full.posts, bytes_per_event: +(full.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +fullPct.toFixed(2), shipped: false },
        enriched_rev2_shipped: { bytes: ship.bytes, posts: ship.posts, bytes_per_event: +(ship.bytes / TOTAL_EVENTS).toFixed(2), delta_pct: +shipPct.toFixed(2), shipped: true, fields: SHIPPED },
        per_field: costs.map((c) => ({ field: c.k, scope: c.scope, bytes: c.bytes, pct: +((c.bytes / base.bytes) * 100).toFixed(2) })),
        passes_20pct_gate: shipPct < 20,
    }, null, 2) + "\n");
    console.log("\nwrote test/bytes.json");

    process.exit(shipPct < 20 ? 0 : 1);
})();
