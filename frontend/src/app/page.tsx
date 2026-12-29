'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { useSession } from '@/features/auth/AuthProvider';

export default function EntryPage() {
  const { status } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === 'authenticated') {
      router.replace('/chat');
    } else if (status === 'unauthenticated') {
      router.replace('/login');
    }
  }, [status, router]);

  return (
    <main className="app-viewport flex items-center justify-center bg-[var(--canvas)] px-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <KairoHalo size={48} state="waiting" />
        <p className="text-sm text-[var(--text-secondary)]">Opening Kairo…</p>
      </div>
    </main>
  );
}
