import { BellOff, CheckCircle2, RefreshCw } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { isPluginType, WEBHOOK_TYPES, WEBHOOK_TYPE_LABELS, type WebhookInput, type WebhookType } from "@hivelive/shared";
import { useNotificationPlugins } from "../../hooks/usePlugins";
import { api } from "../../lib/api";
import { useFollowing, useNotificationSettings, useWebhookActions } from "../../hooks/useNotifications";
import { useQueryClient } from "@tanstack/react-query";
import { Button, FormAlert, SelectField, TextField } from "../ui";

const HINTS: Record<WebhookType, string> = {
  discord: "Server Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.",
  ntfy: "A topic URL, e.g. https://ntfy.sh/your-secret-topic or your own ntfy server.",
  json: "HiveLive POSTs { title, body, url } as JSON.",
};

/** Your own notification settings: a webhook, and the shows you follow. Every user has these. */
export function NotificationSettings({ isAdmin }: { isAdmin: boolean }) {
  const { data } = useNotificationSettings();
  const { data: following } = useFollowing();
  const { save, test, remove, checkNow } = useWebhookActions();
  const qc = useQueryClient();
  const [type, setType] = useState<WebhookType | `plugin:${string}`>("discord");
  // Notification plugins an admin enabled appear as more channels, with their own fields.
  const { data: plugins } = useNotificationPlugins();
  const plugin = plugins?.find((p) => `plugin:${p.id}` === type) ?? null;
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  function input(form: HTMLFormElement): WebhookInput {
    const f = new FormData(form);
    if (plugin) {
      const config = Object.fromEntries(plugin.configFields.map((field) => [field.key, String(f.get(`cfg-${field.key}`) ?? "").trim()]));
      return { type: `plugin:${plugin.id}`, config };
    }
    return { type: type as WebhookType, url: String(f.get("url") ?? "").trim() };
  }

  function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setError(null);
    setNote(null);
    save.mutate(input(form), {
      onSuccess: () => {
        form.reset();
        setNote("Saved. A message was sent to check it works.");
      },
      onError: (err) => setError(err.message),
    });
  }

  const unfollow = async (id: string) => {
    await api.notifications.setFollowing(id, false);
    void qc.invalidateQueries({ queryKey: ["notifications", "following"] });
    void qc.invalidateQueries({ queryKey: ["library", "item", id] });
  };

  return (
    <section id="notifications" aria-labelledby="notifications-heading" className="scroll-mt-6 space-y-4">
      <div>
        <h2 id="notifications-heading" className="text-lg font-semibold">
          Notifications
        </h2>
        <p className="text-sm text-zinc-400">
          Follow a show from its page to hear when new episodes air and when they reach your library. They show under the bell, and
          optionally on a webhook. These settings are just for you.
        </p>
      </div>

      <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        {data?.webhook && (
          <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-300">
            <CheckCircle2 className="size-4 text-emerald-400" aria-hidden="true" />
            <span>
              {isPluginType(data.webhook.type) ? (
                <>
                  Sending with <span className="font-medium">{data.webhook.host}</span>
                </>
              ) : (
                <>
                  Sending to {WEBHOOK_TYPE_LABELS[data.webhook.type as WebhookType]} at <span className="font-medium">{data.webhook.host}</span>
                </>
              )}
            </span>
            <Button type="button" variant="ghost" className="ml-auto px-3 py-1.5" disabled={remove.isPending} onClick={() => remove.mutate()}>
              Remove
            </Button>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
          <SelectField
            label="Send to"
            value={type}
            onChange={(e) => {
              setType(e.target.value as WebhookType);
              setError(null);
              setNote(null);
            }}
          >
            {WEBHOOK_TYPES.map((t) => (
              <option key={t} value={t}>
                {WEBHOOK_TYPE_LABELS[t]}
              </option>
            ))}
            {plugins && plugins.length > 0 && (
              <optgroup label="Plugins">
                {plugins.map((p) => (
                  <option key={p.id} value={`plugin:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </SelectField>
          {plugin ? (
            <div className="space-y-4">
              {plugin.description && <p className="text-sm text-zinc-400">{plugin.description}</p>}
              {plugin.configFields.map((field) => (
                <TextField
                  key={`${plugin.id}-${field.key}`}
                  label={field.required ? field.label : `${field.label} (optional)`}
                  name={`cfg-${field.key}`}
                  type={field.type === "secret" ? "password" : field.type === "url" ? "url" : "text"}
                  autoComplete="off"
                  hint={[field.hint, field.type === "secret" ? "Stored encrypted and never shown again." : null].filter(Boolean).join(" ") || undefined}
                />
              ))}
            </div>
          ) : (
            <TextField
              label={data?.webhook ? "Replace with a new URL" : "Webhook URL"}
              name="url"
              type="url"
              autoComplete="off"
              placeholder={type === "ntfy" ? "https://ntfy.sh/…" : "https://…"}
              hint={HINTS[type as WebhookType]}
            />
          )}
        </div>
        {error && <FormAlert>{error}</FormAlert>}
        {note && <p className="text-sm text-emerald-300">{note}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending}>
            {save.isPending ? "Checking…" : "Save"}
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={test.isPending}
            onClick={(e) => {
              setError(null);
              setNote(null);
              test.mutate(input(e.currentTarget.form!), {
                onSuccess: () => setNote("Test message sent."),
                onError: (err) => setError(err.message),
              });
            }}
          >
            Send test
          </Button>
        </div>
      </form>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Shows you follow</h3>
          {isAdmin && (
            <Button
              type="button"
              variant="ghost"
              className="px-3 py-1.5"
              disabled={checkNow.isPending || checkNow.isSuccess}
              onClick={() => checkNow.mutate()}
            >
              <RefreshCw className="size-4" aria-hidden="true" /> {checkNow.isSuccess ? "Checking…" : "Check for new episodes now"}
            </Button>
          )}
        </div>
        {following && following.length > 0 ? (
          <ul className="mt-3 divide-y divide-zinc-800">
            {following.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-2">
                <Link to={`/library/${s.id}`} className="min-w-0 flex-1 truncate text-sm hover:text-amber-300">
                  {s.title}
                </Link>
                <span className="text-xs text-zinc-500">{s.airingStatus === "airing" ? "Airing" : s.airingStatus === "ended" ? "Ended" : s.airingStatus === "upcoming" ? "Upcoming" : "Not checked yet"}</span>
                <button
                  type="button"
                  onClick={() => void unfollow(s.id)}
                  className="rounded p-1.5 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                  aria-label={`Stop following ${s.title}`}
                  title="Stop following"
                >
                  <BellOff className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-zinc-400">None yet. Open a show in the Library and click Follow.</p>
        )}
      </div>
    </section>
  );
}
