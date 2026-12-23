import type { NextRequest } from "next/server";
import { proxyOwnerReview } from "../../../../lib/owner-review";

export const GET = (request: NextRequest) => proxyOwnerReview(request, "GET", "owner-accounts");
export const POST = (request: NextRequest) => proxyOwnerReview(request, "POST", "owner-accounts");
