# Manabi Battle 3.0 implementation plan

## Phase 0 baseline

The audit started on a clean `feat/new_battle` working tree at `ca3bb88`. After refreshing remote refs, `origin/main` pointed to the same commit. `origin/production` was 42 commits behind and contained no commits absent from `origin/main`. Among those changes are the `20261125000000` daily-login claim fix and `20261130000000` atomic matchmaking migration. `20261130000000` is the newest tracked migration. Implementation takes place on `feature/battle-v3-ranked-economy`.

The installed stack includes React 18.3, React Router 7.18, Vite 5.4, TypeScript 5.6, Tailwind 3.4, Supabase JS 2.57 and Vitest 1.6 with jsdom 24. GitHub Actions uses Node 24. This audit checks the repository and its migrations. Hosted migration history, live grants, and the database targets for the two Vercel domains still need to be verified before rollout. [Package manifest](../package.json) · [CI workflow](../.github/workflows/ci.yml)

| Baseline check | Result |
| --- | --- |
| `npm run typecheck` and `npm run lint` | Both passed. |
| `npm run test -- --run --reporter=dot` | All 331 tests across 53 files passed on Windows with CI’s `NODE_OPTIONS=--no-experimental-webstorage`. The initial Node 26.13 run without the flag had 80 failures caused by unavailable `localStorage`. |
| `npm run test:coverage` | All 331 tests passed under Node 24.23 with the CI flag. Overall coverage passed the configured thresholds at 69.43% statements, 76.21% branches, 30.62% functions and 69.43% lines. The report was written outside the repository. |
| `npm run build` | The production build passed under Node 24.23. |
| Database and browser integration | The repository has mocked React and RPC-wrapper tests. It has no tracked database integration or browser E2E harness. Docker, the Supabase CLI and `psql` were unavailable on this workstation, so this phase reviewed SQL statically. The local Supabase config targets PostgreSQL 17 and references an untracked `supabase/seed.sql`. Use controlled fixtures for database tests. |

Windows PowerShell required `npm.cmd` because its execution policy blocks the `npm.ps1` shim. [Vitest config](../vitest.config.ts) · [Existing battle UI tests](../tests/pages/BattlePage.test.tsx) · [Existing RPC-wrapper tests](../tests/lib/points.test.ts) · [Local Supabase config](../supabase/config.toml)

## Existing architecture

| Area | Repository behavior |
| --- | --- |
| Rooms and private codes | `battle_rooms` has `waiting`, `active` and `completed` states, creator/opponent/winner IDs, scores, a shared wager, a question-ID array, timestamps, and a configurable timer. Legacy cancellation and expiry also write `completed`. The UI reads up to ten waiting or active rooms and treats a prefix of the room UUID as the invitation code. Creation locks a user-selected host wager, and joining locks the same amount for the guest, then starts play immediately. |
| Matchmaking | `battle_matchmaking_queue` is keyed by user ID, inaccessible to regular clients, and indexed by exact wager, count, timer and heartbeat. `find_battle_match` serializes queue pair selection with an advisory lock, checks active rooms, locks balances in user-ID order, creates the active room and removes both queue entries atomically. It uses a 10-second heartbeat freshness requirement and prunes entries after 15 minutes. The UI searches for a 50-point, five-question, 30-second match, polls every 500 ms with an in-flight guard, and switches to a local system opponent after ten seconds if cancellation returns no active match. |
| Answers and outcomes | The frontend loads the full question set and answer choices at once. `submit_battle_answer` calculates correctness from `answer_choices`, locks the room for score updates, and uses a unique `(room_id, user_id, question_id)` constraint to suppress duplicate inserts. The client controls per-player timers and waits for both answer lists before requesting completion. `complete_battle_room` awards the combined pot to the winner or returns each stake on a draw. The system opponent calculates scores in memory and has no online settlement. |
| Cancellation and recovery | Host cancellation or 15-minute waiting-room expiry refunds the host. A leave RPC records one abandoning participant and a three-minute deadline. Rejoin clears it, and abandon or expiry settles a forfeit. Expiry is driven by page loads, polls and other legacy RPCs. The abandonment pair has two integrity checks and a partial deadline index. There is no checked-in unattended battle worker. |
| Points and study | `profile_points` holds the integer balance with a non-negative constraint. `point_ledger` stores signed deltas, reason, resulting balance, JSON metadata, and time. `adjust_user_points` updates the balance and ledger in one transaction. Own-row RLS governs reads, and admins edit `point_settings`. Daily login claims lock the balance row and use the `Asia/Tokyo` date. Insert triggers on `session_answers` and `exam_answers` award configured points from submitted `is_correct`, including wrong answers. Practice defaults are 50 correct and 10 wrong. Mock defaults are 50 correct and 10 wrong. The frontend has separate local demo balances and a UTC demo login date. |
| Legacy leaderboard | `get_battle_rankings` includes users with a `completed` room and ranks by total wins, then correct answers from `battle_answers`. The input limit is clamped to 1–100. The answer aggregate is not restricted to completed rooms, and cancelled or expired legacy rooms can qualify a user for inclusion because of the shared terminal status. |
| Question catalog | Questions have a canonical database UUID, subject, difficulty, question text, and media. Choices have stable UUIDs, text, optional images, and `is_correct`. The database has Japanese, English, and Vietnamese **explanation** columns. It has no equivalent prompt/choice translations. Practice, mock exams, legacy battles, and bundled local data use this catalog model. Choice shuffling changes display order while preserving the choice IDs. |
| Auth, profile and Realtime | Supabase Auth drives the protected battle route. The auth insert trigger creates profiles for password and OAuth accounts. `AuthContext` loads the profile and claims daily points on sign-in. `is_admin()` protects admin operations, and users can update limited profile columns. Battle listens for Postgres changes on published `battle_rooms` and `battle_answers` and polls state as a fallback. `ActiveBattleRedirector` observes creator-side activations. Presence on `battle-online-users` drives the online count. `NotificationContext` handles existing app/browser notifications and does not own battle state. |

