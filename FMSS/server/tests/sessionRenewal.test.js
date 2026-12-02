const request = require("supertest");
const express = require("express");
const jwt = require("jsonwebtoken");
const { connect, closeDatabase, clearDatabase } = require("./setup");
const User = require("../models/User");
const { authenticate } = require("../middleware/auth");
const { getJwtSecret } = require("../utils/jwtSecret");

// A bare route behind the real token check (location resolution is tested elsewhere).
const app = express();
app.get("/me", authenticate, (req, res) => res.json({ email: req.user.email }));

const DAY = 24 * 60 * 60;
const now = () => Math.floor(Date.now() / 1000);

// A token as if it had been issued `ageDays` ago with a 30-day life.
const tokenAged = (id, ageDays, secret = getJwtSecret()) => {
  const iat = now() - ageDays * DAY;
  return jwt.sign({ id: String(id), iat, exp: iat + 30 * DAY }, secret);
};

const makeUser = (role, extra = {}) =>
  User.create({
    firstName: "T",
    lastName: role,
    email: `${role}-${Math.random().toString(36).slice(2)}@test.com`,
    password: "secret123",
    role,
    ...extra,
  });

const call = (token) => request(app).get("/me").set("Authorization", `Bearer ${token}`);

beforeAll(async () => await connect());
afterEach(async () => await clearDatabase());
afterAll(async () => await closeDatabase());

describe("session tokens renew instead of expiring", () => {
  test("a fresh token works and is not renewed", async () => {
    const user = await makeUser("fleetOwner");
    const res = await call(tokenAged(user._id, 1));
    expect(res.status).toBe(200);
    expect(res.headers["x-renewed-token"]).toBeUndefined();
  });

  test("a week-old token works and comes back renewed", async () => {
    const user = await makeUser("staff");
    const res = await call(tokenAged(user._id, 8));
    expect(res.status).toBe(200);

    const renewed = res.headers["x-renewed-token"];
    expect(renewed).toBeTruthy();
    const decoded = jwt.verify(renewed, getJwtSecret());
    expect(decoded.id).toBe(String(user._id));
    expect(decoded.exp - decoded.iat).toBe(30 * DAY);

    // and the renewed token is itself accepted
    expect((await call(renewed)).status).toBe(200);
  });

  test("an expired carrier token still works and is renewed", async () => {
    const user = await makeUser("fleetOwner");
    const res = await call(tokenAged(user._id, 40));
    expect(res.status).toBe(200);
    expect(res.headers["x-renewed-token"]).toBeTruthy();
  });

  test("an expired driver token still works", async () => {
    const user = await makeUser("driver");
    expect((await call(tokenAged(user._id, 40))).status).toBe(200);
  });

  test("an expired staff token is refused as SESSION_EXPIRED", async () => {
    const user = await makeUser("staff");
    const res = await call(tokenAged(user._id, 40));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_EXPIRED");
  });

  test("a carrier token older than a year is refused", async () => {
    const user = await makeUser("fleetOwner");
    const res = await call(tokenAged(user._id, 400));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("SESSION_EXPIRED");
  });

  test("an expired token signed with another secret is refused", async () => {
    const user = await makeUser("fleetOwner");
    const res = await call(tokenAged(user._id, 40, "not-the-secret"));
    expect(res.status).toBe(401);
    expect(res.headers["x-renewed-token"]).toBeUndefined();
  });

  test("a deactivated carrier is refused even with grace", async () => {
    const user = await makeUser("fleetOwner", { isActive: false });
    const res = await call(tokenAged(user._id, 40));
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("ACCOUNT_DEACTIVATED");
  });
});
