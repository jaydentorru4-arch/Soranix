import crypto from 'node:crypto';
import { ANIME, StreamingServers, SubOrSub } from '@consumet/extensions';
import type { IAnimeEpisode, IAnimeResult, ISource } from '@consumet/extensions';

export type ProviderId = 'hianime' | 'animepahe' | 'animekai' | 'kickassanime';

export const AVAILABLE_PROVIDERS: ProviderId[] = [
  'hianime',
  'animepahe',
  'animekai',
  'kickassanime',
];

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HIANIME_MIRROR_ORIGIN = 'https://hianime.de.com';
const MEGAPLAY_ORIGIN = 'https://megaplay.buzz';

const DEFAULT_MEGAPLAY_CRYPTO = {
  encKey: 'i?LMTAx0Q6,:}50U',
  encIv: "W0;27ToaUpl_P%'c",
  cdnTokenSecret: 'MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s',
};

const PROVIDER_TIMEOUT_MS = 9000;
const STREAM_CACHE_TTL_MS = 45 * 1000;

export interface NormalizedSource {
  url: string;
  quality: string;
  isM3U8: boolean;
}

export interface NormalizedSubtitle {
  url: string;
  lang: string;
}

export interface StreamExtractionResult {
  sources: NormalizedSource[];
  subtitles: NormalizedSubtitle[];
  headers: {
    Referer: string;
    'User-Agent': string;
  };
  providerUsed: ProviderId;
  availableProviders: ProviderId[];
  matchedTitle?: string;
  episodeId?: string;
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
}

interface CacheEntry {
  expiresAt: number;
  data: StreamExtractionResult;
}

interface MirrorSearchCard {
  id: string;
  title: string;
  japaneseTitle?: string;
  href: string;
  mediaType: string;
  episodeCount: number;
}

const streamCache = new Map<string, CacheEntry>();
const anilistTitleCache = new Map<string, { expiresAt: number; titles: string[] }>();
let megaplayCryptoCache: {
  expiresAt: number;
  encKey: string;
  encIv: string;
  cdnTokenSecret: string;
} | null = null;

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'")
    .replace(/&apos;/g, "'");
}

