import Link from 'next/link';
import { KairoHalo } from '@/components/ui/KairoHalo';

export default function NotFound() {
  return (
    <main className="app-viewport flex items-center justify-center bg-[var(--canvas)] px-6">
      <div className="flex max-w-md flex-col items-center text-center">
        <KairoHalo size={48} state="static" />
        <h1 className="mt-5 text-2xl font-semibold tracking-tight text-[var(--text-main)]">
          Page not found
        </h1>
        <p className="mt-2 text-sm text-[var(--text-secondary)]">
          That conversation or route does not exist, or you do not have access to it.
        </p>
        <Link
          href="/chat"
          className="mt-6 inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--accent)] px-5 text-sm font-medium text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]"
        >
          Return to Kairo
        </Link>
      </div>
    </main>
  );
}
