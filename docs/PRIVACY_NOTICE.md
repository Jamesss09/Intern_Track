# InternTrack Pilot Privacy Notice

InternTrack stores the information needed to manage an OJT logbook: account
email, student profile fields, placement details, attendance entries, notes, and
an optional profile photo.

## Where data is stored

- Supabase Auth stores account identity and sessions.
- Supabase PostgreSQL is the authoritative cloud record.
- A local SQLite cache and local avatar file keep the app usable offline.
- Authentication email is delivered by the SMTP provider configured by the
  project owner.

Access controls restrict cloud rows and avatar objects to the authenticated
owner. The app contains only a public Supabase publishable key; it does not
contain a database password or service-role key.

## Diagnostics

The app does not include advertising or behavioral tracking. The Pilot
diagnostics screen creates a report only when the tester chooses to share it. The
report contains app/build, platform, local schema, and synchronization health. It
excludes names, emails, account identifiers, photos, companies, notes, and
attendance content.

If third-party crash reporting is enabled later, this notice must be updated
before collection starts and the configured data-scrubbing rules must be
reviewed.

## Account deletion

The Delete Account action removes the authenticated Auth account and cascades
through its cloud profile, placements, records, and owned avatar data, then
removes the local cache. Deletion is permanent. Testers should export any OJT PDF
they need before deleting an account.

## Pilot use

Pilot data should be limited to what is necessary for testing. Testers should
not enter confidential employer information in free-text notes. Access to the
Supabase and Expo project dashboards should be limited to the pilot team and
protected with multi-factor authentication.