Sources for the lifecycle and schema are the [base schema](../supabase/migrations/20260617013138_create_manabi_schema.sql), [points and online battles](../supabase/migrations/20260908030000_add_points_and_online_battles.sql), [room settings](../supabase/migrations/20260909020000_add_battle_room_settings.sql), [hardened create overloads](../supabase/migrations/20260911010000_harden_battle_room_creation.sql), [waiting expiry](../supabase/migrations/20261029000000_expire_waiting_battle_rooms.sql), [abandonment](../supabase/migrations/20261029001000_add_battle_abandonment.sql), [atomic queue](../supabase/migrations/20261130000000_add_atomic_battle_matchmaking.sql), [daily login fix](../supabase/migrations/20261125000000_fix_daily_login_claim_race.sql), [initial leaderboard](../supabase/migrations/20260916000000_add_battle_rankings.sql), [battle-only answers](../supabase/migrations/20260917000000_limit_battle_rankings_to_battle_answers.sql), and [current leaderboard](../supabase/migrations/20260918000000_hide_inactive_users_from_battle_rankings.sql).

The current entry points are [BattlePage](../src/pages/BattlePage.tsx), [points and legacy RPC wrappers](../src/lib/points.ts), [practice service](../src/lib/practice.ts), [mock exam](../src/pages/MockExamPage.tsx), [local catalog](../src/lib/localData.ts), [question types](../src/types/index.ts), [explanation translations](../supabase/migrations/20260706000000_add_question_explanation_translations.sql), [App routing](../src/App.tsx), [AuthContext](../src/contexts/AuthContext.tsx), and [NotificationContext](../src/contexts/NotificationContext.tsx).

## Security and concurrency findings

| Finding in the tracked schema | Required control |
| --- | --- |
| Legacy room RLS permits authenticated reads of every row and permits room owners or participants to write rows under the corresponding policies. Legacy RPCs operate on the same rows. The schema therefore allows state changes outside the wager lifecycle wherever table grants permit those writes. | Verify deployed grants and policies. Remove direct room writes from player roles, restrict V3 reads, and require every legacy mutating RPC to target legacy rows. Cover both `create_battle_room` overloads, `join_battle_room`, `find_battle_match`, `cancel_battle_matchmaking`, `submit_battle_answer`, `complete_battle_room`, `cancel_battle_room`, and the expiry and abandonment functions. |
| Legacy completion checks that the question list is non-empty but leaves answer-count checks to the browser. Legacy submissions can target any listed question while the room is active. Room and answer reads can expose future IDs, correctness, or an opponent’s answer. | Enforce round, state, participant, choice, and deadline checks in SQL. Allow finish only for an authoritative terminal outcome. Publish sanitized change signals and refetch participant-scoped state. Keep current-round data, future questions and grading keys in separate access paths. |
| The legacy study triggers trust caller-submitted correctness. Session ownership RLS checks ownership, while direct inserts and mutable exam session summaries leave reward eligibility and attempt validity unverified. | Grade from stored answer choices. Validate membership of canonical questions in genuine attempts, award practice and mock rewards with durable per-user uniqueness, and derive goal progress and streaks from server-validated study records. Test both old and new frontend write paths during the transition. |
| The legacy queue only serializes callers using its pairing lock. Room creation, direct joins, queue cancellation, and account deletion do not share the same participant occupancy invariant. | Use a common transaction boundary for offer creation, cancellation, joins and admission. Enforce one pending or active ranked slot per player with database uniqueness. Resolve any affected holds before an account is removed, and verify history and privacy behavior alongside the existing account deletion flow. |
| Legacy wagers are implicit in `wager_points`. Some host lock records lack `room_id` in ledger metadata. Waiting expiry and abandonment depend on browser traffic. The legacy battle profile policy grants access to whole permitted profile rows. | Reserve explicit escrow by match and user for ranked play. Reconcile legacy rooms with the available records and flag ambiguous holds for review. Keep recovery scheduled and idempotent. Return only public player fields in participant and leaderboard payloads. |
| Existing study APIs or bundled assets can reveal answers for shared questions even with an answer-free battle payload. Public past exams also remain searchable. | Keep future selections and ranking-sensitive grading material out of exposed schemas and bundles. Use an approved ranked pool with equivalent language content and minimize overlap with exposed answer sources where feasible. Measure pool coverage before enabling ranked play and document the residual look-up risk. |

## Target architecture

Use `BattleMode = 'ranked' | 'private' | 'training'` for V3. Persist a separate engine/version discriminator on rooms so legacy rows remain identifiable in history. Give ranked and private matches server-owned state. A ranked offer contains immutable RP and wager outcomes and requires two acceptances. A private room uses host-only invitations and readiness, with zero economy effects. Training reuses the local opponent and practice catalog, with configurable difficulty and no competitive writes.

### State transitions

The diagram shows the V3 user flow. The lobby and match-found reveal are UI states. Searching is backed by the queue, acceptance by an offer, and online play by the room and round records. Reconnecting is participant presence layered on the current room state, so the round deadline still advances. Training uses the shared play and result presentation with local transitions.

