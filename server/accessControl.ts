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

function getDailyDateString(date = new Date()): string {
  // Soranix daily limits reset at midnight UK time, including GMT/BST changes.
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/London',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

async function fetchFirestoreDocVersion(
  docPath: string,
  idToken: string
): Promise<{ data: Record<string, any>; updateTime: string } | null> {
  const response = await fetch(`${getFirestoreBaseUrl()}/${docPath}`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`Firestore usage read failed (${response.status}): ${detail.slice(0, 250)}`);
  }
  const json = await response.json();
  const data = decodeFirestoreDoc(json);
  if (!data || !json.updateTime) throw new Error('Firestore usage document is missing its version.');
  return { data, updateTime: String(json.updateTime) };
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
    // A missing or unreadable profile must never bypass the episode limit.
    // Ask the client to retry after profile sync / Firestore access is healthy.
    return {
      allowed: false,
      statusCode: 503,
      code: 'PROFILE_NOT_READY',
      error: 'Your account profile is not ready yet. Please try again shortly.',
      uid,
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

  const todayStr = getDailyDateString();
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
  const todayStr = getDailyDateString();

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

  const epKey = access.episodeKey;
  if (!epKey) throw new Error('Episode usage could not be identified. Please retry.');

  // Use Firestore optimistic concurrency (updateTime precondition) so parallel
  // tabs/devices cannot overwrite one another's daily usage increments.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const current = await fetchFirestoreDocVersion(
      `users/${encodeURIComponent(access.uid)}`,
      access.idToken
    );
    if (!current) throw new Error('Your account profile is not ready. Please sign in again.');

    const storedDate = String(current.data.lastEpisodeDate || '');
    const isSameDay = storedDate === todayStr;
    const countedKeys = isSameDay && Array.isArray(current.data.countedEpisodeKeysToday)
      ? Array.from(new Set(current.data.countedEpisodeKeysToday.map((key: any) => String(key))))
      : [];
    const storedCount = isSameDay ? Math.max(0, Number(current.data.episodesWatchedToday) || 0) : 0;
    const watchedToday = Math.max(storedCount, countedKeys.length);

    // One distinct anime episode counts once per UK calendar day, even if
    // the user reloads it or opens it in another tab.
    if (countedKeys.includes(epKey)) {
      return {
        unlimited: false,
        watchedToday,
        limit: DAILY_EPISODE_LIMIT,
        remaining: Math.max(0, DAILY_EPISODE_LIMIT - watchedToday),
        lastEpisodeDate: todayStr,
        countedEpisodeKeysToday: countedKeys,
      };
    }

    if (watchedToday >= DAILY_EPISODE_LIMIT) {
      const limitError = new Error(`Daily episode limit reached (${DAILY_EPISODE_LIMIT}/${DAILY_EPISODE_LIMIT}). Invite a friend or redeem a referral code in Referrals to unlock unlimited streaming!`) as Error & { code?: string };
      limitError.code = 'DAILY_LIMIT_REACHED';
      throw limitError;
    }

    const nextKeys = [...countedKeys, epKey];
    const nextCount = watchedToday + 1;
    const response = await fetch(
      `${getFirestoreBaseUrl()}/users/${encodeURIComponent(access.uid)}?updateMask.fieldPaths=episodesWatchedToday&updateMask.fieldPaths=lastEpisodeDate&updateMask.fieldPaths=countedEpisodeKeysToday&updateMask.fieldPaths=updatedAt`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${access.idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          currentDocument: { updateTime: current.updateTime },
          fields: {
            episodesWatchedToday: { integerValue: String(nextCount) },
            lastEpisodeDate: { stringValue: todayStr },
            countedEpisodeKeysToday: {
              arrayValue: { values: nextKeys.map((key) => ({ stringValue: key })) },
            },
            updatedAt: { stringValue: new Date().toISOString() },
          },
        }),
      }
    );

    if (response.ok) {
      return {
        unlimited: false,
        watchedToday: nextCount,
        limit: DAILY_EPISODE_LIMIT,
        remaining: Math.max(0, DAILY_EPISODE_LIMIT - nextCount),
        lastEpisodeDate: todayStr,
        countedEpisodeKeysToday: nextKeys,
      };
    }

    if (response.status === 409 || response.status === 412) {
      continue;
    }

    const detail = await response.text().catch(() => '');
    throw new Error(`Your episode usage could not be saved (${response.status}): ${detail.slice(0, 250)}`);
  }

  throw new Error('Your watch limit is being updated on another device. Please retry in a moment.');
}


