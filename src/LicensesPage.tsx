import { DialogButton, Field, Focusable, Navigation, PanelSectionRow } from "@decky/ui";
import { useMemo } from "react";
import { FaChevronRight, FaFileAlt } from "react-icons/fa";
import { getOpenSourceNotices } from "./backend";
import { PageQueryStatus, PageReading } from "./FullPage";
import { useQuery } from "./data";
import { useQamUi } from "./effectRuntime";
import { t, useLocale } from "./i18n";
import { powerApp } from "./liveRuntime";
import { LocaleFlags } from "./LocaleFlags";
import { StorageUsagePanel } from "./StorageUsage";
import { openHelp, updateView, useView } from "./viewState";
import type { LicenseEntry, SourceArchive } from "./types";

const groups = ["project", "bundled", "icons", "host", "artwork"] as const;
const noteKeys = { rebuild: "licenses.rebuildNote", "font-awesome": "licenses.fontAwesomeNote", artwork: "licenses.artworkNote" } as const;

function LicenseRow({ id, title, description, onClick }: { id: string; title: string; description?: string; onClick: () => void }) {
  const view = useView();
  return <PanelSectionRow><Field className="pt-license-row" label={title} description={description}
    icon={<FaFileAlt aria-hidden="true" focusable="false" />} bottomSeparator="none"
    focusable highlightOnFocus preferredFocus={view.focus === id} childrenContainerWidth="min"
    onGamepadFocus={() => { if (view.focus !== id) updateView({ focus: id }); }}
    onOKActionDescription={title} onActivate={onClick} onClick={onClick}>
    <FaChevronRight className="pt-license-chevron" aria-hidden="true" focusable="false" />
  </Field></PanelSectionRow>;
}

export function SettingsPage({ visible }: { visible: boolean }) {
  const locale = useLocale();
  const view = useView();
  const ui = useQamUi(powerApp);
  return <div className="pt-settings pt-settings-v3">
    <style>{`
      .pt-fullpage .pt-settings-v3 { container: pt-set / inline-size; display: grid; grid-template-columns: 1.18fr 1fr; gap: 10px; align-items: start; min-width: 0; }
      .pt-fullpage .pt-settings-col { display: flex; flex-direction: column; gap: 9px; min-width: 0; }
      .pt-fullpage .pt-settings-about { min-width: 0; display: flex; flex-direction: column; gap: 6px; }
      .pt-fullpage button.pt-v3-lic-btn.DialogButton { width: 100% !important; min-height: 0 !important; padding: 6px 8px !important; border-radius: 8px !important; background: rgba(255, 255, 255, 0.036); border: 1px solid rgba(255, 255, 255, 0.085); display: flex !important; align-items: center !important; justify-content: space-between !important; gap: 8px; }
      .pt-fullpage button.pt-v3-lic-btn.DialogButton:is(:hover, .gpfocus, :focus-visible) { background: rgba(255, 255, 255, 0.09) !important; border-color: rgba(255, 255, 255, 0.36) !important; }
      @container pt-set (max-width: 580px) {
        .pt-fullpage .pt-settings-v3 { grid-template-columns: minmax(0, 1fr); }
      }
    `}</style>

    <StorageUsagePanel visible={visible} />

    <div className="pt-settings-col">
      <section className="pt-v3-card" aria-label={t("lang.row")}>
        <div className="pt-v3-head">
          <span className="pt-v3-title">{t("lang.row")}</span>
          <span className="pt-v3-tag mint">{locale}</span>
        </div>
        <LocaleFlags />
      </section>

      <section className="pt-v3-card" aria-label={t("settings.tempUnit")}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <span className="pt-v3-title">{t("settings.tempUnit")}</span>
          <Focusable className="pt-v3-seg" flow-children="row">
            <Focusable><DialogButton className={`pt-compact-button${ui.unit === "C" ? " on" : ""}`} aria-pressed={ui.unit === "C"} onClick={() => { if (ui.unit !== "C") powerApp.toggleUnit(); }}>°C</DialogButton></Focusable>
            <Focusable><DialogButton className={`pt-compact-button${ui.unit === "F" ? " on" : ""}`} aria-pressed={ui.unit === "F"} onClick={() => { if (ui.unit !== "F") powerApp.toggleUnit(); }}>°F</DialogButton></Focusable>
          </Focusable>
        </div>
      </section>

      <section className="pt-v3-card pt-settings-about" aria-label={t("page.licenses")}>
        <Focusable preferredFocus={view.focus === "licenses"}>
          <DialogButton
            className="pt-license-row pt-v3-lic-btn"
            onClick={() => updateView({ page: "licenses", focus: view.focusByPage.licenses })}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
              <FaFileAlt style={{ color: "var(--pt-cyan)", flexShrink: 0 }} size={12} aria-hidden="true" />
              <div style={{ minWidth: 0, textAlign: "left" }}>
                <div style={{ fontSize: 11, fontWeight: 750, color: "#eef4fa", lineHeight: 1.2 }}>{t("page.licenses")}</div>
                <div style={{ fontSize: 8.8, color: "var(--pt-muted)", marginTop: 1 }}>{t("licenses.offline")}</div>
              </div>
            </div>
            <FaChevronRight className="pt-license-chevron" size={10} style={{ color: "var(--pt-muted)", flexShrink: 0 }} aria-hidden="true" />
          </DialogButton>
        </Focusable>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingTop: 6, borderTop: "1px solid var(--pt-border)" }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 750, color: "#dbe5f0" }}>{t("common.product")}</div>
            <div style={{ fontSize: 8.5, color: "var(--pt-muted)" }}>Rust Core · SQLite</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Focusable><DialogButton className="pt-compact-button" style={{ minHeight: 24, padding: "2px 8px", fontSize: 9.5 }} onClick={openHelp}>{t("common.helpLink")}</DialogButton></Focusable>
            <span className="pt-v3-tag mint">{t("settings.running")}</span>
          </div>
        </div>
      </section>
    </div>
  </div>;
}

