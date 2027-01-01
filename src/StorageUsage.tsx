import { ConfirmModal, DialogButtonSecondary, Focusable, showModal } from "@decky/ui";
import { useRef, useState, useSyncExternalStore } from "react";
import { FaChevronDown, FaChevronUp, FaDatabase, FaTrashAlt } from "react-icons/fa";
import { getStorageUsage } from "./backend";
import { IconLabel } from "./components";
import { useQuery } from "./data";
import { numberLocale, t } from "./i18n";
import { storageOperations } from "./storageBridge";
import type { StorageCategory } from "./types";

const colors: Record<StorageCategory, string> = { history: "#60a5fa", health: "#4ade80", icons: "#c084fc", backups: "#fbbf24", settings: "#94a3b8" };

export function storageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes >= 1073741824 ? "GiB" : bytes >= 1048576 ? "MiB" : "KiB";
  const scale = unit === "GiB" ? 1073741824 : unit === "MiB" ? 1048576 : 1024;
  return `${(bytes / scale).toLocaleString(numberLocale(), { maximumFractionDigits: 2 })} ${unit}`;
}

function storagePercent(percent: number) {
  return percent > 0 && percent < 0.01 ? "<0.01%" : `${percent.toLocaleString(numberLocale(), { maximumFractionDigits: 2 })}%`;
}