function normalizeText(value: string): string {
  return decodeHtmlEntities(value)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractResultTitle(item: IAnimeResult): string {
  if (typeof item.title === 'string') return item.title;
  return (
    item.title?.english ||
    item.title?.romaji ||
    item.title?.userPreferred ||
    item.title?.native ||
    ''
  );
}

function scoreTitleMatch(candidateTitle: string, targetTitles: string[]): number {
  const normCandidate = normalizeText(candidateTitle);
  if (!normCandidate) return 0;

  let bestScore = 0;
  for (const target of targetTitles) {
    const normTarget = normalizeText(target);
    if (!normTarget) continue;

    if (normCandidate === normTarget) {
      bestScore = Math.max(bestScore, 100);
      continue;
    }

    // Handle "(TV)" suffix often used on streaming directories
    const strippedCand = normCandidate.replace(/\btv\b/g, '').replace(/\s+/g, ' ').trim();
    if (strippedCand === normTarget) {
      bestScore = Math.max(bestScore, 96);
      continue;
    }

    if (normCandidate.startsWith(normTarget) || normTarget.startsWith(normCandidate)) {
      const lenRatio =
        Math.min(normCandidate.length, normTarget.length) /
        Math.max(normCandidate.length, normTarget.length);
      bestScore = Math.max(bestScore, 70 + lenRatio * 20);
    }

    const candWords = new Set(normCandidate.split(' ').filter(Boolean));
    const targWords = new Set(normTarget.split(' ').filter(Boolean));
    let overlap = 0;
    for (const w of targWords) {
      if (candWords.has(w)) overlap++;
    }
    const unionSize = new Set([...candWords, ...targWords]).size || 1;
    const jaccard = (overlap / unionSize) * 65;
    bestScore = Math.max(bestScore, jaccard);
  }

  return bestScore;
}

function selectBestAnimeMatch(results: IAnimeResult[], targetTitles: string[]): IAnimeResult | null {
  if (!results || results.length === 0) return null;

  let best = results[0];
  let bestScore = -1;

  for (const item of results) {
    const titleStr = extractResultTitle(item);
    let score = scoreTitleMatch(titleStr, targetTitles);
    const normTitle = normalizeText(titleStr);
    const anyTargetHasBonus = targetTitles.some((t) =>
      /junior high|chibi|recap|ova|movie|special/.test(normalizeText(t))
    );
    if (!anyTargetHasBonus && /(junior high|chibi|recap|picture drama|\bova\b|\bmovie\b|\bspecial)/.test(normTitle)) {
      score -= 25;
    }
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  return best;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function resolveTitlesFromAnilistId(anilistId: string): Promise<string[]> {
  const cached = anilistTitleCache.get(anilistId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.titles;
  }

  const numericId = Number.parseInt(anilistId, 10);
  if (!Number.isFinite(numericId) || numericId <= 0) return [];

  const query = `
    query ($id: Int) {
      Media(id: $id, type: ANIME) {
        title {
          english
          romaji
          native
        }
        synonyms
      }
    }
  `;

  try {
    const response = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query, variables: { id: numericId } }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return [];
    const json = (await response.json()) as {
      data?: {
        Media?: {
          title?: { english?: string; romaji?: string; native?: string };
          synonyms?: string[];
        };
      };
    };

    const media = json?.data?.Media;
    if (!media) return [];

    const titles = [
      media.title?.english,
      media.title?.romaji,
      ...(Array.isArray(media.synonyms) ? media.synonyms.slice(0, 2) : []),
    ].filter((t): t is string => typeof t === 'string' && t.trim().length > 0);

    const unique = Array.from(new Set(titles));
    anilistTitleCache.set(anilistId, {
      expiresAt: Date.now() + 30 * 60 * 1000,
      titles: unique,
    });
    return unique;
  } catch {
    return [];
  }
}

function parseAttr(attrs: string, name: string): string {
  const re = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const m = attrs.match(re);
  return decodeHtmlEntities((m?.[1] ?? m?.[2] ?? '').trim());
}

function parseMirrorSearchCards(html: string): MirrorSearchCard[] {
  const cards: MirrorSearchCard[] = [];
  const blocks = html.split(/<div[^>]*class="[^"]*\bflw-item\b[^"]*"[^>]*>/i).slice(1);

  for (const block of blocks) {
    const linkMatch = block.match(
      /<h3[^>]*class="[^"]*film-name[^"]*"[^>]*>[\s\S]*?<a([^>]*)>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;

    const attrs = linkMatch[1] || '';
    const title = decodeHtmlEntities(linkMatch[2].replace(/<[^>]+>/g, '').trim());
    const href = parseAttr(attrs, 'href');
    if (!href || !title) continue;

    const tipId = block.match(/class="[^"]*film-poster[^"]*"[^>]*data-tip="(\d+)"/i)?.[1] || '';
    const japaneseTitle = parseAttr(attrs, 'data-jname') || parseAttr(attrs, 'data-jp');
    const typeMatch = block.match(/class="fdi-item"[^>]*>([\s\S]*?)<\/span>/i);
    const mediaType = typeMatch ? typeMatch[1].replace(/<[^>]+>/g, '').trim().toUpperCase() : '';

    const subMatch = block.match(/class="tick-item tick-sub"[^>]*>([\s\S]*?)<\/div>/i);
    const epsMatch = block.match(/class="tick-item tick-eps"[^>]*>([\s\S]*?)<\/div>/i);
    const episodeCount =
      Number.parseInt((subMatch?.[1] || epsMatch?.[1] || '').replace(/[^\d]/g, ''), 10) || 0;

    cards.push({
      id: tipId || href,
      title,
      japaneseTitle: japaneseTitle || undefined,
      href,
      mediaType,
      episodeCount,
    });
  }

  return cards;
}

function selectBestMirrorCard(
  cards: MirrorSearchCard[],
  targetTitles: string[],
  episodeNumber: number
): MirrorSearchCard | null {
  if (cards.length === 0) return null;

  const anyTargetHasSpecial = targetTitles.some((t) =>
    /junior high|chibi|recap|ova|movie|special|ona/.test(normalizeText(t))
  );

  let best = cards[0];
  let bestScore = -999;

  for (const card of cards) {
    const titleScore = Math.max(
      scoreTitleMatch(card.title, targetTitles),
      card.japaneseTitle ? scoreTitleMatch(card.japaneseTitle, targetTitles) : 0
    );
    let score = titleScore;

    if (!anyTargetHasSpecial) {
      if (card.mediaType === 'TV') score += 12;
      if (card.mediaType === 'MOVIE' || card.mediaType === 'OVA' || card.mediaType === 'SPECIAL') {
        score -= 22;
      }
      if (/(movie|ova|special|recap|chibi)/i.test(card.title)) {
        score -= 20;
      }
    }

    if (card.episodeCount >= episodeNumber) {
      score += 8;
    }

    if (score > bestScore) {
      bestScore = score;
      best = card;
    }
  }

  return best;
}

async function getMegaplayCryptoParams(scriptUrl?: string): Promise<typeof DEFAULT_MEGAPLAY_CRYPTO> {
  if (megaplayCryptoCache && megaplayCryptoCache.expiresAt > Date.now()) {
    return {
      encKey: megaplayCryptoCache.encKey,
      encIv: megaplayCryptoCache.encIv,
      cdnTokenSecret: megaplayCryptoCache.cdnTokenSecret,
    };
  }

  if (scriptUrl) {
    try {
      const jsRes = await fetch(scriptUrl, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: `${MEGAPLAY_ORIGIN}/`,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (jsRes.ok) {
        const js = await jsRes.text();
        const keyMatch = js.match(/SOURCE_ENC_KEY\s*=\s*(["'])(.+?)\1/);
        const ivMatch = js.match(/SOURCE_ENC_IV\s*=\s*(["'])(.+?)\1/);
        const secretMatch = js.match(/CDN_TOKEN_SECRET\s*=\s*(["'])(.+?)\1/);
        if (keyMatch?.[2] && ivMatch?.[2] && secretMatch?.[2]) {
          megaplayCryptoCache = {
            expiresAt: Date.now() + 15 * 60 * 1000,
            encKey: keyMatch[2],
            encIv: ivMatch[2],
            cdnTokenSecret: secretMatch[2],
          };
          return {
            encKey: keyMatch[2],
            encIv: ivMatch[2],
            cdnTokenSecret: secretMatch[2],
          };
        }
      }
    } catch {
      // Fall back to verified constants
    }
  }

  return DEFAULT_MEGAPLAY_CRYPTO;
}

function decryptMegaplayEnc(
  encValue: string,
  encKey: string,
  encIv: string
): { file: string } | null {
  try {
    const key = Buffer.alloc(32);
    Buffer.from(encKey, 'utf8').copy(key);
    const iv = Buffer.alloc(16);
    Buffer.from(encIv, 'utf8').copy(iv);

    let normalizedB64 = encValue.replace(/-/g, '+').replace(/_/g, '/');
    const pad = normalizedB64.length % 4;
    if (pad) {
      normalizedB64 += '===='.slice(pad);
    }

    const cipherBuf = Buffer.from(normalizedB64, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const plaintext = Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext) as { file?: string };
    if (parsed && typeof parsed.file === 'string' && parsed.file.trim()) {
      return { file: parsed.file.trim() };
    }
  } catch {
    return null;
  }
  return null;
}

function signMegaplayCdnUrl(
  rawUrl: string,
  subOrDub: 'sub' | 'dub',
  cdnTokenSecret: string
): string {
  let finalUrl = rawUrl.trim();
  if (/\/master\.m3u8(?:\?|$)/i.test(finalUrl) && !/[?&]t=/.test(finalUrl)) {
    finalUrl += (finalUrl.includes('?') ? '&' : '?') + `t=${encodeURIComponent(subOrDub)}`;
  }

  const pathMatch = finalUrl.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
  if (pathMatch && !/[?&]token=/.test(finalUrl)) {
    const pathKey = `${pathMatch[1].toLowerCase()}/${pathMatch[2].toLowerCase()}`;
    const exp = Math.floor(Date.now() / 1000) + 90;
    const payload = `${exp}|${pathKey}`;
    const sig = crypto.createHmac('sha256', cdnTokenSecret).update(payload).digest();
    const b64u = (buf: Buffer | string) =>
      Buffer.from(buf)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
    const token = `${b64u(payload)}.${b64u(sig)}`;
    finalUrl += (finalUrl.includes('?') ? '&' : '?') + `token=${encodeURIComponent(token)}`;
  }

  return finalUrl;
}

async function resolveMegaplayEmbed(
  embedUrl: string,
  subOrDub: 'sub' | 'dub'
): Promise<{
  sources: NormalizedSource[];
  subtitles: NormalizedSubtitle[];
  intro?: { start: number; end: number };
  outro?: { start: number; end: number };
}> {
  let targetEmbed = embedUrl;
  const embedRes = await fetch(targetEmbed, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      Referer: `${HIANIME_MIRROR_ORIGIN}/`,
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  let embedHtml = await embedRes.text();

  // Some wrapper embeds (e.g. gogoanime.com.by/streaming.php) wrap an iframe to megaplay.buzz
  if (!embedHtml.includes('id="megaplay-player"')) {
    const nestedIframe = embedHtml.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1];
    if (nestedIframe) {
      targetEmbed = new URL(nestedIframe, targetEmbed).toString();
      const nestedRes = await fetch(targetEmbed, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          Referer: embedUrl,
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      embedHtml = await nestedRes.text();
    }
  }

  const playerId = embedHtml.match(/id="megaplay-player"[^>]*data-id="([^"]+)"/i)?.[1];
  if (!playerId) {
    throw new Error('Could not locate MegaPlay player id');
  }

  const playerScriptRel = embedHtml.match(/src=["']([^"']*e1-player\.min\.js[^"']*)["']/i)?.[1];
  const playerScriptUrl = playerScriptRel ? new URL(playerScriptRel, targetEmbed).toString() : undefined;
  const cryptoParams = await getMegaplayCryptoParams(playerScriptUrl);

  const cdnVariants = ['', 'bcdn', 'tcdn'];
  const variantResults = await Promise.allSettled(
    cdnVariants.map(async (cdnKey) => {
      const endpoint = `${MEGAPLAY_ORIGIN}/stream/getSources?id=${encodeURIComponent(playerId)}${
        cdnKey ? `&s=${encodeURIComponent(cdnKey)}` : ''
      }`;
      const res = await fetch(endpoint, {
        headers: {
          'User-Agent': DEFAULT_USER_AGENT,
          'X-Requested-With': 'XMLHttpRequest',
          Referer: targetEmbed,
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`MegaPlay HTTP ${res.status}`);
      return (await res.json()) as {
        sources?: Array<{ file?: string; type?: string }> | { file?: string };
        enc?: string;
        tracks?: Array<{ file?: string; label?: string; kind?: string }>;
        intro?: { start: number; end: number };
        outro?: { start: number; end: number };
      };
    })
  );

  const sources: NormalizedSource[] = [];
  const seenUrls = new Set<string>();
  const subtitles: NormalizedSubtitle[] = [];
  const seenSubs = new Set<string>();
  let intro: { start: number; end: number } | undefined;
  let outro: { start: number; end: number } | undefined;

  for (const outcome of variantResults) {
    if (outcome.status !== 'fulfilled') continue;
    const data = outcome.value;
    if (!intro && data.intro && (data.intro.start || data.intro.end)) intro = data.intro;
    if (!outro && data.outro && (data.outro.start || data.outro.end)) outro = data.outro;

    if (Array.isArray(data.tracks)) {
      for (const tr of data.tracks) {
        if (!tr?.file || tr.kind === 'thumbnails') continue;
        const cleanSubUrl = tr.file.trim();
        if (!seenSubs.has(cleanSubUrl)) {
          seenSubs.add(cleanSubUrl);
          subtitles.push({
            url: cleanSubUrl,
            lang: tr.label || 'English',
          });
        }
      }
    }

    const rawFiles: string[] = [];
    if (typeof data.enc === 'string' && data.enc.trim()) {
      const dec = decryptMegaplayEnc(data.enc.trim(), cryptoParams.encKey, cryptoParams.encIv);
      if (dec?.file) rawFiles.push(dec.file);
    }
    if (Array.isArray(data.sources)) {
      for (const s of data.sources) {
        if (s?.file) rawFiles.push(s.file);
      }
    } else if (data.sources && typeof data.sources === 'object' && data.sources.file) {
      rawFiles.push(data.sources.file);
    }

    for (const rawFile of rawFiles) {
      const signed = signMegaplayCdnUrl(rawFile, subOrDub, cryptoParams.cdnTokenSecret);
      const basePath = signed.split('?')[0];
      if (!seenUrls.has(basePath)) {
        seenUrls.add(basePath);
        sources.push({
          url: signed,
          quality: 'auto',
          isM3U8: basePath.toLowerCase().includes('.m3u8'),
        });
      }
    }
  }

  if (sources.length === 0) {
    throw new Error('MegaPlay returned no playable HLS sources');
  }

  return { sources, subtitles, intro, outro };
}

async function extractViaHianimeMirror(
  searchTitles: string[],
  episodeNumber: number,
  subOrDub: 'sub' | 'dub'
): Promise<StreamExtractionResult> {
  const primaryQuery = searchTitles[0] || '';
  const strippedQuery = primaryQuery.split(':')[0].trim();
  const candidateQueries = Array.from(
    new Set([primaryQuery, ...searchTitles.slice(1), strippedQuery].filter((q) => q.length > 0))
  );

  let matchedCard: MirrorSearchCard | null = null;
  for (const query of candidateQueries) {
    const searchUrl = `${HIANIME_MIRROR_ORIGIN}/search?keyword=${encodeURIComponent(query)}`;
    const res = await fetch(searchUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: `${HIANIME_MIRROR_ORIGIN}/`,
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!res.ok) continue;
    const html = await res.text();
    const cards = parseMirrorSearchCards(html);
    if (cards.length > 0) {
      matchedCard = selectBestMirrorCard(cards, searchTitles, episodeNumber);
      if (matchedCard) break;
    }
  }

  if (!matchedCard) {
    throw new Error('No matching anime found');
  }

  const watchUrl = matchedCard.href.replace('/anime/', '/watch/');
  let animeId = /^\d+$/.test(matchedCard.id) ? matchedCard.id : '';
  if (!animeId) {
    const watchRes = await fetch(watchUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: `${HIANIME_MIRROR_ORIGIN}/`,
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    if (!watchRes.ok) {
      throw new Error(`Watch page returned HTTP ${watchRes.status}`);
    }
    const watchHtml = await watchRes.text();
    animeId =
      watchHtml.match(/id="main-wrapper"[^>]*data-id="(\d+)"/i)?.[1] ||
      watchHtml.match(/data-id="(\d+)"/i)?.[1] ||
      '';
  }
  if (!animeId) {
    throw new Error('Could not resolve anime episode list id');
  }

  const epListRes = await fetch(`${HIANIME_MIRROR_ORIGIN}/ajax/episode/list/${animeId}`, {
    headers: {
      'User-Agent': DEFAULT_USER_AGENT,
      'X-Requested-With': 'XMLHttpRequest',
      Referer: watchUrl,
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
  });
  if (!epListRes.ok) {
    throw new Error(`Episode list returned HTTP ${epListRes.status}`);
  }
  const epListJson = (await epListRes.json()) as { result?: string };
  const epHtml = epListJson?.result || '';

  const epMatches = Array.from(epHtml.matchAll(/<a([^>]*class="[^"]*ep-item[^"]*"[^>]*)>/gi));
  let targetDataIds = '';
  for (const match of epMatches) {
    const attrs = match[1] || '';
    const num = Number.parseFloat(parseAttr(attrs, 'data-num') || parseAttr(attrs, 'data-slug'));
    if (num === episodeNumber) {
      targetDataIds = parseAttr(attrs, 'data-ids');
      break;
    }
  }

  if (!targetDataIds) {
    throw new Error(`Episode ${episodeNumber} not found`);
  }

  const srvRes = await fetch(
    `${HIANIME_MIRROR_ORIGIN}/ajax/server/list?servers=${encodeURIComponent(targetDataIds)}`,
    {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'X-Requested-With': 'XMLHttpRequest',
        Referer: watchUrl,
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    }
  );
  if (!srvRes.ok) {
    throw new Error(`Server list returned HTTP ${srvRes.status}`);
  }
  const srvJson = (await srvRes.json()) as { result?: string };
  const srvHtml = srvJson?.result || '';

  const anchorMatches = Array.from(srvHtml.matchAll(/<a([^>]*data-link-id="[^"]+"[^>]*)>([\s\S]*?)<\/a>/gi));
  const preferredOrder = [subOrDub, subOrDub === 'dub' ? 'sub' : 'dub'];
  const linkCandidates: Array<{ linkId: string; type: string; name: string }> = [];

  for (const wantedType of preferredOrder) {
    const matching = anchorMatches
      .map((m) => ({
        attrs: m[1] || '',
        name: decodeHtmlEntities((m[2] || '').replace(/<[^>]+>/g, '').trim()),
      }))
      .map((item) => ({
        linkId: parseAttr(item.attrs, 'data-link-id'),
        type: parseAttr(item.attrs, 'data-type').toLowerCase(),
        name: item.name,
      }))
      .filter((item) => item.linkId && item.type === wantedType);

    // Prefer Megaplay-1 first since it directly yields multi-CDN HLS + VTT tracks
    matching.sort((a, b) => {
      const aMega = a.name.toLowerCase().includes('megaplay') ? 0 : 1;
      const bMega = b.name.toLowerCase().includes('megaplay') ? 0 : 1;
      return aMega - bMega;
    });

    linkCandidates.push(...matching);
    if (linkCandidates.length > 0 && wantedType === subOrDub) break;
  }

  if (linkCandidates.length === 0) {
    throw new Error('No episode streams available');
  }

  let lastError: Error | null = null;
  for (const candidate of linkCandidates) {
    try {
      const serverGetRes = await fetch(
        `${HIANIME_MIRROR_ORIGIN}/ajax/server?get=${encodeURIComponent(candidate.linkId)}`,
        {
          headers: {
            'User-Agent': DEFAULT_USER_AGENT,
            'X-Requested-With': 'XMLHttpRequest',
            Referer: watchUrl,
          },
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
        }
      );
      if (!serverGetRes.ok) continue;
      const serverGetJson = (await serverGetRes.json()) as {
        status?: number;
        result?: { url?: string };
      };
      const embedUrl = serverGetJson?.result?.url;
      if (!embedUrl) continue;

      const resolved = await resolveMegaplayEmbed(embedUrl, subOrDub);
      return {
        sources: resolved.sources,
        subtitles: resolved.subtitles,
        headers: {
          Referer: `${MEGAPLAY_ORIGIN}/`,
          'User-Agent': DEFAULT_USER_AGENT,
        },
        providerUsed: 'hianime',
        availableProviders: [...AVAILABLE_PROVIDERS],
        matchedTitle: matchedCard.title,
        episodeId: `${animeId}#ep-${episodeNumber}`,
        intro: resolved.intro,
        outro: resolved.outro,
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error('Mirror extraction failed');
    }
  }

  throw lastError || new Error('Failed to resolve playable stream');
}

function findEpisode(episodes: IAnimeEpisode[] | undefined, episodeNumber: number): IAnimeEpisode | null {
  if (!Array.isArray(episodes) || episodes.length === 0) return null;

  const exact = episodes.find((ep) => Number(ep.number) === episodeNumber);
  if (exact) return exact;

  const byIndex = episodes[episodeNumber - 1];
  if (byIndex && (byIndex.number === undefined || Number(byIndex.number) === episodeNumber)) {
    return byIndex;
  }

  return null;
}

function normalizeProviderResponse(
  raw: ISource,
  providerId: ProviderId,
  matchedTitle: string,
  episodeId: string
): StreamExtractionResult | null {
  const rawSources = Array.isArray(raw?.sources) ? raw.sources : [];
  const validSources: NormalizedSource[] = rawSources
    .filter((s) => s && typeof s.url === 'string' && s.url.trim().length > 0)
    .map((s) => {
      const cleanUrl = s.url.trim();
      const isM3U8 =
        typeof s.isM3U8 === 'boolean'
          ? s.isM3U8
          : cleanUrl.toLowerCase().includes('.m3u8');
      return {
        url: cleanUrl,
        quality: s.quality ? String(s.quality) : isM3U8 ? 'auto' : 'default',
        isM3U8,
      };
    });

  if (validSources.length === 0) {
    return null;
  }

  validSources.sort((a, b) => {
    if (a.isM3U8 !== b.isM3U8) return a.isM3U8 ? -1 : 1;
    const qa = Number.parseInt(a.quality, 10) || 0;
    const qb = Number.parseInt(b.quality, 10) || 0;
    return qb - qa;
  });

  const rawSubtitles = Array.isArray(raw?.subtitles) ? raw.subtitles : [];
  const subtitles: NormalizedSubtitle[] = rawSubtitles
    .filter((sub) => sub && typeof sub.url === 'string' && sub.url.trim().length > 0)
    .filter((sub) => {
      const lang = String(sub.lang || '').toLowerCase();
      return !lang.includes('thumbnail');
    })
    .map((sub) => ({
      url: sub.url.trim(),
      lang: sub.lang ? String(sub.lang) : 'English',
    }));

  const rawHeaders = raw?.headers || {};
  const referer =
    typeof rawHeaders.Referer === 'string' && rawHeaders.Referer
      ? rawHeaders.Referer
      : typeof rawHeaders.referer === 'string' && rawHeaders.referer
        ? rawHeaders.referer
        : '';

  const userAgent =
    typeof rawHeaders['User-Agent'] === 'string' && rawHeaders['User-Agent']
      ? rawHeaders['User-Agent']
      : DEFAULT_USER_AGENT;

  return {
    sources: validSources,
    subtitles,
    headers: {
      Referer: referer,
      'User-Agent': userAgent,
    },
    providerUsed: providerId,
    availableProviders: [...AVAILABLE_PROVIDERS],
    matchedTitle,
    episodeId,
    intro: raw.intro,
    outro: raw.outro,
  };
}

async function querySingleProvider(
  providerId: ProviderId,
  searchTitles: string[],
  episodeNumber: number,
  subOrDub: 'sub' | 'dub'
): Promise<StreamExtractionResult> {
  if (providerId === 'hianime') {
    try {
      return await extractViaHianimeMirror(searchTitles, episodeNumber, subOrDub);
    } catch {
      // Fall through to @consumet/extensions Hianime client as secondary backup
    }
  }

  const trackEnum = subOrDub === 'dub' ? SubOrSub.DUB : SubOrSub.SUB;
  const primaryQuery = searchTitles[0] || '';
  const strippedQuery = primaryQuery.split(':')[0].trim();
  const candidateQueries = Array.from(
    new Set([primaryQuery, ...searchTitles.slice(1), strippedQuery].filter((q) => q.length > 0))
  );

  let matchedResult: IAnimeResult | null = null;
  let fetchInfoFn:
    | ((id: string) => Promise<{
        episodes?: IAnimeEpisode[];
        title?: string | { english?: string; romaji?: string };
      }>)
    | null = null;
  let fetchSourcesFn: ((episodeId: string) => Promise<ISource>) | null = null;

  if (providerId === 'hianime') {
    const client = new ANIME.Hianime();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, 'hianime.search');
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, 'hianime.info');
    fetchSourcesFn = async (episodeId) => {
      const serversToTry = [StreamingServers.VidCloud, StreamingServers.MegaCloud, StreamingServers.VidStreaming];
      let lastErr: unknown = null;
      for (const server of serversToTry) {
        try {
          const src = await withTimeout(
            client.fetchEpisodeSources(episodeId, server, trackEnum),
            PROVIDER_TIMEOUT_MS,
            `hianime.sources.${server}`
          );
          if (src?.sources?.length) return src;
        } catch (err) {
          lastErr = err;
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error('No sources returned');
    };
  } else if (providerId === 'animepahe') {
    const client = new ANIME.AnimePahe();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, 'animepahe.search');
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, 'animepahe.info');
    fetchSourcesFn = (episodeId) =>
      withTimeout(client.fetchEpisodeSources(episodeId), PROVIDER_TIMEOUT_MS, 'animepahe.sources');
  } else if (providerId === 'animekai') {
    const client = new ANIME.AnimeKai();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, 'animekai.search');
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, 'animekai.info');
    fetchSourcesFn = (episodeId) =>
      withTimeout(
        client.fetchEpisodeSources(episodeId, undefined, trackEnum),
        PROVIDER_TIMEOUT_MS,
        'animekai.sources'
      );
  } else {
    const client = new ANIME.KickAssAnime();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, 'kickassanime.search');
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) =>
      withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, 'kickassanime.info');
    fetchSourcesFn = (episodeId) =>
      withTimeout(client.fetchEpisodeSources(episodeId), PROVIDER_TIMEOUT_MS, 'kickassanime.sources');
  }

  if (!matchedResult || !fetchInfoFn || !fetchSourcesFn) {
    throw new Error(`No matching anime found on ${providerId}`);
  }

  const animeInfo = await fetchInfoFn(matchedResult.id);
  const episode = findEpisode(animeInfo?.episodes, episodeNumber);
  if (!episode) {
    throw new Error(`Episode ${episodeNumber} not found on ${providerId}`);
  }

  const rawSources = await fetchSourcesFn(episode.id);
  const matchedTitle = extractResultTitle(matchedResult) || searchTitles[0] || '';
  const normalized = normalizeProviderResponse(rawSources, providerId, matchedTitle, episode.id);

  if (!normalized) {
    throw new Error(`No playable streams returned by ${providerId}`);
  }

  return normalized;
}

export function normalizeProviderParam(rawProvider: string | undefined): ProviderId | undefined {
  if (!rawProvider) return undefined;
  const cleaned = rawProvider.trim().toLowerCase();
  if (cleaned === 'hianime' || cleaned === 'zoro') return 'hianime';
  if (cleaned === 'animepahe' || cleaned === 'pahe') return 'animepahe';
  if (cleaned === 'animekai' || cleaned === 'kai') return 'animekai';
  if (cleaned === 'kickassanime' || cleaned === 'kaa') return 'kickassanime';
  return undefined;
}

export async function extractEpisodeStream(params: {
  title?: string;
  anilistId?: string;
  episode: number;
  provider?: string;
  subOrDub?: 'sub' | 'dub';
}): Promise<StreamExtractionResult> {
  const episodeNumber = Math.max(1, Math.floor(params.episode || 1));
  const subOrDub: 'sub' | 'dub' = params.subOrDub === 'dub' ? 'dub' : 'sub';
  const requestedProvider = normalizeProviderParam(params.provider);

  const searchTitles: string[] = [];
  if (params.title && params.title.trim()) {
    searchTitles.push(params.title.trim());
  }
  if (params.anilistId && params.anilistId.trim()) {
    const anilistTitles = await resolveTitlesFromAnilistId(params.anilistId.trim());
    for (const t of anilistTitles) {
      if (!searchTitles.some((existing) => normalizeText(existing) === normalizeText(t))) {
        searchTitles.push(t);
      }
    }
  }

  if (searchTitles.length === 0) {
    throw new Error('Provide an anime title or valid anilistId');
  }

  const cacheKey = `${normalizeText(searchTitles[0])}|${params.anilistId || ''}|ep:${episodeNumber}|${requestedProvider || 'auto'}|${subOrDub}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const providerQueue: ProviderId[] = requestedProvider
    ? [requestedProvider, ...AVAILABLE_PROVIDERS.filter((p) => p !== requestedProvider)]
    : [...AVAILABLE_PROVIDERS];

  const errors: Array<{ provider: ProviderId; message: string }> = [];

  for (const providerId of providerQueue) {
    try {
      const result = await querySingleProvider(providerId, searchTitles, episodeNumber, subOrDub);
      streamCache.set(cacheKey, {
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        data: result,
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Provider extraction failed';
      errors.push({ provider: providerId, message });
    }
  }

  const summary = errors.map((e) => `${e.provider}: ${e.message}`).join('; ');
  throw new Error(`All streaming providers failed (${summary})`);
}
