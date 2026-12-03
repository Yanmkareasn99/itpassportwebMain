import { useCallback, useEffect, useRef, useState } from 'react';
import type { Language } from '../i18n';
import {
  getOnlineBattleRound, isOnlineBattleInProgress, submitOnlineRoundAnswer, type OnlineBattleRound, type RoundAnswerError,
} from './onlineBattle';
import { supabase } from './supabase';

export function useOnlineBattle(matchId: string, language: Language) {
  const [view, setView] = useState<{ battle: OnlineBattleRound; localTime: number } | null>(null);
  const [syncFailed, setSyncFailed] = useState(false);
  const [answerError, setAnswerError] = useState<RoundAnswerError | 'submitFailed' | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const latest = useRef<OnlineBattleRound | null>(null);
  const fetchInFlight = useRef<Promise<void> | null>(null);
  const submittingAnswer = useRef(false);
  const session = useRef(0);

  const publish = useCallback((battle: OnlineBattleRound) => {
    const current = latest.current;
    if (current && (battle.revision < current.revision ||
      (battle.revision === current.revision && Date.parse(battle.server_time) < Date.parse(current.server_time)))) return;
    latest.current = battle;
    setView({ battle, localTime: performance.now() });
    setSyncFailed(false);
  }, []);

  const refresh = useCallback(() => {
    if (fetchInFlight.current || submittingAnswer.current) return;
    const generation = session.current;
    const request = getOnlineBattleRound(matchId, language).then(battle => {
      if (generation === session.current) publish(battle);
    }).catch(() => {
      if (generation === session.current) setSyncFailed(true);
    }).finally(() => {
      if (fetchInFlight.current === request) fetchInFlight.current = null;
    });
    fetchInFlight.current = request;
  }, [language, matchId, publish]);

  const inProgress = !view || isOnlineBattleInProgress(view.battle.state);
  useEffect(() => {
    if (!inProgress) return;
    setSubmitting(false);
    refresh();
    const timer = window.setInterval(refresh, 1000);
    const channel = supabase.channel(`online-battle-round-${matchId}`)
      .on('postgres_changes', {
        event: 'UPDATE', schema: 'public', table: 'battle_round_signals', filter: `match_id=eq.${matchId}`,
      }, refresh)
      .subscribe(status => { if (status === 'SUBSCRIBED') refresh(); });
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      session.current += 1;
      fetchInFlight.current = null;
      submittingAnswer.current = false;
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
      void supabase.removeChannel(channel);
    };
  }, [inProgress, matchId, refresh]);

  async function answer(choiceId: string) {
    const current = latest.current;
    if (submittingAnswer.current || current?.state !== 'active' || !current.question || current.your_choice_id) return;
    submittingAnswer.current = true;
    setSubmitting(true);
    setAnswerError(null);
    const generation = session.current;
    try {
      const { battle, error } = await submitOnlineRoundAnswer(matchId, current.question.id, choiceId, language);
      if (generation !== session.current) return;
      publish(battle);
      setAnswerError(error);
    } catch {
      if (generation === session.current) setAnswerError('submitFailed');
    } finally {
      if (generation === session.current) {
        submittingAnswer.current = false;
        setSubmitting(false);
      }
    }
  }

  return { view, submitting, syncFailed, answerError, answer, refresh };
}
