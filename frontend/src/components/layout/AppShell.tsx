'use client';

import type { ConversationDto } from '@kairo/shared';
import { BarChart3, Check, LogOut, Pencil, Plus, Search, Settings, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { KairoHalo } from '@/components/ui/KairoHalo';
import { Skeleton } from '@/components/ui/Skeleton';
import { useToast } from '@/components/ui/Toast';
import { useSession } from '@/features/auth/AuthProvider';
import { useWorkspace } from '@/features/chat/WorkspaceProvider';
import { groupConversationsByDate } from '@/utils/format';

interface SidebarProps {
  onNavigate?: () => void;
}

export function SidebarContent({ onNavigate }: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useSession();
  const { showToast } = useToast();
  const {
    conversations,
    nextCursor,
    searchQuery,
    setSearchQuery,
    isLoadingList,
    isLoadingMore,
    listError,
    loadMoreConversations,
    renameConversation,
    deleteConversation,
  } = useWorkspace();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ConversationDto | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const groups = useMemo(() => groupConversationsByDate(conversations), [conversations]);

  async function handleRenameSubmit(e: FormEvent, id: string) {
    e.preventDefault();
    const trimmed = editingTitle.trim();
    if (!trimmed) return;
    try {
      await renameConversation(id, trimmed);
      setEditingId(null);
      showToast('Conversation renamed.', 'success');
    } catch {
      showToast('Could not rename conversation.', 'error');
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteConversation(deleteTarget.id);
      const deletedId = deleteTarget.id;
      setDeleteTarget(null);
      showToast('Conversation deleted.', 'success');
      if (pathname === `/chat/${deletedId}`) {
        router.replace('/chat');
      }
    } catch {
      showToast('Could not delete conversation.', 'error');
    } finally {
      setIsDeleting(false);
    }
  }

  return (
    <div className="flex h-full flex-col bg-[var(--panel)] text-[var(--text-main)]">
      {/* Brand + New chat */}
      <div className="flex items-center justify-between px-4 pt-4 pb-3">
        <Link
          href="/chat"
          onClick={onNavigate}
          className="flex items-center gap-2.5 rounded-lg px-1 py-1 font-semibold tracking-tight text-[var(--text-main)]"
        >
          <KairoHalo size={26} state="static" />
          <span>Kairo</span>
        </Link>
        {onNavigate ? (
          <button
            type="button"
            onClick={onNavigate}
            aria-label="Close navigation drawer"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)] md:hidden"
          >
            <X className="h-4.5 w-4.5" aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className="px-3 pb-3">
        <Link
          href="/chat"
          onClick={onNavigate}
          className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-3.5 text-sm font-medium text-[var(--text-main)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)]"
        >
          <Plus className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          New chat
        </Link>

        <div className="relative mt-2.5">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]"
            aria-hidden="true"
          />
          <label htmlFor="kairo-history-search" className="sr-only">
            Search conversations
          </label>
          <input
            id="kairo-history-search"
            type="search"
            enterKeyHint="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats…"
            className="min-h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)] pr-3 pl-9 text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>
      </div>

      {/* Grouped recent history */}
      <nav
        aria-label="Conversation history"
        className="kairo-scroll flex-1 overflow-y-auto px-3 pb-3"
      >
        {isLoadingList && conversations.length === 0 ? (
          <div className="space-y-2 pt-2">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-5/6" />
            <Skeleton className="h-9 w-4/5" />
          </div>
        ) : listError ? (
          <p className="px-2 py-4 text-xs text-[var(--danger)]">{listError}</p>
        ) : groups.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-[var(--text-muted)]">
            {searchQuery.trim() ? 'No matching chats.' : 'Your conversations will appear here.'}
          </p>
        ) : (
          <div className="space-y-4">
            {groups.map((group) => (
              <div key={group.label}>
                <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  {group.label}
                </p>
                <ul className="space-y-0.5">
                  {group.items.map((item) => {
                    const isActive = pathname === `/chat/${item.id}`;
                    const isEditing = editingId === item.id;

                    if (isEditing) {
                      return (
                        <li key={item.id} className="px-1 py-0.5">
                          <form
                            onSubmit={(e) => void handleRenameSubmit(e, item.id)}
                            className="flex items-center gap-1"
                          >
                            <label htmlFor={`rename-${item.id}`} className="sr-only">
                              Rename conversation
                            </label>
                            <input
                              id={`rename-${item.id}`}
                              autoFocus
                              value={editingTitle}
                              onChange={(e) => setEditingTitle(e.target.value)}
                              maxLength={100}
                              className="min-h-9 min-w-0 flex-1 rounded-lg border border-[var(--accent)] bg-[var(--canvas)] px-2 text-sm text-[var(--text-main)]"
                            />
                            <button
                              type="submit"
                              aria-label="Save title"
                              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--success)] hover:bg-[var(--surface-hover)]"
                            >
                              <Check className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              aria-label="Cancel rename"
                              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)]"
                            >
                              <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </form>
                        </li>
                      );
                    }

                    return (
                      <li
                        key={item.id}
                        className={`group flex items-center rounded-xl transition-colors ${
                          isActive
                            ? 'bg-[var(--accent-soft)] text-[var(--text-main)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]'
                        }`}
                      >
                        <Link
                          href={`/chat/${item.id}`}
                          onClick={onNavigate}
                          className="min-h-10 min-w-0 flex-1 truncate px-2.5 py-2 text-sm"
                          title={item.title}
                        >
                          {item.title}
                        </Link>
                        <div className="flex shrink-0 items-center pr-1 opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(item.id);
                              setEditingTitle(item.title);
                            }}
                            aria-label={`Rename ${item.title}`}
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--canvas)] hover:text-[var(--text-main)]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(item)}
                            aria-label={`Delete ${item.title}`}
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--danger-bg)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}

            {nextCursor ? (
              <button
                type="button"
                onClick={() => void loadMoreConversations()}
                disabled={isLoadingMore}
                className="min-h-9 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
              >
                {isLoadingMore ? 'Loading…' : 'Load more'}
              </button>
            ) : null}
          </div>
        )}
      </nav>

      {/* Bottom settings, admin (role-gated), account & logout */}
      <div className="border-t border-[var(--border-subtle)] p-3">
        <div className="space-y-0.5">
          <Link
            href="/settings"
            onClick={onNavigate}
            className={`flex min-h-10 items-center gap-2.5 rounded-xl px-2.5 text-sm transition-colors ${
              pathname === '/settings'
                ? 'bg-[var(--accent-soft)] text-[var(--text-main)]'
                : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]'
            }`}
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            Settings
          </Link>

          {user?.role === 'admin' ? (
            <Link
              href="/admin"
              onClick={onNavigate}
              className={`flex min-h-10 items-center gap-2.5 rounded-xl px-2.5 text-sm transition-colors ${
                pathname === '/admin'
                  ? 'bg-[var(--accent-soft)] text-[var(--text-main)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]'
              }`}
            >
              <BarChart3 className="h-4 w-4" aria-hidden="true" />
              Admin
            </Link>
          ) : null}
        </div>

        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--canvas)]/60 px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-[var(--text-main)]">
              {user?.displayName}
            </p>
            <p className="truncate text-xs text-[var(--text-muted)]">{user?.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            aria-label="Sign out"
            title="Sign out"
            className="inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-main)]"
          >
            <LogOut className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Delete conversation?"
        description={
          deleteTarget
            ? `“${deleteTarget.title}” and its stored messages will be removed from Kairo. Deletion cannot promise removal of data previously sent to the AI provider.`
            : ''
        }
        confirmLabel="Delete"
        tone="danger"
        isPending={isDeleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmDelete()}
      />
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { isSidebarOpen, isMobileDrawerOpen, setMobileDrawerOpen } = useWorkspace();
  const dialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (isMobileDrawerOpen && !dialog.open) {
      dialog.showModal();
    } else if (!isMobileDrawerOpen && dialog.open) {
      dialog.close();
    }
  }, [isMobileDrawerOpen]);

  return (
    <div className="app-viewport flex overflow-hidden bg-[var(--canvas)]">
      {/* Desktop / tablet collapsible sidebar */}
      <aside
        className={`hidden shrink-0 overflow-hidden border-r border-[var(--border-subtle)] transition-[width] duration-200 ease-out md:block ${
          isSidebarOpen ? 'w-[272px]' : 'w-0 border-r-0'
        }`}
        aria-label="Workspace sidebar"
      >
        <div className="h-full w-[272px]">
          <SidebarContent />
        </div>
      </aside>

      {/* Mobile accessible modal drawer */}
      <dialog
        ref={dialogRef}
        className="kairo-drawer-dialog md:hidden"
        aria-label="Navigation drawer"
        onCancel={(e) => {
          e.preventDefault();
          setMobileDrawerOpen(false);
        }}
        onClick={(e) => {
          if (e.target === dialogRef.current) {
            setMobileDrawerOpen(false);
          }
        }}
      >
        <div className="h-full w-[min(272px,84dvw)] border-r border-[var(--border-subtle)] shadow-2xl">
          <SidebarContent onNavigate={() => setMobileDrawerOpen(false)} />
        </div>
      </dialog>

      <main className="min-w-0 flex-1 overflow-hidden">{children}</main>
    </div>
  );
}
