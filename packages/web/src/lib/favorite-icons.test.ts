import { describe, expect, it } from "vitest";
import { icons } from "lucide-react";
import { FAVORITE_ICONS, iconChoices } from "./favorite-icons";

const pascal = (name: string) =>
  name
    .split("-")
    .map((s) => s[0].toUpperCase() + s.slice(1))
    .join("");

describe("the icons offered for a favorite", () => {
  it("all exist in the icon set, none twice", () => {
    expect(FAVORITE_ICONS.filter((n) => !(pascal(n) in icons))).toEqual([]);
    expect(new Set(FAVORITE_ICONS).size).toBe(FAVORITE_ICONS.length);
  });

  it("are the whole set with nothing typed, the matching ones otherwise", () => {
    expect(iconChoices("")).toEqual([...FAVORITE_ICONS]);
    expect(iconChoices("chart")).toEqual(["chart-bar", "chart-line", "chart-pie", "chart"]);
    expect(iconChoices("star")).toEqual(["star"]);
  });

  it("take any other icon by its name, and an emoji as it is", () => {
    expect(iconChoices("Anchor")).toEqual(["anchor"]);
    expect(iconChoices(" 🍞 ")).toEqual(["🍞"]);
    expect(iconChoices("<b>")).toEqual([]);
  });
});
