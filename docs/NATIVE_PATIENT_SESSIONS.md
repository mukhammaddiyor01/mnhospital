# Native patient sessions

The new patient-only session methods in `AuthService` bind an expired or current signed access JWT to the same refresh-session ID before rotation or logout. They reject staff roles and mismatched sessions. Existing browser GraphQL operations and role cookies still call the original methods.

The patient-only HTTP adapter is at `POST /mobile/session/login`, `/refresh`, and `/logout`. It is disabled unless `NATIVE_PATIENT_SESSION_ENABLED=true`. It accepts JSON without cookies, Origin, or query parameters and returns `Cache-Control: no-store`. Login delegates to the existing patient credential service, returns only the verified patient ID and credential pair, and maps invalid credential failures to one generic response. The controller rejects caller-supplied role/patient fields. Refresh and logout require both the refresh credential and previous signed access JWT. The frontend monorepo's `docs/ai/NATIVE_SESSION_DESIGN.md` defines the intended client behavior.

Do not enable this route in production yet. A distributed rate limit, deployment HTTPS check, exact proxy request-size limit, and real API/device verification remain release gates. The route name, flag, missing Origin, and headers do not prove a caller is the mobile app. No staff or social login is supported.

Verification on 2026-11-26: `npm run build:api` passed. The native route, browser cookie, and auth-session Jest suites passed (34 tests total) using an in-memory mock session store; the HTTP suite opened only a local test server. No application database, deployed API, browser UI, or device was used. Next: complete the release gates above before enabling mobile authentication.
