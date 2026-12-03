// server/streamService.ts
import crypto from "node:crypto";
import { ANIME, StreamingServers, SubOrSub } from "@consumet/extensions";
var AVAILABLE_PROVIDERS = [
  "hianime",
  "animepahe",
  "animekai",
  "kickassanime"
];
var DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var HIANIME_MIRROR_ORIGIN = "https://hianime.de.com";
var MEGAPLAY_ORIGIN = "https://megaplay.buzz";
var DEFAULT_MEGAPLAY_CRYPTO = {
  encKey: "i?LMTAx0Q6,:}50U",
  encIv: "W0;27ToaUpl_P%'c",
  cdnTokenSecret: "MpCdnT0k3n!9f2K#xQ7vL5mR8wN1pY4s"
};
var PROVIDER_TIMEOUT_MS = 9e3;
var STREAM_CACHE_TTL_MS = 45 * 1e3;
var streamCache = /* @__PURE__ */ new Map();
var anilistTitleCache = /* @__PURE__ */ new Map();
var megaplayCryptoCache = null;
function decodeHtmlEntities(str) {
  return str.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&#x0*27;/gi, "'").replace(/&apos;/g, "'");
}
function normalizeText(value) {
  return decodeHtmlEntities(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}
function extractResultTitle(item) {
  if (typeof item.title === "string") return item.title;
  return item.title?.english || item.title?.romaji || item.title?.userPreferred || item.title?.native || "";
}
function scoreTitleMatch(candidateTitle, targetTitles) {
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
    const strippedCand = normCandidate.replace(/\btv\b/g, "").replace(/\s+/g, " ").trim();
    if (strippedCand === normTarget) {
      bestScore = Math.max(bestScore, 96);
      continue;
    }
    if (normCandidate.startsWith(normTarget) || normTarget.startsWith(normCandidate)) {
      const lenRatio = Math.min(normCandidate.length, normTarget.length) / Math.max(normCandidate.length, normTarget.length);
      bestScore = Math.max(bestScore, 70 + lenRatio * 20);
    }
    const candWords = new Set(normCandidate.split(" ").filter(Boolean));
    const targWords = new Set(normTarget.split(" ").filter(Boolean));
    let overlap = 0;
    for (const w of targWords) {
      if (candWords.has(w)) overlap++;
    }
    const unionSize = (/* @__PURE__ */ new Set([...candWords, ...targWords])).size || 1;
    const jaccard = overlap / unionSize * 65;
    bestScore = Math.max(bestScore, jaccard);
  }
  return bestScore;
}
function selectBestAnimeMatch(results, targetTitles) {
  if (!results || results.length === 0) return null;
  let best = results[0];
  let bestScore = -1;
  for (const item of results) {
    const titleStr = extractResultTitle(item);
    let score = scoreTitleMatch(titleStr, targetTitles);
    const normTitle = normalizeText(titleStr);
    const anyTargetHasBonus = targetTitles.some(
      (t) => /junior high|chibi|recap|ova|movie|special/.test(normalizeText(t))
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
function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then((val) => {
      clearTimeout(timer);
      resolve(val);
    }).catch((err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
async function resolveTitlesFromAnilistId(anilistId) {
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
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { id: numericId } }),
      signal: AbortSignal.timeout(5e3)
    });
    if (!response.ok) return [];
    const json = await response.json();
    const media = json?.data?.Media;
    if (!media) return [];
    const titles = [
      media.title?.english,
      media.title?.romaji,
      ...Array.isArray(media.synonyms) ? media.synonyms.slice(0, 2) : []
    ].filter((t) => typeof t === "string" && t.trim().length > 0);
    const unique = Array.from(new Set(titles));
    anilistTitleCache.set(anilistId, {
      expiresAt: Date.now() + 30 * 60 * 1e3,
      titles: unique
    });
    return unique;
  } catch {
    return [];
  }
}
function parseAttr(attrs, name) {
  const re = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
  const m = attrs.match(re);
  return decodeHtmlEntities((m?.[1] ?? m?.[2] ?? "").trim());
}
function parseMirrorSearchCards(html) {
  const cards = [];
  const blocks = html.split(/<div[^>]*class="[^"]*\bflw-item\b[^"]*"[^>]*>/i).slice(1);
  for (const block of blocks) {
    const linkMatch = block.match(
      /<h3[^>]*class="[^"]*film-name[^"]*"[^>]*>[\s\S]*?<a([^>]*)>([\s\S]*?)<\/a>/i
    );
    if (!linkMatch) continue;
    const attrs = linkMatch[1] || "";
    const title = decodeHtmlEntities(linkMatch[2].replace(/<[^>]+>/g, "").trim());
    const href = parseAttr(attrs, "href");
    if (!href || !title) continue;
    const tipId = block.match(/class="[^"]*film-poster[^"]*"[^>]*data-tip="(\d+)"/i)?.[1] || "";
    const japaneseTitle = parseAttr(attrs, "data-jname") || parseAttr(attrs, "data-jp");
    const typeMatch = block.match(/class="fdi-item"[^>]*>([\s\S]*?)<\/span>/i);
    const mediaType = typeMatch ? typeMatch[1].replace(/<[^>]+>/g, "").trim().toUpperCase() : "";
    const subMatch = block.match(/class="tick-item tick-sub"[^>]*>([\s\S]*?)<\/div>/i);
    const epsMatch = block.match(/class="tick-item tick-eps"[^>]*>([\s\S]*?)<\/div>/i);
    const episodeCount = Number.parseInt((subMatch?.[1] || epsMatch?.[1] || "").replace(/[^\d]/g, ""), 10) || 0;
    cards.push({
      id: tipId || href,
      title,
      japaneseTitle: japaneseTitle || void 0,
      href,
      mediaType,
      episodeCount
    });
  }
  return cards;
}
function selectBestMirrorCard(cards, targetTitles, episodeNumber) {
  if (cards.length === 0) return null;
  const anyTargetHasSpecial = targetTitles.some(
    (t) => /junior high|chibi|recap|ova|movie|special|ona/.test(normalizeText(t))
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
      if (card.mediaType === "TV") score += 12;
      if (card.mediaType === "MOVIE" || card.mediaType === "OVA" || card.mediaType === "SPECIAL") {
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
async function getMegaplayCryptoParams(scriptUrl) {
  if (megaplayCryptoCache && megaplayCryptoCache.expiresAt > Date.now()) {
    return {
      encKey: megaplayCryptoCache.encKey,
      encIv: megaplayCryptoCache.encIv,
      cdnTokenSecret: megaplayCryptoCache.cdnTokenSecret
    };
  }
  if (scriptUrl) {
    try {
      const jsRes = await fetch(scriptUrl, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          Referer: `${MEGAPLAY_ORIGIN}/`
        },
        signal: AbortSignal.timeout(5e3)
      });
      if (jsRes.ok) {
        const js = await jsRes.text();
        const keyMatch = js.match(/SOURCE_ENC_KEY\s*=\s*(["'])(.+?)\1/);
        const ivMatch = js.match(/SOURCE_ENC_IV\s*=\s*(["'])(.+?)\1/);
        const secretMatch = js.match(/CDN_TOKEN_SECRET\s*=\s*(["'])(.+?)\1/);
        if (keyMatch?.[2] && ivMatch?.[2] && secretMatch?.[2]) {
          megaplayCryptoCache = {
            expiresAt: Date.now() + 15 * 60 * 1e3,
            encKey: keyMatch[2],
            encIv: ivMatch[2],
            cdnTokenSecret: secretMatch[2]
          };
          return {
            encKey: keyMatch[2],
            encIv: ivMatch[2],
            cdnTokenSecret: secretMatch[2]
          };
        }
      }
    } catch {
    }
  }
  return DEFAULT_MEGAPLAY_CRYPTO;
}
function decryptMegaplayEnc(encValue, encKey, encIv) {
  try {
    const key = Buffer.alloc(32);
    Buffer.from(encKey, "utf8").copy(key);
    const iv = Buffer.alloc(16);
    Buffer.from(encIv, "utf8").copy(iv);
    let normalizedB64 = encValue.replace(/-/g, "+").replace(/_/g, "/");
    const pad = normalizedB64.length % 4;
    if (pad) {
      normalizedB64 += "====".slice(pad);
    }
    const cipherBuf = Buffer.from(normalizedB64, "base64");
    const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
    const plaintext = Buffer.concat([decipher.update(cipherBuf), decipher.final()]).toString("utf8");
    const parsed = JSON.parse(plaintext);
    if (parsed && typeof parsed.file === "string" && parsed.file.trim()) {
      return { file: parsed.file.trim() };
    }
  } catch {
    return null;
  }
  return null;
}
function signMegaplayCdnUrl(rawUrl, subOrDub, cdnTokenSecret) {
  let finalUrl = rawUrl.trim();
  if (/\/master\.m3u8(?:\?|$)/i.test(finalUrl) && !/[?&]t=/.test(finalUrl)) {
    finalUrl += (finalUrl.includes("?") ? "&" : "?") + `t=${encodeURIComponent(subOrDub)}`;
  }
  const pathMatch = finalUrl.match(/\/([a-f0-9]{32})\/([a-f0-9]{32})\//i);
  if (pathMatch && !/[?&]token=/.test(finalUrl)) {
    const pathKey = `${pathMatch[1].toLowerCase()}/${pathMatch[2].toLowerCase()}`;
    const exp = Math.floor(Date.now() / 1e3) + 90;
    const payload = `${exp}|${pathKey}`;
    const sig = crypto.createHmac("sha256", cdnTokenSecret).update(payload).digest();
    const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const token = `${b64u(payload)}.${b64u(sig)}`;
    finalUrl += (finalUrl.includes("?") ? "&" : "?") + `token=${encodeURIComponent(token)}`;
  }
  return finalUrl;
}
async function resolveMegaplayEmbed(embedUrl, subOrDub) {
  let targetEmbed = embedUrl;
  const embedRes = await fetch(targetEmbed, {
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      Referer: `${HIANIME_MIRROR_ORIGIN}/`
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  });
  let embedHtml = await embedRes.text();
  if (!embedHtml.includes('id="megaplay-player"')) {
    const nestedIframe = embedHtml.match(/<iframe[^>]+src=["']([^"']+)["']/i)?.[1];
    if (nestedIframe) {
      targetEmbed = new URL(nestedIframe, targetEmbed).toString();
      const nestedRes = await fetch(targetEmbed, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          Referer: embedUrl
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
      });
      embedHtml = await nestedRes.text();
    }
  }
  const playerId = embedHtml.match(/id="megaplay-player"[^>]*data-id="([^"]+)"/i)?.[1];
  if (!playerId) {
    throw new Error("Could not locate MegaPlay player id");
  }
  const playerScriptRel = embedHtml.match(/src=["']([^"']*e1-player\.min\.js[^"']*)["']/i)?.[1];
  const playerScriptUrl = playerScriptRel ? new URL(playerScriptRel, targetEmbed).toString() : void 0;
  const cryptoParams = await getMegaplayCryptoParams(playerScriptUrl);
  const cdnVariants = ["", "bcdn", "tcdn"];
  const variantResults = await Promise.allSettled(
    cdnVariants.map(async (cdnKey) => {
      const endpoint = `${MEGAPLAY_ORIGIN}/stream/getSources?id=${encodeURIComponent(playerId)}${cdnKey ? `&s=${encodeURIComponent(cdnKey)}` : ""}`;
      const res = await fetch(endpoint, {
        headers: {
          "User-Agent": DEFAULT_USER_AGENT,
          "X-Requested-With": "XMLHttpRequest",
          Referer: targetEmbed
        },
        signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
      });
      if (!res.ok) throw new Error(`MegaPlay HTTP ${res.status}`);
      return await res.json();
    })
  );
  const sources = [];
  const seenUrls = /* @__PURE__ */ new Set();
  const subtitles = [];
  const seenSubs = /* @__PURE__ */ new Set();
  let intro;
  let outro;
  for (const outcome of variantResults) {
    if (outcome.status !== "fulfilled") continue;
    const data = outcome.value;
    if (!intro && data.intro && (data.intro.start || data.intro.end)) intro = data.intro;
    if (!outro && data.outro && (data.outro.start || data.outro.end)) outro = data.outro;
    if (Array.isArray(data.tracks)) {
      for (const tr of data.tracks) {
        if (!tr?.file || tr.kind === "thumbnails") continue;
        const cleanSubUrl = tr.file.trim();
        if (!seenSubs.has(cleanSubUrl)) {
          seenSubs.add(cleanSubUrl);
          subtitles.push({
            url: cleanSubUrl,
            lang: tr.label || "English"
          });
        }
      }
    }
    const rawFiles = [];
    if (typeof data.enc === "string" && data.enc.trim()) {
      const dec = decryptMegaplayEnc(data.enc.trim(), cryptoParams.encKey, cryptoParams.encIv);
      if (dec?.file) rawFiles.push(dec.file);
    }
    if (Array.isArray(data.sources)) {
      for (const s of data.sources) {
        if (s?.file) rawFiles.push(s.file);
      }
    } else if (data.sources && typeof data.sources === "object" && data.sources.file) {
      rawFiles.push(data.sources.file);
    }
    for (const rawFile of rawFiles) {
      const signed = signMegaplayCdnUrl(rawFile, subOrDub, cryptoParams.cdnTokenSecret);
      const basePath = signed.split("?")[0];
      if (!seenUrls.has(basePath)) {
        seenUrls.add(basePath);
        sources.push({
          url: signed,
          quality: "auto",
          isM3U8: basePath.toLowerCase().includes(".m3u8")
        });
      }
    }
  }
  if (sources.length === 0) {
    throw new Error("MegaPlay returned no playable HLS sources");
  }
  return { sources, subtitles, intro, outro };
}
async function extractViaHianimeMirror(searchTitles, episodeNumber, subOrDub) {
  const primaryQuery = searchTitles[0] || "";
  const strippedQuery = primaryQuery.split(":")[0].trim();
  const candidateQueries = Array.from(
    new Set([primaryQuery, ...searchTitles.slice(1), strippedQuery].filter((q) => q.length > 0))
  );
  let matchedCard = null;
  for (const query of candidateQueries) {
    const searchUrl = `${HIANIME_MIRROR_ORIGIN}/search?keyword=${encodeURIComponent(query)}`;
    const res = await fetch(searchUrl, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Referer: `${HIANIME_MIRROR_ORIGIN}/`
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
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
    throw new Error("No matching anime found");
  }
  const watchUrl = matchedCard.href.replace("/anime/", "/watch/");
  let animeId = /^\d+$/.test(matchedCard.id) ? matchedCard.id : "";
  if (!animeId) {
    const watchRes = await fetch(watchUrl, {
      headers: {
        "User-Agent": DEFAULT_USER_AGENT,
        Referer: `${HIANIME_MIRROR_ORIGIN}/`
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
    });
    if (!watchRes.ok) {
      throw new Error(`Watch page returned HTTP ${watchRes.status}`);
    }
    const watchHtml = await watchRes.text();
    animeId = watchHtml.match(/id="main-wrapper"[^>]*data-id="(\d+)"/i)?.[1] || watchHtml.match(/data-id="(\d+)"/i)?.[1] || "";
  }
  if (!animeId) {
    throw new Error("Could not resolve anime episode list id");
  }
  const epListRes = await fetch(`${HIANIME_MIRROR_ORIGIN}/ajax/episode/list/${animeId}`, {
    headers: {
      "User-Agent": DEFAULT_USER_AGENT,
      "X-Requested-With": "XMLHttpRequest",
      Referer: watchUrl
    },
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
  });
  if (!epListRes.ok) {
    throw new Error(`Episode list returned HTTP ${epListRes.status}`);
  }
  const epListJson = await epListRes.json();
  const epHtml = epListJson?.result || "";
  const epMatches = Array.from(epHtml.matchAll(/<a([^>]*class="[^"]*ep-item[^"]*"[^>]*)>/gi));
  let targetDataIds = "";
  for (const match of epMatches) {
    const attrs = match[1] || "";
    const num = Number.parseFloat(parseAttr(attrs, "data-num") || parseAttr(attrs, "data-slug"));
    if (num === episodeNumber) {
      targetDataIds = parseAttr(attrs, "data-ids");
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
        "User-Agent": DEFAULT_USER_AGENT,
        "X-Requested-With": "XMLHttpRequest",
        Referer: watchUrl
      },
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
    }
  );
  if (!srvRes.ok) {
    throw new Error(`Server list returned HTTP ${srvRes.status}`);
  }
  const srvJson = await srvRes.json();
  const srvHtml = srvJson?.result || "";
  const anchorMatches = Array.from(srvHtml.matchAll(/<a([^>]*data-link-id="[^"]+"[^>]*)>([\s\S]*?)<\/a>/gi));
  const preferredOrder = [subOrDub, subOrDub === "dub" ? "sub" : "dub"];
  const linkCandidates = [];
  for (const wantedType of preferredOrder) {
    const matching = anchorMatches.map((m) => ({
      attrs: m[1] || "",
      name: decodeHtmlEntities((m[2] || "").replace(/<[^>]+>/g, "").trim())
    })).map((item) => ({
      linkId: parseAttr(item.attrs, "data-link-id"),
      type: parseAttr(item.attrs, "data-type").toLowerCase(),
      name: item.name
    })).filter((item) => item.linkId && item.type === wantedType);
    matching.sort((a, b) => {
      const aMega = a.name.toLowerCase().includes("megaplay") ? 0 : 1;
      const bMega = b.name.toLowerCase().includes("megaplay") ? 0 : 1;
      return aMega - bMega;
    });
    linkCandidates.push(...matching);
    if (linkCandidates.length > 0 && wantedType === subOrDub) break;
  }
  if (linkCandidates.length === 0) {
    throw new Error("No episode streams available");
  }
  let lastError = null;
  for (const candidate of linkCandidates) {
    try {
      const serverGetRes = await fetch(
        `${HIANIME_MIRROR_ORIGIN}/ajax/server?get=${encodeURIComponent(candidate.linkId)}`,
        {
          headers: {
            "User-Agent": DEFAULT_USER_AGENT,
            "X-Requested-With": "XMLHttpRequest",
            Referer: watchUrl
          },
          signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS)
        }
      );
      if (!serverGetRes.ok) continue;
      const serverGetJson = await serverGetRes.json();
      const embedUrl = serverGetJson?.result?.url;
      if (!embedUrl) continue;
      const resolved = await resolveMegaplayEmbed(embedUrl, subOrDub);
      return {
        sources: resolved.sources,
        subtitles: resolved.subtitles,
        headers: {
          Referer: `${MEGAPLAY_ORIGIN}/`,
          "User-Agent": DEFAULT_USER_AGENT
        },
        providerUsed: "hianime",
        availableProviders: [...AVAILABLE_PROVIDERS],
        matchedTitle: matchedCard.title,
        episodeId: `${animeId}#ep-${episodeNumber}`,
        intro: resolved.intro,
        outro: resolved.outro
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("Mirror extraction failed");
    }
  }
  throw lastError || new Error("Failed to resolve playable stream");
}
function findEpisode(episodes, episodeNumber) {
  if (!Array.isArray(episodes) || episodes.length === 0) return null;
  const exact = episodes.find((ep) => Number(ep.number) === episodeNumber);
  if (exact) return exact;
  const byIndex = episodes[episodeNumber - 1];
  if (byIndex && (byIndex.number === void 0 || Number(byIndex.number) === episodeNumber)) {
    return byIndex;
  }
  return null;
}
function normalizeProviderResponse(raw, providerId, matchedTitle, episodeId) {
  const rawSources = Array.isArray(raw?.sources) ? raw.sources : [];
  const validSources = rawSources.filter((s) => s && typeof s.url === "string" && s.url.trim().length > 0).map((s) => {
    const cleanUrl = s.url.trim();
    const isM3U8 = typeof s.isM3U8 === "boolean" ? s.isM3U8 : cleanUrl.toLowerCase().includes(".m3u8");
    return {
      url: cleanUrl,
      quality: s.quality ? String(s.quality) : isM3U8 ? "auto" : "default",
      isM3U8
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
  const subtitles = rawSubtitles.filter((sub) => sub && typeof sub.url === "string" && sub.url.trim().length > 0).filter((sub) => {
    const lang = String(sub.lang || "").toLowerCase();
    return !lang.includes("thumbnail");
  }).map((sub) => ({
    url: sub.url.trim(),
    lang: sub.lang ? String(sub.lang) : "English"
  }));
  const rawHeaders = raw?.headers || {};
  const referer = typeof rawHeaders.Referer === "string" && rawHeaders.Referer ? rawHeaders.Referer : typeof rawHeaders.referer === "string" && rawHeaders.referer ? rawHeaders.referer : "";
  const userAgent = typeof rawHeaders["User-Agent"] === "string" && rawHeaders["User-Agent"] ? rawHeaders["User-Agent"] : DEFAULT_USER_AGENT;
  return {
    sources: validSources,
    subtitles,
    headers: {
      Referer: referer,
      "User-Agent": userAgent
    },
    providerUsed: providerId,
    availableProviders: [...AVAILABLE_PROVIDERS],
    matchedTitle,
    episodeId,
    intro: raw.intro,
    outro: raw.outro
  };
}
async function querySingleProvider(providerId, searchTitles, episodeNumber, subOrDub) {
  if (providerId === "hianime") {
    try {
      return await extractViaHianimeMirror(searchTitles, episodeNumber, subOrDub);
    } catch {
    }
  }
  const trackEnum = subOrDub === "dub" ? SubOrSub.DUB : SubOrSub.SUB;
  const primaryQuery = searchTitles[0] || "";
  const strippedQuery = primaryQuery.split(":")[0].trim();
  const candidateQueries = Array.from(
    new Set([primaryQuery, ...searchTitles.slice(1), strippedQuery].filter((q) => q.length > 0))
  );
  let matchedResult = null;
  let fetchInfoFn = null;
  let fetchSourcesFn = null;
  if (providerId === "hianime") {
    const client = new ANIME.Hianime();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, "hianime.search");
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, "hianime.info");
    fetchSourcesFn = async (episodeId) => {
      const serversToTry = [StreamingServers.VidCloud, StreamingServers.MegaCloud, StreamingServers.VidStreaming];
      let lastErr = null;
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
      throw lastErr instanceof Error ? lastErr : new Error("No sources returned");
    };
  } else if (providerId === "animepahe") {
    const client = new ANIME.AnimePahe();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, "animepahe.search");
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, "animepahe.info");
    fetchSourcesFn = (episodeId) => withTimeout(client.fetchEpisodeSources(episodeId), PROVIDER_TIMEOUT_MS, "animepahe.sources");
  } else if (providerId === "animekai") {
    const client = new ANIME.AnimeKai();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, "animekai.search");
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, "animekai.info");
    fetchSourcesFn = (episodeId) => withTimeout(
      client.fetchEpisodeSources(episodeId, void 0, trackEnum),
      PROVIDER_TIMEOUT_MS,
      "animekai.sources"
    );
  } else {
    const client = new ANIME.KickAssAnime();
    for (const q of candidateQueries) {
      const searchRes = await withTimeout(client.search(q), PROVIDER_TIMEOUT_MS, "kickassanime.search");
      matchedResult = selectBestAnimeMatch(searchRes?.results || [], searchTitles);
      if (matchedResult) break;
    }
    fetchInfoFn = (id) => withTimeout(client.fetchAnimeInfo(id), PROVIDER_TIMEOUT_MS, "kickassanime.info");
    fetchSourcesFn = (episodeId) => withTimeout(client.fetchEpisodeSources(episodeId), PROVIDER_TIMEOUT_MS, "kickassanime.sources");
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
  const matchedTitle = extractResultTitle(matchedResult) || searchTitles[0] || "";
  const normalized = normalizeProviderResponse(rawSources, providerId, matchedTitle, episode.id);
  if (!normalized) {
    throw new Error(`No playable streams returned by ${providerId}`);
  }
  return normalized;
}
function normalizeProviderParam(rawProvider) {
  if (!rawProvider) return void 0;
  const cleaned = rawProvider.trim().toLowerCase();
  if (cleaned === "hianime" || cleaned === "zoro") return "hianime";
  if (cleaned === "animepahe" || cleaned === "pahe") return "animepahe";
  if (cleaned === "animekai" || cleaned === "kai") return "animekai";
  if (cleaned === "kickassanime" || cleaned === "kaa") return "kickassanime";
  return void 0;
}
async function extractEpisodeStream(params) {
  const episodeNumber = Math.max(1, Math.floor(params.episode || 1));
  const subOrDub = params.subOrDub === "dub" ? "dub" : "sub";
  const requestedProvider = normalizeProviderParam(params.provider);
  const searchTitles = [];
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
    throw new Error("Provide an anime title or valid anilistId");
  }
  const cacheKey = `${normalizeText(searchTitles[0])}|${params.anilistId || ""}|ep:${episodeNumber}|${requestedProvider || "auto"}|${subOrDub}`;
  const cached = streamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const providerQueue = requestedProvider ? [requestedProvider, ...AVAILABLE_PROVIDERS.filter((p) => p !== requestedProvider)] : [...AVAILABLE_PROVIDERS];
  const errors = [];
  for (const providerId of providerQueue) {
    try {
      const result = await querySingleProvider(providerId, searchTitles, episodeNumber, subOrDub);
      streamCache.set(cacheKey, {
        expiresAt: Date.now() + STREAM_CACHE_TTL_MS,
        data: result
      });
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Provider extraction failed";
      errors.push({ provider: providerId, message });
    }
  }
  const summary = errors.map((e) => `${e.provider}: ${e.message}`).join("; ");
  throw new Error(`All streaming providers failed (${summary})`);
}

// firebase-applet-config.json
var firebase_applet_config_default = {
  projectId: "smart-anagram-0zbz0",
  appId: "1:512803654517:web:edd059250c0666a15c213c",
  apiKey: "AIzaSyD5I2_bHeOeYbLgQKOC8u57CCIrbA_or88",
  authDomain: "smart-anagram-0zbz0.firebaseapp.com",
  firestoreDatabaseId: "ai-studio-soranixtogalaxya-a90b3696-bc3f-4c3f-abe5-33c4c25b0094",
  storageBucket: "smart-anagram-0zbz0.firebasestorage.app",
  messagingSenderId: "512803654517",
  measurementId: "",
  oAuthClientId: "512803654517-36m2fkpetresnu7108n3k6glfp4nh36l.apps.googleusercontent.com",
  recaptchaSiteKey: ""
};

// server/accessControl.ts
var OWNER_EMAIL = "jaydentorru4@gmail.com";
var DAILY_EPISODE_LIMIT = 10;
function decodeFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("stringValue" in val) return String(val.stringValue);
  if ("timestampValue" in val) return String(val.timestampValue);
  if ("arrayValue" in val) {
    const values = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return values.map(decodeFirestoreValue);
  }
  if ("mapValue" in val) {
    const fields = val.mapValue?.fields || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}
function decodeFirestoreDoc(docJson) {
  if (!docJson || typeof docJson !== "object" || !docJson.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}
function getFirestoreBaseUrl() {
  const projectId = firebase_applet_config_default.projectId;
  const databaseId = firebase_applet_config_default.firestoreDatabaseId || "(default)";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}
async function verifyFirebaseIdToken(idToken) {
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebase_applet_config_default.apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken })
      }
    );
    if (!res.ok) return null;
    const data = await res.json();
    const user = Array.isArray(data?.users) ? data.users[0] : null;
    if (!user?.localId) return null;
    if (Array.isArray(user.providerUserInfo) && user.providerUserInfo.length === 0 && !user.email) {
      return null;
    }
    return {
      uid: String(user.localId),
      email: String(user.email || "").trim().toLowerCase(),
      emailVerified: Boolean(user.emailVerified)
    };
  } catch {
    return null;
  }
}
async function fetchFirestoreDoc(docPath, idToken) {
  try {
    const res = await fetch(`${getFirestoreBaseUrl()}/${docPath}`, {
      headers: { Authorization: `Bearer ${idToken}` }
    });
    if (!res.ok) return null;
    const json = await res.json();
    return decodeFirestoreDoc(json);
  } catch {
    return null;
  }
}
function buildEpisodeTrackingKey(title, anilistId, episode = 1) {
  const cleanId = String(anilistId || "").trim();
  if (cleanId) return `${cleanId}:${episode}`;
  const slug = String(title || "anime").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
  return `${slug || "anime"}:${episode}`;
}
async function verifyStreamAccess(req, params) {
  const authHeader = String(req.headers.authorization || "").trim();
  if (!authHeader.startsWith("Bearer ")) {
    return { allowed: true, isGuest: true, unlimited: false };
  }
  const idToken = authHeader.slice("Bearer ".length).trim();
  if (!idToken) {
    return { allowed: true, isGuest: true, unlimited: false };
  }
  const verifiedUser = await verifyFirebaseIdToken(idToken);
  if (!verifiedUser) {
    return {
      allowed: false,
      statusCode: 401,
      code: "AUTH_INVALID",
      error: "Your session expired. Please sign in again to continue streaming."
    };
  }
  const { uid, email, emailVerified } = verifiedUser;
  const episodeKey = buildEpisodeTrackingKey(params.title, params.anilistId, params.episode);
  if (email === OWNER_EMAIL && emailVerified) {
    return {
      allowed: true,
      uid,
      idToken,
      unlimited: true,
      episodeKey,
      isGuest: false
    };
  }
  const [userDoc, adminConfigDoc] = await Promise.all([
    fetchFirestoreDoc(`users/${encodeURIComponent(uid)}`, idToken),
    fetchFirestoreDoc("adminConfig/main", idToken)
  ]);
  if (!userDoc) {
    return {
      allowed: true,
      uid,
      idToken,
      unlimited: false,
      watchedToday: 0,
      remainingToday: DAILY_EPISODE_LIMIT,
      lastEpisodeDate: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
      countedEpisodeKeysToday: [],
      episodeKey,
      isGuest: false
    };
  }
  if (userDoc.isBanned === true) {
    return {
      allowed: false,
      statusCode: 403,
      code: "ACCOUNT_BANNED",
      error: "Your account is currently suspended."
    };
  }
  const roleSet = /* @__PURE__ */ new Set();
  const staffRole = String(userDoc.staffRole || "").trim().toLowerCase();
  if (staffRole && staffRole !== "member") roleSet.add(staffRole);
  if (Array.isArray(userDoc.assignedRoles)) {
    for (const r of userDoc.assignedRoles) {
      const clean = String(r || "").trim().toLowerCase();
      if (clean && clean !== "member") roleSet.add(clean);
    }
  }
  const rolePermissions = adminConfigDoc?.rolePermissions || {};
  let hasRoleUnlimited = false;
  for (const roleKey of roleSet) {
    if (rolePermissions[roleKey]?.unlimitedEpisodeAccess === true) {
      hasRoleUnlimited = true;
      break;
    }
  }
  const hasReferralUnlimited = userDoc.hasUnlimitedStreaming === true || Boolean(userDoc.referredBy) || Number(userDoc.successfulReferrals || 0) > 0;
  if (hasRoleUnlimited || hasReferralUnlimited) {
    return {
      allowed: true,
      uid,
      idToken,
      unlimited: true,
      episodeKey,
      isGuest: false
    };
  }
  const todayStr = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const storedDate = String(userDoc.lastEpisodeDate || "");
  const isSameDay = storedDate === todayStr;
  const countedKeys = isSameDay && Array.isArray(userDoc.countedEpisodeKeysToday) ? userDoc.countedEpisodeKeysToday.map((k) => String(k)) : [];
  const watchedToday = isSameDay ? Math.max(Number(userDoc.episodesWatchedToday || 0), countedKeys.length) : 0;
  if (!countedKeys.includes(episodeKey) && watchedToday >= DAILY_EPISODE_LIMIT) {
    return {
      allowed: false,
      statusCode: 403,
      code: "DAILY_LIMIT_REACHED",
      error: `Daily episode limit reached (${DAILY_EPISODE_LIMIT}/${DAILY_EPISODE_LIMIT}). Invite a friend or redeem a referral code in Referrals to unlock unlimited streaming!`,
      uid,
      unlimited: false,
      watchedToday,
      remainingToday: 0,
      lastEpisodeDate: todayStr,
      countedEpisodeKeysToday: countedKeys,
      episodeKey,
      isGuest: false
    };
  }
  return {
    allowed: true,
    uid,
    idToken,
    unlimited: false,
    watchedToday,
    remainingToday: Math.max(0, DAILY_EPISODE_LIMIT - watchedToday),
    lastEpisodeDate: todayStr,
    countedEpisodeKeysToday: countedKeys,
    episodeKey,
    isGuest: false
  };
}
async function recordEpisodePlaybackUsage(access) {
  if (!access.uid || !access.idToken || access.isGuest) return void 0;
  const todayStr = access.lastEpisodeDate || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  if (access.unlimited) {
    return {
      unlimited: true,
      watchedToday: 0,
      limit: DAILY_EPISODE_LIMIT,
      remaining: DAILY_EPISODE_LIMIT,
      lastEpisodeDate: todayStr,
      countedEpisodeKeysToday: []
    };
  }
  const countedKeys = [...access.countedEpisodeKeysToday || []];
  let watchedToday = access.watchedToday || 0;
  const epKey = access.episodeKey;
  if (epKey && !countedKeys.includes(epKey)) {
    countedKeys.push(epKey);
    watchedToday = Math.max(watchedToday + 1, countedKeys.length);
    try {
      const updateMask = [
        "updateMask.fieldPaths=episodesWatchedToday",
        "updateMask.fieldPaths=lastEpisodeDate",
        "updateMask.fieldPaths=countedEpisodeKeysToday",
        "updateMask.fieldPaths=updatedAt"
      ].join("&");
      await fetch(
        `${getFirestoreBaseUrl()}/users/${encodeURIComponent(access.uid)}?${updateMask}`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${access.idToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            fields: {
              episodesWatchedToday: { integerValue: String(watchedToday) },
              lastEpisodeDate: { stringValue: todayStr },
              countedEpisodeKeysToday: {
                arrayValue: {
                  values: countedKeys.slice(0, 50).map((k) => ({ stringValue: k }))
                }
              },
              updatedAt: { stringValue: (/* @__PURE__ */ new Date()).toISOString() }
            }
          })
        }
      );
    } catch (err) {
      console.warn("[Soranix] Failed to persist backend daily usage count:", err);
    }
  }
  return {
    unlimited: false,
    watchedToday,
    limit: DAILY_EPISODE_LIMIT,
    remaining: Math.max(0, DAILY_EPISODE_LIMIT - watchedToday),
    lastEpisodeDate: todayStr,
    countedEpisodeKeysToday: countedKeys
  };
}

// server/apiHandlers.ts
function sendJson(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
async function streamHandler(req, res) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.end();
    return;
  }
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const title = requestUrl.searchParams.get("title") || void 0;
  const anilistId = requestUrl.searchParams.get("anilistId") || void 0;
  const provider = requestUrl.searchParams.get("provider") || void 0;
  const rawEpisode = requestUrl.searchParams.get("episode") || "1";
  const rawTrack = (requestUrl.searchParams.get("track") || "sub").toLowerCase();
  const episode = Number.parseInt(rawEpisode, 10);
  if (!Number.isFinite(episode) || episode < 1 || episode > 5e3) {
    sendJson(res, 400, {
      error: "Invalid episode number",
      availableProviders: AVAILABLE_PROVIDERS
    });
    return;
  }
  if ((!title || !title.trim()) && (!anilistId || !anilistId.trim())) {
    sendJson(res, 400, {
      error: "Missing required query parameter: title or anilistId",
      availableProviders: AVAILABLE_PROVIDERS
    });
    return;
  }
  try {
    const access = await verifyStreamAccess(req, { title, anilistId, episode });
    if (!access.allowed) {
      sendJson(res, access.statusCode || 403, {
        error: access.error || "Access denied.",
        code: access.code || "ACCESS_DENIED",
        availableProviders: AVAILABLE_PROVIDERS
      });
      return;
    }
    const payload = await extractEpisodeStream({
      title,
      anilistId,
      episode,
      provider,
      subOrDub: rawTrack === "dub" ? "dub" : "sub"
    });
    const dailyUsage = await recordEpisodePlaybackUsage(access);
    sendJson(res, 200, dailyUsage ? { ...payload, dailyUsage } : payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Failed to extract stream";
    sendJson(res, 502, {
      error: message,
      availableProviders: AVAILABLE_PROVIDERS
    });
  }
}

// api_stream_entry.ts
var config = { maxDuration: 30 };
var api_stream_entry_default = streamHandler;
export {
  config,
  api_stream_entry_default as default
};
