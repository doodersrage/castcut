import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ALL_FEATURE_IDS, type AppFeatureId } from './features';
import type { AuthGroup, AuthUser, AuthUserPublic, GroupsDocument, UsersDocument } from './types';
import { VIEWER_ALLOWED_FEATURES } from './types';
import {
  getDefaultAdminPassword,
  getDefaultAdminUsername,
  isAuthExplicitlyEnabled,
} from './config';
import { hashPassword, verifyPassword } from './password';
import {
  getStudioDb,
  studioDbFileExists,
  studioDbPath,
  studioDbStamp,
} from '@/lib/sqlite/studio-db';
import {
  countUsers,
  loadGroups,
  loadUsers,
  saveGroups as saveGroupsTable,
  saveUsers as saveUsersTable,
} from '@/lib/sqlite/tables';
import { legacyAuthUsersImportedPath, legacyAuthUsersPath } from '@/lib/sqlite/json-import';

const AUTH_STORE_CACHE_MS = 2000;
let authStoreCache: {
  users: UsersDocument;
  groups: GroupsDocument;
  loadedAt: number;
  dbPath: string;
  /** studioDbStamp() from before it was read. */
  stamp: string | null;
} | null = null;

export function invalidateAuthStoreCache(): void {
  authStoreCache = null;
}

const DEFAULT_ADMIN_USER_ID = 'user-admin-default';

