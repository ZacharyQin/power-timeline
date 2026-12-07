import { PowerScaleLegend } from "./components";
import { t } from "./i18n";

export function ExplanationPage() {
  return <article className="pt-help pt-help-v3" aria-label={t("help.aria")}>
    <style>{`
      .pt-fullpage .pt-help-v3 { container: pt-help / inline-size; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; align-items: start; }
      .pt-fullpage .pt-help-v3 > section {
        display: flex; flex-direction: column; gap: 5px; padding: 9px 11px;
        border-radius: 10px; border: 1px solid var(--pt-border);
        background: linear-gradient(180deg, rgba(255, 255, 255, 0.044), rgba(255, 255, 255, 0.022));
        box-sizing: border-box; min-width: 0;
      }
      .pt-fullpage .pt-help-v3 > section.wide { grid-column: 1 / -1; }
      .pt-fullpage .pt-help-v3 h2 { margin: 0; font-size: 11px; line-height: 15px; font-weight: 750; color: #eef4fa; }
      .pt-fullpage .pt-help-v3 p { margin: 0; font-size: 10px; line-height: 15.5px; color: var(--pt-text-2); overflow-wrap: anywhere; }
      .pt-fullpage .pt-help-v3 .pt-chart-auxiliary {
        margin-top: 2px; padding: 6px 8px; border-radius: 7px;
        background: var(--pt-dark); border: 1px solid rgba(255, 255, 255, 0.07);
        font-size: 9.5px; line-height: 14px;
      }
      @container pt-help (max-width: 580px) {
        .pt-fullpage .pt-help-v3 { grid-template-columns: minmax(0, 1fr); }
        .pt-fullpage .pt-help-v3 > section.wide { grid-column: auto; }
      }
    `}</style>
    <section><h2>{t("help.energyTitle")}</h2><p>{t("help.energy")}</p></section>
    <section><h2>{t("help.systemTitle")}</h2><p>{t("help.system")}</p></section>
    <section><h2>{t("help.processTitle")}</h2><p>{t("help.process")}</p><p>{t("help.processLegend")}</p></section>
    <section><h2>{t("help.coverageTitle")}</h2><p>{t("help.coverage")}</p><p>{t("help.sort")}</p></section>
    <section><h2>{t("help.sleepTitle")}</h2><p>{t("help.sleep")}</p></section>
    <section><h2>{t("help.recordTitle")}</h2><p>{t("help.record")}</p></section>
    <section className="wide"><h2>{t("help.colorTitle")}</h2><p>{t("help.color")}</p><div className="pt-chart-auxiliary"><PowerScaleLegend /></div></section>
  </article>;
}
