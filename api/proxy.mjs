// server/streamService.ts
import { ANIME, StreamingServers, SubOrSub } from "@consumet/extensions";
var STREAM_CACHE_TTL_MS = 45 * 1e3;

// server/proxyService.ts
import dns from "node:dns/promises";
import net from "node:net";
import { Readable } from "node:stream";
function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}
var DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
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
    "User-Agent": DEFAULT_USER_AGENT,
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

// server/apiHandlers.ts
async function proxyHandler(req, res) {
  await handleProxyRequest(req, res);
}

// api_proxy_entry.ts
var config = { maxDuration: 30 };
var api_proxy_entry_default = proxyHandler;
export {
  config,
  api_proxy_entry_default as default
};
