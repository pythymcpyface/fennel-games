import type { GamePlugin } from "../kit/types.ts";
import { lowballPlugin, lowballCountriesPlugin } from "../games/lowball/plugin.ts";

// The ordered list of games shown on the hub.
//
// DORMANCY (2026-12-16): all games except the Lowball family are temporarily
// disabled — only their registry entries are commented out below. The game
// source, tests, and content packs remain in the repo untouched. To re-enable
// a game, uncomment its import and its entry in GAMES, and (if it was added
// after the precache narrowing in vite.config.ts) add its pack to the
// workbox globPatterns there too.
//
// export const GAMES order below preserves the original hub ordering; the
// Lowball games keep their original trailing position.

export const GAMES: GamePlugin[] = [
  // --- dormant: uncomment to re-enable ---
  // ladderlessPlugin,
  // overlapPlugin,
  // severPlugin,
  // oddSensePlugin,
  // rhymeChainPlugin,
  // hiddenMiddlePlugin,
  // tradeoffPlugin,
  // affixLoomPlugin,
  // wordMorphPlugin,
  // degreesPlugin,
  // vowelGhostPlugin,
  // numeronymPlugin,
  // kerningPlugin,
  // acronymAttackPlugin,
  // borrowedPlugin,
  // loanLedgerPlugin,
  // stressTestPlugin,
  // palindialPlugin,
  // antonymBridgePlugin,
  // compoundSplitPlugin,
  // homophoneHeistPlugin,
  // emojiEtymonPlugin,
  // editClustersPlugin,
  // oddOneGradientPlugin,
  // twinTrailsPlugin,
  // tierListPlugin,
  // webHubPlugin,
  // editLadderTrailsPlugin,
  // semanticGradientPlugin,
  // semanticConstellationPlugin,
  // mirrorlePlugin,
  // parallaxPlugin,
  // seamPlugin,
  // isthmusPlugin,
  // driftwordPlugin,
  // isobarPlugin,
  // tollgatePlugin,
  // ghostGroupPlugin,
  // forkPlugin,
  // rationPlugin,
  // overdraftPlugin,
  // cluebackPlugin,
  // faultLinesPlugin,
  // undertowPlugin,
  // foglinePlugin,
  // tarePlugin,
  // marginaliaPlugin,
  // cipherDiaryPlugin,
  // decayPlugin,
  // cascadeTypePlugin,
  // --- active ---
  lowballPlugin,
  lowballCountriesPlugin,
];
