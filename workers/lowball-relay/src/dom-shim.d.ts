// The Worker build shares src/kit/types.ts with the web app, whose GamePlugin
// contract references DOM types. This tsconfig has no DOM lib (Workers runtime
// only), so declare the single ambient type the shared code needs. The relay
// never touches a real element — the declaration exists purely to typecheck.
declare type HTMLElement = unknown;