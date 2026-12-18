import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { missingWorkspacePath, type EnvironmentId } from "@t3tools/contracts";

import { useSecondaryUiReady } from "../../persistence/fast-startup-cache";
import { useProject } from "../../state/entities";
import { filesystemEnvironment } from "../../state/filesystem";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { environmentServerConfigsAtom } from "../../state/server";

const FALSE_ATOM = Atom.make(false);
const EMPTY_CONFIGS_ATOM = Atom.make(new Map()) as unknown as typeof environmentServerConfigsAtom;

export function useCanMoveThreadWorkspace(environmentId: EnvironmentId | null) {
  const secondaryUiReady = useSecondaryUiReady();
  const permitted = useAtomValue(
    secondaryUiReady ? projectEnvironment.moveThreadWorkspace.permissionAtom(environmentId) : FALSE_ATOM,
  );
  return useAtomValue(
    secondaryUiReady ? environmentServerConfigsAtom : EMPTY_CONFIGS_ATOM,
    (configs) =>
      permitted &&
      environmentId !== null &&
      configs.get(environmentId)?.environment.capabilities.threadWorkspaceMoves === true,
  );
}

export function useMissingWorkspace(thread: EnvironmentThreadShell | null | undefined) {
  const project = useProject(
    thread ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const cwd = thread?.worktreePath ?? project?.workspaceRoot;
  const recovery = useEnvironmentQuery(
    thread && cwd && missingWorkspacePath(thread.runtime?.lastError) === cwd
      ? filesystemEnvironment.workspaceRecovery({
          environmentId: thread.environmentId,
          input: {
            path: cwd,
            failureKey: thread.runtime?.lastErrorSource ?? thread.latestRun?.runId ?? thread.id,
          },
        })
      : null,
  );
  if (
    !thread ||
    !cwd ||
    missingWorkspacePath(thread.runtime?.lastError) !== cwd ||
    // A failed check, such as on a connection without filesystem read, must not block sending.
    recovery.error !== null ||
    recovery.data?.entries[0]?.kind === "directory"
  )
    return null;
  return {
    path: cwd,
    changeProject: thread.worktreePath === null && project?.isScratch !== true,
    checking: recovery.isPending,
    check: recovery.refresh,
  };
}
