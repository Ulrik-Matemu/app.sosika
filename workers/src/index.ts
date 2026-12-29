import { Hono } from "hono";
import type { Env, Variables } from "./lib/env";
import { HttpError } from "./lib/errors";
import { corsFromEnv } from "./lib/cors";
import { rateLimit } from "./lib/rateLimit";
import { verifyVendorSubscriptionRoutes } from "./routes/verifyVendorSubscription";
import { sendNotificationRoutes } from "./routes/sendNotification";
import { recipeRoutes, runDailyRecipeGenerationJob } from "./routes/recipes";
import { walletRoutes } from "./routes/wallet";
import { reviewRoutes } from "./routes/reviews";
import { menuEmbeddingRoutes } from "./routes/menuEmbeddings";
import { semanticSearchRoutes } from "./routes/semanticSearch";
import { orderRoutes } from "./routes/orders";
import { orderNotificationRoutes } from "./routes/orderNotifications";
import { customerReadRoutes } from "./routes/customerReads";
import { vendorLinkRoutes } from "./routes/vendorLinks";
import { smsWebhookRoutes } from "./routes/smsWebhook";
import { adminRoutes } from "./routes/admin";
import { deliveryRoutes } from "./routes/delivery";
import { locationLinkRoutes } from "./routes/locationLinks";
import { riderInterestRoutes } from "./routes/riderInterest";
import { sweepOrders } from "./scheduled/sweepOrders";
import { cleanupDeliveries, deleteOldInterest } from "./scheduled/cleanupDeliveries";
import { rebuildDay, rollupYesterday } from "./scheduled/rollupMetrics";
import { dbFor } from "./lib/db";
import { eatDay } from "./lib/metrics";
import { checkSmsBalance, heartbeat, recordError } from "./lib/health";
import { reconcilePhotoRewards } from "./scheduled/reconcilePhotoRewards";

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

app.use("*", corsFromEnv());

// Abuse brakes on unauthenticated routes that cost money (Gemini, SMS) or
// write to Firestore. Registered before the routes so they run first.
app.use("/semanticSearchMenuItems", rateLimit("RL_EXPENSIVE", "search"));
app.use("/rollupReview", rateLimit("RL_EXPENSIVE", "review"));
app.use("/orderPlaced", rateLimit("RL_NOTIFY", "placed"));
app.use("/sendSms", rateLimit("RL_NOTIFY", "placed"));
app.use("/orderDeliveryCode", rateLimit("RL_NOTIFY", "code"));
app.use("/sendDeliveryCodeSms", rateLimit("RL_NOTIFY", "codesms"));
app.use("/walletTransactions", rateLimit("RL_NOTIFY", "reads"));
app.use("/photoSubmissionStatus", rateLimit("RL_NOTIFY", "reads"));
// Item delivery: open to people without an account (routes/delivery.ts).
app.use("/delivery/quote", rateLimit("RL_EXPENSIVE", "dquote"));
app.use("/delivery/request", rateLimit("RL_NOTIFY", "drequest"));
app.use("/delivery/interest", rateLimit("RL_NOTIFY", "dinterest"));
// Read on every visit to the home page, and many phones share one IP: a much higher limit.
app.use("/delivery/config", rateLimit("RL_PUBLIC_READ", "dconfig"));
app.use("/delivery/location-link", rateLimit("RL_NOTIFY", "dlink"));
app.use("/delivery/location-link/open", rateLimit("RL_NOTIFY", "dlinkuse"));
app.use("/delivery/location-link/answer", rateLimit("RL_NOTIFY", "dlinkuse"));
app.use("/delivery/location-link/status", rateLimit("RL_EXPENSIVE", "dlinkpoll"));
app.use("/rider-interest", rateLimit("RL_NOTIFY", "rinterest"));
// Vendor link page: requests arrive through the Netlify proxy, so the client
// IP isn't reliable; key the brake on the token instead.
// The admin console: per-IP brake on top of the admin-claim check, in case a
// session is stolen. 30/min is well above what the console itself makes.
app.use("/admin/*", rateLimit("RL_EXPENSIVE", "admin"));
app.use("/v/:token", rateLimit("RL_NOTIFY", "vlink", (c) => c.req.param("token") ?? "none"));
app.use("/v/:token/o.gif", rateLimit("RL_NOTIFY", "vpixel", (c) => c.req.param("token") ?? "none"));

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) }, err.status as 400 | 401 | 403 | 404 | 409 | 429 | 500 | 503);
  }
  console.error("[unhandled]", err);
  const counted = recordError(c.env, `route_${c.req.path.split("/")[1] || "root"}`);
  try {
    c.executionCtx.waitUntil(counted);
  } catch {
    /* no execution context (tests) */
  }
  return c.json({ error: "internal", message: err.message }, 500);
});

