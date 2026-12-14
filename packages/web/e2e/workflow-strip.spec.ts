import { expect, test } from "@playwright/test";

// A project task's workflow strip (the task page): stage columns keep their gap and the line between them whatever a
// card carries (a long name, "15h 28m" of work, a brain) and however narrow the window; the strip scrolls instead.
for (const width of [1280, 1100, 900, 700, 390]) {
  test(`workflow strip at ${width}px: columns apart, cards inside them`, async ({ page }) => {
    await page.setViewportSize({ width, height: 600 });
    await page.route("**/api/**", route => route.fulfill({ json: { items: [], more: false } }));
    await page.goto("/e2e/panels.html?panel=strip");
    const strip = page.locator("[data-strip][data-live] [role=list]");
    await expect(strip).toBeVisible();
    const layout = await strip.evaluate(list => [...list.children].map(item => {
      const column = item.lastElementChild!;
      const box = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right }; };
      return { item: box(item), column: box(column), cards: [...column.querySelectorAll(".node-chip")].map(box) };
    }));
    expect(layout.length).toBe(6);
    for (const [i, { item, column, cards }] of layout.entries()) {
      // The column fills its stage's slot: nothing spills over into the next stage.
      expect(column.right, `stage ${i} spills out of its slot`).toBeLessThanOrEqual(item.right + 0.5);
      for (const card of cards) expect(card.right, `a card of stage ${i} is wider than its column`).toBeLessThanOrEqual(column.right + 0.5);
      // A lone card spans its column, so the line to the next stage starts at its edge (parallel ones sit on a rail).
      if (cards.length === 1) expect(column.right - cards[0].right, `stage ${i}'s card stops short of the line`).toBeLessThanOrEqual(0.5);
      // The line between stages keeps its length.
      if (i > 0) expect(column.left - layout[i - 1].column.right, `no gap before stage ${i}`).toBeGreaterThanOrEqual(12);
    }
    await page.screenshot({ path: `output/playwright/${test.info().project.name}-strip-${width}.png` });
  });
}