// Bound focus nodes without changing or translating the original document text.
function textChunks(text: string) {
  const parts: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 600, text.length);
    if (end < text.length) {
      const space = Math.max(text.lastIndexOf(" ", end), text.lastIndexOf("\n", end));
      if (space > start) end = space + 1;
    }
    parts.push(text.slice(start, end));
    start = end;
  }
  return parts;
}

function LicenseDocument({ title, text, component }: { title: string; text: string; component: string }) {
  const view = useView();
  const chunks = useMemo(() => textChunks(text), [text]);
  return <section className="pt-license-reader">
    <h2 className="pt-section-title">{component} · {title}</h2>
    <div className="pt-license-text" aria-label={t("licenses.fullText")}>
      {chunks.map((chunk, index) => <Field key={index} className="pt-license-paragraph"
        label={<span className="pt-license-paragraph-text">{chunk}</span>} focusable highlightOnFocus={false}
        bottomSeparator="none" preferredFocus={view.focus === `license-paragraph-${index}`}
        onGamepadFocus={() => { const focus = `license-paragraph-${index}`; if (view.focus !== focus) updateView({ focus }); }} />)}
    </div>
  </section>;
}

function LicenseContent({ entries, sourceArchive }: { entries: LicenseEntry[]; sourceArchive?: SourceArchive }) {
  const view = useView();
  const entry = entries.find(item => item.id === view.licenses.entry);
  if (view.licenses.entry && !entry) return <p role="alert">{t("licenses.missing")}</p>;
  if (entry) {
    const selected = view.licenses.document;
    const document = selected === null ? null : entry.documents[selected];
    if (selected !== null && !document) return <p role="alert">{t("licenses.missing")}</p>;
    if (document) return <LicenseDocument title={document.title} text={document.text} component={entry.name} />;
    return <section className="pt-license-details">
      <h2 className="pt-section-title">{entry.name}</h2>
      <PageReading label={t("licenses.license")}>{entry.license}</PageReading>
      <PageReading label={t(entry.host && entry.version ? "licenses.apiVersion" : "licenses.version")}>{entry.version ?? t("licenses.hostVersion")}</PageReading>
      {entry.host && entry.version && <p className="pt-muted">{t("licenses.hostVersion")}</p>}
      <PageReading label={t("licenses.attribution")} layout="below"><span style={{ whiteSpace: "pre-wrap" }}>{entry.attribution}</span></PageReading>
      {entry.note && <p className="pt-muted">{t(noteKeys[entry.note])}</p>}
      <LicenseRow id="license-source" title={t("licenses.source")} description={entry.source}
        onClick={() => Navigation.NavigateToExternalWeb(entry.source)} />
      {sourceArchive && (entry.id === "project" || entry.note === "rebuild") && <LicenseRow
        id="license-matching-source" title={t("licenses.matchingSource")} description={sourceArchive.name}
        onClick={() => Navigation.NavigateToExternalWeb(sourceArchive.url)} />}
      <h2 className="pt-section-title">{t("licenses.documents")}</h2>
      {entry.documents.map((doc, index) => <LicenseRow key={index} id={`license-document-${index}`} title={doc.title}
        description={t("licenses.read")} onClick={() => updateView({ licenses: { ...view.licenses, document: index }, focus: "license-paragraph-0" })} />)}
    </section>;
  }
  return <div className="pt-license-list">{groups.map(group => {
    const items = entries.filter(item => item.group === group);
    if (!items.length) return null;
    return <section key={group} aria-label={t(`licenses.${group}`)}>
      <h2 className="pt-section-title">{t(`licenses.${group}`)}</h2>
      {items.map(item => <LicenseRow key={item.id} id={`license-entry-${item.id}`} title={item.name}
        description={`${item.license} · ${item.host ? t("licenses.hostVersion") : item.version ?? ""}`}
        onClick={() => updateView({ licenses: { entry: item.id, document: null }, focus: "license-document-0" })} />)}
    </section>;
  })}</div>;
}

export function LicensesPage() {
  const query = useQuery("open-source-notices", getOpenSourceNotices, true, 0);
  return <div className="pt-licenses">
    <style>{`
      .pt-licenses { min-width: 0; }
      .pt-license-list > section { margin-bottom: 16px; }
      .pt-licenses .pt-section-title { margin-top: 16px; margin-bottom: 8px; }
      .pt-licenses .pt-license-paragraph { min-height: 0; padding: 0; margin: 0; border: 0; background: none; }
      .pt-license-paragraph-text { display: block; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; text-transform: none; }
      .pt-license-details .pt-reading-value { min-width: 0; overflow-wrap: anywhere; }
    `}</style>
    <PageQueryStatus loading={query.loading && !query.data} error={query.error} retry={query.refresh} />
    {query.data && <LicenseContent entries={query.data.entries} sourceArchive={query.data.sourceArchive} />}
  </div>;
}
