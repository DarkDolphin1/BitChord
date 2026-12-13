import { create } from 'zustand';

export type RecommendationProvider = 'youtube' | 'listenbrainz';

const PROVIDER_KEY = 'bitchord:rec-provider';
const LB_USER_KEY = 'bitchord:lb-username';
const LB_TOKEN_KEY = 'bitchord:lb-token';

export function isRecommendationProvider(value: unknown): value is RecommendationProvider {
  return value === 'youtube' || value === 'listenbrainz';
}

function readInitialProvider(): RecommendationProvider {
  try {
    const raw = localStorage.getItem(PROVIDER_KEY);
    return isRecommendationProvider(raw) ? raw : 'youtube';
  } catch {
    return 'youtube';
  }
}

function readStorage(key: string): string {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

interface RecommendationState {
  provider: RecommendationProvider;
  listenBrainzUsername: string;
  listenBrainzToken: string;
  setProvider: (provider: RecommendationProvider) => void;
  setListenBrainzUsername: (username: string) => void;
  setListenBrainzToken: (token: string) => void;
  hydrate: (patch: { provider?: RecommendationProvider; listenBrainzUsername?: string }) => void;
}

export const useRecommendations = create<RecommendationState>()((set) => ({
  provider: readInitialProvider(),
  listenBrainzUsername: readStorage(LB_USER_KEY),
  listenBrainzToken: readStorage(LB_TOKEN_KEY),
  setProvider: (provider) => {
    try {
      localStorage.setItem(PROVIDER_KEY, provider);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    set({ provider });
  },
  setListenBrainzUsername: (username) => {
    const trimmed = username.trim();
    try {
      if (trimmed) localStorage.setItem(LB_USER_KEY, trimmed);
      else localStorage.removeItem(LB_USER_KEY);
    } catch {
      // Ignore storage failures.
    }
    set({ listenBrainzUsername: trimmed });
  },
  setListenBrainzToken: (token) => {
    const trimmed = token.trim();
    try {
      if (trimmed) localStorage.setItem(LB_TOKEN_KEY, trimmed);
      else localStorage.removeItem(LB_TOKEN_KEY);
    } catch {
      // Ignore storage failures.
    }
    set({ listenBrainzToken: trimmed });
  },
  hydrate: (patch) =>
    set((prev) => {
      const nextProvider = patch.provider ?? prev.provider;
      const nextUsername =
        patch.listenBrainzUsername !== undefined ? patch.listenBrainzUsername.trim() : prev.listenBrainzUsername;
      try {
        localStorage.setItem(PROVIDER_KEY, nextProvider);
        if (nextUsername) localStorage.setItem(LB_USER_KEY, nextUsername);
      } catch {
        // Ignore storage failures.
      }
      return {
        provider: nextProvider,
        listenBrainzUsername: nextUsername,
      };
    }),
}));
