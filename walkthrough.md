# Security Summary

**Reviewed Files**: 14 (`server.ts`, `server/db.ts`, `server/domain.ts`, `server/adminRoutes.ts`, `server/services.ts`, `server/domain.test.ts`, `src/api.ts`, `src/types.ts`, `src/App.tsx`, `src/components/AdminDashboard.tsx`, `src/components/AdminOpsPanels.tsx`, `src/components/ProductDetailModal.tsx`, `src/components/LegalPolicyModal.tsx`, `index.html`)  
**Issues Resolved**: 6

### Issues Resolved

| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Spoofed File Uploads | `server.ts` | 1138 | File upload validation checked only filename extensions and client-supplied MIME headers, allowing mismatched executable or HTML content disguised with an image extension. | High | Fixed | Added `verifyUploadMagicBytes` (`server/domain.ts`) inspecting actual file headers (`JPG`, `PNG`, `WEBP`, `PDF`, plain-text printable bytes) and deleting rejected temporary files immediately. |
| Prototype Property Pollution | `server.ts` | 361 | Incoming JSON request bodies did not reject recursive `__proto__`, `constructor`, or `prototype` keys before route handlers inspected fields. | High | Fixed | Added recursive `hasUnsafeObjectKeys` middleware rejecting unsafe property names on every parsed JSON body with HTTP `400`. |
| Missing Multi-Factor Admin Verification | `server.ts` / `server/adminRoutes.ts` | 488 / 1546 | Single-administrator login relied solely on password verification without optional hardware/authenticator second-factor enforcement or backup recovery codes. | Medium | Fixed | Implemented RFC 6238 TOTP MFA (`generateTotpSecret`, `verifyTotpCode`), 6 salted `scrypt` single-use recovery codes, 5-minute MFA challenge tokens (`POST /api/auth/admin/verify-mfa`), and UI setup/verify/disable controls for AMINA MALIK. |
| Unlimited Session Idle Window | `server.ts` | 164 | Authenticated bearer sessions stayed valid up to the 12-hour expiry regardless of inactivity. | Medium | Fixed | Added `last_active_at` tracking on `sessions` and enforced a 30-minute sliding inactivity timeout that revokes idle sessions on next check. |
| Cross-Origin & Header Exposure | `server.ts` | 267 | API routes lacked strict same-origin enforcement and Content-Security-Policy headers. | Medium | Fixed | Added strict `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store`, and same-origin `Origin` checks on `/api/*`. |
| Unthrottled Public Submissions | `server.ts` | 1022 / 1180 | Public order lookup, ticket submission, ticket lookup, and upload endpoints lacked dedicated sliding-window IP rate limits. | Medium | Fixed | Applied per-IP sliding-window rate limiters across checkout, order lookup, support ticket submission/lookup, and file uploads alongside login brute-force lockouts. |

### Safeguards Verified

| Area | File | How It's Protected |
|---|---|---|
| Single-Admin Isolation | `server/db.ts` & `server.ts` | `admins` table enforces `CHECK (id = 1)` locked to `AMINA MALIK`; `/api/auth/admin/register` returns `403`; `requireAdmin` verifies signed HMAC-SHA256 bearer tokens bound to `subjectId === 1` and `role === 'admin'`. |
| Password & Session Security | `server/domain.ts` & `src/api.ts` | Passwords and MFA backup codes use random 16-byte salts with `scrypt` + `timingSafeEqual`; auth tokens are kept strictly in browser memory (never in `localStorage`/`sessionStorage`). |
| Database Queries & Backups | `server/db.ts` & `server/adminRoutes.ts` | All SQL statements use parameterized bindings (`?`) via `node:sqlite`; administrator backups export consistent snapshots via `VACUUM INTO` and unlink temporary files in `finally`. |
| Payment Integrity & Webhooks | `server.ts` & `server/services.ts` | Payment totals are computed strictly server-side from catalog prices and store shipping rules; Stripe webhooks require HMAC signature verification (`STRIPE_WEBHOOK_SECRET`), and no payment is marked paid without server verification or admin COD sign-off. |
| Dependency Supply Chain | `package.json` | Audited full dependency lockfile (`bun audit`): 0 known vulnerabilities across all 268 installed packages. |

---

## PoC Verification

### Spoofed File Upload Rejection

#### Summary
| Field | Value |
|---|---|
| Issue Type | Extension & MIME Spoofing on File Uploads |
| Impact | High |
| Affected File | `server.ts:1138` (`server/domain.ts`) |
| Test Scenario | `POST /api/uploads` multipart form upload naming a fake image (`evil.png`) containing `<script>alert(1)</script>` bytes |

#### How It Was Fixed
After `multer` validates size and extension, the server reads the uploaded file buffer and runs `verifyUploadMagicBytes` to verify true binary magic signatures (`0x89 0x50 0x4E 0x47` for PNG, `0xFF 0xD8 0xFF` for JPEG, `RIFF....WEBP` for WebP, `%PDF-` for PDF). Any spoofed file is unlinked from disk, logged as a security audit event, and rejected with HTTP `400`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Multipart request arrives at `POST /api/uploads` (`server.ts:1124`) | Temporary file saved to staging path |
| 2 | `verifyUploadMagicBytes(fileBuffer, 'evil.png')` checks PNG magic header (`server.ts:1138`) | Returns `{ valid: false, error: 'File content does not match PNG image header.' }` |
| 3 | Uploaded file is deleted via `fs.unlinkSync(req.file.path)` (`server.ts:1140`) and response `400` is returned (`server.ts:1142`) | **Handled Safely** |

