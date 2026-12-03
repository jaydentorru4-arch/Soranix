import type { IncomingMessage } from 'node:http';
import firebaseConfig from '../firebase-applet-config.json';

const OWNER_EMAIL = 'jaydentorru4@gmail.com';
const DAILY_EPISODE_LIMIT = 10;

interface RolePermissionEntry {
  label?: string;
  unlimitedEpisodeAccess?: boolean;
}

export interface StreamAccessCheckResult {
  allowed: boolean;
  statusCode?: number;
  code?: string;
  error?: string;
  uid?: string;
  idToken?: string;
  unlimited?: boolean;
  watchedToday?: number;
  remainingToday?: number;
  lastEpisodeDate?: string;
  countedEpisodeKeysToday?: string[];
  episodeKey?: string;
  isGuest?: boolean;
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

function decodeFirestoreDoc(docJson: any): Record<string, any> | null {
  if (!docJson || typeof docJson !== 'object' || !docJson.fields) return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(docJson.fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

function getFirestoreBaseUrl(): string {
  const projectId = firebaseConfig.projectId;
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{ uid: string; email: string; emailVerified: boolean } | null> {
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
      // Anonymous user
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

async function fetchFirestoreDoc(docPath: string, idToken: string): Promise<Record<string, any> | null> {
  try {
    const res = await fetch(`${getFirestoreBaseUrl()}/${docPath}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) return null;
    const json = await res.json();
    return decodeFirestoreDoc(json);
  } catch {
    return null;
  }
}

export function buildEpisodeTrackingKey(title?: string, anilistId?: string, episode = 1): string {
  const cleanId = String(anilistId || '').trim();
  if (cleanId) return `${cleanId}:${episode}`;
  const slug = String(title || 'anime')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${slug || 'anime'}:${episode}`;
}

export async function verifyStreamAccess(
  req: IncomingMessage,
  params: { title?: string; anilistId?: string; episode: number }
): Promise<StreamAccessCheckResult> {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!authHeader.startsWith('Bearer ')) {
    // Guest browsing / public playback remains accessible
    return { allowed: true, isGuest: true, unlimited: false };
  }

  const idToken = authHeader.slice('Bearer '.length).trim();
  if (!idToken) {
    return { allowed: true, isGuest: true, unlimited: false };
  }

  const verifiedUser = await verifyFirebaseIdToken(idToken);
  if (!verifiedUser) {
    return {
      allowed: false,
      statusCode: 401,
      code: 'AUTH_INVALID',
      error: 'Your session expired. Please sign in again to continue streaming.',
    };
  }

  const { uid, email, emailVerified } = verifiedUser;
  const episodeKey = buildEpisodeTrackingKey(params.title, params.anilistId, params.episode);

  // Main owner account always gets permanent unlimited streaming
  if (email === OWNER_EMAIL && emailVerified) {
    return {
      allowed: true,
      uid,
      idToken,
      unlimited: true,
      episodeKey,
      isGuest: false,
    };
  }

  const [userDoc, adminConfigDoc] = await Promise.all([
    fetchFirestoreDoc(`users/${encodeURIComponent(uid)}`, idToken),
    fetchFirestoreDoc('adminConfig/main', idToken),
  ]);

  if (!userDoc) {
    // Fail closed: a missing/unreadable profile must never bypass the daily limit.
    // The client can retry after profile synchronisation has completed.
    return {
      allowed: false,
      statusCode: 503,
      code: 'PROFILE_NOT_READY',
      error: 'Your account is still being set up. Please try streaming again in a moment.',
      uid,
      unlimited: false,
      episodeKey,
      isGuest: false,
    };
  }

  if (userDoc.isBanned === true) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'ACCOUNT_BANNED',
      error: 'Your account is currently suspended.',
    };
  }

  // Owner flag (only if verified owner email already matched above, or stored owner role)
  const roleSet = new Set<string>();
  const staffRole = String(userDoc.staffRole || '').trim().toLowerCase();
  if (staffRole && staffRole !== 'member') roleSet.add(staffRole);
  if (Array.isArray(userDoc.assignedRoles)) {
    for (const r of userDoc.assignedRoles) {
      const clean = String(r || '').trim().toLowerCase();
      if (clean && clean !== 'member') roleSet.add(clean);
    }
  }

  const rolePermissions = (adminConfigDoc?.rolePermissions || {}) as Record<string, RolePermissionEntry>;
  let hasRoleUnlimited = false;
  for (const roleKey of roleSet) {
    if (rolePermissions[roleKey]?.unlimitedEpisodeAccess === true) {
      hasRoleUnlimited = true;
      break;
    }
  }

  // Referral redemption and referrer rewards must set the verified reward flag.
  // A referral relationship by itself is not an entitlement.
  const hasReferralUnlimited =
    userDoc.hasUnlimitedStreaming === true ||
    Number(userDoc.successfulReferrals || 0) > 0;

  if (hasRoleUnlimited || hasReferralUnlimited) {
    return {
      allowed: true,
      uid,
      idToken,
      unlimited: true,
      episodeKey,
      isGuest: false,
    };
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const storedDate = String(userDoc.lastEpisodeDate || '');
  const isSameDay = storedDate === todayStr;
  const countedKeys = isSameDay && Array.isArray(userDoc.countedEpisodeKeysToday)
    ? userDoc.countedEpisodeKeysToday.map((k: any) => String(k))
    : [];
  const watchedToday = isSameDay ? Math.max(Number(userDoc.episodesWatchedToday || 0), countedKeys.length) : 0;

  if (!countedKeys.includes(episodeKey) && watchedToday >= DAILY_EPISODE_LIMIT) {
    return {
      allowed: false,
      statusCode: 403,
      code: 'DAILY_LIMIT_REACHED',
      error: `Daily episode limit reached (${DAILY_EPISODE_LIMIT}/${DAILY_EPISODE_LIMIT}). Invite a friend or redeem a referral code in Referrals to unlock unlimited streaming!`,
      uid,
      unlimited: false,
      watchedToday,
      remainingToday: 0,
      lastEpisodeDate: todayStr,
      countedEpisodeKeysToday: countedKeys,
      episodeKey,
      isGuest: false,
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
    isGuest: false,
  };
}

export async function recordEpisodePlaybackUsage(access: StreamAccessCheckResult): Promise<{
  unlimited: boolean;
  watchedToday: number;
  limit: number;
  remaining: number;
  lastEpisodeDate: string;
  countedEpisodeKeysToday: string[];
} | undefined> {
  if (!access.uid || !access.idToken || access.isGuest) return undefined;
  const todayStr = access.lastEpisodeDate || new Date().toISOString().slice(0, 10);

  if (access.unlimited) {
    return {
      unlimited: true,
      watchedToday: 0,
      limit: DAILY_EPISODE_LIMIT,
      remaining: DAILY_EPISODE_LIMIT,
      lastEpisodeDate: todayStr,
      countedEpisodeKeysToday: [],
    };
  }

  const countedKeys = [...(access.countedEpisodeKeysToday || [])];
  let watchedToday = access.watchedToday || 0;
  const epKey = access.episodeKey;

  if (epKey && !countedKeys.includes(epKey)) {
    countedKeys.push(epKey);
    watchedToday = Math.max(watchedToday + 1, countedKeys.length);

    try {
      const updateMask = [
        'updateMask.fieldPaths=episodesWatchedToday',
        'updateMask.fieldPaths=lastEpisodeDate',
        'updateMask.fieldPaths=countedEpisodeKeysToday',
        'updateMask.fieldPaths=updatedAt',
      ].join('&');
      const writeResponse = await fetch(
        `${getFirestoreBaseUrl()}/users/${encodeURIComponent(access.uid)}?${updateMask}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${access.idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            fields: {
              episodesWatchedToday: { integerValue: String(watchedToday) },
              lastEpisodeDate: { stringValue: todayStr },
              countedEpisodeKeysToday: {
                arrayValue: {
                  values: countedKeys.slice(0, 50).map((k) => ({ stringValue: k })),
                },
              },
              updatedAt: { stringValue: new Date().toISOString() },
            },
          }),
        }
      );
      if (!writeResponse.ok) {
        const detail = await writeResponse.text().catch(() => '');
        console.error('[Soranix] Daily usage write rejected:', writeResponse.status, detail.slice(0, 300));
        throw new Error('Unable to save your daily episode usage. Please try again.');
      }
    } catch (err) {
      console.warn('[Soranix] Failed to persist backend daily usage count:', err);
      throw err instanceof Error ? err : new Error('Unable to save your daily episode usage. Please try again.');
    }
  }

  return {
    unlimited: false,
    watchedToday,
    limit: DAILY_EPISODE_LIMIT,
    remaining: Math.max(0, DAILY_EPISODE_LIMIT - watchedToday),
    lastEpisodeDate: todayStr,
    countedEpisodeKeysToday: countedKeys,
  };
}
