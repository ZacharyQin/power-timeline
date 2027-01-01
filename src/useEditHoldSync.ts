import { useCallback, useRef, useState, type MutableRefObject } from "react";

export type EditHoldPhase = "idle" | "editing" | "pending";

export interface EditHoldState<T> {
  readonly phase: EditHoldPhase;
  readonly shown: T | null;
  readonly baseline: T | null;
  readonly pendingValue: T | null;
  readonly pendingUntil: number;
}

export type EditHoldAction<T> =
  | {
      readonly type: "poll_tick";
      readonly value: T | null;
      readonly now: number;
      readonly dragging?: boolean;
      readonly externalEnabled?: boolean | null;
    }
  | {
      readonly type: "start_edit";
      readonly current?: T | null;
    }
  | {
      readonly type: "step_draft";
      readonly value: T;
      readonly holdMs?: number;
      readonly now?: number;
    }
  | {
      readonly type: "commit";
      readonly value: T;
      readonly holdMs?: number;
      readonly now: number;
    }
  | {
      readonly type: "commit_failed";
      readonly confirmedValue?: T | null;
    }
  | {
      readonly type: "cancel";
      readonly holdMs?: number;
      readonly now?: number;
    }
  | {
      readonly type: "external_disable";
    };

export type EditHoldEquals<T> = (a: T | null, b: T | null) => boolean;

export function createInitialEditHoldState<T>(initial: T | null = null): EditHoldState<T> {
  return {
    phase: "idle",
    shown: initial,
    baseline: null,
    pendingValue: null,
    pendingUntil: 0,
  };
}

function sameEditHoldState<T>(
  a: EditHoldState<T>,
  b: EditHoldState<T>,
  equals: EditHoldEquals<T> = Object.is,
): boolean {
  return (
    a.phase === b.phase &&
    equals(a.shown, b.shown) &&
    equals(a.baseline, b.baseline) &&
    equals(a.pendingValue, b.pendingValue) &&
    a.pendingUntil === b.pendingUntil
  );
}

export function reduceEditHoldState<T>(
  state: EditHoldState<T>,
  action: EditHoldAction<T>,
  equals: EditHoldEquals<T> = Object.is,
): EditHoldState<T> {
  switch (action.type) {
    case "start_edit": {
      const base = action.current !== undefined ? action.current : state.shown;
      if (base === null) return state;
      return {
        ...state,
        phase: "editing",
        shown: base,
        baseline: base,
      };
    }
    case "step_draft": {
      const hasHold = action.holdMs !== undefined && action.now !== undefined;
      const priorBaseline =
        state.baseline !== null
          ? state.baseline
          : state.phase === "idle"
            ? state.shown
            : null;
      return {
        phase: state.phase === "editing" ? "editing" : hasHold ? "pending" : state.phase,
        shown: action.value,
        baseline: priorBaseline,
        pendingValue: hasHold ? action.value : state.pendingValue,
        pendingUntil: hasHold ? action.now! + action.holdMs! : state.pendingUntil,
      };
    }
    case "commit": {
      const holdMs = action.holdMs ?? 3000;
      const priorConfirmed =
        state.baseline !== null
          ? state.baseline
          : state.phase === "idle" && state.shown !== null
            ? state.shown
            : null;
      return {
        phase: "pending",
        shown: action.value,
        baseline: priorConfirmed,
        pendingValue: action.value,
        pendingUntil: action.now + holdMs,
      };
    }
    case "commit_failed": {
      const rollback =
        action.confirmedValue !== undefined ? action.confirmedValue : state.baseline;
      const reverted: EditHoldState<T> = {
        phase: "idle",
        shown: rollback,
        baseline: null,
        pendingValue: null,
        pendingUntil: 0,
      };
      return sameEditHoldState(state, reverted, equals) ? state : reverted;
    }
    case "cancel": {
      if (state.phase !== "editing") return state;
      const reverted = state.baseline ?? state.shown;
      const hasHold =
        reverted !== null && action.holdMs !== undefined && action.now !== undefined;
      return {
        phase: hasHold ? "pending" : "idle",
        shown: reverted,
        baseline: null,
        pendingValue: hasHold ? reverted : null,
        pendingUntil: hasHold ? action.now! + action.holdMs! : 0,
      };
    }
    case "external_disable": {
      if (state.phase !== "editing" && state.pendingValue === null && state.baseline === null) {
        return state;
      }
      const reverted = state.baseline ?? state.shown;
      const aborted: EditHoldState<T> = {
        phase: "idle",
        shown: reverted,
        baseline: null,
        pendingValue: null,
        pendingUntil: 0,
      };
      return sameEditHoldState(state, aborted, equals) ? state : aborted;
    }
    case "poll_tick": {
      if (
        action.externalEnabled === false &&
        (state.phase === "editing" || state.pendingValue !== null)
      ) {
        const aborted: EditHoldState<T> = {
          phase: "idle",
          shown: action.value,
          baseline: null,
          pendingValue: null,
          pendingUntil: 0,
        };
        return sameEditHoldState(state, aborted, equals) ? state : aborted;
      }
      if (state.phase === "editing" || action.dragging === true) {
        if (
          action.value !== null &&
          state.baseline !== null &&
          !equals(state.baseline, action.value)
        ) {
          return {
            ...state,
            baseline: action.value,
          };
        }
        return state;
      }
      if (
        state.pendingValue !== null &&
        action.now < state.pendingUntil &&
        !equals(action.value, state.pendingValue)
      ) {
        const held: EditHoldState<T> = {
          phase: "pending",
          shown: state.pendingValue,
          baseline: state.baseline,
          pendingValue: state.pendingValue,
          pendingUntil: state.pendingUntil,
        };
        return sameEditHoldState(state, held, equals) ? state : held;
      }
      const settled: EditHoldState<T> = {
        phase: "idle",
        shown: action.value,
        baseline: null,
        pendingValue: null,
        pendingUntil: 0,
      };
      return sameEditHoldState(state, settled, equals) ? state : settled;
    }
  }
}

