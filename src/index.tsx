import { addEventListener, definePlugin, removeEventListener, routerHook } from "@decky/api";
import { DialogBody, DialogButtonSecondary, DialogHeader, findModuleExport, Focusable, NavEntryPositionPreferences, Navigation, QuickAccessTab, Router, staticClasses } from "@decky/ui";
import { armHotReloadRouteHandoff, attachCompositionStateRequest, consumeHotReloadRouteHandoff, exitPowerTimelineRoute, resolveNativeCompositionHook, type RouterWindowStoreHost } from "./nativeCompat";
import { useCallback, useEffect, useRef } from "react";
import { FaBatteryHalf, FaChartLine, FaChevronLeft, FaCog, FaCrosshairs, FaGamepad, FaMicrochip } from "react-icons/fa";
import { BatteryTimeline } from "./BatteryTimeline";
import { TemperaturePage } from "./TemperaturePage";
import { batteryStateText, IconLabel, SemanticStyles, SemanticText, valueText } from "./components";
import { setUiActive } from "./backend";
import { receiveSnapshot, useDocumentVisible, useSnapshot } from "./data";
import { useGlobalHidSession, useQamSession, useQamUi, useTelemetry } from "./effectRuntime";
import { powerApp } from "./liveRuntime";
import { resolveFullPageScroller, useRightStickScroll } from "./rightStickScroll";
import { GameHistory } from "./GameHistory";
import { GamepadTesterPage, stopGamepadTesterSession, warmGamepadDevicesCache } from "./GamepadTesterPage";
import { receiveGamepadFrame, setGamepadLock, useGamepadLock } from "./gamepadTesterState";
import { ExplanationPage } from "./ExplanationPage";
import { FullPageStyles, PageQueryStatus } from "./FullPage";
import { QamSummary } from "./QamSummary";
import { PowerInfoPage } from "./PowerInfoPage";
import { SessionDetail } from "./SessionDetail";
import { LicensesPage, SettingsPage } from "./LicensesPage";
import { attachGlobalErrorCollectors } from "./UpdateDiagnostics";
import { fmtTemp, formatRailMiniWatts } from "./qamHardwareState";
import { receiveStorageOperation, startStorageBridge } from "./storageBridge";
import type { GamepadLiveFrame, HidLiveState, Snapshot, StorageClearResult } from "./types";
import { backPage, getView, updateView, useView } from "./viewState";
import { t, useLocale } from "./i18n";
import { startSailingBridge } from "./sailing";

// DialogBody only supplies layout; a routed page must own its native composition request.
// Decky v3 / Webpack SteamUI exposes the hook via findModuleExport; Decky v4 / Vite SteamUI
// removed webpack chunk crawling, so we fall back to Router.m_WindowStore.GamepadUIMainWindowInstance.CompositionStateStore.
attachGlobalErrorCollectors();
const nativeCompositionHook = resolveNativeCompositionHook(findModuleExport);
const OPAQUE_COMPOSITION = 3;

function useOpaqueComposition(mode: number, source: string) {
  if (nativeCompositionHook) {
    nativeCompositionHook(mode, source);
    return;
  }
  useEffect(() => attachCompositionStateRequest(mode, source, Router as unknown as RouterWindowStoreHost), [mode, source]);
}
const pageKey = { timeline: "page.timeline", temperature: "page.hardware", power: "page.power", flow: "page.hardware", games: "page.games", sessions: "page.sessions", detail: "page.detail", gamepad: "page.gamepad", help: "page.help", settings: "page.settings", licenses: "page.licenses" } as const;
const dotTone: Record<keyof typeof pageKey, string> = {
  timeline: "",
  temperature: " cyan",
  flow: " cyan",
  games: " violet",
  sessions: " violet",
  detail: " violet",
  power: "",
  gamepad: " cyan",
  settings: " gold",
  licenses: " gold",
  help: " gold",
};

