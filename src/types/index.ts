export interface Profile {
  id: string;
  name: string;
  student_id: string | null;
  role: 'student' | 'teacher';
  class_name: string | null;
  avatar_url: string | null;
  is_admin: boolean;
  created_at: string;
}

export interface Subject {
  id: string;
  name: string;
  description: string | null;
  color: string;
  created_at: string;
}

export interface Question {
  id: string;
  subject_id: string;
  question_number: number;
  question_text: string;
  question_type: 'multiple_choice' | 'true_false' | 'tree';
  image_url: string | null;
  explanation: string | null;
  explanation_ja?: string | null;
  explanation_en?: string | null;
  explanation_vi?: string | null;
  exam_year: number | null;
  exam_month: number | null;
  difficulty: number;
  points: number;
  source_key?: string | null;
  answer_choices?: AnswerChoice[];
}

export interface AnswerChoice {
  id: string;
  question_id: string;
  choice_text: string;
  image_url?: string | null;
  is_correct: boolean;
  sort_order: number;
}

export interface PracticeSession {
  id: string;
  user_id: string;
  subject_id: string | null;
  total_questions: number;
  correct_answers: number;
  completed_at: string | null;
  created_at: string;
}

export interface ExamSession {
  id: string;
  user_id: string;
  total_questions: number;
  correct_answers: number;
  time_taken_seconds: number | null;
  completed_at: string | null;
  created_at: string;
}

export type BattleMode = 'ranked' | 'private' | 'training';

export type OnlineBattleMode = Exclude<BattleMode, 'training'>;

export type BattleRoomState =
  | 'awaiting_acceptance'
  | 'private_room_waiting'
  | 'ready'
  | 'countdown'
  | 'active'
  | 'round_results'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'forfeited';

export type BattleViewState = BattleRoomState | 'lobby' | 'searching' | 'match_found' | 'reconnecting';

export interface BattleLifecycleSnapshot {
  room_id: string;
  mode: OnlineBattleMode;
  state: BattleRoomState;
  completed_at: string | null;
}

export interface BattleRoom {
  id: string;
  creator_id: string;
  opponent_id: string | null;
  subject_id: string | null;
  status: 'waiting' | 'active' | 'completed';
  creator_score: number;
  opponent_score: number;
  wager_points: number;
  question_ids: string[];
  time_per_question_seconds: number;
  winner_id: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  abandoning_user_id?: string | null;
  abandonment_deadline_at?: string | null;
}

export interface ProfilePoints {
  user_id: string;
  balance: number;
  last_daily_awarded_on: string | null;
  updated_at: string;
}

export interface PointLedgerEntry {
  id: string;
  user_id: string;
  delta: number;
  reason: string;
  balance_after: number;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface StudyMaterial {
  id: string;
  title: string;
  description: string | null;
  file_name: string;
  file_path: string;
  file_size: number;
  mime_type: string;
  uploaded_by: string;
  created_at: string;
  updated_at: string;
}

export interface PointSetting {
  key: string;
  value: number;
  updated_at: string;
}

export type BugReportStatus = 'open' | 'in_progress' | 'resolved' | 'closed';
export type BugReportLabel = 'bug' | 'ui' | 'content' | 'performance' | 'accessibility' | 'other';

export interface BugReport {
  id: string;
  reporter_id: string;
  reporter_name: string;
  title: string;
  details: string;
  status: BugReportStatus;
  labels: BugReportLabel[];
  created_at: string;
  updated_at: string;
}

export interface BugReportComment {
  id: string;
  issue_id: string;
  author_id: string | null;
  author_name: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export type Page =
  | 'home'
  | 'practice-list'
  | 'practice-question'
  | 'mock-exam'
  | 'battle'
  | 'ai-chat'
  | 'materials'
  | 'settings'
  | 'profile'
  | 'issues'
  | 'results'
  | 'admin';
