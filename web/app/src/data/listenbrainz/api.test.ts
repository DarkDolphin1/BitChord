import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ListenBrainzError,
  buildCfTracks,
  coverArtUrl,
  extractMbidFromUrl,
  fetchListenBrainzRecommendations,
  parseCfRecordingMbids,
  parseCreatedForRefs,
  parsePlaylistShelf,
  parseRecordingMetadataMap,
} from './api';

describe('ListenBrainz API helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts MBIDs from MusicBrainz and ListenBrainz URLs', () => {
    expect(extractMbidFromUrl('https://musicbrainz.org/recording/e97f805a-ab48-4c52-855e-07049142113d')).toBe(
      'e97f805a-ab48-4c52-855e-07049142113d',
    );
    expect(extractMbidFromUrl('https://listenbrainz.org/playlist/526bd613-fddd-4bd6-9137-ab709ac74cab/')).toBe(
      '526bd613-fddd-4bd6-9137-ab709ac74cab',
    );
    expect(extractMbidFromUrl('not-an-mbid')).toBeNull();
  });

  it('constructs Cover Art Archive URLs only when both ids are valid', () => {
    expect(coverArtUrl('rel-1', 42)).toBe('https://coverartarchive.org/release/rel-1/42-500.jpg');
    expect(coverArtUrl('rel-1', null)).toBeNull();
    expect(coverArtUrl('', 42)).toBeNull();
  });

  it('parses createdfor playlists and JSPF tracks with deduplication', () => {
    const refs = parseCreatedForRefs({
      playlists: [
        {
          playlist: {
            identifier: 'https://listenbrainz.org/playlist/526bd613-fddd-4bd6-9137-ab709ac74cab',
            title: 'Weekly Exploration',
          },
        },
      ],
    });
    expect(refs).toEqual([{ mbid: '526bd613-fddd-4bd6-9137-ab709ac74cab', title: 'Weekly Exploration' }]);

    const shelf = parsePlaylistShelf(
      {
        playlist: {
          title: 'Weekly Exploration',
          track: [
            {
              title: 'Sour Times',
              creator: 'Portishead',
              album: 'Dummy',
              duration: 251000,
              identifier: 'https://musicbrainz.org/recording/e97f805a-ab48-4c52-855e-07049142113d',
              extension: {
                'https://musicbrainz.org/doc/jspf#track': {
                  additional_metadata: {
                    caa_id: 829521842,
                    caa_release_mbid: '76df3287-6cda-33eb-8e9a-044b5e15ffdd',
                  },
                },
              },
            },
            {
              title: 'Sour Times',
              creator: 'Portishead',
              identifier: 'https://musicbrainz.org/recording/e97f805a-ab48-4c52-855e-07049142113d',
            },
          ],
        },
      },
      'Fallback',
    );

    expect(shelf?.tracks).toHaveLength(1);
    expect(shelf?.tracks[0]).toMatchObject({
      title: 'Sour Times',
      artist: 'Portishead',
      album: 'Dummy',
      durationSec: 251,
      thumbnail: 'https://coverartarchive.org/release/76df3287-6cda-33eb-8e9a-044b5e15ffdd/829521842-500.jpg',
    });
  });

  it('preserves CF recommendation score ordering and handles missing metadata', () => {
    const scored = parseCfRecordingMbids({
      payload: {
        mbids: [
          { recording_mbid: 'rec-1', score: 9.1 },
          { recording_mbid: 'rec-missing', score: 8.5 },
          { recording_mbid: 'rec-2', score: 7.3 },
        ],
      },
    });
    const metadata = parseRecordingMetadataMap({
      'rec-1': {
        recording: { name: 'First', length: 200000 },
        artist: { name: 'Artist A' },
        release: { name: 'Album A' },
      },
      'rec-2': {
        recording: { name: 'Second', length: 180000 },
        artist: { artists: [{ name: 'Artist B' }] },
      },
    });
    const tracks = buildCfTracks(scored, metadata);
    expect(tracks.map((t) => t.title)).toEqual(['First', 'Second']);
    expect(tracks.map((t) => t.artist)).toEqual(['Artist A', 'Artist B']);
  });

  it('handles 204 insufficient history and 404 invalid user', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/playlists/createdfor')) {
        return new Response(JSON.stringify({ playlists: [] }), { status: 200 });
      }
      if (url.includes('/cf/recommendation/')) {
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 404 });
    });

    const emptyFeed = await fetchListenBrainzRecommendations('alice');
    expect(emptyFeed.shelves).toEqual([]);
    expect(emptyFeed.hasInsufficientHistory).toBe(true);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
    await expect(fetchListenBrainzRecommendations('unknown_user')).rejects.toMatchObject({
      name: 'ListenBrainzError',
      kind: 'invalid_user',
    } satisfies Partial<ListenBrainzError>);
  });
});