function scrollFocusedIntoView(scroller: HTMLElement, target: Element) {
  const node = target instanceof HTMLElement ? target : target.parentElement;
  if (!node || !scroller.contains(node)) return;
  const scrollerRect = scroller.getBoundingClientRect();
  const targetRect = node.getBoundingClientRect();
  const topGap = targetRect.top - scrollerRect.top;
  const bottomGap = targetRect.bottom - scrollerRect.bottom;
  if (targetRect.height >= scrollerRect.height - 24) {
    if (topGap < 12) scroller.scrollTop += topGap - 12;
    return;
  }
  if (topGap < 12) scroller.scrollTop += topGap - 12;
  else if (bottomGap > -12) scroller.scrollTop += bottomGap + 12;
}

let fullPageMounted = false;
const FULL_PAGE_ROUTE = "/power-timeline";

function PowerTimelinePage() {
  useLocale();
  useOpaqueComposition(OPAQUE_COMPOSITION, "Power Timeline");
  const scrollRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const view = useView();
  useEffect(() => {
    fullPageMounted = true;
    return () => { fullPageMounted = false; };
  }, []);
  const visible = useDocumentVisible();
  useEffect(() => {
    if (!visible) return;
    let active = true;
    const renew = () => {
      if (!active) return;
      void setUiActive("fullpage", true).catch(() => {});
    };
    renew();
    const timer = window.setInterval(renew, 8000);
    return () => {
      active = false;
      window.clearInterval(timer);
      void setUiActive("fullpage", false).catch(() => {});
    };
  }, [visible]);
  const gamepadLocked = useGamepadLock();
  const staticPage = view.page === "settings" || view.page === "licenses" || view.page === "gamepad";
  const qamSessionPage = view.page === "temperature" || view.page === "flow";
  const summary = useSnapshot(visible);
  const ui = useQamUi(powerApp);
  const telemetry = useTelemetry(powerApp, visible);
  useQamSession(powerApp, visible && qamSessionPage);
  useEffect(() => {
    if (!visible || qamSessionPage) return;
    if (powerApp.getTelemetry().powerInfo === null) {
      void powerApp.refreshPowerInfo(false);
    }
    const timer = window.setInterval(() => {
      void powerApp.refreshPowerInfo(false);
    }, 5000);
    return () => { window.clearInterval(timer); };
  }, [visible, qamSessionPage]);

  useEffect(() => {
    if (!visible || view.page === "gamepad") return;
    const timer = window.setTimeout(() => {
      void warmGamepadDevicesCache();
    }, 150);
    return () => { window.clearTimeout(timer); };
  }, [visible, view.page]);
  useGlobalHidSession(powerApp, visible);
  const resolvePageScroller = useCallback(() => resolveFullPageScroller(scrollRef.current), []);
  useRightStickScroll(powerApp, visible && ui.rightStickScroll && !gamepadLocked, resolvePageScroller);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onFocus = (event: Event) => {
      const target = event.target;
      if (target instanceof Element) scrollFocusedIntoView(scroller, target);
    };
    scroller.addEventListener("focusin", onFocus);
    scroller.addEventListener("vgp_onfocus", onFocus);
    return () => {
      scroller.removeEventListener("focusin", onFocus);
      scroller.removeEventListener("vgp_onfocus", onFocus);
    };
  }, [view.page, view.licenses.entry, view.licenses.document]);

  const isTopLevel = view.page === "timeline" || view.page === "temperature" || view.page === "games" || view.page === "power" || view.page === "flow" || view.page === "gamepad" || view.page === "settings";
  const back = () => {
    if (gamepadLocked) return;
    if (isTopLevel) {
      const reopenQam = view.fromQam;
      exitPowerTimelineRoute(
        FULL_PAGE_ROUTE,
        () => Navigation.NavigateBack(),
        (path) => Navigation.Navigate(path),
        Router as unknown as RouterWindowStoreHost,
      );
      if (reopenQam) {
        updateView({ fromQam: false });
        window.setTimeout(() => {
          Navigation.OpenQuickAccessMenu?.(QuickAccessTab?.Decky ?? 999);
        }, 140);
      }
    } else {
      backPage();
    }
  };
  const backLabel = view.page === "licenses" ? t(view.licenses.document !== null ? "licenses.component" : view.licenses.entry ? "page.licenses" : "page.settings") : view.page === "help" ? t(pageKey[view.helpOrigin]) : view.page === "detail" ? (view.detailOrigin === "timeline" ? t("page.timeline") : t("page.sessions")) : view.page === "sessions" ? t("page.groups") : t("common.steam");
  const section = (page: typeof view.page): "timeline" | "temperature" | "games" | "power" | "gamepad" | "settings" => {
    if (page === "help") return section(view.helpOrigin);
    if (page === "licenses") return "settings";
    if (page === "detail") return view.detailOrigin === "timeline" ? "timeline" : "games";
    if (page === "sessions" || page === "games") return "games";
    if (page === "temperature" || page === "flow") return "temperature";
    if (page === "power" || page === "gamepad" || page === "settings") return page;
    return "timeline";
  };
  const current = section(view.page);
  const destinations = [
    ["timeline", FaChartLine, "page.timeline"],
    ["temperature", FaMicrochip, "page.hardware"],
    ["games", FaGamepad, "page.games"],
    ["power", FaBatteryHalf, "page.power"],
    ["gamepad", FaCrosshairs, "page.gamepad"],
    ["settings", FaCog, "page.settings"],
  ] as const;

  const liveSnap = summary.snapshot ?? telemetry.snapshot;
  const liveSample = liveSnap?.sample ?? null;
  const liveFlow = liveSnap?.power_flow ?? null;
  const livePct = liveSample?.battery_percent ?? telemetry.powerInfo?.battery?.percent ?? null;
  const liveMiniWText = formatRailMiniWatts(liveSample, liveFlow);
  const liveChipC = telemetry.powerInfo?.thermals?.chip_c ?? null;
  const recording = liveSnap?.status === "recording";

  const focusFirstInRight = () => {
    window.requestAnimationFrame(() => {
      const container = scrollRef.current;
      if (!container) return;
      const target = container.querySelector<HTMLElement>(
        '[data-preferred="true"], button:not([disabled]), [tabindex="0"], input:not([disabled]), [role="button"]:not([disabled])',
      );
      if (target) {
        try { target.focus({ preventScroll: true }); } catch { target.focus(); }
      }
    });
  };

  const focusLeftNav = (targetPage: string = current) => {
    window.requestAnimationFrame(() => {
      const btn = navRef.current?.querySelector<HTMLElement>(`button[data-page="${targetPage}"]`);
      if (btn) {
        try { btn.focus({ preventScroll: true }); } catch { btn.focus(); }
      }
    });
  };

  useEffect(() => {
    if (view.focus === "content") focusFirstInRight();
  }, [view.page, view.focus]);

  const leave = (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
    if (gamepadLocked) return;
    back();
  };

  const leaveRight = (event: { preventDefault: () => void; stopPropagation: () => void }) => {
    event.preventDefault();
    event.stopPropagation();
    if (gamepadLocked) return;
    if (isTopLevel) {
      updateView({ focus: "nav" });
      focusLeftNav(current);
    } else {
      backPage();
    }
  };

  const pageInstanceKey = view.page === "licenses" ? `${view.page}:${view.licenses.entry}:${view.licenses.document}` : view.page;

  return <DialogBody className={`pt-fullpage${view.page === "power" ? " pt-power-page" : ""}`} style={{ height: "100%", boxSizing: "border-box", padding: "40px 0", overflow: "hidden" }}>
    <SemanticStyles /><FullPageStyles />
    <Focusable autoFocus flow-children="row" className="pt-page-frame" navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD} onCancel={leave} onCancelActionDescription={t("nav.cancel", { label: backLabel })}>
      <Focusable ref={navRef} className="pt-page-nav" flow-children="column" preferredFocus={view.focus === "nav"} navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD} onCancel={leave}>
        <div className="pt-rail-brand">
          <div className="pt-page-nav-title">{t("common.product")}</div>
          <div className={`pt-rail-rec${recording ? "" : " warn"}`}><i /><span>{liveSnap ? (recording ? t("common.recording") : t("common.notRecording")) : t("common.readingBackend")}</span></div>
          {liveSnap && <div className="pt-rail-quota">{valueText(liveSnap.storage_bytes / 1048576, "MiB", 1)} / {valueText(liveSnap.storage_limit_bytes / 1048576, "MiB", 0)}</div>}
        </div>
        {destinations.map(([page, icon, label]) => <Focusable key={page} preferredFocus={(view.focus === "nav" && current === page) || (page === "games" && view.page === "timeline" && view.focus === "games")}><DialogButtonSecondary data-page={page} className={`pt-compact-button${current === page ? " pt-nav-current" : ""}`} aria-current={current === page ? "page" : undefined} onClick={() => {
          if (page !== view.page) {
            updateView({ page, ...(page === "temperature" ? { hardwareProbe: "overview" } : {}), focus: "content" });
          } else {
            updateView({ focus: "content" });
            focusFirstInRight();
          }
        }}><IconLabel icon={icon}>{t(label)}</IconLabel></DialogButtonSecondary></Focusable>)}
        <div className="pt-rail-spacer" />
        <Focusable>
          <DialogButtonSecondary className="pt-compact-button pt-rail-mini" onClick={() => {
            if (view.page !== "temperature") updateView({ page: "temperature", hardwareProbe: "overview", focus: "content" });
            else { updateView({ focus: "content" }); focusFirstInRight(); }
          }}>
            <div className="pt-rail-mini-top">
              <span className="pt-rail-mini-pct">{livePct != null ? `${Math.round(livePct)}%` : "—"}</span>
              <span className="pt-rail-mini-w">{liveMiniWText}</span>
            </div>
            <div className="pt-rail-mini-bar"><div className="pt-rail-mini-fill" style={{ width: `${Math.max(0, Math.min(100, livePct ?? 0))}%` }} /></div>
            <div className="pt-rail-mini-foot">
              <span>{liveSample ? batteryStateText(liveSample.battery_state) : "—"}</span>
              <span>{fmtTemp(liveChipC, ui.unit)}</span>
            </div>
          </DialogButtonSecondary>
        </Focusable>
      </Focusable>
      <Focusable key={pageInstanceKey} autoFocus={view.focus !== "nav"} className="pt-page-main" flow-children="column" preferredFocus={view.focus !== "nav"} navEntryPreferPosition={NavEntryPositionPreferences.PREFERRED_CHILD} onCancel={leaveRight}>
        <Focusable className="pt-page-header" flow-children="row">
          <div className="pt-page-header-left">
            <span className={`pt-page-dot${dotTone[view.page]}`} aria-hidden="true" />
            <DialogHeader className="pt-page-heading" style={{ marginBottom: 0 }}>{t(pageKey[view.page])}</DialogHeader>
          </div>
          <Focusable className="pt-header-actions" flow-children="row">
            <Focusable preferredFocus={view.focus === "back" && !isTopLevel}><DialogButtonSecondary className="pt-compact-button pt-header-btn" onClick={back}><IconLabel icon={FaChevronLeft}>{t("nav.back", { label: backLabel })}</IconLabel></DialogButtonSecondary></Focusable>
          </Focusable>
        </Focusable>
        <Focusable ref={scrollRef} flow-children="column" className="pt-page-scroll" preferredFocus={view.focus === "content" || (isTopLevel && view.focus === "nav")} onCancel={leaveRight}>
          <div className="pt-page-content">
          {!staticPage && <>
          <PageQueryStatus loading={summary.loading && !summary.snapshot} error={summary.error} retry={summary.refresh} />
          {summary.snapshot && summary.snapshot.status !== "recording" && <div className="pt-query-error" role="alert"><SemanticText role={summary.snapshot.status === "error" ? "error" : "warning"}>{summary.snapshot.status === "error" ? t("common.recordError") : t("common.recordStopped")} · {summary.snapshot.error ?? t("common.backendIdle")}</SemanticText></div>}
          {summary.snapshot?.sample && Date.now() / 1000 - summary.snapshot.sample.timestamp > 10 && <p className="pt-muted"><SemanticText role="warning">{t("common.sampleStale")}</SemanticText></p>}
          </>}
          {view.page === "timeline" && <BatteryTimeline visible={visible} />}
          {(view.page === "temperature" || view.page === "flow") && <TemperaturePage visible={visible} initialProbe={view.page === "flow" ? "usbc" : view.hardwareProbe} />}
          {view.page === "power" && <PowerInfoPage visible={visible} />}
          {(view.page === "games" || view.page === "sessions") && <GameHistory visible={visible} />}
          {view.page === "detail" && <SessionDetail visible={visible} />}
          {view.page === "gamepad" && <GamepadTesterPage visible={visible} />}
          {view.page === "help" && <ExplanationPage />}
          {view.page === "settings" && <SettingsPage visible={visible} />}
          {view.page === "licenses" && <LicensesPage />}

          </div>
        </Focusable>
      </Focusable>
    </Focusable>
  </DialogBody>;
}