```mermaid
stateDiagram-v2
    [*] --> Lobby
    Lobby --> Searching: Join ranked queue
    Searching --> MatchFound: Server creates offer
    Searching --> Cancelled: Cancel search
    Searching --> Expired: Queue heartbeat expires
    MatchFound --> AwaitingAcceptance: Show saved offer
    AwaitingAcceptance --> Ready: Both accept and escrow commits
    AwaitingAcceptance --> Cancelled: Decline or invalidated offer
    AwaitingAcceptance --> Expired: Acceptance deadline passes
    Lobby --> PrivateRoomWaiting: Create or join by invitation
    PrivateRoomWaiting --> Ready: Both players ready
    PrivateRoomWaiting --> Cancelled: Host closes room
    PrivateRoomWaiting --> Expired: Waiting deadline passes
    Ready --> PrivateRoomWaiting: Private settings change or guest leaves
    Ready --> Countdown: Server schedules start
    Ready --> Cancelled: Private host closes or server cancels
    Lobby --> Countdown: Start training locally
    Countdown --> Active: Start time reached
    Countdown --> Reconnecting: Participant goes offline after activation
    Active --> RoundResults: Both answered or deadline reached
    RoundResults --> Active: Next round starts
    RoundResults --> Completed: Final result commits
    Active --> Reconnecting: Participant goes offline
    RoundResults --> Reconnecting: Participant goes offline
    Reconnecting --> Countdown: Fetch pre-start state
    Reconnecting --> Active: Fetch active round
    Reconnecting --> RoundResults: Fetch resolved round
    Reconnecting --> Completed: Final result already valid
    Reconnecting --> Forfeited: Single-player grace expires
    Reconnecting --> Cancelled: Both players abandon unfinished match
    Countdown --> Forfeited: Surrender after activation
    Active --> Forfeited: Intentional surrender
    RoundResults --> Forfeited: Surrender before final result
    Countdown --> Cancelled: Verified failure
    Active --> Cancelled: Verified failure
    RoundResults --> Cancelled: Verified failure before final result
    Completed --> [*]
    Cancelled --> [*]
    Expired --> [*]
    Forfeited --> [*]
```

Each RPC enforces the applicable previous state and actor under a row lock. A timed-out or declined offer becomes terminal, while an eligible player can receive a new queue entry. Rematches create new room IDs. Settlement and sweeps use a common precedence rule. A valid final result wins a race with disconnect cleanup, while unresolved matches follow the authoritative forfeit, cancellation or expiry rules. Durable terminal rooms never transition back into play.

### Schema and transactional boundaries

| Storage | Planned changes |
| --- | --- |
| `battle_rooms` and `battle_answers` | Extend rooms with engine, mode, V3 lifecycle, immutable rules, outcome and settlement marker while keeping historic columns. Keep the existing answer uniqueness guarantee and add round-level validation and participant-scoped access for V3. Use separate `battle_rounds` for timed state and private question/choice snapshots. |
| `battle_matchmaking_queue` and `battle_match_offers` | Extend the queue for V3 rating and heartbeat while preserving legacy compatibility during rollout. Use separate offers for a deadline, two acceptances, ratings, Elo version and K-factor, rules, and original/effective wager outcomes. Use unique participant occupancy, stable lock ordering, and both players’ expanding search ranges. |
| `private_room_codes` | Store a server-keyed digest and expiry in a restricted table, with active-code uniqueness. Generate a six-character code on the server. Return it from host creation or regeneration only, and invalidate it after use, cancellation, or expiry. Rate-limit lookups server-side. |
| `player_ratings` and `rating_history` | Initialize existing and future users at 1000 RP and track placement, wins, losses, draws, streaks, best rating and last ranked match. Derive the rank tier. Keep one immutable rating history row per match and participant. Rated forfeits change Elo and outcome counts without incrementing placement. |
| `profile_points`, `point_ledger` and `battle_escrow` | Keep the current balance and ledger as the Manabi Coin system. Reserve both players’ maximum losses only after a valid double acceptance. Calculate the shared affordability factor from locked balances. Match IDs connect each reserve, refund, transfer and outcome. Use a match/user escrow key and tie release to the authoritative settlement transaction. Zero-balance players can compete for RP. |
| `economy_reward_claims` and `player_daily_goals` | Use unique practice/mock claims by user and canonical question and distinct goal progress by user, day, and question. Compute milestones and dates with the same Tokyo calendar as daily login. Seed new settings and update only targeted settings, preserving unrelated overrides and historical balances. |
| Shop, configuration and operations | Add cosmetic catalog, inventory, and equipment. Use owner-only purchases and equipment RPCs with verified prices and atomic ledger entries. Keep existing profile avatars. Extend admin settings and monitoring using existing admin authorization. Keep rollout state server-controlled and disabled initially. Validate configuration before storing it and snapshot match-specific values on the offer. |

Online mutations use narrow RPCs that derive identity from `auth.uid()`, validate actor and state, use an explicit hardened search path, and grant execution to intended roles. Public battle projections contain only participant-visible fields. Realtime invalidates the view, and fetches reconcile missed events and restore both sides of a match. Use database timestamps to evaluate decisions and let the UI render countdowns from returned deadlines.

Ranked settlement locks the match, checks whether its result is already stored, then locks both ratings and balances in a stable order. It derives a single Elo delta from the offer and applies the exact opposite to the other player. PostgreSQL and TypeScript test vectors must agree on rounding in both directions. Release escrow from the saved affordable outcomes, write rating history and ledger entries, and record the terminal outcome atomically. A repeated call returns the stored result. With private or training mode, the ranked settlement entry point rejects the match.

## Implementation checkpoints

Each phase is reviewed, tested, and committed on the feature branch before asking whether to continue. Phase 1 establishes the mode/state architecture and server enforcement behind the disabled flag. Later phases supply the production behavior those states depend on. The existing player-facing flow stays available during development.

### Phase 1 implementation

The V3 migration adds `v3_mode` and `v3_state` to `battle_rooms`. V3 rooms use `status = 'v3'` as a discriminator, leaving `waiting`, `active`, and `completed` available to legacy callers. A constraint keeps legacy wager, question, and abandonment fields empty for V3 rooms. A database trigger gates admissions and validates state changes under the row lock. It writes the terminal timestamp and rejects subsequent state transitions, including repeated finalization. `get_battle_v3_state` returns a limited snapshot for the two participants. New online admissions are disabled by default. Skill-based offers and private invitations are introduced in Phases 6 and 7. [Lifecycle migration](../supabase/migrations/20261202000000_add_battle_v3_lifecycle.sql)

