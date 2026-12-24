import { useEffect } from "react";
import type { PowerApp } from "./effectRuntime";

export function isVerticallyScrollable(
  node: HTMLElement,
  getOverflowY: (el: HTMLElement) => string = (el) => getComputedStyle(el).overflowY,
): boolean {
  if (node.scrollHeight <= node.clientHeight + 2) return false;
  const ov = getOverflowY(node);
  return ov === "auto" || ov === "scroll" || ov === "overlay";
}

export function findScrollContainer(
  el: HTMLElement | null,
  getOverflowY?: (node: HTMLElement) => string,
): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    if (isVerticallyScrollable(node, getOverflowY)) return node;
    node = node.parentElement;
  }
  if (typeof document !== "undefined") {
    return (document.scrollingElement as HTMLElement | null) ?? null;
  }
  return null;
}

export function resolveFullPageScroller(
  pageScrollRoot: HTMLElement | null,
  activeEl: Element | null = typeof document !== "undefined" ? document.activeElement : null,
  getOverflowY?: (node: HTMLElement) => string,
): HTMLElement | null {
  if (!pageScrollRoot) return null;
  if (
    activeEl &&
    typeof (activeEl as HTMLElement).scrollHeight === "number" &&
    pageScrollRoot.contains(activeEl)
  ) {
    let node: HTMLElement | null = activeEl as HTMLElement;
    while (node && node !== pageScrollRoot) {
      if (isVerticallyScrollable(node, getOverflowY)) return node;
      node = node.parentElement;
    }
  }
  if (pageScrollRoot.scrollHeight > pageScrollRoot.clientHeight + 2) {
    return pageScrollRoot;
  }
  const innerList = pageScrollRoot.querySelector<HTMLElement>(".pt-game-list");
  if (innerList && innerList.scrollHeight > innerList.clientHeight + 2) {
    return innerList;
  }
  return pageScrollRoot;
}

/**
 * Zero-idle-wakeup Right-Stick (rs_y) vertical smooth page scrolling:
 * caches target scroller once per gesture (no per-frame getComputedStyle reflow),
 * uses sub-pixel accumulation + exponential velocity damping, and self-stops at rest.
 */
export function useRightStickScroll(
  app: Pick<PowerApp, "subscribeHid">,
  active: boolean,
  resolveScroller: () => HTMLElement | null,
): void {
  useEffect(() => {
    if (!active) return;
    let rsY = 0;
    let vel = 0;
    let pos = 0;
    let scroller: HTMLElement | null = null;
    let rafId: number | null = null;
    let lastTs = 0;

    const stop = () => {
      if (rafId != null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      vel = 0;
      scroller = null;
      lastTs = 0;
    };

    const tick = (ts: number) => {
      const dt = lastTs > 0 ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
      lastTs = ts;
      const mag = Math.abs(rsY);
      const targetVel = mag > 0.12 ? Math.sign(rsY) * Math.pow((mag - 0.12) / 0.88, 1.35) * 600 : 0;
      vel += (targetVel - vel) * Math.min(1, 18 * dt);
      if (mag <= 0.12 && Math.abs(vel) < 6) {
        stop();
        return;
      }
      if (!scroller || !scroller.isConnected) {
        scroller = resolveScroller();
        pos = scroller?.scrollTop ?? 0;
      }
      if (scroller) {
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        pos = Math.max(0, Math.min(maxTop, pos + vel * dt));
        scroller.scrollTop = pos;
      }
      rafId = requestAnimationFrame(tick);
    };

    const unsub = app.subscribeHid((hid) => {
      rsY = hid.rs_y;
      if (Math.abs(rsY) > 0.12 && rafId == null) {
        scroller = resolveScroller();
        pos = scroller?.scrollTop ?? 0;
        lastTs = 0;
        rafId = requestAnimationFrame(tick);
      }
    });

    return () => {
      unsub();
      stop();
    };
  }, [app, active, resolveScroller]);
}
