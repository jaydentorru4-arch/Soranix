import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  fetchSignInMethodsForEmail,
  updateProfile,
  EmailAuthProvider,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  deleteUser,
  updatePassword,
  signInAnonymously,
  signOut as fbSignOut,
  onAuthStateChanged,
  type User
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  onSnapshot,
  getDocFromServer,
  collection,
  getDocs,
  query,
  orderBy,
  where,
  limit,
  deleteDoc,
  serverTimestamp,
  writeBatch,
  increment,
  type Unsubscribe
} from 'firebase/firestore';
import defaultFirebaseConfig from '../firebase-applet-config.json';

const viteEnv = (import.meta as unknown as { env?: Record<string, string | undefined> }).env || {};
const firebaseConfig = {
  ...defaultFirebaseConfig,
  apiKey: viteEnv.VITE_FIREBASE_API_KEY || defaultFirebaseConfig.apiKey,
  authDomain: viteEnv.VITE_FIREBASE_AUTH_DOMAIN || defaultFirebaseConfig.authDomain,
  projectId: viteEnv.VITE_FIREBASE_PROJECT_ID || defaultFirebaseConfig.projectId,
  storageBucket: viteEnv.VITE_FIREBASE_STORAGE_BUCKET || defaultFirebaseConfig.storageBucket,
  messagingSenderId: viteEnv.VITE_FIREBASE_MESSAGING_SENDER_ID || defaultFirebaseConfig.messagingSenderId,
  appId: viteEnv.VITE_FIREBASE_APP_ID || defaultFirebaseConfig.appId,
  firestoreDatabaseId: viteEnv.VITE_FIREBASE_FIRESTORE_DATABASE_ID || defaultFirebaseConfig.firestoreDatabaseId,
};

// Initialize Firebase
export const app = initializeApp(firebaseConfig);

// CRITICAL: The app will break without firebaseConfig.firestoreDatabaseId
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Fast test connection on boot with timeout
export async function testConnection(): Promise<boolean> {
  try {
    // A timeout is a failed/unknown connection, never a successful one.
    return await Promise.race([
      getDoc(doc(db, 'test', 'connection')).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000))
    ]);
  } catch (error) {
    console.warn("Firebase client connection notice:", error);
    return false;
  }
}

// Sign in with Google. If the browser blocks popups, safely fall back to redirect.
export async function signInWithGoogle(): Promise<User | null> {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    return result.user;
  } catch (error: any) {
    const code = error?.code || '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
      return null;
    }
    if (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment') {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    console.error('Google Sign-in Error:', error);
    throw error;
  }
}

export async function getGoogleRedirectResult(): Promise<User | null> {
  const result = await getRedirectResult(auth);
  return result?.user || null;
}

export async function createEmailAccount(email: string, password: string, displayName: string): Promise<User> {
  const credential = await createUserWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  if (displayName.trim()) await updateProfile(credential.user, { displayName: displayName.trim() });
  return credential.user;
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const credential = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  return credential.user;
}

export async function getEmailSignInMethods(email: string): Promise<string[]> {
  return fetchSignInMethodsForEmail(auth, email.trim().toLowerCase());
}

// Change the password for the currently signed-in email/password account.
// Firebase requires recent authentication before sensitive credential changes.
export async function changeCurrentUserPassword(currentPassword: string, newPassword: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous || !currentUser.email) {
    throw new Error('Sign in with your email account before changing your password.');
  }

  const hasPasswordProvider = currentUser.providerData.some(provider => provider.providerId === 'password');
  if (!hasPasswordProvider) {
    throw new Error('This account uses Google sign-in. Its password is managed by Google, not Soranix.');
  }

  if (typeof newPassword !== 'string' || newPassword.length < 6) {
    throw new Error('Your new password must contain at least 6 characters.');
  }

  const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
  await reauthenticateWithCredential(currentUser, credential);
  await updatePassword(currentUser, newPassword);
}


export async function signInAnonymouslyUser(): Promise<User | null> {
  try {
    if (auth.currentUser) return auth.currentUser;
    const cred = await signInAnonymously(auth);
    return cred.user;
  } catch (error) {
    console.warn('Anonymous sign-in notice (will use local fallback):', error);
    return null;
  }
}

// Sign out
export async function signOutUser(): Promise<void> {
  try {
    await fbSignOut(auth);
  } catch (error) {
    console.error('Sign-out Error:', error);
    throw error;
  }
}