Training is playable from the lobby at any balance. The difficulty selection controls the local computer opponent, and replays stay in training. Training results are local and no online battle writes are issued. Phase 8 adds opponent response timing and review. [Battle page](../src/pages/BattlePage.tsx) · [Battle test](../tests/pages/BattlePage.test.tsx)

The lifecycle integration test uses three accounts and rolls back its fixtures. Run it with `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/battle_v3_lifecycle.sql` after applying migrations to a local Supabase database. Phase 1 was verified on PostgreSQL 17.12 with local Supabase role and schema fixtures. The migration preserved a pending legacy room and its wager across upgrade. Two database connections attempting to finalize the same V3 room produced one terminal result. [Lifecycle integration test](../tests/db/battle_v3_lifecycle.sql)

### Phase 2 implementation

`profile_points` and `point_ledger` continue to hold Manabi Coin balances and transactions under their original database names. The interface uses MC for balances, study rewards and legacy wagers. Rank Points live in `battle_v3.player_ratings`. The migration initializes existing accounts at 1000 RP and adds a signup trigger for new accounts. The lobby reads the signed-in player's rating and placement count via `get_player_rating()` and derives the badge at display time. A player remains Unranked until five placements. Elo and ranked settlement in Phase 3 will define how valid ranked outcomes advance these counters. [Ratings migration](../supabase/migrations/20261202001000_add_player_ratings.sql) · [Rank thresholds](../src/lib/ranks.ts) · [Rank badge](../src/components/RankBadge.tsx)

After applying the migrations to a local Supabase database, run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/player_ratings.sql` to check signup, caller-scoped reads, write restrictions and isolation from learning rewards. A PostgreSQL 17.12 upgrade test with Supabase schema and role fixtures verified that a signup overlapping the migration received its rating and that the existing balance and ledger entry stayed intact. [Player ratings integration test](../tests/db/player_ratings.sql)

### Phase 3 implementation

When a ranked room enters `awaiting_acceptance`, PostgreSQL saves both ratings, their expected scores, the K-factor, the Elo version, and the creator's potential win, draw and loss deltas. The other player's potential deltas are their exact opposites. Version 1 defaults to K = 32 and rounds the final transfer to the nearest integer, with exact half-integers rounding away from zero. For 1400 RP against 1200 RP, the stronger player's deltas are +8 for a win, −8 for a draw and −24 for a loss. [Elo migration](../supabase/migrations/20261202002000_add_ranked_elo.sql) · [TypeScript calculation](../src/lib/elo.ts)

Both players reserve a ranked slot during offer creation. The slot's user key prevents overlaps across either seat in a match. For a completed match, the database checks the winner against the scores before applying the snapshotted deltas to the locked current ratings. Finalization updates the ranked counters and adds one history row per player in the same transaction. A forfeit affects the rating and outcome counters without advancing placement. Expired and cancelled matches free their slots. Account deletion cancels an unfinished ranked match and preserves the other player's rated history with the deleted opponent's reference cleared.

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/ranked_elo.sql` against a local Supabase database to verify the Elo outcomes, snapshot isolation, rating history, and rollback on settlement failure. In isolated PostgreSQL 17.12, the SQL and TypeScript calculations agreed on 78,072 tested outcomes, and competing database sessions confirmed single admission and single settlement. [Ranked Elo integration test](../tests/db/ranked_elo.sql) · [Elo unit tests](../tests/lib/elo.test.ts)

### Phase 4 implementation

The ranked base wager starts at 50 MC and is editable in the existing admin coin settings. Offer creation calculates both original transfers from the Elo expectation. PostgreSQL uses the limiting balance as an exact fraction to floor both effective transfers. For 1400 RP versus 1200 RP, the original transfers are 24 MC if the higher-rated player wins and 76 MC if the lower-rated player wins. Under the same ratings, 0 MC on either side with a positive potential loss reduces both transfers to 0 MC. [Escrow migration](../supabase/migrations/20261202003000_add_ranked_wager_escrow.sql)

The Battle lobby fetches the participant-scoped offer. It shows the two players, their rank badges and RP, the remaining acceptance time, and the RP and MC outcomes. Only the second acceptance can reserve funds. The server rechecks the frozen ratings and both balances under locks. If a player can no longer agree to the saved terms, the server cancels the offer and stores requeue requests for the Phase 6 matchmaking queue. A reduced offer keeps the saved transfers when balances increase. [Ranked offer panel](../src/components/RankedOfferPanel.tsx)

