import type { NextRequest } from "next/server";
import { ownerReviewProxy } from "../../../../lib/owner-review";

export const GET = (request: NextRequest) => ownerReviewProxy(request, "GET", "quotes");
export const POST = (request: NextRequest) => ownerReviewProxy(request, "POST", "quotes");