export default definePlugin(() => {
  routerHook.addRoute(FULL_PAGE_ROUTE, PowerTimelinePage);
  const cancelHandoff = consumeHotReloadRouteHandoff({
    routePath: FULL_PAGE_ROUTE,
    onRestoreView: ({ page, fromQam }) => {
      updateView({ page: page as ReturnType<typeof getView>["page"], fromQam, focus: "content" });
    },
    fallbackNavigate: typeof Navigation.Navigate === "function" ? (path) => Navigation.Navigate(path) : null,
    router: Router as unknown as RouterWindowStoreHost,
  });
  const listener = addEventListener<[snapshot: Snapshot]>("snapshot_changed", receiveSnapshot);
  const hidListener = addEventListener<[hid: HidLiveState]>("hid_state", powerApp.receiveHid);
  const gamepadListener = addEventListener<[frame: GamepadLiveFrame]>("gamepad_state", receiveGamepadFrame);
  const storageListener = addEventListener<[result: StorageClearResult]>("storage_changed", receiveStorageOperation);
  const stopStorage = startStorageBridge();
  const stopSailing = startSailingBridge();
  return {
    name: "Power Timeline",
    titleView: <div className={staticClasses.Title}>Power Timeline</div>,
    icon: <FaBatteryHalf />,
    content: <QamSummary />,
    onDismount() {
      cancelHandoff();
      const snapView = getView();
      armHotReloadRouteHandoff({
        routePath: FULL_PAGE_ROUTE,
        page: snapView.page,
        fromQam: snapView.fromQam,
        isMounted: fullPageMounted,
        fallbackNavigateBack: typeof Navigation.NavigateBack === "function" ? () => Navigation.NavigateBack() : null,
        fallbackNavigate: typeof Navigation.Navigate === "function" ? (path) => Navigation.Navigate(path) : null,
        router: Router as unknown as RouterWindowStoreHost,
      });
      powerApp.closeAllSessions();
      stopSailing();
      stopStorage();
      removeEventListener("snapshot_changed", listener);
      setGamepadLock(false);
      stopGamepadTesterSession();
      removeEventListener("hid_state", hidListener);
      removeEventListener("gamepad_state", gamepadListener);
      removeEventListener("storage_changed", storageListener);
      routerHook.removeRoute(FULL_PAGE_ROUTE);
    },
  };
});
