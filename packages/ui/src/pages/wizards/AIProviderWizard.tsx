/**
 * AI Provider Setup Wizard
 *
 * Credentials are supplied by the server environment. This wizard only
 * selects a provider and model that the deployment has already configured.
 */

import { useState, useEffect, useMemo } from 'react';
import { WizardShell, type WizardStep } from '../../components/WizardShell';
import {
  WizardLoadingView,
  WizardSuccessView,
  WizardErrorView,
  useWizardKeyboard,
} from '../../components/wizard';
import { providersApi, settingsApi } from '../../api';
import { silentCatch } from '../../utils/ignore-error';
import type { ProviderInfo, ProviderConfig } from '../../types';
import { Check, Search } from '../../components/icons';

interface Props {
  onComplete: () => void;
  onCancel: () => void;
}

const STEPS: WizardStep[] = [
  { id: 'provider', label: 'Provider' },
  { id: 'model', label: 'Model' },
  { id: 'default', label: 'Default' },
  { id: 'done', label: 'Complete' },
];

const POPULAR = ['openrouter', 'anthropic', 'openai', 'google', 'groq', 'togetherai'];

export function AIProviderWizard({ onComplete, onCancel }: Props) {
  const [step, setStep] = useState(0);
  const [providers, setProviders] = useState<(ProviderInfo | ProviderConfig)[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedProvider, setSelectedProvider] = useState<string | null>(null);
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  const [selectedModel, setSelectedModel] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    providersApi
      .list()
      .then((data) => {
        const configured = data.providers.filter(
          (provider) => 'isConfigured' in provider && provider.isConfigured
        );
        const sorted = [...configured].sort((a, b) => {
          const aIdx = POPULAR.indexOf(a.id);
          const bIdx = POPULAR.indexOf(b.id);
          if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
          if (aIdx !== -1) return -1;
          if (bIdx !== -1) return 1;
          return a.name.localeCompare(b.name);
        });
        setProviders(sorted);
        if (sorted.length === 1) setSelectedProvider(sorted[0]!.id);
      })
      .catch(silentCatch('aiProvider.list'));
  }, []);

  const filteredProviders = useMemo(() => {
    if (!searchQuery.trim()) return providers;
    const q = searchQuery.toLowerCase();
    return providers.filter(
      (provider) => provider.name.toLowerCase().includes(q) || provider.id.toLowerCase().includes(q)
    );
  }, [providers, searchQuery]);

  const canGoNext = useMemo(() => {
    if (step === 0) return !!selectedProvider;
    if (step === 1) return !!selectedModel;
    return true;
  }, [step, selectedProvider, selectedModel]);

  const handleNext = async () => {
    if (step === 0) {
      setIsProcessing(true);
      setLoadError(null);
      try {
        const result = await providersApi.models(selectedProvider!);
        if (result.models.length === 0) {
          setLoadError('The configured provider returned no available models.');
          return;
        }
        setModels(result.models);
        setSelectedModel(result.models[0]!.id);
        setStep(1);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not load provider models.');
      } finally {
        setIsProcessing(false);
      }
      return;
    }

    if (step === 1) {
      setIsProcessing(true);
      try {
        await settingsApi.setDefaultProvider(selectedProvider!);
        await settingsApi.setDefaultModel(selectedModel);
        setStep(2);
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : 'Could not save the default model.');
      } finally {
        setIsProcessing(false);
      }
      return;
    }

    setStep(3);
  };

  useWizardKeyboard({ canGoNext, onNext: handleNext, onCancel, isProcessing });

  return (
    <WizardShell
      title="AI Provider Setup"
      description="Select a provider and model already configured by the server"
      steps={STEPS}
      currentStep={step}
      canGoNext={canGoNext}
      isProcessing={isProcessing}
      isLastStep={step === 3}
      onNext={handleNext}
      onBack={() => setStep(Math.max(0, step - 1))}
      onCancel={onCancel}
      onComplete={onComplete}
      onStepClick={setStep}
    >
      {step === 0 && (
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary mb-1">
            Choose a configured provider
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted mb-4">
            Provider credentials are injected by the deployment. No API key is entered here.
          </p>

          {providers.length > 6 && (
            <div className="relative mb-4">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search configured providers..."
                className="w-full pl-9 pr-3 py-2 rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-h-[420px] overflow-y-auto pr-1">
            {filteredProviders.map((provider) => (
              <button
                key={provider.id}
                onClick={() => setSelectedProvider(provider.id)}
                className={`text-left p-4 rounded-lg border transition-all ${
                  selectedProvider === provider.id
                    ? 'border-primary bg-primary/5 dark:bg-primary/10 ring-1 ring-primary'
                    : 'border-border dark:border-dark-border hover:border-primary/40'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-text-primary dark:text-dark-text-primary">
                    {provider.name}
                  </span>
                  <span className="text-xs text-success flex items-center gap-1">
                    <Check className="w-3 h-3" /> Server configured
                  </span>
                </div>
              </button>
            ))}
            {filteredProviders.length === 0 && (
              <p className="col-span-full text-center py-8 text-sm text-text-muted">
                No server-configured AI providers were found. Add the provider environment variable
                in Render and redeploy.
              </p>
            )}
          </div>
        </div>
      )}

      {step === 1 && (
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary mb-1">
            Choose the default model
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted mb-4">
            These models belong to the provider configured on the server.
          </p>
          <div className="space-y-2 max-h-[420px] overflow-y-auto">
            {models.map((model) => (
              <button
                key={model.id}
                onClick={() => setSelectedModel(model.id)}
                className={`w-full text-left p-3 rounded-lg border ${
                  selectedModel === model.id
                    ? 'border-primary bg-primary/5'
                    : 'border-border dark:border-dark-border'
                }`}
              >
                <span className="block text-sm font-medium text-text-primary dark:text-dark-text-primary">
                  {model.name}
                </span>
                <span className="block text-xs text-text-muted font-mono mt-1">{model.id}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 2 && (
        <WizardSuccessView
          title="Default provider saved"
          subtitle={
            <>
              <strong>{selectedProvider}</strong> is now the default provider, using{' '}
              <strong>{selectedModel}</strong>.
            </>
          }
        />
      )}

      {step === 3 && <WizardSuccessView title="Setup complete" subtitle="Your server-managed AI provider is ready to use." />}

      {loadError && (
        <WizardErrorView
          title="Could not complete setup"
          message={loadError}
          onRetry={() => setLoadError(null)}
        />
      )}

      {isProcessing && <WizardLoadingView label="Loading server-configured provider..." />}
    </WizardShell>
  );
}