#### Conclusion
**Fix Verified** - Spoofed files cannot remain on disk or be served from `/uploads/:filename` because binary file signatures are validated before persistence.

---

### Prototype Property Key Guard

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsafe Object Property Key Injection (`__proto__` / `constructor` / `prototype`) |
| Impact | High |
| Affected File | `server.ts:361` (`server/domain.ts`) |
| Test Scenario | `POST /api/tickets` raw JSON payload containing `{"__proto__": {"polluted": true}, "customerName": "Test", ...}` |

#### How It Was Fixed
Added a recursive key inspection guard (`hasUnsafeObjectKeys`) right after `express.json()` parses JSON payloads, blocking any object key named `__proto__`, `constructor`, or `prototype` at any nesting depth.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Raw JSON payload enters `express.json({ limit: '2mb' })` (`server.ts:358`) | Parsed body passed to middleware |
| 2 | Middleware calls `hasUnsafeObjectKeys(req.body)` (`server.ts:362`) | Detects own property `__proto__` via `Object.getOwnPropertyNames` |
| 3 | Middleware returns HTTP `400` (`server.ts:363`) prior to route execution | **Handled Safely** |

#### Conclusion
**Fix Verified** - Disallowed prototype keys are intercepted globally before reaching any route handler or database layer.

---

### TOTP Multi-Factor Authentication Challenge Enforcement

#### Summary
| Field | Value |
|---|---|
| Issue Type | Two-Factor Bypass Prevention on Admin Authentication |
| Impact | Medium |
| Affected File | `server.ts:478` & `server.ts:503` |
| Test Scenario | Attempting to access `/api/admin/overview` using a `challengeToken` issued after password login while MFA is enabled |

#### How It Was Fixed
When `admins.mfa_enabled = 1`, `POST /api/auth/admin/login` creates a short-lived `admin_mfa_pending` challenge token instead of a full `admin` session. `resolveBearerSession` rejects `admin_mfa_pending` tokens unless `allowMfaPending === true` (permitted solely inside `POST /api/auth/admin/verify-mfa`).

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Password login succeeds when `mfa_enabled === 1` (`server.ts:475`) | Issues 5-minute `admin_mfa_pending` challenge token |
| 2 | Request sent to `GET /api/admin/overview` with `Bearer <challengeToken>` (`server.ts:240`) | `resolveBearerSession(req)` defaults `allowMfaPending = false` and returns `null` (`server.ts:171`) |
| 3 | `requireAdmin` returns HTTP `401` (`server.ts:242`) until `POST /api/auth/admin/verify-mfa` verifies a valid TOTP or backup code | **Handled Safely** |

#### Conclusion
**Fix Verified** - Password-only challenge tokens cannot access any `/api/admin/*` routes before TOTP verification succeeds.

---

### Unauthenticated and Customer-Role Admin Isolation

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role Authorization on Administrative Endpoints |
| Impact | High |
| Affected File | `server.ts:239` & `server/adminRoutes.ts:57` |
| Test Scenario | Calling `GET /api/admin/overview` without credentials and with a valid signed-in customer bearer token |

#### How It Was Fixed
All administrative routes are mounted behind `router.use(requireAdmin)` (`server/adminRoutes.ts:57`), which enforces a valid non-idle session where `role === 'admin'`, `subjectType === 'admin'`, and `subjectId === 1`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Request hits `/api/admin/*` router (`server/adminRoutes.ts:57`) | `requireAdmin` runs first |
| 2 | Unauthenticated request returns `null` session (`server.ts:241`) -> HTTP `401` | Blocked |
| 3 | Customer-authenticated request fails `session.role !== 'admin'` check (`server.ts:245`), records audit entry, and returns HTTP `403` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Neither anonymous callers nor signed-in customers can read or mutate administrative resources.

---

### 30-Minute Session Inactivity Timeout

#### Summary
| Field | Value |
|---|---|
| Issue Type | Stale Authenticated Session Reuse After Inactivity |
| Impact | Medium |
| Affected File | `server.ts:164` |
| Test Scenario | Presenting an authenticated session whose `last_active_at` timestamp is older than 30 minutes |

#### How It Was Fixed
Every authenticated session request checks `Date.now() - Date.parse(sessionRow.last_active_at) > 30 * 60 * 1000`. Expired idle sessions are immediately deleted from SQLite and rejected with HTTP `401`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Session bearer token is looked up in `sessions` (`server.ts:146`) | Retrieves `last_active_at` |
| 2 | Elapsed idle time exceeds `SESSION_IDLE_MS` (`server.ts:165`) | Deletes row (`server.ts:166`) and returns `null` (`server.ts:167`) |
| 3 | Route guard rejects request with HTTP `401` | **Handled Safely** |

#### Conclusion
**Fix Verified** - Inactive sessions are revoked automatically after 30 minutes regardless of remaining absolute token lifetime.
