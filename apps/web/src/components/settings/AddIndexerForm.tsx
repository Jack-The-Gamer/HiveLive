import { useState, type FormEvent } from "react";
import {
  INDEXER_TYPE_LABELS,
  INDEXER_TYPES,
  indexerInputSchema,
  issuesToFields,
  type IndexerInput,
  type IndexerType,
} from "@hivelive/shared";
import { Button, FormAlert, SelectField, TextField } from "../ui";
import { useCreateIndexer } from "../../hooks/useIndexers";
import { api, ApiError } from "../../lib/api";

const HELP: Record<IndexerType, { url: string; urlHint: string; keyHint: string }> = {
  jackett: {
    url: "http://localhost:9117",
    urlHint: "Your Jackett address. HiveLive searches all trackers configured in Jackett.",
    keyHint: "Shown at the top right of the Jackett dashboard.",
  },
  prowlarr: {
    url: "http://localhost:9696",
    urlHint: "Your Prowlarr address. HiveLive searches all indexers configured in Prowlarr.",
    keyHint: "In Prowlarr under Settings → General → Security.",
  },
  torznab: {
    url: "http://localhost:9117/api/v2.0/indexers/example/results/torznab/api",
    urlHint: "The full Torznab endpoint URL, usually ending in /api.",
    keyHint: "The API key for that endpoint.",
  },
};

type TestState = { status: "idle" } | { status: "ok"; latencyMs: number } | { status: "failed"; message: string };

export function AddIndexerForm({ onDone }: { onDone: () => void }) {
  const [type, setType] = useState<IndexerType>("jackett");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [test, setTest] = useState<TestState>({ status: "idle" });
  const [testing, setTesting] = useState(false);
  const create = useCreateIndexer();
  const help = HELP[type];

  function read(form: HTMLFormElement): IndexerInput | null {
    const data = new FormData(form);
    const parsed = indexerInputSchema.safeParse({
      type,
      name: data.get("name") || INDEXER_TYPE_LABELS[type],
      baseUrl: data.get("baseUrl"),
      apiKey: data.get("apiKey"),
    });
    if (!parsed.success) {
      setFields(issuesToFields(parsed.error.issues));
      return null;
    }
    setFields({});
    return parsed.data;
  }

  async function runTest(input: IndexerInput): Promise<boolean> {
    setTesting(true);
    try {
      const res = await api.indexers.test(input);
      setTest({ status: "ok", latencyMs: res.latencyMs });
      return true;
    } catch (err) {
      setTest({ status: "failed", message: err instanceof ApiError ? err.message : "Couldn't reach the server" });
      return false;
    } finally {
      setTesting(false);
    }
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const input = read(e.currentTarget);
    if (!input) return;

    if (submitter?.value === "test") return void runTest(input);
    // Saving tests first, unless the user already chose "Save anyway" after a failed test.
    if (submitter?.value !== "force" && !(await runTest(input))) return;
    create.mutate(input, { onSuccess: onDone });
  }

  return (
    <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
      <h3 className="font-semibold">Add an indexer</h3>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label="Type"
          value={type}
          onChange={(e) => {
            setType(e.target.value as IndexerType);
            setTest({ status: "idle" });
          }}
        >
          {INDEXER_TYPES.map((t) => (
            <option key={t} value={t}>
              {INDEXER_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <TextField label="Name" name="name" placeholder={INDEXER_TYPE_LABELS[type]} error={fields.name} />
      </div>
      <TextField
        label="URL"
        name="baseUrl"
        type="url"
        placeholder={help.url}
        hint={help.urlHint}
        error={fields.baseUrl}
        onChange={() => setTest({ status: "idle" })}
      />
      <TextField
        label="API key"
        name="apiKey"
        type="password"
        autoComplete="off"
        hint={`${help.keyHint} Stored encrypted and never shown again.`}
        error={fields.apiKey}
        onChange={() => setTest({ status: "idle" })}
      />

      {test.status === "ok" && (
        <p role="status" className="text-sm text-emerald-300">
          Connected ({test.latencyMs} ms).
        </p>
      )}
      {test.status === "failed" && <FormAlert>{test.message}</FormAlert>}
      {create.error && <FormAlert>{create.error.message}</FormAlert>}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" value="test" variant="secondary" disabled={testing}>
          {testing ? "Testing…" : "Test connection"}
        </Button>
        {test.status === "failed" ? (
          <Button type="submit" value="force" variant="secondary" disabled={create.isPending}>
            Save anyway
          </Button>
        ) : (
          <Button type="submit" value="save" disabled={testing || create.isPending}>
            {create.isPending ? "Saving…" : "Save"}
          </Button>
        )}
      </div>
    </form>
  );
}
