import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { request } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [sessionError, setSessionError] = useState('');

  const verifySession = useCallback(async () => {
    const token = localStorage.getItem('queuewise-session');
    if (!token) {
      setSession(null);
      setSessionError('');
      setCheckingSession(false);
      return;
    }
    setCheckingSession(true);
    setSessionError('');
    try {
      const { user } = await request('/auth/me');
      setSession({ token, user });
    } catch (error) {
      if (error.status === 401) {
        localStorage.removeItem('queuewise-session');
        setSession(null);
      } else {
        setSessionError(error.message);
      }
    } finally {
      setCheckingSession(false);
    }
  }, []);

  useEffect(() => {
    verifySession();
  }, [verifySession]);

  useEffect(() => {
    function handleUnauthorized() {
      setSession(null);
      setCheckingSession(false);
      setSessionError('Your session expired. Please sign in again.');
    }
    window.addEventListener('queuewise:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('queuewise:unauthorized', handleUnauthorized);
  }, []);

  const signIn = useCallback((nextSession) => {
    localStorage.setItem('queuewise-session', nextSession.token);
    setSession(nextSession);
    setSessionError('');
  }, []);

  const signOut = useCallback(async () => {
    let logoutError = '';
    if (localStorage.getItem('queuewise-session')) {
      try {
        await request('/auth/logout', { method: 'POST' });
      } catch (error) {
        logoutError = `Signed out locally, but the server could not revoke this session: ${error.message}`;
      }
    }
    localStorage.removeItem('queuewise-session');
    setSession(null);
    setSessionError(logoutError);
  }, []);

  const value = useMemo(() => ({
    session,
    checkingSession,
    sessionError,
    verifySession,
    signIn,
    signOut,
  }), [session, checkingSession, sessionError, verifySession, signIn, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used within AuthProvider');
  return value;
}
