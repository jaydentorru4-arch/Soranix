// server/streamService.ts
import { ANIME, StreamingServers, SubOrSub } from "@consumet/extensions";
var STREAM_CACHE_TTL_MS = 45 * 1e3;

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
function getFirestoreBaseUrl() {
  const projectId = firebase_applet_config_default.projectId;
  const databaseId = firebase_applet_config_default.firestoreDatabaseId || "(default)";
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}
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
  const res = await fetch(`${getFirestoreBaseUrl()}/users/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${idToken}` }
  });
  if (!res.ok) return null;
  const json = await res.json();
  return decodeFirestoreDoc(json);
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
  const res = await fetch(`${getFirestoreBaseUrl()}/${docPath}?${params.toString()}`, {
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
function sendJson(res, statusCode, body) {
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
    sendJson(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: "Use POST for shop transactions." });
    return;
  }
  const idToken = extractBearerToken(req);
  if (!idToken) {
    sendJson(res, 401, {
      ok: false,
      code: "AUTH_REQUIRED",
      error: "Please sign in with your Soranix account before accessing the Cosmic Shop."
    });
    return;
  }
  const verifiedUser = await verifyShopAuthToken(idToken);
  if (!verifiedUser) {
    sendJson(res, 401, {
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
    sendJson(res, 400, { ok: false, code: "INVALID_BODY", error: "Invalid JSON request payload." });
    return;
  }
  const itemId = typeof body.itemId === "string" ? body.itemId.trim() : "";
  if (!itemId) {
    sendJson(res, 400, { ok: false, code: "MISSING_ITEM_ID", error: "Missing required itemId." });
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
    sendJson(res, result.statusCode, {
      ok: false,
      code: result.code,
      error: result.message,
      authoritativeState: result.currentState || null
    });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    code: result.code,
    message: result.message,
    item: result.item,
    authoritativeState: result.nextState
  });
}

// server/apiHandlers.ts
async function shopPurchaseHandler(req, res) {
  await handleShopMutationRequest(req, res, "purchase");
}

// api_shop_purchase_entry.ts
var config = { maxDuration: 15 };
var api_shop_purchase_entry_default = shopPurchaseHandler;
export {
  config,
  api_shop_purchase_entry_default as default
};
