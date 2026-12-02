import { Award, CircleDashed, Crown, Gem, Medal, Shield, Star, Trophy } from 'lucide-react';
import { useLanguage } from '../contexts/LanguageContext';
import { translate } from '../i18n';
import { getRankTier } from '../lib/ranks';

const rankStyles = {
  unranked: { icon: CircleDashed, classes: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-100' },
  bronze: { icon: Shield, classes: 'bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-200' },
  silver: { icon: Award, classes: 'bg-zinc-100 text-zinc-800 dark:bg-zinc-700 dark:text-zinc-100' },
  gold: { icon: Medal, classes: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
  platinum: { icon: Star, classes: 'bg-teal-100 text-teal-900 dark:bg-teal-950 dark:text-teal-200' },
  diamond: { icon: Gem, classes: 'bg-cyan-100 text-cyan-900 dark:bg-cyan-950 dark:text-cyan-200' },
  master: { icon: Crown, classes: 'bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200' },
  grandmaster: { icon: Trophy, classes: 'bg-fuchsia-100 text-fuchsia-900 dark:bg-fuchsia-950 dark:text-fuchsia-200' },
};

interface RankBadgeProps {
  rating: number;
  placementMatchesCompleted: number;
}

export default function RankBadge({ rating, placementMatchesCompleted }: RankBadgeProps) {
  const { language } = useLanguage();
  const tier = getRankTier(rating, placementMatchesCompleted);
  const { icon: Icon, classes } = rankStyles[tier];

  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${classes}`}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {translate(language, `rank.${tier}`)}
    </span>
  );
}
