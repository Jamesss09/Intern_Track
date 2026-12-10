/**
 * App-wide state: the signed-in user, the active internship, and the derived
 * progress summary.
 *
 * `useReducer` rather than a state library, because the state is small and
 * almost every transition is "a service call finished, now put the result in
 * state". See vault note `Architecture` -> "Decision 3".
 *
 * Supabase owns the session and persists its refresh token through the app's
 * SQLite-backed storage. Domain data remains in SQLite and is loaded only after
 * the Auth UUID has been resolved to one local integer profile.
 */

import React, {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { AppState as NativeAppState } from 'react-native';
import * as Network from 'expo-network';
import type { Internship, InternshipSummary, User } from '@/types';
import * as authService from '@/services/authService';
import * as avatarService from '@/services/avatarService';
import * as internshipService from '@/services/internshipService';
import * as timeRecordService from '@/services/timeRecordService';
import * as syncService from '@/services/syncService';
import {
  registerBackgroundSync,
  unregisterBackgroundSync,
} from '@/services/backgroundSync';
import { supabase } from '@/lib/supabase';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AppState {
  status: AuthStatus;
  user: User | null;
  internship: Internship | null;
  summary: InternshipSummary | null;
  busy: boolean;
  error: string | null;
}

const initialState: AppState = {
  status: 'loading',
  user: null,
  internship: null,
  summary: null,
  busy: false,
  error: null,
};

type Action =
  | { type: 'ready' }
  | { type: 'busy'; busy: boolean }
  | { type: 'error'; error: string | null }
  | { type: 'signedIn'; user: User; internship: Internship | null }
  | { type: 'signedOut' }
  | { type: 'internship'; internship: Internship | null }
  | { type: 'summary'; summary: InternshipSummary | null }
  | { type: 'profile'; user: User };

export const appReducer = (state: AppState, action: Action): AppState => {
  switch (action.type) {
    case 'ready':
      return { ...state, status: 'unauthenticated', busy: false };

    case 'busy':
      return { ...state, busy: action.busy };

    case 'error':
      return { ...state, error: action.error, busy: false };

    case 'signedIn':
      return {
        ...state,
        status: 'authenticated',
        user: action.user,
        internship: action.internship,
        summary: null,
        error: null,
        busy: false,
      };

    case 'signedOut':
      return { ...initialState, status: 'unauthenticated' };

    case 'internship':
      return {
        ...state,
        internship: action.internship,
        summary: state.internship?.id === action.internship?.id &&
          state.internship?.required_hours === action.internship?.required_hours ? state.summary : null,
        // Saving or editing a placement ends here, so this is also the only
        // success action those operations dispatch. Without clearing it the
        // flag stays on and every other button (Sign Out included) is disabled.
        busy: false,
      };

    case 'summary':
      return { ...state, summary: action.summary };

    /**
     * Clears `busy`, which every caller relies on.
     *
     * `updateProfile` and the three avatar operations end here and nowhere
     * else — they have no `signedIn` or `error` dispatch on the success path,
     * so without this the flag latched on at `busy: true` and the Save button
     * showed a spinner forever after a successful save. No other action
     * represents "this operation finished".
     */
    case 'profile':
      return { ...state, user: action.user, busy: false };

    default:
      return state;
  }
};

export interface AppContextValue extends AppState {
  sync: syncService.SyncSnapshot;
  login: (email: string, password: string) => Promise<'confirmation-required' | 'signed-in'>;
  register: (
    input: authService.RegisterInput,
  ) => Promise<'confirmation-required' | 'signed-in'>;
  logout: () => Promise<void>;
  saveInternship: (input: internshipService.CreateInternshipInput) => Promise<void>;
  /** Edits the active placement in place, keeping its id and its time records. */
  updateInternship: (
    id: number,
    fields: Omit<internshipService.CreateInternshipInput, 'user_id'>,
  ) => Promise<void>;
  updateProfile: (fields: {
    full_name: string;
    username?: string | null;
    student_id: string | null;
    course: string | null;
    year_level: string | null;
    block: string | null;
  }) => Promise<void>;
  /**
   * The three ways a profile picture changes. → [[Avatar]]
   *
   * Each re-reads the user and dispatches `profile` rather than patching the
   * stored object, for the reason `updateInternship` does: the service and the
   * filesystem are the source of truth, and a locally-patched copy is one more
   * place for the picture and the row that names it to disagree.
   *
   * A cancelled pick resolves normally and changes nothing — the screen must not
   * treat "the student backed out" as an error, or as a request to remove what
   * they already had.
   */
  chooseAvatar: () => Promise<void>;
  captureAvatar: () => Promise<void>;
  removeAvatar: () => Promise<void>;
  deleteAccount: (password: string) => Promise<void>;
  syncNow: () => Promise<void>;
  refreshSummary: () => Promise<void>;
  clearError: () => void;
  retryStartup: () => void;
}

export const AppContext = createContext<AppContextValue | undefined>(undefined);

const message = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong. Please try again.';

export const AppProvider = ({ children }: { children: React.ReactNode }) => {
  const [state, dispatch] = useReducer(appReducer, initialState);
  const [startupAttempt, setStartupAttempt] = useState(0);
  const authRequest = useRef(0);
  const sync = useSyncExternalStore(
    syncService.subscribeSync,
    syncService.getSyncSnapshot,
    syncService.getSyncSnapshot,
  );

  // Open and migrate SQLite before restoring the Supabase session. Auth events
  // are deferred out of Supabase's callback so refresh handling is never held
  // behind database or profile work.
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;

    const loadAuthUser = (authUser: Parameters<typeof authService.hydrateAuthenticatedUser>[0]) => {
      const request = ++authRequest.current;
      setTimeout(() => {
        void authService
          .hydrateAuthenticatedUser(authUser)
          .then(async (user) => {
            const internship = await internshipService.getActiveInternship(user.id);
            if (active && request === authRequest.current) {
              dispatch({ type: 'signedIn', user, internship });
            }
          })
          .catch(async (error) => {
            if (!active || request !== authRequest.current) return;
            await authService.logout().catch(() => undefined);
            dispatch({ type: 'signedOut' });
            dispatch({ type: 'error', error: message(error) });
          });
      }, 0);
    };

    const bootstrap = async () => {
      try {
        const { getDatabase } = await import('@/database/database');
        await getDatabase();
      } catch (error) {
        if (active) dispatch({ type: 'error', error: message(error) });
        return;
      }

      const { data } = supabase.auth.onAuthStateChange((event, session) => {
        if (!active || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') return;

        if (event === 'SIGNED_OUT' || !session?.user) {
          authRequest.current += 1;
          dispatch({ type: 'signedOut' });
          return;
        }

        if (
          event === 'SIGNED_IN' ||
          event === 'PASSWORD_RECOVERY' ||
          event === 'USER_UPDATED'
        ) {
          loadAuthUser(session.user);
        }
      });
      unsubscribe = () => data.subscription.unsubscribe();

      const request = authRequest.current;
      try {
        const restored = await authService.restoreSession();
        if (!active || request !== authRequest.current) return;
        if (!restored) {
          dispatch({ type: 'ready' });
          return;
        }
        const internship = await internshipService.getActiveInternship(restored.id);
        if (active && request === authRequest.current) {
          dispatch({ type: 'signedIn', user: restored, internship });
        }
      } catch (error) {
        if (!active || request !== authRequest.current) return;
        dispatch({ type: 'ready' });
        dispatch({ type: 'error', error: message(error) });
      }
    };

    void bootstrap();
    return () => {
      active = false;
      authRequest.current += 1;
      unsubscribe?.();
    };
  }, [startupAttempt]);

  const { user, internship } = state;
  const stateUserId = user?.id;

  useEffect(() => {
    const userId = stateUserId ?? null;
    syncService.setActiveSyncUser(userId);
    if (!userId) return;

    void syncService.syncNow(userId);
    const networkSubscription = Network.addNetworkStateListener((network) => {
      if (network.isConnected !== false && network.isInternetReachable !== false) {
        // Reconnecting is an explicit chance to catch up, so retry even items
        // still inside their backoff window.
        void syncService.syncNow(userId, { force: true });
      } else {
        void syncService.markOffline(userId);
      }
    });
    const appStateSubscription = NativeAppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void syncService.syncNow(userId);
      } else if (syncService.getSyncSnapshot().pending > 0) {
        // The process may be suspended at any moment after this transition;
        // start the upload now instead of waiting for the next launch.
        void syncService.syncNow(userId, { force: true });
      }
    });

    /**
     * Foreground and network events alone are not a retry policy: a transient
     * failure on a stable connection would sit pending until the student
     * backgrounded the app. This is the bounded retry the upload path relies on.
     */
    const retryInterval = setInterval(() => {
      const current = syncService.getSyncSnapshot();
      if (!current.sessionExpired && (current.pending > 0 || current.status === 'error')) {
        void syncService.syncNow(userId);
      }
    }, 20_000);

    return () => {
      networkSubscription.remove();
      appStateSubscription.remove();
      clearInterval(retryInterval);
      syncService.setActiveSyncUser(null);
    };
  }, [stateUserId]);

  // Background wakes are only useful while a profile is signed in. Signing out
  // removes the registration so a stale task cannot keep waking the device.
  useEffect(() => {
    if (stateUserId) {
      void registerBackgroundSync();
    } else {
      void unregisterBackgroundSync();
    }
  }, [stateUserId]);

  useEffect(() => {
    if (!stateUserId || !sync.lastSyncedAt) return;
    let active = true;
    void Promise.all([
      authService.getUserById(stateUserId),
      internshipService.getActiveInternship(stateUserId),
    ]).then(([freshUser, freshInternship]) => {
      if (!active) return;
      if (freshUser) dispatch({ type: 'profile', user: freshUser });
      dispatch({ type: 'internship', internship: freshInternship });
    });
    return () => {
      active = false;
    };
  }, [sync.lastSyncedAt, stateUserId]);

  const refreshSummary = useCallback(async () => {
    if (!user || !internship) {
      dispatch({ type: 'summary', summary: null });
      return;
    }

    const summary = await timeRecordService.getSummary(internship.id, internship.required_hours);
    dispatch({ type: 'summary', summary });
  }, [user, internship]);

  const login = useCallback(async (
    email: string,
    password: string,
  ): Promise<'confirmation-required' | 'signed-in'> => {
    dispatch({ type: 'busy', busy: true });
    try {
      const result = await authService.login(email, password);
      if (result.status === 'confirmation-required') {
        dispatch({ type: 'ready' });
        return 'confirmation-required';
      }
      const internship = await internshipService.getActiveInternship(result.user.id);
      dispatch({ type: 'signedIn', user: result.user, internship });
      return 'signed-in';
    } catch (error) {
      dispatch({ type: 'error', error: message(error) });
      throw error;
    }
  }, []);

  const register = useCallback(async (
    input: authService.RegisterInput,
  ): Promise<'confirmation-required' | 'signed-in'> => {
    dispatch({ type: 'busy', busy: true });
    try {
      const result = await authService.register(input);
      if (result.status === 'confirmation-required') {
        dispatch({ type: 'ready' });
        return 'confirmation-required';
      }
      dispatch({ type: 'signedIn', user: result.user, internship: null });
      return 'signed-in';
    } catch (error) {
      dispatch({ type: 'error', error: message(error) });
      throw error;
    }
  }, []);

  const logout = useCallback(async () => {
    authRequest.current += 1;
    dispatch({ type: 'busy', busy: true });
    try {
      await authService.logout();
      dispatch({ type: 'signedOut' });
    } catch (error) {
      dispatch({ type: 'error', error: message(error) });
      throw error;
    }
  }, []);

  const saveInternship = useCallback(
    async (input: internshipService.CreateInternshipInput) => {
      dispatch({ type: 'busy', busy: true });
      try {
        await internshipService.createInternship(input);
        const internship = await internshipService.getActiveInternship(input.user_id);
        dispatch({ type: 'internship', internship });
      } catch (error) {
        dispatch({ type: 'error', error: message(error) });
        throw error;
      }
    },
    [],
  );

  /**
   * Edits the active placement in place.
   *
   * Deliberately **not** routed through `saveInternship`. Creating archives the
   * current placement and inserts a new row, so an "edit" made through it left
   * every time record attached to the archived row while the app only ever
   * reads the active one — a student who fixed a typo in the company name
   * opened Records to find every logged hour gone. Updating by id keeps the
   * row, and with it the `internship_id` on every record pointing at it.
   */
  const updateInternship = useCallback(
    async (id: number, fields: Omit<internshipService.CreateInternshipInput, 'user_id'>) => {
      const userId = state.user?.id;
      if (!userId) return;

      dispatch({ type: 'busy', busy: true });
      try {
        await internshipService.updateInternship(id, fields);
        // Re-read rather than patching the local copy: the service trims the
        // text and rounds the hours, so the screen should show what was stored.
        const internship = await internshipService.getActiveInternship(userId);
        dispatch({ type: 'internship', internship });
      } catch (error) {
        dispatch({ type: 'error', error: message(error) });
        throw error;
      }
    },
    [state.user],
  );

  const updateProfile = useCallback(
    async (fields: {
      full_name: string;
      username?: string | null;
      student_id: string | null;
      course: string | null;
      year_level: string | null;
      block: string | null;
    }) => {
      if (!state.user) return;
      dispatch({ type: 'busy', busy: true });
      try {
        await authService.updateProfile(state.user.id, fields);
        const user = await authService.getUserById(state.user.id);
        if (user) dispatch({ type: 'profile', user });
      } catch (error) {
        dispatch({ type: 'error', error: message(error) });
        throw error;
      }
    },
    [state.user],
  );

  /**
   * One body for all three picture operations.
   *
   * `busy` covers the pick, the resize, the file copy and the re-read, because a
   * crop of a 12-megapixel photo on a cheap Android is long enough that a student
   * will tap again if nothing acknowledges the first tap.
   */
  const withAvatar = useCallback(
    async (action: (userId: number, name: string | null) => Promise<unknown>) => {
      const current = state.user;
      if (!current) return;

      dispatch({ type: 'busy', busy: true });
      try {
        await action(current.id, current.avatar_path);
        // The picture is on disk now; the row naming it may not be. Re-reading is
        // what makes "the file is there but the name is not" visible as "no
        // picture" instead of as a blank circle.
        const user = await authService.getUserById(current.id);
        if (user) dispatch({ type: 'profile', user });
      } catch (error) {
        dispatch({ type: 'error', error: message(error) });
        throw error;
      }
    },
    [state.user],
  );

  const chooseAvatar = useCallback(() => withAvatar(avatarService.chooseAvatar), [withAvatar]);

  const captureAvatar = useCallback(() => withAvatar(avatarService.captureAvatar), [withAvatar]);

  const removeAvatar = useCallback(() => withAvatar(avatarService.removeAvatar), [withAvatar]);

  const deleteAccount = useCallback(async (password: string) => {
    if (!state.user) return;
    dispatch({ type: 'busy', busy: true });
    try {
      await authService.deleteAccount(state.user.id, password);
      dispatch({ type: 'signedOut' });
    } catch (error) {
      dispatch({ type: 'error', error: message(error) });
      throw error;
    }
  }, [state.user]);

  const clearError = useCallback(() => dispatch({ type: 'error', error: null }), []);
  const retryStartup = useCallback(() => {
    clearError();
    setStartupAttempt((attempt) => attempt + 1);
  }, [clearError]);

  const synchronize = useCallback(
    () => state.user
      ? syncService.syncNow(state.user.id, { force: true })
      : Promise.resolve(),
    [state.user],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      ...state,
      sync,
      login,
      register,
      logout,
      saveInternship,
      updateInternship,
      updateProfile,
      chooseAvatar,
      captureAvatar,
      removeAvatar,
      deleteAccount,
      syncNow: synchronize,
      refreshSummary,
      clearError,
      retryStartup,
    }),
    [
      state,
      sync,
      login,
      register,
      logout,
      saveInternship,
      updateInternship,
      updateProfile,
      chooseAvatar,
      captureAvatar,
      removeAvatar,
      deleteAccount,
      synchronize,
      refreshSummary,
      clearError,
      retryStartup,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};
