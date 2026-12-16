import NextAuth from "next-auth";
import authConfig from "./auth.config";

export const { auth: middleware } = NextAuth(authConfig);

export const config = {
  // Everything except sign in, Auth.js routes, scheduled jobs (they check CRON_SECRET), public share links and static files.
  matcher: ["/((?!login|setup-check|share|api/auth|api/cron|_next/static|_next/image|brand|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)"],
};
