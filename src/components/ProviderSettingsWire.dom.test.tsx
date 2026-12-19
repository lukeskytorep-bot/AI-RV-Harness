// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getCopy } from "../i18n";
import type { AppRepository } from "../storage/repository";
import type { ProviderConfig } from "../providers/types";
import { ProviderSettings } from "./ProviderSettings";

vi.mock("../storage", () => ({ isTauriRuntime: () => true }));
vi.mock("./AppDialogProvider", () => ({ useAppDialogs: () => ({}) }));

it.each(["pl", "en"] as const)("keeps dialog open with form values on save error and unlocks UI (%s)", async (language) => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const copy = getCopy(language);
  const custom: ProviderConfig = {
    id: "p1",
    provider: "custom_openai",
    label: "Pod",
    credentialId: "key",
    baseUrl: "https://example.test/v1",
    enabled: true,
    createdAt: "t",
    updatedAt: "t",
  };
  const repository = {
    listProviderConfigs: vi.fn(async () => [custom]),
    listProviderModels: vi.fn(async () => []),
    updateProviderCustomWireSettings: vi.fn(async () => {
      throw new Error("disk full");
    }),
  } as unknown as AppRepository;

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ProviderSettings copy={copy} repository={repository} language={language} section="providers" />));
    await act(async () => host.querySelector<HTMLButtonElement>(`button[title="${copy.customWireSettings}"]`)!.click());

    const dialog = host.querySelector('[role="dialog"]')!;
    const checkboxes = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    await act(async () => {
      checkboxes[0].click(); // streamingEnabled -> true
    });
    const saveButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === copy.saveWireSettings)!;
    const form = saveButton.closest("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    // Dialog remains open, error is shown inside dialog, form state preserved, button unlocked
    const openDialog = host.querySelector('[role="dialog"]')!;
    expect(openDialog.classList.contains("provider-options")).toBe(true);
    expect(openDialog.querySelector('[role="alert"]')?.textContent).toContain(copy.wireSaveFailed);
    expect(openDialog.querySelector('[role="alert"]')?.textContent).toContain("disk full");
    expect(checkboxes[0].checked).toBe(true);
    expect(saveButton.disabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});

it.each(["pl", "en"] as const)("unlocks UI on reload failure after save and retries only read (%s)", async (language) => {
  const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previous = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = true;
  const copy = getCopy(language);
  let custom: ProviderConfig = {
    id: "p1",
    provider: "custom_openai",
    label: "Pod",
    credentialId: "key",
    baseUrl: "https://example.test/v1",
    enabled: true,
    createdAt: "t",
    updatedAt: "t",
  };
  let listCalls = 0;
  const repository = {
    listProviderConfigs: vi.fn(async () => {
      listCalls += 1;
      if (listCalls === 2) throw new Error("read timeout");
      return [{ ...custom }];
    }),
    listProviderModels: vi.fn(async () => []),
    updateProviderCustomWireSettings: vi.fn(async (_id, settings) => {
      custom = { ...custom, ...settings };
      return true;
    }),
  } as unknown as AppRepository;

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ProviderSettings copy={copy} repository={repository} language={language} section="providers" />));
    await act(async () => host.querySelector<HTMLButtonElement>(`button[title="${copy.customWireSettings}"]`)!.click());

    const dialog = host.querySelector('[role="dialog"]')!;
    await act(async () => dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[2].click());
    const saveButton = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === copy.saveWireSettings)!;
    const form = saveButton.closest("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    // Dialog closed, alert shows saved-but-refresh-failed, UI buttons are NOT locked
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain(copy.wireSavedRefreshFailed);
    expect(host.querySelector<HTMLButtonElement>(`button[title="${copy.customWireSettings}"]`)!.disabled).toBe(false);
    expect(repository.updateProviderCustomWireSettings).toHaveBeenCalledTimes(1);
    expect(listCalls).toBe(2);

    // Reopening before a retry must not roll the committed settings back.
    await act(async () => host.querySelector<HTMLButtonElement>(`button[title="${copy.customWireSettings}"]`)!.click());
    const reopened = host.querySelector('[role="dialog"]')!;
    expect(reopened.querySelectorAll<HTMLInputElement>('input[type=checkbox]')[2].checked).toBe(true);
    await act(async () => reopened.querySelector<HTMLButtonElement>('.icon-button')!.click());
    // Click Retry refresh -> retries ONLY read, does NOT save again
    const retryButton = [...alert.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === copy.retryRefresh)!;
    await act(async () => retryButton.click());

    expect(listCalls).toBe(3);
    expect(repository.updateProviderCustomWireSettings).toHaveBeenCalledTimes(1);
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === copy.addProvider)!.click());
    expect(host.querySelector('[role="dialog"].provider-options')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    env.IS_REACT_ACT_ENVIRONMENT = previous;
  }
});
