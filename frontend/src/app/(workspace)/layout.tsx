'use client';

import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { AppShell } from '@/components/layout/AppShell';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { useSession } from '@/features/auth/AuthProvider';
import { WorkspaceProvider } from '@/features/chat/WorkspaceProvider';

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  const { status, user } = useSession();
  const router = useRouter();

  useEffect(() => {
    if (status === 'unauthenticated') {
      router.replace('/login');
    }
  }, [status, router]);

  if (status !== 'authenticated') {
    return (
      <main className="app-viewport flex items-center justify-center bg-[var(--canvas)]">
        <div className="flex flex-col items-center gap-3">
          <KairoHalo size={44} state="waiting" />
          <p className="text-sm text-[var(--text-secondary)]">Checking your session…</p>
        </div>
      </main>
    );
  }

  return (
    <WorkspaceProvider key={user?.id}>
      <AppShell>{children}</AppShell>
    </WorkspaceProvider>
  );
}
