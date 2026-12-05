import { DialogButton, Focusable } from "@decky/ui";
import { FanControl } from "./FanControl";
import { PowerFlowChart } from "./PowerFlowChart";
import { ChargeLimit } from "./QamChargeLimit";
import { QamFanCurve } from "./QamFanCurve";
import { t } from "./i18n";
import {
  btLevelSegments,
  fmtTemp,
  formatBytes,
  rssiToBars,
  type FocusLayer,
  type PartId,
  type StageModel,
  type TempUnit,
} from "./qamHardwareState";
import type { HardwareTopology, PowerInfo, Snapshot } from "./types";

type DeepPage = "timeline" | "temperature" | "games" | "flow" | "power" | "settings";

function SignalBars({ dbm }: { dbm: number | null }) {
  const bars = rssiToBars(dbm);
  if (bars === 0) return null;
  return (
    <span className="pt-sig-bars" aria-label={`signal ${bars}/4`}>
      {[1, 2, 3, 4].map((idx) => (
        <i key={idx} className={idx <= bars ? "on" : ""} style={{ height: `${3 + idx * 2}px` }} />
      ))}
    </span>
  );
}

function MicroBattery({
  kind,
  percent,
  level,
}: {
  kind: "percent" | "level" | "none";
  percent: number | null;
  level: string | null;
}) {
  if (kind === "percent" && percent != null) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    return (
      <span className="pt-micro-bat">
        <span className="pt-micro-bat-shell">
          <span className="pt-micro-bat-fill" style={{ width: `${pct}%` }} />
        </span>
        <span className="pt-micro-bat-num">{pct}%</span>
      </span>
    );
  }
  if (kind === "level") {
    const segs = btLevelSegments(level);
    return (
      <span className="pt-micro-bat-segs" aria-label={level ?? ""}>
        {[1, 2, 3, 4].map((idx) => (
          <i key={idx} className={idx <= segs ? "on" : ""} />
        ))}
      </span>
    );
  }
  return <span className="pt-conn-dot" />;
}

function etaText(info: PowerInfo | null, state: string, plugged: boolean): string {
  if (state.toLowerCase() === "full") return t("qam.full");
  const sec = info?.estimate.seconds;
  if (!plugged || state.toLowerCase() !== "charging" || info?.estimate.status !== "available" || sec == null || sec <= 0) {
    return "—";
  }
  const mins = Math.ceil(sec / 60);
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return hrs > 0 ? `${hrs}h ${rem}m` : `${mins}m`;
}

function partTitle(part: PartId): string {
  switch (part) {
    case "battery": return t("qam.partBattery");
    case "fan": return t("fan.title");
    case "apu": return t("qam.partChip");
    case "wifi": return t("qam.partWifi");
    case "nvme": return t("qam.partSsd");
    case "cable": return t("qam.partCable");
    case "charger": return t("qam.partCharger");
    case "dock": return t("qam.partDock");
    case "display": return t("qam.partDisplay");
    case "ext_ssd": return t("qam.partExtStorage");
    case "tf": return t("qam.partTf");
    case "bt": return t("qam.partBt");
  }
}

function deepPageFor(part: PartId): { page: DeepPage; label: string } | null {
  if (part === "battery") return { page: "power", label: t("page.power") };
  if (part === "cable") return { page: "flow", label: t("page.flow") };
  if (part === "apu") return { page: "temperature", label: t("temperature.title") };
  return null;
}

