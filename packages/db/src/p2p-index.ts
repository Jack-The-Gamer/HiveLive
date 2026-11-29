import type { PrismaClient } from "@prisma/client";
import { createIndexIdentity, identityFromPkcs8 } from "@hivelive/shared/node";
import {
  EMPTY_P2P_STATUS,
  normalizeIndexTitle,
  P2P_PEER_TTL_MS,
  P2P_SETTINGS_KEY,
  P2P_STATUS_KEY,
  P2P_STORED_CAP,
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
  await trimStoredEntries(prisma);
}

const BAD_PLAYS_KEY = "p2p-bad-plays";
const BAD_PLAYS_CAP = 200;

/** Infohashes this install played that didn't match the listing. Local only. */
export async function loadBadPlays(prisma: PrismaClient): Promise<Set<string>> {
  const row = await prisma.appSetting.findUnique({ where: { key: BAD_PLAYS_KEY } });
  const value = row?.value as { infoHashes?: unknown } | null;
  const list = Array.isArray(value?.infoHashes) ? value.infoHashes : [];
  return new Set(list.filter((hash): hash is string => typeof hash === "string").map((hash) => hash.toLowerCase()));
}

/** Remembers one infohash here. The oldest memories are dropped past the cap. Nothing is published. */
export async function rememberBadPlay(prisma: PrismaClient, infoHash: string): Promise<void> {
  const hashes = [...(await loadBadPlays(prisma))];
  const id = infoHash.toLowerCase();
  if (hashes.includes(id)) return;
  hashes.push(id);
  const kept = hashes.slice(-BAD_PLAYS_CAP);
  await prisma.appSetting.upsert({
    where: { key: BAD_PLAYS_KEY },
    create: { key: BAD_PLAYS_KEY, value: { infoHashes: kept } },
    update: { value: { infoHashes: kept } },
  });
}

/**
 * Keeps at most `cap` listings. The ones whose newest announcement is oldest go first,
 * so a listing that already expired is dropped before one still being repeated.
 */
export async function trimStoredEntries(prisma: PrismaClient, cap = P2P_STORED_CAP): Promise<void> {
  const count = await prisma.p2pEntry.count();
  if (count <= cap) return;
  const oldest = await prisma.$queryRaw<{ infoHash: string }[]>`
    SELECT "infoHash" FROM "P2pAnnouncement"
    GROUP BY "infoHash"
    ORDER BY MAX("lastSeen") ASC
    LIMIT ${count - cap}
  `;
  if (oldest.length === 0) return;
  await prisma.p2pEntry.deleteMany({ where: { infoHash: { in: oldest.map((row) => row.infoHash) } } });
}

/** Titles whose normalized text contains every word. Seeders are peers seeding; listedBy counts every peer who still lists it. */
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
      announcements: { where: { lastSeen: { gt: cutoff } }, select: { seeding: true } },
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
    seeders: row.announcements.filter((announcement) => announcement.seeding).length,
    listedBy: row.announcements.length,
  }));
}

const DEFAULT_SETTINGS = (peerId: string): P2pStoredSettings => ({
  contribute: false,
  paused: false,
  scope: "all",
  libraryItemIds: [],
  peerId,
});

export interface P2pConfig {
  settings: P2pStoredSettings;
  status: P2pStoredStatus;
}

/** Reads the index settings, creating a peer id the first time. Older rows may still carry a private-network key; it is ignored. */
export async function loadP2pConfig(prisma: PrismaClient): Promise<P2pConfig> {
  const [settingsRow, statusRow] = await Promise.all([
    prisma.appSetting.findUnique({ where: { key: P2P_SETTINGS_KEY } }),
    prisma.appSetting.findUnique({ where: { key: P2P_STATUS_KEY } }),
  ]);
  let settings = p2pStoredSettingsSchema.safeParse(settingsRow?.value).data;
  if (!settings) {
    const created = createIndexIdentity();
    settings = { ...DEFAULT_SETTINGS(created.peerId), indexKey: created.pkcs8 };
    await prisma.appSetting.upsert({
      where: { key: P2P_SETTINGS_KEY },
      create: { key: P2P_SETTINGS_KEY, value: settings, valueEnc: null },
      update: { value: settings, valueEnc: null },
    });
    // Lost a race with another create: keep the row that landed.
    const won = p2pStoredSettingsSchema.safeParse(
      (await prisma.appSetting.findUnique({ where: { key: P2P_SETTINGS_KEY } }))?.value,
    ).data;
    if (won) settings = won;
  }
  settings = await withIndexKey(prisma, settings);
  return { settings, status: p2pStoredStatusSchema.safeParse(statusRow?.value).data ?? EMPTY_P2P_STATUS };
}

/** Gives an older install a signing key. The peer id becomes that key's fingerprint. */
async function withIndexKey(prisma: PrismaClient, settings: P2pStoredSettings): Promise<P2pStoredSettings> {
  const identity = settings.indexKey ? identityFromPkcs8(settings.indexKey) : createIndexIdentity();
  if (settings.indexKey && settings.peerId === identity.peerId) return settings;
  const previous = settings.peerId;
  const next = { ...settings, indexKey: identity.pkcs8, peerId: identity.peerId };
  await saveP2pSettings(prisma, next);
  if (previous !== identity.peerId) await prisma.p2pAnnouncement.deleteMany({ where: { peerId: previous } });
  return next;
}

export async function saveP2pSettings(prisma: PrismaClient, settings: P2pStoredSettings): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: P2P_SETTINGS_KEY },
    create: { key: P2P_SETTINGS_KEY, value: settings, valueEnc: null },
    update: { value: settings, valueEnc: null },
  });
}

export async function saveP2pStatus(prisma: PrismaClient, status: P2pStoredStatus): Promise<void> {
  await prisma.appSetting.upsert({
    where: { key: P2P_STATUS_KEY },
    create: { key: P2P_STATUS_KEY, value: status },
    update: { value: status },
  });
}
