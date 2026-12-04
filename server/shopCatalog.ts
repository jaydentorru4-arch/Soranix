export type ShopCategory = 'frame' | 'name_glow' | 'badge';

export interface ShopCatalogItem {
  id: string;
  name: string;
  category: ShopCategory;
  cost: number;
  icon: string;
  desc: string;
  frameClass?: string;
  glowClass?: string;
  badgeTitle?: string;
}

export const DEFAULT_STARTER_INVENTORY = ['frame_galaxy', 'theme_violet'] as const;

export const AUTHORITATIVE_SHOP_CATALOG: readonly ShopCatalogItem[] = Object.freeze([
  // CATEGORY 1: PFP FRAMES (26 items)
  { id: 'frame_standard', name: 'Standard Voyager Frame', category: 'frame', cost: 0, frameClass: 'standard', icon: 'fa-regular fa-square', desc: 'Minimalist frosted border for cosmic apprentices.' },
  { id: 'frame_cyberpunk', name: 'Cyberpunk Neon Frame', category: 'frame', cost: 250, frameClass: 'cyberpunk', icon: 'fa-solid fa-bolt', desc: 'High-contrast cyan & magenta spinning dashed aura.' },
  { id: 'frame_galaxy', name: 'Galaxy Ring Frame', category: 'frame', cost: 300, frameClass: 'galaxy', icon: 'fa-solid fa-circle-notch', desc: 'Pulsing ultraviolet nebula orbit with rotating cosmic ring.' },
  { id: 'frame_flame', name: 'Flame Aura Frame', category: 'frame', cost: 350, frameClass: 'flame', icon: 'fa-solid fa-fire', desc: 'Blazing shonen energy radiating dynamic amber and crimson heat.' },
  { id: 'frame_crown', name: 'Golden Crown Frame', category: 'frame', cost: 500, frameClass: 'crown', icon: 'fa-solid fa-crown', desc: 'Regal golden crown crest for elite anime voyagers.' },
  { id: 'frame_void', name: 'Void Halo Frame', category: 'frame', cost: 450, frameClass: 'void', icon: 'fa-solid fa-atom', desc: 'Pulsing deep ultraviolet event horizon ring.' },
  { id: 'frame_supersaiyan', name: 'Super Saiyan Ki Frame', category: 'frame', cost: 600, frameClass: 'supersaiyan', icon: 'fa-solid fa-burst', desc: 'Intense golden ki aura vibrating with electric sparks.' },
  { id: 'frame_sharingan', name: 'Sharingan Eye Frame', category: 'frame', cost: 650, frameClass: 'sharingan', icon: 'fa-solid fa-eye', desc: 'Three-tomoe crimson eye border steeped in ancient shinobi power.' },
  { id: 'frame_waterdragon', name: 'Water Dragon Wave Frame', category: 'frame', cost: 550, frameClass: 'waterdragon', icon: 'fa-solid fa-water', desc: 'Flowing azure-teal breathing form with crashing surf glow.' },
  { id: 'frame_cursedenergy', name: 'Cursed Energy Frame', category: 'frame', cost: 600, frameClass: 'cursedenergy', icon: 'fa-solid fa-skull', desc: 'Deep indigo spirit mist pulsating with special-grade sorcery.' },
  { id: 'frame_sandevistan', name: 'Sandevistan Overdrive Frame', category: 'frame', cost: 700, frameClass: 'sandevistan', icon: 'fa-solid fa-gauge-high', desc: 'High-speed cyber yellow afterimage trail with optic matrix blur.' },
  { id: 'frame_sakura', name: 'Sakura Petals Frame', category: 'frame', cost: 350, frameClass: 'sakura', icon: 'fa-solid fa-spa', desc: 'Soft pastel pink aura adorned with floating cherry blossom petals.' },
  { id: 'frame_lightning', name: 'High-Voltage Lightning Frame', category: 'frame', cost: 500, frameClass: 'lightning', icon: 'fa-solid fa-bolt-lightning', desc: 'Crackling electric blue and yellow lightning storm perimeter.' },
  { id: 'frame_blooddemon', name: 'Blood Demon Crest Frame', category: 'frame', cost: 650, frameClass: 'blooddemon', icon: 'fa-solid fa-droplet', desc: 'Crimson and magenta demon art sigil glowing under blood moons.' },
  { id: 'frame_iceempress', name: 'Ice Empress Crystal Frame', category: 'frame', cost: 550, frameClass: 'iceempress', icon: 'fa-solid fa-snowflake', desc: 'Sub-zero crystalline frost ring forged from glacial spires.' },
  { id: 'frame_solarflare', name: 'Solar Flare Corona Frame', category: 'frame', cost: 600, frameClass: 'solarflare', icon: 'fa-solid fa-sun', desc: 'Blazing thermonuclear solar prominence erupting in plasma arcs.' },
  { id: 'frame_neondemon', name: 'Neon Demon Horns Frame', category: 'frame', cost: 750, frameClass: 'neondemon', icon: 'fa-solid fa-ghost', desc: 'Cyberpunk Oni mask geometry in ultraviolet neon violet.' },
  { id: 'frame_phoenix', name: 'Phoenix Rebirth Frame', category: 'frame', cost: 800, frameClass: 'phoenix', icon: 'fa-solid fa-dove', desc: 'Radiant eternal flame wings surging from golden embers.' },
  { id: 'frame_prism', name: 'Holo Prism Frame', category: 'frame', cost: 500, frameClass: 'prism', icon: 'fa-solid fa-cubes', desc: 'Chromatic aberration spectrum shifting across RGB facets.' },
  { id: 'frame_cybergrid', name: 'Retro Cyber Grid Frame', category: 'frame', cost: 400, frameClass: 'cybergrid', icon: 'fa-solid fa-terminal', desc: 'Phosphor green matrix terminal grid with animated scanlines.' },
  { id: 'frame_moonlight', name: 'Moonlight Crescent Frame', category: 'frame', cost: 450, frameClass: 'moonlight', icon: 'fa-solid fa-moon', desc: 'Silvery lunar crescent sheen bathed in celestial stardust.' },
  { id: 'frame_toxic', name: 'Biohazard Toxic Frame', category: 'frame', cost: 450, frameClass: 'toxic', icon: 'fa-solid fa-biohazard', desc: 'Radioactive neon lime acid wash with volatile bio-luminescence.' },
  { id: 'frame_angel', name: 'Archangel Halo Frame', category: 'frame', cost: 850, frameClass: 'angel', icon: 'fa-solid fa-feather', desc: 'Divine golden ring crowned with pure radiant luminescence.' },
  { id: 'frame_dragonslayer', name: 'Dragon Slayer Crest Frame', category: 'frame', cost: 900, frameClass: 'dragonslayer', icon: 'fa-solid fa-dragon', desc: 'Dark titanium scales etched with ancient dragon flame runes.' },
  { id: 'frame_titanarmor', name: 'Titan Armored Frame', category: 'frame', cost: 700, frameClass: 'titanarmor', icon: 'fa-solid fa-shield-halved', desc: 'Hardened battle plate forged to withstand wall-level impacts.' },
  { id: 'frame_ninetails', name: 'Nine Tails Chakra Frame', category: 'frame', cost: 950, frameClass: 'ninetails', icon: 'fa-solid fa-paw', desc: 'Legendary vermilion chakra beast shroud burning with raw fury.' },

  // CATEGORY 2: NAME GLOWS (12 items)
  { id: 'glow_cyan', name: 'Electric Cyan Glow', category: 'name_glow', cost: 300, glowClass: 'name-glow-cyan', icon: 'fa-solid fa-wand-magic-sparkles', desc: 'Neon cyan atmospheric luminescence across your username.' },
  { id: 'glow_gold', name: 'Solar Gold Glow', category: 'name_glow', cost: 400, glowClass: 'name-glow-gold', icon: 'fa-solid fa-star', desc: 'Rich golden shimmer denoting prestige and high watch-time.' },
  { id: 'glow_crimson', name: 'Blood Crimson Glow', category: 'name_glow', cost: 450, glowClass: 'name-glow-crimson', icon: 'fa-solid fa-fire-flame-curved', desc: 'Menacing blood-red aura radiating intense dark battle prowess.' },
  { id: 'glow_purple', name: 'Void Amethyst Glow', category: 'name_glow', cost: 350, glowClass: 'name-glow-purple', icon: 'fa-solid fa-gem', desc: 'Deep ultraviolet void energy humming around your tag.' },
  { id: 'glow_emerald', name: 'Emerald Plasma Glow', category: 'name_glow', cost: 300, glowClass: 'name-glow-emerald', icon: 'fa-solid fa-leaf', desc: 'Vibrant verdant green sheen infused with forest spirit aura.' },
  { id: 'glow_pink', name: 'Hyper Magenta Glow', category: 'name_glow', cost: 350, glowClass: 'name-glow-pink', icon: 'fa-solid fa-heart', desc: 'Vivid cyberpunk hot pink glow favored by elite otaku.' },
  { id: 'glow_rainbow', name: 'Chroma Rainbow Prism', category: 'name_glow', cost: 800, glowClass: 'name-glow-rainbow', icon: 'fa-solid fa-rainbow', desc: 'Animated spectrum wave constantly cycling prismatic rainbow hues.' },
  { id: 'glow_ice', name: 'Glacial Frost Glow', category: 'name_glow', cost: 400, glowClass: 'name-glow-ice', icon: 'fa-solid fa-icicles', desc: 'Sub-zero crystal light radiating icy mist.' },
  { id: 'glow_fire', name: 'Blazing Firestorm Glow', category: 'name_glow', cost: 450, glowClass: 'name-glow-fire', icon: 'fa-solid fa-fire', desc: 'Scorching orange corona radiating ember embers.' },
  { id: 'glow_white', name: 'Pure Starlight Radiance', category: 'name_glow', cost: 500, glowClass: 'name-glow-white', icon: 'fa-solid fa-certificate', desc: 'Blinding pure white starlight glow cutting through deep space.' },
  { id: 'glow_lime', name: 'Toxic Lime Bio Glow', category: 'name_glow', cost: 300, glowClass: 'name-glow-lime', icon: 'fa-solid fa-biohazard', desc: 'Radioactive green neon charge highlighting your gamer tag.' },
  { id: 'glow_lavender', name: 'Celestial Lavender Glow', category: 'name_glow', cost: 350, glowClass: 'name-glow-lavender', icon: 'fa-solid fa-cloud-moon', desc: 'Serene ethereal lavender mist for cosmic dreamers.' },

  // CATEGORY 4: CHAT BADGES (18 items)
  { id: 'badge_voyager', name: '[VIP Voyager] Badge', category: 'badge', cost: 200, badgeTitle: 'VIP Voyager', icon: 'fa-solid fa-user-astronaut', desc: 'Distinguished pioneer insignia displayed in Global Chat.' },
  { id: 'badge_anime_god', name: '[Anime God] Badge', category: 'badge', cost: 1000, badgeTitle: 'Anime God', icon: 'fa-solid fa-crown', desc: 'Supreme honor badge for voyagers who have seen it all.' },
  { id: 'badge_demon_king', name: '[Demon King] Badge', category: 'badge', cost: 800, badgeTitle: 'Demon King', icon: 'fa-solid fa-skull', desc: 'Menacing title claimed only by commanders of shadow realms.' },
  { id: 'badge_hokage', name: '[Hokage] Badge', category: 'badge', cost: 750, badgeTitle: 'Hokage', icon: 'fa-solid fa-leaf', desc: 'Supreme leader crest of the Hidden Leaf village.' },
  { id: 'badge_hunter_x', name: '[Hunter X] Badge', category: 'badge', cost: 600, badgeTitle: 'Hunter X', icon: 'fa-solid fa-crosshairs', desc: 'Triple-star Hunter license badge denoting elite hunter rank.' },
  { id: 'badge_titan_shifter', name: '[Titan Shifter] Badge', category: 'badge', cost: 700, badgeTitle: 'Titan Shifter', icon: 'fa-solid fa-hand-fist', desc: 'Inheritor badge of ancient titan power beyond the walls.' },
  { id: 'badge_sorcerer', name: '[Sorcerer Supreme] Badge', category: 'badge', cost: 850, badgeTitle: 'Sorcerer Supreme', icon: 'fa-solid fa-hat-wizard', desc: 'Mastery insignia of domain expansions and boundless cursed energy.' },
  { id: 'badge_captain', name: '[Space Captain] Badge', category: 'badge', cost: 500, badgeTitle: 'Space Captain', icon: 'fa-solid fa-compass', desc: 'Fleet commander authority badge on Soranix transmissions.' },
  { id: 'badge_otaku', name: '[Otaku Master] Badge', category: 'badge', cost: 400, badgeTitle: 'Otaku Master', icon: 'fa-solid fa-tv', desc: 'Certified encyclopedia of seasonal anime and classic OVAs.' },
  { id: 'badge_bankai', name: '[Bankai Master] Badge', category: 'badge', cost: 750, badgeTitle: 'Bankai Master', icon: 'fa-solid fa-khanda', desc: 'Soul Reaper captain status unleashing final blade release.' },
  { id: 'badge_cyber_ronin', name: '[Cyber Ronin] Badge', category: 'badge', cost: 600, badgeTitle: 'Cyber Ronin', icon: 'fa-solid fa-shield-virus', desc: 'Masterless mercenary roaming dystopian virtual networks.' },
  { id: 'badge_pirate_king', name: '[Pirate King] Badge', category: 'badge', cost: 900, badgeTitle: 'Pirate King', icon: 'fa-solid fa-anchor', desc: 'The freest traveler sailing toward the One Treasure.' },
  { id: 'badge_alchemist', name: '[Fullmetal] Badge', category: 'badge', cost: 700, badgeTitle: 'Fullmetal Alchemist', icon: 'fa-solid fa-circle-nodes', desc: 'Equivalent exchange state alchemist pocket watch emblem.' },
  { id: 'badge_ghost', name: '[Cyber Ghost] Badge', category: 'badge', cost: 650, badgeTitle: 'Cyber Ghost', icon: 'fa-solid fa-microchip', desc: 'Disembodied consciousness navigating the worldwide net.' },
  { id: 'badge_shadow_monarch', name: '[Shadow Monarch] Badge', category: 'badge', cost: 1200, badgeTitle: 'Shadow Monarch', icon: 'fa-solid fa-dungeon', desc: '"Arise" — Ruler of infinite shadow soldiers and monarch gates.' },
  { id: 'badge_stand_user', name: '[Stand User] Badge', category: 'badge', cost: 650, badgeTitle: 'Stand User', icon: 'fa-solid fa-arrow-trend-up', desc: 'Manifested fighting spirit visible only to fellow Stand users.' },
  { id: 'badge_saiyan_prince', name: '[Saiyan Prince] Badge', category: 'badge', cost: 800, badgeTitle: 'Saiyan Prince', icon: 'fa-solid fa-meteor', desc: 'Royal saiyan crest burning with unyielding proud warrior spirit.' },
  { id: 'badge_celestial', name: '[Celestial Being] Badge', category: 'badge', cost: 950, badgeTitle: 'Celestial Being', icon: 'fa-solid fa-satellite', desc: 'Transcendent star traveler existing beyond time and space.' },
]);

export const SHOP_ITEM_BY_ID: ReadonlyMap<string, ShopCatalogItem> = new Map(
  AUTHORITATIVE_SHOP_CATALOG.map((item) => [item.id, item])
);

export function getAuthoritativeShopItem(itemId: unknown): ShopCatalogItem | null {
  if (typeof itemId !== 'string') return null;
  const clean = itemId.trim();
  if (!clean) return null;
  return SHOP_ITEM_BY_ID.get(clean) || null;
}

export function normalizeInventoryList(rawInventory: unknown): string[] {
  const validSet = new Set<string>(DEFAULT_STARTER_INVENTORY);
  const out: string[] = [];
  const seen = new Set<string>();

  const pushIfValid = (id: unknown) => {
    if (typeof id !== 'string') return;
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
