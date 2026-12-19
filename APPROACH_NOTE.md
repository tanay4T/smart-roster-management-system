# Approach Note & Submission Checklist

## 2–3 Sentence Approach Note (for Email Body)

Smart Roster separates each D2C brand's operating calendar (when coverage is required) from each employee's schedule (when they work or rest), modeled with a many-to-many assignment graph across 33 employees, 25 brands, and 41 processes. It uses a deterministic greedy generator with 30 seeded restarts, 6-day cross-month carry-in, and a comp-off credit ledger, paired with an independent validator that hard-blocks publishing while any coverage or rest error remains. Post-generation changes (leaves, manual edits, applied suggestions) are stored as an ordered, replayable change log on top of the base roster with optimistic locking (`409`), audit history, and a read-only what-if simulator so managers always keep control.

---

## Submission Email Template

- **To:** `ozair.shaikh@datastraw.in`, `aryan.jaiswal@datastraw.in`
- **CC:** Verify the full domain for `talent@datastraw` from the PDF (likely `talent@datastraw.in`) before sending.
- **Subject:** `Smart Roster Management System Assignment - [Your Full Name]`

```text
Hi Ozair and Aryan,

Please find my submission for the Smart Roster Management System assignment below:

- Live Application URL: [https://your-app.vercel.app]
- Login Credentials: None (public demo preloaded with Dec 2026 PUBLISHED + Jan 2027 DRAFT + Reset Demo Data button)
- GitHub Repository: https://github.com/tanay4T/smart-roster-management-system
- LinkedIn Profile: [https://www.linkedin.com/in/your-profile]
- Demo Video (2 min): [https://www.loom.com/share/...]

Approach Note:
Smart Roster separates each D2C brand's operating calendar (when coverage is required) from each employee's schedule (when they work or rest), modeled with a many-to-many assignment graph across 33 employees, 25 brands, and 41 processes. It uses a deterministic greedy generator with 30 seeded restarts, 6-day cross-month carry-in, and a comp-off credit ledger, paired with an independent validator that hard-blocks publishing while any coverage or rest error remains. Post-generation changes (leaves, manual edits, applied suggestions) are stored as an ordered, replayable change log on top of the base roster with optimistic locking (409), audit history, and a read-only what-if simulator so managers always keep control.

Best regards,
[Your Full Name]
```

---

## Final Pre-Submission Checklist

- [ ] Deploy Edge Functions to Supabase: `npx supabase functions deploy generate validate apply-change whatif explain reset-demo`
- [ ] Set Supabase Edge Function secrets (`N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET`, `ANTHROPIC_API_KEY` if using optional extras)
- [ ] Connect GitHub repo to Vercel, add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_FUNCTIONS_URL`, and deploy
- [ ] Test live Vercel URL in a private window (deep link refresh on `/roster?month=2027-01&view=brand&filter=b01`)
- [ ] Verify publish is blocked with errors, then succeeds after clearing them
- [ ] Verify **Reset Demo Data** restores `2026-12` (`PUBLISHED`) + `2027-01` (`DRAFT` with 8 gaps)
- [ ] Record 2-minute demo video and confirm link plays logged out
- [ ] Confirm GitHub repo is public and LinkedIn profile is publicly accessible
- [ ] Activate n8n daily keep-alive cron (`n8n/supabase-keepalive.json`) so Supabase free tier stays awake
- [ ] Replace placeholder links in `README.md` and send email