// User Profile Interface
export interface UserProfileData {
  id: string;
  displayName: string;
  username?: string;
  email: string;
  authUid?: string;
  avatarDataUrl?: string | null;
  bannerDataUrl?: string | null;
  stardust: number;
  streak: number;
  level?: number;
  xp?: number;
  title?: string;
  role?: string;
  staffRole?: string;
  assignedRoles?: string[];
  isAdmin?: boolean;
  isOwner?: boolean;
  equippedBorder?: string;
  equippedFrame?: string;
  equippedNameGlow?: string | null;
  equippedChatBadge?: string | null;
  equippedStickerPack?: string | null;
  inventory?: string[];
  bio?: string;
  friends?: string[];
  incomingRequests?: string[];
  outgoingRequests?: string[];
  isBanned?: boolean;
  bannedReason?: string;
  isChatBanned?: boolean;
  chatBannedReason?: string;
  appealMessage?: string;
  appealStatus?: string;
  mutedUntil?: number;
  ipSessionLog?: string;
  lastClaimedDate?: string;
  animeWatched?: number;
  episodesWatched?: number;
  favorites?: any[];
  referralCode?: string;
  referredBy?: string | null;
  successfulReferrals?: number;
  hasUnlimitedStreaming?: boolean;
  episodesWatchedToday?: number;
  lastEpisodeDate?: string;
  countedEpisodeKeysToday?: string[];
  privacyPolicyVersion?: string;
  privacyAcknowledgedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

function sanitizePublicImage(url: any, maxLen: number): string | null {
  if (typeof url !== 'string' || !url.trim()) return null;
  const trimmed = url.trim();
  return trimmed.length <= maxLen ? trimmed : null;
}

function sanitizePublicFavorites(favorites: any): any[] {
  if (!Array.isArray(favorites)) return [];
  const cleaned: any[] = [];
  for (const item of favorites) {
    if (cleaned.length >= 24) break;
    const id = Number(item?.id);
    if (!Number.isFinite(id) || id <= 0) continue;
    const english = String(item?.title?.english || item?.title?.romaji || 'Anime').slice(0, 120);
    const romaji = String(item?.title?.romaji || english).slice(0, 120);
    const poster = String(item?.coverImage?.extraLarge || item?.coverImage?.large || '').slice(0, 400);
    cleaned.push({
      id,
      title: { english, romaji },
      coverImage: { extraLarge: poster, large: poster },
      episodes: Number(item?.episodes) || 0
    });
  }
  return cleaned;
}

function generateReferralCode(seed = ''): string {
  const cleanSeed = String(seed || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 3);
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  return `SORANIX${cleanSeed}${rand}`.slice(0, 16);
}

function buildPublicProfile(uid: string, profile: any, includeReferralMeta = false): Record<string, any> {
  const rawUsername = String(profile.username || profile.displayName || 'Voyager')
    .trim().replace(/\s+/g, '').slice(0, 24);
  const username = rawUsername.length >= 3 ? rawUsername : 'Voyager';
  const streakVal = typeof profile.streakDays === 'number'
    ? profile.streakDays
    : (Number(profile.streak) || 0);
  const publicDoc: Record<string, any> = {
    id: uid,
    authUid: uid,
    username,
    displayName: String(profile.displayName || profile.username || 'Voyager').slice(0, 80),
    avatarDataUrl: sanitizePublicImage(profile.avatarDataUrl, 340000),
    bannerDataUrl: sanitizePublicImage(profile.bannerDataUrl, 440000),
    equippedFrame: String(profile.equippedFrame || 'galaxy').slice(0, 64),
    equippedNameGlow: profile.equippedNameGlow ? String(profile.equippedNameGlow).slice(0, 64) : null,
    equippedChatBadge: profile.equippedChatBadge ? String(profile.equippedChatBadge).slice(0, 64) : null,
    equippedStickerPack: profile.equippedStickerPack ? String(profile.equippedStickerPack).slice(0, 64) : null,
    bio: String(profile.bio || 'Exploring the anime multiverse.').slice(0, 500),
    level: Math.max(1, Math.min(9999, Number(profile.level) || 1)),
    title: String(profile.title || 'Novice Voyager').slice(0, 80),
    animeWatched: Math.max(0, Number(profile.animeWatched) || 0),
    episodesWatched: Math.max(0, Number(profile.episodesWatched) || 0),
    streak: Math.max(0, streakVal),
    favorites: sanitizePublicFavorites(profile.favorites),
    updatedAt: new Date().toISOString()
  };
  if (typeof profile.referralCode === 'string' && profile.referralCode.trim().length >= 4) {
    publicDoc.referralCode = profile.referralCode.trim().toUpperCase().slice(0, 32);
  }
  if (includeReferralMeta) {
    publicDoc.successfulReferrals = Math.max(0, Number(profile.successfulReferrals) || 0);
    publicDoc.hasUnlimitedStreaming = !!profile.hasUnlimitedStreaming;
  }
  return publicDoc;
}

async function writePublicProfile(uid: string, profile: any, includeReferralMeta = false): Promise<void> {
  await setDoc(doc(db, 'publicProfiles', uid), buildPublicProfile(uid, profile, includeReferralMeta), { merge: true });
}

// Store profiles under immutable Firebase Auth UIDs, not editable usernames.
export async function syncUserProfile(user: User): Promise<UserProfileData> {
  const uid = user.uid;
  const isOwner = !user.isAnonymous && user.emailVerified === true &&
    (user.email || '').trim().toLowerCase() === 'jaydentorru4@gmail.com';
  const fallbackName = isOwner ? 'JaydenTorru' : 'Voyager';
  const cleanUsername = (user.displayName || fallbackName).replace(/\s+/g, '').slice(0, 24);
  const userRef = doc(db, 'users', uid);

  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const existingProfile = { ...(snap.data() as UserProfileData), id: uid, authUid: uid };
      const patch: Record<string, any> = {};
      if (!existingProfile.referralCode || String(existingProfile.referralCode).trim().length < 4) {
        const nextCode = generateReferralCode(existingProfile.username || cleanUsername);
        existingProfile.referralCode = nextCode;
        patch.referralCode = nextCode;
      }
      // Privileges are never inherited from stored profile data. Only the
      // verified platform-owner account may retain owner/admin permissions.
      if (isOwner) {
        Object.assign(existingProfile, {
          staffRole: 'owner',
          role: 'owner',
          assignedRoles: ['owner'],
          isAdmin: true,
          isOwner: true,
          hasUnlimitedStreaming: true
        });
        Object.assign(patch, {
          staffRole: 'owner',
          role: 'owner',
          assignedRoles: ['owner'],
          isAdmin: true,
          isOwner: true,
          hasUnlimitedStreaming: true,
          updatedAt: new Date().toISOString()
        });
      } else {
        // Preserve legitimate delegated staff roles, but never accept an
        // owner role/flag on a non-owner Firebase account.
        const allowedRoles = ['admin', 'developer', 'tester', 'moderator', 'custom', 'staff'];
        const storedStaffRole = String(existingProfile.staffRole || '').trim().toLowerCase();
        const safeStaffRole = allowedRoles.includes(storedStaffRole) ? storedStaffRole : '';
        const safeAssignedRoles = Array.isArray(existingProfile.assignedRoles)
          ? Array.from(new Set(existingProfile.assignedRoles
              .map((role: any) => String(role || '').trim().toLowerCase())
              .filter((role: string) => allowedRoles.includes(role))))
          : [];
        const safeRole = allowedRoles.includes(String(existingProfile.role || '').trim().toLowerCase())
          ? String(existingProfile.role).trim().toLowerCase()
          : safeStaffRole;
        const safeIsAdmin = safeStaffRole === 'admin' || safeAssignedRoles.includes('admin');
        const needsPrivilegeRepair =
          existingProfile.staffRole !== safeStaffRole ||
          existingProfile.role !== safeRole ||
          JSON.stringify(existingProfile.assignedRoles || []) !== JSON.stringify(safeAssignedRoles) ||
          existingProfile.isAdmin !== safeIsAdmin ||
          existingProfile.isOwner !== false;
        Object.assign(existingProfile, {
          staffRole: safeStaffRole,
          role: safeRole,
          assignedRoles: safeAssignedRoles,
          isAdmin: safeIsAdmin,
          isOwner: false
        });
        if (needsPrivilegeRepair) {
          Object.assign(patch, {
            staffRole: safeStaffRole,
            role: safeRole,
            assignedRoles: safeAssignedRoles,
            isAdmin: safeIsAdmin,
            isOwner: false,
            updatedAt: new Date().toISOString()
          });
        }
      }
      if (Object.keys(patch).length > 0) {
        if (!patch.updatedAt) patch.updatedAt = new Date().toISOString();
        await setDoc(userRef, patch, { merge: true });
      }
      const pubRefSnap = await getDoc(doc(db, 'publicProfiles', uid));
      await writePublicProfile(uid, existingProfile, !pubRefSnap.exists() || isOwner);
      return existingProfile;
    }

    // Profile migration from legacy username-keyed localStorage data happens
    // in the application after this secure UID identity is established.
    const legacyProfile: Partial<UserProfileData> = {};

