/**
 * Supabase Auth use cases and the SQLite identity bridge.
 *
 * Existing installs keep their integer local IDs and records. A legacy profile
 * is linked only after two independent proofs: its old PBKDF2 password was
 * verified on this device, and Supabase authenticated the same email address.
 * The legacy hash is never uploaded and is cleared after a successful link.
 */

import {
  isAuthApiError,
  isAuthRetryableFetchError,
  type User as AuthUser,
} from '@supabase/supabase-js';
import * as Network from 'expo-network';
import type { User } from '@/types';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { readStoredAuthUserId, supabase } from '@/lib/supabase';
import { hashPassword, needsRehash, verifyPassword } from '@/utils/passwordHasher';
import { computeLockout, secondsUntil } from '@/utils/rateLimiter';
import { requestSync } from '@/services/syncScheduler';
import { purgeLocalAccountFiles } from '@/services/localDataService';

export type RegisterInput = {
  email: string;
  password: string;
} & ProfileMetadata & ({ username: string } | { full_name: string });

interface ProfileMetadata {
  username?: string;
  full_name?: string;
  student_id?: string | null;
  course?: string | null;
  year_level?: string | null;
  block?: string | null;
}

export type AuthActionResult =
  | { status: 'authenticated'; user: User }
  | { status: 'confirmation-required' };

const AUTH_CALLBACK_URL = 'interntrack://auth/callback';
const PASSWORD_RESET_URL = 'interntrack://reset-password';
const AUTH_REDIRECTS = new Set([AUTH_CALLBACK_URL, PASSWORD_RESET_URL]);
const TOO_MANY_HEAD = 'Too many attempts.';

export const AUTH_ERRORS = {
  emailTaken: 'An account with that email already exists.',
  invalidCredentials: 'Incorrect email or password.',
  currentPasswordWrong: 'That is not your current password.',
  samePassword: 'Your new password must be different from the current one.',
  offlineAuth: 'Connect to the internet to sign in or manage your account.',
  serverUnavailable:
    "InternTrack's account service had a problem. Please try again in a few minutes.",
  confirmationRequired:
    'Check your email to continue. If no message arrives, use Forgot password.',
  legacyRegistration:
    'An account with this email already exists on this device. Sign in to securely connect it.',
  legacyLinkRequired:
    'This device has unlinked records for this email. Sign in with the password previously used on this device first.',
  tooManyAttemptsHead: TOO_MANY_HEAD,
  tooManyAttempts: (seconds: number) =>
    `${TOO_MANY_HEAD} Try again in ${Math.max(1, Math.ceil(seconds))}s.`,
} as const;

export class TooManyAttemptsError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super(AUTH_ERRORS.tooManyAttempts(retryAfterSeconds));
    this.name = 'TooManyAttemptsError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const authError = (error: unknown, fallback: string): Error => {
  if (isAuthRetryableFetchError(error)) {
    // Auth-js uses status 0 for a request that never reached the server and
    // 5xx for a reachable server that failed. Reporting both as "offline" sent
    // people chasing their Wi-Fi while Supabase SMTP was rejecting credentials.
    return new Error(error.status === 0 ? AUTH_ERRORS.offlineAuth : AUTH_ERRORS.serverUnavailable);
  }

  if (isAuthApiError(error)) {
    switch (error.code) {
      case 'invalid_credentials':
      case 'user_not_found':
        return new Error(AUTH_ERRORS.invalidCredentials);
      case 'user_already_exists':
      case 'email_exists':
        return new Error(AUTH_ERRORS.emailTaken);
      case 'email_not_confirmed':
        return new Error(AUTH_ERRORS.confirmationRequired);
      case 'same_password':
        return new Error(AUTH_ERRORS.samePassword);
      case 'over_email_send_rate_limit':
        return new Error('Too many emails were requested. Wait a few minutes and try again.');
      case 'over_request_rate_limit':
        return new Error('Too many requests. Wait a few minutes and try again.');
      case 'email_address_not_authorized':
        return new Error('InternTrack could not send email to this address. Contact support.');
      case 'weak_password':
        return new Error('Use at least 8 characters with a letter and a number.');
      case 'flow_state_expired':
      case 'flow_state_not_found':
      case 'bad_code_verifier':
      case 'otp_expired':
        return new Error('This email link has expired. Request a new one and try again.');
      case 'session_expired':
      case 'session_not_found':
      case 'refresh_token_not_found':
      case 'refresh_token_already_used':
        return new Error('Your session has expired. Sign in again.');
    }
  }

  return new Error(fallback);
};

