"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assertIsAdmin = assertIsAdmin;
const https_1 = require("firebase-functions/v2/https");
/**
 * Guard for callables that must only run for the Sosika admin console.
 * The `admin` custom claim is granted out-of-band via
 * functions/scripts/set-admin-claim.mjs — never by client or function code.
 */
function assertIsAdmin(request) {
    if (!request.auth) {
        throw new https_1.HttpsError("unauthenticated", "You must be signed in to perform this action.");
    }
    if (request.auth.token.admin !== true) {
        throw new https_1.HttpsError("permission-denied", "This action is restricted to Sosika administrators.");
    }
}
//# sourceMappingURL=adminGuard.js.map