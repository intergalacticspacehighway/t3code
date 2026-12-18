import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import {
  type EnvironmentId,
  type ThreadId,
  hostPressureCulprit,
  hostPressureRanking,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable } from "react-native";

import { useSecondaryUiReady } from "../../persistence/fast-startup-cache";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { environmentPresentations } from "../../state/presentation";
import { environmentServerConfigsAtom } from "../../state/server";
import { hostPressureAgentUsage } from "../home/hostPressureAgentUsage";

export interface ThreadHostPressureNote {
  readonly title: string;
  readonly detail: string;
}

const EMPTY_CONFIGS_ATOM = Atom.make(new Map()) as unknown as typeof environmentServerConfigsAtom;
const EMPTY_PRESENTATIONS_ATOM = Atom.make(
  new Map(),
) as unknown as typeof environmentPresentations.presentationsAtom;

const hasAnyHostPressureAtom = Atom.make((get) => {
  for (const cfg of get(environmentServerConfigsAtom).values()) {
    if (cfg.hostPressure !== undefined) return true;
  }
  return false;
});
const FALSE_ATOM = Atom.make(false);

/** Set while the thread's agent is among the heaviest on a connected machine short on memory or CPU. */
export function useThreadHostPressureNote(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): ThreadHostPressureNote | null {
  const secondaryUiReady = useSecondaryUiReady();
  const anyPressure = useAtomValue(secondaryUiReady ? hasAnyHostPressureAtom : FALSE_ATOM);
  const gt = useGT();
  // Selects the server's own agent object and primitives, so only culprit rows re-render.
  const agent = useAtomValue(
    anyPressure ? environmentServerConfigsAtom : EMPTY_CONFIGS_ATOM,
    (configs) => {
      const pressure = configs.get(environmentId)?.hostPressure;
      return pressure === undefined ? null : hostPressureCulprit(pressure, threadId);
    },
  );
  const rankedBy = useAtomValue(
    anyPressure ? environmentServerConfigsAtom : EMPTY_CONFIGS_ATOM,
    (configs) => {
      const pressure = configs.get(environmentId)?.hostPressure;
      return pressure === undefined ? "memory" : hostPressureRanking(pressure);
    },
  );
  const connected = useAtomValue(
    anyPressure && agent !== null
      ? environmentPresentations.presentationsAtom
      : EMPTY_PRESENTATIONS_ATOM,
    (presentations) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  if (agent === null || !connected) return null;
  const usage = hostPressureAgentUsage(gt, agent, rankedBy);
  return rankedBy === "memory"
    ? {
        title: gt`Low on memory`,
        detail: gt`Using ${{ usage }} while this machine is low on memory. Stopping it helps the rest.`,
      }
    : {
        title: gt`Machine overloaded`,
        detail: gt`Using ${{ usage }} while this machine is overloaded. Stopping it helps the rest.`,
      };
}

export function showThreadHostPressureNote(note: ThreadHostPressureNote) {
  Dialog.alert(note.title, note.detail);
}

/** Marks a thread whose agent is among the heaviest on a machine short on memory or CPU. */
export function ThreadHostPressureIcon(props: {
  readonly note: ThreadHostPressureNote;
  readonly tintColorClassName: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.note.detail}
      hitSlop={8}
      onPress={() => showThreadHostPressureNote(props.note)}
      onLongPress={() => undefined}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      <SymbolView
        name="exclamationmark.triangle"
        size={11}
        tintColorClassName={props.tintColorClassName}
        type="monochrome"
      />
    </Pressable>
  );
}
