// What "@piomio/shared" means to the web app's type checker (tsconfig "paths"): types only.
// The package root also re-exports Node-only modules, so browser code takes runtime values from
// "@piomio/shared/types" (its constants), "@piomio/shared/i18n", "@piomio/shared/avatar", "@piomio/shared/group", "@piomio/shared/thinking", "@piomio/shared/commands", "@piomio/shared/workflows", "@piomio/shared/workflow-templates", "@piomio/shared/reviews", "@piomio/shared/goals" and "@piomio/shared/favorites" and nothing else from the shared package.
export type * from "../../shared/src/types.ts";
export type * from "../../shared/src/i18n.ts";
export type * from "../../shared/src/avatar.ts";
export type * from "../../shared/src/group.ts";
export type * from "../../shared/src/thinking.ts";
export type * from "../../shared/src/commands.ts";
export type * from "../../shared/src/workflows.ts";
export type * from "../../shared/src/reviews.ts";
export type * from "../../shared/src/goals.ts";
export type * from "../../shared/src/favorites.ts";