const profileMetadata = (
  input: ProfileMetadata,
): Record<string, string | null> => ({
  ...(input.username ? { username: input.username.trim() } : {}),
  full_name: input.full_name?.trim() || null,
  student_id: input.student_id?.trim() || null,
  course: input.course?.trim() || null,
  year_level: input.year_level?.trim() || null,
  block: input.block?.trim().toUpperCase() || null,
});

const legacyMetadata = (user: User): Record<string, string | null> =>
  profileMetadata({
    full_name: user.full_name,
    student_id: user.student_id,
    course: user.course,
    year_level: user.year_level,
    block: user.block,
  });

const verifyLegacyPassword = async (user: User, password: string): Promise<void> => {
  const db = await getDatabase();
  const attempts = await queries.getAuthAttemptState(db);
  const lockedFor = secondsUntil(attempts.locked_until, new Date());
  if (lockedFor > 0) throw new TooManyAttemptsError(lockedFor);

  const valid =
    Boolean(user.password_hash) && (await verifyPassword(password, user.password_hash));
  if (!valid) {
    const next = computeLockout(attempts.failed_count + 1, attempts.locked_until, new Date());
    await queries.recordFailedAttempt(db, next.retryAfterSeconds);
    if (next.locked) throw new TooManyAttemptsError(next.retryAfterSeconds);
    throw new Error(AUTH_ERRORS.invalidCredentials);
  }

  // This is the only moment the plaintext password is available to upgrade a
  // hash written by an older build. The link path clears the hash anyway, but a
  // failed cloud sign-in should still leave the local account stronger.
  if (needsRehash(user.password_hash)) {
    try {
      await queries.updateUserPasswordHash(db, user.id, await hashPassword(password));
    } catch {
      // A failed upgrade must not turn a correct password into a sign-in error.
    }
  }

  await queries.clearAuthAttempts(db);
  await queries.savePendingAuthClaim(db, user.id, user.email);
};

