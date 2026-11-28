import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import {
  EMPTY_P2P_STATUS,
  normalizeIndexTitle,
  P2P_PEER_TTL_MS,
  P2P_SETTINGS_KEY,
  P2P_STATUS_KEY,
  p2pStoredSettingsSchema,
  p2pStoredStatusSchema,
  type P2pHit,
  type P2pMediaType,
  type P2pStoredSettings,
  type P2pStoredStatus,
  type P2pWireEntry,
  type Quality,
  type SearchType,
} from "@hivelive/shared";

export type AnnouncedEntry = P2pWireEntry & { seeding: boolean };

/** Replaces everything this peer had listed. An empty list removes the peer. Entries nobody lists are deleted. */
export async function replacePeerEntries(prisma: PrismaClient, peerId: string, entries: AnnouncedEntry[]): Promise<void> {
  const now = new Date();
  await prisma.$transaction(
    async (tx) => {
      await tx.p2pAnnouncement.deleteMany({ where: { peerId } });
      for (const entry of entries) {
        const { seeding, ...data } = entry;
        const row = { ...data, sizeBytes: BigInt(data.sizeBytes) };
        await tx.p2pEntry.upsert({ where: { infoHash: data.infoHash }, create: row, update: row });
        await tx.p2pAnnouncement.create({ data: { infoHash: data.infoHash, peerId, seeding, lastSeen: now } });
      }
      await tx.p2pEntry.deleteMany({ where: { announcements: { none: {} } } });
    },
    { timeout: 30_000 },
  );
}

/** Titles whose normalized text contains every word. Seeder count is peers who claimed to be seeding recently. */
export async function searchP2pEntries(prisma: PrismaClient, q: string, type: SearchType): Promise<P2pHit[]> {
  const words = normalizeIndexTitle(q).split(" ").filter((word) => word.length > 0).slice(0, 8);
  if (words.length === 0) return [];
  const cutoff = new Date(Date.now() - P2P_PEER_TTL_MS);
  const rows = await prisma.p2pEntry.findMany({
    where: {
      AND: words.map((word) => ({ normalizedTitle: { contains: word } })),
      ...(type === "all" ? {} : { mediaType: type }),
    },
    include: {
      announcements: { where: { seeding: true, lastSeen: { gt: cutoff } }, select: { peerId: true } },
    },
    orderBy: { updatedAt: "desc" },
    take: 200,
  });
  return rows.map((row) => ({
    infoHash: row.infoHash,
    title: row.title,
    normalizedTitle: row.normalizedTitle,
    mediaType: row.mediaType as P2pMediaType,
    year: row.year,
    season: row.season,
    episode: row.episode,
    quality: (row.quality as Quality | null) ?? null,
    language: row.language,
    tmdbId: row.tmdbId,
    sizeBytes: Number(row.sizeBytes),
    metadataHash: row.metadataHash,
    seeders: row.announcements.length,
  }));
}

const DEFAULT_SETTINGS = (peerId: string): P2pStoredSettings => ({
  contribute: false,
  paused: false,
  scope: "all",
  libraryItemIds: [],
  acceptRemote: false,
  coordinatorUrl: null,
  peerId,
});

export interface P2pConfig {
  settings: P2pStoredSettings;
  networkKey: string | null;
  status: P2pStoredStatus;
}

/** Reads the index settings, creating a peer id the first time. The key stays encrypted; `decrypt` opens it. */
export async function loadP2pConfig(prisma: PrismaClient, decrypt: (sealed: string) => string): Promise<P2pConfig> {
  const [settingsRow, statusRow] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key: P2P_SETTINGS_KEY } }),
    prisma.appSetting.findUnique({ where: { key: P2P_STATUS_KEY } }),
  ]);
  let settings = p2pStoredSettingsSchema.safeParse(settingsRow?.value).data;
  if (!settings) {
    settings = DEFAULT_SETTINGS(randomBytes(16).toString("hex"));
    await prisma.appSetting.upsert({
      where: { key: P2P_SETTINGS_KEY },
      create: { key: P2P_SETTINGS_KEY, value: settings },
      update: { value: settings },
    });
    // Lost a race with another create: keep the row that landed.
    const won = p2pStoredSettingsSchema.safeParse(
      (await prisma.appSetting.findUnique({ where: { key: P2P_SETTINGS_KEY } }))?.value,
    ).data;
    if (won) settings = won;
  }
  let networkKey: string | null = null;
  if (settingsRow?.valueEnc) {
    try {
      networkKey = decrypt(settingsRow.valueEnc);
    } catch {
      networkKey = null;
    }
  }
  return { settings, networkKey, status: p2pStoredStatusSchema.safeParse(statusRow?.value).data ?? EMPTY_P2P_STATUS };
}

export async function saveP2pSettings(
  prisma: PrismaClient,
  settings: P2pStoredSettings,
  networkKey: string | null,
  encrypt: (plain: string) => string,
): Promise<void> {
  const valueEnc = networkKey ? encrypt(networkKey) : null;
  await prisma.appSetting.upsert({
    where: { key: P2P_SETTINGS_KEY },
    create: { key: P2P_SETTINGS_KEY, value: settings, valueEnc },
    update: { value: settings, valueEnc },
  });
}

export async function saveP2pStatus(prisma: PrismaClient, status: P2pStoredStatus): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: P2P_STATUS_KEY },
    create: { key: P2P_STATUS_KEY, value: status },
    update: { value: status },
  });
}
