import type { ReportPreview } from "./reports.ts";
import type { Section } from "./sections.ts";

export interface Article {
  url: string;
  title: string;
  /** The outlet's own summary. Empty where there is none, as in GDELT's search results. */
  summary: string;
  /** When GDELT first saw the article, in epoch milliseconds. Null if unreadable. */
  seenAt: number | null;
  /** Earlier publication time supplied by the Article List, when available for ranking. */
  publishedAt?: number;
  /** Matched in GDELT's phrase counts beyond headline and summary. */
  inText?: true;
  image: string | null;
  domain: string;
  language: string;
  /** Country the outlet publishes from; empty when GDELT does not know. */
  country: string;
  /** 0 to 10, from how closely the headline matches the search. */
  relevance: number;
}

export interface NewsResponse {
  query: { q: string; timespan: string; country: string | null };
  /** Only archive matches, including any indexed Web NGrams. */
  archiveOnly?: boolean;
  /** Included local Web NGrams coverage. Legacy search can supplement gaps. */
  webNgrams?: { from: number; to: number; covered: boolean };
  /** When GDELT answered, in epoch milliseconds. */
  fetchedAt: number;
  /** True when GDELT could not be reached and this is an earlier answer. */
  stale: boolean;
  /** True when the server is running on recorded sample data. */
  sample: boolean;
  /** True when /api/translations can translate the headlines. */
  translates: boolean;
  /**
   * True while GDELT can still supplement local matches.
   * Ask again with wait=1 to add GDELT's full-text results.
   */
  pending: boolean;
  /** True when there may be more articles than are given here. */
  capped: boolean;
  /** Articles from before this time may be missing. Null if the whole period is covered. */
  coveredFrom: number | null;
  articles: Article[];
}

export interface Highlight {
  preview?: ReportPreview;
  /** Publisher of the visible headline, after source removals. */
  domain?: string;
  section: Section;
  story: string;
  title: string;
  seenAt: number | null;
  outlets: number;
}

/** The ranked edition. Each story is a list of reports, newest first. */
export interface TopResponse {
  /** Opaque revision also sent by the live edition stream, when available. */
  live?: string;
  /** How far back the stories go. */
  hours: number;
  fetchedAt: number;
  sample: boolean;
  stories: Article[][];
  /** Highest-ranked distinct stories beyond the main list, one per section. */
  highlights?: Highlight[];
  /** Live groups whose oldest visible source differs from their permanent address. */
  storyIds?: Record<string, string>;
  /** Published articles by the list story's current key, which can differ from its permanent ID. */
  previews?: Record<string, ReportPreview>;
}

/** A story that has a page of its own. */
export interface StoryResponse {
  preview?: ReportPreview;
  /** The address of its page. */
  path: string;
  /** Its reports, newest first. */
  articles: Article[];
}

/** Citations are IDs of reports already displayed by this browser. */
export interface Briefing {
  location?: string;
  /** Server-verified report IDs that went into a generated synthesis. */
  reviewed?: string[];
  points: { text: string; sources: string[]; kind?: "headline" | "excerpt" }[];
}

export const BRIEFING_SOURCES = 8;

/** The newest stories of a search, in brief. */
export interface Topic {
  /** Articles gained since the time that was asked about. */
  fresh: number;
  stories: { outlets: number; countries: number; newest: number; publishers?: string[]; /** A few of its reports. */ articles: Article[] }[];
}

/** Optional detail lets the browser exclude hidden publishers without
 * giving the server the reader's list of preferences. */
export type PublisherCounts = [domain: string, reports: number][];

/** One for each search asked about, or null if that needs GDELT's own search. */
export interface TopicsResponse {
  topics: (Topic | null)[];
  byPublisher?: (PublisherCounts | null)[];
}

/** How many articles a search has gained, or null if that needs GDELT's own search. */
export interface CountsResponse {
  counts: (number | null)[];
  byPublisher?: (PublisherCounts | null)[];
}

/** One headline or summary in English. /api/translations sends a list of these on each line. */
export interface Translation {
  url: string;
  text: string;
}

export type ErrorCode =
  | "bad_request"
  | "rate_limited"
  | "upstream_busy"
  | "upstream_failed"
  | "not_found"
  | "internal";

export interface ErrorResponse {
  error: { code: ErrorCode; message: string; retryAfter?: number };
}

export interface NewsroomStatus {
  asOf: number;
  windowHours: number;
  articles: number;
  candidates: number;
  olderArticles: number;
  supportingReports: number;
  phraseMatches: number;
  phraseTopics: number;
  phraseReports: number;
  latestTopicFile: number | null;
  topicMatches: number;
  sections: Record<string, number>;
}

export interface DeskCoverage {
  top: number;
  published: number;
  checking: number;
  queued: number;
  waiting: number;
  updating: number;
  latest: number;
  /** Additional section highlights beyond the main edition. */
  picks?: { total: number; published: number; latest: number };
}

/** Operational information without visitor identifiers, search terms or paths. */
export interface ServiceStatus {
  mode: "sample" | "archive" | "search";
  retentionDays: number;
  checkedAt: number | null;
  latestFile: number | null;
  metadataBatches?: number;
  webNgrams?: { latest: number; oldest: number; batches: number; documents: number; entries: number };
  coveredFrom: number | null;
  translations: boolean;
  summaries: boolean;
  /** The summary service runs on this host and supports direct requests. */
  localSummaries?: boolean;
  openRouterSummaries?: boolean;
  newsDesk?: boolean;
  newsDeskCoverage?: DeskCoverage;
  newsroom?: NewsroomStatus;
  uptimeSeconds: number;
  requests: number;
  errors: number;
  p95Ms: number | null;
}
