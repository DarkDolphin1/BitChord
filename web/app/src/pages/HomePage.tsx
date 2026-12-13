import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '@/components/PageHeader';
import { ShelfScroller, ShelfTitle, Shelves, TrackShelf } from '@/components/music/ShelfView';
import { TrackLockup } from '@/components/music/Lockups';
import { LoadError, LoadMoreError, NeedsExtension } from '@/components/music/States';
import { shelfSection } from '@/components/shelf';
import {
  resolveListenBrainzTrackToYouTube,
  useListenBrainzRecommendations,
  type ListenBrainzShelf,
  type ListenBrainzTrack,
} from '@/data/listenbrainz/api';
import { useHome, useLibrary, useYouTubeReady } from '@/data/music/queries';
import type { MusicItem, Track } from '@/data/music/types';
import { HomeSkeleton } from '@/skeletons/PageSkeletons';
import { ShelfSkeleton } from '@/skeletons/ShelfSkeleton';
import { usePlayer } from '@/state/player';
import { useRecommendations, type RecommendationProvider } from '@/state/recommendations';

const RECENT_TITLE = 'Recently Played';
const RECENT_LIMIT = 20;
const RECENT_SOURCE = { title: RECENT_TITLE, type: 'home' as const };

/**
 * The account's listening history, newest first, one row per song
 * (YtMusicRepository.recentlyPlayed): the first 20, signed in only. The same
 * query as Library's Recently Played, so either page warms the other.
 */
function useRecentlyPlayed(): Track[] {
  const history = useLibrary('recent');
  const first = history.data?.pages[0]?.data.tracks ?? [];
  const seen = new Set<string>();
  return first.filter((t) => !seen.has(t.videoId) && seen.add(t.videoId)).slice(0, RECENT_LIMIT);
}

