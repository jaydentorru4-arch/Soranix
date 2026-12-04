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

// server/shopCatalog.ts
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