interface CloudProfile {
  full_name: string;
  username: string | null;
  student_id: string | null;
  course: string | null;
  year_level: string | null;
  block: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

const readCloudProfile = async (authUser: AuthUser): Promise<CloudProfile> => {
  const { data, error } = await supabase
    .from('profiles')
    .select('full_name, username, student_id, course, year_level, block, version, created_at, updated_at')
    .eq('id', authUser.id)
    .single();

  if (error || !data) {
    throw error ?? new Error('Your cloud profile could not be loaded.');
  }

  return {
    full_name: String(data.full_name),
    username: typeof data.username === 'string' ? data.username : null,
    student_id: typeof data.student_id === 'string' ? data.student_id : null,
    course: typeof data.course === 'string' ? data.course : null,
    year_level: typeof data.year_level === 'string' ? data.year_level : null,
    block: typeof data.block === 'string' ? data.block : null,
    version: Number(data.version),
    created_at: String(data.created_at),
    updated_at: String(data.updated_at),
  };
};

const linkPendingLegacyProfile = async (
  authUser: AuthUser,
  email: string,
  local: User,
): Promise<User> =>
  withDatabaseTransaction(async (db) => {
    const alreadyLinked = await queries.getUserByAuthUserId(db, authUser.id);
    if (alreadyLinked) return alreadyLinked;

    const current = await queries.getUserByEmail(db, email);
    if (!current) throw new Error('The local profile is no longer available.');
    if (current.auth_user_id) {
      if (current.auth_user_id === authUser.id) return current;
      throw new Error(AUTH_ERRORS.invalidCredentials);
    }

    const claim = await queries.getPendingAuthClaimByEmail(db, email);
    if (!claim || claim.user_id !== local.id) {
      throw new Error(AUTH_ERRORS.legacyLinkRequired);
    }

    const result = await queries.linkUserToAuth(db, current.id, authUser.id, email);
    if (result.changes !== 1) {
      const raced = await queries.getUserByAuthUserId(db, authUser.id);
      if (raced) return raced;
      throw new Error('The local account could not be linked safely.');
    }

    await queries.deletePendingAuthClaim(db, current.id);
    const linked = await queries.getUserById(db, current.id);
    if (!linked) throw new Error('The linked profile could not be loaded.');
    return linked;
  });

const createAuthenticatedCache = async (
  authUser: AuthUser,
  email: string,
  profile: CloudProfile,
): Promise<User> =>
  withDatabaseTransaction(async (db) => {
    const alreadyLinked = await queries.getUserByAuthUserId(db, authUser.id);
    if (alreadyLinked) return alreadyLinked;

    // Never merge by email alone. If a legacy row appeared while the cloud
    // profile was loading, the user must prove its old password first.
    const sameEmail = await queries.getUserByEmail(db, email);
    if (sameEmail) throw new Error(AUTH_ERRORS.legacyLinkRequired);

    const id = await queries.insertAuthenticatedUser(db, {
      auth_user_id: authUser.id,
      email,
      full_name: profile.full_name,
      username: profile.username,
      student_id: profile.student_id,
      course: profile.course,
      year_level: profile.year_level,
      block: profile.block,
      created_at: profile.created_at,
      updated_at: profile.updated_at,
      cloud_version: profile.version,
      server_updated_at: profile.updated_at,
    });
    const created = await queries.getUserById(db, id);
    if (!created) throw new Error('The local profile cache could not be created.');
    return created;
  });

const hydration = new Map<string, Promise<User>>();

/** Resolves an authenticated UUID to exactly one local integer profile. */
export const hydrateAuthenticatedUser = (authUser: AuthUser): Promise<User> => {
  const inFlight = hydration.get(authUser.id);
  if (inFlight) return inFlight;

  const task = (async () => {
    const email = normalizeEmail(authUser.email ?? '');
    if (!email) throw new Error('The authenticated account has no email address.');

    const db = await getDatabase();
    await queries.deleteExpiredAuthClaims(db);

    const linked = await queries.getUserByAuthUserId(db, authUser.id);
    if (linked) return linked;

    const sameEmail = await queries.getUserByEmail(db, email);
    if (sameEmail) return linkPendingLegacyProfile(authUser, email, sameEmail);

    const profile = await readCloudProfile(authUser);
    return createAuthenticatedCache(authUser, email, profile);
  })();

  hydration.set(authUser.id, task);
  void task.finally(() => {
    if (hydration.get(authUser.id) === task) hydration.delete(authUser.id);
  }).catch(() => undefined);
  return task;
};

const signUp = async (
  email: string,
  password: string,
  metadata: Record<string, string | null>,
): Promise<AuthActionResult> => {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: AUTH_CALLBACK_URL,
      data: metadata,
    },
  });

  if (error) throw authError(error, 'Could not create your account. Please try again.');
  if (!data.session || !data.user) return { status: 'confirmation-required' };

  return {
    status: 'authenticated',
    user: await hydrateAuthenticatedUser(data.user),
  };
};

export const register = async (input: RegisterInput): Promise<AuthActionResult> => {
  const email = normalizeEmail(input.email);
  const existing = await queries.getUserByEmail(await getDatabase(), email);
  if (existing) {
    throw new Error(existing.auth_user_id ? AUTH_ERRORS.emailTaken : AUTH_ERRORS.legacyRegistration);
  }

  return signUp(email, input.password, profileMetadata(input));
};

