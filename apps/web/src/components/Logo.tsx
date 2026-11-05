export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-bold tracking-tight ${className}`}>
      <svg viewBox="0 0 32 32" aria-hidden="true" className="size-7">
        <path fill="#fbbf24" d="M16 2 28.1 9v14L16 30 3.9 23V9z" />
        <path fill="#18181b" d="m13 11 8 5-8 5z" />
      </svg>
      <span>
        Hive<span className="text-amber-400">Live</span>
      </span>
    </span>
  );
}
