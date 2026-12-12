import { test, expect } from "@playwright/test";
import { ensureAuthenticated } from "./helpers/auth";
import { gotoStable } from "./helpers/navigation";
import { dismissBlockingOverlays } from "./helpers/overlays";
import { seedGalleryFixture } from "./helpers/gallery";

test.beforeEach(async ({ page }) => {
  await ensureAuthenticated(page);
});

test("gallery review mode toggles", async ({ page }) => {
  // Filters only show once the gallery has something to filter.
  await seedGalleryFixture(page);
  await gotoStable(page, "/gallery");
  // Deferred welcome can mount after navigation; clear again before Filters.
  await dismissBlockingOverlays(page);
  // Review toggles live inside the collapsed Filters section.
  const filtersSummary = page.locator("details.ui-collapsible summary").filter({
    hasText: "Filters",
  });
  await expect(filtersSummary).toBeVisible({ timeout: 15_000 });
  await filtersSummary.click();
  await page.getByRole("button", { name: "Review mode", exact: true }).click();
  await expect(page.getByRole("button", { name: "Auto-advance", exact: true })).toBeVisible();
});

test("settings automation tab shows avoided tokens", async ({ page }) => {
  await gotoStable(page, "/settings?tab=automation");
  await expect(page.getByRole("heading", { name: "Avoided tokens", exact: true })).toBeVisible({
    timeout: 15_000,
  });
});

async function addAvoidedTokensInSettings(page: import("@playwright/test").Page, tokens: string[]) {
  await gotoStable(page, "/settings?tab=automation");
  const draft = page.locator("#settings-avoided-token-draft");
  await expect(draft).toBeVisible({ timeout: 15_000 });
  const row = draft.locator("..");
  for (const token of tokens) {
    // Typed text is wiped if the page hydrates under it: refill until the draft holds it.
    await expect(async () => {
      await draft.fill(token);
      await expect(draft).toHaveValue(token, { timeout: 1_000 });
      await row.getByRole("button", { name: "Add", exact: true }).click({ timeout: 1_000 });
      await expect(page.getByRole("button", { name: `${token} ×` })).toBeVisible({
        timeout: 1_000,
      });
    }).toPass({ timeout: 20_000 });
  }
  return row;
}

function avoidedTokensFile(tokens: string[]) {
  return {
    name: "avoided-tokens.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ version: 1, tokens })),
  };
}

test("avoided tokens: closing the import question keeps the list", async ({ page }) => {
  await addAvoidedTokensInSettings(page, ["alpha", "beta"]);
  await page.getByLabel("Choose a JSON file").setInputFiles(avoidedTokensFile(["gamma"]));
  const dialog = page.getByTestId("confirm-dialog");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  // The import (if any) runs straight after the answer; give it a moment to land.
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "alpha ×" })).toBeVisible();
  await expect(page.getByRole("button", { name: "beta ×" })).toBeVisible();
  await expect(page.getByRole("button", { name: "gamma ×" })).toHaveCount(0);
});

test("avoided tokens: Replace asks again, naming what is lost", async ({ page }) => {
  await addAvoidedTokensInSettings(page, ["alpha", "beta"]);
  const fileInput = page.getByLabel("Choose a JSON file");
  const dialog = page.getByTestId("confirm-dialog");

  // Merge keeps the list and adds the file's tokens.
  await fileInput.setInputFiles(avoidedTokensFile(["gamma"]));
  await dialog.getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByRole("button", { name: "gamma ×" })).toBeVisible();
  await expect(page.getByRole("button", { name: "alpha ×" })).toBeVisible();

  // Replace, then Cancel on the second question: nothing changes.
  await fileInput.setInputFiles(avoidedTokensFile(["delta"]));
  await dialog.getByRole("button", { name: "Replace…", exact: true }).click();
  // Counted from the page: a token another test saved may come back from the server store.
  const listed = await page.getByTitle("Click to remove").count();
  await expect(dialog).toContainText(
    `Replace your ${listed} avoided tokens with the 1 in this file?`
  );
  await expect(page.getByTestId("confirm-dialog-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "alpha ×" })).toBeVisible();
  await expect(page.getByRole("button", { name: "delta ×" })).toHaveCount(0);

  // Replace, confirmed: only the file's tokens remain.
  await fileInput.setInputFiles(avoidedTokensFile(["delta"]));
  await dialog.getByRole("button", { name: "Replace…", exact: true }).click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByRole("button", { name: "delta ×" })).toBeVisible();
  await expect(page.getByRole("button", { name: "alpha ×" })).toHaveCount(0);
});

test("avoided tokens: Clear all asks first", async ({ page }) => {
  const row = await addAvoidedTokensInSettings(page, ["alpha", "beta"]);
  const dialog = page.getByTestId("confirm-dialog");
  const listed = await page.getByTitle("Click to remove").count();
  await row.getByRole("button", { name: "Clear all", exact: true }).click();
  await expect(dialog).toContainText(`Clear all ${listed} avoided tokens?`);
  await expect(page.getByTestId("confirm-dialog-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: "alpha ×" })).toBeVisible();

  await row.getByRole("button", { name: "Clear all", exact: true }).click();
  await page.getByTestId("confirm-dialog-confirm").click();
  await expect(page.getByText("No avoided tokens yet")).toBeVisible();
});