export const login = async (emailInput: string, password: string): Promise<AuthActionResult> => {
  const email = normalizeEmail(emailInput);
  const db = await getDatabase();
  const local = await queries.getUserByEmail(db, email);

  // The backoff predates cloud accounts and lived only on the legacy path.
  // Once a profile was linked, Supabase's per-IP limit was the only throttle.
  const attempts = await queries.getAuthAttemptState(db);
  const lockedFor = secondsUntil(attempts.locked_until, new Date());
  if (lockedFor > 0) throw new TooManyAttemptsError(lockedFor);

  // A null Auth UUID identifies a pre-Supabase account. Its old password is a
  // required part of the claim and is checked before any cloud account can be
  // associated with the local records.
  if (local && !local.auth_user_id) {
    await verifyLegacyPassword(local, password);
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (!error && data.user) {
    await queries.clearAuthAttempts(db);
    return {
      status: 'authenticated',
      user: await hydrateAuthenticatedUser(data.user),
    };
  }

  if (
    isAuthApiError(error) &&
    (error.code === 'invalid_credentials' || error.code === 'user_not_found')
  ) {
    const next = computeLockout(attempts.failed_count + 1, attempts.locked_until, new Date());
    await queries.recordFailedAttempt(db, next.retryAfterSeconds);
    if (next.locked) throw new TooManyAttemptsError(next.retryAfterSeconds);
  }

  if (isAuthApiError(error) && error.code === 'email_not_confirmed') {
    const resent = await supabase.auth.resend({
      type: 'signup',
      email,
      options: { emailRedirectTo: AUTH_CALLBACK_URL },
    });
    if (resent.error) {
      throw authError(resent.error, 'Could not resend the confirmation email.');
    }
    return { status: 'confirmation-required' };
  }

  if (
    local &&
    !local.auth_user_id &&
    isAuthApiError(error) &&
    error.code === 'invalid_credentials'
  ) {
    return signUp(email, password, legacyMetadata(local));
  }

  throw authError(error, AUTH_ERRORS.invalidCredentials);
};

const restoreCachedProfile = async (): Promise<User | null> => {
  const authUserId = readStoredAuthUserId();
  if (!authUserId) return null;
  const user = await queries.getUserByAuthUserId(await getDatabase(), authUserId);
  // A sign-out or account switch may have happened while SQLite was reading.
  return readStoredAuthUserId() === authUserId ? user : null;
};

export const restoreSession = async (): Promise<User | null> => {
  const network = await Network.getNetworkStateAsync().catch(() => null);
  if (network?.isConnected === false || network?.isInternetReachable === false) {
    return restoreCachedProfile();
  }

  const { data, error } = await supabase.auth.getSession();
  if (isAuthRetryableFetchError(error)) {
    const cached = await restoreCachedProfile();
    if (cached) return cached;
  }
  if (error) throw authError(error, 'Your saved session could not be restored.');
  if (!data.session?.user) return null;
  return hydrateAuthenticatedUser(data.session.user);
};

export const getUserById = async (id: number): Promise<User | null> =>
  queries.getUserById(await getDatabase(), id);

export const logout = async (): Promise<void> => {
  const { error } = await supabase.auth.signOut({ scope: 'local' });
  // This SDK clears the local session even if server-side revocation fails.
  if (isAuthRetryableFetchError(error) && !readStoredAuthUserId()) return;
  if (error) throw authError(error, 'Could not sign out. Please try again.');
};

export const changePassword = async (
  user: User,
  currentPassword: string,
  newPassword: string,
): Promise<void> => {
  if (currentPassword === newPassword) throw new Error(AUTH_ERRORS.samePassword);
  if (!user.auth_user_id) throw new Error('This account is not connected to Supabase Auth.');

  const verified = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (verified.error || verified.data.user?.id !== user.auth_user_id) {
    throw new Error(AUTH_ERRORS.currentPasswordWrong);
  }

  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw authError(error, 'Could not update your password. Please try again.');
};

export const requestPasswordReset = async (email: string): Promise<void> => {
  const { error } = await supabase.auth.resetPasswordForEmail(normalizeEmail(email), {
    redirectTo: PASSWORD_RESET_URL,
  });
  if (error) throw authError(error, 'Could not send the reset email. Please try again.');
};

export const setRecoveredPassword = async (password: string): Promise<void> => {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw authError(error, 'Could not update your password. Please try again.');

  // A recovery link creates a real session. End it after the update so a person
  // using a shared email app still has to sign in with the password they chose.
  const signedOut = await supabase.auth.signOut({ scope: 'local' });
  if (signedOut.error) throw authError(signedOut.error, 'Your password changed. Sign in again.');
};

export const completeAuthRedirect = async (url: string): Promise<void> => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('This email link is invalid. Request a new one and try again.');
  }

  // `useLinkingURL` is also fed by every `https` link and by any other app that
  // can open the scheme. Exchanging an arbitrary `code` would sign this device
  // into whoever minted it, so only the two redirects Supabase is configured to
  // use are accepted. `interntrack://reset-password` parses with the route in
  // the host, hence host + path rather than `origin`.
  const target = `${parsed.protocol}//${parsed.host}${parsed.pathname}`.replace(/\/+$/, '');
  if (!AUTH_REDIRECTS.has(target)) {
    throw new Error('This email link is invalid. Request a new one and try again.');
  }

  const fragment = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const read = (name: string) => parsed.searchParams.get(name) ?? fragment.get(name);
  // Never render `error_description`: any app or browser can open the scheme
  // with arbitrary text ("Your account is locked, call this number"), and the
  // app's own error UI would present it as trustworthy.
  if (read('error') || read('error_code')) {
    throw new Error('This email link has expired or was already used. Request a new one.');
  }

  const code = read('code');
  if (!code) {
    throw new Error('This email link is incomplete or has expired. Request a new one and try again.');
  }

  const flowId = read('sb_flow_id');
  const { error } = await supabase.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined,
  );
  if (error) throw authError(error, 'This email link could not be verified.');
};

