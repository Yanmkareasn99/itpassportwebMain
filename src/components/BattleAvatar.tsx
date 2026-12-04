import { Bot, UserRound } from 'lucide-react';

export default function BattleAvatar({ url, computer, className = '' }: {
  url?: string | null;
  computer?: boolean;
  className?: string;
}) {
  const Icon = computer ? Bot : UserRound;
  return (
    <span className={`grid shrink-0 place-items-center overflow-hidden rounded-2xl bg-indigo-100 text-indigo-700 ring-1 ring-inset ring-indigo-300/25 dark:bg-indigo-400/15 dark:text-indigo-200 ${className}`}>
      {url
        ? <img src={url} alt="" draggable={false} className="h-full w-full object-cover" />
        : <Icon aria-hidden="true" className="h-1/2 w-1/2" />}
    </span>
  );
}
