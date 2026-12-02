import { useEffect, useMemo, useState } from 'react';
import { settingsApi, providersApi, modelsApi } from '../api';
import { LoadingSpinner } from '../components/LoadingSpinner';
import { useToast } from '../components/ToastProvider';
import type { ModelInfo, SettingsData } from '../types';

interface ProviderStatus {
  id: string;
  name: string;
  isConfigured?: boolean;
  configSource?: 'environment' | 'database' | null;
}

export function ApiKeysPage() {
  const toast = useToast();
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [defaultProvider, setDefaultProvider] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      try {
        const [settingsData, providerData, modelData] = await Promise.all([
          settingsApi.get(),
          providersApi.list(),
          modelsApi.list(),
        ]);
        if (cancelled) return;

        setSettings(settingsData);
        setProviders(providerData.providers as ProviderStatus[]);
        setModels(modelData.models ?? []);

        const configured = settingsData.configuredProviders ?? [];
        const initialProvider =
          settingsData.defaultProvider && configured.includes(settingsData.defaultProvider)
            ? settingsData.defaultProvider
            : configured[0] ?? '';
        setDefaultProvider(initialProvider);

        const initialModel =
          settingsData.defaultModel ||
          modelData.models?.find((model) => model.provider === initialProvider)?.id ||
          '';
        setDefaultModel(initialModel);
      } catch {
        if (!cancelled) setError('Could not load server-managed provider settings.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const configuredProviders = useMemo(
    () => providers.filter((provider) => provider.isConfigured),
    [providers]
  );

  const availableModels = useMemo(
    () => models.filter((model) => model.provider === defaultProvider),
    [models, defaultProvider]
  );

  const handleProviderChange = async (providerId: string) => {
    setDefaultProvider(providerId);
    try {
      await settingsApi.setDefaultProvider(providerId);
      const nextModel = models.find((model) => model.provider === providerId)?.id ?? '';
      setDefaultModel(nextModel);
      if (nextModel) await settingsApi.setDefaultModel(nextModel);
      toast.success('Default AI provider updated');
    } catch {
      toast.error('Could not update the default AI provider');
    }
  };

  const handleModelChange = async (modelId: string) => {
    setDefaultModel(modelId);
    try {
      await settingsApi.setDefaultModel(modelId);
      toast.success('Default AI model updated');
    } catch {
      toast.error('Could not update the default AI model');
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full p-8">
        <LoadingSpinner />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      <header className="px-6 py-5 border-b border-border dark:border-dark-border">
        <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
          AI Provider Runtime
        </h2>
        <p className="text-sm text-text-muted dark:text-dark-text-muted mt-1">
          Provider credentials are managed by the server environment. They are not entered,
          displayed, or edited in this interface.
        </p>
      </header>

      <div className="p-6 space-y-6 max-w-3xl">
        {error && (
          <div className="rounded-lg border border-error/30 bg-error/5 p-4 text-sm text-error">
            {error}
          </div>
        )}

        <section className="rounded-xl border border-border dark:border-dark-border p-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h3 className="font-semibold text-text-primary dark:text-dark-text-primary">
              Server-configured providers
            </h3>
            <span className="text-xs rounded-full px-2.5 py-1 bg-success/10 text-success">
              {configuredProviders.length} active
            </span>
          </div>

          {configuredProviders.length > 0 ? (
            <ul className="divide-y divide-border dark:divide-dark-border">
              {configuredProviders.map((provider) => (
                <li key={provider.id} className="py-3 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-text-primary dark:text-dark-text-primary">
                      {provider.name}
                    </p>
                    <p className="text-xs text-text-muted dark:text-dark-text-muted">
                      {provider.id}
                    </p>
                  </div>
                  <span className="text-xs text-success">
                    {provider.configSource === 'environment'
                      ? 'Managed by Render'
                      : 'Configured on server'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-text-muted dark:text-dark-text-muted">
              No AI provider credentials were detected. Add the provider’s environment variable
              in the Render service settings, then redeploy. This app will detect it automatically.
            </p>
          )}
        </section>

        <section className="rounded-xl border border-border dark:border-dark-border p-5 space-y-4">
          <div>
            <h3 className="font-semibold text-text-primary dark:text-dark-text-primary">
              Default AI model
            </h3>
            <p className="text-sm text-text-muted dark:text-dark-text-muted mt-1">
              Choose which server-configured provider and model the assistant uses by default.
            </p>
          </div>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5 text-text-secondary dark:text-dark-text-secondary">
              Provider
            </span>
            <select
              value={defaultProvider}
              onChange={(event) => void handleProviderChange(event.target.value)}
              disabled={configuredProviders.length === 0}
              className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary px-3 py-2 text-sm"
            >
              {configuredProviders.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-sm font-medium mb-1.5 text-text-secondary dark:text-dark-text-secondary">
              Model
            </span>
            <select
              value={defaultModel}
              onChange={(event) => void handleModelChange(event.target.value)}
              disabled={availableModels.length === 0}
              className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary px-3 py-2 text-sm"
            >
              {availableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name} ({model.id})
                </option>
              ))}
            </select>
            {availableModels.length === 0 && (
              <span className="block mt-1.5 text-xs text-text-muted dark:text-dark-text-muted">
                No models are currently listed for this provider.
              </span>
            )}
          </label>
        </section>

        <p className="text-xs text-text-muted dark:text-dark-text-muted">
          Secret values stay in Render environment variables and are never sent to the browser.
          Changing a secret requires updating the Render environment and redeploying the service.
        </p>
      </div>
    </div>
  );
}