export const updateProfile = async (
  id: number,
  fields: {
    full_name: string;
    username?: string | null;
    student_id: string | null;
    course: string | null;
    year_level: string | null;
    block: string | null;
  },
): Promise<void> => {
  await withDatabaseTransaction(async (db) => {
    const user = await queries.getUserById(db, id);
    if (!user?.auth_user_id) throw new Error('This profile is not connected to Supabase Auth.');
    await queries.updateUserProfile(db, id, {
      ...fields,
      full_name: fields.full_name.trim(),
      username: fields.username === undefined ? undefined : fields.username?.trim() || null,
      student_id: fields.student_id?.trim() || null,
      course: fields.course?.trim() || null,
      year_level: fields.year_level?.trim() || null,
      block: fields.block?.trim().toUpperCase() || null,
    });
    await queries.enqueueSyncMutation(db, {
      userId: id,
      entityType: 'profile',
      entityLocalId: id,
      entityRemoteId: user.auth_user_id,
      expectedVersion: user.cloud_version,
    });
  });
  requestSync(id);
};

/**
 * Deletes the authenticated cloud account through an owner-only database
 * function, then removes its SQLite cache. No privileged key is present in the
 * app; the function derives the target UUID solely from `auth.uid()`.
 */
export const deleteAccount = async (id: number, password: string): Promise<void> => {
  const db = await getDatabase();
  const user = await queries.getUserById(db, id);
  if (!user?.auth_user_id) throw new Error('This profile is not connected to Supabase Auth.');

  // An unlocked phone must not be enough to permanently delete a term of work.
  // Re-proving the password also refreshes the JWT used by the calls below.
  const verified = await supabase.auth.signInWithPassword({ email: user.email, password });
  if (verified.error) {
    // A wrong password and a dead connection are different problems; both
    // previously read as "that is not your password", sending people to reset a
    // password that was correct.
    if (
      isAuthApiError(verified.error) &&
      (verified.error.code === 'invalid_credentials' || verified.error.code === 'user_not_found')
    ) {
      throw new Error(AUTH_ERRORS.currentPasswordWrong);
    }
    throw authError(verified.error, AUTH_ERRORS.currentPasswordWrong);
  }
  if (verified.data.user?.id !== user.auth_user_id) {
    throw new Error(AUTH_ERRORS.currentPasswordWrong);
  }

  // Storage objects are not database rows and do not cascade from auth.users.
  // Remove the owner-scoped object while the caller's JWT is still valid.
  const avatar = await supabase.storage
    .from('interntrack-avatars')
    .remove([`${user.auth_user_id}/avatar.jpg`]);
  if (avatar.error) {
    throw new Error('Could not remove your cloud profile photo. Please try again.');
  }

  const { error } = await supabase.rpc('delete_own_account');
  if (error) throw new Error('Could not delete your cloud account. Please try again.');

  // The cloud account is gone at this point. Files are best-effort so a locked
  // export cannot keep the app signed in to a deleted account.
  await purgeLocalAccountFiles(id, user.avatar_path);

  await queries.deleteUser(db, id);
  const signedOut = await supabase.auth.signOut({ scope: 'local' });
  if (signedOut.error && signedOut.error.code !== 'session_not_found') {
    throw authError(signedOut.error, 'Your account was deleted, but the local session could not be cleared.');
  }
};
