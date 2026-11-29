# HiveLive — Networked Media Manager
## Project Blueprint Addendum: P2P Secondary Index System

## Overview
In addition to traditional public torrent indexers, HiveLive will maintain a **secondary, high-quality, app-coordinated P2P index** built from users' permanent libraries.

This creates a distributed, organized alternative to public trackers — prioritizing clean files, rich metadata, and reliable availability.

## Goals
- Provide better-organized, metadata-rich search results.
- Reduce dependency on public trackers for popular content.
- Create a self-improving ecosystem where users optionally contribute to the network.
- Maintain strong privacy and user control (no central file hosting).

## Core Architecture

### Components
1. **HiveLive Coordination Server**
   - Lightweight signaling, metadata indexing, and peer discovery.
   - Does **not** store actual media files.
   - Maintains a distributed hash table (DHT) or similar for content discovery.

2. **Client-Side Seeding**
   - Users optionally enable "Contribute to Index" for their permanent library (or selected portions).
   - HiveLive client seeds files using a P2P protocol (e.g., WebTorrent, libp2p, or BitTorrent-based).
   - Only shares structured metadata + magnet/infohash.

3. **Search Integration**
   - Unified search queries **both**:
     - Public indexers (via Prowlarr/Jackett)
     - HiveLive P2P Index (higher priority for matching results)
   - Results clearly labeled (e.g., "P2P Library" badge for quality).

4. **Data Model**
   - Content entries include: normalized title, season/episode info, quality, language, metadata hash, infohash, seeder count.
   - Metadata stored in a structured way (aligned with TMDB standards).

## User Controls & Privacy
- Opt-in only for seeding.
- Granular selection (specific libraries, shows, or movies).
- Ability to pause/stop seeding at any time.
- End-to-end encryption for transfers.
- No public exposure of user identities.

## Benefits
- Higher quality, better organized content.
- Faster streaming for popular titles within the HiveLive network.
- Self-sustaining index that improves over time.
- Differentiates HiveLive significantly from existing tools.

## Phase Implementation
**Phase 1 (MVP)**: Core single-user features (search, stream, library).
**Phase 2**: Basic P2P index with coordination.
**Phase 3**: Advanced features (ranking, verification, incentives).

## Open Questions / Future Work
- Best P2P protocol choice (performance vs ease of implementation).
- Anti-abuse and quality control mechanisms.
- Legal disclaimers and user education.

## Phase 2 as built

The index is off until an admin opts in. Opting in shares the whole library, or only the titles they pick, with every other HiveLive that has also opted in, and search includes what those libraries list. It is one index for the app, not a household or a group of servers that share a key. It stores titles and infohashes, not files, file paths or account names. Seeding stays in the download client you already use.

Every install publishes to and searches the same address (`P2P_INDEX_URL`, or the address shipped with HiveLive). One deployment runs with `P2P_INDEX_COORDINATOR=true` and keeps that index; the others do not store each other's listings. A public DHT, end-to-end encryption beyond the download client's protocol encryption, and phase 3 (ranking, verification, incentives) are not part of this version.

---

Approved for inclusion in the main Design Blueprint.