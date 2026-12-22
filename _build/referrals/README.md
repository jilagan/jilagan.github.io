# Referrals

Private board at https://jobenilagan.com/referrals/ where invited friends post jobs and internships, and invited students apply, ask questions, and post what they are looking for.

- Pages: `/referrals/` (plain HTML, CSS and JavaScript, no build step).
- API: the `referrals` edge function in Supabase project `sdezvgwldlojltmbawil`. Source is in `function/`. Deploy with JWT verification off, because the function checks its own sessions.
- Data: the `referrals` schema (`schema.sql`). The REST API does not expose it.
- Sign-in: Google. The function verifies the Google ID token and issues its own session, so users never enter the project's Supabase Auth, which only accepts Ateneo accounts. The client ID is in `referrals.settings.google_client_id`.
- Email: off while `referrals.settings.mail_enabled` is false. When on, it sends through the Gmail account in `public.settings`.
- Student access: invitation only while `referrals.settings.student_invite_only` is true. Admins change it on the People page.
