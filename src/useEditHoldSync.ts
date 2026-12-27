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
      readonly type: "cancel";
      readonly holdMs?: number;
      readonly now?: number;
    }
  | {
      readonly type: "external_disable";
    };

export function createInitialEditHoldState<T>(initial: T | null = null): EditHoldState<T> {
  return {
    phase: "idle",
    shown: initial,
    baseline: null,
    pendingValue: null,
    pendingUntil: 0,
  };
}

function sameEditHoldState<T>(a: EditHoldState<T>, b: EditHoldState<T>): boolean {
  return (
    a.phase === b.phase &&
    Object.is(a.shown, b.shown) &&
    Object.is(a.baseline, b.baseline) &&
    Object.is(a.pendingValue, b.pendingValue) &&
    a.pendingUntil === b.pendingUntil
  );
}

export function reduceEditHoldState<T>(
  state: EditHoldState<T>,
  action: EditHoldAction<T>,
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
      return {
        phase: state.phase === "editing" ? "editing" : hasHold ? "pending" : state.phase,
        shown: action.value,
        baseline: state.baseline,
        pendingValue: hasHold ? action.value : state.pendingValue,
        pendingUntil: hasHold ? action.now! + action.holdMs! : state.pendingUntil,
      };
    }
    case "commit": {
      const holdMs = action.holdMs ?? 3000;
      return {
        phase: "pending",
        shown: action.value,
        baseline: action.value,
        pendingValue: action.value,
        pendingUntil: action.now + holdMs,
      };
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
      if (state.phase !== "editing" && state.baseline === null) return state;
      return {
        ...state,
        phase: state.phase === "editing" ? "idle" : state.phase,
        baseline: null,
      };
    }
    case "poll_tick": {
      if (action.externalEnabled === false && state.phase === "editing") {
        const aborted: EditHoldState<T> = {
          phase: "idle",
          shown: action.value,
          baseline: null,
          pendingValue: null,
          pendingUntil: 0,
        };
        return sameEditHoldState(state, aborted) ? state : aborted;
      }
      if (state.phase === "editing" || action.dragging === true) {
        return state;
      }
      if (
        state.pendingValue !== null &&
        action.now < state.pendingUntil &&
        !Object.is(action.value, state.pendingValue)
      ) {
        const held: EditHoldState<T> = {
          phase: "pending",
          shown: state.pendingValue,
          baseline: state.baseline,
          pendingValue: state.pendingValue,
          pendingUntil: state.pendingUntil,
        };
        return sameEditHoldState(state, held) ? state : held;
      }
      const settled: EditHoldState<T> = {
        phase: "idle",
        shown: action.value,
        baseline: state.baseline,
        pendingValue: null,
        pendingUntil: 0,
      };
      return sameEditHoldState(state, settled) ? state : settled;
    }
  }
}

export interface EditHoldSyncController<T> {
  readonly state: EditHoldState<T>;
  readonly stateRef: MutableRefObject<EditHoldState<T>>;
  readonly dispatch: (action: EditHoldAction<T>) => EditHoldState<T>;
}

export function useEditHoldSync<T>(initial: T | null = null): EditHoldSyncController<T> {
  const [state, setState] = useState<EditHoldState<T>>(() =>
    createInitialEditHoldState(initial),
  );
  const stateRef = useRef<EditHoldState<T>>(state);
  stateRef.current = state;

  const dispatch = useCallback((action: EditHoldAction<T>): EditHoldState<T> => {
    const prev = stateRef.current;
    const next = reduceEditHoldState(prev, action);
    stateRef.current = next;
    if (!sameEditHoldState(prev, next)) {
      setState(next);
    }
    return next;
  }, []);

  return { state, stateRef, dispatch };
}

type PollFlushCallback = () => Promise<void> | void;
const pollFlushCallbacks = new Set<PollFlushCallback>();

export function registerBackendPollFlush(callback: PollFlushCallback): () => void {
  pollFlushCallbacks.add(callback);
  return () => {
    pollFlushCallbacks.delete(callback);
  };
}

export async function flushRegisteredBackendPolls(): Promise<number> {
  const callbacks = Array.from(pollFlushCallbacks);
  await Promise.all(callbacks.map((fn) => Promise.resolve(fn())));
  return callbacks.length;
}
