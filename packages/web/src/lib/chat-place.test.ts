import { beforeEach, describe, expect, it } from "vitest";
import { forgetPlaces, keepPlace, placeAmong, placeOf } from "./chat-place";

describe("the place in a chat", () => {
  beforeEach(forgetPlaces);

  it("is the first message on screen, with how far it is cut by the view's top", () => {
    const rows = [
      { id: "m1", top: -400, bottom: -120 },
      { id: "m2", top: -120, bottom: 60 },
      { id: "m3", top: 60, bottom: 300 },
    ];
    expect(placeAmong(rows)).toEqual({ messageId: "m2", offset: -120 });
    expect(placeAmong([{ id: "m1", top: -400, bottom: 0 }])).toBeUndefined();
    expect(placeAmong([])).toBeUndefined();
  });

  it("is kept per chat while the person reads above the end, and forgotten at the end", () => {
    keepPlace("c_1", { messageId: "m2", offset: -120 });
    expect(placeOf("c_1")).toEqual({ messageId: "m2", offset: -120 });
    expect(placeOf("c_2")).toBeUndefined();
    keepPlace("c_1", undefined);
    expect(placeOf("c_1")).toBeUndefined();
  });
});
