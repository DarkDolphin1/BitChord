import { useState } from 'react';
import { SiDiscord, SiSpotify, SiYoutubemusic } from 'react-icons/si';
import { MdOutlineExtension } from 'react-icons/md';
import { Disc3, History, Sparkles } from 'lucide-react';
import { validateListenBrainzToken } from '@/data/listenbrainz/api';
import { useRecommendations } from '@/state/recommendations';
import { config } from '@/config';
import { PageHeader } from '@/components/PageHeader';
import { PrefetchLink } from '@/components/PrefetchLink';
import { useDiscord } from '@/extension/useDiscord';
import { useExtension } from '@/extension/useExtension';
import { useYtAuth } from '@/extension/useYtAuth';
import { useHistorySettings } from '@/playback/historyReporting';
import { useYoutubePremium } from '@/playback/youtube/premium';
import { useSignedIn } from '@/data/music/queries';
import { Glyph, LinkRow } from './SettingsPage';
import { CanvasToggle, DiscordIntegration, SpotifyIntegration, Toggle } from './IntegrationSettings';
import { settingsUi } from './settingsStyles';

function youtubeText(auth: ReturnType<typeof useYtAuth>): string {
  if (auth.state === 'checking') return 'Checking…';
  if (auth.state === 'unavailable') return 'Needs the extension';
  const { browserSignedIn, connected, active } = auth.auth;
  if (!browserSignedIn) return 'Not signed in';
  if (!connected) return 'Disconnected';
  return active ? active.name : 'Signed in';
}