    const profile: UserProfileData = {
      ...legacyProfile,
      id: uid,
      authUid: uid,
      displayName: user.displayName || legacyProfile.displayName || cleanUsername,
      username: legacyProfile.username || cleanUsername,
      email: user.email || '',
      avatarDataUrl: user.photoURL || legacyProfile.avatarDataUrl || null,
      stardust: isOwner ? Math.max(Number(legacyProfile.stardust) || 0, 999999) : (Number(legacyProfile.stardust) || 100),
      streak: isOwner ? Math.max(Number(legacyProfile.streak) || 0, 99) : (Number(legacyProfile.streak) || 0),
      level: isOwner ? Math.max(Number(legacyProfile.level) || 0, 999) : (Number(legacyProfile.level) || 1),
      xp: isOwner ? Math.max(Number(legacyProfile.xp) || 0, 99900) : (Number(legacyProfile.xp) || 0),
      title: isOwner ? 'System Administrator / Owner' : (legacyProfile.title || 'Novice Voyager'),
      equippedBorder: legacyProfile.equippedBorder || (isOwner ? 'void' : 'Standard Voyager Frame'),
      equippedFrame: legacyProfile.equippedFrame || (isOwner ? 'void' : 'galaxy'),
      equippedNameGlow: legacyProfile.equippedNameGlow || (isOwner ? 'name-glow-rainbow' : null),
      equippedChatBadge: legacyProfile.equippedChatBadge || (isOwner ? 'Soranix Admin' : null),
      equippedStickerPack: legacyProfile.equippedStickerPack || null,
      bio: legacyProfile.bio || 'Stargazing through infinite space, collecting rare celestial soundtracks, and indexing anime classics.',
      animeWatched: Number(legacyProfile.animeWatched) || 0,
      episodesWatched: Number(legacyProfile.episodesWatched) || 0,
      favorites: sanitizePublicFavorites(legacyProfile.favorites),
      lastClaimedDate: legacyProfile.lastClaimedDate || '',
      inventory: ['frame_galaxy', 'theme_violet'],
      friends: Array.isArray(legacyProfile.friends) ? legacyProfile.friends : [],
      incomingRequests: [],
      outgoingRequests: [],
      assignedRoles: isOwner ? ['owner'] : [],
      referralCode: generateReferralCode(legacyProfile.username || cleanUsername),
      referredBy: null,
      successfulReferrals: 0,
      hasUnlimitedStreaming: isOwner ? true : false,
      episodesWatchedToday: 0,
      lastEpisodeDate: '',
      countedEpisodeKeysToday: [],
      createdAt: legacyProfile.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if (isOwner) {
      profile.staffRole = 'owner';
      profile.role = 'owner';
      profile.isAdmin = true;
      profile.isOwner = true;
    } else {
      // Old username-keyed documents were writable by any visitor under the
      // former Firestore rules. Never carry their unverified privilege flags.
      profile.staffRole = '';
      profile.role = '';
      profile.isAdmin = false;
      profile.isOwner = false;
      profile.isBanned = false;
      profile.bannedReason = '';
      profile.mutedUntil = 0;
    }
    await setDoc(userRef, profile, { merge: true });
    await writePublicProfile(uid, profile, true);
    return profile;
  } catch (error) {
    console.warn('Sync profile notice:', error);
    return {
      id: uid,
      authUid: uid,
      displayName: user.displayName || cleanUsername,
      username: cleanUsername,
      email: user.email || '',
      stardust: isOwner ? 999999 : 100,
      streak: isOwner ? 99 : 1,
      level: isOwner ? 999 : 1,
      staffRole: isOwner ? 'owner' : '',
      role: isOwner ? 'owner' : '',
      assignedRoles: isOwner ? ['owner'] : [],
      isAdmin: isOwner,
      isOwner,
      ...(isOwner ? { hasUnlimitedStreaming: true } : {})
    };
  }
}

