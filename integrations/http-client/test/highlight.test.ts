// The page's highlighting: JSON coloured as far as it reads, {{variables}} and vault references marked, and never a
// character of the body turned into markup.
import { describe, expect, it } from "vitest";
import { highlightJson, highlightPlain, isJson } from "../ui/src/highlight.ts";

/** The text a highlighted body shows: tags gone, entities read back. */
const shown = (html: string): string => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const spans = (html: string, kind: string): string[] => [...html.matchAll(new RegExp(`<span class="hc-j-${kind}">((?:(?!</span>).)*)`, "g"))].map((m) => shown(m[1]));

describe("JSON highlighting", () => {
  it("tells keys from string values, and marks numbers, literals and punctuation", () => {
    const text = '{\n  "name": "Lamp",\n  "price": -1.5e3,\n  "tags": ["a", "b"],\n  "on": true, "off": false, "none": null\n}';
    const html = highlightJson(text);
    expect(shown(html)).toBe(text);
    expect(spans(html, "key")).toEqual(['"name"', '"price"', '"tags"', '"on"', '"off"', '"none"']);
    expect(spans(html, "str")).toEqual(['"Lamp"', '"a"', '"b"']);
    expect(spans(html, "num")).toEqual(["-1.5e3"]);
    expect(spans(html, "lit")).toEqual(["true", "false", "null"]);
    expect(spans(html, "punct").join("")).toBe('{:,:,:[,],:,:,:}');
  });

  it("never turns the body into markup", () => {
    const text = '{"html": "<b onclick=\\"x()\\">&amp;</b>", "<key>": 1} <script>';
    const html = highlightJson(text);
    expect(html).not.toMatch(/<b|<script/);
    expect(shown(html)).toBe(text);
  });

  it("marks variables inside strings and where a value goes, and goes on after them", () => {
    const text = '{"photo": "{{photoUrl}}", "n": {{ count }}, "auth": "Bearer vault://api_token#value", "ok": true}';
    const html = highlightJson(text);
    expect(shown(html)).toBe(text);
    expect(spans(html, "var")).toEqual(["{{photoUrl}}", "{{ count }}", "vault://api_token#value"]);
    expect(spans(html, "key")).toEqual(['"photo"', '"n"', '"auth"', '"ok"']);
    expect(spans(html, "lit")).toEqual(["true"]);
    // A response is not ours to fill: nothing in it is marked.
    const response = highlightJson(text, false);
    expect(spans(response, "var")).toEqual([]);
    expect(shown(response)).toBe(text);
  });

  it("reads what is not JSON yet without losing a character", () => {
    for (const text of ['{"open": "no end', '{"a": tru', "- {", '"\\', "nothing here", '{"line": "one\n"two": 2}', ""]) {
      expect(shown(highlightJson(text)), text).toBe(text);
    }
    // A string never runs past the end of its line: the next line is coloured on its own.
    const half = highlightJson('{"a": "half\n"b": 2}');
    expect(spans(half, "str")).toEqual(['"half']);
    expect(spans(half, "key")).toEqual(['"a"', '"b"']);
  });

  it("marks variables in a body that is not JSON", () => {
    const html = highlightPlain("name={{name}}&token=vault://tok <x>");
    expect(spans(html, "var")).toEqual(["{{name}}", "vault://tok"]);
    expect(shown(html)).toBe("name={{name}}&token=vault://tok <x>");
    expect(html).not.toContain("<x>");
  });

  it("knows a JSON body by its type or its first character", () => {
    expect(isJson('{"a":1}', "")).toBe(true);
    expect(isJson("  [1]", "text/plain")).toBe(true);
    expect(isJson("ok", "application/problem+json")).toBe(true);
    expect(isJson("<html>", "text/html")).toBe(false);
  });
});
