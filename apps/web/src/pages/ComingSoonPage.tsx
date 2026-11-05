import type { LucideIcon } from "lucide-react";

/** Placeholder for sections that later roadmap phases fill in (blueprint §14). */
export function ComingSoonPage({
  title,
  icon: Icon,
  description,
  phase,
}: {
  title: string;
  icon: LucideIcon;
  description: string;
  phase: string;
}) {
  return (
    <section className="max-w-2xl">
      <h1 className="text-2xl font-semibold tracking-tight md:text-3xl">{title}</h1>
      <div className="mt-8 rounded-2xl border border-dashed border-zinc-800 p-8 text-center sm:p-12">
        <Icon className="mx-auto size-10 text-zinc-600" aria-hidden="true" />
        <p className="mx-auto mt-4 max-w-md text-zinc-400">{description}</p>
        <p className="mt-4 inline-block rounded-full bg-zinc-800 px-3 py-1 text-xs font-medium text-zinc-300">
          Coming in {phase}
        </p>
      </div>
    </section>
  );
}
