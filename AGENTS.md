# Agent notes

## Platform priority: mobile Android first

The Android app (Capacitor, `android/`) on phones is by far the most important platform. Optimize every change for it:

- Design and test for portrait phone screens first (e.g. 360×640 and 390×844), then landscape phones; desktop comes last.
- Touch only: no reliance on hover, keyboard shortcuts or precise pointers. Keep tap targets comfortably large.
- Space is tight: keep text short, put the most important line first, and make sure nothing essential is clipped or hidden behind overlays.
- Keep performance smooth on mid-range Android devices (canvas rendering, animations, bundle size).
- When verifying UI changes, take phone-sized screenshots before desktop ones.

## Checks

- `bun test`
- `bun run typecheck`
- `bun run ranked:check` (CI). After changing game rules, regenerate `supabase/functions/ib-ranked/referee.js` with `bun run ranked:bundle` and commit it.
