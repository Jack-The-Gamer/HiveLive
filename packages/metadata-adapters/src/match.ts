import type { ProviderCandidate } from "./types.js";

/** Lowercase, strip accents/punctuation/articles: "The Office (US)" → "office us". */
export function normalizeTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/^(the|a|an) /, "")
    .trim();
}

function bigrams(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = s.replace(/ /g, "");
  for (let i = 0; i < t.length - 1; i++) {
    const g = t.slice(i, i + 2);
    out.set(g, (out.get(g) ?? 0) + 1);
  }
  return out;
}

/** Dice coefficient on character bigrams: 1 = identical, 0 = nothing in common. */
export function titleSimilarity(a: string, b: string): number {
  const na = normalizeTitle(a);
  const nb = normalizeTitle(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ga = bigrams(na);
  const gb = bigrams(nb);
  let overlap = 0;
  for (const [g, n] of ga) overlap += Math.min(n, gb.get(g) ?? 0);
  const total = [...ga.values(), ...gb.values()].reduce((x, y) => x + y, 0);
  return total ? (2 * overlap) / total : 0;
}

/** 0..1 confidence that `c` is the title/year we're looking for. */
export function scoreCandidate(c: ProviderCandidate, query: { title: string; year: number | null }): number {
  const names = [c.title, ...c.altTitles];
  let score = Math.max(...names.map((n) => titleSimilarity(n, query.title)));
  if (query.year !== null && c.year !== null) {
    const diff = Math.abs(query.year - c.year);
    score += diff === 0 ? 0.15 : diff === 1 ? 0.05 : -0.3;
  }
  return Math.max(0, Math.min(1, score));
}

export interface MatchDecision {
  ranked: Array<ProviderCandidate & { score: number }>;
  /** Set only when we're confident enough to apply it without asking. */
  confident: (ProviderCandidate & { score: number }) | null;
}

/**
 * Ranks candidates and decides whether the top one is safe to auto-apply (blueprint §9: below the
 * threshold, ask the user instead of silently guessing). Ties like "The Office" (US vs UK) with no year
 * are deliberately left for review.
 */
export function decideMatch(candidates: ProviderCandidate[], query: { title: string; year: number | null }): MatchDecision {
  const ranked = candidates
    .map((c) => ({ ...c, score: scoreCandidate(c, query) }))
    .sort((a, b) => b.score - a.score || b.popularity - a.popularity);
  const [best, second] = ranked;
  if (!best || best.score < 0.85) return { ranked, confident: null };
  const clearWinner = !second || best.score - second.score >= 0.1;
  return { ranked, confident: clearWinner ? best : null };
}
