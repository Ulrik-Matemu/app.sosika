import React, { useState } from 'react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { auth } from '../../firebase';
import { getFriendlyErrorMessage } from '../../utils/firebase-errors';
import { Loader2 } from 'lucide-react';

/**
 * Admin sign-in. This no longer grants access by itself — it only starts a
 * Firebase session. AdminAuthGuard checks that session's `admin` custom
 * claim before rendering anything, and Firestore/Functions independently
 * enforce the same claim server-side.
 */
const AdminLogin: React.FC = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      await signInWithEmailAndPassword(auth, email, password);
      // AdminAuthGuard's onIdTokenChanged listener picks up the new session
      // and re-checks the admin claim; nothing else to do here.
    } catch (err: any) {
      setError(getFriendlyErrorMessage(err, 'Invalid email or password.'));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-elevated text-content">
      <div className="bg-surface-3 p-8 rounded-lg w-full max-w-md">
        <h2 className="text-2xl font-bold text-accent-ink mb-6 text-center">Admin Login</h2>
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
      </div>
    </div>
  );
};

export default AdminLogin;
