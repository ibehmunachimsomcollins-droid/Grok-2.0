// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatStarterPrompts } from './ChatStarterPrompts';

describe('Grok 2.0 welcome screen', () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const onSend = vi.fn();
  const onDraftQuestions = vi.fn();

  async function mount(show = true) {
    container = document.createElement('div');
    document.body.appendChild(container);
    await act(async () => {
      root = createRoot(container);
      root.render(
        createElement(ChatStarterPrompts, {
          show,
          onSend,
          onDraftQuestions,
        })
      );
    });
    return container;
  }

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount());
      root = null;
    }
    container?.remove();
    onSend.mockClear();
    onDraftQuestions.mockClear();
  });

  it('shows the branded greeting and quick actions', async () => {
    const view = await mount();

    expect(view.textContent).toContain('Hello!');
    expect(view.textContent).toContain('How can I help you today?');
    expect(view.textContent).toContain('Explain something');
    expect(view.textContent).toContain('Create a task');
    expect(view.textContent).toContain('Get insights');
    expect(view.textContent).toContain('More...');
  });

  it('sends the selected starter prompt', async () => {
    const view = await mount();
    const button = Array.from(view.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('Explain something')
    );

    await act(async () => button?.click());

    expect(onSend).toHaveBeenCalledWith(
      'Explain a topic clearly, step by step, with a simple example.'
    );
  });

  it('puts the More prompt into the composer as a draft', async () => {
    const view = await mount();
    const button = Array.from(view.querySelectorAll('button')).find((item) =>
      item.textContent?.includes('More...')
    );

    await act(async () => button?.click());

    expect(onDraftQuestions).toHaveBeenCalledWith(
      'Suggest a few useful things you can help me with, then ask which one I want to start.'
    );
  });

  it('renders nothing when the welcome screen is not active', async () => {
    const view = await mount(false);
    expect(view.innerHTML).toBe('');
  });
});
