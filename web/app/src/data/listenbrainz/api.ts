import { useQuery } from '@tanstack/react-query';
import { best, queries } from '@/data/match/trackMatcher';
import { searchSongs } from '@/data/music/api';
import type { Track } from '@/data/music/types';
import { candidateOf } from '@/data/spotify/api';

const BASE_URL = 'https://api.listenbrainz.org';
const MAX_CREATED_FOR_PLAYLISTS = 4;
const CF_RECORDING_COUNT = 30;
const METADATA_BATCH_SIZE = 25;
const STALE_MS = 10 * 60_000;

export type ListenBrainzErrorKind =
  | 'missing_user'
  | 'invalid_user'
  | 'unauthorized'
  | 'rate_limited'
  | 'api_unavailable'
  | 'network_error';

export class ListenBrainzError extends Error {
  readonly kind: ListenBrainzErrorKind;

  constructor(kind: ListenBrainzErrorKind, message: string) {
    super(message);
    this.name = 'ListenBrainzError';
    this.kind = kind;
  }
}

export interface ListenBrainzTrack {
  id: string;
  recordingMbid: string | null;
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  thumbnail: string | null;
}

export interface ListenBrainzShelf {
  title: string;
  subtitle: string;
  tracks: ListenBrainzTrack[];
}

export interface ListenBrainzFeed {
  shelves: ListenBrainzShelf[];
  hasInsufficientHistory: boolean;
}

interface PlaylistRef {
  mbid: string;
  title: string;
}

interface ScoredRecording {
  mbid: string;
  score: number;
}

interface RecordingMeta {
  title: string;
  artist: string;
  album: string | null;
  durationSec: number | null;
  thumbnail: string | null;
}

export function extractMbidFromUrl(url: string): string | null {
  const trimmed = url.trim().replace(/\/+$/, '');
  const segment = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return segment.length >= 32 && segment.includes('-') ? segment : null;
}

export function coverArtUrl(caaReleaseMbid: string | null | undefined, caaId: number | null | undefined): string | null {
  const release = caaReleaseMbid?.trim();
  if (!release || !caaId || caaId <= 0) return null;
  return `https://coverartarchive.org/release/${release}/${caaId}-500.jpg`;
}

function buildHeaders(token?: string): HeadersInit {
  const trimmed = token?.trim();
  return trimmed ? { Authorization: `Token ${trimmed}` } : {};
}

