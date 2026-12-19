import type { EnvironmentId, EnvironmentMachineKind } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MonitorCogIcon } from "lucide-react";

import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

export function SidebarEnvironmentMenu({
  environments,
  machineById,
  excludedEnvironmentIds,
  onExcludedEnvironmentIdsChange,
}: {
  environments: readonly { environmentId: EnvironmentId; label: string }[];
  machineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  excludedEnvironmentIds: readonly EnvironmentId[];
  onExcludedEnvironmentIdsChange: (ids: readonly EnvironmentId[]) => void;
}) {
  const gt = useGT();

  const filtered = environments.some((environment) =>
    excludedEnvironmentIds.includes(environment.environmentId),
  );

  return (
    <Menu>
      <MenuTrigger render={<SidebarHeaderIconButton label={gt`Filter by environment`} />}>
        <MonitorCogIcon className="size-4" />
        {filtered ? (
          <span className="absolute right-1 top-1 size-1.5 rounded-full bg-primary" />
        ) : null}
      </MenuTrigger>
      <MenuPopup align="start" aria-label={gt`Filter by environment`}>
        <MenuGroup>
          <MenuGroupLabel>{gt`Environments`}</MenuGroupLabel>
          <MenuItem closeOnClick={false} onClick={() => onExcludedEnvironmentIdsChange([])}>
            {gt`Select all`}
          </MenuItem>
          <MenuSeparator />
          {environments.map((environment) => (
            <MenuCheckboxItem
              key={environment.environmentId}
              checked={!excludedEnvironmentIds.includes(environment.environmentId)}
              closeOnClick={false}
              title={gt`Right-click to show only this environment`}
              onCheckedChange={(checked) =>
                onExcludedEnvironmentIdsChange(
                  checked
                    ? excludedEnvironmentIds.filter((id) => id !== environment.environmentId)
                    : [...excludedEnvironmentIds, environment.environmentId],
                )
              }
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onExcludedEnvironmentIdsChange(
                  environments
                    .filter((candidate) => candidate.environmentId !== environment.environmentId)
                    .map((candidate) => candidate.environmentId),
                );
              }}
            >
              <span className="flex min-w-0 items-center gap-2">
                <EnvironmentMachineIcon
                  kind={machineById.get(environment.environmentId) ?? "server"}
                />
                <span className="truncate">{environment.label}</span>
              </span>
            </MenuCheckboxItem>
          ))}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