// Save the signed-in user's own profile, or another profile only for the verified owner.
export async function saveUserToFirestore(userData: any): Promise<void> {
  try {
    const currentUser = auth.currentUser;
    const targetUid = String(userData?.authUid || userData?.uid || '');
    if (!currentUser || !targetUid) return;
    if (currentUser.isAnonymous) throw new Error('Sign in with an account before saving your profile.');

    const isVerifiedOwner = !currentUser.isAnonymous && currentUser.emailVerified === true &&
      (currentUser.email || '').trim().toLowerCase() === 'jaydentorru4@gmail.com';
    const isSelf = targetUid === currentUser.uid;

    const STAFF_MODERATION_ROLES = ['admin', 'developer', 'tester', 'moderator', 'custom', 'staff'];
    const MAX_STAFF_MUTE_MS = 5 * 60 * 60 * 1000;

    // Non-owner delegated staff can moderate non-owner users (ban/unban + <= 5h chat mute),
    // and can only adjust their own level/money through the self-update path below.
    if (!isSelf && !isVerifiedOwner) {
      const callerProfile = await getDoc(doc(db, 'users', currentUser.uid));
      const callerRole = String(callerProfile.data()?.staffRole || '').toLowerCase();
      if (!STAFF_MODERATION_ROLES.includes(callerRole)) return;

      const targetRef = doc(db, 'users', targetUid);
      const targetSnapshot = await getDoc(targetRef);
      if (!targetSnapshot.exists()) return;
      const existing = targetSnapshot.data();
      if (existing.isOwner === true) {
        throw new Error('The Platform Owner account cannot be moderated.');
      }

      const rawMutedUntil = Number(userData.mutedUntil || 0);
      const maxAllowedMuteUntil = Date.now() + MAX_STAFF_MUTE_MS;
      const cappedMutedUntil = rawMutedUntil > maxAllowedMuteUntil ? maxAllowedMuteUntil : Math.max(0, rawMutedUntil);

      const moderationChanged =
        !!existing.isBanned !== !!userData.isBanned ||
        !!existing.isChatBanned !== !!userData.isChatBanned ||
        Number(existing.mutedUntil || 0) !== cappedMutedUntil ||
        String(existing.bannedReason || '') !== String(userData.bannedReason || '') ||
        String(existing.chatBannedReason || '') !== String(userData.chatBannedReason || '');

      if (moderationChanged) {
        await updateDoc(targetRef, {
          isBanned: !!userData.isBanned,
          bannedReason: String(userData.bannedReason || '').slice(0, 300),
          isChatBanned: !!userData.isChatBanned,
          chatBannedReason: String(userData.chatBannedReason || '').slice(0, 300),
          mutedUntil: cappedMutedUntil,
          updatedAt: new Date().toISOString()
        });
      }
      return;
    }

    const username = String(userData.username || userData.displayName || 'Voyager').trim().slice(0, 24);
    const payload: Record<string, any> = {
      id: targetUid,
      authUid: targetUid,
      displayName: String(userData.displayName || username).slice(0, 80),
      username,
      email: isSelf ? (currentUser.email || '') : String(userData.email || ''),
      avatarDataUrl: sanitizePublicImage(userData.avatarDataUrl || userData.photoURL, 340000),
      bannerDataUrl: sanitizePublicImage(userData.bannerDataUrl, 440000),
      stardust: typeof userData.stardust === 'number' ? userData.stardust : 0,
      streak: typeof userData.streakDays === 'number' ? userData.streakDays : (userData.streak || 0),
      level: userData.level || 1,
      xp: userData.xp || 0,
      title: userData.title || 'Novice Voyager',
      equippedBorder: userData.equippedFrame || 'galaxy',
      equippedFrame: userData.equippedFrame || 'galaxy',
      equippedNameGlow: userData.equippedNameGlow || null,
      equippedChatBadge: userData.equippedChatBadge || null,
      equippedStickerPack: userData.equippedStickerPack || null,
      bio: String(userData.bio || '').slice(0, 500),
      animeWatched: Math.max(0, Number(userData.animeWatched) || 0),
      episodesWatched: Math.max(0, Number(userData.episodesWatched) || 0),
      favorites: sanitizePublicFavorites(userData.favorites),
      friends: Array.isArray(userData.friends) ? userData.friends : [],
      lastClaimedDate: userData.lastClaimedDate || '',
      updatedAt: new Date().toISOString()
    };

    if (isVerifiedOwner && Array.isArray(userData.inventory)) {
      payload.inventory = Array.from(new Set(userData.inventory.map((id: any) => String(id).trim()).filter(Boolean)));
    }

    if (typeof userData.lastEpisodeDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(userData.lastEpisodeDate.trim())) {
      payload.episodesWatchedToday = Math.max(0, Number(userData.episodesWatchedToday) || 0);
      payload.lastEpisodeDate = userData.lastEpisodeDate.trim();
      payload.countedEpisodeKeysToday = Array.isArray(userData.countedEpisodeKeysToday)
        ? userData.countedEpisodeKeysToday.map((k: any) => String(k).slice(0, 80)).slice(0, 50)
        : [];
    }

    if (typeof userData.referralCode === 'string' && userData.referralCode.trim().length >= 4) {
      payload.referralCode = userData.referralCode.trim().toUpperCase().slice(0, 32);
    }

    if (typeof userData.privacyPolicyVersion === 'string' && userData.privacyPolicyVersion.trim()) {
      payload.privacyPolicyVersion = userData.privacyPolicyVersion.trim().slice(0, 32);
    }
    if (typeof userData.privacyAcknowledgedAt === 'string' && userData.privacyAcknowledgedAt.trim()) {
      payload.privacyAcknowledgedAt = userData.privacyAcknowledgedAt.trim().slice(0, 64);
    }

    if (isVerifiedOwner) {
      Object.assign(payload, {
        role: userData.role || userData.staffRole || '',
        staffRole: userData.staffRole || userData.role || '',
        assignedRoles: Array.isArray(userData.assignedRoles)
          ? Array.from(new Set(userData.assignedRoles.map((r: any) => String(r).trim().toLowerCase()).filter(Boolean)))
          : [],
        isAdmin: !!userData.isAdmin,
        isOwner: isSelf,
        hasUnlimitedStreaming: isSelf ? true : !!userData.hasUnlimitedStreaming,
        isBanned: !!userData.isBanned,
        bannedReason: userData.bannedReason || '',
        isChatBanned: !!userData.isChatBanned,
        chatBannedReason: userData.chatBannedReason || '',
        mutedUntil: userData.mutedUntil || 0,
        appealMessage: userData.appealMessage || '',
        appealStatus: userData.appealStatus || '',
        ipSessionLog: userData.ipSessionLog || 'Web Session • Active'
      });
    }

    await setDoc(doc(db, 'users', targetUid), payload, { merge: true });
    await writePublicProfile(targetUid, payload, isVerifiedOwner && isSelf);
  } catch (error) {
    console.error('saveUserToFirestore failed:', error);
    throw error;
  }
}

// Read the public directory for members; trusted staff can read the private registry.
export async function fetchAllUsers(): Promise<UserProfileData[]> {
  try {
    const currentUser = auth.currentUser;
    if (!currentUser || currentUser.isAnonymous) return [];

    const isOwner = (currentUser.email || '').trim().toLowerCase() === 'jaydentorru4@gmail.com';
    let staffRole = '';
    if (!isOwner) {
      const ownProfile = await getDoc(doc(db, 'users', currentUser.uid));
      staffRole = String(ownProfile.data()?.staffRole || '').toLowerCase();
    }

    const canReadRegistry = isOwner || ['admin', 'developer', 'tester', 'moderator', 'custom', 'staff'].includes(staffRole);
    const sourceCollection = canReadRegistry ? 'users' : 'publicProfiles';
    const snap = await getDocs(collection(db, sourceCollection));
    const profiles: UserProfileData[] = [];
    snap.forEach((item) => {
      const data = item.data() as UserProfileData;
      if (data.authUid && data.username) profiles.push({ ...data, id: item.id, authUid: data.authUid });
    });
    return profiles;
  } catch (error) {
    console.warn('fetchAllUsers notice:', error);
    return [];
  }
}

export async function fetchPublicProfileByReferralCode(code: string): Promise<UserProfileData | null> {
  try {
    const currentUser = auth.currentUser;
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!currentUser || currentUser.isAnonymous || !cleanCode) return null;
    const snap = await getDocs(query(collection(db, 'publicProfiles'), where('referralCode', '==', cleanCode), limit(1)));
    if (!snap.empty) {
      const item = snap.docs[0];
      const data = item.data() as UserProfileData;
      return { ...data, id: item.id, authUid: data.authUid || item.id };
    }
    return null;
  } catch (error) {
    console.warn('fetchPublicProfileByReferralCode notice:', error);
    return null;
  }
}

export async function redeemFirestoreReferralCode(
  referrerUid: string,
  referrerUsername: string,
  referralCode: string,
  redeemerUsername: string
): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) {
    throw new Error('Sign in with a registered account before redeeming a referral code.');
  }
  const cleanReferrerUid = String(referrerUid || '').trim();
  const cleanCode = String(referralCode || '').trim().toUpperCase();
  if (!cleanReferrerUid || !cleanCode) {
    throw new Error('Invalid referral code.');
  }
  if (cleanReferrerUid === currentUser.uid) {
    throw new Error('You cannot redeem your own referral code.');
  }

  const existingReferral = await getDoc(doc(db, 'referrals', currentUser.uid));
  if (existingReferral.exists()) {
    throw new Error('You have already redeemed a referral code on this account.');
  }

  const nowIso = new Date().toISOString();
  const batch = writeBatch(db);

  batch.set(doc(db, 'referrals', currentUser.uid), {
    id: currentUser.uid,
    redeemerUid: currentUser.uid,
    redeemerUsername: String(redeemerUsername || currentUser.displayName || 'Voyager').trim().slice(0, 64) || 'Voyager',
    referrerUid: cleanReferrerUid,
    referrerUsername: String(referrerUsername || 'Friend').trim().slice(0, 64) || 'Friend',
    referralCode: cleanCode,
    createdAt: serverTimestamp()
  });

  batch.update(doc(db, 'users', currentUser.uid), {
    referredBy: cleanReferrerUid,
    hasUnlimitedStreaming: true,
    updatedAt: nowIso
  });

  batch.update(doc(db, 'publicProfiles', currentUser.uid), {
    hasUnlimitedStreaming: true,
    updatedAt: nowIso
  });

  batch.update(doc(db, 'users', cleanReferrerUid), {
    successfulReferrals: increment(1),
    hasUnlimitedStreaming: true,
    updatedAt: nowIso
  });

  batch.update(doc(db, 'publicProfiles', cleanReferrerUid), {
    successfulReferrals: increment(1),
    hasUnlimitedStreaming: true,
    updatedAt: nowIso
  });

  await batch.commit();
}

