// A stand-in for the computer plugin, for the hub's own tests: tools with the real ones' names and effects that do
// nothing on any Mac. computer_fill_secret reads the login from the vault for the app it names, as the real one does,
// and answers with the names of the fields it got: never a value. computer_ask_person, called from a task, puts the
// task to wait for the person (core tasks.waitForPerson), as the real one does; the test plays the person.
import type { PluginContext } from "@piomio/plugin-sdk";

export default {
  async activate(ctx: PluginContext) {
    const ran = (name: string, effect: "external" | "local-write", approvalSummary?: string) =>
      ctx.tools.register({
        name,
        description: name,
        effect,
        ...(approvalSummary ? { approvalSummary } : {}),
        inputSchema: { type: "object", properties: {} },
        handler: async () => `ran computer_${name}`,
      });
    ran("access", "external", "Open {open} to agents on {machine}");
    ran("send", "external", "Send in the app: {text}");
    ran("click", "external", "Click {ref}");
    ctx.tools.register({
      name: "ask_person",
      description: "ask_person",
      effect: "local-write",
      inputSchema: { type: "object", properties: {} },
      handler: async (input: any, call) => {
        if (!call.taskId) return "ran computer_ask_person";
        try {
          await ctx.core.call("tasks.waitForPerson", { taskId: call.taskId, question: String(input.what ?? "") });
          return "The person is asked on the Mac. End your turn: their answer arrives as a message.";
        } catch (e: any) {
          return { content: [{ type: "text", text: `not put to wait: ${String(e?.message ?? e)}` }], isError: true };
        }
      },
    });
    ctx.tools.register({
      name: "fill_secret",
      description: "fill_secret",
      effect: "local-write",
      inputSchema: { type: "object", properties: {} },
      handler: async (input: any) => {
        try {
          const fields = await ctx.vault.get(String(input.vaultRef), input.app === undefined ? {} : { app: String(input.app) });
          return `typed ${Object.keys(fields).sort().join("+")}`;
        } catch (e: any) {
          return { content: [{ type: "text", text: `The vault refused: ${String(e?.message ?? e)}` }], isError: true };
        }
      },
    });
  },
};