export function StorageUsagePanel({ visible }: { visible: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const operation = useSyncExternalStore(storageOperations.subscribe, storageOperations.snapshot);
  const executing = useRef(false);
  const query = useQuery("storage-usage", getStorageUsage, visible, 5000);
  const blocked = busy || operation.pending !== null;
  const error = operation.unknown ? t("storage.reconcileUnknown") : operation.error
    ? t("storage.reconcileError", { error: operation.error }) : operation.result && operation.result.state !== "pending" && operation.result.state !== "completed"
    ? t("storage.incomplete", { error: operation.result.error ?? "" }) : submitError;
  const message = operation.result?.state === "completed" && !operation.pending && !error ? t("storage.cleared") : null;
  const hasAttention = Boolean(query.error || blocked || operation.pending || error || message);
  const showDetails = expanded || hasAttention;

  const remove = async (category: StorageCategory | "all") => {
    if (executing.current || operation.pending) return;
    executing.current = true;
    setBusy(true); setSubmitError(null);
    try {
      await storageOperations.run(category);
      query.refresh();
    } catch (failure) {
      setSubmitError(failure instanceof Error ? failure.message : String(failure));
      query.refresh();
    } finally {
      executing.current = false;
      setBusy(false);
    }
  };
  const confirm = (category: StorageCategory | "all") => {
    if (executing.current || operation.pending) return;
    setSubmitError(null);
    showModal(<ConfirmModal strTitle={t("storage.confirm", { item: t(`storage.${category}`) })}
      strDescription={t(`storage.confirm.${category}`)} strOKButtonText={t("storage.clear")}
      strCancelButtonText={t("storage.cancel")} bDestructiveWarning
      onOK={() => { void remove(category); }} />);
  };
  return <section className="pt-storage pt-storage-card" aria-labelledby="pt-storage-title" aria-busy={busy}>
    <style>{`
      .pt-storage { box-sizing: border-box; min-width: 0; font-size: 13px; }
      .pt-storage-card { padding: 9px 11px; border: 1px solid var(--pt-border); border-radius: 10px; background: linear-gradient(180deg, rgba(255,255,255,0.038), rgba(255,255,255,0.018)); }
      .pt-storage-head, .pt-storage-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px 10px; }
      .pt-storage-head-left, .pt-storage-head-right { display: flex; align-items: center; gap: 6px; min-width: 0; }
      .pt-storage-title { margin: 0; font-size: 10.5px; line-height: 15px; font-weight: 750; color: #dde6f0; }
      .pt-storage-total { font-size: 9.8px; line-height: 15px; font-weight: 750; font-variant-numeric: tabular-nums; padding: 1.5px 7px; border-radius: 99px; background: rgba(98,217,245,0.12); border: 1px solid rgba(98,217,245,0.34); color: #75def6; }
      .pt-storage-list { display: flex; flex-direction: column; margin-top: 4px; }
      .pt-storage-row { padding: 5.5px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 10px; }
      .pt-storage-row:last-child { border-bottom: 0; }
      .pt-storage-label { display: flex; align-items: center; gap: 7px; flex: 1 1 130px; color: #e3ecf5; font-weight: 650; }
      .pt-storage-dot { width: 7.5px; height: 7.5px; border-radius: 2.5px; flex: 0 0 7.5px; }
      .pt-storage-amount { font-variant-numeric: tabular-nums; white-space: nowrap; font-size: 9.6px; color: #9fb0c4; }
      .pt-storage-bar { display: flex; height: 5px; border-radius: 99px; overflow: hidden; background: rgba(255,255,255,0.07); margin: 7px 0 0; gap: 1.5px; }
      .pt-storage-bar span { height: 100%; border-radius: 99px; }
      .pt-fullpage button.pt-storage-toggle-btn.DialogButton { min-height: 20px !important; padding: 2px 7px !important; font-size: 8.5px !important; border-radius: 6px !important; }
      .pt-fullpage .pt-storage button.pt-storage-clear-item.DialogButton { display: inline-flex !important; align-items: center; justify-content: center; width: 25px !important; min-width: 25px !important; min-height: 25px !important; height: 25px !important; padding: 4px !important; font-size: 10.5px !important; line-height: 15px !important; margin: 0 !important; border-color: rgba(242,143,143,0.28); background: rgba(242,143,143,0.08) !important; color: #f6a4a4 !important; }
      .pt-fullpage .pt-page-frame .pt-storage button.pt-storage-clear-item.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(242,143,143,0.2) !important; border-color: rgba(123, 220, 197, 0.85) !important; box-shadow: 0 0 0 1.5px rgba(123, 220, 197, 0.45) !important; color: #fff !important; }
      .pt-storage-actions { display: flex; justify-content: flex-end; margin-top: 7px; padding-top: 7px; border-top: 1px solid rgba(255,255,255,0.06); }
      .pt-storage .pt-storage-error { overflow-wrap: anywhere; color: #fca5a5; margin-top: 6px; font-size: 9.2px; }
      .pt-storage .pt-storage-message { margin: 6px 0 0; font-size: 9.2px; }
    `}</style>
    <header className="pt-storage-head">
      <div className="pt-storage-head-left">
        <h2 id="pt-storage-title" className="pt-storage-title"><IconLabel icon={FaDatabase}>{t("storage.details")}</IconLabel></h2>
        {query.data && <span className="pt-storage-total" aria-label={t("storage.total", { size: storageSize(query.data.total_bytes) })}>{storageSize(query.data.total_bytes)}</span>}
      </div>
      <div className="pt-storage-head-right">
        <Focusable>
          <DialogButtonSecondary
            className="pt-compact-button pt-storage-toggle-btn"
            aria-expanded={showDetails}
            data-storage-expand="1"
            onClick={() => setExpanded((prev) => !prev)}
          >
            {showDetails ? <FaChevronUp size={8} aria-hidden="true" /> : <FaChevronDown size={8} aria-hidden="true" />}
            <span style={{ marginLeft: 4 }}>{showDetails ? t("storage.collapse") : t("storage.manage")}</span>
          </DialogButtonSecondary>
        </Focusable>
      </div>
    </header>
    {query.data && (
      <div className="pt-storage-bar" aria-hidden="true">
        {query.data.categories.map((item) => <span key={item.id} style={{ width: `${item.percent}%`, background: colors[item.id] }} />)}
      </div>
    )}
    {showDetails && (
      <div id="pt-storage-details">
        {query.error && <div className="pt-storage-error" role="alert">{query.error}<Focusable><DialogButtonSecondary className="pt-compact-button" onClick={() => { setExpanded(true); query.refresh(); }}>{t("common.retry")}</DialogButtonSecondary></Focusable></div>}
        {!query.data && query.loading && <p role="status">{t("common.loading")}</p>}
        {query.data && <>
          <Focusable className="pt-storage-list" flow-children="column">{query.data.categories.map((item) => <Focusable key={item.id} className="pt-storage-row" flow-children="row">
            <span className="pt-storage-label"><i className="pt-storage-dot" style={{ background: colors[item.id] }} aria-hidden="true" />{t(`storage.${item.id}`)}</span>
            <span className="pt-storage-amount" title={`${item.bytes.toLocaleString(numberLocale())} B`}>{storageSize(item.bytes)} · {storagePercent(item.percent)}</span>
            <Focusable><DialogButtonSecondary className="pt-compact-button pt-storage-clear-item" disabled={blocked} aria-label={t("storage.clearItem", { item: t(`storage.${item.id}`) })} onClick={() => confirm(item.id)}><FaTrashAlt aria-hidden="true" focusable="false" /></DialogButtonSecondary></Focusable>
          </Focusable>)}</Focusable>
          <Focusable className="pt-storage-actions" flow-children="row">
            <Focusable><DialogButtonSecondary className="pt-compact-button" disabled={blocked} onClick={() => confirm("all")}><IconLabel icon={FaTrashAlt}>{t("storage.clearAll")}</IconLabel></DialogButtonSecondary></Focusable>
          </Focusable>
        </>}
        {blocked && <p role="status">{busy ? t("storage.clearing") : t("storage.pending")}</p>}
        {operation.pending && <Focusable flow-children="row">
          <Focusable><DialogButtonSecondary className="pt-compact-button" onClick={() => { void storageOperations.reconcile(); }}>{t("storage.reconcile")}</DialogButtonSecondary></Focusable>
          {operation.unknown && <Focusable><DialogButtonSecondary className="pt-compact-button" onClick={() => {
            const pending = operation.pending;
            if (!pending) return;
            showModal(<ConfirmModal strTitle={t("storage.abandon")} strDescription={t("storage.abandonConfirm")}
              strOKButtonText={t("storage.abandon")} strCancelButtonText={t("storage.cancel")}
              onOK={() => storageOperations.abandon(pending.operation_id)} />);
          }}>{t("storage.abandon")}</DialogButtonSecondary></Focusable>}
        </Focusable>}
        {error && <p className="pt-storage-error" role="alert">{error}</p>}
        {message && <p className="pt-storage-message" role="status">{message}</p>}
      </div>
    )}
  </section>;
}
