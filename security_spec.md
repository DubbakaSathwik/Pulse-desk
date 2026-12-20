# Pulse Desk Security Specification

## 1. Data Invariants
1. Only the single verified Google account (`dubbakasathwik@gmail.com` with `email_verified == true`) may read, list, create, update, or delete any document.
2. Every document under `/users/{userId}`, `/users/{userId}/devices/{deviceId}`, and `/users/{userId}/events/{eventId}` MUST have `ownerId == request.auth.uid == userId`.
3. `createdAt` is immutable and MUST equal `request.time` on creation; `updatedAt` MUST equal `request.time` on both create and update.
4. All document IDs (`userId`, `deviceId`, `eventId`) MUST match `^[a-zA-Z0-9_\\-]+$` and be `<= 128` characters.
5. No shadow/unknown fields are allowed on create (`keys().hasOnly(...)`) or update (`diff().affectedKeys().hasOnly(...)`).
6. Every string field enforces strict `.size()` bounds matching `firebase-blueprint.json`.

## 2. The "Dirty Dozen" Attack Payloads (All Must Fail with PERMISSION_DENIED)
1. **Other Google Account Read**: `{ auth: { uid: 'attacker1', token: { email: 'other@gmail.com', email_verified: true } } }` reading `/users/owner1`.
2. **Email Spoofing (Unverified)**: `{ auth: { uid: 'spoof1', token: { email: 'dubbakasathwik@gmail.com', email_verified: false } } }` reading `/users/spoof1`.
3. **Unauthenticated Write**: `{ auth: null }` creating `/users/anon/devices/dev1`.
4. **UID Path Mismatch**: Owner creates `/users/otherUid/devices/dev1` where `userId != request.auth.uid`.
5. **Owner Spoofing in Payload**: Owner creates `/users/ownerUid/devices/dev1` with `ownerId: 'someoneElse'`.
6. **Shadow / Ghost Field**: Owner creates profile with extra field `isAdmin: true`.
7. **Shadow Update**: Owner updates device with extra field `extraRole: 'super'`.
8. **ID Poisoning**: Owner writes `/users/ownerUid/devices/${'a'.repeat(200)}` or ID containing `$` / `/`.
9. **Value Poisoning (Oversized Token)**: Owner writes `fcmToken: 'x'.repeat(1000)` exceeding `maxLength: 512`.
10. **Client Timestamp Tampering**: Owner creates event with `createdAt` set to a forged past date instead of `request.time`.
11. **Immutable Field Modification**: Owner updates `ownerId` or `createdAt` on an existing event.
12. **Blanket List Query Scraping**: Non-owner runs `list` on `/users/ownerUid/events` or `/users/ownerUid/devices`.