export function subscribeToReferralGrants(
  uid: string,
  onUpdate: (grants: any[]) => void,
  onError?: (error: unknown) => void
): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== uid) return () => undefined;
  const grantsQuery = query(
    collection(db, 'referrals'),
    where('referrerUid', '==', uid)
  );
  return onSnapshot(grantsQuery, (snap) => {
    const records = snap.docs.map(item => ({ id: item.id, ...item.data() }));
    onUpdate(records);
  }, (err) => {
    console.warn('Referrals listener notice:', err);
    onError?.(err);
  });
}

export async function fetchPublicProfileByUsername(username: string): Promise<UserProfileData | null> {
  try {
    const currentUser = auth.currentUser;
    const cleanName = String(username || '').trim();
    if (!currentUser || currentUser.isAnonymous || !cleanName) return null;
    const snap = await getDocs(query(collection(db, 'publicProfiles'), where('username', '==', cleanName), limit(1)));
    if (!snap.empty) {
      const item = snap.docs[0];
      return { ...(item.data() as UserProfileData), id: item.id };
    }
    return null;
  } catch (error) {
    console.warn('fetchPublicProfileByUsername notice:', error);
    return null;
  }
}

export async function fetchPublicProfileByUid(uid: string): Promise<UserProfileData | null> {
  try {
    const currentUser = auth.currentUser;
    const cleanUid = String(uid || '').trim();
    if (!currentUser || currentUser.isAnonymous || !cleanUid) return null;
    const profileDoc = await getDoc(doc(db, 'publicProfiles', cleanUid));
    if (profileDoc.exists()) {
      const data = profileDoc.data() as UserProfileData;
      return { ...data, id: profileDoc.id, authUid: data.authUid || profileDoc.id };
    }
    return null;
  } catch (error) {
    console.warn('fetchPublicProfileByUid notice:', error);
    return null;
  }
}

export async function updateUserProfile(userId: string, data: Partial<UserProfileData>): Promise<void> {
  const userRef = doc(db, 'users', userId);
  try {
    await updateDoc(userRef, {
      ...data,
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error(`updateUserProfile failed for users/${userId}:`, error);
    throw error;
  }
}

// Listen to real-time updates for single user profile
export function subscribeToUserProfile(userId: string, onUpdate: (data: UserProfileData) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous) return () => undefined;
  const userRef = doc(db, 'users', userId);
  return onSnapshot(userRef, (docSnap) => {
    if (docSnap.exists()) {
      onUpdate(docSnap.data() as UserProfileData);
    }
  }, (error) => {
    console.warn(`subscribeToUserProfile notice for users/${userId}:`, error);
  });
}

// Listen to real-time updates for ALL users across devices & browsers
export function subscribeToAllUsers(onUpdate: (users: UserProfileData[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous) return () => undefined;
  return onSnapshot(collection(db, 'publicProfiles'), (snap) => {
    const users: UserProfileData[] = [];
    snap.forEach((item) => {
      const data = item.data() as UserProfileData;
      if (data.authUid && data.username) users.push({ ...data, id: item.id, authUid: data.authUid });
    });
    onUpdate(users);
  }, (error) => {
    console.warn('subscribeToAllUsers notice:', error);
    onError?.(error);
  });
}

// Listen to real-time updates for Global Chat across devices & browsers
export function subscribeToGlobalChat(onUpdate: (messages: any[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous) return () => undefined;
  // Keep a bounded live window so chat snapshots do not download the entire
  // conversation history every time a new message arrives.
  const chatCol = query(
    collection(db, 'globalChat'),
    orderBy('time', 'desc'),
    limit(100)
  );
  return onSnapshot(chatCol, (snap) => {
    const msgs: any[] = [];
    snap.forEach((d) => {
      msgs.push({ id: d.id, ...d.data() });
    });
    msgs.reverse();
    onUpdate(msgs);
  }, (error) => {
    console.warn('subscribeToGlobalChat notice:', error);
    onError?.(error);
  });
}

// Send real-time Global Chat message to Firestore
export async function sendFirestoreChatMessage(msgData: any): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Sign in is required to send a global chat message.');
  const msgId = msgData.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, 'globalChat', msgId), {
    ...msgData,
    id: msgId,
    senderUid: currentUser.uid,
    time: Number(msgData.time) || Date.now()
  });
}

// Purge all Global Chat messages from Firestore
export async function purgeFirestoreChat(): Promise<void> {
  try {
    const chatCol = collection(db, 'globalChat');
    const snap = await getDocs(chatCol);
    const promises = snap.docs.map(d => deleteDoc(d.ref));
    await Promise.all(promises);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, 'globalChat');
  }
}

