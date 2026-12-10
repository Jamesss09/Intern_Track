import { AuthApiError, AuthRetryableFetchError, type User as AuthUser } from '@supabase/supabase-js';
import * as Network from 'expo-network';
import type { User } from '@/types';
import { getDatabase, withDatabaseTransaction } from '@/database/database';
import * as queries from '@/database/queries';
import { readStoredAuthUserId, supabase } from '@/lib/supabase';
import { hashPassword, needsRehash, verifyPassword } from '@/utils/passwordHasher';
import { purgeLocalAccountFiles } from '@/services/localDataService';
import {
  AUTH_ERRORS,
  completeAuthRedirect,
  deleteAccount,
  hydrateAuthenticatedUser,
  login,
  logout,
  register,
  restoreSession,
} from './authService';

jest.mock('@/database/database', () => ({
  getDatabase: jest.fn(),
  withDatabaseTransaction: jest.fn(),
}));
jest.mock('@/database/queries', () => ({
  clearAuthAttempts: jest.fn(),
  deleteExpiredAuthClaims: jest.fn(),
  deleteUser: jest.fn(),
  deletePendingAuthClaim: jest.fn(),
  getAuthAttemptState: jest.fn(),
  getPendingAuthClaimByEmail: jest.fn(),
  getUserByAuthUserId: jest.fn(),
  getUserByEmail: jest.fn(),
  getUserById: jest.fn(),
  insertAuthenticatedUser: jest.fn(),
  linkUserToAuth: jest.fn(),
  recordFailedAttempt: jest.fn(),
  savePendingAuthClaim: jest.fn(),
  updateUserPasswordHash: jest.fn(),
}));
jest.mock('@/lib/supabase', () => ({
  readStoredAuthUserId: jest.fn(),
  supabase: {
    auth: {
      exchangeCodeForSession: jest.fn(),
      getSession: jest.fn(),
      resend: jest.fn(),
      signInWithPassword: jest.fn(),
      signOut: jest.fn(),
      signUp: jest.fn(),
    },
    from: jest.fn(),
    rpc: jest.fn(),
    storage: {
      from: jest.fn(),
    },
  },
}));
jest.mock('expo-network', () => ({ getNetworkStateAsync: jest.fn() }));
jest.mock('@/services/localDataService', () => ({ purgeLocalAccountFiles: jest.fn() }));
jest.mock('@/utils/passwordHasher', () => ({
  hashPassword: jest.fn(),
  needsRehash: jest.fn(),
  verifyPassword: jest.fn(),
}));

const db = { name: 'auth-test-db' };

const user = (overrides: Partial<User> = {}): User => ({
  id: 1,
  full_name: 'Legacy Student',
  email: 'student@example.com',
  password_hash: 'legacy-hash',
  student_id: '2026-0001',
  course: 'BSIT',
  year_level: '4th Year',
  block: '4A',
  avatar_path: null,
  created_at: '2026-01-01 00:00:00',
  updated_at: null,
  auth_user_id: null,
  cloud_version: 0,
  server_updated_at: null,
  local_updated_at: '2026-11-30T00:00:00.000Z',
  sync_status: 'local',
  sync_error: null,
  ...overrides,
});

const authUser = (overrides: Partial<AuthUser> = {}): AuthUser =>
  ({
    id: '11111111-1111-4111-8111-111111111111',
    email: 'student@example.com',
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-11-30T00:00:00.000Z',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: {},
    ...overrides,
  }) as AuthUser;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: true });
  jest.mocked(readStoredAuthUserId).mockReset().mockReturnValue(null);
  jest.mocked(getDatabase).mockResolvedValue(db as never);
  jest.mocked(withDatabaseTransaction).mockImplementation(async (task) =>
    task(db as never));
  jest.mocked(queries.deleteExpiredAuthClaims).mockResolvedValue({} as never);
  jest.mocked(queries.getAuthAttemptState).mockResolvedValue({
    failed_count: 0,
    last_failure_at: null,
    locked_until: null,
  });
  jest.mocked(queries.clearAuthAttempts).mockResolvedValue({} as never);
  jest.mocked(queries.savePendingAuthClaim).mockResolvedValue({} as never);
});

