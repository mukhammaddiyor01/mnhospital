# Native patient sessions

The new patient-only session methods in `AuthService` bind an expired or current signed access JWT to the same refresh-session ID before rotation or logout. They reject staff roles and mismatched sessions. Existing browser GraphQL operations and role cookies still call the original methods.

The HTTP adapter is not yet available. No mobile login should be enabled until the route, request policy, backend tests, and live device checks are finished. The proposed request/response contract and client behavior are in the frontend monorepo's `docs/ai/NATIVE_SESSION_DESIGN.md`.

Verification on 2026-11-26: `npm test -- --runInBand --watchman=false apps/mnhospital-api/src/components/auth/auth-session.spec.ts` passed (22 tests). No application database, deployed API, browser, or device was used. Next: add the patient-only route with strict input and response handling, then test route and browser regressions.