/** Account Management (AccountScreen on the phone): integrations and account-scoped toggles. */
export default function AccountSettingsPage() {
  const extension = useExtension();
  const yt = useYtAuth();
  const discord = useDiscord();
  const shareHistory = useHistorySettings((s) => s.share);
  const setShareHistory = useHistorySettings((s) => s.setShare);
  const present = extension.state === 'present';
  const signedIn = useSignedIn();
  const premiumAudio = useYoutubePremium((s) => s.enabled);
  const setPremiumAudio = useYoutubePremium((s) => s.setEnabled);
  const lbUsername = useRecommendations((s) => s.listenBrainzUsername);
  const lbToken = useRecommendations((s) => s.listenBrainzToken);
  const setLbUsername = useRecommendations((s) => s.setListenBrainzUsername);
  const setLbToken = useRecommendations((s) => s.setListenBrainzToken);
  const [lbOpen, setLbOpen] = useState(false);
  const [lbUserInput, setLbUserInput] = useState(lbUsername);
  const [lbTokenInput, setLbTokenInput] = useState(lbToken);
  const [lbSaving, setLbSaving] = useState(false);
  const [lbError, setLbError] = useState<string | null>(null);

  const saveListenBrainz = async () => {
    const trimmedUser = lbUserInput.trim();
    const trimmedToken = lbTokenInput.trim();
    setLbError(null);
    if (trimmedToken && !trimmedUser) {
      setLbSaving(true);
      try {
        const resolved = await validateListenBrainzToken(trimmedToken);
        setLbToken(trimmedToken);
        setLbUsername(resolved);
        setLbUserInput(resolved);
        setLbOpen(false);
      } catch (err) {
        setLbError(err instanceof Error ? err.message : 'Invalid ListenBrainz token.');
      } finally {
        setLbSaving(false);
      }
      return;
    }
    setLbToken(trimmedToken);
    setLbUsername(trimmedUser);
    setLbOpen(false);
  };
  const discordText =
    discord.state === 'ready' && discord.discord.connected
      ? discord.discord.enabled
        ? 'On'
        : 'Off'
      : discord.state === 'ready' && discord.discord.available
        ? 'Not connected'
        : null;

  return (
    <div className={settingsUi.centered}>
      <PageHeader title="Account & Integrations" back fallback="/settings" />
      <div className={settingsUi.body}>
        <section className={settingsUi.group}>
          <div className={settingsUi.integration}>
            <Glyph Icon={SiYoutubemusic} color="#ffffff" ink="#ff0033" />
            <span className={settingsUi.integrationName}>YouTube Music</span>
            <span className={settingsUi.value}>{youtubeText(yt)}</span>
          </div>
          <div className={settingsUi.integration}>
            <Glyph Icon={SiSpotify} color="#1ed760" />
            <span className={settingsUi.integrationName}>Spotify</span>
            {present ? <SpotifyIntegration /> : <span className={settingsUi.value}>Needs the extension</span>}
          </div>
          <div className="border-b border-separator-subtle last:border-b-0">
            <button
              type="button"
              onClick={() => {
                setLbUserInput(lbUsername);
                setLbTokenInput(lbToken);
                setLbError(null);
                setLbOpen((v) => !v);
              }}
              className="flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors hover:bg-fill-quaternary"
            >
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[#353070] text-[#eb743b]">
                <Disc3 size={18} />
              </span>
              <span className={settingsUi.integrationName}>ListenBrainz</span>
              <span className={settingsUi.value}>{lbUsername ? lbUsername : 'Not configured'}</span>
            </button>
            {lbOpen && (
              <div className="flex flex-col gap-2.5 border-t border-separator-subtle bg-fill-quaternary/50 px-4 py-3">
                <p className="type-caption-1 text-secondary">
                  Enter your ListenBrainz username for personalized recommendations. Optionally add a user token to
                  auto-resolve your username.
                </p>
                <input
                  type="text"
                  value={lbUserInput}
                  onChange={(e) => setLbUserInput(e.target.value)}
                  placeholder="ListenBrainz username"
                  aria-label="ListenBrainz username"
                  className="rounded-lg bg-fill-tertiary px-3 py-2 type-subhead text-primary outline-none placeholder:text-tertiary focus:ring-1 focus:ring-accent"
                />
                <input
                  type="password"
                  value={lbTokenInput}
                  onChange={(e) => setLbTokenInput(e.target.value)}
                  placeholder="User token (optional)"
                  aria-label="ListenBrainz user token"
                  className="rounded-lg bg-fill-tertiary px-3 py-2 type-subhead text-primary outline-none placeholder:text-tertiary focus:ring-1 focus:ring-accent"
                />
                {lbError && <p className="type-caption-1 text-red-400">{lbError}</p>}
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={lbSaving}
                    onClick={() => setLbOpen(false)}
                    className="rounded-pill px-3 py-1.5 type-subhead text-secondary hover:text-primary"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={lbSaving}
                    onClick={() => void saveListenBrainz()}
                    className="rounded-pill bg-accent px-3.5 py-1.5 type-subhead-emphasized text-white disabled:opacity-60"
                  >
                    {lbSaving ? 'Validating…' : 'Save'}
                  </button>
                </div>
              </div>
            )}
          </div>
          {present && discord.state === 'ready' && discord.discord.available && (
            <LinkRow to="/settings/discord" icon={<Glyph Icon={SiDiscord} color="#5865f2" />} title="Discord" value={discordText} />
          )}
          {!config.desktop && (
            <LinkRow
              to="/extension"
              icon={<Glyph Icon={MdOutlineExtension} color="#636366" />}
              title="BitChord Extension"
              value={present ? `v${extension.extension.info.version}` : 'Not installed'}
            />
          )}
        </section>
        <section className={`${settingsUi.group} mt-3 empty:hidden`}>
          <Toggle
            label="Share Listening Activity to YouTube"
            detail={
              present && !extension.extension.info.capabilities.includes('yt.stats')
                ? 'Update the BitChord extension to share: this version can’t send plays to YouTube.'
                : 'Songs you play here go to your YouTube Music history and shape its recommendations.'
            }
            icon={<History size={18} />}
            checked={shareHistory}
            onChange={setShareHistory}
          />
          {/* With the account because it's a claim about the account: only a signed-in Premium session is offered the higher Opus rung. */}
          {signedIn && (
            <Toggle
              label="YouTube Premium Audio"
              detail="I have Premium: stream the higher-quality ~256 kbps Opus instead of the standard 160 kbps. Applies from the next song."
              icon={<Sparkles size={18} />}
              checked={premiumAudio}
              onChange={setPremiumAudio}
            />
          )}
          <CanvasToggle />
        </section>
      </div>
    </div>
  );
}
