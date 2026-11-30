'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';

export interface StreamSource {
  url: string;
  quality: string;
  isM3U8: boolean;
}

export interface StreamSubtitle {
  url: string;
  lang: string;
}

export interface StreamApiResponse {
  sources: StreamSource[];
  subtitles: StreamSubtitle[];
  headers: {
    Referer?: string;
    'User-Agent'?: string;
  };
  providerUsed: string;
  availableProviders: string[];
  matchedTitle?: string;
  episodeId?: string;
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
  error?: string;
}

export interface VideoPlayerProps {
  animeTitle: string;
  anilistId?: number | string;
  episodeNumber: number;
  initialProvider?: string;
  subOrDub?: 'sub' | 'dub';
  poster?: string;
  preferredQuality?: string;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onProviderChange?: (provider: string) => void;
  onStreamError?: (message: string) => void;
  onVideoElement?: (videoEl: HTMLVideoElement | null) => void;
}

const DEFAULT_PROVIDERS = ['hianime', 'animepahe', 'animekai', 'kickassanime'];
const QUALITY_PRESETS = [1080, 720, 480, 360];
const MAX_NETWORK_RETRIES = 2;
const MAX_MEDIA_RECOVERIES = 2;

function buildProxiedUrl(targetUrl: string, referer?: string): string {
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (referer) {
    params.set('referer', referer);
  }
  return `/api/proxy?${params.toString()}`;
}

