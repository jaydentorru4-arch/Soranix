'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import { auth } from '../firebase';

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
  code?: string;
  dailyUsage?: {
    unlimited: boolean;
    watchedToday: number;
    limit: number;
    remaining: number;
    lastEpisodeDate: string;
    countedEpisodeKeysToday: string[];
  };
}

export interface VideoPlayerProps {
  animeTitle: string;
  anilistId?: number | string;
  episodeNumber: number;
  initialProvider?: string;
  subOrDub?: 'sub' | 'dub';
  poster?: string;
  preferredQuality?: string;
  subtitleMode?: string;
  initialTime?: number;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onProviderChange?: (provider: string) => void;
  onStreamError?: (message: string, code?: string) => void;
  onDailyUsage?: (usage: NonNullable<StreamApiResponse['dailyUsage']>) => void;
  onVideoElement?: (videoEl: HTMLVideoElement | null) => void;
  onAvailableQualities?: (qualities: string[]) => void;
  onAvailableSubtitles?: (subtitles: StreamSubtitle[]) => void;
  onIntroData?: (intro?: { start: number; end: number }) => void;
  onBufferProgress?: (bufferedEnd: number, duration: number) => void;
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
  subtitleMode,
  initialTime = 0,
  onPlayStateChange,
  onTimeUpdate,
  onEnded,
  onProviderChange,
  onStreamError,
  onDailyUsage,
  onVideoElement,
  onAvailableQualities,
  onAvailableSubtitles,
  onIntroData,
  onBufferProgress,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const networkRetryCountRef = useRef(0);
  const mediaRecoveryCountRef = useRef(0);
  const triedProvidersRef = useRef<Set<string>>(new Set());
  const appliedInitialTimeRef = useRef(false);

  // Mobile double-tap tracking and seek visual feedback
  const lastTapTimeRef = useRef(0);
  const lastTapXRef = useRef(0);
  const [seekToast, setSeekToast] = useState<{ text: string; side: 'left' | 'right' } | null>(null);
  const seekToastTimerRef = useRef<NodeJS.Timeout | null>(null);
  const singleClickTimerRef = useRef<NodeJS.Timeout | null>(null);

  const triggerSeekFeedback = useCallback((text: string, side: 'left' | 'right') => {
    if (seekToastTimerRef.current) clearTimeout(seekToastTimerRef.current);
    setSeekToast({ text, side });
    seekToastTimerRef.current = setTimeout(() => {
      setSeekToast(null);
    }, 850);
  }, []);

  const applyInitialTime = useCallback(() => {
    if (appliedInitialTimeRef.current) return;
    const video = videoRef.current;
    if (!video || video.readyState < 1) return;
    if (typeof initialTime === 'number' && initialTime > 0) {
      try {
        video.currentTime = initialTime;
        appliedInitialTimeRef.current = true;
      } catch {
        // ignore seek exception before buffer ready
      }
    } else {
      appliedInitialTimeRef.current = true;
    }
  }, [initialTime]);

  const preferredQualityRef = useRef(preferredQuality);
  const onProviderChangeRef = useRef(onProviderChange);
  const onStreamErrorRef = useRef(onStreamError);
  const onDailyUsageRef = useRef(onDailyUsage);

  useEffect(() => {
    preferredQualityRef.current = preferredQuality;
  }, [preferredQuality]);

  useEffect(() => {
    onProviderChangeRef.current = onProviderChange;
  }, [onProviderChange]);

  useEffect(() => {
    onStreamErrorRef.current = onStreamError;
  }, [onStreamError]);

  useEffect(() => {
    onDailyUsageRef.current = onDailyUsage;
  }, [onDailyUsage]);

