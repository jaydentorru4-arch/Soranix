import type { IncomingMessage, ServerResponse } from 'node:http';
import firebaseConfig from '../firebase-applet-config.json';
import {
  AUTHORITATIVE_SHOP_CATALOG,
  getAuthoritativeShopItem,
  normalizeInventoryList,
  type ShopCatalogItem,
} from './shopCatalog.ts';

export interface VerifiedAuthUser {
  uid: string;
  email: string;
  emailVerified: boolean;
}

export interface ShopUserState {
  stardust: number;
  inventory: string[];
  equippedFrame: string;
  bannerDataUrl: string | null;
  equippedNameGlow: string | null;
  equippedChatBadge: string | null;
  equippedStickerPack: string | null;
  isBanned?: boolean;
}

export interface ShopEvaluationResult {
  ok: boolean;
  statusCode: number;
  code: string;
  message: string;
  item?: ShopCatalogItem;
  nextState?: ShopUserState;
  changedFields?: Record<string, any>;
  publicProfileFields?: Record<string, any>;
}

const uidMutationLocks = new Map<string, Promise<unknown>>();

async function withUidLock<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const prev = uidMutationLocks.get(uid) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current, () => current);
  uidMutationLocks.set(uid, chained);
  try {
    await prev.catch(() => undefined);
    return await fn();
  } finally {
    release();
    if (uidMutationLocks.get(uid) === chained) {
      uidMutationLocks.delete(uid);
    }
  }
}

function getFirestoreBaseUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const values = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return values.map(decodeFirestoreValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return null;
}

function decodeFirestoreDoc(docJson: any): { data: Record<string, any>; updateTime?: string } | null {
  if (!docJson || typeof docJson !== 'object' || !docJson.fields) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return {
    data: out,
    updateTime: typeof docJson.updateTime === 'string' ? docJson.updateTime : undefined,
  };
}

function encodeFirestoreValue(value: any): Record<string, any> {
  if (value === null || value === undefined) return { nullValue: null };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return { integerValue: String(value) };
    return { doubleValue: value };
  }
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((entry) => encodeFirestoreValue(entry)),
      },
    };
  }
  if (typeof value === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) fields[k] = encodeFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

export async function verifyShopAuthToken(idToken: string): Promise<VerifiedAuthUser | null> {
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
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
      email: String(user.email || '').trim().toLowerCase(),
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}

export function normalizeShopUserState(rawDoc: Record<string, any>): ShopUserState {
  const rawBalance = Number(rawDoc?.stardust);
  const stardust = Number.isFinite(rawBalance) ? Math.max(0, Math.floor(rawBalance)) : 0;
  const inventory = normalizeInventoryList(rawDoc?.inventory);
  return {
    stardust,
    inventory,
    equippedFrame: typeof rawDoc?.equippedFrame === 'string' && rawDoc.equippedFrame.trim()
      ? rawDoc.equippedFrame.trim().slice(0, 64)
      : 'galaxy',
    bannerDataUrl: typeof rawDoc?.bannerDataUrl === 'string' && rawDoc.bannerDataUrl.trim()
      ? rawDoc.bannerDataUrl.trim()
      : null,
    equippedNameGlow: typeof rawDoc?.equippedNameGlow === 'string' && rawDoc.equippedNameGlow.trim()
      ? rawDoc.equippedNameGlow.trim().slice(0, 64)
      : null,
    equippedChatBadge: typeof rawDoc?.equippedChatBadge === 'string' && rawDoc.equippedChatBadge.trim()
      ? rawDoc.equippedChatBadge.trim().slice(0, 64)
      : null,
    equippedStickerPack: typeof rawDoc?.equippedStickerPack === 'string' && rawDoc.equippedStickerPack.trim()
      ? rawDoc.equippedStickerPack.trim().slice(0, 64)
      : null,
    isBanned: rawDoc?.isBanned === true,
  };
}

function buildSlotUpdateForItem(item: ShopCatalogItem): {
  userSlotFields: Record<string, any>;
  publicSlotFields: Record<string, any>;
} {
  if (item.category === 'frame' && item.frameClass) {
    return {
      userSlotFields: {
        equippedFrame: item.frameClass,
        equippedBorder: item.frameClass,
      },
      publicSlotFields: {
        equippedFrame: item.frameClass,
      },
    };
  }
  if (item.category === 'banner' && item.bannerUrl) {
    return {
      userSlotFields: {
        bannerDataUrl: item.bannerUrl,
      },
      publicSlotFields: {
        bannerDataUrl: item.bannerUrl,
      },
    };
  }
  if (item.category === 'name_glow' && item.glowClass) {
    return {
      userSlotFields: {
        equippedNameGlow: item.glowClass,
      },
      publicSlotFields: {
        equippedNameGlow: item.glowClass,
      },
    };
  }
  if (item.category === 'badge' && item.badgeTitle) {
    return {
      userSlotFields: {
        equippedChatBadge: item.badgeTitle,
      },
      publicSlotFields: {
        equippedChatBadge: item.badgeTitle,
      },
    };
  }
  if (item.category === 'sticker') {
    return {
      userSlotFields: {
        equippedStickerPack: item.id,
      },
      publicSlotFields: {
        equippedStickerPack: item.id,
      },
    };
  }
  return { userSlotFields: {}, publicSlotFields: {} };
}

