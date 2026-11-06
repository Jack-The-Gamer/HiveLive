import { useState } from "react";
import { Link, useNavigate } from "react-router";
import type { DiscoverItem } from "@hivelive/shared";
import { ContinueWatchingRow } from "../components/discover/ContinueWatchingRow";
import { HeroCarousel } from "../components/discover/HeroCarousel";
import { MediaRow } from "../components/discover/MediaRow";
import { QuickLook } from "../components/discover/QuickLook";
import { FormAlert } from "../components/ui";
import { useCurrentUser } from "../hooks/useAuth";
import { useDiscover, useRecommended } from "../hooks/useDiscover";
import { usePageTitle } from "../hooks/usePageTitle";

export function DiscoverPage() {
  usePageTitle("Discover");
  const { data, isPending, error } = useDiscover();
  // Loaded separately, so trending isn't held up by recommendation lookups.
  const { data: recommended } = useRecommended();
  const { data: user } = useCurrentUser();
  const navigate = useNavigate();
  const [selected, setSelected] = useState<DiscoverItem | null>(null);

  // Library titles open their own page; everything else gets a quick look.
  const select = (item: DiscoverItem) =>
    item.provider === "library" && item.libraryItemId ? navigate(`/library/${item.libraryItemId}`) : setSelected(item);

  if (isPending) return <p className="text-sm text-zinc-500">Loading…</p>;
  if (error || !data) return <FormAlert>{error?.message ?? "Couldn't load Discover"}</FormAlert>;

  const needsKey = data.rows.some((r) => r.needsTmdbKey);

  return (
    <div className="space-y-10">
      {data.hero.length > 0 ? (
        <HeroCarousel items={data.hero} onMoreInfo={setSelected} />
      ) : (
        <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">Discover</h1>
      )}

      <ContinueWatchingRow />

      {recommended?.rows.map((row) => <MediaRow key={row.id} title={row.title} items={row.items} onSelect={select} />)}

      {needsKey && (
        <div className="rounded-xl border border-dashed border-zinc-800 p-5 text-sm text-zinc-400">
          Trending movies and TV need a free TMDB API key.{" "}
          {user?.role === "ADMIN" ? (
            <Link to="/settings" className="font-medium text-amber-300 hover:underline">
              Add one in Settings → Metadata
            </Link>
          ) : (
            "Ask your admin to add one."
          )}
        </div>
      )}

      {data.rows.map((row) =>
        row.items.length > 0 ? (
          <MediaRow key={row.id} title={row.title} items={row.items} onSelect={select} />
        ) : row.error ? (
          <section key={row.id} className="space-y-2">
            <h2 className="text-lg font-semibold">{row.title}</h2>
            <p className="text-sm text-red-400">{row.error}</p>
          </section>
        ) : null,
      )}

      <QuickLook item={selected} onClose={() => setSelected(null)} />
    </div>
  );
}
