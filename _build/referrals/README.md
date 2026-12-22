# Referrals

Private board at https://jobenilagan.com/referrals/ where invited friends post jobs and internships, and invited students apply, ask questions, and post what they are looking for.

- Pages: `/referrals/` (plain HTML, CSS and JavaScript, no build step).
- API: the `referrals` edge function in Supabase project `sdezvgwldlojltmbawil`. Source is in `function/`. The deployed function is one line that imports `function/index.ts` from this repository at a fixed commit, so a change needs a push and then a redeploy with the new commit. JWT verification is off, because the function checks its own sessions.
- Data: the `referrals` schema (`schema.sql`). The REST API does not expose it.
- Sign-in: Google. The function verifies the Google ID token and issues its own session, so users never enter the project's Supabase Auth, which only accepts Ateneo accounts. The client ID is in `referrals.settings.google_client_id`.
- Sign-in by code: for people whose school or company blocks Google sign-in for outside apps (Ateneo does). Codes last 15 minutes, 5 tries each.
- Email: the function queues it in `referrals.mail_queue`. The Apps Script in `mailer/`, in the owner's Gmail, collects and sends it. The script checks every minute, so codes arrive quickly. It identifies itself with a Google ID token, checked against `mail_sender` and `mail_client_id` in `referrals.settings`. A personal Gmail account can send to 100 recipients a day this way; personal messages go before announcements, and the rest waits. Set `mail_enabled` to false to stop.
- Student access: invitation only while `referrals.settings.student_invite_only` is true. Admins change it on the People page.
