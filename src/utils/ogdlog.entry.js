// Entry point bundled to src/utils/ogdlog.bundle.js by `npm run build:log` (esbuild).
//
// Magnetism loads its scripts as plain <script> tags, so the ES module package
// opengamedata-log-js cannot be imported by the game directly. This entry
// bundles it to an IIFE and publishes the pieces the game uses onto window,
// replacing the hand-rolled src/utils/simplelog.js.
// The endpoint and schema version are the module's shipped defaults -- do not
// call setEndpoint() or setSchemaVersion() here. Per David's ruling of
// 2026-12-15 the game inherits whatever opengamedata-log-js publishes; the
// package itself will be updated later.
import { OGDLogger, OGDEvents } from "opengamedata-log-js";

window.OGDLogger = OGDLogger;
window.OGDEvents = OGDEvents;

/**
 * Constructs the game's logger. Transport settings are left at the module's
 * shipped defaults on purpose (see the note at the top of this file).
 * @param {string} appId
 * @param {string} appVersion
 * @param {string} logVersion
 */
window.makeOGDLogger = function (appId, appVersion, logVersion) {
    return new OGDLogger(appId, appVersion, logVersion);
};

// Event codes from the OpenGameData event standard that Magnetism's five
// existing events map onto. Names are unchanged from the simplelog era so the
// game's event semantics are identical; only the transport changed.
//
// NOTE: the app id is "MAGNET", not "MAGNETISM" -- that is what the game has
// always logged as and what the database expects. App version is 2.
window.MagnetismEvents = Object.freeze({
    // "DRAG_TOOL" - the player drags a compass / iron filings / film onto the field
    DRAG_TOOL: {
        id: OGDEvents.PlayerAction.PuzzleConstructedResponse.PlaceObjectValid,
        name: "DRAG_TOOL"
    },
    // "DRAG_POLE" - the player moves one of the magnet's poles (their answer)
    DRAG_POLE: {
        id: OGDEvents.PlayerAction.PuzzleConstructedResponse.ModifyObject,
        name: "DRAG_POLE"
    },
    // "COMPLETE" - a find-the-magnet level is finished
    COMPLETE: {
        id: OGDEvents.Segmentation.ExclusiveTopologicalSegments.EndSegmentLevel,
        name: "COMPLETE"
    },
    // "PLAYGROUND_EXIT" - the player leaves the open-ended playground mode
    PLAYGROUND_EXIT: {
        id: OGDEvents.Segmentation.GlobalGameplaySegments.EndGlobalSegment,
        name: "PLAYGROUND_EXIT"
    },
    // "TUTORIAL_EXIT" - the player leaves the tutorial
    TUTORIAL_EXIT: {
        id: OGDEvents.NarrativeCommunication.Tutorialization.ExitTutorial,
        name: "TUTORIAL_EXIT"
    }
});
