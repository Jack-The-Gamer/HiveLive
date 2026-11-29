import { Check } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { Logo } from "../components/Logo";
import { AddIndexerForm } from "../components/settings/AddIndexerForm";
import { LibraryFolderForm } from "../components/settings/LibraryFolderForm";
import { TmdbKeyForm } from "../components/settings/MetadataSettings";
import { Button, FormAlert } from "../components/ui";
import { useIndexers } from "../hooks/useIndexers";
import { useAuthStatus } from "../hooks/useAuth";
import { useMetadataSettings } from "../hooks/useLibrary";
import { useFinishFirstRun } from "../hooks/useLibraryFolder";
import { usePageTitle } from "../hooks/usePageTitle";

const STEPS = ["Library folder", "Indexers", "Movie and TV details"] as const;

/**
 * First run (addendum 2, phase E), after the admin account: the library folder, an indexer, the TMDB key, then
 * Search. Every step can be skipped; all of it is in Settings later.
 */
export function WelcomePage() {
  const [step, setStep] = useState(0);
  const finish = useFinishFirstRun();
  const navigate = useNavigate();
  const heading = useRef<HTMLHeadingElement>(null);
  const firstRun = useAuthStatus().data?.firstRun ?? false;
  usePageTitle(`Set up HiveLive: ${STEPS[step]}`);

  // Each step's heading takes focus, so keyboard and screen reader users start at the top of it.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    heading.current?.focus();
  }, [step]);

  function done() {
    finish.mutate(undefined, { onSuccess: () => navigate("/search", { replace: true }) });
  }
  const next = () => (step < STEPS.length - 1 ? setStep(step + 1) : done());
  const back = step > 0 && (
    <Button type="button" variant="ghost" onClick={() => setStep(step - 1)}>
      Back
    </Button>
  );

  // Finished, skipped, or not the admin setting up: Search, where finishing lands too.
  if (!firstRun) return <Navigate to="/search" replace />;

  return (
    <main className="mx-auto max-w-2xl px-4 py-10 sm:py-14">
      <div className="mb-8 flex items-center justify-between gap-4">
        <Logo className="text-2xl" />
        <Button type="button" variant="ghost" onClick={done} disabled={finish.isPending}>
          Skip setup
        </Button>
      </div>

      <ol aria-label="Setup steps" className="mb-6 flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <li className="flex items-center gap-1.5 text-zinc-400">
          <Check className="size-4 text-emerald-400" aria-hidden="true" />
          Admin account<span className="sr-only"> (done)</span>
        </li>
        {STEPS.map((name, i) => (
          <li
            key={name}
            aria-current={i === step ? "step" : undefined}
            className={`flex items-center gap-1.5 ${i === step ? "font-semibold text-amber-300" : i < step ? "text-zinc-400" : "text-zinc-500"}`}
          >
            {i < step ? (
              <Check className="size-4 text-emerald-400" aria-hidden="true" />
            ) : (
              <span aria-hidden="true" className="tabular-nums">
                {i + 2}.
              </span>
            )}
            {name}
            {i < step && <span className="sr-only"> (done)</span>}
          </li>
        ))}
      </ol>

      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-6 shadow-xl sm:p-8">
        {finish.error && <FormAlert>{finish.error.message}</FormAlert>}
        {step === 0 && (
          <Step heading={heading} title="Where should your library go?" intro="Finished downloads are renamed and organized here, in Movies, TV and Anime folders.">
            <LibraryFolderForm submitLabel="Continue" onSaved={next} />
          </Step>
        )}
        {step === 1 && (
          <Step
            heading={heading}
            title="Add your indexers"
            intro="HiveLive comes with no content sources: indexers are the sites it searches, and you choose them. Add a Torznab address, your Prowlarr or Jackett (each covers every indexer set up there), or an indexer plugin."
          >
            <IndexerStep back={back} onNext={next} />
          </Step>
        )}
        {step === 2 && (
          <Step
            heading={heading}
            title="Movie and TV details (optional)"
            intro="Posters, descriptions, ratings, cast and episode names for movies and TV come from TMDB, which needs a free API key: sign up at themoviedb.org, then Settings → API. Anime comes from AniList and needs nothing."
          >
            <MetadataStep back={back} onNext={next} finishing={finish.isPending} />
          </Step>
        )}
      </div>
    </main>
  );
}

function Step({ heading, title, intro, children }: { heading: RefObject<HTMLHeadingElement | null>; title: string; intro: string; children: ReactNode }) {
  return (
    <section aria-labelledby="step-heading" className="space-y-5">
      <div>
        <h1 id="step-heading" ref={heading} tabIndex={-1} className="text-xl font-semibold outline-none">
          {title}
        </h1>
        <p className="mt-1.5 text-sm text-zinc-400">{intro}</p>
      </div>
      {children}
    </section>
  );
}

function IndexerStep({ back, onNext }: { back: ReactNode; onNext: () => void }) {
  const { data: indexers = [], isPending } = useIndexers();
  const [adding, setAdding] = useState<boolean | null>(null);
  // With none yet, the form is open from the start.
  const showForm = adding ?? (!isPending && indexers.length === 0);

  return (
    <div className="space-y-4">
      {indexers.length > 0 && (
        <ul aria-label="Indexers added" className="space-y-1.5">
          {indexers.map((i) => (
            <li key={i.id} className="flex items-center gap-2 text-sm text-zinc-200">
              <Check className="size-4 text-emerald-400" aria-hidden="true" />
              {i.name}
            </li>
          ))}
        </ul>
      )}
      {showForm ? (
        <AddIndexerForm onDone={() => setAdding(false)} />
      ) : (
        <Button type="button" variant="secondary" onClick={() => setAdding(true)}>
          Add {indexers.length > 0 ? "another" : "an"} indexer
        </Button>
      )}
      <p className="text-xs text-zinc-500">
        Indexer plugins are installed in{" "}
        <Link to="/settings" className="underline">
          Settings → Plugins
        </Link>{" "}
        (from a .zip file); then they're offered here and in Settings → Indexers.
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-4">
        <div className="flex gap-2">{back}</div>
        <Button type="button" variant={indexers.length > 0 ? "primary" : "secondary"} onClick={onNext}>
          {indexers.length > 0 ? "Continue" : "Skip for now"}
        </Button>
      </div>
    </div>
  );
}

function MetadataStep({ back, onNext, finishing }: { back: ReactNode; onNext: () => void; finishing: boolean }) {
  const configured = useMetadataSettings().data?.tmdb.configured ?? false;
  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-4 text-sm text-zinc-400">
        <p className="font-medium text-zinc-300">Without a key:</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          <li>movies and TV show placeholder posters, with no descriptions, ratings, cast or episode names;</li>
          <li>Discover shows anime only;</li>
          <li>followed TV shows don't get new-episode alerts.</li>
        </ul>
        <p className="mt-1.5">Searching, downloading and watching all work either way.</p>
      </div>
      <TmdbKeyForm actions={back} />
      <div className="flex justify-end border-t border-zinc-800 pt-4">
        <Button type="button" variant={configured ? "primary" : "secondary"} onClick={onNext} disabled={finishing}>
          {finishing ? "Finishing…" : configured ? "Finish and go to Search" : "Skip and go to Search"}
        </Button>
      </div>
    </div>
  );
}