export function QamDetailSheet({
  focus,
  focusLayer,
  unit,
  active,
  model,
  snapshot,
  powerInfo,
  topology,
  onOpenPage,
  onExitDetail,
}: {
  focus: PartId;
  focusLayer: FocusLayer;
  unit: TempUnit;
  active: boolean;
  model: StageModel;
  snapshot: Snapshot | null;
  powerInfo: PowerInfo | null;
  topology: HardwareTopology | null;
  onOpenPage: (page: DeepPage) => void;
  onExitDetail: () => void;
}) {
  const sample = snapshot?.sample ?? null;
  const flow = snapshot?.power_flow ?? null;
  const bat = powerInfo?.battery ?? null;
  const deepLink = deepPageFor(focus);
  const chargingNow = model.plugged && sample?.battery_state === "Charging";

  return (
    <Focusable
      className={`pt-sheet${focusLayer === "DETAIL_FOCUS" ? " in-detail" : ""}`}
      data-sheet-part={focus}
      flow-children="column"
      onCancel={onExitDetail}
    >
      <div className="pt-sh-top">
        <span className="pt-sh-title">{partTitle(focus)}</span>
        <div className="pt-sh-actions">
          {deepLink && (
            <DialogButton
              className="pt-sh-link"
              data-open-page={deepLink.page}
              onClick={() => onOpenPage(deepLink.page)}
            >
              {deepLink.label} →
            </DialogButton>
          )}
        </div>
      </div>

      <div className="pt-sh-body">
        {focus === "battery" && (
          <>
            <div className="pt-kv-grid">
              <div className="pt-kv"><span>{t("qam.temp")}</span><b>{fmtTemp(model.thermals.battery, unit)}</b></div>
              <div className="pt-kv"><span>{t("qam.eta")}</span><b>{etaText(powerInfo, sample?.battery_state ?? "", model.plugged)}</b></div>
              <div className="pt-kv">
                <span>{t("qam.voltageCurrent")}</span>
                <b>
                  {bat?.voltage_v != null ? `${bat.voltage_v.toFixed(2)}V` : "—"}
                  {bat?.current_a != null ? ` · ${bat.current_a.toFixed(2)}A` : ""}
                </b>
              </div>
              <div className="pt-kv">
                <span>{t("qam.healthCycles")}</span>
                <b>
                  {bat?.capacity_ratio_percent != null ? `${bat.capacity_ratio_percent.toFixed(0)}%` : "—"}
                  {bat?.cycle_count != null ? ` · ${bat.cycle_count}` : ""}
                </b>
              </div>
            </div>
            {!model.plugged && flow && (
              <div className="pt-sheet-flow">
                <PowerFlowChart flow={flow} compact />
              </div>
            )}
            <div className="pt-sheet-control">
              <ChargeLimit active={active} percent={model.batteryPct} charging={chargingNow} />
            </div>
          </>
        )}

        {focus === "cable" && (
          <>
            <div className="pt-kv-grid">
              <div className="pt-kv">
                <span>VBUS / IBUS</span>
                <b>
                  {flow?.input_v != null ? `${flow.input_v.toFixed(2)}V` : "—"}
                  {flow?.input_a != null ? ` · ${flow.input_a.toFixed(2)}A` : ""}
                </b>
              </div>
              <div className="pt-kv">
                <span>{t("qam.pdLimit")}</span>
                <b>{model.pdLimitW != null ? `${model.pdLimitW.toFixed(1)}W` : "—"}</b>
              </div>
            </div>
            {flow && (
              <div className="pt-sheet-flow">
                <PowerFlowChart flow={flow} compact />
              </div>
            )}
          </>
        )}

        {focus === "charger" && (
          <>
            <div className="pt-kv-grid">
              <div className="pt-kv">
                <span>{t("qam.pd")}</span>
                <b>
                  {powerInfo?.adapter.voltage_v != null && powerInfo?.adapter.current_a != null
                    ? `${powerInfo.adapter.voltage_v.toFixed(1)}V · ${powerInfo.adapter.current_a.toFixed(2)}A`
                    : "—"}
                </b>
              </div>
              <div className="pt-kv">
                <span>{t("qam.protocol")}</span>
                <b>{(topology?.usb_c.supply_protocol ?? "unknown").toUpperCase()}</b>
              </div>
              <div className="pt-kv">
                <span>{t("qam.liveInput")}</span>
                <b>{model.liveInputW != null ? `${model.liveInputW.toFixed(1)}W` : "—"}</b>
              </div>
              <div className="pt-kv">
                <span>{t("qam.eta")}</span>
                <b>{etaText(powerInfo, sample?.battery_state ?? "", true)}</b>
              </div>
            </div>
            <div className="pt-load-bar">
              <div className="pt-load-fill" style={{ width: `${Math.round(model.chargerLoadRatio * 100)}%` }} />
            </div>
          </>
        )}

        {focus === "fan" && (
          <div className="pt-sheet-control">
            <FanControl active={active}>
              <QamFanCurve
                chip={model.thermals.chip}
                ssd={model.thermals.ssd}
                watts={sample?.apu_w ?? flow?.apu_w ?? null}
                rpm={model.fanRpm || null}
                open={active}
              />
            </FanControl>
          </div>
        )}

        {focus === "apu" && (
          <div className="pt-kv-grid">
            <div className="pt-kv"><span>{t("qam.temp")}</span><b>{fmtTemp(model.thermals.chip, unit)}</b></div>
            <div className="pt-kv"><span>APU</span><b>{sample?.apu_w != null ? `${sample.apu_w.toFixed(1)}W` : "—"}</b></div>
            <div className="pt-kv"><span>CPU / GPU</span><b>{`${sample?.cpu_w != null ? sample.cpu_w.toFixed(1) : "—"} / ${sample?.gpu_w != null ? sample.gpu_w.toFixed(1) : "—"}W`}</b></div>
            <div className="pt-kv">
              <span>{topology?.internal.board.model ?? "Deck"}</span>
              <b>
                {topology?.internal.board.ram_gb ? `${topology.internal.board.ram_gb}GB ` : ""}
                {topology?.internal.board.ram_type ?? ""}
              </b>
            </div>
          </div>
        )}

        {focus === "nvme" && (
          <div className="pt-kv-grid">
            <div className="pt-kv"><span>{t("qam.temp")}</span><b>{fmtTemp(model.thermals.ssd, unit)}</b></div>
            <div className="pt-kv">
              <span>{t("qam.capacity")}</span>
              <b>{`${formatBytes(topology?.internal.nvme.used_bytes)} / ${formatBytes(topology?.internal.nvme.capacity_bytes)}`}</b>
            </div>
            <div className="pt-kv">
              <span>/home</span>
              <b>{formatBytes(topology?.internal.nvme.home_used_bytes)}</b>
            </div>
            <div className="pt-kv">
              <span>PCIe</span>
              <b>
                {topology?.internal.nvme.pcie_gen
                  ? `Gen${topology.internal.nvme.pcie_gen} ×${topology.internal.nvme.pcie_lanes ?? 4}`
                  : "—"}
              </b>
            </div>
            {(topology?.internal.nvme.temp_ctrl_c != null || topology?.internal.nvme.temp_nand_c != null) && (
              <div className="pt-kv pt-kv-wide">
                <span>Ctrl / NAND</span>
                <b>{`${fmtTemp(topology?.internal.nvme.temp_ctrl_c, unit)} / ${fmtTemp(topology?.internal.nvme.temp_nand_c, unit)}`}</b>
              </div>
            )}
          </div>
        )}

        {focus === "wifi" && (
          <div className="pt-kv-grid">
            <div className="pt-kv"><span>{t("qam.temp")}</span><b>{fmtTemp(model.thermals.wifi, unit)}</b></div>
            <div className="pt-kv">
              <span>SSID</span>
              <b>
                {topology?.internal.wifi.ssid ?? "—"}
                <SignalBars dbm={topology?.internal.wifi.signal_dbm ?? null} />
              </b>
            </div>
            <div className="pt-kv">
              <span>{t("qam.link")}</span>
              <b>
                {topology?.internal.wifi.band_ghz ? `${topology.internal.wifi.band_ghz}GHz` : "—"}
                {topology?.internal.wifi.link_mbps ? ` · ${topology.internal.wifi.link_mbps}M` : ""}
              </b>
            </div>
            <div className="pt-kv">
              <span>IPv4</span>
              <b>
                {topology?.internal.wifi.ipv4 ?? "—"}
                {topology?.internal.wifi.is_default_route ? " ★" : ""}
              </b>
            </div>
          </div>
        )}

        {focus === "tf" && topology?.internal.tf_card && (
          <div className="pt-kv-grid">
            <div className="pt-kv"><span>{t("qam.capacity")}</span><b>{`${formatBytes(topology.internal.tf_card.used_bytes)} / ${formatBytes(topology.internal.tf_card.capacity_bytes)}`}</b></div>
            <div className="pt-kv"><span>SSR</span><b>{topology.internal.tf_card.speed_class ?? "—"}</b></div>
            <div className="pt-kv"><span>FS</span><b>{topology.internal.tf_card.fs ?? (topology.internal.tf_card.mounted ? "—" : t("qam.unmounted"))}</b></div>
            <div className="pt-kv"><span>{t("qam.device")}</span><b>{topology.internal.tf_card.name ?? "microSD"}</b></div>
          </div>
        )}

        {focus === "display" && (
          <div className="pt-dev-list">
            {(topology?.usb_c.displays ?? []).map((d) => (
              <div key={d.connector} className="pt-dev-row">
                <span className="pt-dev-name">{d.name ?? t("qam.externalDisplay")}</span>
                <span className="pt-dev-meta">
                  {d.width && d.height ? `${d.width}×${d.height}` : d.connector}
                  {d.refresh_hz ? ` · ${d.refresh_hz}Hz` : ""}
                </span>
              </div>
            ))}
          </div>
        )}

        {focus === "dock" && (
          <div className="pt-dev-list">
            {(topology?.usb_c.peripherals ?? []).map((p) => (
              <div key={p.usb_path} className="pt-dev-row">
                <div className="pt-dev-main">
                  <span className="pt-dev-name">{p.name}</span>
                  <span className="pt-dev-meta">
                    {p.network && `${p.network.iface} ${p.network.link_mbps ?? ""}M${p.network.is_default_route ? " ★" : ""}`}
                    {p.storage && `${formatBytes(p.storage.capacity_bytes)} · ${p.storage.protocol}`}
                    {p.battery && <MicroBattery kind="percent" percent={p.battery.percent} level={null} />}
                    {!p.network && !p.storage && !p.battery && (p.speed_mbps ? `${p.speed_mbps >= 1000 ? `${Math.round(p.speed_mbps / 1000)}G` : `${p.speed_mbps}M`}` : p.category)}
                  </span>
                </div>
                {p.storage && (
                  <div className="pt-micro-disk">
                    <div
                      className={`pt-micro-disk-fill${p.storage.mounted ? "" : " unmounted"}`}
                      style={{
                        width: p.storage.mounted && p.storage.used_bytes != null && p.storage.capacity_bytes > 0
                          ? `${Math.min(100, Math.round((p.storage.used_bytes / p.storage.capacity_bytes) * 100))}%`
                          : "100%",
                      }}
                    />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {focus === "ext_ssd" && (
          <div className="pt-dev-list">
            {(topology?.usb_c.peripherals ?? [])
              .filter((p) => p.category === "storage")
              .map((p) => (
                <div key={p.usb_path} className="pt-dev-row">
                  <div className="pt-dev-main">
                    <span className="pt-dev-name">{p.name}</span>
                    <span className="pt-dev-meta">
                      {p.storage ? `${formatBytes(p.storage.capacity_bytes)} · ${p.storage.mounted ? "" : t("qam.unmounted")}` : ""}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        )}

        {focus === "bt" && (
          <div className="pt-dev-list">
            {(topology?.bluetooth.devices ?? []).map((dev) => (
              <div key={dev.address} className="pt-dev-row">
                <div className="pt-dev-main">
                  <span className="pt-dev-name">{dev.name}</span>
                  <span className="pt-dev-meta">
                    <SignalBars dbm={dev.rssi_dbm} />
                    {dev.audio ? (
                      <span className="pt-audio-meta">
                        {(dev.audio.codec ?? "a2dp").toUpperCase()}
                        {dev.audio.volume_percent != null && (
                          <span className="pt-micro-vol">
                            <span className="pt-micro-vol-fill" style={{ width: `${dev.audio.volume_percent}%` }} />
                          </span>
                        )}
                      </span>
                    ) : (
                      <MicroBattery kind={dev.battery_kind} percent={dev.battery_percent} level={dev.battery_level} />
                    )}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </Focusable>
  );
}
