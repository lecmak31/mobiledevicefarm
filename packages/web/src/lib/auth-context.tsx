import { createContext, useContext, useState, useEffect } from 'react';
import type { ReactNode } from 'react';
import { auth, setToken } from './api.js';

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  /** Account forced to change its password — the API refuses everything except doing so. */
  mustChangePassword?: boolean;
}

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (login: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    restoreSession();
  }, []);

  async function restoreSession() {
    // 1. Try refresh token (httpOnly cookie) to get a new access token
    try {
      const res = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      if (res.ok) {
        const data = await res.json();
        setToken(data.accessToken);

        // 2. Fetch user profile with new token
        const meData = await auth.me();
        setUser(meData.user);
        setLoading(false);
        return;
      }
    } catch {}

    // No valid session
    setUser(null);
    setLoading(false);
  }

  const login = async (nameOrEmail: string, password: string) => {
    const data = await auth.login(nameOrEmail, password);
    setToken(data.accessToken);
    setUser(data.user);
  };

  const changePassword = async (currentPassword: string, newPassword: string) => {
    const data = await auth.changePassword(currentPassword, newPassword);
    // The server issues fresh tokens — the old one would still carry the lock flag.
    setToken(data.accessToken);
    setUser(data.user);
  };

  const logout = async () => {
    await auth.logout().catch(() => {});
    setToken(null);
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, changePassword }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be inside AuthProvider');
  return ctx;
}
