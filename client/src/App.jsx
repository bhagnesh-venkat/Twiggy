import { useEffect, useState } from 'react';
import { api, getToken, setToken } from './api.js';
import Auth from './Auth.jsx';
import Genie from './Genie.jsx';

export default function App() {
  const [token, setTokenState] = useState(getToken());
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(Boolean(getToken()));

  const logout = () => {
    setToken(null);
    setTokenState(null);
    setUser(null);
  };

  // Whenever we hold a token, load the profile it belongs to.
  useEffect(() => {
    if (!token) { setChecking(false); return; }
    setChecking(true);
    api('/api/me', { token })
      .then(setUser)
      .catch(() => logout())
      .finally(() => setChecking(false));
  }, [token]);

  if (checking) return <div className="center muted">Loading…</div>;
  if (!token || !user) return <Auth onAuthed={(t) => { setToken(t); setTokenState(t); }} />;
  return <Genie key={token} user={user} onLogout={logout} />;
}