app.get("/health", (c) => c.json({ ok: true }));

app.route("/", verifyVendorSubscriptionRoutes);
app.route("/", sendNotificationRoutes);
app.route("/", recipeRoutes);
app.route("/", walletRoutes);
app.route("/", reviewRoutes);
app.route("/", menuEmbeddingRoutes);
app.route("/", semanticSearchRoutes);
app.route("/", orderRoutes);
app.route("/", orderNotificationRoutes);
app.route("/", customerReadRoutes);
app.route("/", vendorLinkRoutes);
app.route("/", smsWebhookRoutes);
app.route("/", deliveryRoutes);
app.route("/", locationLinkRoutes);
app.route("/", riderInterestRoutes);
app.route("/", adminRoutes);

// Not exported: every export of the entry module is treated as a Worker
// entrypoint by workerd, and a plain string export crashes the Worker on boot.
const EVERY_MINUTE = "* * * * *";
const isNightly = (d: Date) => d.getUTCHours() === 21 && d.getUTCMinutes() === 10;

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === EVERY_MINUTE) {
      const now = new Date(event.scheduledTime || Date.now());
      ctx.waitUntil(
        sweepOrders(env, now)
          .then(async (r) => {
            if (r.remind || r.alert_ops || r.expire || r.errors) console.log("[sweepOrders]", JSON.stringify(r));
            if (r.errors) await recordError(env, "sweep_order", r.errors);
            await heartbeat(env, { sweepAt: now, sweepCounts: r });
          })
          .catch(async (e) => {
            console.error("[sweepOrders] failed:", e);
            await recordError(env, "sweep");
          })
      );
      if (now.getUTCMinutes() % 5 === 0) {
        ctx.waitUntil(
          cleanupDeliveries(env, now).then(
            () => undefined,
            async (e) => {
              console.error("[cleanupDeliveries] failed:", e);
              await recordError(env, "delivery_cleanup");
            }
          )
        );
      }
      // Twelve-month retention: hourly, on a minute the cleanup above doesn't use.
      if (now.getUTCMinutes() === 17) {
        ctx.waitUntil(
          deleteOldInterest(env, now).then(
            () => undefined,
            async (e) => {
              console.error("[deleteOldInterest] failed:", e);
              await recordError(env, "delivery_retention");
            }
          )
        );
      }
      // 00:10 EAT (21:10 UTC): finalise yesterday's metrics, check SMS credit.
      if (isNightly(now)) {
        ctx.waitUntil(
          rollupYesterday(env, now)
            .then((r) => heartbeat(env, { rollupAt: now, rollupDay: r.day, rollupOrders: r.orders }))
            .catch(async (e) => {
              console.error("[rollupMetrics] failed:", e);
              await recordError(env, "rollup");
            })
        );
        ctx.waitUntil(checkSmsBalance(env, now).then(() => undefined));
      }
      return;
    }

    // e2e only (scripts/e2e-vendor-links.mjs): roll up today now. Needs the
    // Firestore emulator, so it can never run in production.
    if (event.cron === "e2e-rollup") {
      if (env.FIRESTORE_EMULATOR_HOST) ctx.waitUntil(rebuildDay(dbFor(env), eatDay(new Date())).then(() => undefined));
      return;
    }

    ctx.waitUntil(
      (async () => {
        console.log("[scheduled] Starting daily recipe generation job...");
        const result = await runDailyRecipeGenerationJob(env);
        console.log("[scheduled] Completed recipe job:", JSON.stringify(result));

        console.log("[scheduled] Running photo-reward reconciliation sweep...");
        const reconciliation = await reconcilePhotoRewards(env);
        console.log("[scheduled] Completed reconciliation sweep:", JSON.stringify(reconciliation));
      })()
    );
  },
};
