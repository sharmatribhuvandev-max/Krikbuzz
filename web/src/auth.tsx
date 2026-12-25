import { createContext, useContext, useState, type ReactNode } from 'react';
import { endpoints, session } from './api';
import type { User } from './types';

interface AuthValue {
  user: User | null;
  login(email: string, password: string): Promise<void>;
  signup(name: string, email: string, password: string): Promise<void>;
  logout(): void;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(() => (session.token() ? session.user() : null));

  const value: AuthValue = {
    user,
    async login(email, password) {
      const res = await endpoints.login({ email, password });
      session.save(res.token, res.user);
      setUser(res.user);
    },
    async signup(name, email, password) {
      const res = await endpoints.signup({ name, email, password });
      session.save(res.token, res.user);
      setUser(res.user);
    },
    logout() {
      session.clear();
      setUser(null);
    },
  };
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth outside AuthProvider');
  return ctx;
}