An accepted match reserves each player's maximum loss in the existing wallet. The same database transaction settles ratings, releases escrow, and writes a ledger record for each deduction, refund, or transfer. Results display the net coin change. Wallet and ledger balances were widened to `bigint` because a funded winner can receive a legitimate transfer beyond the old integer wallet limit. Individual ledger deltas remain integers. [Wallet migration](../supabase/migrations/20261202002500_widen_coin_wallet_values.sql)

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/ranked_wagers.sql` on a local Supabase database to verify pricing, zero balances, permissions, refunds, and atomic failure recovery. In isolated PostgreSQL 17.12, competing transactions confirmed single reservation and settlement, including a wallet spend that invalidated an offer during acceptance. The upgrade preserved existing ledger entries and exercised legacy login rewards and matchmaking above the original balance limit. The server flag controls admission. Phase 6 supplies new offers and consumes requeue requests. Phase 10 adds unattended recovery. [Ranked wager integration test](../tests/db/ranked_wagers.sql)

### Phase 5 implementation

The default daily login reward is 100 MC. The first correct answer to each canonical practice question pays 10 MC, and the first correct answer to each canonical mock exam question pays 15 MC. Incorrect answers earn 0 MC. The migration preserves existing wallets, ledger entries, and daily login overrides. Positive historical correct-answer entries count as claimed when their question can be identified. [Study rewards migration](../supabase/migrations/20261202004000_add_study_rewards.sql)

The daily goal shares progress across practice and completed mock exams. It pays 50 MC for answering 10 distinct questions on a Tokyo calendar day, regardless of correctness. Each question can count again on a later day. Completing the goal on consecutive days pays another 300 MC on days 7, 14, 21, and so on. A missed day resets the streak. The home dashboard displays progress and the current streak. [Study dashboard](../src/pages/HomePage.tsx)

The server grades practice answers and assigns and grades authenticated mock exams. Mock answers count on the Tokyo day of completion when received within the attempt deadline and its 15-second submission grace period. Late submissions remain available for review. Existing clients can still save legacy mock history. Only server-issued mock attempts can earn coins or goal progress. [Verified mock exam migration](../supabase/migrations/20261202005000_add_verified_mock_rewards.sql)

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/study_rewards.sql` on a local Supabase database. The isolated PostgreSQL 17.12 upgrade preserved an existing wallet and ledger entry exactly and prevented another payout for the paid question. Two independent authenticated sessions confirmed single payouts for practice, mock completion, the daily goal, and daily login under concurrent submission. [Study rewards integration test](../tests/db/study_rewards.sql)

### Phase 6 implementation

Find Match submits no player-selected rules. The server extends the existing queue with ranked search IDs, rating snapshots, heartbeats and offer reservations. A search ID lets delayed requests renew only the search that issued them. The maximum difference for each player is 100 RP at entry, 200 RP after 10 seconds, 300 RP after 20 seconds and 400 RP after 40 seconds. Both limits must apply. The server gives older entries a bounded priority boost and randomly picks from up to three of the best eligible candidates. [Matchmaking migration](../supabase/migrations/20261202006000_add_ranked_matchmaking.sql)

The defaults are five-second heartbeats, 20-second stale expiry and a ten-second offer deadline. A decline or timeout returns a player who accepted to their original queue position while their search remains live. Three explicit declines in five minutes trigger a 30-second cooldown. The same pair can start at most two matches in 30 minutes. The heartbeat, expiry, deadline, cooldown and repeat-pair defaults are configurable in the server settings. [Matchmaking migration](../supabase/migrations/20261202006000_add_ranked_matchmaking.sql)

Both players share one private, ordered set of five canonical questions. The server uses the catalog's subject and difficulty metadata, prioritizing subject variety and then the least-used difficulty. Untagged questions fill any shortage. The match rules allow 30 seconds per question, one point per correct answer, zero points for incorrect or unanswered questions, and draws. The catalog has a shared question stem and answer choices with localized explanations. The synchronized round engine in Phase 9 will deliver that canonical content and support equivalent question translations. [Ranked question selection and rules](../supabase/migrations/20261202006000_add_ranked_matchmaking.sql)

The lobby displays elapsed time, rating range, rank and the match offer. At 60 seconds, players can keep searching, cancel, or cancel and choose training. A cancellation that loses a race to bilateral acceptance returns the active ranked match. The server reserves coins and activates a queue-issued match in the acceptance transaction. Ranked admission stays disabled by default during phased rollout. Phase 9 adds the playable round flow. Legacy searches continue through their existing RPCs and use separate entries in the same table. [Battle lobby](../src/pages/BattlePage.tsx)

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/ranked_matchmaking.sql` on a local Supabase database. Separate authenticated connections in isolated PostgreSQL 17.12 confirmed that competing requests create one offer, that either cancellation or acceptance can win safely, and that escrow is held only for the match that activates. A representative upgrade preserved and successfully drained an existing legacy queue entry. [Matchmaking integration test](../tests/db/ranked_matchmaking.sql)

### Phase 7 implementation

Create Room lets the host choose 5, 10, 15, or 20 questions, a 15-, 30-, or 60-second limit per question, and one subject or a mix. The server stores the settings and a shared canonical question set. Guests join by code, and existing legacy battles remain available to their own participants through the lobby. [Battle lobby](../src/pages/BattlePage.tsx)

The server generates six characters using cryptographic random bytes and stores a keyed SHA-256 digest in a restricted schema. The host receives the plaintext only when creating a room or generating a replacement. Codes expire after ten minutes of waiting and become unusable after replacement, use, or closure. Five invalid attempts in one minute block further attempts from that account for the rest of the window. Room and invitation data use caller-scoped RPCs. [Private room migration](../supabase/migrations/20261203000000_add_private_battle_rooms.sql)

Both players see the settings, ready states, and informational RP. Only the host can edit the settings or start. Settings changes reset both ready states, and the server checks the settings version when a player marks themselves ready. Leaving as host closes the lobby. Leaving as guest restores a waiting lobby and lets the host issue a fresh invitation. Private rooms use zero MC and create no rating history. The phased admissions flag remains disabled by default. Phase 9 adds synchronized rounds to started matches. [Private room panel](../src/components/PrivateRoomPanel.tsx)

Rematches use separate consent from each player. Bilateral consent creates a new room ID with fresh choices where the catalog permits and clears both ready states. Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/private_rooms.sql` on a local Supabase database. Independent PostgreSQL 17.12 sessions verified a single guest admission, replacement racing an old code, starting before a late leave, and a single rematch from concurrent consent. The isolated upgrade preserved an existing legacy room and reused a preinstalled `pgcrypto` extension. [Private room integration test](../tests/db/private_rooms.sql)

### Phase 8 implementation

