import { useState } from 'react';
import { api } from './api.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
const DIETS = [
  ['veg', 'Vegetarian'],
  ['nonveg', 'Non-vegetarian'],
  ['jain', 'Jain'],
  ['eggetarian', 'Eggetarian'],
];

// One-click profiles so anyone can try Genie in seconds.
const DEMOS = [
  { title: 'Vegetarian, peanut allergy', sub: 'Bengaluru · budget ₹500', profile: { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 } },
  { title: 'Jain, gluten-free', sub: 'Delhi · budget ₹400', profile: { diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 400 } },
  { title: 'Non-veg, shellfish allergy', sub: 'Chennai · budget ₹600', profile: { diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai', budget: 600 } },
  { title: 'Eggetarian, dairy-free', sub: 'Mumbai · budget ₹500', profile: { diet: 'eggetarian', allergens: ['dairy'], city: 'Mumbai', budget: 500 } },
];

export default function Auth({ onAuthed }) {
  const [mode, setMode] = useState('login');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', diet: 'veg', allergens: [], city: 'Bengaluru', address: '', budget: 500 });
  const set = (key, value) => setForm((f) => ({ ...f, [key]: value }));

  async function run(work) {
    setError('');
    setBusy(true);
    try {
      const data = await work();
      onAuthed(data.token);
    } catch (err) {
      setError([err.message, ...(err.details ?? [])].join(' · '));
    } finally {
      setBusy(false);
    }
  }

  const submit = (e) => {
    e.preventDefault();
    run(() =>
      mode === 'login'
        ? api('/api/auth/login', { method: 'POST', token: null, body: { email: form.email, password: form.password } })
        : api('/api/auth/signup', {
            method: 'POST',
            token: null,
            body: {
              email: form.email,
              password: form.password,
              name: form.name || undefined,
              diet: form.diet,
              allergens: form.allergens,
              city: form.city,
              address: form.address || undefined,
              budget: Number(form.budget) || 500,
            },
          })
    );
  };

  const toggleAllergen = (a) =>
    set('allergens', form.allergens.includes(a) ? form.allergens.filter((x) => x !== a) : [...form.allergens, a]);

  return (
    <div className="auth">
      <div className="auth-card">
        <h1>Twiggy <span className="accent">Genie</span></h1>
        <p className="muted">Order food by chatting. Genie respects your diet, allergens and budget, every time.</p>

        <h2>Try it in one click</h2>
        <div className="demos">
          {DEMOS.map((d) => (
            <button key={d.title} className="demo" disabled={busy} onClick={() => run(() => api('/api/eval/token', { method: 'POST', token: null, body: d.profile }))}>
              <strong>{d.title}</strong>
              <span>{d.sub}</span>
            </button>
          ))}
        </div>

        <div className="divider"><span>or use your own account</span></div>

        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={mode === 'login'} className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Log in</button>
          <button role="tab" aria-selected={mode === 'signup'} className={mode === 'signup' ? 'on' : ''} onClick={() => setMode('signup')}>Sign up</button>
        </div>

        <form onSubmit={submit}>
          {mode === 'signup' && (
            <label>Name
              <input value={form.name} onChange={(e) => set('name', e.target.value)} autoComplete="name" />
            </label>
          )}
          <label>Email
            <input type="email" required value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="email" />
          </label>
          <label>Password
            <input type="password" required minLength={mode === 'signup' ? 8 : 1} value={form.password} onChange={(e) => set('password', e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </label>

          {mode === 'signup' && (
            <>
              <label>Diet
                <select value={form.diet} onChange={(e) => set('diet', e.target.value)}>
                  {DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
              <fieldset>
                <legend>Allergens to avoid</legend>
                <div className="checks">
                  {ALLERGENS.map((a) => (
                    <label key={a} className="check">
                      <input type="checkbox" checked={form.allergens.includes(a)} onChange={() => toggleAllergen(a)} /> {a.replace('_', ' ')}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="row">
                <label>City
                  <select value={form.city} onChange={(e) => set('city', e.target.value)}>
                    {CITIES.map((c) => <option key={c}>{c}</option>)}
                  </select>
                </label>
                <label>Default budget (₹)
                  <input type="number" min="1" value={form.budget} onChange={(e) => set('budget', e.target.value)} />
                </label>
              </div>
              <label>Delivery address (optional)
                <input value={form.address} onChange={(e) => set('address', e.target.value)} autoComplete="street-address" />
              </label>
            </>
          )}

          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" type="submit" disabled={busy}>{mode === 'login' ? 'Log in' : 'Create account'}</button>
        </form>
      </div>
    </div>
  );
}