export interface EditHoldSyncController<T> {
  readonly state: EditHoldState<T>;
  readonly stateRef: MutableRefObject<EditHoldState<T>>;
  readonly dispatch: (action: EditHoldAction<T>) => EditHoldState<T>;
}

export function useEditHoldSync<T>(
  initial: T | null = null,
  equals: EditHoldEquals<T> = Object.is,
): EditHoldSyncController<T> {
  const [state, setState] = useState<EditHoldState<T>>(() =>
    createInitialEditHoldState(initial),
  );
  const stateRef = useRef<EditHoldState<T>>(state);
  stateRef.current = state;
  const equalsRef = useRef<EditHoldEquals<T>>(equals);
  equalsRef.current = equals;

  const dispatch = useCallback((action: EditHoldAction<T>): EditHoldState<T> => {
    const eq = equalsRef.current;
    const prev = stateRef.current;
    const next = reduceEditHoldState(prev, action, eq);
    stateRef.current = next;
    if (!sameEditHoldState(prev, next, eq)) {
      setState(next);
    }
    return next;
  }, []);

  return { state, stateRef, dispatch };
}

type PollFlushCallback = () => Promise<void> | void;
interface PollFlushEntry {
  readonly scope: string;
  readonly callback: PollFlushCallback;
}

const pollFlushEntries = new Set<PollFlushEntry>();

function syncGlobalTestFlushHook(): void {
  const host = globalThis as {
    __PT_TEST__?: { flushBackendPoll?: (scope?: string) => Promise<number> };
  };
  if (host.__PT_TEST__ && host.__PT_TEST__.flushBackendPoll !== flushRegisteredBackendPolls) {
    host.__PT_TEST__.flushBackendPoll = flushRegisteredBackendPolls;
  }
}

export function registerBackendPollFlush(
  callbackOrScope: PollFlushCallback | string,
  maybeScopeOrCallback?: string | PollFlushCallback,
): () => void {
  const callback =
    typeof callbackOrScope === "function"
      ? callbackOrScope
      : (maybeScopeOrCallback as PollFlushCallback);
  const scope =
    typeof callbackOrScope === "string"
      ? callbackOrScope
      : typeof maybeScopeOrCallback === "string"
        ? maybeScopeOrCallback
        : "default";
  const entry: PollFlushEntry = { scope, callback };
  pollFlushEntries.add(entry);
  syncGlobalTestFlushHook();
  return () => {
    pollFlushEntries.delete(entry);
  };
}

export async function flushRegisteredBackendPolls(scope?: string): Promise<number> {
  syncGlobalTestFlushHook();
  const entries =
    scope === undefined
      ? Array.from(pollFlushEntries)
      : Array.from(pollFlushEntries).filter((entry) => entry.scope === scope);
  await Promise.all(entries.map((entry) => Promise.resolve(entry.callback())));
  return entries.length;
}

queueMicrotask(syncGlobalTestFlushHook);
