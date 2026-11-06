import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { INDEXER_TYPE_LABELS, isPluginType, pluginIdOf, type IndexerType, type IndexerView } from "@hivelive/shared";
import { Button, FormAlert, Switch } from "../ui";
import { useDeleteIndexer, useIndexers, useTestSavedIndexer, useUpdateIndexer } from "../../hooks/useIndexers";
import { AddIndexerForm } from "./AddIndexerForm";

function HealthDot({ indexer }: { indexer: IndexerView }) {
  const { health } = indexer;
  const [color, label] = !indexer.enabled
    ? ["bg-zinc-600", "Disabled"]
    : health.lastError
      ? ["bg-red-500", `Last attempt failed: ${health.lastError}`]
      : health.lastCheckedAt
        ? ["bg-emerald-500", `Working (${health.lastLatencyMs} ms)`]
        : ["bg-zinc-500", "Not checked yet"];
  return <span className={`mt-1.5 size-2 shrink-0 rounded-full ${color}`} title={label} role="img" aria-label={label} />;
}

function IndexerRow({ indexer }: { indexer: IndexerView }) {
  const update = useUpdateIndexer();
  const remove = useDeleteIndexer();
  const test = useTestSavedIndexer();

  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 gap-3">
        <HealthDot indexer={indexer} />
        <div className="min-w-0">
          <p className="font-medium">
            {indexer.name}{" "}
            <span className="text-sm font-normal text-zinc-500">
              · {isPluginType(indexer.type) ? `Plugin: ${pluginIdOf(indexer.type)}` : INDEXER_TYPE_LABELS[indexer.type as IndexerType]}
            </span>
          </p>
          <p className="truncate text-sm text-zinc-500">{indexer.baseUrl}</p>
          {test.isSuccess && <p className="mt-1 text-sm text-emerald-300">Connected ({test.data.latencyMs} ms).</p>}
          {test.isError && <p className="mt-1 text-sm text-red-400">{test.error.message}</p>}
          {!test.isError && indexer.enabled && indexer.health.lastError && !test.isSuccess && (
            <p className="mt-1 text-sm text-red-400">{indexer.health.lastError}</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2 pl-5 sm:pl-0">
        <Button variant="secondary" className="px-3 py-1.5" onClick={() => test.mutate(indexer.id)} disabled={test.isPending}>
          {test.isPending ? "Testing…" : "Test"}
        </Button>
        <Button
          variant="danger"
          className="px-2.5 py-1.5"
          aria-label={`Remove ${indexer.name}`}
          title="Remove"
          disabled={remove.isPending}
          onClick={() => {
            if (window.confirm(`Remove ${indexer.name}? Its API key will be deleted.`)) remove.mutate(indexer.id);
          }}
        >
          <Trash2 className="size-4" />
        </Button>
        <Switch
          checked={indexer.enabled}
          label={indexer.enabled ? `Disable ${indexer.name}` : `Enable ${indexer.name}`}
          disabled={update.isPending}
          onChange={(enabled) => update.mutate({ id: indexer.id, enabled })}
        />
      </div>
    </li>
  );
}

export function IndexerSettings() {
  const { data: indexers, isPending, error } = useIndexers();
  const [adding, setAdding] = useState(false);

  return (
    <section aria-labelledby="indexers-heading" className="space-y-4">
      <div className="flex items-end justify-between gap-4">
        <div>
          <h2 id="indexers-heading" className="text-lg font-semibold">
            Indexers
          </h2>
          <p className="text-sm text-zinc-400">
            Where Search looks. Connect Jackett or Prowlarr to search every tracker you've set up there.
          </p>
        </div>
        {!adding && (
          <Button variant="secondary" className="shrink-0" onClick={() => setAdding(true)}>
            <Plus className="size-4" /> Add
          </Button>
        )}
      </div>

      {adding && <AddIndexerForm onDone={() => setAdding(false)} />}
      {error && <FormAlert>{error.message}</FormAlert>}
      {isPending && <p className="text-sm text-zinc-500">Loading…</p>}

      {indexers && indexers.length > 0 && (
        <ul className="divide-y divide-zinc-800 rounded-xl border border-zinc-800">
          {indexers.map((i) => (
            <IndexerRow key={i.id} indexer={i} />
          ))}
        </ul>
      )}
      {indexers?.length === 0 && !adding && (
        <div className="rounded-xl border border-dashed border-zinc-800 p-6 text-center text-sm text-zinc-400">
          No indexers yet. HiveLive doesn't come with any. Add the ones you use.
        </div>
      )}
    </section>
  );
}