Training runs in the browser using five questions with graded choices from the existing catalog. Easy, Normal, and Hard retain their initial 40%, 65%, and 85% correct-answer probabilities. With the 30-second timer, the computer's response time is sampled independently for each round from 4.5–14 seconds, 3–11 seconds, or 2–7.5 seconds, respectively. The browser reveals the correct choice after both sides finish or the player's time expires. [Training difficulty settings](../src/lib/trainingBattle.ts)

The computer is labeled throughout play and review. The review shows the player's answer, the computer's answer, the correct choices, and the saved explanation in the player's selected language when available. All answers, timing, and scores stay in memory. The training flow uses no battle settlement, rating, or coin writes. [Training screen](../src/components/TrainingBattle.tsx)

The frontend tests cover all three accuracy thresholds, delay bounds, player and computer timing, timeouts, review, replay, and leaving an active round. They also verify that training emits no study progress event and makes no battle writes. [Difficulty tests](../tests/lib/trainingBattle.test.ts) · [Battle page tests](../tests/pages/BattlePage.test.tsx)

### Phase 9 implementation

Ranked acceptance and private-room start both schedule a three-second countdown in PostgreSQL. The server snapshots the selected question set, choices, grades and duration. Both players receive the same shuffled choice order and round-specific IDs. The participant RPC serves the current question after the countdown and reveals both submissions, the correct choices and the explanation only after the round locks. It uses a translated prompt with choices only when the whole set exists for that locale. The existing catalog primarily has Japanese questions and translated explanations, so missing question translations fall back to the canonical text. [Round engine migration](../supabase/migrations/20261203001000_add_synchronized_battle_rounds.sql)

The match row lock serializes answers, progression, and settlement. The server timestamps a submission after locking the match, preserves the original receipt for identical retries, and rejects conflicting or late submissions. Unanswered rounds score zero. A two-second feedback interval separates rounds. The match settles by correct-answer count and equal scores draw. Ranked finalization reuses the existing Elo and escrow triggers. Private finalization skips both. A refetch can advance multiple elapsed rounds using their saved deadlines. Phase 10 adds unattended progression and disconnect rules. [Round integration tests](../tests/db/synchronized_battle.sql)

The arena reads the authoritative RPC after participant-scoped Realtime invalidations, periodic polling, and restored connectivity. The publication carries only a match ID and revision. The frontend uses the server timestamps for display and sends only the match, question and choice IDs with its locale when answering. [Online arena](../src/components/OnlineBattleArena.tsx) · [Synchronization hook](../src/lib/useOnlineBattle.ts)

Practice, mock exams, the study catalog preloader, and legacy play can read canonical answers during ordinary study. The active ranked account is temporarily blocked from reading its current question and choices through those tables or grading a new practice or mock answer to that question. Anonymous catalog reads were removed. Previously cached questions, saved study results, another signed-in account, bundled demo answers, and external past-exam material can still expose answers. The arena invalidates the local study catalog cache when a ranked match ends so study loads can include the question again. [Practice catalog](../src/lib/practice.ts) · [Demo questions](../src/lib/localData.ts) · [Bundled question media](../src/lib/questionImages.ts)

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/synchronized_battle.sql` on a local Supabase database. Independent authenticated PostgreSQL 17.12 sessions confirmed that competing submissions serialize, waiting on a lock can cause a late answer to be rejected, and concurrent final reads settle a draw once. A representative upgrade preserved the ledger and escrow for an accepted match and scheduled its first round. The migration cancels an earlier placeholder if its saved question set cannot be played, using the existing ranked refund logic. [Round integration tests](../tests/db/synchronized_battle.sql)

### Phase 10 implementation

On app reopen or restored connectivity, a caller-scoped lookup finds an existing ranked or private match. The arena restores the current round, submitted choice, deadlines and opponent status from PostgreSQL. Successful arena requests record each player's heartbeat at most once every five seconds during ordinary play. By default the server detects absence after 15 seconds without contact and then allows 60 seconds to reconnect. The round clock continues throughout. An expired participant cannot rejoin or add answers while adjudication is pending. [Recovery migration](../supabase/migrations/20261203002000_add_battle_recovery.sql) · [Arena](../src/components/OnlineBattleArena.tsx)

The match lock orders scoring, surrender and recovery. A locked final result settles normally. An explicit countdown cancellation refunds the reservations, and a cancellation sent after activation requires a new surrender confirmation. After activation, surrender loses the match. If a reconnect window expires while the other player is present, the absent player forfeits. If both are absent, the server waits for a timely return or for both windows to expire. Mutual expiry cancels the unfinished match, refunds both holds, and makes no RP change. A delayed sweep applies these decisions at their server deadlines. [Recovery integration test](../tests/db/battle_recovery.sql)

The worker cancels and refunds when it verifies a missing or invalid round snapshot, and records the internal reason. Transient errors are recorded in `battle_v3.battle_recovery_incidents` and retried. Terminal escrow repair requires the recorded outcome and matching wallet debit. It recognizes an existing exact credit or issues the missing credit once. Inconsistent evidence stays recorded for review. The worker also expires ranked offers, stale queue entries, and private invitations, and advances due rounds. Legacy room settlement continues through the existing legacy paths during rollout. [Recovery migration](../supabase/migrations/20261203002000_add_battle_recovery.sql)

The repository has no configured recovery scheduler. Before enabling online admissions for production, enable Supabase Cron on the target database and register this job as the database owner. Verify successful runs in `cron.job_run_details` and monitor `battle_v3.battle_recovery_incidents`. A trusted worker can also invoke the same RPC using a backend-only service role. [Supabase Cron quickstart](https://supabase.com/docs/guides/cron/quickstart)

```sql
SELECT cron.schedule(
  'manabi-battle-recovery',
  '5 seconds',
  'SELECT public.recover_online_battles(50)'
);
```

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/battle_recovery.sql` on a local Supabase database. Separate authenticated and service-role PostgreSQL 17.12 sessions verified overlapping recovery runs, a reconnect racing cleanup, an expiry while a reconnect waited for the match lock, and a final answer racing surrender. The upgrade preserved an existing accepted answer receipt, escrow and ledger. [Recovery integration test](../tests/db/battle_recovery.sql)