describe('Supabase registration', () => {
  it('uses PKCE email confirmation without creating a local password row', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(null);
    jest.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: authUser(), session: null },
      error: null,
    } as never);

    await expect(
      register({
        full_name: '  New Student  ',
        email: ' Student@Example.com ',
        password: 'Password1',
        block: '4a',
      }),
    ).resolves.toEqual({ status: 'confirmation-required' });

    expect(supabase.auth.signUp).toHaveBeenCalledWith({
      email: 'student@example.com',
      password: 'Password1',
      options: {
        emailRedirectTo: 'interntrack://auth/callback',
        data: {
          full_name: 'New Student',
          student_id: null,
          course: null,
          year_level: null,
          block: '4A',
        },
      },
    });
    expect(queries.insertAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('directs an existing legacy email through the secure sign-in claim', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(user());

    await expect(
      register({
        full_name: 'Legacy Student',
        email: 'student@example.com',
        password: 'Password1',
      }),
    ).rejects.toThrow(AUTH_ERRORS.legacyRegistration);
    expect(supabase.auth.signUp).not.toHaveBeenCalled();
  });

  it('registers with a username and leaves the official name and school details unset', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(null);
    jest.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: authUser(), session: null },
      error: null,
    } as never);

    await expect(register({
      username: '  TestHandle  ', email: 'student@example.com', password: 'Password1',
    })).resolves.toEqual({ status: 'confirmation-required' });
    expect(supabase.auth.signUp).toHaveBeenCalledWith(expect.objectContaining({
      options: {
        emailRedirectTo: 'interntrack://auth/callback',
        data: { username: 'TestHandle', full_name: null, student_id: null, course: null, year_level: null, block: null },
      },
    }));
  });

  it('does not call a server failure an offline device', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(null);
    jest.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthRetryableFetchError('Internal Server Error', 500),
    } as never);

    await expect(register({
      username: 'TestHandle', email: 'student@example.com', password: 'Password1',
    })).rejects.toThrow(AUTH_ERRORS.serverUnavailable);
  });

  it('still reports a request that never reached the server as offline', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(null);
    jest.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthRetryableFetchError('Network request failed', 0),
    } as never);

    await expect(register({
      username: 'TestHandle', email: 'student@example.com', password: 'Password1',
    })).rejects.toThrow(AUTH_ERRORS.offlineAuth);
  });

  it('explains that a cloud email already has an account', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(null);
    jest.mocked(supabase.auth.signUp).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError('User already exists', 422, 'user_already_exists'),
    } as never);

    await expect(register({
      username: 'TestHandle', email: 'student@example.com', password: 'Password1',
    })).rejects.toThrow(AUTH_ERRORS.emailTaken);
  });
});

describe('legacy account linking', () => {
  it('requires the old local password before contacting Supabase', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(user());
    jest.mocked(verifyPassword).mockResolvedValue(false);

    await expect(login('student@example.com', 'wrong')).rejects.toThrow(
      AUTH_ERRORS.invalidCredentials,
    );

    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();
    expect(queries.savePendingAuthClaim).not.toHaveBeenCalled();
  });

  it('upgrades an old password hash after a successful legacy sign-in', async () => {
    const legacy = user();
    jest.mocked(queries.getUserByEmail).mockResolvedValue(legacy);
    jest.mocked(verifyPassword).mockResolvedValue(true);
    jest.mocked(needsRehash).mockReturnValue(true);
    jest.mocked(hashPassword).mockResolvedValue('pbkdf2-sha256$100000$new$hash');
    jest.mocked(queries.updateUserPasswordHash).mockResolvedValue({} as never);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(null);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: authUser(), session: { user: authUser() } },
      error: null,
    } as never);
    jest.mocked(queries.getPendingAuthClaimByEmail).mockResolvedValue({
      user_id: legacy.id,
      email: legacy.email,
      created_at: '2026-11-30T00:00:00.000Z',
      expires_at: '2026-12-01T00:00:00.000Z',
    });
    jest.mocked(queries.linkUserToAuth).mockResolvedValue({ changes: 1, lastInsertRowId: 0 });
    jest.mocked(queries.getUserById).mockResolvedValue(user({ auth_user_id: authUser().id }));

    await expect(login(legacy.email, 'Password1')).resolves.toMatchObject({ status: 'authenticated' });

    expect(queries.updateUserPasswordHash).toHaveBeenCalledWith(
      db,
      legacy.id,
      'pbkdf2-sha256$100000$new$hash',
    );
  });

  it('links exactly once after local and Supabase proofs both succeed', async () => {
    const legacy = user();
    const linked = user({
      auth_user_id: authUser().id,
      password_hash: '',
    });
    jest.mocked(queries.getUserByEmail).mockResolvedValue(legacy);
    jest.mocked(verifyPassword).mockResolvedValue(true);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: authUser(), session: { user: authUser() } },
      error: null,
    } as never);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(null);
    jest.mocked(queries.getPendingAuthClaimByEmail).mockResolvedValue({
      user_id: legacy.id,
      email: legacy.email,
      created_at: '2026-11-30T00:00:00.000Z',
      expires_at: '2026-12-01T00:00:00.000Z',
    });
    jest.mocked(queries.linkUserToAuth).mockResolvedValue({
      changes: 1,
      lastInsertRowId: 0,
    });
    jest.mocked(queries.getUserById).mockResolvedValue(linked);

    await expect(login(legacy.email, 'Password1')).resolves.toEqual({
      status: 'authenticated',
      user: linked,
    });

    expect(queries.savePendingAuthClaim).toHaveBeenCalledWith(db, legacy.id, legacy.email);
    expect(queries.linkUserToAuth).toHaveBeenCalledWith(
      db,
      legacy.id,
      authUser().id,
      legacy.email,
    );
    expect(queries.deletePendingAuthClaim).toHaveBeenCalledWith(db, legacy.id);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('never claims a same-email local profile without a live password proof', async () => {
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(null);
    jest.mocked(queries.getUserByEmail).mockResolvedValue(user());
    jest.mocked(queries.getPendingAuthClaimByEmail).mockResolvedValue(null);

    await expect(
      hydrateAuthenticatedUser(
        authUser({ id: '22222222-2222-4222-8222-222222222222' }),
      ),
    ).rejects.toThrow(AUTH_ERRORS.legacyLinkRequired);
    expect(queries.linkUserToAuth).not.toHaveBeenCalled();
  });
});

