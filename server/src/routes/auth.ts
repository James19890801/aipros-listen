import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { db, type UserRow } from "../lib/db.js";
import {
  createAuthToken, clearSessionCookie, deleteAuthToken, hashPassword, newId,
  requireUser, setSessionCookie, userFromRequest, verifyPassword,
} from "../lib/auth.js";

const localOwnerEmail = "local-owner@tributary.invalid";
const identity = z.object({
  name: z.string().trim().min(1).max(60),
  phone: z.string().trim().min(1).max(64),
});
const attempts = new Map<string, { count: number; start: number }>();

function normalPhone(value: string): string | null {
  const compact = value.replace(/[\s()\-]/g, "");
  if (!/^\+?[0-9]{7,15}$/.test(compact)) return null;
  const digits = compact.replace(/^\+/, "");
  return /^1[3-9][0-9]{9}$/.test(digits) ? "86" + digits : digits;
}

function publicUser(user: UserRow) {
  // The synthetic email only satisfies the upstream schema; no email is used.
  return { id: user.id, email: user.email, name: user.name };
}

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post("/api/auth/local", async (req, reply) => {
    // Phone-only sign-in is deliberately available only on this machine.
    const host = req.headers.host ?? "";
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip) ||
      !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host) ||
      (req.headers.origin && req.headers.origin !== "http://" + host) ||
      req.headers["sec-fetch-site"] === "cross-site") {
      return reply.code(403).send({ error: "此登录方式仅限本机页面使用" });
    }
    const data = identity.safeParse(req.body);
    if (!data.success) return reply.code(400).send({ error: "请填写姓名和电话" });
    const name = data.data.name, phone = normalPhone(data.data.phone);
    if (!phone) return reply.code(400).send({ error: "请输入有效的电话号码" });
    const now = Date.now();
    const previous = attempts.get(req.ip);
    const current = previous && now - previous.start < 60_000
      ? { count: previous.count + 1, start: previous.start } : { count: 1, start: now };
    attempts.set(req.ip, current);
    if (current.count > 12) return reply.code(429).send({ error: "尝试次数过多，请稍等一分钟" });

    let row = db.prepare("SELECT * FROM users WHERE email = ?").get(localOwnerEmail) as UserRow | undefined;
    if (!row) {
      // Keep old workspace ownership intact if the original one-user baseline was already used.
      const existing = db.prepare("SELECT * FROM users ORDER BY created_at LIMIT 2").all() as UserRow[];
      if (existing.length > 1) {
        return reply.code(409).send({ error: "检测到多个旧账号，未自动合并录音。请先确认要保留的本机账号。" });
      }
      const digest = hashPassword("local-phone:" + phone); // no raw phone persisted
      if (existing.length === 1) {
        const old = existing[0];
        row = { ...old, email: localOwnerEmail, name, password_hash: digest };
        db.prepare("UPDATE users SET email=?, name=?, password_hash=? WHERE id=?")
          .run(row.email, name, digest, old.id);
      } else {
        row = { id: newId(), email: localOwnerEmail, name, password_hash: digest, created_at: now };
        db.prepare("INSERT INTO users(id,email,name,password_hash,created_at) VALUES (?,?,?,?,?)")
          .run(row.id, row.email, row.name, row.password_hash, row.created_at);
      }
    } else {
      if (!verifyPassword("local-phone:" + phone, row.password_hash)) {
        return reply.code(401).send({ error: "这台设备已有初次登记的号码，请用原号码进入。" });
      }
      if (row.name !== name) {
        db.prepare("UPDATE users SET name=? WHERE id=?").run(name, row.id);
        row = { ...row, name };
      }
    }
    attempts.delete(req.ip);
    deleteAuthToken(req);
    setSessionCookie(reply, createAuthToken(row.id));
    return { user: publicUser(row) };
  });

  const removed = async (_req: unknown, reply: import("fastify").FastifyReply) =>
    reply.code(410).send({ error: "这台设备已改用姓名和电话登录" });
  app.post("/api/auth/register", removed);
  app.post("/api/auth/login", removed);

  app.post("/api/auth/logout", async (req, reply) => {
    deleteAuthToken(req);
    clearSessionCookie(reply);
    return { ok: true };
  });

  app.get("/api/auth/me", async (req) => {
    const user = userFromRequest(req);
    return { user: user ? publicUser(user) : null };
  });

  app.get("/api/auth/require", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    return { user: publicUser(user) };
  });
}

