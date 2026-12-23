import express from "express";
import { createServer as createViteServer } from "vite";
import { Resend } from "resend";
import path from "path";
import { fileURLToPath } from "url";

import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_ROLES = new Set(["technician", "dispatcher", "manager"]);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const ORG_CODE_REGEX = /^[A-Z0-9_-]{2,32}$/;

const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 15;
const rateLimitBuckets = new Map<string, number[]>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n\0]+/g, " ").trim();
}

function isRateLimited(key: string): boolean {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;
  const timestamps = (rateLimitBuckets.get(key) || []).filter((t) => t > windowStart);

  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    rateLimitBuckets.set(key, timestamps);
    return true;
  }

  timestamps.push(now);
  rateLimitBuckets.set(key, timestamps);

  // Opportunistic pruning to keep memory bounded
  if (rateLimitBuckets.size > 500) {
    for (const [bucketKey, bucketTimes] of rateLimitBuckets.entries()) {
      const fresh = bucketTimes.filter((t) => t > windowStart);
      if (fresh.length === 0) {
        rateLimitBuckets.delete(bucketKey);
      } else {
        rateLimitBuckets.set(bucketKey, fresh);
      }
    }
  }

  return false;
}

function loadFirebaseApiKey(): string | null {
  try {
    const configPath = path.join(process.cwd(), "firebase-applet-config.json");
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw);
    return typeof parsed?.apiKey === "string" && parsed.apiKey.length > 0 ? parsed.apiKey : null;
  } catch {
    return null;
  }
}

async function verifyBearerToken(
  authHeader: string | undefined,
  apiKey: string | null
): Promise<{ uid: string; email?: string; emailVerified?: boolean } | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ") || !apiKey) {
    return null;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) {
    return null;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
        signal: controller.signal,
      }
    );
    if (!resp.ok) return null;
    const payload = (await resp.json()) as {
      users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
    };
    const user = payload?.users?.[0];
    if (!user?.localId) return null;
    return {
      uid: user.localId,
      email: user.email,
      emailVerified: user.emailVerified,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function startServer() {
  const app = express();
  const PORT = 3000;
  const firebaseApiKey = loadFirebaseApiKey();

  app.disable("x-powered-by");
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("Permissions-Policy", "camera=(self), geolocation=(self), microphone=()");
    next();
  });

  app.use(express.json({ limit: "64kb" }));

  // Initialize Resend lazily
  let resend: Resend | null = null;
  const getResend = () => {
    if (!resend) {
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) {
        throw new Error("Email delivery is not configured on this server.");
      }
      resend = new Resend(apiKey);
    }
    return resend;
  };

  // API Routes
  app.post("/api/send-invite", async (req, res) => {
    const verifiedUser = await verifyBearerToken(req.headers.authorization, firebaseApiKey);
    if (!verifiedUser) {
      return res.status(401).json({ error: "Authentication required to send invitations." });
    }

    const clientIp = req.ip || req.socket.remoteAddress || "unknown";
    if (isRateLimited(`uid:${verifiedUser.uid}`) || isRateLimited(`ip:${clientIp}`)) {
      return res.status(429).json({ error: "Too many invitation requests. Please wait a few minutes and try again." });
    }

    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const rawRole = typeof req.body?.role === "string" ? req.body.role.trim().toLowerCase() : "";
    const rawOrgCode = typeof req.body?.orgCode === "string" ? req.body.orgCode.trim().toUpperCase() : "";
    const rawInviterName = typeof req.body?.inviterName === "string" ? sanitizeHeaderValue(req.body.inviterName).slice(0, 100) : "A team member";

    if (!rawEmail || rawEmail.length > 254 || !EMAIL_REGEX.test(rawEmail)) {
      return res.status(400).json({ error: "Please provide a valid recipient email address." });
    }
    if (!ALLOWED_ROLES.has(rawRole)) {
      return res.status(400).json({ error: "Invalid role specified." });
    }
    if (!ORG_CODE_REGEX.test(rawOrgCode)) {
      return res.status(400).json({ error: "Invalid organization code." });
    }

    const safeInviterName = escapeHtml(rawInviterName || "A team member");
    const safeOrgCode = escapeHtml(rawOrgCode);
    const safeRole = escapeHtml(rawRole);
    const safeSubjectOrgCode = sanitizeHeaderValue(rawOrgCode);

    try {
      const mailer = getResend();
      const { data, error } = await mailer.emails.send({
        from: "Field Tech <onboarding@resend.dev>",
        to: [rawEmail],
        subject: `Invitation to join ${safeSubjectOrgCode} on Field Tech`,
        html: `
          <div style="font-family: sans-serif; padding: 20px; color: #171717;">
            <h1 style="font-size: 24px; font-weight: bold;">You're Invited!</h1>
            <p>${safeInviterName} has invited you to join their organization <strong>${safeOrgCode}</strong> as a <strong>${safeRole}</strong>.</p>
            <div style="background-color: #f5f5f5; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p style="margin: 0; font-size: 14px; color: #737373;">Organization Code:</p>
              <p style="margin: 5px 0 0 0; font-size: 24px; font-weight: bold; letter-spacing: 2px;">${safeOrgCode}</p>
            </div>
            <p>To get started, log in to Field Tech and enter the code above when prompted.</p>
            <hr style="border: 0; border-top: 1px solid #e5e5e5; margin: 20px 0;" />
            <p style="font-size: 12px; color: #a3a3a3;">This is an automated invitation from Field Tech.</p>
          </div>
        `,
      });

      if (error) {
        console.error("Resend Error:", error.name || "unknown");
        if (error.name === "validation_error") {
          return res.status(400).json({
            error: "Email could not be delivered in test mode. Verify your sender domain or invite your account email.",
          });
        }
        return res.status(400).json({ error: "Failed to deliver invitation email." });
      }

      return res.json({ success: true, id: data?.id });
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : "Failed to send email";
      console.error("Invite email error:", msg);
      return res.status(500).json({
        error: msg.includes("not configured") ? msg : "Failed to send invitation email.",
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
