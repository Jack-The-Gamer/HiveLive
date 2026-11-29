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
1. **People's library**
   - No central server and no accounts. Opted-in HiveLives find each other on the public DHT and exchange titles and infohashes.
   - Does **not** store actual media files, and does not store who someone is.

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
**Phase 3**: Ranking and verification. No incentives: nothing is paid out or taken away for sharing.

## Open Questions / Future Work
- Best P2P protocol choice (performance vs ease of implementation).
- Anti-abuse and quality control mechanisms.
- Legal disclaimers and user education.

## Phase 2 as built

The index is off until an admin opts in. Opting in shares the whole library, or only the titles they pick, with every other HiveLive that has also opted in, and search includes what those libraries list. It is one people's library for the app: anonymous in the sense that there is no account and no central server recording who shared what. A random id stands in for this install. Peers can see this machine's network address, the same way any torrent swarm can.

Search shows one entry per film. A show is one entry too: seasons under the name, episodes under the season, and the releases of that episode under those. Releases are ordered by how many people are seeding and listing each one, with resolution only breaking a tie. A low score leaves the release where it is. When an episode ends, that same order is the list of what can play the next one. The first starts after 10 seconds unless you pick another, pause auto-play, or leave the player. A file already in the library is on that list, and so is a listing others are seeding, when streaming is on.

Peers find each other on the public BitTorrent DHT and exchange titles and infohashes directly. The exchange is signed with this install's key and encrypted, so someone on the path sees the keys and not the titles. A listing is kept only when the signature matches the peer id and the metadata hash matches the fields. Each HiveLive keeps the listings it has heard, and drops a peer's listings a couple of days after that peer stops repeating them. Nothing is stored about a peer except that key's fingerprint and the titles.

A count of seeders is still that install's own claim: how many opted-in HiveLives say they are seeding, and how many still list it. The index does not ask the public DHT about every listing. When a release is about to play, that one infohash is looked up, the addresses are dropped, and an empty swarm is skipped for the next release in the same order. A size that cannot be the claimed picture sorts down, and stays listed. A file that didn't match what it claimed is remembered on this install only and sorts last next time. This install keeps a bounded number of listings and drops the ones last repeated longest ago. A low score never removes a listing. There is no reward for sharing. Seeding the files stays in the download client you already use; that client's protocol encryption is a separate setting.

---

Approved for inclusion in the main Design Blueprint.