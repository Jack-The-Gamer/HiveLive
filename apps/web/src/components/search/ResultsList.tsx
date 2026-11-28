import { Check, Magnet } from "lucide-react";
import { useState } from "react";
import { P2P_INDEX_NAME, type SearchResult } from "@hivelive/shared";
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
      className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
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

export function ResultsList({ results }: { results: SearchResult[] }) {
  const { data: downloads } = useDownloads();
  const activeHashes = new Set(downloads?.filter((d) => d.status !== "FAILED").map((d) => d.infoHash));
  const isInDownloads = (r: SearchResult) => r.infoHash !== null && activeHashes.has(r.infoHash);
  const canStream = usePreviewSupport().data?.enabled ?? false;

  return (
    <>
      {/* Desktop table */}
      {/* table-fixed: the title column takes whatever width the fixed columns leave. */}
      <table className="hidden w-full table-fixed text-sm md:table">
        <thead className="text-left text-xs tracking-wide text-zinc-500 uppercase">
          <tr className="border-b border-zinc-800">
            <th className="py-2 pr-4 font-medium">Title</th>
            <th className="w-32 px-4 py-2 font-medium xl:w-44">Source</th>
            <th className="w-24 px-4 py-2 text-right font-medium">Size</th>
            <th className="w-24 px-4 py-2 text-right font-medium" title="Seeders / leechers">
              S / L
            </th>
            <th className="w-16 px-4 py-2 text-right font-medium">Age</th>
            <th className={`${canStream ? "w-60" : "w-44"} py-2 pl-2`} aria-label="Actions" />
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-800/70">
          {results.map((r) => (
            <tr key={r.id} className="hover:bg-zinc-900/60">
              <td className="py-2.5 pr-4">
                <div className="flex min-w-0 items-center gap-2">
                  <QualityBadge quality={r.quality} />
                  <span className="line-clamp-2 break-words" title={r.title}>
                    {r.title}
                  </span>
                </div>
              </td>
              <td className="px-4 py-2.5 whitespace-nowrap text-zinc-400">
                <SourceName name={r.indexerName} />
              </td>
              <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">{formatBytes(r.sizeBytes)}</td>
              <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                <span className={seederClass(r.seeders)}>{r.seeders}</span>
                <span className="text-zinc-500"> / {r.leechers}</span>
              </td>
              <td className="px-4 py-2.5 text-right whitespace-nowrap text-zinc-400 tabular-nums">{formatAge(r.publishedAt)}</td>
              <td className="py-1 pl-2">
                <div className="flex items-center justify-end gap-1">
                  <CopyMagnet result={r} />
                  {canStream && <StreamButton result={r} />}
                  <DownloadButton result={r} inDownloads={isInDownloads(r)} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* Mobile cards */}
      <ul className="divide-y divide-zinc-800 md:hidden">
        {results.map((r) => (
          <li key={r.id} className="flex gap-2 py-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm break-words">{r.title}</p>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                <QualityBadge quality={r.quality} />
                <span className="tabular-nums">{formatBytes(r.sizeBytes)}</span>
                <span className="tabular-nums">
                  <span className={seederClass(r.seeders)}>{r.seeders}</span> seeders
                </span>
                <span>{formatAge(r.publishedAt)}</span>
                <SourceName name={r.indexerName} />
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1">
              <DownloadButton result={r} inDownloads={isInDownloads(r)} />
              {canStream && <StreamButton result={r} />}
              <CopyMagnet result={r} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