### Phase 11 implementation

Authenticated users read their own wallet and ledger and enter battles through guarded RPCs. Direct writes to room, answer, queue, rating and balance records are blocked. Legacy clients can still find waiting rooms and use their existing RPC signatures. Legacy completion requires saved answers from both players, including unanswered timeouts. The database checks the original debit and prevents a second credit for the same room. The migration leaves historical ledger entries intact and recognizes the older unlinked host debit when its owner, amount and transaction timestamp identify a single room. If only one side is verifiably funded, that player receives their hold back. [Legacy permissions migration](../supabase/migrations/20261203003000_harden_legacy_battle_boundaries.sql)

Ranked settlement validates managed results against the locked rounds or the server's forfeit decision. It locks both ratings and wallets in player ID order and records a settlement timestamp after rating history, coin ledger and escrow writes succeed. The existing arena RPC returns the stored outcome on retry. The migration backfills the timestamp for prior terminal matches with complete recorded settlement. [Ranked settlement migration](../supabase/migrations/20261203004000_harden_ranked_settlement.sql)

The Battle page and app redirector refresh from participant-scoped Realtime signals. Supabase does not apply row-level security to delete broadcasts, so the signal's primary key is independent of the match ID. Already-open legacy clients can continue playing via their existing battle-page polling. They need to reload to receive the updated subscription for immediate redirects from other pages. [Realtime migration](../supabase/migrations/20261203005000_scope_battle_reads_and_realtime.sql) · [Supabase Postgres Changes](https://supabase.com/docs/guides/realtime/postgres-changes)

The ranked leaderboard RPC returns a paginated RP order for placed players, with deterministic ties and only names, avatars and ranking data. The battle history RPC returns caller-scoped results with a mode filter and the caller's ranked deltas when available. Phase 13 will build the leaderboard and history screens. [Read RPCs](../supabase/migrations/20261203005000_scope_battle_reads_and_realtime.sql)

Run `psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -f tests/db/battle_security.sql` on a local Supabase database. The suite verifies authorization against real PostgreSQL roles and injects an error during the second ranked ledger credit to check that settlement rolls back and retries cleanly. Separate authenticated PostgreSQL sessions confirmed that concurrent settlement requests return the same committed match outcome. A representative upgrade preserved waiting, active and completed legacy rooms, wallet and ledger records, and ranked escrow. [Security integration test](../tests/db/battle_security.sql)

### Phase 12 implementation

The Battle lobby puts Find Match first and shows the player’s avatar, RP, MC, placement or next-rank progress, wins, losses, win rate and current streak. Create Room, Join Room, Training Battle, Leaderboard and Battle History remain reachable from the lobby. Leaderboard and history open previews backed by Phase 11 RPCs. The lobby keeps a resume action for the player’s own legacy rooms. [Battle page](../src/pages/BattlePage.tsx)

The match offer shows both players’ acceptance status and labels the potential changes. The arena displays the shared scores, countdown, round progress and opponent answer status. Sounds are off by default and the toggle is saved on the device. The arena uses visual and text feedback, and rank promotions respect reduced motion and can be dismissed with the keyboard. [Match offer](../src/components/RankedOfferPanel.tsx) · [Online arena](../src/components/OnlineBattleArena.tsx)

Results use the saved RP and wallet snapshots, even if a player earned or spent MC during a match. Older wallet amounts are displayed only when backed by ledger entries. Net MC remains the recorded match change. Completed round review is scoped to participants and loads on demand. Forfeits and cancellations can expose only previously locked rounds. Private results offer a rematch after a completed game, and private and training results carry no economy fields. [Presentation migration](../supabase/migrations/20261203006000_add_battle_presentation.sql) · [Online results](../src/components/OnlineBattleResult.tsx)

Local Chromium checks exercised the lobby, offer, arena, result and review in desktop light mode and mobile dark mode with reduced motion. They checked keyboard focus, the saved sound setting and the standalone PWA manifest. PostgreSQL integration checks covered winner and loser snapshots, zero wagers, private results and review access. The upgrade check preserved wallet and ledger data and recovered historical snapshots where the ledger supported them. [Battle page tests](../tests/pages/BattlePage.test.tsx) · [Round integration tests](../tests/db/synchronized_battle.sql) · [Wager integration tests](../tests/db/ranked_wagers.sql)

### Phase 13 implementation

The leaderboard shows placed players in descending RP order, with player ID as the tie-breaker. The signed-in player’s statistics and position load independently from the visible page. Win rate divides wins by all rated outcomes, including draws and forfeits. The highest RP includes placement matches, and the highest achieved badge uses results from the fifth completed placement onward. Net ranked coins use settled wagers, including surviving coin ledger records where the room was deleted. [Standings migration](../supabase/migrations/20261203007000_add_battle_standings_and_filtered_history.sql)

Battle history applies the selected mode and result before paging, including forfeits in wins and losses. It displays saved scores, available RP and MC changes, and local timestamps. Legacy matches have their own label and show MC changes when room-linked ledger entries verify the net amount. Private outcomes stay out of ranked statistics, and training results remain local to the training session. [Battle records interface](../src/components/BattleRecords.tsx)

The PostgreSQL suite covers tied and unplaced players, zero-match statistics, cross-account isolation, open wagers, filtered pages and legacy history. The upgrade replay preserved existing ranked outcomes, wallets, and legacy records. Chromium checks covered standings, pagination and combined history filters in desktop light mode and mobile dark mode. [Database records tests](../tests/db/battle_records.sql) · [Battle page tests](../tests/pages/BattlePage.test.tsx)