async function fetchJson(
  url: string,
  token?: string,
  signal?: AbortSignal,
): Promise<{ status: number; data: unknown }> {
  let response: Response;
  try {
    response = await fetch(url, { headers: buildHeaders(token), signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ListenBrainzError('network_error', 'Could not reach ListenBrainz. Check your internet connection.');
  }

  if (response.status === 204) {
    return { status: 204, data: null };
  }
  if (response.status === 404) {
    throw new ListenBrainzError('invalid_user', 'ListenBrainz user was not found.');
  }
  if (response.status === 429) {
    throw new ListenBrainzError('rate_limited', 'ListenBrainz rate limit reached. Try again shortly.');
  }
  if (response.status === 401 || response.status === 403) {
    throw new ListenBrainzError('unauthorized', 'ListenBrainz rejected the provided token.');
  }
  if (response.status >= 500) {
    throw new ListenBrainzError('api_unavailable', `ListenBrainz is temporarily unavailable (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    throw new ListenBrainzError('api_unavailable', `ListenBrainz returned HTTP ${response.status}.`);
  }

  const data: unknown = await response.json().catch(() => null);
  return { status: response.status, data };
}

/**
 * Validates a ListenBrainz user token via `GET /1/validate-token`
 * and returns the associated `user_name`.
 */
export async function validateListenBrainzToken(token: string, signal?: AbortSignal): Promise<string> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new ListenBrainzError('unauthorized', 'ListenBrainz token is empty.');
  }
  const { data } = await fetchJson(`${BASE_URL}/1/validate-token`, trimmed, signal);
  const obj = data as { valid?: boolean; user_name?: string } | null;
  const userName = obj?.user_name?.trim() ?? '';
  if (!obj?.valid || !userName) {
    throw new ListenBrainzError('unauthorized', 'ListenBrainz token is invalid.');
  }
  return userName;
}

export function parseCreatedForRefs(raw: unknown): PlaylistRef[] {
  const playlists = (raw as { playlists?: Array<{ playlist?: { identifier?: string; title?: string } }> } | null)?.playlists;
  if (!Array.isArray(playlists)) return [];
  const refs: PlaylistRef[] = [];
  for (const entry of playlists) {
    const id = entry?.playlist?.identifier ?? '';
    const mbid = extractMbidFromUrl(id);
    if (!mbid) continue;
    const title = entry?.playlist?.title?.trim() || 'ListenBrainz Mix';
    refs.push({ mbid, title });
  }
  return refs;
}

export function parsePlaylistShelf(raw: unknown, fallbackTitle: string): ListenBrainzShelf | null {
  const playlist = (raw as { playlist?: Record<string, unknown> } | null)?.playlist;
  if (!playlist) return null;
  const title = (typeof playlist.title === 'string' && playlist.title.trim()) || fallbackTitle;
  const rawTracks = Array.isArray(playlist.track) ? playlist.track : [];

  const seen = new Set<string>();
  const tracks: ListenBrainzTrack[] = [];

  for (const item of rawTracks) {
    const obj = item as Record<string, unknown>;
    const trackTitle = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!trackTitle) continue;
    const artist = typeof obj.creator === 'string' ? obj.creator.trim() : '';
    const album = typeof obj.album === 'string' && obj.album.trim() ? obj.album.trim() : null;
    const durationMs = typeof obj.duration === 'number' ? obj.duration : null;
    const durationSec = durationMs && durationMs > 0 ? Math.round(durationMs / 1000) : null;

    const rawId = Array.isArray(obj.identifier) ? obj.identifier[0] : obj.identifier;
    const recordingMbid = typeof rawId === 'string' ? extractMbidFromUrl(rawId) : null;

    const ext = (obj.extension as Record<string, unknown> | undefined)?.[
      'https://musicbrainz.org/doc/jspf#track'
    ] as Record<string, unknown> | undefined;
    const additional = ext?.additional_metadata as Record<string, unknown> | undefined;
    const caaId = typeof additional?.caa_id === 'number' ? additional.caa_id : null;
    const caaReleaseMbid = typeof additional?.caa_release_mbid === 'string' ? additional.caa_release_mbid : null;

    const dedupeKey = recordingMbid ?? `${trackTitle.toLowerCase()}|${artist.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    tracks.push({
      id: recordingMbid ?? `${dedupeKey}:${tracks.length}`,
      recordingMbid,
      title: trackTitle,
      artist,
      album,
      durationSec,
      thumbnail: coverArtUrl(caaReleaseMbid, caaId),
    });
  }

  if (tracks.length === 0) return null;
  return {
    title,
    subtitle: 'Created for you by ListenBrainz',
    tracks,
  };
}

export function parseCfRecordingMbids(raw: unknown): ScoredRecording[] {
  const mbids = (raw as { payload?: { mbids?: Array<{ recording_mbid?: string; score?: number }> } } | null)?.payload?.mbids;
  if (!Array.isArray(mbids)) return [];
  const seen = new Set<string>();
  const result: ScoredRecording[] = [];
  for (const entry of mbids) {
    const mbid = entry?.recording_mbid?.trim();
    if (!mbid || seen.has(mbid)) continue;
    seen.add(mbid);
    result.push({ mbid, score: typeof entry.score === 'number' ? entry.score : 0 });
  }
  return result;
}

export function parseRecordingMetadataMap(raw: unknown): Map<string, RecordingMeta> {
  const map = new Map<string, RecordingMeta>();
  if (!raw || typeof raw !== 'object') return map;

  for (const [mbid, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const entry = value as {
      recording?: { name?: string; length?: number; rels?: Array<{ artist_name?: string }> };
      artist?: { name?: string; artists?: Array<{ name?: string }> };
      release?: { name?: string; album_artist_name?: string; caa_id?: number; caa_release_mbid?: string; mbid?: string };
    };
    const title = entry.recording?.name?.trim();
    if (!title) continue;
    const artist =
      entry.artist?.name?.trim() ||
      entry.artist?.artists?.[0]?.name?.trim() ||
      entry.recording?.rels?.[0]?.artist_name?.trim() ||
      entry.release?.album_artist_name?.trim() ||
      '';
    const album = entry.release?.name?.trim() || null;
    const lengthMs = entry.recording?.length;
    const durationSec = typeof lengthMs === 'number' && lengthMs > 0 ? Math.round(lengthMs / 1000) : null;
    const caaReleaseMbid = entry.release?.caa_release_mbid ?? entry.release?.mbid ?? null;
    const thumbnail = coverArtUrl(caaReleaseMbid, entry.release?.caa_id ?? null);

    map.set(mbid, { title, artist, album, durationSec, thumbnail });
  }
  return map;
}

export function buildCfTracks(
  scored: ScoredRecording[],
  metadata: Map<string, RecordingMeta>,
): ListenBrainzTrack[] {
  const seen = new Set<string>();
  const tracks: ListenBrainzTrack[] = [];
  for (const rec of scored) {
    const meta = metadata.get(rec.mbid);
    if (!meta) continue;
    const dedupeKey = `${meta.title.toLowerCase()}|${meta.artist.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    tracks.push({
      id: rec.mbid,
      recordingMbid: rec.mbid,
      title: meta.title,
      artist: meta.artist,
      album: meta.album,
      durationSec: meta.durationSec,
      thumbnail: meta.thumbnail,
    });
  }
  return tracks;
}

async function fetchCreatedForShelves(
  username: string,
  token?: string,
  signal?: AbortSignal,
): Promise<ListenBrainzShelf[]> {
  const encoded = encodeURIComponent(username);
  const { data } = await fetchJson(
    `${BASE_URL}/1/user/${encoded}/playlists/createdfor?count=10`,
    token,
    signal,
  );
  const refs = parseCreatedForRefs(data).slice(0, MAX_CREATED_FOR_PLAYLISTS);
  if (refs.length === 0) return [];

  const shelves = await Promise.all(
    refs.map(async (ref) => {
      try {
        const res = await fetchJson(`${BASE_URL}/1/playlist/${encodeURIComponent(ref.mbid)}`, token, signal);
        return parsePlaylistShelf(res.data, ref.title);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        return null;
      }
    }),
  );
  return shelves.filter((s): s is ListenBrainzShelf => s !== null);
}

async function fetchCfShelf(
  username: string,
  token?: string,
  signal?: AbortSignal,
): Promise<{ shelf: ListenBrainzShelf | null; noContent: boolean }> {
  const encoded = encodeURIComponent(username);
  const { status, data } = await fetchJson(
    `${BASE_URL}/1/cf/recommendation/user/${encoded}/recording?count=${CF_RECORDING_COUNT}`,
    token,
    signal,
  );
  if (status === 204) {
    return { shelf: null, noContent: true };
  }
  const scored = parseCfRecordingMbids(data);
  if (scored.length === 0) {
    return { shelf: null, noContent: true };
  }

  const metadata = new Map<string, RecordingMeta>();
  const chunks: string[][] = [];
  for (let i = 0; i < scored.length; i += METADATA_BATCH_SIZE) {
    chunks.push(scored.slice(i, i + METADATA_BATCH_SIZE).map((s) => s.mbid));
  }
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const res = await fetchJson(
          `${BASE_URL}/1/metadata/recording/?recording_mbids=${chunk.join(',')}&inc=artist+release`,
          token,
          signal,
        );
        for (const [k, v] of parseRecordingMetadataMap(res.data)) {
          metadata.set(k, v);
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
      }
    }),
  );

  const tracks = buildCfTracks(scored, metadata);
  if (tracks.length === 0) {
    return { shelf: null, noContent: false };
  }
  return {
    shelf: {
      title: 'Recommended for You',
      subtitle: 'Personalized by ListenBrainz',
      tracks,
    },
    noContent: false,
  };
}

export async function fetchListenBrainzRecommendations(
  username: string,
  token?: string,
  signal?: AbortSignal,
): Promise<ListenBrainzFeed> {
  const cleanUser = username.trim();
  if (!cleanUser) {
    throw new ListenBrainzError('missing_user', 'Enter your ListenBrainz username or token in Account settings.');
  }

  const [createdFor, cfResult] = await Promise.all([
    fetchCreatedForShelves(cleanUser, token, signal),
    fetchCfShelf(cleanUser, token, signal),
  ]);

  const shelves: ListenBrainzShelf[] = [];
  if (cfResult.shelf) shelves.push(cfResult.shelf);
  shelves.push(...createdFor);

  return {
    shelves,
    hasInsufficientHistory: shelves.length === 0 && cfResult.noContent,
  };
}

const resolvedTrackCache = new Map<string, Track | null>();

export function clearListenBrainzMatchCache(): void {
  resolvedTrackCache.clear();
}

/**
 * Resolves a ListenBrainz-recommended track to a playable YouTube Music [Track]
 * using BitChord's existing [trackMatcher] and [searchSongs], with in-memory caching.
 */
export async function resolveListenBrainzTrackToYouTube(track: ListenBrainzTrack): Promise<Track | null> {
  const cacheKey = track.recordingMbid ?? `${track.title.toLowerCase()}|${track.artist.toLowerCase()}`;
  if (resolvedTrackCache.has(cacheKey)) {
    return resolvedTrackCache.get(cacheKey) ?? null;
  }

  const target = {
    title: track.title,
    artist: track.artist,
    durationSec: track.durationSec,
    album: track.album,
  };

  for (const query of queries(target)) {
    const candidates = await searchSongs(query).catch(() => [] as Track[]);
    const scored = best(candidates.map((c) => ({ ...candidateOf(c), track: c })), target);
    if (scored) {
      const resolved: Track = {
        ...scored.track,
        thumbnail: scored.track.thumbnail ?? track.thumbnail,
      };
      resolvedTrackCache.set(cacheKey, resolved);
      return resolved;
    }
  }

  resolvedTrackCache.set(cacheKey, null);
  return null;
}

export function useListenBrainzRecommendations(username: string, token?: string) {
  const cleanUser = username.trim();
  return useQuery({
    queryKey: ['listenbrainz', 'recommendations', cleanUser.toLowerCase()],
    queryFn: ({ signal }) => fetchListenBrainzRecommendations(cleanUser, token, signal),
    enabled: cleanUser.length > 0,
    staleTime: STALE_MS,
    retry: (count, error) => {
      if (error instanceof ListenBrainzError) {
        if (
          error.kind === 'invalid_user' ||
          error.kind === 'unauthorized' ||
          error.kind === 'missing_user'
        ) {
          return false;
        }
      }
      return count < 1;
    },
  });
}
