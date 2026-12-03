// server/streamService.ts
import { ANIME, StreamingServers, SubOrSub } from "@consumet/extensions";
var AVAILABLE_PROVIDERS = [
  "hianime",
  "animepahe",
  "animekai",
  "kickassanime"
];
var STREAM_CACHE_TTL_MS = 45 * 1e3;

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
function healthHandler(_req, res) {
  sendJson(res, 200, { ok: true, providers: AVAILABLE_PROVIDERS });
}

// api_health_entry.ts
var api_health_entry_default = healthHandler;
export {
  api_health_entry_default as default
};
