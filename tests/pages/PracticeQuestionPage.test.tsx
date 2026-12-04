import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import PracticeQuestionPage from "../../src/pages/PracticeQuestionPage";
import type { Question } from "../../src/types";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn() }));
vi.mock("../../src/contexts/AuthContext", () => ({
  useAuth: () => ({ user: null, profile: null }),
}));
vi.mock("../../src/contexts/LanguageContext", () => ({
  useLanguage: () => ({ language: "en" }),
}));
vi.mock("../../src/components/Layout", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}));
vi.mock("../../src/components/QuestionMedia", () => ({
  QuestionImage: () => null,
  AnswerChoiceContent: () => <span>Choose answer</span>,
}));
vi.mock("../../src/lib/supabase", () => ({
  isSupabaseEnabled: true,
  supabase: { from: mocks.from, rpc: mocks.rpc },
}));
const questions = [1, 2].map((id) => ({
  id: `q${id}`,
  question_text: `Question text ${id}`,
  question_type: "multiple_choice",
  exam_year: id === 1 ? 2009 : null,
  exam_month: id === 1 ? 10 : null,
  answer_choices: [
    { id: `a${id}`, is_correct: true, choice_text: "A", sort_order: 0 },
  ],
})) as Question[];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({ data: { choice_id: 'a1', is_correct: true, coins_awarded: 10, reward_status: 'earned' }, error: null });
});

it("continues at the next unanswered question after reloading, with no new session creation", () => {
  render(
    <PracticeQuestionPage
      currentPage="practice-question"
      onNavigate={() => {}}
      sessionId="existing"
      questions={questions}
      initialAnswers={[{ questionId: "q1", choiceId: "a1", isCorrect: true }]}
    />,
  );
  expect(screen.getByText("Question text 2")).toBeTruthy();
  expect(screen.getByText("Exam period: Uncategorized")).toBeTruthy();
  expect(mocks.rpc).not.toHaveBeenCalledWith('submit_study_practice_answer', expect.anything());
  expect(mocks.from).not.toHaveBeenCalledWith("practice_sessions");
});

it("shows the source exam year and month while answering a dated question", () => {
  render(
    <PracticeQuestionPage
      currentPage="practice-question"
      onNavigate={() => {}}
      sessionId="existing"
      questions={questions}
    />,
  );
  expect(screen.getByText("Exam period: Oct 2009")).toBeTruthy();
});

it("keeps an answer retryable after a database failure and prevents duplicate clicks while saving", async () => {
  mocks.rpc.mockResolvedValueOnce({
    error: { message: "Connection failed" },
  });
  render(
    <PracticeQuestionPage
      currentPage="practice-question"
      onNavigate={() => {}}
      sessionId="existing"
      questions={questions}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Choose answer/ }));
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).toBe("Connection failed");
  expect(
    (screen.getByRole("button", { name: /Choose answer/ }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Answer" }));
  await act(async () => {
    await Promise.resolve();
  });
  expect(mocks.rpc).toHaveBeenLastCalledWith('submit_study_practice_answer', {
    target_session: "existing",
    target_question: "q1",
    target_choice: "a1",
  });
  expect(screen.getByText('+10 MC')).toBeTruthy();
  expect(
    (screen.getByRole("button", { name: /Choose answer/ }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it('shows the server’s prior reward state when a learner answers a reviewed question', async () => {
  mocks.rpc.mockResolvedValue({ data: { choice_id: 'a1', is_correct: true, coins_awarded: 0, reward_status: 'already_claimed' }, error: null });
  render(<PracticeQuestionPage currentPage="practice-question" onNavigate={() => {}} sessionId="review" questions={questions} />);

  fireEvent.click(screen.getByRole('button', { name: /Choose answer/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Answer' }));

  expect(await screen.findByText(/reward has already been earned/)).toBeTruthy();
  expect(screen.queryByText('+10 MC')).toBeNull();
});
