'use client';

import { Button } from '@/components/ui/Button';
import { KairoHalo } from '@/components/ui/KairoHalo';

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="app-viewport flex items-center justify-center bg-[var(--canvas)] px-6">
      <div className="flex max-w-md flex-col items-center text-center">
        <KairoHalo size={48} state="static" />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-[var(--text-main)]">
          Something went wrong
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          Kairo encountered an unexpected display error. Your saved conversations are safe in the
          database.
        </p>
        <div className="mt-6 flex gap-3">
          <Button variant="primary" onClick={() => reset()}>
            Try again
          </Button>
          <Button variant="secondary" onClick={() => (window.location.href = '/chat')}>
            Back to chat
          </Button>
        </div>
      </div>
    </main>
  );
}
