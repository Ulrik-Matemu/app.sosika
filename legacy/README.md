# Legacy Firebase Cloud Functions (retired)

Everything in `legacy/functions/` has been replaced by the Cloudflare Worker in
`workers/`. It is kept for reference only and is **no longer in `firebase.json`**,
so `firebase deploy` can't redeploy it.

| Legacy function | Worker replacement |
|---|---|
| `verifyVendorSubscription` | `POST /verifyVendorSubscription` (`workers/src/routes/verifyVendorSubscription.ts`) |
| `sendNotification` | `POST /sendNotification` |
| `generateDailyRecipes` (03:00 UTC) | Worker cron `0 3 * * *` → `runDailyRecipeGenerationJob` |
| `triggerDailyRecipeGeneration` | `POST /triggerDailyRecipeGeneration` |
| `onFoodPhotoApproved`, `adminCreditWallet` | `POST /notifyPhotoApproved`, `POST /adminCreditWallet` |
| `onReviewCreated` | `POST /rollupReview` |
| `sendSms` | `POST /orderPlaced` (server-composed) |
| `onMenuItemWrittenEmbed`, `semanticSearchMenuItems` | `POST /reembedMenuItem`, `POST /semanticSearchMenuItems` |

As of 2026-11-28 four of these were still deployed on `sosika-6442a`. Delete them
with (M0 in `docs/infrastructure-plan.md`):

```bash
firebase functions:delete generateDailyRecipes triggerDailyRecipeGeneration \
  sendNotification verifyVendorSubscription --project sosika-6442a
```

The one-off admin scripts that used to live in `functions/scripts/` are now in
`scripts/`.
