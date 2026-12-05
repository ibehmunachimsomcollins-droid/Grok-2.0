/**
 * Clean Grok 2.0 welcome screen with mobile-friendly starter actions.
 */
interface ChatStarterPromptsProps {
  show: boolean;
  onSend: (prompt: string) => void;
  onDraftQuestions: (text: string) => void;
}

const actions = [
  {
    symbol: '✧',
    label: 'Explain something',
    prompt: 'Explain a topic clearly, step by step, with a simple example.',
  },
  {
    symbol: '▤',
    label: 'Create a task',
    prompt: 'Help me turn what I need to do into a clear, actionable task plan.',
  },
  {
    symbol: '▥',
    label: 'Get insights',
    prompt: 'Help me analyze a problem, identify useful patterns, and find the best next step.',
  },
];

export function ChatStarterPrompts({ show, onSend, onDraftQuestions }: ChatStarterPromptsProps) {
  if (!show) return null;

  return (
    <div className="flex-1 overflow-y-auto px-4 py-8 sm:px-6">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col items-center justify-center text-center">
        <div className="mb-6 flex h-24 w-24 items-center justify-center">
          <svg viewBox="0 0 100 100" className="h-full w-full" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="grok-planet" x1="18%" y1="10%" x2="82%" y2="90%">
                <stop offset="0" stopColor="#f4f4f5" />
                <stop offset="0.48" stopColor="#71717a" />
                <stop offset="1" stopColor="#18181b" />
              </linearGradient>
            </defs>
            <circle
              cx="50"
              cy="50"
              r="24"
              fill="url(#grok-planet)"
              stroke="#e4e4e7"
              strokeWidth="1.5"
            />
            <ellipse
              cx="50"
              cy="50"
              rx="45"
              ry="14"
              transform="rotate(-28 50 50)"
              stroke="#d4d4d8"
              strokeWidth="4"
            />
            <path
              d="M8 62c10-8 21-12 33-13"
              stroke="#71717a"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </div>

        <h1 className="mb-2 text-4xl font-semibold tracking-tight text-text-primary dark:text-dark-text-primary sm:text-5xl">
          Hello!
        </h1>
        <p className="mb-9 text-lg font-medium text-text-secondary dark:text-dark-text-secondary sm:text-xl">
          How can I help you today?
        </p>

        <div className="flex w-full flex-wrap justify-center gap-2.5">
          {actions.map((action) => (
            <button
              key={action.label}
              onClick={() => onSend(action.prompt)}
              className="inline-flex items-center gap-2 rounded-full border border-border bg-bg-secondary px-4 py-3 text-sm font-medium text-text-secondary transition hover:border-zinc-500/50 hover:bg-bg-tertiary dark:border-white/10 dark:bg-white/[0.045] dark:text-zinc-200 dark:hover:bg-white/10"
            >
              <span className="text-base text-zinc-400">{action.symbol}</span>
              {action.label}
            </button>
          ))}
          <button
            onClick={() =>
              onDraftQuestions(
                'Suggest a few useful things you can help me with, then ask which one I want to start.'
              )
            }
            className="inline-flex items-center gap-2 rounded-full border border-border bg-bg-secondary px-4 py-3 text-sm font-medium text-text-secondary transition hover:border-zinc-500/50 hover:bg-bg-tertiary dark:border-white/10 dark:bg-white/[0.045] dark:text-zinc-200 dark:hover:bg-white/10"
          >
            <span className="text-lg leading-none">＋</span>
            More...
          </button>
        </div>
      </div>
    </div>
  );
}
