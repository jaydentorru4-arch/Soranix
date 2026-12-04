// server.ts
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

// server/proxyService.ts
import dns from "node:dns/promises";
import net from "node:net";
import { Readable } from "node:stream";
function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}
var DEFAULT_USER_AGENT2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var MAX_REDIRECTS = 5;
var FETCH_TIMEOUT_MS = 25e3;
function isPrivateOrDisallowedIpv4(ip) {
  const parts = ip.split(".").map((part) => Number.parseInt(part, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}
function isPrivateOrDisallowedIp(ip) {
  const cleaned = ip.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (net.isIPv4(cleaned)) {
    return isPrivateOrDisallowedIpv4(cleaned);
  }
  if (net.isIPv6(cleaned)) {
    if (cleaned === "::" || cleaned === "::1") return true;
    if (cleaned.startsWith("::ffff:")) {
      const mapped = cleaned.slice(7);
      if (net.isIPv4(mapped)) return isPrivateOrDisallowedIpv4(mapped);
    }
    if (cleaned.startsWith("fc") || cleaned.startsWith("fd")) return true;
    if (/^fe[89ab]/.test(cleaned)) return true;
    if (cleaned.startsWith("ff")) return true;
    return false;
  }
  return true;
}
async function assertSafePublicUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid target URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS protocols are supported");
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal")) {
    throw new Error("Disallowed target host");
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrDisallowedIp(hostname)) {
      throw new Error("Disallowed IP target");
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error("Could not resolve upstream host");
  }
  for (const record of records) {
    if (isPrivateOrDisallowedIp(record.address)) {
      throw new Error("Resolved IP target is disallowed");
    }
  }
  return parsed;
}
function parseOptionalReferer(rawReferer) {
  if (typeof rawReferer !== "string" || !rawReferer.trim()) return void 0;
  try {
    const parsed = new URL(rawReferer.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
  } catch {
    return void 0;
  }
  return void 0;
}
function buildProxyUrl(targetUrl, referer) {
  const params = new URLSearchParams();
  params.set("url", targetUrl);
  if (referer) {
    params.set("referer", referer);
  }
  return `/api/proxy?${params.toString()}`;
}
function resolveAbsoluteUrl(candidate, baseUrl) {
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return null;
  }
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return null;
  }
}
function rewriteM3u8Manifest(manifestText, manifestUrl, referer) {
  const lines = manifestText.split(/\r?\n/);
  const rewritten = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith("#")) {
      if (!/URI\s*=\s*"[^"]+"/i.test(line)) {
        return line;
      }
      return line.replace(/URI\s*=\s*"([^"]+)"/gi, (fullMatch, uriValue) => {
        const resolved2 = resolveAbsoluteUrl(uriValue, manifestUrl);
        if (!resolved2) return fullMatch;
        return `URI="${buildProxyUrl(resolved2, referer)}"`;
      });
    }
    const resolved = resolveAbsoluteUrl(trimmed, manifestUrl);
    if (!resolved) return line;
    return buildProxyUrl(resolved, referer);
  });
  return rewritten.join("\n");
}
function inferContentType(targetUrl, upstreamContentType) {
  const lowerPath = targetUrl.split("?")[0].toLowerCase();
  const ct = (upstreamContentType || "").trim();
  const lowerCt = ct.toLowerCase();
  if (lowerCt.includes("trolltech") || lowerCt.includes("linguist")) {
    return "video/mp2t";
  }
  if (lowerPath.endsWith(".vtt")) return "text/vtt; charset=utf-8";
  if (lowerPath.endsWith(".srt")) return "application/x-subrip; charset=utf-8";
  if (lowerPath.endsWith(".m3u8")) return "application/vnd.apple.mpegurl; charset=utf-8";
  if (ct && !lowerCt.startsWith("text/plain")) {
    return ct;
  }
  if (lowerPath.endsWith(".ts")) return "video/mp2t";
  if (lowerPath.endsWith(".m4s")) return "video/iso.segment";
  if (lowerPath.endsWith(".mp4")) return "video/mp4";
  if (lowerPath.endsWith(".key")) return "application/octet-stream";
  return "application/octet-stream";
}
function isM3u8Response(finalUrl, contentType) {
  const ct = (contentType || "").toLowerCase();
  if (ct.includes("mpegurl") || ct.includes("x-mpegurl")) return true;
  const pathOnly = finalUrl.split("?")[0].toLowerCase();
  return pathOnly.endsWith(".m3u8");
}
async function fetchWithValidatedRedirects(initialUrl, headers, signal) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const validatedUrl = await assertSafePublicUrl(currentUrl);
    const response = await fetch(validatedUrl.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        return { response, finalUrl: validatedUrl.toString() };
      }
      try {
        await response.body?.cancel();
      } catch {
      }
      currentUrl = new URL(location, validatedUrl.toString()).toString();
      continue;
    }
    return { response, finalUrl: validatedUrl.toString() };
  }
  throw new Error("Too many redirects from upstream host");
}
async function handleProxyRequest(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type, Accept, Origin");
  res.setHeader(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Content-Type, Accept-Ranges"
  );
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const rawUrl = requestUrl.searchParams.get("url") || "";
  if (!rawUrl) {
    sendJson(res, 400, { error: "Missing required query parameter: url" });
    return;
  }
  const referer = parseOptionalReferer(requestUrl.searchParams.get("referer"));
  const upstreamHeaders = {
    "User-Agent": DEFAULT_USER_AGENT2,
    Accept: "*/*"
  };
  if (referer) {
    upstreamHeaders.Referer = referer;
    try {
      upstreamHeaders.Origin = new URL(referer).origin;
    } catch {
    }
  }
  const clientRange = req.headers.range;
  if (typeof clientRange === "string" && clientRange.trim()) {
    upstreamHeaders.Range = clientRange;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const onClientClose = () => controller.abort();
  req.on("close", onClientClose);
  try {
    const { response: upstreamRes, finalUrl } = await fetchWithValidatedRedirects(
      rawUrl,
      upstreamHeaders,
      controller.signal
    );
    if (!upstreamRes.ok && upstreamRes.status !== 206) {
      sendJson(res, upstreamRes.status, {
        error: `Upstream responded with status ${upstreamRes.status}`
      });
      return;
    }
    const upstreamType = upstreamRes.headers.get("content-type");
    const looksLikeM3u8 = isM3u8Response(finalUrl, upstreamType);
    if (looksLikeM3u8) {
      const manifestText = await upstreamRes.text();
      const rewritten = manifestText.trimStart().startsWith("#EXTM3U") ? rewriteM3u8Manifest(manifestText, finalUrl, referer) : manifestText;
      res.statusCode = 200;
      res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.end(rewritten);
      return;
    }
    const contentLengthHeader = upstreamRes.headers.get("content-length");
    const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : NaN;
    if (!upstreamType?.startsWith("video/") && !upstreamType?.startsWith("audio/") && (!Number.isNaN(contentLength) ? contentLength < 1024 * 1024 : false) && finalUrl.split("?")[0].toLowerCase().endsWith(".txt")) {
      const textBody = await upstreamRes.text();
      if (textBody.trimStart().startsWith("#EXTM3U")) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8");
        res.setHeader("Cache-Control", "no-store");
        res.end(rewriteM3u8Manifest(textBody, finalUrl, referer));
        return;
      }
      res.statusCode = upstreamRes.status;
      res.setHeader("Content-Type", inferContentType(finalUrl, upstreamType));
      res.end(textBody);
      return;
    }
    res.statusCode = upstreamRes.status;
    res.setHeader("Content-Type", inferContentType(finalUrl, upstreamType));
    const acceptRanges = upstreamRes.headers.get("accept-ranges");
    const contentRange = upstreamRes.headers.get("content-range");
    if (acceptRanges) res.setHeader("Accept-Ranges", acceptRanges);
    if (contentRange) res.setHeader("Content-Range", contentRange);
    if (contentLengthHeader && upstreamRes.status === 200) {
      res.setHeader("Content-Length", contentLengthHeader);
    }
    if (!upstreamRes.body) {
      res.end();
      return;
    }
    const nodeStream = Readable.fromWeb(upstreamRes.body);
    nodeStream.on("error", (streamErr) => {
      if (!res.headersSent) {
        sendJson(res, 502, { error: "Upstream stream interrupted" });
      } else {
        res.destroy(streamErr);
      }
    });
    nodeStream.pipe(res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const message = error instanceof Error ? error.message : "Proxy request failed";
    const isClientAbort = message.toLowerCase().includes("abort");
    if (isClientAbort) {
      sendJson(res, 504, { error: "Upstream request timed out" });
      return;
    }
    const isValidationErr = message.includes("Invalid") || message.includes("Disallowed") || message.includes("Only HTTP");
    sendJson(res, isValidationErr ? 400 : 502, { error: message });
  } finally {
    clearTimeout(timeout);
    req.off("close", onClientClose);
  }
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

// server/shopCatalog.ts
var DEFAULT_STARTER_INVENTORY = ["frame_galaxy", "theme_violet"];
var AUTHORITATIVE_SHOP_CATALOG = Object.freeze([
  // CATEGORY 1: PFP FRAMES (26 items)
  { id: "frame_standard", name: "Standard Voyager Frame", category: "frame", cost: 0, frameClass: "standard", icon: "fa-regular fa-square", desc: "Minimalist frosted border for cosmic apprentices." },
  { id: "frame_cyberpunk", name: "Cyberpunk Neon Frame", category: "frame", cost: 250, frameClass: "cyberpunk", icon: "fa-solid fa-bolt", desc: "High-contrast cyan & magenta spinning dashed aura." },
  { id: "frame_galaxy", name: "Galaxy Ring Frame", category: "frame", cost: 300, frameClass: "galaxy", icon: "fa-solid fa-circle-notch", desc: "Pulsing ultraviolet nebula orbit with rotating cosmic ring." },
  { id: "frame_flame", name: "Flame Aura Frame", category: "frame", cost: 350, frameClass: "flame", icon: "fa-solid fa-fire", desc: "Blazing shonen energy radiating dynamic amber and crimson heat." },
  { id: "frame_crown", name: "Golden Crown Frame", category: "frame", cost: 500, frameClass: "crown", icon: "fa-solid fa-crown", desc: "Regal golden crown crest for elite anime voyagers." },
  { id: "frame_void", name: "Void Halo Frame", category: "frame", cost: 450, frameClass: "void", icon: "fa-solid fa-atom", desc: "Pulsing deep ultraviolet event horizon ring." },
  { id: "frame_supersaiyan", name: "Super Saiyan Ki Frame", category: "frame", cost: 600, frameClass: "supersaiyan", icon: "fa-solid fa-burst", desc: "Intense golden ki aura vibrating with electric sparks." },
  { id: "frame_sharingan", name: "Sharingan Eye Frame", category: "frame", cost: 650, frameClass: "sharingan", icon: "fa-solid fa-eye", desc: "Three-tomoe crimson eye border steeped in ancient shinobi power." },
  { id: "frame_waterdragon", name: "Water Dragon Wave Frame", category: "frame", cost: 550, frameClass: "waterdragon", icon: "fa-solid fa-water", desc: "Flowing azure-teal breathing form with crashing surf glow." },
  { id: "frame_cursedenergy", name: "Cursed Energy Frame", category: "frame", cost: 600, frameClass: "cursedenergy", icon: "fa-solid fa-skull", desc: "Deep indigo spirit mist pulsating with special-grade sorcery." },
  { id: "frame_sandevistan", name: "Sandevistan Overdrive Frame", category: "frame", cost: 700, frameClass: "sandevistan", icon: "fa-solid fa-gauge-high", desc: "High-speed cyber yellow afterimage trail with optic matrix blur." },
  { id: "frame_sakura", name: "Sakura Petals Frame", category: "frame", cost: 350, frameClass: "sakura", icon: "fa-solid fa-spa", desc: "Soft pastel pink aura adorned with floating cherry blossom petals." },
  { id: "frame_lightning", name: "High-Voltage Lightning Frame", category: "frame", cost: 500, frameClass: "lightning", icon: "fa-solid fa-bolt-lightning", desc: "Crackling electric blue and yellow lightning storm perimeter." },
  { id: "frame_blooddemon", name: "Blood Demon Crest Frame", category: "frame", cost: 650, frameClass: "blooddemon", icon: "fa-solid fa-droplet", desc: "Crimson and magenta demon art sigil glowing under blood moons." },
  { id: "frame_iceempress", name: "Ice Empress Crystal Frame", category: "frame", cost: 550, frameClass: "iceempress", icon: "fa-solid fa-snowflake", desc: "Sub-zero crystalline frost ring forged from glacial spires." },
  { id: "frame_solarflare", name: "Solar Flare Corona Frame", category: "frame", cost: 600, frameClass: "solarflare", icon: "fa-solid fa-sun", desc: "Blazing thermonuclear solar prominence erupting in plasma arcs." },
  { id: "frame_neondemon", name: "Neon Demon Horns Frame", category: "frame", cost: 750, frameClass: "neondemon", icon: "fa-solid fa-ghost", desc: "Cyberpunk Oni mask geometry in ultraviolet neon violet." },
  { id: "frame_phoenix", name: "Phoenix Rebirth Frame", category: "frame", cost: 800, frameClass: "phoenix", icon: "fa-solid fa-dove", desc: "Radiant eternal flame wings surging from golden embers." },
  { id: "frame_prism", name: "Holo Prism Frame", category: "frame", cost: 500, frameClass: "prism", icon: "fa-solid fa-cubes", desc: "Chromatic aberration spectrum shifting across RGB facets." },
  { id: "frame_cybergrid", name: "Retro Cyber Grid Frame", category: "frame", cost: 400, frameClass: "cybergrid", icon: "fa-solid fa-terminal", desc: "Phosphor green matrix terminal grid with animated scanlines." },
  { id: "frame_moonlight", name: "Moonlight Crescent Frame", category: "frame", cost: 450, frameClass: "moonlight", icon: "fa-solid fa-moon", desc: "Silvery lunar crescent sheen bathed in celestial stardust." },
  { id: "frame_toxic", name: "Biohazard Toxic Frame", category: "frame", cost: 450, frameClass: "toxic", icon: "fa-solid fa-biohazard", desc: "Radioactive neon lime acid wash with volatile bio-luminescence." },
  { id: "frame_angel", name: "Archangel Halo Frame", category: "frame", cost: 850, frameClass: "angel", icon: "fa-solid fa-feather", desc: "Divine golden ring crowned with pure radiant luminescence." },
  { id: "frame_dragonslayer", name: "Dragon Slayer Crest Frame", category: "frame", cost: 900, frameClass: "dragonslayer", icon: "fa-solid fa-dragon", desc: "Dark titanium scales etched with ancient dragon flame runes." },
  { id: "frame_titanarmor", name: "Titan Armored Frame", category: "frame", cost: 700, frameClass: "titanarmor", icon: "fa-solid fa-shield-halved", desc: "Hardened battle plate forged to withstand wall-level impacts." },
  { id: "frame_ninetails", name: "Nine Tails Chakra Frame", category: "frame", cost: 950, frameClass: "ninetails", icon: "fa-solid fa-paw", desc: "Legendary vermilion chakra beast shroud burning with raw fury." },
  // CATEGORY 2: PROFILE BANNERS (15 items)
  { id: "banner_nebula", name: "Infinite Cosmic Nebula", category: "banner", cost: 200, bannerUrl: "https://images.unsplash.com/photo-1506703719100-a0f3a48c0f86?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-image", desc: "Deep violet galactic cloud nursery swirling across dark void." },
  { id: "banner_tokyo_cyber", name: "Neo-Tokyo Cyber City", category: "banner", cost: 350, bannerUrl: "https://images.unsplash.com/photo-1509198397868-475647b2a1e5?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-city", desc: "Futuristic metropolis skyscrapers drenched in magenta rainfall." },
  { id: "banner_shinjuku", name: "Midnight Shinjuku Alley", category: "banner", cost: 400, bannerUrl: "https://images.unsplash.com/photo-1542051841857-5f90071e7989?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-road", desc: "Glowing lantern alleys reflecting neon lights after midnight." },
  { id: "banner_dragon_temple", name: "Dragon Mountain Shrine", category: "banner", cost: 450, bannerUrl: "https://images.unsplash.com/photo-1493976040374-85c8e12f0c0e?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-torii-gate", desc: "Historic mountain temple overlooking mist-covered bamboo peaks." },
  { id: "banner_supernova", name: "Supernova Horizon", category: "banner", cost: 500, bannerUrl: "https://images.unsplash.com/photo-1451187580459-43490279c0fa?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-meteor", desc: "Cataclysmic star collapse shockwaves lighting up deep space." },
  { id: "banner_sakura_moon", name: "Cherry Blossom Blood Moon", category: "banner", cost: 400, bannerUrl: "/assets/images/banner_sakura_moon_1796408670420.jpg", icon: "fa-solid fa-moon", desc: "Full crimson moon illuminating ancient blooming sakura trees." },
  { id: "banner_synthwave", name: "Outrun Synthwave Sunset", category: "banner", cost: 350, bannerUrl: "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-mountain", desc: "Retrofuturistic wireframe grid sunset with digital palms." },
  { id: "banner_singularity", name: "Void Singularity", category: "banner", cost: 600, bannerUrl: "https://images.unsplash.com/photo-1502134249126-9f3755a50d78?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-circle", desc: "Gravitational lensing ring bending spacetime around a black hole." },
  { id: "banner_coral_ruins", name: "Abyssal Sunken Temple", category: "banner", cost: 400, bannerUrl: "https://images.unsplash.com/photo-1518837695005-2083093ee35b?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-water", desc: "Bioluminescent deep-sea ruins humming with ancient forgotten mana." },
  { id: "banner_valhalla", name: "Nordic Valhalla Aurora", category: "banner", cost: 500, bannerUrl: "https://images.unsplash.com/photo-1531366936337-7c912a4589a7?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-wind", desc: "Dancing green and violet northern lights across frozen glaciers." },
  { id: "banner_cyber_alley", name: "Cyberpunk Rainy Alley", category: "banner", cost: 350, bannerUrl: "https://images.unsplash.com/photo-1514565131-fce0801e5785?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-umbrella", desc: "Holographic billboards illuminating reflective puddle ripples." },
  { id: "banner_stargate", name: "Hyperdrive Stargate", category: "banner", cost: 550, bannerUrl: "https://images.unsplash.com/photo-1446776811953-b23d57bd21aa?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-ring", desc: "Colossal orbital accelerator ring bridging distant galactic clusters." },
  { id: "banner_solar_eruption", name: "Solar Corona Eruption", category: "banner", cost: 450, bannerUrl: "https://images.unsplash.com/photo-1447433589675-4aaa569f3e05?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-sun", desc: "Molten prominence arcs leaping millions of kilometers into space." },
  { id: "banner_astral_portal", name: "Astral Realm Gateway", category: "banner", cost: 650, bannerUrl: "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-archway", desc: "Celestial stone archway opening into the infinite star corridor." },
  { id: "banner_mech_hangar", name: "Mecha Orbital Hangar", category: "banner", cost: 500, bannerUrl: "https://images.unsplash.com/photo-1464802686167-b939a6910659?auto=format&fit=crop&w=1600&q=80", icon: "fa-solid fa-robot", desc: "Massive orbital dockyard preparing humanoid combat mechs." },
  // CATEGORY 3: NAME GLOWS (12 items)
  { id: "glow_cyan", name: "Electric Cyan Glow", category: "name_glow", cost: 300, glowClass: "name-glow-cyan", icon: "fa-solid fa-wand-magic-sparkles", desc: "Neon cyan atmospheric luminescence across your username." },
  { id: "glow_gold", name: "Solar Gold Glow", category: "name_glow", cost: 400, glowClass: "name-glow-gold", icon: "fa-solid fa-star", desc: "Rich golden shimmer denoting prestige and high watch-time." },
  { id: "glow_crimson", name: "Blood Crimson Glow", category: "name_glow", cost: 450, glowClass: "name-glow-crimson", icon: "fa-solid fa-fire-flame-curved", desc: "Menacing blood-red aura radiating intense dark battle prowess." },
  { id: "glow_purple", name: "Void Amethyst Glow", category: "name_glow", cost: 350, glowClass: "name-glow-purple", icon: "fa-solid fa-gem", desc: "Deep ultraviolet void energy humming around your tag." },
  { id: "glow_emerald", name: "Emerald Plasma Glow", category: "name_glow", cost: 300, glowClass: "name-glow-emerald", icon: "fa-solid fa-leaf", desc: "Vibrant verdant green sheen infused with forest spirit aura." },
  { id: "glow_pink", name: "Hyper Magenta Glow", category: "name_glow", cost: 350, glowClass: "name-glow-pink", icon: "fa-solid fa-heart", desc: "Vivid cyberpunk hot pink glow favored by elite otaku." },
  { id: "glow_rainbow", name: "Chroma Rainbow Prism", category: "name_glow", cost: 800, glowClass: "name-glow-rainbow", icon: "fa-solid fa-rainbow", desc: "Animated spectrum wave constantly cycling prismatic rainbow hues." },
  { id: "glow_ice", name: "Glacial Frost Glow", category: "name_glow", cost: 400, glowClass: "name-glow-ice", icon: "fa-solid fa-icicles", desc: "Sub-zero crystal light radiating icy mist." },
  { id: "glow_fire", name: "Blazing Firestorm Glow", category: "name_glow", cost: 450, glowClass: "name-glow-fire", icon: "fa-solid fa-fire", desc: "Scorching orange corona radiating ember embers." },
  { id: "glow_white", name: "Pure Starlight Radiance", category: "name_glow", cost: 500, glowClass: "name-glow-white", icon: "fa-solid fa-certificate", desc: "Blinding pure white starlight glow cutting through deep space." },
  { id: "glow_lime", name: "Toxic Lime Bio Glow", category: "name_glow", cost: 300, glowClass: "name-glow-lime", icon: "fa-solid fa-biohazard", desc: "Radioactive green neon charge highlighting your gamer tag." },
  { id: "glow_lavender", name: "Celestial Lavender Glow", category: "name_glow", cost: 350, glowClass: "name-glow-lavender", icon: "fa-solid fa-cloud-moon", desc: "Serene ethereal lavender mist for cosmic dreamers." },
  // CATEGORY 4: CHAT BADGES (18 items)
  { id: "badge_voyager", name: "[VIP Voyager] Badge", category: "badge", cost: 200, badgeTitle: "VIP Voyager", icon: "fa-solid fa-user-astronaut", desc: "Distinguished pioneer insignia displayed in Global Chat." },
  { id: "badge_anime_god", name: "[Anime God] Badge", category: "badge", cost: 1e3, badgeTitle: "Anime God", icon: "fa-solid fa-crown", desc: "Supreme honor badge for voyagers who have seen it all." },
  { id: "badge_demon_king", name: "[Demon King] Badge", category: "badge", cost: 800, badgeTitle: "Demon King", icon: "fa-solid fa-skull", desc: "Menacing title claimed only by commanders of shadow realms." },
  { id: "badge_hokage", name: "[Hokage] Badge", category: "badge", cost: 750, badgeTitle: "Hokage", icon: "fa-solid fa-leaf", desc: "Supreme leader crest of the Hidden Leaf village." },
  { id: "badge_hunter_x", name: "[Hunter X] Badge", category: "badge", cost: 600, badgeTitle: "Hunter X", icon: "fa-solid fa-crosshairs", desc: "Triple-star Hunter license badge denoting elite hunter rank." },
  { id: "badge_titan_shifter", name: "[Titan Shifter] Badge", category: "badge", cost: 700, badgeTitle: "Titan Shifter", icon: "fa-solid fa-hand-fist", desc: "Inheritor badge of ancient titan power beyond the walls." },
  { id: "badge_sorcerer", name: "[Sorcerer Supreme] Badge", category: "badge", cost: 850, badgeTitle: "Sorcerer Supreme", icon: "fa-solid fa-hat-wizard", desc: "Mastery insignia of domain expansions and boundless cursed energy." },
  { id: "badge_captain", name: "[Space Captain] Badge", category: "badge", cost: 500, badgeTitle: "Space Captain", icon: "fa-solid fa-compass", desc: "Fleet commander authority badge on Soranix transmissions." },
  { id: "badge_otaku", name: "[Otaku Master] Badge", category: "badge", cost: 400, badgeTitle: "Otaku Master", icon: "fa-solid fa-tv", desc: "Certified encyclopedia of seasonal anime and classic OVAs." },
  { id: "badge_bankai", name: "[Bankai Master] Badge", category: "badge", cost: 750, badgeTitle: "Bankai Master", icon: "fa-solid fa-khanda", desc: "Soul Reaper captain status unleashing final blade release." },
  { id: "badge_cyber_ronin", name: "[Cyber Ronin] Badge", category: "badge", cost: 600, badgeTitle: "Cyber Ronin", icon: "fa-solid fa-shield-virus", desc: "Masterless mercenary roaming dystopian virtual networks." },
  { id: "badge_pirate_king", name: "[Pirate King] Badge", category: "badge", cost: 900, badgeTitle: "Pirate King", icon: "fa-solid fa-anchor", desc: "The freest traveler sailing toward the One Treasure." },
  { id: "badge_alchemist", name: "[Fullmetal] Badge", category: "badge", cost: 700, badgeTitle: "Fullmetal Alchemist", icon: "fa-solid fa-circle-nodes", desc: "Equivalent exchange state alchemist pocket watch emblem." },
  { id: "badge_ghost", name: "[Cyber Ghost] Badge", category: "badge", cost: 650, badgeTitle: "Cyber Ghost", icon: "fa-solid fa-microchip", desc: "Disembodied consciousness navigating the worldwide net." },
  { id: "badge_shadow_monarch", name: "[Shadow Monarch] Badge", category: "badge", cost: 1200, badgeTitle: "Shadow Monarch", icon: "fa-solid fa-dungeon", desc: '"Arise" \u2014 Ruler of infinite shadow soldiers and monarch gates.' },
  { id: "badge_stand_user", name: "[Stand User] Badge", category: "badge", cost: 650, badgeTitle: "Stand User", icon: "fa-solid fa-arrow-trend-up", desc: "Manifested fighting spirit visible only to fellow Stand users." },
  { id: "badge_saiyan_prince", name: "[Saiyan Prince] Badge", category: "badge", cost: 800, badgeTitle: "Saiyan Prince", icon: "fa-solid fa-meteor", desc: "Royal saiyan crest burning with unyielding proud warrior spirit." },
  { id: "badge_celestial", name: "[Celestial Being] Badge", category: "badge", cost: 950, badgeTitle: "Celestial Being", icon: "fa-solid fa-satellite", desc: "Transcendent star traveler existing beyond time and space." },
  // CATEGORY 5: ANIME STICKERS (15 items)
  { id: "pack_chibi", name: "Chibi Expressions Pack", category: "sticker", cost: 150, icon: "fa-solid fa-face-smile-wink", desc: "Anime reaction stamps: [HYPED], [EPIC], [GG], [SUGOI]", stamps: ["HYPED", "EPIC", "GG", "SUGOI"] },
  { id: "pack_kawaii", name: "Kawaii Anime Sparks", category: "sticker", cost: 150, icon: "fa-solid fa-heart-circle-bolt", desc: "Heart sparks and blushing cute anime reaction emotes.", stamps: ["KAWAII", "SPARK", "BLUSH", "UWU"] },
  { id: "pack_battle", name: "Shonen Battle Shouts", category: "sticker", cost: 200, icon: "fa-solid fa-fire-burner", desc: 'Punchy battle typography: "ORA!", "MUDA!", "PLUS ULTRA!", "BANKAI!"', stamps: ["ORA!", "MUDA!", "PLUS ULTRA!", "BANKAI!"] },
  { id: "pack_food", name: "Ramen & Bento Feast", category: "sticker", cost: 150, icon: "fa-solid fa-bowl-food", desc: "Steaming hot anime dishes: tonkotsu ramen, gyoza, dango, matcha.", stamps: ["RAMEN", "GYOZA", "DANGO", "MATCHA"] },
  { id: "pack_magic", name: "Magic Circle Emotes", category: "sticker", cost: 200, icon: "fa-solid fa-ring", desc: "Glowing occult pentagrams, alchemy seals, and spell arrays.", stamps: ["SEAL", "RUNE", "CAST", "ARCANA"] },
  { id: "pack_rage", name: "Anime Rage Mode", category: "sticker", cost: 150, icon: "fa-solid fa-face-angry", desc: "Popping forehead veins, crimson eye flashes, and steam clouds.", stamps: ["FURY", "SNAP", "STEAM", "RAGE"] },
  { id: "pack_nani", name: "Nani?! Shock Emotes", category: "sticker", cost: 150, icon: "fa-solid fa-face-surprise", desc: "Classic white eye hollow shocks and dramatic speedlines.", stamps: ["NANI?!", "BAKANA!", "SHOCK", "WHOA"] },
  { id: "pack_senpai", name: "Notice Me Senpai Pack", category: "sticker", cost: 200, icon: "fa-solid fa-heart-pulse", desc: "Playful romance tropes and cherry blossom confessions.", stamps: ["SENPAI", "DOKI", "BLOOM", "CHANCE"] },
  { id: "pack_gg", name: "Good Game Transmissions", category: "sticker", cost: 150, icon: "fa-solid fa-gamepad", desc: 'Retro arcade "GG WP", "Level Clear", and "Victory Royale" stamps.', stamps: ["GG WP", "CLEAR", "COMBO", "MVP"] },
  { id: "pack_tea", name: "Dramatic Tea Sips", category: "sticker", cost: 150, icon: "fa-solid fa-mug-hot", desc: "Smug glasses push and calm teacup sipping during chaos.", stamps: ["SIP", "PLANNED", "CALM", "SMUG"] },
  { id: "pack_sweat", name: "Sweatdrop Reactions", category: "sticker", cost: 150, icon: "fa-solid fa-droplet-slash", desc: "Giant cartoon sweat drops and anime facepalms.", stamps: ["YARE YARE", "UH OH", "FACEPALM", "SWEAT"] },
  { id: "pack_hearts", name: "Heart Eyes Anime", category: "sticker", cost: 150, icon: "fa-solid fa-heart", desc: "Floating pink hearts and starry admiration eyes.", stamps: ["ADORED", "STARS", "LOVE", "GLOW"] },
  { id: "pack_ninja", name: "Stealth Ninja Emotes", category: "sticker", cost: 200, icon: "fa-solid fa-mask", desc: "Smoke bombs, shurikens, kunai blades, and shadow clones.", stamps: ["POOF", "KUNAI", "CLONE", "SHINOBI"] },
  { id: "pack_power", name: "Over 9000 Power Pack", category: "sticker", cost: 250, icon: "fa-solid fa-bolt", desc: "Crushing scouters, energy charge flashes, and crater cracks.", stamps: ["OVER 9000", "SURGE", "KAME", "AURA"] },
  { id: "pack_victory", name: "Anime Victory Peace", category: "sticker", cost: 150, icon: "fa-solid fa-hand-peace", desc: "Double peace sign, winks, and confetti celebration bursts.", stamps: ["PEACE", "WINK", "YATTA!", "CHEERS"] }
]);
var SHOP_ITEM_BY_ID = new Map(
  AUTHORITATIVE_SHOP_CATALOG.map((item) => [item.id, item])
);
function getAuthoritativeShopItem(itemId) {
  if (typeof itemId !== "string") return null;
  const clean = itemId.trim();
  if (!clean) return null;
  return SHOP_ITEM_BY_ID.get(clean) || null;
}
function normalizeInventoryList(rawInventory) {
  const validSet = new Set(DEFAULT_STARTER_INVENTORY);
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const pushIfValid = (id) => {
    if (typeof id !== "string") return;
    const clean = id.trim();
    if (!clean || seen.has(clean)) return;
    if (validSet.has(clean) || SHOP_ITEM_BY_ID.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };
  if (Array.isArray(rawInventory)) {
    for (const entry of rawInventory) {
      pushIfValid(entry);
    }
  }
  if (out.length === 0) {
    for (const defId of DEFAULT_STARTER_INVENTORY) {
      pushIfValid(defId);
    }
  }
  return out;
}

// server/shopService.ts
var uidMutationLocks = /* @__PURE__ */ new Map();
async function withUidLock(uid, fn) {
  const prev = uidMutationLocks.get(uid) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current, () => current);
  uidMutationLocks.set(uid, chained);
  try {
    await prev.catch(() => void 0);
    return await fn();
  } finally {
    release();
    if (uidMutationLocks.get(uid) === chained) {
      uidMutationLocks.delete(uid);
    }
  }
}
function getFirestoreBaseUrl2() {
  const projectId = firebase_applet_config_default.projectId;
  const databaseId = firebase_applet_config_default.firestoreDatabaseId || "(default)";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}
function decodeFirestoreValue2(val) {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("stringValue" in val) return String(val.stringValue);
  if ("timestampValue" in val) return String(val.timestampValue);
  if ("arrayValue" in val) {
    const values = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return values.map(decodeFirestoreValue2);
  }
  if ("mapValue" in val) {
    const fields = val.mapValue?.fields || {};
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue2(v);
    }
    return out;
  }
  return null;
}
function decodeFirestoreDoc2(docJson) {
  if (!docJson || typeof docJson !== "object" || !docJson.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreValue2(v);
  }
  return {
    data: out,
    updateTime: typeof docJson.updateTime === "string" ? docJson.updateTime : void 0
  };
}
function encodeFirestoreValue(value) {
  if (value === null || value === void 0) return { nullValue: null };
  if (typeof value === "boolean") return { booleanValue: value };
  if (typeof value === "number") {
    if (Number.isInteger(value)) return { integerValue: String(value) };
    return { doubleValue: value };
  }
  if (typeof value === "string") return { stringValue: value };
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((entry) => encodeFirestoreValue(entry))
      }
    };
  }
  if (typeof value === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== void 0) fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}
