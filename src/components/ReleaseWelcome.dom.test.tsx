// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { CoordinatorWelcome, PreviousDatabaseWelcome, needsReleaseWelcome } from "./ReleaseWelcome";
import { openProjectUrl } from "../storage/native";

vi.mock("../storage/native", () => ({ openProjectUrl: vi.fn() }));
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;
afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  vi.clearAllMocks();
});
it("keeps the previous database choice separate from the coordinator acknowledgement", () => {
  root = createRoot(host);
  const close = vi.fn(), fresh = vi.fn(), folder = vi.fn();
  act(() => root.render(<PreviousDatabaseWelcome close={close} fresh={fresh} folder={folder} busy={false} error={null}/>));
  expect(host.textContent).toContain("0.7.14");
  expect(host.textContent).toContain("0.7.15");
  const buttons = host.querySelectorAll<HTMLButtonElement>("footer button");
  act(() => buttons[0].click());
  expect(close).toHaveBeenCalledOnce();
  expect(fresh).not.toHaveBeenCalled();
  act(() => buttons[1].click());
  expect(fresh).toHaveBeenCalledOnce();
  expect(needsReleaseWelcome()).toBe(true);
});
it("opens only the selected resources and remembers Continue across subsequent starts", async () => {
  root = createRoot(host);
  const done = vi.fn();
  act(() => root.render(<CoordinatorWelcome done={done}/>));
  expect(host.querySelector("main")?.lang).toBe("en");
  expect(openProjectUrl).not.toHaveBeenCalled();
  for (const button of host.querySelectorAll<HTMLButtonElement>(".rv-intro-body button")) {
    await act(async () => button.click());
  }
  expect(vi.mocked(openProjectUrl).mock.calls.map(([url]) => new URL(url).hostname)).toEqual([
    "huggingface.co", "huggingface.co", "presence-beyond-form.blogspot.com",
  ]);
  expect(needsReleaseWelcome()).toBe(true);
  act(() => host.querySelector<HTMLButtonElement>("footer button")!.click());
  expect(done).toHaveBeenCalledOnce();
  expect(needsReleaseWelcome()).toBe(false);
});
