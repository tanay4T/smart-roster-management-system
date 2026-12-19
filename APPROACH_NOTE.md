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

- Application URL: https://smart-roster-management-system-sandy-nine.vercel.app
- Login Credentials: None (public demo preloaded with Dec 2026 PUBLISHED + Jan 2027 DRAFT + Reset Demo Data button)
- GitHub Repository: https://github.com/tanay4T/smart-roster-management-system
- LinkedIn Profile: [https://www.linkedin.com/in/your-profile]

Approach Note:
Smart Roster separates each D2C brand's operating calendar (when coverage is required) from each employee's schedule (when they work or rest), modeled with a many-to-many assignment graph across 33 employees, 25 brands, and 41 processes. It uses a deterministic greedy generator with 30 seeded restarts, 6-day cross-month carry-in, and a comp-off credit ledger, paired with an independent validator that hard-blocks publishing while any coverage or rest error remains. Post-generation changes (leaves, manual edits, applied suggestions) are stored as an ordered, replayable change log on top of the base roster with optimistic locking (409), audit history, and a read-only what-if simulator so managers always keep control.

Best regards,
[Your Full Name]
```