### Phase sequence

| Phase | Scope and verification checkpoint |
| --- | --- |
| 0 | Audit, full baseline suite and this plan. |
| 1 | Implement typed modes, state transitions and the guarded database lifecycle. Verify mode invariants and terminal-state rejection. |
| 2 | Keep MC on the existing ledger, introduce RP initialization and rank tiers, build `RankBadge`, and test placement thresholds. |
| 3 | Implement Elo, offer snapshots and rating history. Check expected values, symmetric rounding, and RP conservation. |
| 4 | Add offer wager previews, affordability and settlement escrow. Check zero balances, concurrent reservations, refund idempotency and atomic rollback. |
| 5 | Rebalance learning rewards and implement first-correct claims, completed exam validation, goals, and streaks. Check Tokyo date boundaries, legacy data, and concurrency. |
| 6 | Implement one-click ranked queueing, rating windows, bilateral acceptance, requeueing and timeout choices. Exercise competing sessions and cancellation races. |
| 7 | Add expiring host-only private codes, settings, readiness, and rematches. Test guest join races, scope and code invalidation. |
| 8 | Add realistic computer response delays and post-match review to standalone training. Verify the three difficulty levels and isolation from ranked and economy operations. |
| 9 | Implement synchronized rounds, current-question payloads, deadlines and authoritative results. Check conflicting retries, future submissions, and delayed clients. |
| 10 | Restore competitive sessions on reconnect and implement forfeit, abandonment, and unattended recovery. Test races between results, expiry, and recovery. |
| 11 | Complete RLS, grants, RPC boundary reviews, indices, and atomic-settlement integration tests, including old-client compatibility. |
| 12 | Build the Battle lobby, offer, arena, review, results, promotion, and sound controls. Verify dark/light themes, mobile/PWA behavior, and accessibility. |
| 13 | Add paginated RP leaderboard, player statistics and filtered history. Check tie ordering, placement exclusion and legacy display. |
| 14 | Add the cosmetic shop, inventory, and equipment. Verify purchases, equipment ownership, and existing avatar support. |
| 15 | Add request limits, repeated pair tracking, and integrity flags. Validate concurrent requests and avoid treating a single timing signal as proof of abuse. |
| 16 | Add admin settings and monitoring. Verify access, input validation, and immutability of configuration snapshots. |
| 17 | Finish English, Japanese, and Vietnamese catalogs, settings/help, and first-login guidance. Review each locale across player and admin flows. |
| 18 | Execute unit, integration, concurrent multi-user, E2E and non-battle regression suites. Use independent authenticated sessions and a third account without access for permission checks. |
| 19 | Verify branch/database parity, migration replay and representative upgrades, staging isolation, old-client behavior, legacy draining, and rollback. |
| 20 | Run typecheck, lint, Vitest, coverage, build, database integration and E2E. Update README and deliver architecture, economy, security, testing, deployment and verification documentation. |

### Main code touchpoints

- Battle flow and shared UI build on `BattlePage`, battle domain types, the existing `App` route and redirector, and `battleActivity`/`battleRanking`. Split new lobby, offer, arena and results behavior into focused components as those phases land. Preserve historical battle activity on Home. [BattlePage](../src/pages/BattlePage.tsx) · [App](../src/App.tsx) · [HomePage](../src/pages/HomePage.tsx) · [Battle activity](../src/lib/battleActivity.ts) · [Ranking client](../src/lib/battleRanking.ts)
- Keep the balance and history API in `points.ts`. Update Header, practice, mock exams and admin settings for authoritative reward results and localized MC labels. Preserve existing auth and demo entry points. [Points](../src/lib/points.ts) · [Header](../src/components/Header.tsx) · [PracticeQuestionPage](../src/pages/PracticeQuestionPage.tsx) · [MockExamPage](../src/pages/MockExamPage.tsx) · [Admin stats and point settings](../src/components/admin/tabs/StatsTab.tsx)
- Extend the help, onboarding and localization paths. Keep battle notifications tied to server state if integrated with the existing app notification provider. [SettingsPage](../src/pages/SettingsPage.tsx) · [FirstLoginGuide](../src/components/FirstLoginGuide.tsx) · [NotificationContext](../src/contexts/NotificationContext.tsx) · [English](../src/i18n/locales/en.ts) · [Japanese](../src/i18n/locales/ja.ts) · [Vietnamese](../src/i18n/locales/vi.ts)

## Migration and rollout strategy

1. Append new timestamped migrations in dependency order. Start with additive mode/state storage and a disabled database flag, then introduce guarded RPCs and projections. Keep historical migrations and legacy match data intact. Preserve point balances and initialize independent ratings idempotently.
2. Replay from an empty isolated Supabase database using controlled fixtures. Upgrade a representative schema with users, old ledger entries, and waiting, active and completed legacy matches. Compare balances and ledger totals before and after migration. Exercise trials with old and new frontend clients and verify direct table grants, function execution grants, RLS, and Realtime publication exposure.
3. Compare the release refs and each deployed database’s migration history. Check production and pre-production project identifiers and confirm isolation before using pre-production for database changes. Keep production changes subject to explicit approval.
4. Ship compatible backend and frontend with new admissions disabled. Before switching, disable legacy wagering admissions across both RPC overloads, joins and queue pairing. Let existing matches finish or apply a deterministic legacy resolution/refund policy using authoritative room and ledger evidence. Review unresolved or ambiguous holds before switching. Keep legacy history readable with legacy labels.
5. Enable scheduled expiry and verify it handles rooms, offers, deadlines, presence, and escrow without an open browser. Then enable V3 admission with the server flag. Check queue health, active room/offer counts, settlement failures, and held balance totals. Build rollback around disabling new admissions and allowing already accepted matches to settle or receive recorded refunds. Preserve committed RP, ledger and history throughout rollback.
