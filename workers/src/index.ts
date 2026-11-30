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
import { sweepOrders } from "./scheduled/sweepOrders";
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
// Vendor link page: requests arrive through the Netlify proxy, so the client
// IP isn't reliable; key the brake on the token instead.
app.use("/v/:token", rateLimit("RL_NOTIFY", "vlink", (c) => c.req.param("token") ?? "none"));

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message }, err.status as 400 | 401 | 403 | 404 | 409 | 500);
  }
  console.error("[unhandled]", err);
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

// Not exported: every export of the entry module is treated as a Worker
// entrypoint by workerd, and a plain string export crashes the Worker on boot.
const EVERY_MINUTE = "* * * * *";

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    if (event.cron === EVERY_MINUTE) {
      ctx.waitUntil(
        sweepOrders(env)
          .then((r) => {
            if (r.remind || r.alert_ops || r.expire || r.errors) console.log("[sweepOrders]", JSON.stringify(r));
          })
          .catch((e) => console.error("[sweepOrders] failed:", e))
      );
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