  // Count real playback time, not stream URL requests. Heartbeats are sent
  // only while the video is advancing in a visible, playing tab.
  useEffect(() => {
    let inFlight = false;
    let lastMediaTime = videoRef.current?.currentTime || 0;
    const timer = window.setInterval(async () => {
      const video = videoRef.current;
      const user = auth.currentUser;
      if (!video || !user || user.isAnonymous || video.paused || video.seeking ||
          document.visibilityState !== 'visible' || inFlight) {
        lastMediaTime = video?.currentTime || lastMediaTime;
        return;
      }

      const currentMediaTime = video.currentTime;
      const playedSeconds = Math.max(0, Math.min(20, currentMediaTime - lastMediaTime));
      lastMediaTime = currentMediaTime;
      if (playedSeconds < 1) return;

      inFlight = true;
      try {
        const idToken = await user.getIdToken();
        const response = await fetch('/api/watch-progress', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            title: animeTitle,
            anilistId: anilistId == null ? undefined : String(anilistId),
            episode: episodeNumber,
            playedSeconds,
          }),
        });
        const result = await response.json().catch(() => ({}));
        if (result.dailyUsage) onDailyUsageRef.current?.(result.dailyUsage);
        if (response.status === 403 && result.code === 'DAILY_LIMIT_REACHED') {
          video.pause();
          onStreamErrorRef.current?.(result.error || 'Daily episode limit reached (10/10).', result.code);
        }
      } catch {
        // A missed heartbeat is not counted. The next valid heartbeat retries.
      } finally {
        inFlight = false;
      }
    }, 15000);

    return () => window.clearInterval(timer);
  }, [animeTitle, anilistId, episodeNumber]);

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

  // Sync subtitleMode from props
  useEffect(() => {
    if (subtitleMode === 'off') {
      setSelectedSubtitleIndex(-1);
    } else if (subtitleMode && streamData?.subtitles?.length) {
      const idx = streamData.subtitles.findIndex((s) =>
        s.lang.toLowerCase().includes(subtitleMode.toLowerCase())
      );
      setSelectedSubtitleIndex(idx >= 0 ? idx : 0);
    }
  }, [subtitleMode, streamData]);

  // Reset provider state when switching anime, episode, or audio track
  useEffect(() => {
    appliedInitialTimeRef.current = false;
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
        await auth.authStateReady();
        const headers: Record<string, string> = {};
        if (auth.currentUser && !auth.currentUser.isAnonymous) {
          try {
            const idToken = await auth.currentUser.getIdToken();
            if (idToken) headers.Authorization = `Bearer ${idToken}`;
          } catch {
            // proceed cleanly if token unavailable
          }
        }
        const res = await fetch(`/api/stream?${query.toString()}`, {
          signal: controller.signal,
          headers,
        });
        const rawText = await res.text();
        let data: StreamApiResponse | null = null;
        try {
          data = rawText ? (JSON.parse(rawText) as StreamApiResponse) : null;
        } catch {
          data = null;
        }
        if (cancelled) return;

        if (!res.ok || !Array.isArray(data?.sources) || data.sources.length === 0) {
          const err = new Error(data?.error || `Unable to load this episode right now (${res.status}).`) as Error & { code?: string };
          err.code = data?.code;
          throw err;
        }

        if (data.providerUsed) {
          triedProvidersRef.current.add(data.providerUsed);
        }

        if (data.dailyUsage) {
          onDailyUsageRef.current?.(data.dailyUsage);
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
        const errCode = (err as { code?: string })?.code;
        setLoading(false);
        setErrorMsg(message);
        onStreamErrorRef.current?.(message, errCode);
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
        applyInitialTime();
        video.play().catch(() => {});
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
        applyInitialTime();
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
        applyInitialTime();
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

  // Notify parent of detected qualities and subtitles
  useEffect(() => {
    onAvailableQualities?.(qualityOptions);
  }, [qualityOptions, onAvailableQualities]);

  useEffect(() => {
    if (streamData?.subtitles) {
      onAvailableSubtitles?.(streamData.subtitles);
    }
  }, [streamData?.subtitles, onAvailableSubtitles]);

  useEffect(() => {
    if (streamData) {
      onIntroData?.(streamData.intro);
    }
  }, [streamData, onIntroData]);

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
      {/* Main Video Stage - Clean, pure full container with zero clipping/overlap */}
      <div 
        className="relative w-full h-full bg-black flex items-center justify-center overflow-hidden"
        onTouchEnd={(e) => {
          const now = Date.now();
          const touch = e.changedTouches[0];
          if (!touch) return;
          const timeDiff = now - lastTapTimeRef.current;
          const dist = Math.abs(touch.clientX - lastTapXRef.current);
          if (timeDiff < 350 && dist < 50) {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = touch.clientX - rect.left;
            const video = videoRef.current;
            if (video) {
              if (x > rect.width / 2) {
                video.currentTime = Math.min(video.duration || 9999, video.currentTime + 10);
                triggerSeekFeedback('+10s', 'right');
              } else {
                video.currentTime = Math.max(0, video.currentTime - 10);
                triggerSeekFeedback('-10s', 'left');
              }
            }
            lastTapTimeRef.current = 0;
          } else {
            lastTapTimeRef.current = now;
            lastTapXRef.current = touch.clientX;
          }
        }}
      >
        <video
          ref={videoRef}
          className="w-full h-full object-contain bg-black cursor-pointer"
          playsInline
          crossOrigin="anonymous"
          poster={poster}
          onLoadedMetadata={() => applyInitialTime()}
          onPlay={() => onPlayStateChange?.(true)}
          onPause={() => onPlayStateChange?.(false)}
          onWaiting={() => setBuffering(true)}
          onPlaying={() => {
            setLoading(false);
            setBuffering(false);
            applyInitialTime();
          }}
          onProgress={(e) => {
            const el = e.currentTarget;
            let bufferedEnd = 0;
            try {
              const cur = el.currentTime || 0;
              for (let i = 0; i < el.buffered.length; i++) {
                const start = el.buffered.start(i);
                const end = el.buffered.end(i);
                if (cur >= start - 0.5 && cur <= end + 0.5) {
                  bufferedEnd = Math.max(bufferedEnd, end);
                }
              }
              if (bufferedEnd === 0 && el.buffered.length > 0) {
                bufferedEnd = el.buffered.end(el.buffered.length - 1);
              }
            } catch {
              bufferedEnd = 0;
            }
            onBufferProgress?.(bufferedEnd, el.duration || 0);
          }}
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            let bufferedEnd = 0;
            try {
              const cur = el.currentTime || 0;
              for (let i = 0; i < el.buffered.length; i++) {
                const start = el.buffered.start(i);
                const end = el.buffered.end(i);
                if (cur >= start - 0.5 && cur <= end + 0.5) {
                  bufferedEnd = Math.max(bufferedEnd, end);
                }
              }
            } catch {
              bufferedEnd = 0;
            }
            onBufferProgress?.(bufferedEnd, el.duration || 0);
            onTimeUpdate?.(el.currentTime || 0, el.duration || 0);
          }}
          onEnded={() => {
            onPlayStateChange?.(false);
            onEnded?.();
          }}
          onDoubleClick={(e) => {
            if (singleClickTimerRef.current) {
              clearTimeout(singleClickTimerRef.current);
              singleClickTimerRef.current = null;
            }
            const video = videoRef.current;
            if (!video) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = e.clientX - rect.left;
            if (x > rect.width / 2) {
              video.currentTime = Math.min(video.duration || 9999, video.currentTime + 10);
              triggerSeekFeedback('+10s', 'right');
            } else {
              video.currentTime = Math.max(0, video.currentTime - 10);
              triggerSeekFeedback('-10s', 'left');
            }
          }}
          onClick={() => {
            if (singleClickTimerRef.current) {
              clearTimeout(singleClickTimerRef.current);
              singleClickTimerRef.current = null;
            }
            singleClickTimerRef.current = setTimeout(() => {
              singleClickTimerRef.current = null;
              const video = videoRef.current;
              if (!video) return;
              if (video.paused) {
                video.play().catch(() => {});
              } else {
                video.pause();
              }
            }, 260);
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

        {/* Double-Tap 10s Seek Feedback Indicator */}
        {seekToast && (
          <div
            className={`absolute top-1/2 -translate-y-1/2 z-30 pointer-events-none px-4 py-2 rounded-xl bg-[#08080B]/95 border border-[#873EFF]/45 text-white font-mono font-bold text-sm shadow-lg flex items-center gap-2 transition-all ${
              seekToast.side === 'right' ? 'right-8' : 'left-8'
            }`}
          >
            <i className={`fa-solid ${seekToast.side === 'right' ? 'fa-forward' : 'fa-backward'} text-[#873EFF]`} />
            <span>{seekToast.text}</span>
          </div>
        )}

        {/* Clean Background Loading Overlay */}
        {(loading || buffering) && !errorMsg && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-[#08080B]/85 pointer-events-none px-6 text-center">
            {poster && loading && (
              <img
                src={poster}
                alt=""
                className="absolute inset-0 w-full h-full object-cover opacity-20 pointer-events-none"
              />
            )}
            <div className="relative z-10 w-full max-w-sm space-y-3">
              <div className="mx-auto w-11 h-11 rounded-full border-2 border-[#873EFF]/25 border-t-[#873EFF] animate-spin" />
              <p className="text-xs font-mono text-white/85 tracking-wide">
                {loading ? `Loading Episode ${episodeNumber}...` : 'Buffering...'}
              </p>
            </div>
          </div>
        )}

        {/* Minimal Playback Error Fallback */}
        {errorMsg && (
          <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#08080B]/95 p-6 text-center">
            <div className="max-w-sm w-full rounded-2xl border border-white/10 bg-[#0E0E14] p-6 space-y-4">
              <div className="w-11 h-11 rounded-xl bg-[#873EFF]/15 border border-[#873EFF]/40 text-[#873EFF] flex items-center justify-center mx-auto text-base">
                <i className="fa-solid fa-circle-exclamation" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-bold text-white">Episode Temporarily Unavailable</h4>
                <p className="text-xs text-zinc-400 leading-relaxed">
                  Please retry in a moment or select another episode.
                </p>
              </div>
              <div className="flex items-center justify-center pt-1">
                <button
                  type="button"
                  onClick={handleRetryEpisode}
                  className="px-4 py-2 rounded-xl bg-[#873EFF] hover:bg-[#995CFF] text-white text-xs font-bold transition-colors cursor-pointer flex items-center gap-2"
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