function defaultUsersDocument(): UsersDocument {
  const password = getDefaultAdminPassword();
  // No PROMPT_ADMIN_PASSWORD: no account until the first admin is made on the sign-in page
  // (createFirstAdmin). The built-in "admin" password is gone (2026-10-14).
  if (!password) return { version: 1, users: [] };
  const now = Date.now();
  const passwordHash = hashPassword(password);
  return {
    version: 1,
    users: [
      {
        id: DEFAULT_ADMIN_USER_ID,
        username: getDefaultAdminUsername(),
        passwordHash,
        envPasswordHash: passwordHash,
        role: 'admin',
        groupIds: [],
        blockedFeatures: [],
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
}

function defaultGroupsDocument(): GroupsDocument {
  return { version: 1, groups: [] };
}

/**
 * The last env password that matched, and the stored hash it matched. Every read of the accounts
 * asks, several times a request, and each check holds the whole server up for its time.
 */
let envPasswordMatched: { password: string; hash: string } | null = null;

function envPasswordApplied(password: string, hash: string): boolean {
  if (envPasswordMatched?.password === password && envPasswordMatched.hash === hash) return true;
  if (!verifyPassword(password, hash)) return false;
  envPasswordMatched = { password, hash };
  return true;
}

function syncDefaultAdminFromEnv(users: UsersDocument): UsersDocument {
  if (!isAuthExplicitlyEnabled()) {
    return users;
  }

  const username = getDefaultAdminUsername();
  const password = getDefaultAdminPassword();
  if (!password) {
    return users;
  }
  const now = Date.now();

  let index = users.users.findIndex(user => user.id === DEFAULT_ADMIN_USER_ID);
  if (index < 0) {
    index = users.users.findIndex(
      user =>
        user.role === 'admin' &&
        user.username.trim().toLowerCase() === username.trim().toLowerCase()
    );
  }

  if (index < 0) {
    const passwordHash = hashPassword(password);
    const nextUsers = [
      {
        id: DEFAULT_ADMIN_USER_ID,
        username,
        passwordHash,
        envPasswordHash: passwordHash,
        role: 'admin' as const,
        groupIds: [],
        blockedFeatures: [],
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      ...users.users,
    ];
    saveUsers(nextUsers);
    return { version: 1, users: nextUsers };
  }

  const current = users.users[index];
  let changed = false;
  const next: AuthUser = { ...current };

  if (current.username !== username) {
    next.username = username;
    changed = true;
  }

  // The env password is applied when it is new or changed — not on every start, which put back
  // the env password over one changed in the app (2026-10-14). envPasswordHash is the env value
  // last applied; an account from before it existed gets it once (the old behaviour, once).
  const envApplied = current.envPasswordHash
    ? envPasswordApplied(password, current.envPasswordHash)
    : false;
  if (!envApplied) {
    const passwordHash = verifyPassword(password, current.passwordHash)
      ? current.passwordHash
      : hashPassword(password);
    next.passwordHash = passwordHash;
    next.envPasswordHash = passwordHash;
    changed = true;
  }

  if (!changed) {
    return users;
  }

  next.updatedAt = now;
  const nextUsers = [...users.users];
  nextUsers[index] = next;
  saveUsers(nextUsers);
  return { version: 1, users: nextUsers };
}

/** Null: the database didn't say, so what was read before doesn't count. */
function accountsStamp(): string | null {
  try {
    return studioDbStamp();
  } catch {
    return null;
  }
}

function loadUsersDocument(): UsersDocument {
  getStudioDb();
  const users = loadUsers();
  if (users.length > 0) {
    return { version: 1, users };
  }
  return defaultUsersDocument();
}

function loadGroupsDocument(): GroupsDocument {
  getStudioDb();
  const groups = loadGroups();
  return groups.length > 0 ? { version: 1, groups } : defaultGroupsDocument();
}

export function ensureAuthStore(): { users: UsersDocument; groups: GroupsDocument } {
  const now = Date.now();
  const currentDbPath = studioDbPath();
  if (authStoreCache && authStoreCache.dbPath !== currentDbPath) {
    authStoreCache = null;
  }

  // Next.js loads this module more than once (the proxy, the routes): each has its own copy of the
  // accounts, and only the database says that another one saved.
  const stamp = accountsStamp();
  if (
    authStoreCache &&
    stamp !== null &&
    authStoreCache.stamp === stamp &&
    now - authStoreCache.loadedAt < AUTH_STORE_CACHE_MS
  ) {
    const { groups, loadedAt } = authStoreCache;
    const users = isAuthExplicitlyEnabled()
      ? syncDefaultAdminFromEnv(authStoreCache.users)
      : authStoreCache.users;
    // Keep the load time: refreshing it on every hit never let a busy process (the proxy, which
    // the app polls every few seconds) re-read, so it missed accounts made elsewhere — the first
    // admin made on the sign-in page couldn't open a page (2026-10-14).
    authStoreCache = { users, groups, loadedAt, dbPath: currentDbPath, stamp };
    return { users, groups };
  }

  let users = loadUsersDocument();
  if (countUsers() === 0) {
    saveUsersTable(users.users);
  }
  users = syncDefaultAdminFromEnv(users);
  const groups = loadGroupsDocument();
  if (loadGroups().length === 0 && groups.groups.length > 0) {
    saveGroupsTable(groups.groups);
  }

  authStoreCache = { users, groups, loadedAt: now, dbPath: currentDbPath, stamp };
  return { users, groups };
}

/**
 * The accounts and groups as they are stored now. Every save starts here.
 */
export function freshAuthStore(): { users: UsersDocument; groups: GroupsDocument } {
  invalidateAuthStoreCache();
  return ensureAuthStore();
}

export function isAuthEnabled(): boolean {
  if (isAuthExplicitlyEnabled()) {
    ensureAuthStore();
    return true;
  }

  try {
    if (fs.existsSync(legacyAuthUsersPath()) || fs.existsSync(legacyAuthUsersImportedPath())) {
      return true;
    }
  } catch {
    // Fall through to SQLite.
  }

  if (!studioDbFileExists()) {
    return false;
  }
  getStudioDb();
  return countUsers() > 0;
}

export function toPublicUser(user: AuthUser): AuthUserPublic {
  const {
    passwordHash: _passwordHash,
    envPasswordHash: _envPasswordHash,
    totpSecret: _totpSecret,
    ...publicUser
  } = user;
  return publicUser;
}

export function listUsers(): AuthUserPublic[] {
  const { users } = ensureAuthStore();
  return users.users.map(toPublicUser);
}

export function listGroups(): AuthGroup[] {
  const { groups } = ensureAuthStore();
  return groups.groups;
}

export function findUserById(userId: string): AuthUser | null {
  const { users } = ensureAuthStore();
  return users.users.find(user => user.id === userId) ?? null;
}

export function findUserByUsername(username: string): AuthUser | null {
  const normalized = username.trim().toLowerCase();
  const { users } = ensureAuthStore();
  return users.users.find(user => user.username.trim().toLowerCase() === normalized) ?? null;
}

// Hashed once so an unknown username costs the same scrypt as a real one — answering faster
// told a guesser which accounts exist.
let timingDummyHash: string | null = null;

export function verifyUserCredentials(username: string, password: string): AuthUser | null {
  const user = findUserByUsername(username);
  if (!user || !user.enabled) {
    timingDummyHash ??= hashPassword('castcut-timing-dummy');
    verifyPassword(password, timingDummyHash);
    return null;
  }

  if (!verifyPassword(password, user.passwordHash)) {
    return null;
  }

  return user;
}

export function saveUsers(users: AuthUser[]): void {
  invalidateAuthStoreCache();
  saveUsersTable(users);
}

export function saveGroups(groups: AuthGroup[]): void {
  invalidateAuthStoreCache();
  saveGroupsTable(groups);
}

/** The name exists already: each account and each group has a name of its own. */
export class NameTakenError extends Error {}

const nameKey = (name: string) => name.trim().toLowerCase();

/** A quota as it is stored: none for zero, less, or an emptied field. */
const quotaOf = (quota: number | null) => (quota && quota > 0 ? Math.floor(quota) : undefined);

/** The role a request sends: none keeps the stored one, and an unknown word is the plain user. */
export function sentRole(role: unknown): AuthUser['role'] | undefined {
  if (!role) return undefined;
  return role === 'admin' || role === 'viewer' ? role : 'user';
}

/**
 * Saves the account with this id; without one, makes a new account and never replaces another.
 * A field that is not sent keeps its stored value; an empty text or quota removes it.
 */
export function upsertUser(input: {
  id?: string;
  username: string;
  password?: string;
  role?: AuthUser['role'];
  groupIds?: string[];
  blockedFeatures?: AppFeatureId[];
  enabled?: boolean;
  comfyUiUrl?: string;
  quotaMaxPerMinute?: number | null;
  scheduledCampaign?: AuthUser['scheduledCampaign'];
  exportEnabled?: boolean;
  email?: string;
  emailNotifyBatch?: boolean;
  emailNotifySecurity?: boolean;
  inviteWithoutPassword?: boolean;
}): AuthUserPublic {
  const { users } = freshAuthStore();
  const now = Date.now();
  const existingIndex = input.id ? users.users.findIndex(user => user.id === input.id) : -1;
  const existing = existingIndex >= 0 ? users.users[existingIndex] : null;
  const name = nameKey(input.username);
  // (An account that keeps its name is never refused for it.)
  const holder =
    existing && nameKey(existing.username) === name
      ? undefined
      : users.users.find(user => nameKey(user.username) === name);
  if (holder) {
    throw new NameTakenError(
      `The username “${holder.username}” already exists. Choose another name, or select that user in the list to change the account.`
    );
  }
  // The stored account first, whole: only what was sent goes over it.
  const next: AuthUser = {
    ...(existing ?? {
      id: input.id || randomUUID(),
      passwordHash: hashPassword(input.password || randomUUID()),
      role: 'user',
      groupIds: [],
      blockedFeatures: [],
      enabled: true,
      createdAt: now,
    }),
    username: input.username.trim(),
    updatedAt: now,
  };
  next.role = input.role ?? next.role;
  next.groupIds = input.groupIds ?? next.groupIds;
  next.blockedFeatures = input.blockedFeatures ?? next.blockedFeatures;
  next.enabled = input.enabled ?? next.enabled;
  next.scheduledCampaign = input.scheduledCampaign ?? next.scheduledCampaign;
  next.exportEnabled = input.exportEnabled ?? next.exportEnabled;
  next.emailNotifyBatch = input.emailNotifyBatch ?? next.emailNotifyBatch;
  next.emailNotifySecurity = input.emailNotifySecurity ?? next.emailNotifySecurity;
  if (input.comfyUiUrl !== undefined) next.comfyUiUrl = input.comfyUiUrl?.trim() || undefined;
  if (input.email !== undefined) next.email = input.email?.trim() || undefined;
  if (input.quotaMaxPerMinute !== undefined) {
    next.quotaMaxPerMinute = quotaOf(input.quotaMaxPerMinute);
  }

  if (input.password?.trim()) {
    next.passwordHash = hashPassword(input.password.trim());
  }

  const adminCount = users.users.filter(user => user.role === 'admin' && user.enabled).length;
  if (
    existingIndex >= 0 &&
    users.users[existingIndex].role === 'admin' &&
    next.role !== 'admin' &&
    adminCount <= 1
  ) {
    throw new Error('Cannot demote the last enabled admin.');
  }

  if (existingIndex >= 0) {
    users.users[existingIndex] = next;
  } else {
    if (!input.password?.trim() && !input.inviteWithoutPassword) {
      throw new Error('Password is required for new users.');
    }
    users.users.unshift(next);
  }

  saveUsers(users.users);
  return toPublicUser(next);
}

export function deleteUser(userId: string): void {
  const { users } = freshAuthStore();
  const target = users.users.find(user => user.id === userId);
  if (!target) {
    throw new Error('User not found.');
  }

  const enabledAdmins = users.users.filter(user => user.role === 'admin' && user.enabled);
  if (target.role === 'admin' && target.enabled && enabledAdmins.length <= 1) {
    throw new Error('Cannot delete the last enabled admin.');
  }

  saveUsers(users.users.filter(user => user.id !== userId));
}

/** Saves a group by the rules of upsertUser. */
export function upsertGroup(input: {
  id?: string;
  name: string;
  description?: string;
  blockedFeatures?: AppFeatureId[];
  quotaMaxPerMinute?: number | null;
}): AuthGroup {
  const { groups } = freshAuthStore();
  const now = Date.now();
  const existingIndex = input.id ? groups.groups.findIndex(group => group.id === input.id) : -1;
  const existing = existingIndex >= 0 ? groups.groups[existingIndex] : null;
  const name = nameKey(input.name);
  const holder =
    existing && nameKey(existing.name) === name
      ? undefined
      : groups.groups.find(group => nameKey(group.name) === name);
  if (holder) {
    throw new NameTakenError(
      `The group “${holder.name}” already exists. Choose another name, or select that group in the list to change it.`
    );
  }

  const next: AuthGroup = {
    ...(existing ?? { id: input.id || randomUUID(), blockedFeatures: [], createdAt: now }),
    name: input.name.trim(),
    updatedAt: now,
  };
  next.blockedFeatures = input.blockedFeatures ?? next.blockedFeatures;
  if (input.description !== undefined) next.description = input.description?.trim() || undefined;
  if (input.quotaMaxPerMinute !== undefined) {
    next.quotaMaxPerMinute = quotaOf(input.quotaMaxPerMinute);
  }

  if (existingIndex >= 0) {
    groups.groups[existingIndex] = next;
  } else {
    groups.groups.unshift(next);
  }

  saveGroups(groups.groups);
  return next;
}

export function deleteGroup(groupId: string): void {
  const { users, groups } = freshAuthStore();
  saveGroups(groups.groups.filter(group => group.id !== groupId));

  saveUsers(
    users.users.map(user => ({
      ...user,
      groupIds: user.groupIds.filter(id => id !== groupId),
      updatedAt: Date.now(),
    }))
  );
}

export function resolveBlockedFeatures(user: AuthUser): Set<AppFeatureId> {
  if (user.role === 'admin') {
    return new Set();
  }

  if (user.role === 'viewer') {
    const allowed = new Set<AppFeatureId>(VIEWER_ALLOWED_FEATURES);
    return new Set(ALL_FEATURE_IDS.filter(feature => !allowed.has(feature)));
  }

  const { groups } = ensureAuthStore();
  const blocked = new Set<AppFeatureId>(user.blockedFeatures);

  for (const groupId of user.groupIds) {
    const group = groups.groups.find(entry => entry.id === groupId);
    if (!group) {
      continue;
    }
    for (const feature of group.blockedFeatures) {
      blocked.add(feature);
    }
  }

  return blocked;
}

export function listAllowedFeatures(user: AuthUser | null): AppFeatureId[] | 'all' {
  if (!user) {
    return [];
  }
  if (user.role === 'admin') {
    return 'all';
  }
  if (user.role === 'viewer') {
    return [...VIEWER_ALLOWED_FEATURES];
  }

  const blocked = resolveBlockedFeatures(user);
  return ALL_FEATURE_IDS.filter(feature => !blocked.has(feature));
}

/**
 * Keep the stored scheduled campaign's `lastRunAt` (owned by the server) when saving a campaign
 * sent from a page. If the stored account has no `lastRunAt`, the key is omitted rather than
 * copying the page's value.
 */
export function campaignWithStoredLastRun(
  incoming: AuthUser['scheduledCampaign'],
  stored: AuthUser['scheduledCampaign']
): AuthUser['scheduledCampaign'] {
  if (!incoming) return undefined;
  const { lastRunAt: _ignored, ...rest } = incoming;
  return stored?.lastRunAt !== undefined ? { ...rest, lastRunAt: stored.lastRunAt } : rest;
}

export function updateUserProfile(
  userId: string,
  input: {
    password?: string;
    currentPassword?: string;
    comfyUiUrl?: string;
    scheduledCampaign?: AuthUser['scheduledCampaign'];
    exportEnabled?: boolean;
    totpSecret?: string;
    totpEnabled?: boolean;
    email?: string;
    emailNotifyBatch?: boolean;
    emailNotifySecurity?: boolean;
  }
): AuthUserPublic {
  const { users } = freshAuthStore();
  const index = users.users.findIndex(user => user.id === userId);
  if (index < 0) {
    throw new Error('User not found.');
  }

  const current = users.users[index];
  const next: AuthUser = { ...current, updatedAt: Date.now() };

  // Both need the current password.
  const newPassword = input.password?.trim();
  const newEmail =
    input.email !== undefined && input.email.trim() !== (current.email?.trim() ?? '');
  if (newPassword || newEmail) {
    if (!input.currentPassword) {
      throw new Error(
        newPassword
          ? 'Current password is required to set a new one.'
          : 'Current password is required to change your email address.'
      );
    }
    if (!verifyPassword(input.currentPassword, current.passwordHash)) {
      throw new Error('Current password is incorrect.');
    }
  }
  if (newPassword) {
    next.passwordHash = hashPassword(newPassword);
  }

  if (input.comfyUiUrl !== undefined) {
    next.comfyUiUrl = input.comfyUiUrl.trim() || undefined;
  }
  if (input.scheduledCampaign !== undefined) {
    next.scheduledCampaign = input.scheduledCampaign;
  }
  if (input.exportEnabled !== undefined) {
    next.exportEnabled = input.exportEnabled;
  }
  if (input.totpSecret !== undefined) {
    next.totpSecret = input.totpSecret || undefined;
  }
  if (input.totpEnabled !== undefined) {
    next.totpEnabled = input.totpEnabled;
  }
  if (input.email !== undefined) {
    next.email = input.email.trim() || undefined;
  }
  if (input.emailNotifyBatch !== undefined) {
    next.emailNotifyBatch = input.emailNotifyBatch;
  }
  if (input.emailNotifySecurity !== undefined) {
    next.emailNotifySecurity = input.emailNotifySecurity;
  }

  users.users[index] = next;
  saveUsers(users.users);
  return toPublicUser(next);
}

export function listUsersWithCampaigns(): AuthUser[] {
  const { users } = ensureAuthStore();
  return users.users.filter(user => user.enabled && user.scheduledCampaign?.enabled);
}

export function userCanAccessFeature(user: AuthUser | null, feature: AppFeatureId | null): boolean {
  if (!feature) {
    return true;
  }
  if (!user || !user.enabled) {
    return false;
  }
  if (feature === 'profile') {
    return true;
  }
  if (user.role === 'admin') {
    return true;
  }
  return !resolveBlockedFeatures(user).has(feature);
}

/** Sign-in is on and there is no account yet (no PROMPT_ADMIN_PASSWORD): the sign-in page makes the first admin. */
export function needsFirstAdmin(): boolean {
  if (!isAuthEnabled()) return false;
  return ensureAuthStore().users.users.length === 0;
}

/** Passwords the first-admin and password forms refuse: short, or the old built-in default. */
export function weakPasswordReason(password: string): string | null {
  const trimmed = password.trim();
  if (trimmed.length < 8) return 'Use at least 8 characters.';
  if (['admin', 'password', 'castcut', '12345678'].includes(trimmed.toLowerCase())) {
    return 'Pick a password that is not a common default.';
  }
  return null;
}

/** The first admin, made on the sign-in page; refused once any account exists. */
export function createFirstAdmin(input: { username: string; password: string }): AuthUser {
  const username = input.username.trim();
  if (!username) throw new Error('Pick a username.');
  const weak = weakPasswordReason(input.password);
  if (weak) throw new Error(weak);
  invalidateAuthStoreCache();
  if (!needsFirstAdmin()) throw new Error('An account already exists — sign in instead.');
  const now = Date.now();
  const user: AuthUser = {
    id: DEFAULT_ADMIN_USER_ID,
    username,
    passwordHash: hashPassword(input.password.trim()),
    role: 'admin',
    groupIds: [],
    blockedFeatures: [],
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  saveUsers([user]);
  return user;
}

export function getAuthBootstrapInfo(): { enabled: boolean; defaultAdminUsername: string } {
  return {
    enabled: isAuthEnabled(),
    defaultAdminUsername: getDefaultAdminUsername(),
  };
}
