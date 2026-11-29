import { Check, Magnet } from "lucide-react";
import { useId, useState } from "react";
import { groupSearchResults, P2P_INDEX_NAME, type EpisodeGroup, type SearchResult, type SearchSort, type SeasonGroup } from "@hivelive/shared";
import { useDownloads } from "../../hooks/useDownloads";
import { usePreviewSupport } from "../../hooks/usePreview";
import { formatAge, formatBytes } from "../../lib/format";
import { Badge } from "../ui";
import { DownloadButton } from "./DownloadButton";
import { StreamButton } from "./StreamButton";

function seederClass(n: number) {
  if (n >= 10) return "text-emerald-400";
  if (n > 0) return "text-zinc-300";
  return "text-zinc-500";
}

function QualityBadge({ quality }: { quality: SearchResult["quality"] }) {
  if (!quality) return null;
  return <Badge tone={quality === "2160p" ? "amber" : "neutral"}>{quality === "2160p" ? "4K" : quality}</Badge>;
}

function CopyMagnet({ result }: { result: SearchResult }) {
  const [copied, setCopied] = useState(false);
  if (!result.magnetUri) return null;
  const copy = async () => {
    await navigator.clipboard.writeText(result.magnetUri!);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex size-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      aria-label={copied ? "Magnet link copied" : `Copy magnet link for ${result.title}`}
      title={copied ? "Copied" : "Copy magnet link"}
    >
      {copied ? <Check className="size-4 text-emerald-400" /> : <Magnet className="size-4" />}
    </button>
  );
}

function SourceName({ name }: { name: string }) {
  if (name === P2P_INDEX_NAME) return <Badge tone="green">P2P Library</Badge>;
  return (
    <span className="truncate" title={name}>
      {name}
    </span>
  );
}

function presence(result: SearchResult): string {
  const listed = result.listedBy;
  if (listed != null && listed > result.seeders) return `${result.seeders} seeding · ${listed} have it`;
  return `${result.seeders} seeding`;
}

export function ResultsList({ results, sort = "seeders" }: { results: SearchResult[]; sort?: SearchSort }) {
  const entries = groupSearchResults(results, sort);
  const { data: downloads } = useDownloads();
  const activeHashes = new Set(downloads?.filter((d) => d.status !== "FAILED").map((d) => d.infoHash));
  const isInDownloads = (r: SearchResult) => r.infoHash !== null && activeHashes.has(r.infoHash);
  const canStream = usePreviewSupport().data?.enabled ?? false;

  return (
    <div className="space-y-4">
      {entries.map((entry) => (
        <MediaEntryCard
          key={entry.key}
          title={entry.title}
          year={entry.year}
          versions={entry.versions}
          seasons={entry.seasons}
          canStream={canStream}
          isInDownloads={isInDownloads}
        />
      ))}
    </div>
  );
}

function MediaEntryCard({
  title,
  year,
  versions,
  seasons,
  canStream,
  isInDownloads,
}: {
  title: string;
  year: number | null;
  versions: SearchResult[];
  seasons: SeasonGroup[];
  canStream: boolean;
  isInDownloads: (result: SearchResult) => boolean;
}) {
  const headingId = useId();
  const versionCount = versions.length + seasons.reduce((sum, season) => sum + season.episodes.reduce((n, episode) => n + episode.versions.length, 0), 0);
  return (
    <article aria-labelledby={headingId} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
      <header className="px-4 py-3">
        <h2 id={headingId} className="text-lg font-semibold tracking-tight">
          {title}
          {year != null && <span className="ml-2 text-base font-normal text-zinc-400">{year}</span>}
        </h2>
        <p className="text-sm text-zinc-400">{entrySummary(seasons, versionCount)}</p>
      </header>
      {versions.length > 0 && (
        <VersionList versions={versions} canStream={canStream} isInDownloads={isInDownloads} />
      )}
      {seasons.map((season) => (
        <SeasonBlock key={season.season} season={season} canStream={canStream} isInDownloads={isInDownloads} />
      ))}
    </article>
  );
}

function entrySummary(seasons: SeasonGroup[], versionCount: number): string {
  const versions = `${versionCount} version${versionCount === 1 ? "" : "s"}`;
  if (seasons.length === 0) return versions;
  const episodeCount = seasons.reduce(
    (sum, season) => sum + season.episodes.filter((episode) => episode.episodes.length > 0).length,
    0,
  );
  const seasonLabel = `${seasons.length} season${seasons.length === 1 ? "" : "s"}`;
  const episodeLabel = episodeCount > 0 ? ` · ${episodeCount} episode${episodeCount === 1 ? "" : "s"}` : "";
  return `${seasonLabel}${episodeLabel} · ${versions}`;
}

function SeasonBlock({
  season,
  canStream,
  isInDownloads,
}: {
  season: SeasonGroup;
  canStream: boolean;
  isInDownloads: (result: SearchResult) => boolean;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="border-t border-zinc-800/80">
      <h3 id={headingId} className="px-4 pt-3 text-sm font-semibold tracking-tight text-zinc-200">
        Season {season.season}
      </h3>
      {season.episodes.map((episode) => (
        <EpisodeBlock key={episode.key} episode={episode} canStream={canStream} isInDownloads={isInDownloads} />
      ))}
    </section>
  );
}

function EpisodeBlock({
  episode,
  canStream,
  isInDownloads,
}: {
  episode: EpisodeGroup;
  canStream: boolean;
  isInDownloads: (result: SearchResult) => boolean;
}) {
  const headingId = useId();
  return (
    <section className="pt-2" aria-labelledby={headingId}>
      <h4 id={headingId} className="px-4 text-sm font-medium text-zinc-400">
        {episode.label}
      </h4>
      <VersionList versions={episode.versions} canStream={canStream} isInDownloads={isInDownloads} />
    </section>
  );
}

function VersionList({
  versions,
  canStream,
  isInDownloads,
}: {
  versions: SearchResult[];
  canStream: boolean;
  isInDownloads: (result: SearchResult) => boolean;
}) {
  return (
    <ul className="border-t border-zinc-800/80">
      {versions.map((result) => (
        <li key={result.id} className="flex flex-col gap-2 border-t border-zinc-800/70 px-4 py-3 first:border-t-0 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <QualityBadge quality={result.quality} />
              <span className="tabular-nums text-zinc-300">{formatBytes(result.sizeBytes)}</span>
              <span className={`tabular-nums ${seederClass(result.seeders)}`}>{presence(result)}</span>
              {result.publishedAt && <span className="text-zinc-400 tabular-nums">{formatAge(result.publishedAt)}</span>}
              <SourceName name={result.indexerName} />
            </div>
            <p className="mt-1 text-sm break-words text-zinc-400">{result.title}</p>
          </div>
          <div className="flex shrink-0 items-center justify-end gap-1">
            <CopyMagnet result={result} />
            {canStream && <StreamButton result={result} />}
            <DownloadButton result={result} inDownloads={isInDownloads(result)} />
          </div>
        </li>
      ))}
    </ul>
  );
}
