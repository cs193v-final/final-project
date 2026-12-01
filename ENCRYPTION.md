# ENCRYPTION

Squint uses encryption and hashing to protect stored information. Account-related records include an encrypted username, a username lookup, a password hash, session-token hashes, rate-limit records, IDs, and timestamps.

Encryption can be reversed with the correct key. Hashing is one-way: instead of recovering the original value, the application verifies a supplied value against the stored hash. Hashing does not prevent someone from guessing possible inputs and checking them. Keyed hashes, or HMACs, also require a secret key.

Passwords are hashed with Argon2id in src/auth/crypto.ts. We do not store plaintext passwords or reversibly encrypt them. We use HMAC-SHA256 for username lookups, rate-limit identifiers based on IP addresses, login usernames and login devices, and device tokens. These keyed hashes let the application match or authenticate values without storing the original values in lookup fields.

We use AES-256-GCM for encryption. Each encryption uses a fresh random nonce, so repeated values do not consistently produce the same ciphertext. GCM also produces an authentication tag that lets the application detect tampering and reject values that fail authentication. Encrypted values have a lowercase "v1." prefix identifying the current format.

Each environment has its own master encryption key, DATA_ENCRYPTION_KEY. Production and preview keys are stored in Vercel, while the development key is stored in .env.local. In src/crypto/vault.ts, HKDF-SHA256 derives separate keys for each user and encrypted field. The derivation binds both the user ID and field name, so copying an encrypted value into another user's row or a different encrypted field causes decryption to fail.

There is also a separate secret, RATE_LIMIT_HMAC_KEY. In src/server/ip-key.ts, the game server uses this key to create HMAC-based per-IP rate-limit identifiers. It is required on Vercel preview and production. Outside Vercel, if it is unset, each server process generates its own random key. Login and sign-up IP rate-limit identifiers are an exception: they still use the master-key vault through src/auth/accounts.ts.

Protecting these secrets serves different purposes. DATA_ENCRYPTION_KEY protects encrypted fields and the account-related keyed hashes derived through the vault. RATE_LIMIT_HMAC_KEY protects the game server's separate per-IP rate-limit identifiers. A stolen database alone does not provide the keys needed to decrypt encrypted fields. However, someone who obtains both the master encryption key and the encrypted records could derive the keys needed to decrypt them. The application server has access to the active secrets because it needs them to perform these operations.

We chose server-managed encryption so the server can use protected data without requiring users to enter their passwords each time. Password-derived encryption would have different access and recovery tradeoffs. Our application currently has no password-reset function.

Master-key backups are kept outside the repository. SECRETS.md documents how the keys are managed. Encryption-key rotation is a future plan, and there is currently no rotation script. The version prefix provides a way to distinguish versions later, but does not perform rotation itself. Rotating the encryption key would require a migration that decrypts existing records with the old key and re-encrypts them with the new one.

Session tokens are stored as hashes in the database. The browser holds the original session token in the zo_session cookie. The server receives that token and checks it against the stored hash.

The zo_device cookie contains a device token with an embedded HMAC made using a vault key. That HMAC covers the username, the account's password hash, the token's random part, and the day it was made. At login, the server recomputes the HMAC and compares it with the one in the token. The server does not store the device token or its embedded HMAC. For device-related rate limiting, it stores a keyed hash of the token's random part in rate_limits.

Both zo_session and zo_device use HttpOnly and SameSite=Lax, and receive the same Secure setting. Secure is always enabled on Vercel. Elsewhere, it is enabled only when the request uses HTTPS, allowing local HTTP development.

HttpOnly prevents browser JavaScript from reading these cookies through document.cookie. Secure restricts cookie transmission to HTTPS when enabled, while SameSite=Lax restricts when cookies accompany cross-site requests. HTTPS provides the encryption in transit; the Secure attribute does not encrypt the cookie itself.

Anonymous players also receive a random token in a cookie. In src/server/owner.ts, the database stores only a SHA-256 hash of that token. This lets the server recognize returning anonymous players without storing their original cookie tokens.

In deployment, browser-to-server traffic uses HTTPS. For database connections, src/db/tls.ts checks both DATABASE_URL, used by the application, and DATABASE_URL_UNPOOLED, used by migrations. Non-local database connections must specify sslmode=require, sslmode=verify-ca, or sslmode=verify-full. Localhost connections, including localhost, 127.x.x.x, and ::1, are allowed without TLS for local development and CI.

We encrypt game state so players can keep their progress after refreshing, including players who are not logged in. Timed rounds record timing and guesses, while legacy zoom-out rounds include zoom-out and skip progress. Each game's encryption key is derived from the master key using that game's ID. The server also checks game ownership before allowing access. Encryption protects stored contents, while ownership checks determine who may access a game.

The games table still contains both the legacy plaintext state column and state_encrypted. A database constraint requires exactly one of these columns to be populated per row. New games and subsequent saves write only state_encrypted. The script scripts/encrypt-game-states.ts backfills legacy plaintext rows, but plaintext states can still exist until those rows have been migrated.

Some values remain unencrypted, including record IDs, timestamps, and total scores. In game_rounds, the unencrypted gameplay columns are outcome, points, wrong_guesses, and seconds, which records the round's time. The columns reveal_level_reached, base_points, reveal_penalty, and wrong_guess_penalty are populated only for legacy zoom-out rounds and are left empty for timed rounds. The structural columns game_id, position, puzzle_id, and finished_at are also unencrypted.

These plaintext columns support record relationships, leaderboard sorting, and game-result queries. Wrong-guess counts and legacy reveal progress therefore exist outside the encrypted game state as well. Encrypting the detailed state does not hide these separately stored results and metadata.
