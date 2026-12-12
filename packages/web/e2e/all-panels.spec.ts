import { expect, test } from "@playwright/test";

const agent = { prompt: "", brains: [], initiative: 2, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 30 } };
const team = [
  { ...agent, id: "researcher", name: "Researcher", description: "Finds, compares and sums up what several sources say", source: "builtin" },
  { ...agent, id: "blender-master", name: "Blender master", description: "Helps with Blender: teaches modelling and materials", source: "user", archived: true },
];
const panels = ["library", "page", "settings", "agents", "agent", "plugin", "live", "map", "media", "edit", "modal", "palette"];
for (const platform of ["mac", "phone"]) {
  for (const panel of panels) {
    test(`${platform}: ${panel} header and controls`, async ({ page }) => {
      await page.setViewportSize(platform === "mac" ? { width: 1100, height: 720 } : { width: 390, height: 844 });
      await page.addInitScript(() => Object.assign(window, { piomioDesktop: { scheme: "piomio", overlayTitleBar: true } }));
      await page.route("**/api/**", route => route.fulfill({ json: { items: [], more: false, path: "fixture.png" } }));
      if (panel === "agents") {
        // In Russian, the longer of the two languages: what fits there fits in English.
        await page.addInitScript(() => localStorage.setItem("piomio.locale", "ru"));
        await page.route("**/api/skills", route => route.fulfill({ json: [] }));
        await page.route("**/api/agents", route => route.fulfill({ json: team }));
      }
      // The palette also looks through tasks, channels and projects: lists, as the hub gives them.
      if (panel === "palette") await page.route(/\/api\/(tasks|feeds|projects)(\?|$)/, route => route.fulfill({ json: [] }));
      await page.goto(`/e2e/panels.html?panel=${panel}&platform=${platform}`);
      if (panel === "map") await page.getByRole("button", { name: "Full screen", exact: true }).click();
      const surface = ["settings", "agents", "agent", "plugin"].includes(panel) ? page.locator("aside") : panel === "map" ? page.locator("figure") : page.getByRole("dialog");
      await expect(surface).toBeVisible();
      await surface.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished.catch(() => {}))));
      expect(await surface.evaluate(el => {
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return !!top && el.contains(top);
      })).toBe(true);
      if (["media", "edit"].includes(panel)) await expect(page.locator("[data-viewer-ui]")).toHaveCSS("opacity", "1");
      const controls = panel === "palette" ? surface.locator("input")
        : ["library", "page"].includes(panel) ? surface.locator("header button")
        : ["media", "edit"].includes(panel) ? surface.locator("[data-viewer-ui] .top-0 button")
        : ["settings", "agents", "agent", "plugin"].includes(panel) ? surface.locator(":scope > .glass button")
        : panel === "live" ? surface.locator(":scope > div button")
        : panel === "map" ? surface.getByRole("button", { name: "Exit full screen", exact: true })
        : surface.locator("button");
      expect(await controls.count()).toBeGreaterThan(0);
      for (const control of await controls.all()) {
        if (!await control.isVisible()) continue;
        const box = (await control.boundingBox())!;
        const width = page.viewportSize()!.width;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width + 1);
        if (platform === "mac") expect(box.x >= 100 || box.y >= 52).toBe(true);
        await expect(control).not.toHaveAttribute("data-tauri-drag-region");
      }
      if (panel === "agents") {
        // The agents list: a card's actions stay inside the card, an archived agent's three too.
        const cards = surface.locator(".grid > div");
        await expect(cards).toHaveCount(team.length);
        for (const card of await cards.all()) {
          const edge = (await card.boundingBox())!;
          const actions = await card.getByRole("button").all();
          expect(actions.length).toBeGreaterThan(2);
          for (const action of actions) {
            const box = (await action.boundingBox())!;
            expect(box.x).toBeGreaterThanOrEqual(edge.x);
            expect(box.x + box.width).toBeLessThanOrEqual(edge.x + edge.width + 1);
          }
        }
      }
      if (panel === "agent") {
        // An agent's page: its five tabs fit the panel, or their row scrolls sideways.
        const tabs = surface.getByRole("tablist");
        await expect(tabs.getByRole("tab")).toHaveCount(5);
        await expect(tabs.getByRole("tab", { selected: true })).toHaveText("Profile");
        const scrolls = await tabs.evaluate(el => el.scrollWidth > el.clientWidth);
        for (const tab of await tabs.getByRole("tab").all()) {
          const box = (await tab.boundingBox())!;
          expect(scrolls || (box.x >= 0 && box.x + box.width <= page.viewportSize()!.width + 1)).toBe(true);
        }
      }
      if (platform === "phone") {
        for (const strip of await surface.locator(".window-titlebar").all()) await expect(strip).toHaveCSS("height", "0px");
      }
      await page.screenshot({ path: `output/playwright/${test.info().project.name}-${panel}-${platform}.png`, animations: "disabled" });
      if (["settings", "agents", "agent", "plugin"].includes(panel)) {
        await surface.getByRole("button", { name: panel === "agents" ? "Закрыть панель" : "Close panel", exact: true }).click();
        await expect(surface).toHaveCount(0);
      } else if (panel === "map") {
        await surface.getByRole("button", { name: "Exit full screen", exact: true }).click();
        await expect(surface.locator(".window-titlebar")).toHaveCount(0);
      } else if (panel === "live") {
        await surface.getByRole("button", { name: "Back to the corner", exact: true }).click();
        await expect(page.getByRole("dialog")).toHaveCount(0);
      } else if (panel === "edit") {
        await surface.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(surface.getByRole("button", { name: "Done", exact: true })).toHaveCount(0);
      } else if (panel === "palette") {
        await page.keyboard.press("Escape");
        await expect(surface).toHaveCount(0);
      } else {
        await surface.getByRole("button", { name: "Close", exact: true }).first().click();
        await expect(surface).toHaveCount(0);
      }
    });
  }
}
