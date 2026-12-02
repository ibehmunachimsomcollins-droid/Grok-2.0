/**
 * Grok 2.0 Settings
 *
 * User-facing settings only. Model/provider administration is intentionally
 * server-managed and is not exposed in this application.
 */
import { useNavigate } from 'react-router';
import { ChevronLeft, Shield, UserCircle, Info } from '../components/icons';
import { useTheme } from '../hooks/useTheme';

export function SettingsPage() {
  const navigate = useNavigate();
  const { theme, setTheme } = useTheme();

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
      <div className="mb-8 flex items-center gap-3">
        <button
          onClick={() => navigate('/')}
          aria-label="Back to chat"
          className="rounded-full border border-white/10 p-2 text-zinc-300 hover:bg-white/10"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-2xl font-semibold text-zinc-100">Settings</h1>
          <p className="text-sm text-zinc-400">Manage your Grok 2.0 experience</p>
        </div>
      </div>

      <div className="mb-5 rounded-2xl border border-white/10 bg-white/[0.035] p-4">
        <h2 className="mb-1 text-sm font-semibold text-zinc-100">Appearance</h2>
        <p className="mb-4 text-xs text-zinc-400">
          Choose how Grok 2.0 looks on this device.
        </p>
        <div className="grid grid-cols-3 gap-2">
          {[
            { id: 'dark', label: 'Dark' },
            { id: 'light', label: 'Light' },
            { id: 'claude', label: 'Monochrome' },
          ].map((option) => (
            <button
              key={option.id}
              onClick={() => setTheme(option.id as 'dark' | 'light' | 'claude')}
              className={`rounded-xl border px-3 py-3 text-sm transition ${
                theme === option.id
                  ? 'border-zinc-300 bg-white/10 text-white'
                  : 'border-white/10 bg-black/10 text-zinc-400 hover:bg-white/5'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <button
          onClick={() => navigate('/profile')}
          className="flex w-full items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.035] p-4 text-left transition hover:bg-white/[0.07]"
        >
          <UserCircle className="h-5 w-5 text-zinc-300" />
          <span className="flex-1">
            <strong className="block text-sm text-zinc-100">Account</strong>
            <small className="text-zinc-400">Your profile and account preferences</small>
          </span>
          <span className="text-zinc-500">›</span>
        </button>

        <button
          onClick={() => navigate('/settings/security')}
          className="flex w-full items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.035] p-4 text-left transition hover:bg-white/[0.07]"
        >
          <Shield className="h-5 w-5 text-zinc-300" />
          <span className="flex-1">
            <strong className="block text-sm text-zinc-100">Security</strong>
            <small className="text-zinc-400">Authentication and session security</small>
          </span>
          <span className="text-zinc-500">›</span>
        </button>

        <button
          onClick={() => navigate('/about')}
          className="flex w-full items-center gap-4 rounded-2xl border border-white/10 bg-white/[0.035] p-4 text-left transition hover:bg-white/[0.07]"
        >
          <Info className="h-5 w-5 text-zinc-300" />
          <span className="flex-1">
            <strong className="block text-sm text-zinc-100">About Grok 2.0</strong>
            <small className="text-zinc-400">Application information</small>
          </span>
          <span className="text-zinc-500">›</span>
        </button>
      </div>
    </section>
  );
}