function RecommendationProviderToggle() {
  const provider = useRecommendations((s) => s.provider);
  const setProvider = useRecommendations((s) => s.setProvider);

  const options: Array<{ id: RecommendationProvider; label: string }> = [
    { id: 'youtube', label: 'YouTube' },
    { id: 'listenbrainz', label: 'ListenBrainz' },
  ];

  return (
    <div
      role="tablist"
      aria-label="Recommendation provider"
      className="inline-flex items-center gap-1 rounded-pill bg-fill-tertiary p-1"
    >
      {options.map((opt) => {
        const active = provider === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => setProvider(opt.id)}
            className={`rounded-pill px-3.5 py-1 type-subhead-emphasized transition-colors ${
              active
                ? 'bg-accent text-white shadow-sm'
                : 'text-secondary hover:text-primary'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function listenBrainzMusicItem(track: ListenBrainzTrack): MusicItem {
  return {
    kind: 'song',
    id: track.id,
    title: track.title,
    subtitle: track.album ?? '',
    artists: track.artist ? [{ name: track.artist, id: null }] : [],
    album: track.album ? { name: track.album, id: null } : null,
    thumbnail: track.thumbnail,
    wide: false,
    durationSec: track.durationSec,
    explicit: false,
  };
}

function ListenBrainzHomeFeed() {
  const username = useRecommendations((s) => s.listenBrainzUsername);
  const token = useRecommendations((s) => s.listenBrainzToken);
  const query = useListenBrainzRecommendations(username, token);
  const [matchError, setMatchError] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);

  const playListenBrainzTrack = async (track: ListenBrainzTrack, shelf: ListenBrainzShelf) => {
    if (resolvingId === track.id) return;
    setMatchError(null);
    setResolvingId(track.id);
    try {
      const resolved = await resolveListenBrainzTrackToYouTube(track);
      if (!resolved) {
        setMatchError(`Could not find a playable YouTube match for "${track.title}".`);
        return;
      }
      usePlayer.getState().playTrack(resolved, { title: shelf.title, type: 'home' });
    } catch {
      setMatchError(`Could not play "${track.title}". Make sure YouTube Music is ready.`);
    } finally {
      setResolvingId((current) => (current === track.id ? null : current));
    }
  };

  if (!username.trim()) {
    return (
      <div className="mx-(--body-gutter) mt-10 flex flex-col items-start gap-3 rounded-card bg-fill-quaternary p-6">
        <h2 className="type-title-3-emphasized">Connect ListenBrainz</h2>
        <p className="max-w-lg type-body text-secondary">
          Enter your ListenBrainz username (or user token) in Account &amp; Integrations to load personalized
          recommendations.
        </p>
        <Link
          to="/settings/account"
          className="rounded-pill bg-accent px-4 py-2 type-subhead-emphasized text-white transition-opacity hover:opacity-90"
        >
          Open Account Settings
        </Link>
      </div>
    );
  }

  if (query.isError) {
    return <LoadError error={query.error} onRetry={() => void query.refetch()} />;
  }

  if (query.isPending || !query.data) {
    return <HomeSkeleton />;
  }

  const { shelves, hasInsufficientHistory } = query.data;
  if (shelves.length === 0) {
    return (
      <div className="mx-(--body-gutter) mt-10 flex flex-col items-start gap-3 rounded-card bg-fill-quaternary p-6">
        <h2 className="type-title-3-emphasized">
          {hasInsufficientHistory ? 'Not enough listening history yet' : 'No ListenBrainz recommendations'}
        </h2>
        <p className="max-w-lg type-body text-secondary">
          {hasInsufficientHistory
            ? `ListenBrainz hasn't generated recommendations for "${username}" yet. Keep scrobbling and check back soon.`
            : `No personalized playlists or recording recommendations were found for "${username}".`}
        </p>
        <button
          type="button"
          onClick={() => void query.refetch()}
          className="rounded-pill bg-fill-tertiary px-4 py-2 type-subhead-emphasized text-primary transition-colors hover:bg-fill-secondary"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <>
      {matchError && (
        <div
          role="status"
          className="mx-(--body-gutter) mt-4 flex items-center justify-between gap-3 rounded-card bg-fill-tertiary px-4 py-2.5 type-subhead text-primary"
        >
          <span>{matchError}</span>
          <button
            type="button"
            onClick={() => setMatchError(null)}
            className="type-subhead-emphasized text-secondary hover:text-primary"
          >
            Dismiss
          </button>
        </div>
      )}
      {shelves.map((shelf) => (
        <section key={shelf.title} className={shelfSection} aria-label={shelf.title}>
          <ShelfTitle title={shelf.title} />
          <ShelfScroller key={shelf.tracks.length} kind="tracks">
            {shelf.tracks.map((track) => (
              <li key={track.id} className={resolvingId === track.id ? 'opacity-60' : undefined}>
                <TrackLockup
                  item={listenBrainzMusicItem(track)}
                  onPlay={() => void playListenBrainzTrack(track, shelf)}
                />
              </li>
            ))}
          </ShelfScroller>
        </section>
      ))}
    </>
  );
}

/** Home feed: switches cleanly between YouTube Music and ListenBrainz recommendations. */
export default function HomePage() {
  const provider = useRecommendations((s) => s.provider);
  const { missing } = useYouTubeReady();
  const home = useHome();
  const recent = useRecentlyPlayed();
  const sentinel = useRef<HTMLDivElement>(null);

  // Loads the next shelves before the bottom comes into view; after a failed
  // page it waits for Try Again rather than retrying on every scroll.
  useEffect(() => {
    if (provider !== 'youtube') return;
    const el = sentinel.current;
    if (!el || !home.hasNextPage || home.isFetchNextPageError) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !home.isFetchingNextPage) void home.fetchNextPage();
      },
      { root: document.getElementById('scrollable-page'), rootMargin: '600px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [provider, home.hasNextPage, home.isFetchingNextPage, home.isFetchNextPageError, home.fetchNextPage]);

  if (provider === 'listenbrainz') {
    return (
      <>
        <PageHeader title="Home" trailing={<RecommendationProviderToggle />} />
        <ListenBrainzHomeFeed />
      </>
    );
  }

  if (missing) {
    return (
      <>
        <PageHeader title="Home" trailing={<RecommendationProviderToggle />} />
        <NeedsExtension />
      </>
    );
  }
  // Only a failed first page replaces the feed; a later one is shown under it.
  if (home.isError && !home.data) {
    return (
      <>
        <PageHeader title="Home" trailing={<RecommendationProviderToggle />} />
        <LoadError error={home.error} onRetry={() => void home.refetch()} />
      </>
    );
  }
  if (!home.data) {
    return (
      <>
        <PageHeader title="Home" trailing={<RecommendationProviderToggle />} />
        <HomeSkeleton />
      </>
    );
  }

  // YouTube's feed can carry its own, older Recently Played; the history wins, as on the phone.
  const shelves = home.data.pages
    .flatMap((page) => page.data)
    .filter((shelf) => !(recent.length > 0 && shelf.title.trim().toLowerCase() === RECENT_TITLE.toLowerCase()));
  return (
    <>
      <PageHeader title="Home" trailing={<RecommendationProviderToggle />} />
      {recent.length > 0 && <TrackShelf title={RECENT_TITLE} to="/library/recent" tracks={recent} source={RECENT_SOURCE} />}
      <Shelves shelves={shelves} />
      <div ref={sentinel} />
      {home.isFetchingNextPage && <ShelfSkeleton kind="square" />}
      {home.isFetchNextPageError && <LoadMoreError onRetry={() => void home.fetchNextPage()} />}
    </>
  );
}