export function evaluateShopPurchase(rawState: ShopUserState, itemId: unknown): ShopEvaluationResult {
  const item = getAuthoritativeShopItem(itemId);
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      code: 'INVALID_ITEM',
      message: 'That Cosmic Shop item does not exist or is no longer available.',
    };
  }

  if (rawState.isBanned) {
    return {
      ok: false,
      statusCode: 403,
      code: 'ACCOUNT_BANNED',
      message: 'Purchases are disabled while your account is suspended.',
    };
  }

  if (rawState.inventory.includes(item.id)) {
    return {
      ok: false,
      statusCode: 409,
      code: 'ALREADY_OWNED',
      message: `You already own "${item.name}".`,
      item,
    };
  }

  const price = Math.max(0, Math.floor(item.cost));
  if (rawState.stardust < price) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INSUFFICIENT_FUNDS',
      message: `Insufficient Stardust. You need ${price.toLocaleString()} Stardust but currently have ${rawState.stardust.toLocaleString()}.`,
      item,
    };
  }

  const nextBalance = Math.max(0, rawState.stardust - price);
  const nextInventory = Array.from(new Set([...rawState.inventory, item.id]));
  const { userSlotFields, publicSlotFields } = buildSlotUpdateForItem(item);
  const updatedAt = new Date().toISOString();

  const changedFields: Record<string, any> = {
    stardust: nextBalance,
    inventory: nextInventory,
    ...userSlotFields,
    updatedAt,
  };

  const publicProfileFields: Record<string, any> = {
    ...publicSlotFields,
    updatedAt,
  };

  const nextState: ShopUserState = {
    ...rawState,
    stardust: nextBalance,
    inventory: nextInventory,
    equippedFrame: userSlotFields.equippedFrame ?? rawState.equippedFrame,
    bannerDataUrl: userSlotFields.bannerDataUrl !== undefined ? userSlotFields.bannerDataUrl : rawState.bannerDataUrl,
    equippedNameGlow: userSlotFields.equippedNameGlow !== undefined ? userSlotFields.equippedNameGlow : rawState.equippedNameGlow,
    equippedChatBadge: userSlotFields.equippedChatBadge !== undefined ? userSlotFields.equippedChatBadge : rawState.equippedChatBadge,
    equippedStickerPack: userSlotFields.equippedStickerPack !== undefined ? userSlotFields.equippedStickerPack : rawState.equippedStickerPack,
  };

  return {
    ok: true,
    statusCode: 200,
    code: 'PURCHASED',
    message: `Unlocked ${item.name} for ${price === 0 ? 'FREE' : `${price.toLocaleString()} Stardust`}!`,
    item,
    nextState,
    changedFields,
    publicProfileFields,
  };
}

export function evaluateShopEquip(rawState: ShopUserState, itemId: unknown): ShopEvaluationResult {
  const item = getAuthoritativeShopItem(itemId);
  if (!item) {
    return {
      ok: false,
      statusCode: 404,
      code: 'INVALID_ITEM',
      message: 'That Cosmic Shop item does not exist.',
    };
  }

  if (rawState.isBanned) {
    return {
      ok: false,
      statusCode: 403,
      code: 'ACCOUNT_BANNED',
      message: 'Cosmetic changes are disabled while your account is suspended.',
    };
  }

  if (!rawState.inventory.includes(item.id)) {
    return {
      ok: false,
      statusCode: 403,
      code: 'ITEM_NOT_OWNED',
      message: `Unlock "${item.name}" before equipping it.`,
      item,
    };
  }

  const { userSlotFields, publicSlotFields } = buildSlotUpdateForItem(item);
  const updatedAt = new Date().toISOString();
  const changedFields: Record<string, any> = {
    ...userSlotFields,
    updatedAt,
  };
  const publicProfileFields: Record<string, any> = {
    ...publicSlotFields,
    updatedAt,
  };

  const nextState: ShopUserState = {
    ...rawState,
    equippedFrame: userSlotFields.equippedFrame ?? rawState.equippedFrame,
    bannerDataUrl: userSlotFields.bannerDataUrl !== undefined ? userSlotFields.bannerDataUrl : rawState.bannerDataUrl,
    equippedNameGlow: userSlotFields.equippedNameGlow !== undefined ? userSlotFields.equippedNameGlow : rawState.equippedNameGlow,
    equippedChatBadge: userSlotFields.equippedChatBadge !== undefined ? userSlotFields.equippedChatBadge : rawState.equippedChatBadge,
    equippedStickerPack: userSlotFields.equippedStickerPack !== undefined ? userSlotFields.equippedStickerPack : rawState.equippedStickerPack,
  };

  return {
    ok: true,
    statusCode: 200,
    code: 'EQUIPPED',
    message: `Equipped ${item.name}!`,
    item,
    nextState,
    changedFields,
    publicProfileFields,
  };
}