// Listen to one authenticated direct-message thread across devices.
export function subscribeToDirectMessages(threadKey: string, onUpdate: (messages: any[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous || !threadKey) return () => undefined;
  const messagesQuery = query(
    collection(db, 'directMessages'),
    where('participantUids', 'array-contains', currentUser.uid)
  );
  return onSnapshot(messagesQuery, (snap) => {
    const messages = snap.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .filter((msg: any) => msg.threadKey === threadKey)
      .sort((a: any, b: any) => {
        const timeA = a.createdAt?.toMillis ? a.createdAt.toMillis() : (a.time || a.timestamp || 0);
        const timeB = b.createdAt?.toMillis ? b.createdAt.toMillis() : (b.time || b.timestamp || 0);
        return timeA - timeB;
      });
    onUpdate(messages);
  }, (err) => {
    console.error('DirectMessages listener error:', err);
    onError?.(err);
  });
}

// Global listener for all direct messages involving current user (for unread notifications and toasts)
export function subscribeToAllDirectMessages(uid: string, onUpdate: (messages: any[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== uid) return () => undefined;
  const messagesQuery = query(
    collection(db, 'directMessages'),
    where('participantUids', 'array-contains', uid)
  );
  return onSnapshot(messagesQuery, (snap) => {
    const messages = snap.docs.map((item) => ({ id: item.id, ...item.data() }));
    onUpdate(messages);
  }, (err) => {
    console.error('AllDirectMessages listener error:', err);
    onError?.(err);
  });
}

export async function sendFirestoreDirectMessage(dmData: any): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Sign in is required to send a direct message.');
  const participants = Array.isArray(dmData.participantUids)
    ? dmData.participantUids.filter((uid: unknown) => typeof uid === 'string')
    : [];
  if (!participants.includes(currentUser.uid) || participants.length !== 2) {
    throw new Error('This direct-message thread does not belong to the signed-in account.');
  }
  const friendUid = dmData.recipientUid || participants.find((uid: string) => uid !== currentUser.uid);
  const threadKey = dmData.threadKey || [currentUser.uid, friendUid].sort().join('_');
  const msgId = dmData.id || `dm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await setDoc(doc(db, 'directMessages', msgId), {
    id: msgId,
    threadKey,
    senderUid: currentUser.uid,
    recipientUid: friendUid,
    participantUids: [currentUser.uid, friendUid].sort(),
    text: dmData.text,
    sender: dmData.sender || currentUser.displayName || 'Voyager',
    senderUsername: dmData.senderUsername || dmData.sender || '',
    recipientUsername: dmData.recipientUsername || '',
    recommendation: dmData.recommendation || null,
    createdAt: serverTimestamp(),
    timestamp: Date.now(),
    time: Date.now()
  });
}

export async function sendFirestoreFriendRequest(requestData: any): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('Sign in is required to add friends.');
  if (requestData.senderUid !== currentUser.uid || !requestData.recipientUid ||
      requestData.recipientUid === currentUser.uid) throw new Error('Invalid friend-request participants.');

  const requestId = `fr_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  await setDoc(doc(db, 'friendRequests', requestId), {
    id: requestId,
    senderUid: currentUser.uid,
    recipientUid: requestData.recipientUid,
    senderUsername: requestData.senderUsername,
    recipientUsername: requestData.recipientUsername,
    participantUids: [currentUser.uid, requestData.recipientUid],
    status: 'pending',
    createdAt: Date.now(),
    updatedAt: Date.now()
  });
  return requestId;
}

export async function setFirestoreFriendRequestStatus(requestId: string, status: 'accepted' | 'declined'): Promise<void> {
  if (!auth.currentUser) throw new Error('Sign in is required to respond to friend requests.');
  if (!['accepted', 'declined'].includes(status)) throw new Error('Invalid friend-request response.');
  await updateDoc(doc(db, 'friendRequests', requestId), { status, updatedAt: Date.now() });
}

export function subscribeToFriendActivity(uid: string, onUpdate: (requests: any[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== uid) return () => undefined;
  const activityQuery = query(
    collection(db, 'friendRequests'),
    where('participantUids', 'array-contains', uid)
  );
  return onSnapshot(activityQuery, (snap) => {
    const requests = snap.docs.map(item => ({ id: item.id, ...item.data() }));
    onUpdate(requests);
  }, (err) => {
    console.error('FriendRequests listener error:', err);
    onError?.(err);
  });
}

export async function createFirestoreFriendship(friendshipData: any): Promise<void> {
  const currentUser = auth.currentUser;
  const memberUids = Array.isArray(friendshipData.memberUids) ? friendshipData.memberUids : [];
  if (!currentUser || currentUser.isAnonymous) throw new Error('Sign in with an account to manage friendships.');
  if (!memberUids.includes(currentUser.uid) || memberUids.length !== 2 || !friendshipData.requestId) {
    throw new Error('Invalid friendship participants or accepted request.');
  }

  const sortedUids = [...memberUids].sort();
  const friendshipId = sortedUids.join('_');

  await setDoc(doc(db, 'friendships', friendshipId), {
    id: friendshipId,
    memberUids: sortedUids,
    requestId: friendshipData.requestId,
    createdAt: Date.now()
  });
}

export function subscribeToFriendships(uid: string, onUpdate: (friendships: any[]) => void, onError?: (error: unknown) => void): Unsubscribe {
  if (!auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== uid) return () => undefined;
  const friendshipsQuery = query(
    collection(db, 'friendships'),
    where('memberUids', 'array-contains', uid)
  );
  return onSnapshot(friendshipsQuery, (snap) => {
    onUpdate(snap.docs.map(item => ({ id: item.id, ...item.data() })));
  }, (err) => {
    console.error('Friendships listener error:', err);
    onError?.(err);
  });
}

export async function deleteFirestoreFriendship(friendUid: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser || !friendUid) throw new Error('Sign in is required to remove friends.');
  await deleteDoc(doc(db, 'friendships', [currentUser.uid, friendUid].sort().join('_')));
}


export function subscribeToAdminConfig(onUpdate: (config: any) => void): Unsubscribe {
  try {
    const configRef = doc(db, 'adminConfig', 'main');
    return onSnapshot(configRef, (docSnap) => {
      if (docSnap.exists()) {
        onUpdate(docSnap.data());
      }
    }, (error) => {
      console.warn('subscribeToAdminConfig notice:', error);
    });
  } catch (e) {
    console.warn('subscribeToAdminConfig initialization error:', e);
    return () => undefined;
  }
}

// Save Admin Platform Config to Firestore
export async function saveAdminConfigToFirestore(cfg: any): Promise<void> {
  try {
    const configRef = doc(db, 'adminConfig', 'main');
    await setDoc(configRef, cfg, { merge: true });
    if (cfg && typeof cfg.rolePermissions === 'object' && cfg.rolePermissions !== null) {
      await updateDoc(configRef, { rolePermissions: cfg.rolePermissions });
    }
  } catch (error) {
    console.error('saveAdminConfigToFirestore failed:', error);
    throw error;
  }
}

export async function fetchAdminConfigFromFirestore(): Promise<any | null> {
  try {
    const snap = await getDoc(doc(db, 'adminConfig', 'main'));
    if (!snap.exists()) return null;
    return snap.data();
  } catch (e) {
    console.warn('fetchAdminConfigFromFirestore error:', e);
    return null;
  }
}

export interface BugReportRecord {
  id: string;
  reporterUid: string;
  username: string;
  role: string;
  category: string;
  message: string;
  status: 'Pending' | 'Resolved';
  time: number;
  timestamp: string;
  updatedAt: string;
}

export async function submitFirestoreBugReport(report: Partial<BugReportRecord>): Promise<BugReportRecord> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) {
    throw new Error('Sign in with an account to sync bug reports to the cloud.');
  }
  const now = Date.now();
  const reportId = String(report.id || `bug_${now}_${Math.random().toString(36).slice(2, 8)}`).replace(/[^a-zA-Z0-9_-]/g, '_');
  const payload: BugReportRecord = {
    id: reportId,
    reporterUid: currentUser.uid,
    username: String(report.username || 'Voyager').trim().slice(0, 64) || 'Voyager',
    role: String(report.role || 'Member').trim().slice(0, 64) || 'Member',
    category: String(report.category || 'General Glitch').trim().slice(0, 64) || 'General Glitch',
    message: String(report.message || '').trim().slice(0, 2000),
    status: 'Pending',
    time: Number(report.time) || now,
    timestamp: String(report.timestamp || new Date(now).toLocaleString()).slice(0, 64),
    updatedAt: new Date(now).toISOString()
  };
  try {
    await setDoc(doc(db, 'bugReports', reportId), payload);
    return payload;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `bugReports/${reportId}`);
  }
}

