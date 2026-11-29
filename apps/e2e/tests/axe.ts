import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** Automated WCAG 2.2 A/AA checks (what axe can test) on the page as it is now. */
export async function expectNoViolations(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  // One readable line per problem: rule, impact, and the first few elements it found.
  const found = violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help}\n` +
      v.nodes
        .slice(0, 4)
        // axe's summary has the details, e.g. the colours and ratio for contrast.
        .map((n) => `    ${n.target.join(" ")}  ${(n.failureSummary ?? "").split("\n").slice(1).join(" ").trim().slice(0, 160)}`)
        .join("\n"),
  );
  expect(found, `Accessibility problems on ${name}`).toEqual([]);
}
