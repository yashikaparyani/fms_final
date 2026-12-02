// ─── Session tokens ───────────────────────────────────────────────────────────
// A session should last as long as somebody keeps using the app. Carriers were
// being signed out every 30 days, and the mobile app reported the dead token as
// "Couldn't reach the server" — so whole batches of carriers onboarded in the
// same week lost their dashboards on the same day and thought we were down.
//
// Two things keep a working carrier signed in:
//
//  1. Sliding renewal. Once a token is RENEW_AFTER old, the response to any
//     authenticated request carries a fresh one in the X-Renewed-Token header,
//     and the web and mobile clients swap it in. Anyone who opens the app at
//     least once a month never sees a sign-in screen again.
//
//  2. Grace for carriers and drivers. App builds already on phones cannot read
//     that header, so for them an expired token is still accepted (and renewed)
//     as long as it was issued within GRACE_MAX_AGE and the account is active.
//     Staff and admin get no grace: their tokens still end at 30 days unless
//     renewed by use.
//
// Revoking access does not depend on any of this: middleware/auth.js checks the
// account is active on every request.
// ─────────────────────────────────────────────────────────────────────────────
const jwt = require("jsonwebtoken");
const { getJwtSecret } = require("./jwtSecret");

const TOKEN_TTL = "30d";
const DAY_SECONDS = 24 * 60 * 60;
const RENEW_AFTER_SECONDS = 7 * DAY_SECONDS;
const GRACE_MAX_AGE_SECONDS = 365 * DAY_SECONDS;
const GRACE_ROLES = ["fleetOwner", "driver"];

const RENEWED_TOKEN_HEADER = "X-Renewed-Token";

const signSessionToken = (id) =>
  jwt.sign({ id: String(id) }, getJwtSecret(), { expiresIn: TOKEN_TTL });

/**
 * Check a token's signature. An expired but genuine token comes back with
 * `expired: true` so the caller can decide, once it knows the user's role,
 * whether grace applies. Anything forged or malformed throws.
 */
const readSessionToken = (token) => {
  try {
    return { decoded: jwt.verify(token, getJwtSecret()), expired: false };
  } catch (error) {
    if (error.name !== "TokenExpiredError") throw error;
    const decoded = jwt.verify(token, getJwtSecret(), { ignoreExpiration: true });
    return { decoded, expired: true };
  }
};

const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Whether an expired token may still be used by this user. */
const withinGrace = (decoded, user) =>
  GRACE_ROLES.includes(user?.role) &&
  typeof decoded?.iat === "number" &&
  nowSeconds() - decoded.iat <= GRACE_MAX_AGE_SECONDS;

/** Whether a token that is still accepted should be swapped for a fresh one. */
const shouldRenew = (decoded, expired) =>
  expired ||
  typeof decoded?.iat !== "number" ||
  nowSeconds() - decoded.iat >= RENEW_AFTER_SECONDS;

/** Hand the client a fresh token on this response. */
const attachRenewedToken = (res, user) => {
  res.set(RENEWED_TOKEN_HEADER, signSessionToken(user._id));
  // Harmless when same-origin; needed for a browser to read it cross-origin.
  res.set("Access-Control-Expose-Headers", RENEWED_TOKEN_HEADER);
};

module.exports = {
  RENEWED_TOKEN_HEADER,
  attachRenewedToken,
  readSessionToken,
  shouldRenew,
  signSessionToken,
  withinGrace,
};
