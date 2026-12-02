import React, { useState } from 'react';
import { getMultiFactorResolver, signInWithEmailAndPassword, TotpMultiFactorGenerator, type MultiFactorError, type MultiFactorResolver } from 'firebase/auth';
import { auth } from '../../firebase';
import { getFriendlyErrorMessage } from '../../utils/firebase-errors';
import { Loader2 } from 'lucide-react';

/**
 * Admin sign-in. This no longer grants access by itself — it only starts a
 * Firebase session. AdminAuthGuard checks that session's `admin` custom
 * claim before rendering anything, and Firestore/Functions independently
 * enforce the same claim server-side.
 */
const AdminLogin: React.FC<{ notice?: string | null }> = ({ notice }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // Set when this account has two-step verification and the password step passed.
  const [resolver, setResolver] = useState<MultiFactorResolver | null>(null);
  const [code, setCode] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      // AdminAuthGuard's onIdTokenChanged listener picks up the new session
      // and re-checks the admin claim; nothing else to do here.
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'auth/multi-factor-auth-required') {
        setResolver(getMultiFactorResolver(auth, err as MultiFactorError));
        setCode('');
      } else {
        setError(getFriendlyErrorMessage(err as Error, 'Invalid email or password.'));
      }
    } finally {
      setLoading(false);
    }
  };

  const handleCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolver) return;
    setError('');
    setLoading(true);
    try {
      const hint = resolver.hints.find((h) => h.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      if (!hint) throw new Error('This account has no authenticator app set up.');
      await resolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, code.trim()));
    } catch (err: unknown) {
      const c = (err as { code?: string })?.code;
      setError(c === 'auth/invalid-verification-code' || c === 'auth/code-expired' ? 'That code is wrong or has expired. Try the current one.' : getFriendlyErrorMessage(err as Error, "Couldn't verify the code."));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-elevated text-content">
      <div className="bg-surface-3 p-8 rounded-lg w-full max-w-md">
        <h2 className="text-2xl font-bold text-accent-ink mb-6 text-center">Admin Login</h2>
        {notice && !resolver && <p className="mb-4 rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-sm text-amber-ink">{notice}</p>}
        {resolver ? (
          <form onSubmit={handleCode} className="space-y-4">
            <p className="text-sm text-content-tertiary">Open your authenticator app and enter the 6-digit code for Sosika Admin.</p>
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Authenticator code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              autoFocus
              className="block w-full bg-surface-3 border-edge-3 rounded-md shadow-sm p-2 text-center text-xl tracking-[0.4em] text-content focus:ring-sosika-cyan focus:border-sosika-cyan"
              placeholder="······"
            />
            {error && <p className="text-danger-ink text-sm text-center">{error}</p>}
            <button type="submit" disabled={loading || code.length !== 6} className="w-full flex items-center justify-center gap-2 bg-sosika-cyan text-on-accent font-bold py-2 rounded-md hover:brightness-95 disabled:opacity-60">
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              {loading ? 'Verifying…' : 'Verify'}
            </button>
            <button type="button" onClick={() => { setResolver(null); setError(''); }} className="w-full text-sm text-content-tertiary hover:text-content">
              Back
            </button>
          </form>
        ) : (
        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label htmlFor="admin-email" className="block text-sm font-medium text-content-tertiary">Email</label>
            <input
              type="email"
              id="admin-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              className="mt-1 block w-full bg-surface-3 border-edge-3 rounded-md shadow-sm p-2 text-content focus:ring-sosika-cyan focus:border-sosika-cyan"
              required
            />
          </div>
          <div>
            <label htmlFor="admin-password" className="block text-sm font-medium text-content-tertiary">Password</label>
            <input
              type="password"
              id="admin-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              className="mt-1 block w-full bg-surface-3 border-edge-3 rounded-md shadow-sm p-2 text-content focus:ring-sosika-cyan focus:border-sosika-cyan"
              required
            />
          </div>
          {error && <p className="text-danger-ink text-sm text-center">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full flex items-center justify-center gap-2 bg-sosika-cyan text-on-accent font-bold py-2 rounded-md hover:brightness-95 focus:outline-none focus:ring-2 focus:ring-sosika-cyan focus:ring-offset-2 focus:ring-offset-zinc-800 disabled:opacity-60"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            {loading ? 'Signing in…' : 'Sign In'}
          </button>
        </form>
        )}
      </div>
    </div>
  );
};

export default AdminLogin;
