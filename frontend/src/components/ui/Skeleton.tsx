export function Skeleton({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-lg bg-[var(--surface-hover)] ${className}`}
      aria-hidden="true"
    />
  );
}