export async function recordPlaybackHeartbeat(
  req: IncomingMessage,
  params: { title?: string; anilistId?: string; episode: number; playedSeconds: number }
): Promise<{ allowed: boolean; code?: string; error?: string; watchedSeconds?: number; dailyUsage?: Awaited<ReturnType<typeof recordEpisodePlaybackUsage>>; guest?: boolean }> {
  const access = await verifyStreamAccess(req, params);
  if (!access.allowed) return { allowed: false, code: access.code, error: access.error };
  if (access.isGuest) return { allowed: true, guest: true, watchedSeconds: 0 };
  if (access.unlimited) {
    return { allowed: true, watchedSeconds: 300, dailyUsage: await recordEpisodePlaybackUsage(access) };
  }
  if (!access.uid || !access.idToken || !access.episodeKey) {
    return { allowed: false, code: 'PROFILE_NOT_READY', error: 'Your account profile is not ready yet.' };
  }

  const requestedSeconds = Number(params.playedSeconds);
  const safePlayedSeconds = Number.isFinite(requestedSeconds) ? Math.min(20, Math.max(0, requestedSeconds)) : 0;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const current = await fetchFirestoreDocVersion(`users/${encodeURIComponent(access.uid)}`, access.idToken);
    if (!current) return { allowed: false, code: 'PROFILE_NOT_READY', error: 'Your account profile is not ready yet.' };

    const now = Date.now();
    const sameEpisode = String(current.data.watchProgressEpisodeKey || '') === access.episodeKey;
    const previousAt = Number(current.data.watchProgressLastHeartbeatAt || 0);
    const elapsedMs = previousAt > 0 ? now - previousAt : 0;
    // Only accrue a heartbeat when it arrives at a realistic interval. This
    // prevents one request from claiming minutes of playback after a long pause.
    const acceptedSeconds = sameEpisode && elapsedMs >= 8000 && elapsedMs <= 35000
      ? Math.min(safePlayedSeconds, Math.ceil(elapsedMs / 1000) + 2)
      : 0;
    const watchedSeconds = (sameEpisode ? Math.max(0, Number(current.data.watchProgressSeconds) || 0) : 0) + acceptedSeconds;

    const response = await fetch(
      `${getFirestoreBaseUrl()}/users/${encodeURIComponent(access.uid)}?updateMask.fieldPaths=watchProgressEpisodeKey&updateMask.fieldPaths=watchProgressSeconds&updateMask.fieldPaths=watchProgressLastHeartbeatAt&updateMask.fieldPaths=updatedAt`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${access.idToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentDocument: { updateTime: current.updateTime },
          fields: {
            watchProgressEpisodeKey: { stringValue: access.episodeKey },
            watchProgressSeconds: { integerValue: String(Math.min(300, watchedSeconds)) },
            watchProgressLastHeartbeatAt: { integerValue: String(now) },
            updatedAt: { stringValue: new Date(now).toISOString() },
          },
        }),
      }
    );
    if (response.status === 409 || response.status === 412) continue;
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(`Playback progress could not be saved (${response.status}): ${detail.slice(0, 200)}`);
    }

    if (watchedSeconds >= 300) {
      const dailyUsage = await recordEpisodePlaybackUsage(access);
      return { allowed: true, watchedSeconds: 300, dailyUsage };
    }
    return { allowed: true, watchedSeconds, dailyUsage: undefined };
  }
  throw new Error('Playback progress is updating on another device. Please retry.');
}
