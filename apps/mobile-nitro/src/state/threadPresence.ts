import { useAtomValue } from "@effect/atom-react";
import {
  createThreadPresenceOverviewAtoms,
  presentThreadSpectators,
  threadPresenceOverviewTarget,
} from "@t3tools/client-runtime/state/thread-presence";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadSpectators } from "@t3tools/contracts/threadPresence";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { currentAppState, onAppStateChange } from "../platform/deviceSignals.ts";
import { environmentPresentations } from "./environments.ts";

const EMPTY: ThreadSpectators = [];
const emptyAtom = Atom.make(EMPTY);
const overview = createThreadPresenceOverviewAtoms(connectionAtomRuntime);
const activeAtom = Atom.make((get) => {
  get.addFinalizer(onAppStateChange((state) => get.setSelf(state === "active")));
  return currentAppState() === "active";
});
const spectatorsByThread = Atom.family((environmentId: EnvironmentId) =>
  Atom.family((threadId: ThreadId) => {
    const spectators = Atom.map(
      overview({ environmentId, input: {} }),
      (result) =>
        AsyncResult.getOrElse(result, () => ({}) as Readonly<Record<string, ThreadSpectators>>)[
          threadId
        ] ?? EMPTY,
    );
    return Atom.make((get) => {
      const environments = get(environmentPresentations.presentationsAtom);
      if (threadPresenceOverviewTarget(environmentId, environments, get(activeAtom)) === null)
        return EMPTY;
      const value = get(spectators);
      return value.length === 0 ? EMPTY : presentThreadSpectators(value, environments);
    });
  }),
);

export function useSidebarThreadSpectators(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  enabled: boolean,
) {
  return useAtomValue(enabled ? spectatorsByThread(environmentId)(threadId) : emptyAtom);
}
