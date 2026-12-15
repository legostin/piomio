// What the person reads of a review's verdict (projects/workflow.ts verdictSummary): the reviewer's words for them,
// never the coder's notes full of commit hashes.
import { describe, expect, it } from "vitest";
import { verdictSummary } from "../src/projects/workflow.ts";

describe("a verdict's line for the person", () => {
  it("takes the reviewer's gist over the notes", () => {
    expect(verdictSummary("changes", "22f94852f1 after f6f9fb4 only touches docs/ANALYTICS.md", "The metrics setup is only described, not done in the code")).toBe(
      "Changes asked: The metrics setup is only described, not done in the code",
    );
  });

  it("leaves out notes with commit hashes, and keeps plain ones", () => {
    expect(verdictSummary("changes", "22f94852f1 after f6f9fb4 only touches docs/ANALYTICS.md")).toBe("Changes asked in the code");
    expect(verdictSummary("fail", "Commit abc1234 breaks the build")).toBe("The reviewer did not pass it");
    expect(verdictSummary("changes", "Rename the button to Save")).toBe("Changes asked: Rename the button to Save");
    // Numbers alone (a year, a port) are no hash.
    expect(verdictSummary("changes", "Port 8080 is taken since 2026")).toBe("Changes asked: Port 8080 is taken since 2026");
    expect(verdictSummary("pass", "")).toBe("Approved");
    expect(verdictSummary("pass", "Checked 3f9a2c1d", "Looks good")).toBe("Looks good");
  });
});