describe('cloud sign-in lockout', () => {
  const linked = user({ auth_user_id: authUser().id, password_hash: '' });

  it('counts a failed cloud password toward the same local backoff', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(linked);
    jest.mocked(queries.getAuthAttemptState).mockResolvedValue({
      failed_count: 4,
      last_failure_at: null,
      locked_until: null,
    });
    jest.mocked(queries.recordFailedAttempt).mockResolvedValue({} as never);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError('Invalid credentials', 400, 'invalid_credentials'),
    } as never);

    await expect(login(linked.email, 'wrong')).rejects.toThrow(/too many attempts/i);
    expect(queries.recordFailedAttempt).toHaveBeenCalledWith(db, 30);
  });

  it('refuses before contacting Supabase while a lockout is active', async () => {
    jest.mocked(queries.getUserByEmail).mockResolvedValue(linked);
    jest.mocked(queries.getAuthAttemptState).mockResolvedValue({
      failed_count: 5,
      last_failure_at: null,
      locked_until: new Date(Date.now() + 60_000).toISOString(),
    });

    await expect(login(linked.email, 'wrong')).rejects.toThrow(/too many attempts/i);
    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();
  });
});

describe('session and deep-link handling', () => {
  it('restores an already-linked SQLite profile without a cloud profile request', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: { user: authUser() } },
      error: null,
    } as never);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(linked);

    await expect(restoreSession()).resolves.toEqual(linked);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('reopens only the profile linked to the saved session while offline', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isInternetReachable: false });
    jest.mocked(readStoredAuthUserId).mockReturnValue(authUser().id);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(linked);

    await expect(restoreSession()).resolves.toEqual(linked);
    expect(queries.getUserByAuthUserId).toHaveBeenCalledWith(db, authUser().id);
    expect(supabase.auth.getSession).not.toHaveBeenCalled();
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('does not reopen local records after sign-out or while removing a session', async () => {
    jest.mocked(Network.getNetworkStateAsync).mockResolvedValue({ isConnected: false });

    await expect(restoreSession()).resolves.toBeNull();
    expect(queries.getUserByAuthUserId).not.toHaveBeenCalled();

    jest.mocked(readStoredAuthUserId).mockReturnValueOnce(authUser().id);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(user({ auth_user_id: authUser().id }));
    await expect(restoreSession()).resolves.toBeNull();
  });

  it('keeps local access when refresh fails on an unreachable connection', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(readStoredAuthUserId).mockReturnValue(authUser().id);
    jest.mocked(queries.getUserByAuthUserId).mockResolvedValue(linked);
    jest.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: new AuthRetryableFetchError('Network request failed', 0),
    });

    await expect(restoreSession()).resolves.toEqual(linked);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('requires sign-in again if the server rejects the saved session', async () => {
    jest.mocked(readStoredAuthUserId).mockReturnValue(authUser().id);
    jest.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: new AuthApiError('Session not found', 403, 'session_not_found'),
    });

    await expect(restoreSession()).rejects.toThrow('Sign in again');
    expect(queries.getUserByAuthUserId).not.toHaveBeenCalled();
  });

  it('treats offline sign-out as complete only if the local session was cleared', async () => {
    const error = new AuthRetryableFetchError('Network request failed', 0);
    jest.mocked(supabase.auth.signOut).mockResolvedValue({ error });

    await expect(logout()).resolves.toBeUndefined();
    jest.mocked(readStoredAuthUserId).mockReturnValue(authUser().id);
    await expect(logout()).rejects.toThrow(AUTH_ERRORS.offlineAuth);
  });

  it('refuses to delete without re-proving the password', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(queries.getUserById).mockResolvedValue(linked);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError('Invalid credentials', 400, 'invalid_credentials'),
    } as never);

    await expect(deleteAccount(1, 'wrong')).rejects.toThrow(AUTH_ERRORS.currentPasswordWrong);
    expect(supabase.storage.from).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(queries.deleteUser).not.toHaveBeenCalled();
  });

  it('deletes only through the argument-free owner RPC before clearing SQLite', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(queries.getUserById).mockResolvedValue(linked);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: authUser(), session: null },
      error: null,
    } as never);
    const remove = jest.fn().mockResolvedValue({ data: [], error: null });
    jest.mocked(supabase.storage.from).mockReturnValue({ remove } as never);
    jest.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as never);
    jest.mocked(queries.deleteUser).mockResolvedValue({} as never);
    jest.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });

    await deleteAccount(1, 'Password1');

    expect(supabase.storage.from).toHaveBeenCalledWith('interntrack-avatars');
    expect(remove).toHaveBeenCalledWith([`${linked.auth_user_id}/avatar.jpg`]);
    expect(supabase.rpc).toHaveBeenCalledWith('delete_own_account');
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(purgeLocalAccountFiles).toHaveBeenCalledWith(1, linked.avatar_path);
    expect(queries.deleteUser).toHaveBeenCalledWith(db, 1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
  });

  it('keeps the account when its private avatar cannot be removed safely', async () => {
    const linked = user({ auth_user_id: authUser().id, password_hash: '' });
    jest.mocked(queries.getUserById).mockResolvedValue(linked);
    jest.mocked(supabase.auth.signInWithPassword).mockResolvedValue({
      data: { user: authUser(), session: null },
      error: null,
    } as never);
    jest.mocked(supabase.storage.from).mockReturnValue({
      remove: jest.fn().mockResolvedValue({
        data: null,
        error: new Error('storage unavailable'),
      }),
    } as never);

    await expect(deleteAccount(1, 'Password1')).rejects.toThrow(
      'Could not remove your cloud profile photo',
    );
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(queries.deleteUser).not.toHaveBeenCalled();
  });

  it('does not render a raw error_description from a deep link', async () => {
    await expect(
      completeAuthRedirect(
        'interntrack://auth/callback?error=access_denied&error_description=Your%20account%20is%20locked.%20Call%20555-0100.',
      ),
    ).rejects.toThrow(/expired or was already used/i);

    await expect(
      completeAuthRedirect(
        'interntrack://auth/callback?error=access_denied&error_description=Your%20account%20is%20locked.%20Call%20555-0100.',
      ),
    ).rejects.not.toThrow(/Call 555/);
  });

  it('ignores a code delivered by a link that is not one of our redirects', async () => {
    await expect(
      completeAuthRedirect('https://attacker.example/auth/callback?code=attacker-code'),
    ).rejects.toThrow(/invalid/i);
    await expect(
      completeAuthRedirect('interntrack://somewhere-else?code=attacker-code'),
    ).rejects.toThrow(/invalid/i);

    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('exchanges the callback code with its matching PKCE flow', async () => {
    jest.mocked(supabase.auth.exchangeCodeForSession).mockResolvedValue({
      data: { session: null, user: null, redirectType: null },
      error: null,
    } as never);

    await completeAuthRedirect(
      'interntrack://auth/callback?code=auth-code&sb_flow_id=flow-123',
    );

    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith(
      'auth-code',
      { flowId: 'flow-123' },
    );
  });
});
