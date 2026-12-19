# WeCheck — Shared Group Checklist

A collaborative link and task checklist tracker built with **Supabase Auth**, **Postgres + Row Level Security**, **Supabase Realtime**, and **Tailwind CSS**.

Live app: [wecheck-two.vercel.app](https://wecheck-two.vercel.app)

## Features

- **Email + Password Auth (`Sign in` / `Create account` / `Forgot password?`):** Verified signup via Supabase Auth, duplicate-signup detection with quick switch to Sign in, and PKCE `PASSWORD_RECOVERY` reset flow.
- **Checklists Hub (`Your checklists`):** View all checklists you belong to, create new checklists with optional member email invites, copy invite links, or start cleanly with an empty state.
- **Shared Links & Real-Time Completion Tracking:** Add `http://`/`https://` links and notes; every member toggles their own completion checkbox (`Done` / `Pending`) so the whole group sees who finished what in real time.
- **Per-User Progress Boxes (`0–500` chars):** Separate from the completion checkbox, each member has their own progress note box on every item to share what they are working on or how far along they are.
- **Creator Controls & Member Opt-Out:** Only the checklist creator can edit the checklist name or delete the checklist (requiring login password confirmation); other members can only opt out (cleaning up their membership and per-list completions/progress).

## Database Migrations

- `supabase/migrations/20261219000001_initial_tally_schema.sql` — `profiles`, `lists`, `list_members`, `items`, `item_completions`, RLS policies, triggers, and Realtime publication.
- `supabase/migrations/20261219000002_creator_delete_and_member_opt_out.sql` — Creator-only delete vs. non-creator opt-out RLS and leave cleanup trigger.
- `supabase/migrations/20261219000003_item_user_progress.sql` — `item_progress` table (`500` chars max), RLS policies, and Realtime updates.

## Run Locally

1. Copy `.env.example` to `.env` and fill in your Supabase URL and publishable key:
   ```env
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_key_here
   ```
2. Install, build, and start:
   ```bash
   npm install
   npm run build
   npm start
   ```
3. Run tests:
   ```bash
   npm test
   ```
