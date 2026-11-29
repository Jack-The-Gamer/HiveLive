import type { Prisma, PrismaClient } from "@hivelive/db";

/** A Plugin row (see the Plugin model). */
export interface PluginRow {
  id: string;
  name: string;
  kind: string;
  version: string;
  enabled: boolean;
  manifest: unknown;
  lastError: string | null;
  errorAt: Date | null;
}

/** Where the manager keeps plugin state: Postgres in the app, memory in tests. */
export interface PluginStore {
  get(id: string): Promise<PluginRow | null>;
  /** Sorted by name. */
  all(): Promise<PluginRow[]>;
  /** Insert or update what's on disk; keeps enabled and lastError. New plugins start disabled. */
  save(row: Pick<PluginRow, "id" | "name" | "kind" | "version" | "manifest">): Promise<void>;
  update(id: string, data: Partial<Pick<PluginRow, "enabled" | "lastError" | "errorAt">>): Promise<void>;
  remove(id: string): Promise<void>;
}

export function prismaPluginStore(prisma: PrismaClient): PluginStore {
  return {
    get: (id) => prisma.plugin.findUnique({ where: { id } }),
    all: () => prisma.plugin.findMany({ orderBy: { name: "asc" } }),
    async save(row) {
      const data = { name: row.name, kind: row.kind, version: row.version, manifest: row.manifest as Prisma.InputJsonValue };
      await prisma.plugin.upsert({ where: { id: row.id }, create: { id: row.id, ...data }, update: data });
    },
    async update(id, data) {
      await prisma.plugin.updateMany({ where: { id }, data });
    },
    async remove(id) {
      await prisma.plugin.deleteMany({ where: { id } });
    },
  };
}

export function memoryPluginStore(): PluginStore & { rows: Map<string, PluginRow> } {
  const rows = new Map<string, PluginRow>();
  return {
    rows,
    get: async (id) => (rows.has(id) ? { ...rows.get(id)! } : null),
    all: async () => [...rows.values()].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r })),
    async save(row) {
      const existing = rows.get(row.id);
      rows.set(row.id, { enabled: false, lastError: null, errorAt: null, ...existing, ...row });
    },
    async update(id, data) {
      const existing = rows.get(id);
      if (existing) rows.set(id, { ...existing, ...data });
    },
    async remove(id) {
      rows.delete(id);
    },
  };
}