export async function fetchBugReportsFromFirestore(): Promise<BugReportRecord[]> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) return [];
  try {
    const isOwner = (currentUser.email || '').trim().toLowerCase() === 'jaydentorru4@gmail.com';
    let staffRole = '';
    if (!isOwner) {
      const ownSnap = await getDoc(doc(db, 'users', currentUser.uid));
      staffRole = String(ownSnap.data()?.staffRole || '').toLowerCase();
    }
    const canViewAll = isOwner || ['admin', 'developer', 'tester', 'moderator', 'custom', 'staff'].includes(staffRole);
    const reportsQuery = canViewAll
      ? query(collection(db, 'bugReports'), orderBy('time', 'desc'), limit(200))
      : query(collection(db, 'bugReports'), where('reporterUid', '==', currentUser.uid), limit(50));
    const snap = await getDocs(reportsQuery);
    return snap.docs
      .map(d => ({ ...(d.data() as BugReportRecord), id: d.id }))
      .sort((a, b) => (b.time || 0) - (a.time || 0));
  } catch (error) {
    console.warn('fetchBugReportsFromFirestore notice:', error);
    return [];
  }
}

export function subscribeToBugReports(
  canViewAll: boolean,
  onUpdate: (reports: BugReportRecord[]) => void,
  onError?: (error: unknown) => void
): Unsubscribe {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) return () => undefined;
  const reportsQuery = canViewAll
    ? query(collection(db, 'bugReports'), orderBy('time', 'desc'), limit(200))
    : query(collection(db, 'bugReports'), where('reporterUid', '==', currentUser.uid), limit(50));
  return onSnapshot(reportsQuery, (snap) => {
    const reports = snap.docs
      .map(d => ({ ...(d.data() as BugReportRecord), id: d.id }))
      .sort((a, b) => (b.time || 0) - (a.time || 0));
    onUpdate(reports);
  }, (error) => {
    console.warn('subscribeToBugReports notice:', error);
    onError?.(error);
  });
}

export async function updateFirestoreBugReportStatus(reportId: string, status: 'Pending' | 'Resolved'): Promise<void> {
  try {
    await updateDoc(doc(db, 'bugReports', reportId), {
      status,
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `bugReports/${reportId}`);
  }
}

export async function deleteFirestoreBugReport(reportId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'bugReports', reportId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `bugReports/${reportId}`);
  }
}

// ----------------------------------------------------
// WATCH TOGETHER REAL-TIME COLLABORATIVE ROOMS
// ----------------------------------------------------
export interface WatchRoomViewer {
  uid: string;
  username: string;
  avatar?: string | null;
  joinedAt: number;
  isHost?: boolean;
}

export interface WatchRoomMessage {
  id: string;
  senderUid: string;
  sender: string;
  avatar?: string | null;
  text: string;
  time: number;
  type?: 'chat' | 'reaction' | 'system';
}

export interface WatchRoomData {
  id: string;
  hostUid: string;
  hostUsername: string;
  animeId: number;
  animeTitle: string;
  animeCover?: string;
  episode: number;
  isPlaying: boolean;
  currentTime: number;
  lastUpdated: number;
  viewers: WatchRoomViewer[];
  messages?: WatchRoomMessage[];
  createdAt?: string;
  updatedAt?: string;
}

export async function createFirestoreWatchRoom(room: WatchRoomData): Promise<WatchRoomData> {
  const roomRef = doc(db, 'watchRooms', room.id);
  const data: WatchRoomData = {
    ...room,
    createdAt: room.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
  await setDoc(roomRef, data, { merge: true });
  return data;
}

export async function getFirestoreWatchRoom(roomId: string): Promise<WatchRoomData | null> {
  try {
    const snap = await getDoc(doc(db, 'watchRooms', roomId));
    if (!snap.exists()) return null;
    return snap.data() as WatchRoomData;
  } catch (e) {
    console.warn('getFirestoreWatchRoom notice:', e);
    return null;
  }
}

export async function updateFirestoreWatchRoom(roomId: string, updates: Partial<WatchRoomData>): Promise<void> {
  try {
    await updateDoc(doc(db, 'watchRooms', roomId), {
      ...updates,
      updatedAt: new Date().toISOString()
    });
  } catch (e) {
    console.warn('updateFirestoreWatchRoom notice:', e);
  }
}

export function subscribeToFirestoreWatchRoom(
  roomId: string,
  onUpdate: (room: WatchRoomData | null) => void,
  onError?: (err: any) => void
): () => void {
  const roomRef = doc(db, 'watchRooms', roomId);
  return onSnapshot(roomRef, (snap) => {
    if (!snap.exists()) {
      onUpdate(null);
      return;
    }
    onUpdate(snap.data() as WatchRoomData);
  }, (err) => {
    console.warn('subscribeToFirestoreWatchRoom error:', err);
    onError?.(err);
  });
}

export async function joinFirestoreWatchRoom(roomId: string, viewer: WatchRoomViewer): Promise<void> {
  const room = await getFirestoreWatchRoom(roomId);
  if (!room) throw new Error('Watch party room does not exist.');
  const viewers = [...(room.viewers || [])];
  const existingIdx = viewers.findIndex(v => v.uid === viewer.uid);
  if (existingIdx >= 0) {
    viewers[existingIdx] = { ...viewers[existingIdx], ...viewer };
  } else {
    viewers.push(viewer);
  }
  await updateFirestoreWatchRoom(roomId, { viewers });
}

export async function leaveFirestoreWatchRoom(roomId: string, uid: string): Promise<void> {
  try {
    const room = await getFirestoreWatchRoom(roomId);
    if (!room) return;
    const viewers = (room.viewers || []).filter(v => v.uid !== uid);
    if (viewers.length === 0) {
      // Room is empty, delete it
      await deleteDoc(doc(db, 'watchRooms', roomId));
    } else {
      // If host left, delegate host to next viewer
      const isHostLeaving = room.hostUid === uid;
      const nextHost = isHostLeaving ? viewers[0] : null;
      await updateFirestoreWatchRoom(roomId, {
        viewers,
        ...(nextHost ? { hostUid: nextHost.uid, hostUsername: nextHost.username } : {})
      });
    }
  } catch (e) {
    console.warn('leaveFirestoreWatchRoom notice:', e);
  }
}

export async function sendFirestoreWatchRoomMessage(roomId: string, message: WatchRoomMessage): Promise<void> {
  const room = await getFirestoreWatchRoom(roomId);
  if (!room) return;
  const messages = [...(room.messages || []).slice(-40), message];
  await updateFirestoreWatchRoom(roomId, { messages });
}

export async function recordPrivacyAcknowledgement(version: string, acknowledgedAt?: string): Promise<void> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) return;
  const cleanVersion = String(version || '').trim().slice(0, 32);
  if (!cleanVersion) return;
  const isoTime = String(acknowledgedAt || new Date().toISOString()).trim().slice(0, 64);
  await setDoc(
    doc(db, 'users', currentUser.uid),
    {
      privacyPolicyVersion: cleanVersion,
      privacyAcknowledgedAt: isoTime,
      updatedAt: new Date().toISOString()
    },
    { merge: true }
  );
}