async function verifyShopAuthToken(idToken) {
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
function normalizeShopUserState(rawDoc) {
  const rawBalance = Number(rawDoc?.stardust);
  const stardust = Number.isFinite(rawBalance) ? Math.max(0, Math.floor(rawBalance)) : 0;
  const inventory = normalizeInventoryList(rawDoc?.inventory);
  return {
    stardust,
    inventory,
    equippedFrame: typeof rawDoc?.equippedFrame === "string" && rawDoc.equippedFrame.trim() ? rawDoc.equippedFrame.trim().slice(0, 64) : "galaxy",
    bannerDataUrl: typeof rawDoc?.bannerDataUrl === "string" && rawDoc.bannerDataUrl.trim() ? rawDoc.bannerDataUrl.trim() : null,
    equippedNameGlow: typeof rawDoc?.equippedNameGlow === "string" && rawDoc.equippedNameGlow.trim() ? rawDoc.equippedNameGlow.trim().slice(0, 64) : null,
    equippedChatBadge: typeof rawDoc?.equippedChatBadge === "string" && rawDoc.equippedChatBadge.trim() ? rawDoc.equippedChatBadge.trim().slice(0, 64) : null,
    equippedStickerPack: typeof rawDoc?.equippedStickerPack === "string" && rawDoc.equippedStickerPack.trim() ? rawDoc.equippedStickerPack.trim().slice(0, 64) : null,
    isBanned: rawDoc?.isBanned === true
  };
}
function buildSlotUpdateForItem(item) {
  if (item.category === "frame" && item.frameClass) {
    return {
      userSlotFields: {
        equippedFrame: item.frameClass,
        equippedBorder: item.frameClass
      },
      publicSlotFields: {
        equippedFrame: item.frameClass
      }
    };
  }
  if (item.category === "banner" && item.bannerUrl) {
    return {
      userSlotFields: {
        bannerDataUrl: item.bannerUrl
      },
      publicSlotFields: {
        bannerDataUrl: item.bannerUrl
      }
    };
  }
  if (item.category === "name_glow" && item.glowClass) {
    return {
      userSlotFields: {
        equippedNameGlow: item.glowClass
      },
      publicSlotFields: {
        equippedNameGlow: item.glowClass
      }
    };
  }
  if (item.category === "badge" && item.badgeTitle) {
    return {
      userSlotFields: {
        equippedChatBadge: item.badgeTitle
      },
      publicSlotFields: {
        equippedChatBadge: item.badgeTitle
      }
    };
  }
  if (item.category === "sticker") {
    return {
      userSlotFields: {
        equippedStickerPack: item.id
      },
      publicSlotFields: {
        equippedStickerPack: item.id
      }
    };
  }
  return { userSlotFields: {}, publicSlotFields: {} };
}
function evaluateShopPurchase(rawState, itemId) {
  const item = getAuthoritativeShopItem(itemId);
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      code: "INVALID_ITEM",
      message: "That Cosmic Shop item does not exist or is no longer available."
    };
  }
  if (rawState.isBanned) {
    return {
      ok: false,
      statusCode: 403,
      code: "ACCOUNT_BANNED",
      message: "Purchases are disabled while your account is suspended."
    };
  }
  if (rawState.inventory.includes(item.id)) {
    return {
      ok: false,
      statusCode: 409,
      code: "ALREADY_OWNED",
      message: `You already own "${item.name}".`,
      item
    };
  }
  const price = Math.max(0, Math.floor(item.cost));
  if (rawState.stardust < price) {
    return {
      ok: false,
      statusCode: 400,
      code: "INSUFFICIENT_FUNDS",
      message: `Insufficient Stardust. You need ${price.toLocaleString()} Stardust but currently have ${rawState.stardust.toLocaleString()}.`,
      item
    };
  }
  const nextBalance = Math.max(0, rawState.stardust - price);
  const nextInventory = Array.from(/* @__PURE__ */ new Set([...rawState.inventory, item.id]));
  const { userSlotFields, publicSlotFields } = buildSlotUpdateForItem(item);
  const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const changedFields = {
    stardust: nextBalance,
    inventory: nextInventory,
    ...userSlotFields,
    updatedAt
  };
  const publicProfileFields = {
    ...publicSlotFields,
    updatedAt
  };
  const nextState = {
    ...rawState,
    stardust: nextBalance,
    inventory: nextInventory,
    equippedFrame: userSlotFields.equippedFrame ?? rawState.equippedFrame,
    bannerDataUrl: userSlotFields.bannerDataUrl !== void 0 ? userSlotFields.bannerDataUrl : rawState.bannerDataUrl,
    equippedNameGlow: userSlotFields.equippedNameGlow !== void 0 ? userSlotFields.equippedNameGlow : rawState.equippedNameGlow,
    equippedChatBadge: userSlotFields.equippedChatBadge !== void 0 ? userSlotFields.equippedChatBadge : rawState.equippedChatBadge,
    equippedStickerPack: userSlotFields.equippedStickerPack !== void 0 ? userSlotFields.equippedStickerPack : rawState.equippedStickerPack
  };
  return {
    ok: true,
    statusCode: 200,
    code: "PURCHASED",
    message: `Unlocked ${item.name} for ${price === 0 ? "FREE" : `${price.toLocaleString()} Stardust`}!`,
    item,
    nextState,
    changedFields,
    publicProfileFields
  };
}
function evaluateShopEquip(rawState, itemId) {
  const item = getAuthoritativeShopItem(itemId);
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      code: "INVALID_ITEM",
      message: "That Cosmic Shop item does not exist."
    };
  }
  if (rawState.isBanned) {
    return {
      ok: false,
      statusCode: 403,
      code: "ACCOUNT_BANNED",
      message: "Cosmetic changes are disabled while your account is suspended."
    };
  }
  if (!rawState.inventory.includes(item.id)) {
    return {
      ok: false,
      statusCode: 403,
      code: "ITEM_NOT_OWNED",
      message: `Unlock "${item.name}" before equipping it.`,
      item
    };
  }
  const { userSlotFields, publicSlotFields } = buildSlotUpdateForItem(item);
  const updatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const changedFields = {
    ...userSlotFields,
    updatedAt
  };
  const publicProfileFields = {
    ...publicSlotFields,
    updatedAt
  };
  const nextState = {
    ...rawState,
    equippedFrame: userSlotFields.equippedFrame ?? rawState.equippedFrame,
    bannerDataUrl: userSlotFields.bannerDataUrl !== void 0 ? userSlotFields.bannerDataUrl : rawState.bannerDataUrl,
    equippedNameGlow: userSlotFields.equippedNameGlow !== void 0 ? userSlotFields.equippedNameGlow : rawState.equippedNameGlow,
    equippedChatBadge: userSlotFields.equippedChatBadge !== void 0 ? userSlotFields.equippedChatBadge : rawState.equippedChatBadge,
    equippedStickerPack: userSlotFields.equippedStickerPack !== void 0 ? userSlotFields.equippedStickerPack : rawState.equippedStickerPack
  };
  return {
    ok: true,
    statusCode: 200,
    code: "EQUIPPED",
    message: `Equipped ${item.name}!`,
    item,
    nextState,
    changedFields,
    publicProfileFields
  };
}
async function fetchUserFirestoreDoc(uid, idToken) {
  const res = await fetch(`${getFirestoreBaseUrl2()}/users/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${idToken}` }
  });
  if (!res.ok) return null;
  const json = await res.json();
  return decodeFirestoreDoc2(json);
}
async function patchFirestoreDoc(docPath, idToken, fieldsObj, preconditionUpdateTime) {
  const keys = Object.keys(fieldsObj);
  if (keys.length === 0) return { ok: true, status: 200 };
  const params = new URLSearchParams();
  for (const k of keys) {
    params.append("updateMask.fieldPaths", k);
  }
  if (preconditionUpdateTime) {
    params.set("currentDocument.updateTime", preconditionUpdateTime);
  }
  const firestoreFields = {};
  for (const [k, v] of Object.entries(fieldsObj)) {
    firestoreFields[k] = encodeFirestoreValue(v);
  }
  const res = await fetch(`${getFirestoreBaseUrl2()}/${docPath}?${params.toString()}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${idToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ fields: firestoreFields })
  });
  if (res.ok) return { ok: true, status: res.status };
  let errorMessage = `Firestore update failed (${res.status})`;
  try {
    const errJson = await res.json();
    if (errJson?.error?.message) errorMessage = String(errJson.error.message);
  } catch {
  }
  return { ok: false, status: res.status, errorMessage };
}
function sendJson2(res, statusCode, body) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(body));
}
async function readJsonBody(req) {
  const existingBody = req.body;
  if (existingBody && typeof existingBody === "object") {
    return existingBody;
  }
  if (typeof existingBody === "string") {
    try {
      const parsed2 = JSON.parse(existingBody);
      return parsed2 && typeof parsed2 === "object" ? parsed2 : {};
    } catch {
      return {};
    }
  }
  const chunks = [];
  let totalSize = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalSize += buf.length;
    if (totalSize > 16384) {
      throw new Error("Request payload too large");
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  return parsed && typeof parsed === "object" ? parsed : {};
}
function extractBearerToken(req) {
  const authHeader = String(req.headers.authorization || "").trim();
  if (!authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice("Bearer ".length).trim();
  return token || null;
}
async function handleShopCatalogRequest(req, res) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.end();
    return;
  }
  if (req.method !== "GET") {
    sendJson2(res, 405, { ok: false, error: "Method not allowed" });
    return;
  }
  sendJson2(res, 200, {
    ok: true,
    total: AUTHORITATIVE_SHOP_CATALOG.length,
    items: AUTHORITATIVE_SHOP_CATALOG
  });
}
async function handleShopMutationRequest(req, res, action) {
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.end();
    return;
  }
  if (req.method !== "POST") {
    sendJson2(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: "Use POST for shop transactions." });
    return;
  }
  const idToken = extractBearerToken(req);
  if (!idToken) {
    sendJson2(res, 401, {
      ok: false,
      code: "AUTH_REQUIRED",
      error: "Please sign in with your Soranix account before accessing the Cosmic Shop."
    });
    return;
  }
  const verifiedUser = await verifyShopAuthToken(idToken);
  if (!verifiedUser) {
    sendJson2(res, 401, {
      ok: false,
      code: "AUTH_INVALID",
      error: "Your session expired. Please sign in again."
    });
    return;
  }
  let body = {};
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson2(res, 400, { ok: false, code: "INVALID_BODY", error: "Invalid JSON request payload." });
    return;
  }
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!itemId) {
    sendJson2(res, 400, { ok: false, code: "MISSING_ITEM_ID", error: "Missing required itemId." });
    return;
  }
  const result = await withUidLock(verifiedUser.uid, async () => {
    const docSnap = await fetchUserFirestoreDoc(verifiedUser.uid, idToken);
    if (!docSnap) {
      return {
        ok: false,
        statusCode: 404,
        code: "PROFILE_NOT_FOUND",
        message: "Could not load your Soranix profile. Please refresh and try again."
      };
    }
    const currentState = normalizeShopUserState(docSnap.data);
    const evaluation = action === "purchase" ? evaluateShopPurchase(currentState, itemId) : evaluateShopEquip(currentState, itemId);
    if (!evaluation.ok || !evaluation.changedFields || !evaluation.nextState) {
      return {
        ...evaluation,
        currentState
      };
    }
    const patchRes = await patchFirestoreDoc(
      `users/${encodeURIComponent(verifiedUser.uid)}`,
      idToken,
      evaluation.changedFields,
      docSnap.updateTime
    );
    if (!patchRes.ok) {
      const isConflict = patchRes.status === 409 || patchRes.status === 412;
      return {
        ok: false,
        statusCode: isConflict ? 409 : 403,
        code: isConflict ? "CONCURRENT_UPDATE" : "PERSISTENCE_REJECTED",
        message: isConflict ? "Another shop transaction just completed. Please wait a moment and try again." : "Unable to save this shop change right now. Please try again.",
        currentState
      };
    }
    if (evaluation.publicProfileFields && Object.keys(evaluation.publicProfileFields).length > 1) {
      await patchFirestoreDoc(
        `publicProfiles/${encodeURIComponent(verifiedUser.uid)}`,
        idToken,
        evaluation.publicProfileFields
      ).catch(() => void 0);
    }
    return {
      ...evaluation,
      currentState: evaluation.nextState
    };
  });
  if (!result.ok) {
    sendJson2(res, result.statusCode, {
      ok: false,
      code: result.code,
      error: result.message,
      authoritativeState: result.currentState || null
    });
    return;
  }
  sendJson2(res, 200, {
    ok: true,
    code: result.code,
    message: result.message,
    item: result.item,
    authoritativeState: result.nextState
  });
}

// server.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var PORT = Number(process.env.PORT) || 3e3;
async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, providers: AVAILABLE_PROVIDERS });
  });
  app.get("/api/stream", async (req, res) => {
    const title = typeof req.query.title === "string" ? req.query.title : void 0;
    const anilistId = typeof req.query.anilistId === "string" ? req.query.anilistId : void 0;
    const provider = typeof req.query.provider === "string" ? req.query.provider : void 0;
    const rawEpisode = typeof req.query.episode === "string" ? req.query.episode : "1";
    const rawTrack = typeof req.query.track === "string" ? req.query.track.toLowerCase() : "sub";
    const episode = Number.parseInt(rawEpisode, 10);
    if (!Number.isFinite(episode) || episode < 1 || episode > 5e3) {
      res.status(400).json({
        error: "Invalid episode number",
        availableProviders: AVAILABLE_PROVIDERS
      });
      return;
    }
    if ((!title || !title.trim()) && (!anilistId || !anilistId.trim())) {
      res.status(400).json({
        error: "Missing required query parameter: title or anilistId",
        availableProviders: AVAILABLE_PROVIDERS
      });
      return;
    }
    try {
      const access = await verifyStreamAccess(req, { title, anilistId, episode });
      if (!access.allowed) {
        res.status(access.statusCode || 403).json({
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
      res.json(dailyUsage ? { ...payload, dailyUsage } : payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to extract stream";
      res.status(502).json({
        error: message,
        availableProviders: AVAILABLE_PROVIDERS
      });
    }
  });
  app.options("/api/proxy", (req, res) => {
    void handleProxyRequest(req, res);
  });
  app.get("/api/proxy", (req, res) => {
    void handleProxyRequest(req, res);
  });
  app.options("/api/shop/catalog", (req, res) => {
    void handleShopCatalogRequest(req, res);
  });
  app.get("/api/shop/catalog", (req, res) => {
    void handleShopCatalogRequest(req, res);
  });
  app.options("/api/shop/purchase", (req, res) => {
    void handleShopMutationRequest(req, res, "purchase");
  });
  app.post("/api/shop/purchase", (req, res) => {
    void handleShopMutationRequest(req, res, "purchase");
  });
  app.options("/api/shop/equip", (req, res) => {
    void handleShopMutationRequest(req, res, "equip");
  });
  app.post("/api/shop/equip", (req, res) => {
    void handleShopMutationRequest(req, res, "equip");
  });
  const isProd = process.env.NODE_ENV === "production";
  const distDir = path.resolve(__dirname, "dist");
  if (!isProd || !fs.existsSync(distDir)) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const indexHtmlPath = path.join(distDir, "index.html");
    app.use(express.static(distDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith(".html")) {
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
          res.setHeader("Pragma", "no-cache");
          res.setHeader("Expires", "0");
        } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      }
    }));
    app.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(indexHtmlPath);
    });
  }
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`[Soranix] Server running on http://0.0.0.0:${PORT}`);
  });
}
startServer().catch((err) => {
  console.error("[Soranix] Failed to start server:", err);
  process.exit(1);
});
