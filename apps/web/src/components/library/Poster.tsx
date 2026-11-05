import { Clapperboard } from "lucide-react";

/** Stable hue per title, so placeholder posters are distinguishable until real art arrives (Phase 2). */
function hueFor(text: string): number {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return h;
}

export function Poster({
  title,
  year,
  posterUrl,
  className = "",
}: {
  title: string;
  year: number | null;
  posterUrl: string | null;
  className?: string;
}) {
  if (posterUrl) {
    return <img src={posterUrl} alt="" className={`aspect-[2/3] w-full rounded-xl object-cover ${className}`} />;
  }
  const hue = hueFor(title);
  return (
    <div
      aria-hidden="true"
      className={`relative flex aspect-[2/3] w-full flex-col justify-end overflow-hidden rounded-xl p-3 ${className}`}
      style={{ background: `linear-gradient(160deg, hsl(${hue} 45% 28%), hsl(${(hue + 40) % 360} 50% 12%))` }}
    >
      <Clapperboard className="absolute top-3 right-3 size-5 text-white/25" />
      <p className="line-clamp-3 text-sm leading-tight font-semibold text-white/90">{title}</p>
      {year && <p className="mt-1 text-xs text-white/60">{year}</p>}
    </div>
  );
}