async function deleteDocRefsInBatches(refs: Array<ReturnType<typeof doc>>): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < refs.length; i += 400) {
    const chunk = refs.slice(i, i + 400);
    const batch = writeBatch(db);
    chunk.forEach((ref) => batch.delete(ref));
    await batch.commit();
    deleted += chunk.length;
  }
  return deleted;
}

export async function deleteCurrentUserAccountAndData(
  options?: { currentPassword?: string }
): Promise<{ deletedFirestoreCounts: Record<string, number> }> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) {
    throw new Error('Sign in with your account before requesting deletion.');
  }

  const providerIds = (currentUser.providerData || []).map((p) => p.providerId);
  const usesPassword = providerIds.includes('password');
  const usesGoogle = providerIds.includes('google.com');

  // 1. Fresh re-authentication BEFORE modifying or deleting any data
  if (usesPassword) {
    const currentPassword = String(options?.currentPassword || '');
    if (!currentPassword || !currentUser.email) {
      throw new Error('Enter your current password to verify account deletion.');
    }
    const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
    await reauthenticateWithCredential(currentUser, credential);
  } else if (usesGoogle) {
    await reauthenticateWithPopup(currentUser, googleProvider);
  } else {
    throw new Error('Re-authentication is unavailable for this sign-in method.');
  }

  const uid = currentUser.uid;
  const counts: Record<string, number> = {
    favorites: 0,
    referrals: 0,
    friendRequests: 0,
    friendships: 0,
    directMessages: 0,
    globalChat: 0,
    bugReports: 0,
    watchRooms: 0,
    publicProfiles: 0,
    users: 0
  };

  // 2. Delete user-owned Firestore documents strictly scoped to this UID
  //    (Never alter other users' referral counters or accounts)
  const favSnap = await getDocs(collection(db, 'users', uid, 'favorites'));
  if (favSnap && !favSnap.empty) {
    counts.favorites = await deleteDocRefsInBatches(favSnap.docs.map((d) => d.ref));
  }

  const referralRef = doc(db, 'referrals', uid);
  const referralSnap = await getDoc(referralRef);
  if (referralSnap && referralSnap.exists()) {
    await deleteDoc(referralRef);
    counts.referrals = 1;
  }

  const reqSnap = await getDocs(
    query(collection(db, 'friendRequests'), where('participantUids', 'array-contains', uid))
  );
  if (reqSnap && !reqSnap.empty) {
    counts.friendRequests = await deleteDocRefsInBatches(reqSnap.docs.map((d) => d.ref));
  }

  const frSnap = await getDocs(
    query(collection(db, 'friendships'), where('memberUids', 'array-contains', uid))
  );
  if (frSnap && !frSnap.empty) {
    counts.friendships = await deleteDocRefsInBatches(frSnap.docs.map((d) => d.ref));
  }

  const dmSnap = await getDocs(
    query(collection(db, 'directMessages'), where('participantUids', 'array-contains', uid))
  );
  if (dmSnap && !dmSnap.empty) {
    counts.directMessages = await deleteDocRefsInBatches(dmSnap.docs.map((d) => d.ref));
  }

  const chatSnap = await getDocs(
    query(collection(db, 'globalChat'), where('senderUid', '==', uid))
  );
  if (chatSnap && !chatSnap.empty) {
    counts.globalChat = await deleteDocRefsInBatches(chatSnap.docs.map((d) => d.ref));
  }

  const bugSnap = await getDocs(
    query(collection(db, 'bugReports'), where('reporterUid', '==', uid))
  );
  if (bugSnap && !bugSnap.empty) {
    counts.bugReports = await deleteDocRefsInBatches(bugSnap.docs.map((d) => d.ref));
  }

  const roomSnap = await getDocs(
    query(collection(db, 'watchRooms'), where('hostUid', '==', uid))
  );
  if (roomSnap && !roomSnap.empty) {
    counts.watchRooms = await deleteDocRefsInBatches(roomSnap.docs.map((d) => d.ref));
  }

  const pubRef = doc(db, 'publicProfiles', uid);
  const pubSnap = await getDoc(pubRef);
  if (pubSnap && pubSnap.exists()) {
    await deleteDoc(pubRef);
    counts.publicProfiles = 1;
  }

  const userRef = doc(db, 'users', uid);
  const userSnap = await getDoc(userRef);
  if (userSnap && userSnap.exists()) {
    await deleteDoc(userRef);
    counts.users = 1;
  }

  // 3. Permanently delete Firebase Auth account last
  await deleteUser(currentUser);
  return { deletedFirestoreCounts: counts };
}

export interface ShopApiMutationResponse {
  ok: boolean;
  code?: string;
  message?: string;
  error?: string;
  item?: any;
  authoritativeState?: {
    stardust: number;
    inventory: string[];
    equippedFrame: string;
    bannerDataUrl: string | null;
    equippedNameGlow: string | null;
    equippedChatBadge: string | null;
    equippedStickerPack: string | null;
  } | null;
}

async function callAuthenticatedShopEndpoint(
  endpoint: '/api/shop/purchase' | '/api/shop/equip',
  itemId: string
): Promise<ShopApiMutationResponse> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.isAnonymous) {
    return {
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Please sign in with your Soranix account first.'
    };
  }
  const idToken = await currentUser.getIdToken();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`
    },
    body: JSON.stringify({ itemId })
  });
  let payload: ShopApiMutationResponse | null = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== 'object') {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: `Unexpected server response (${response.status}).`
    };
  }
  return payload;
}

export async function purchaseShopItemServer(itemId: string): Promise<ShopApiMutationResponse> {
  return callAuthenticatedShopEndpoint('/api/shop/purchase', itemId);
}

export async function equipShopItemServer(itemId: string): Promise<ShopApiMutationResponse> {
  return callAuthenticatedShopEndpoint('/api/shop/equip', itemId);
}

export async function fetchShopCatalogServer(): Promise<{ ok: boolean; items: any[] }> {
  const response = await fetch('/api/shop/catalog');
  if (!response.ok) return { ok: false, items: [] };
  const data = await response.json();
  return {
    ok: Boolean(data?.ok),
    items: Array.isArray(data?.items) ? data.items : []
  };
}