export const VideoPlayer: React.FC<VideoPlayerProps> = ({
  animeTitle,
  anilistId,
  episodeNumber,
  initialProvider,
  subOrDub = 'sub',
  poster,
  preferredQuality,
  onPlayStateChange,
  onTimeUpdate,
  onEnded,
  onProviderChange,
  onStreamError,
  onVideoElement,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const networkRetryCountRef = useRef(0);
  const mediaRecoveryCountRef = useRef(0);
  const triedProvidersRef = useRef<Set<string>>(new Set());

  const preferredQualityRef = useRef(preferredQuality);
  const onProviderChangeRef = useRef(onProviderChange);
  const onStreamErrorRef = useRef(onStreamError);

  useEffect(() => {
    preferredQualityRef.current = preferredQuality;
  }, [preferredQuality]);

  useEffect(() => {
    onProviderChangeRef.current = onProviderChange;
  }, [onProviderChange]);

  useEffect(() => {
    onStreamErrorRef.current = onStreamError;
  }, [onStreamError]);

  const [selectedProvider, setSelectedProvider] = useState<string>(initialProvider || '');
  const [reloadNonce, setReloadNonce] = useState(0);

  const [loading, setLoading] = useState(true);
  const [buffering, setBuffering] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [streamData, setStreamData] = useState<StreamApiResponse | null>(null);
  const [activeSourceIndex, setActiveSourceIndex] = useState(0);
  const [availableLevels, setAvailableLevels] = useState<Array<{ index: number; height: number; label: string }>>([]);
  const [selectedQuality, setSelectedQuality] = useState<string>('auto');
  const [selectedSubtitleIndex, setSelectedSubtitleIndex] = useState<number>(0);

  const availableProviders = useMemo(() => {
    return streamData?.availableProviders?.length ? streamData.availableProviders : DEFAULT_PROVIDERS;
  }, [streamData]);

  // Reset provider state when switching anime, episode, or audio track
  useEffect(() => {
    triedProvidersRef.current = new Set();
    setSelectedProvider(initialProvider || '');
  }, [animeTitle, anilistId, episodeNumber, subOrDub, initialProvider]);

  // Expose the active HTMLVideoElement to parent bridges if requested
  useEffect(() => {
    onVideoElement?.(videoRef.current);
    return () => {
      onVideoElement?.(null);
    };
  }, [onVideoElement]);

  // Destroy any active HLS instance and clear media element cleanly
  const cleanupPlayer = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // ignore destroy errors
      }
      hlsRef.current = null;
    }
    const video = videoRef.current;
    if (video) {
      try {
        video.pause();
        video.removeAttribute('src');
        video.load();
      } catch {
        // ignore reset errors
      }
    }
  }, []);

  // Silently advance to the next CDN source or untried backend provider while staying in loading state
  const advanceBackgroundFallback = useCallback(
    (data: StreamApiResponse | null, currentSourceIdx: number, fallbackMessage: string) => {
      if (data && currentSourceIdx + 1 < data.sources.length) {
        setLoading(true);
        setBuffering(false);
        setErrorMsg(null);
        setActiveSourceIndex(currentSourceIdx + 1);
        return;
      }

      const pool = data?.availableProviders?.length ? data.availableProviders : DEFAULT_PROVIDERS;
      if (data?.providerUsed) {
        triedProvidersRef.current.add(data.providerUsed);
      }
      const nextProvider = pool.find((p) => !triedProvidersRef.current.has(p));

      if (nextProvider) {
        triedProvidersRef.current.add(nextProvider);
        setLoading(true);
        setBuffering(false);
        setErrorMsg(null);
        setSelectedProvider(nextProvider);
        return;
      }

      setLoading(false);
      setBuffering(false);
      setErrorMsg(fallbackMessage);
      onStreamErrorRef.current?.(fallbackMessage);
    },
    []
  );

  // Fetch stream metadata from /api/stream
  useEffect(() => {
    const controller = new AbortController();
    let cancelled = false;

    async function loadStream() {
      cleanupPlayer();
      setLoading(true);
      setBuffering(false);
      setErrorMsg(null);
      setAvailableLevels([]);
      setSelectedQuality('auto');
      setActiveSourceIndex(0);
      setSelectedSubtitleIndex(0);

      const query = new URLSearchParams();
      if (animeTitle) query.set('title', animeTitle);
      if (anilistId !== undefined && anilistId !== null && String(anilistId).trim()) {
        query.set('anilistId', String(anilistId));
      }
      query.set('episode', String(Math.max(1, episodeNumber || 1)));
      query.set('track', subOrDub);
      if (selectedProvider) {
        query.set('provider', selectedProvider);
        triedProvidersRef.current.add(selectedProvider);
      }

      try {
        const res = await fetch(`/api/stream?${query.toString()}`, {
          signal: controller.signal,
        });
        const data = (await res.json()) as StreamApiResponse;
        if (cancelled) return;

        if (!res.ok || !Array.isArray(data?.sources) || data.sources.length === 0) {
          throw new Error(data?.error || 'Unable to load this episode right now.');
        }

        if (data.providerUsed) {
          triedProvidersRef.current.add(data.providerUsed);
        }

        setStreamData(data);
        onProviderChangeRef.current?.(data.providerUsed);

        // Select preferred English subtitle if present
        if (Array.isArray(data.subtitles) && data.subtitles.length > 0) {
          const engIdx = data.subtitles.findIndex((s) => s.lang.toLowerCase().includes('english'));
          setSelectedSubtitleIndex(engIdx >= 0 ? engIdx : 0);
        } else {
          setSelectedSubtitleIndex(-1);
        }
      } catch (err) {
        if (cancelled || (err instanceof Error && err.name === 'AbortError')) return;
        const message = err instanceof Error ? err.message : 'Unable to load this episode right now.';
        setLoading(false);
        setErrorMsg(message);
        onStreamErrorRef.current?.(message);
      }
    }

    loadStream();

    return () => {
      cancelled = true;
      controller.abort();
      cleanupPlayer();
    };
  }, [
    animeTitle,
    anilistId,
    episodeNumber,
    subOrDub,
    selectedProvider,
    reloadNonce,
    cleanupPlayer,
  ]);

  // Attach HLS.js or native playback when streamData / activeSourceIndex changes
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamData || !streamData.sources[activeSourceIndex]) {
      return;
    }

    cleanupPlayer();
    networkRetryCountRef.current = 0;
    mediaRecoveryCountRef.current = 0;

    const chosenSource = streamData.sources[activeSourceIndex];
    const referer = streamData.headers?.Referer || '';
    const proxiedStreamUrl = buildProxiedUrl(chosenSource.url, referer);

    if (chosenSource.isM3U8 && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
        backBufferLength: 90,
        maxBufferLength: 30,
      });
      hlsRef.current = hls;

      hls.loadSource(proxiedStreamUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        const mapped = data.levels
          .map((lvl, idx) => ({
            index: idx,
            height: lvl.height || 0,
            label: lvl.height ? `${lvl.height}p` : `Level ${idx + 1}`,
          }))
          .filter((lvl) => lvl.height > 0);

        const byHeight = new Map<number, { index: number; height: number; label: string }>();
        for (const item of mapped) {
          byHeight.set(item.height, item);
        }
        const sortedLevels = Array.from(byHeight.values()).sort((a, b) => b.height - a.height);
        setAvailableLevels(sortedLevels);

        const initialPref = preferredQualityRef.current;
        if (initialPref && initialPref !== 'auto') {
          const targetHeight = Number.parseInt(initialPref, 10);
          const matching = sortedLevels.find((l) => l.height === targetHeight);
          if (matching) {
            hls.currentLevel = matching.index;
            setSelectedQuality(`${matching.height}p`);
          }
        }

        setLoading(false);
        setBuffering(false);
        video.play().catch(() => {
          // Browser autoplay policy may require user click; controls remain ready
        });
      });

      hls.on(Hls.Events.ERROR, (_event, errData) => {
        if (!errData.fatal) return;

        if (errData.type === Hls.ErrorTypes.NETWORK_ERROR) {
          if (networkRetryCountRef.current < MAX_NETWORK_RETRIES) {
            networkRetryCountRef.current += 1;
            setBuffering(true);
            hls.startLoad();
            return;
          }
        } else if (errData.type === Hls.ErrorTypes.MEDIA_ERROR) {
          if (mediaRecoveryCountRef.current < MAX_MEDIA_RECOVERIES) {
            mediaRecoveryCountRef.current += 1;
            hls.recoverMediaError();
            return;
          }
        }

        hls.destroy();
        if (hlsRef.current === hls) hlsRef.current = null;
        advanceBackgroundFallback(
          streamData,
          activeSourceIndex,
          'Unable to play this episode right now. Please try again.'
        );
      });
    } else if (chosenSource.isM3U8 && video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = proxiedStreamUrl;
      const onLoaded = () => {
        setLoading(false);
        setBuffering(false);
        video.play().catch(() => {});
      };
      const onNativeErr = () => {
        advanceBackgroundFallback(
          streamData,
          activeSourceIndex,
          'Unable to play this episode right now. Please try again.'
        );
      };
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', onNativeErr, { once: true });
    } else {
      video.src = proxiedStreamUrl;
      const onLoaded = () => {
        setLoading(false);
        setBuffering(false);
        video.play().catch(() => {});
      };
      const onDirectErr = () => {
        advanceBackgroundFallback(
          streamData,
          activeSourceIndex,
          'Unable to play this episode right now. Please try again.'
        );
      };
      video.addEventListener('loadedmetadata', onLoaded, { once: true });
      video.addEventListener('error', onDirectErr, { once: true });
    }

    return () => {
      cleanupPlayer();
    };
  }, [streamData, activeSourceIndex, cleanupPlayer, advanceBackgroundFallback]);

  // Sync preferredQuality changes from external controls while playing
  useEffect(() => {
    if (!preferredQuality || !hlsRef.current || availableLevels.length === 0) return;
    if (preferredQuality.toLowerCase() === 'auto') {
      hlsRef.current.currentLevel = -1;
      setSelectedQuality('auto');
      return;
    }
    const targetHeight = Number.parseInt(preferredQuality, 10);
    const matching = availableLevels.find((l) => l.height === targetHeight);
    if (matching) {
      hlsRef.current.currentLevel = matching.index;
      setSelectedQuality(`${matching.height}p`);
    }
  }, [preferredQuality, availableLevels]);

  // Sync <track> subtitle visibility on the video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      tracks[i].mode = i === selectedSubtitleIndex ? 'showing' : 'disabled';
    }
  }, [selectedSubtitleIndex, streamData]);

  const handleQualitySelect = (qualityLabel: string) => {
    setSelectedQuality(qualityLabel);

    if (hlsRef.current) {
      if (qualityLabel === 'auto') {
        hlsRef.current.currentLevel = -1;
        return;
      }
      const targetHeight = Number.parseInt(qualityLabel, 10);
      const exact = availableLevels.find((l) => l.height === targetHeight);
      if (exact) {
        hlsRef.current.currentLevel = exact.index;
        return;
      }
      if (availableLevels.length > 0) {
        const closest = availableLevels.reduce((prev, curr) =>
          Math.abs(curr.height - targetHeight) < Math.abs(prev.height - targetHeight) ? curr : prev
        );
        hlsRef.current.currentLevel = closest.index;
      }
      return;
    }

    if (streamData?.sources?.length) {
      const idx = streamData.sources.findIndex((s) => s.quality === qualityLabel);
      if (idx >= 0) {
        setActiveSourceIndex(idx);
      }
    }
  };

  const handleRetryEpisode = () => {
    triedProvidersRef.current = new Set();
    setErrorMsg(null);
    setLoading(true);
    if (selectedProvider !== (initialProvider || '')) {
      setSelectedProvider(initialProvider || '');
    } else {
      setReloadNonce((n) => n + 1);
    }
  };

  const qualityOptions = useMemo(() => {
    if (availableLevels.length > 0) {
      const presetMatches = QUALITY_PRESETS.filter((h) =>
        availableLevels.some((lvl) => lvl.height === h)
      ).map((h) => `${h}p`);
      if (presetMatches.length > 0) {
        return ['auto', ...presetMatches];
      }
      return ['auto', ...availableLevels.map((lvl) => lvl.label)];
    }

    const nonHlsQualities = (streamData?.sources || [])
      .map((s) => s.quality)
      .filter((q) => q && q !== 'auto' && q !== 'default');
    return ['auto', ...Array.from(new Set(nonHlsQualities))];
  }, [availableLevels, streamData]);

  const proxiedSubtitles = useMemo(() => {
    if (!streamData?.subtitles?.length) return [];
    const referer = streamData.headers?.Referer || '';
    return streamData.subtitles.map((sub) => ({
      lang: sub.lang,
      proxiedUrl: buildProxiedUrl(sub.url, referer),
    }));
  }, [streamData]);

  return (
    <div className="relative w-full h-full flex flex-col bg-black rounded-2xl overflow-hidden select-none">
      {/* Top Quality & Subtitle Controls Bar (Placed at top with shrink-0 and high z-index so video never clips/overlaps it) */}
      {(proxiedSubtitles.length > 0 || qualityOptions.length > 1) && !loading && !errorMsg && (
        <div className="relative z-30 shrink-0 bg-[#07050e]/95 border-b border-white/10 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-mono font-bold text-purple-300 uppercase tracking-wider">{animeTitle}</span>
            <span className="text-slate-500 font-mono">•</span>
            <span className="text-[11px] font-mono text-slate-300">Episode {episodeNumber}</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {proxiedSubtitles.length > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400 font-mono uppercase text-[10px]">CC:</span>
                <select
                  value={selectedSubtitleIndex}
                  onChange={(e) => setSelectedSubtitleIndex(Number(e.target.value))}
                  className="bg-white/5 border border-white/10 rounded-lg px-2 py-1 text-[11px] text-slate-200 focus:outline-none focus:border-purple-400 cursor-pointer"
                >
                  <option value={-1} className="bg-[#0a0714]">Off</option>
                  {proxiedSubtitles.map((sub, idx) => (
                    <option key={`${sub.lang}-${idx}`} value={idx} className="bg-[#0a0714]">
                      {sub.lang}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center gap-1">
              <span className="text-slate-400 font-mono uppercase text-[10px]">Quality:</span>
              {qualityOptions.map((q) => {
                const active = selectedQuality.toLowerCase() === q.toLowerCase();
                return (
                  <button
                    key={q}
                    type="button"
                    onClick={() => handleQualitySelect(q)}
                    className={`px-2 py-0.5 rounded-md font-mono font-bold transition-all cursor-pointer ${
                      active
                        ? 'bg-purple-600 text-white shadow-accent-glow'
                        : 'bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white'
                    }`}
                  >
                    {q === 'auto' ? 'Auto' : q}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Main Video Stage */}
      <div className="relative flex-1 min-h-0 bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          className="w-full h-full object-contain bg-black cursor-pointer"
          playsInline
          crossOrigin="anonymous"
          poster={poster}
          onPlay={() => onPlayStateChange?.(true)}
          onPause={() => onPlayStateChange?.(false)}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => {
            setLoading(false);
            setBuffering(false);
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            onTimeUpdate?.(el.currentTime || 0, el.duration || 0);
          }}
          onEnded={() => {
            onPlayStateChange?.(false);
            onEnded?.();
          }}
          onDoubleClick={(e) => {
            const video = videoRef.current;
            if (!video) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x > rect.width / 2) {
              video.currentTime = Math.min(video.duration || 9999, video.currentTime + 10);
            } else {
              video.currentTime = Math.max(0, video.currentTime - 10);
            }
          }}
          onClick={() => {
            const video = videoRef.current;
            if (!video) return;
            if (video.paused) {
              video.play().catch(() => {});
            } else {
              video.pause();
            }
          }}
        >
          {proxiedSubtitles.map((sub, idx) => (
            <track
              key={`${sub.lang}-${idx}`}
              kind="subtitles"
              label={sub.lang}
              src={sub.proxiedUrl}
              srcLang={sub.lang.slice(0, 2).toLowerCase()}
              default={idx === selectedSubtitleIndex}
            />
          ))}
        </video>

        {/* Clean Background Loading Overlay */}
        {(loading || buffering) && !errorMsg && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/80 backdrop-blur-sm pointer-events-none px-6 text-center">
            {poster && loading && (
              <img
                src={poster}
                alt=""
                className="absolute inset-0 w-full h-full object-cover opacity-20 blur-md pointer-events-none"
              />
            )}
            <div className="relative z-10 w-full max-w-sm space-y-3">
              <div className="mx-auto w-12 h-12 rounded-full border-3 border-purple-500/25 border-t-purple-500 animate-spin" />
              <p className="text-xs font-mono text-purple-200 tracking-wide">
                {loading ? `Loading Episode ${episodeNumber}...` : 'Buffering...'}
              </p>
            </div>
          </div>
        )}

        {/* Minimal Playback Error Fallback (only shown after all background retries are exhausted) */}
        {errorMsg && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-black/90 backdrop-blur-md p-6 text-center">
            <div className="max-w-sm w-full rounded-2xl border border-white/15 bg-[#0d081a]/95 p-6 space-y-4 shadow-2xl">
              <div className="w-11 h-11 rounded-full bg-purple-500/15 border border-purple-500/40 text-purple-300 flex items-center justify-center mx-auto text-base">
                <i className="fa-solid fa-circle-exclamation" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-white">Episode Temporarily Unavailable</h4>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Please retry in a moment or select another episode.
                </p>
              </div>
              <div className="flex items-center justify-center pt-1">
                <button
                  type="button"
                  onClick={handleRetryEpisode}
                  className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold transition-all cursor-pointer flex items-center gap-2 shadow-lg"
                >
                  <i className="fa-solid fa-rotate-right" />
                  <span>Retry</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default VideoPlayer;