async function fetchUserFirestoreDoc(
  uid: string,
  idToken: string
): Promise<{ data: Record<string, any>; updateTime?: string } | null> {
  const res = await fetch(`${getFirestoreBaseUrl()}/users/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!res.ok) return null;
  const json = await res.json();
  return decodeFirestoreDoc(json);
}

async function patchFirestoreDoc(
  docPath: string,
  idToken: string,
  fieldsObj: Record<string, any>,
  preconditionUpdateTime?: string
): Promise<{ ok: boolean; status: number; errorMessage?: string }> {
  const keys = Object.keys(fieldsObj);
  if (keys.length === 0) return { ok: true, status: 200 };

  const params = new URLSearchParams();
  for (const k of keys) {
    params.append('updateMask.fieldPaths', k);
  }
  if (preconditionUpdateTime) {
    params.set('currentDocument.updateTime', preconditionUpdateTime);
  }

  const firestoreFields: Record<string, any> = {};
  for (const [k, v] of Object.entries(fieldsObj)) {
    firestoreFields[k] = encodeFirestoreValue(v);
  }

  const res = await fetch(`${getFirestoreBaseUrl()}/${docPath}?${params.toString()}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fields: firestoreFields }),
  });

  if (res.ok) return { ok: true, status: res.status };
  let errorMessage = `Firestore update failed (${res.status})`;
  try {
    const errJson = await res.json();
    if (errJson?.error?.message) errorMessage = String(errJson.error.message);
  } catch {
    // ignore parse failure
  }
  return { ok: false, status: res.status, errorMessage };
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const existingBody = (req as any).body;
  if (existingBody && typeof existingBody === 'object') {
    return existingBody as Record<string, any>;
  }
  if (typeof existingBody === 'string') {
    try {
      const parsed = JSON.parse(existingBody);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  let totalSize = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalSize += buf.length;
    if (totalSize > 16384) {
      throw new Error('Request payload too large');
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function extractBearerToken(req: IncomingMessage): string | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice('Bearer '.length).trim();
  return token || null;
}

export async function handleShopCatalogRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.end();
    return;
  }
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    total: AUTHORITATIVE_SHOP_CATALOG.length,
    items: AUTHORITATIVE_SHOP_CATALOG,
  });
}

export async function handleShopMutationRequest(
  req: IncomingMessage,
  res: ServerResponse,
  action: 'purchase' | 'equip'
): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.end();
    return;
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: 'Use POST for shop transactions.' });
    return;
  }

  const idToken = extractBearerToken(req);
  if (!idToken) {
    sendJson(res, 401, {
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Please sign in with your Soranix account before accessing the Cosmic Shop.',
    });
    return;
  }

  const verifiedUser = await verifyShopAuthToken(idToken);
  if (!verifiedUser) {
    sendJson(res, 401, {
      ok: false,
      code: 'AUTH_INVALID',
      error: 'Your session expired. Please sign in again.',
    });
    return;
  }

  let body: Record<string, any> = {};
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { ok: false, code: 'INVALID_BODY', error: 'Invalid JSON request payload.' });
    return;
  }

  const itemId = typeof body.itemId === 'string' ? body.itemId.trim() : '';
  if (!itemId) {
    sendJson(res, 400, { ok: false, code: 'MISSING_ITEM_ID', error: 'Missing required itemId.' });
    return;
  }

  const result = await withUidLock(verifiedUser.uid, async () => {
    const docSnap = await fetchUserFirestoreDoc(verifiedUser.uid, idToken);
    if (!docSnap) {
      return {
        ok: false,
        statusCode: 404,
        code: 'PROFILE_NOT_FOUND',
        message: 'Could not load your Soranix profile. Please refresh and try again.',
      } as ShopEvaluationResult;
    }

    const currentState = normalizeShopUserState(docSnap.data);
    const evaluation = action === 'purchase'
      ? evaluateShopPurchase(currentState, itemId)
      : evaluateShopEquip(currentState, itemId);

    if (!evaluation.ok || !evaluation.changedFields || !evaluation.nextState) {
      return {
        ...evaluation,
        currentState,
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
        code: isConflict ? 'CONCURRENT_UPDATE' : 'PERSISTENCE_REJECTED',
        message: isConflict
          ? 'Another shop transaction just completed. Please wait a moment and try again.'
          : 'Unable to save this shop change right now. Please try again.',
        currentState,
      };
    }

    if (evaluation.publicProfileFields && Object.keys(evaluation.publicProfileFields).length > 1) {
      await patchFirestoreDoc(
        `publicProfiles/${encodeURIComponent(verifiedUser.uid)}`,
        idToken,
        evaluation.publicProfileFields
      ).catch(() => undefined);
    }

    return {
      ...evaluation,
      currentState: evaluation.nextState,
    };
  });

  if (!result.ok) {
    sendJson(res, result.statusCode, {
      ok: false,
      code: result.code,
      error: result.message,
      authoritativeState: (result as any).currentState || null,
    });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    code: result.code,
    message: result.message,
    item: result.item,
    authoritativeState: result.nextState,
  });
}
