import { EnvironmentId } from "@t3tools/contracts";
import { useState } from "react";
import { act, render } from "../../../test/render";
import { expect, it } from "vite-plus/test";

import { SidebarProvider } from "../ui/sidebar";
import { SidebarEnvironmentMenu } from "./SidebarEnvironmentMenu";

function FilterHarness() {
  const [excluded, setExcluded] = useState<readonly EnvironmentId[]>([]);
  return (
    <SidebarEnvironmentMenu
      environments={["local", "wsl", "remote"].map((label) => ({
        label,
        environmentId: EnvironmentId.make(label),
      }))}
      machineById={new Map()}
      excludedEnvironmentIds={excluded}
      onExcludedEnvironmentIdsChange={setExcluded}
    />
  );
}

it("toggles environments without closing, isolates an unchecked environment on right click, and selects all", async () => {
  await using screen = await render(
    <SidebarProvider>
      <FilterHarness />
    </SidebarProvider>,
  );
  const container = screen.container;
  const rows = () => [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')];
  const checked = () => rows().map((row) => row.getAttribute("aria-checked"));
  await act(async () => container.querySelector<HTMLButtonElement>("button")!.click());
  expect(checked()).toEqual(["true", "true", "true"]);

  await act(async () => rows()[1]!.click());
  expect(checked()).toEqual(["true", "false", "true"]);
  await act(async () => rows()[2]!.click());
  expect(checked()).toEqual(["true", "false", "false"]);

  await act(async () => {
    rows()[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  });
  expect(checked()).toEqual(["false", "true", "false"]);

  await act(async () => rows()[1]!.click());
  expect(checked()).toEqual(["false", "false", "false"]);
  await act(async () => document.querySelector<HTMLElement>('[role="menuitem"]')!.click());
  expect(checked()).toEqual(["true", "true", "true"]);
});
