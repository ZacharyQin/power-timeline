import { useMemo, useRef, useState } from "react";
import { FaGamepad } from "react-icons/fa";
import { getGameIcon, rememberGameIcon } from "./backend";
import { getQueryVersion, useDocumentVisible, useQuery, useQueryVersion } from "./data";
import { gameIconSources, gameOverview, presentationAccountId, presentationAppId } from "./gamePresentation";
import { rememberDisplayedIcon } from "./iconCache";

const imageStyle = { objectFit: "contain", flexShrink: 0 } as const;

export function GameIcon({ gameId, svg = false, x = 0, y = 0 }: { gameId: string; svg?: boolean; x?: number; y?: number }) {
  const app = gameOverview(gameId);
  const appId = presentationAppId(gameId);
  const accountId = presentationAccountId();
  const visible = useDocumentVisible();
  const version = useQueryVersion();
  const key = `game-icon:${accountId}:${appId}`;
  const cached = useRef<{ version: number; key: string; revision: string; source: string | null } | null>(null);
  const saved = useQuery<{ source: string | null; cached: boolean; revision?: string }>(key, async () => {
    if (appId === null || accountId === null) return { source: null, cached: false };
    const currentVersion = getQueryVersion();
    const previous = cached.current && cached.current.version === currentVersion && cached.current.key === key
      ? cached.current
      : null;
    const result = await getGameIcon(String(appId), accountId, previous?.revision);
    const source = result.source === undefined ? previous?.source ?? null : result.source;
    if (getQueryVersion() === currentVersion) {
      cached.current = { version: currentVersion, key, revision: result.revision, source };
    }
    return { source, cached: result.cached ?? false, revision: result.revision };
  }, visible && appId !== null && accountId !== null, 0);
  const sources = useMemo(() => gameIconSources(app, saved.data?.source, saved.data?.cached), [gameId, app, app?.icon_hash, app?.icon_data, app?.icon_data_format, app?.rt_custom_image_mtime, saved.data?.source, saved.data?.cached]);
  // Metadata refreshes must not reselect a URL whose error already fired.
  const [failure, setFailure] = useState<{ version: number; key: string; urls: ReadonlySet<string> } | null>(null);
  const source = sources.find(url => failure?.version !== version || failure?.key !== key || !failure.urls.has(url));
  const failed = () => {
    if (!source) return;
    setFailure(previous => ({ version, key, urls: new Set([...(previous?.version === version && previous?.key === key ? previous.urls : []), source]) }));
  };
  const loaded = () => {
    if (appId === null || accountId === null || !source || saved.data?.cached && source === saved.data.source) return;
    void rememberDisplayedIcon(String(appId), accountId, source, rememberGameIcon).catch((error) => console.warn("Power Timeline icon could not be archived", String(error)));
  };
  if (source) {
    return svg
      ? <image key={`${key}:${source}`} className="pt-game-icon" href={source} x={x} y={y} width="18" height="18" aria-hidden="true" onError={failed} onLoad={loaded} />
      : <img key={`${key}:${source}`} className="pt-game-icon" src={source} width="18" height="18" style={imageStyle} alt="" aria-hidden="true" onError={failed} onLoad={loaded} />;
  }
  return <FaGamepad className="pt-game-icon" x={svg ? x : undefined} y={svg ? y : undefined} size={18} aria-hidden="true" />;
}
