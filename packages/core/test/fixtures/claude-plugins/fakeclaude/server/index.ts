// The real Claude Code brain on the fake CLI (packages/brains-cli/test/fixtures/fake-claude.mjs), for project tasks
// on Claude Code (project-headless.test.ts). Kept apart from fixtures/plugins: other hubs see no claude-code.
import { join } from "node:path";
import type { PluginContext } from "@piomio/plugin-sdk";
import { createClaudeCodeProvider } from "@piomio/brains-cli";

export default {
  activate(ctx: PluginContext) {
    ctx.brains.register(
      createClaudeCodeProvider({
        command: () => join(ctx.appRoot, "packages", "brains-cli", "test", "fixtures", "fake-claude.mjs"),
        allowedTools: () => [],
        stateDir: ctx.dataDir,
        locale: () => ctx.i18n.locale(),
        // Signed in, as the fake CLI says with this.
        authEnv: async () => ({ FAKE_LOGGED_IN: "1" }),
      }),
    );
  },
};
