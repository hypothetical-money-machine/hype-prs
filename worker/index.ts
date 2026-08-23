/** Cloudflare Worker entry point for the vinext-starter template. */
import {
  DEFAULT_DEVICE_SIZES,
  DEFAULT_IMAGE_SIZES,
  handleImageOptimization,
} from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { GITHUB_SESSION_COOKIE } from "../lib/server/github-cookie";

interface Env {
  ASSETS: {
    fetch(request: Request): Promise<Response>;
  };
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: {
          format: string;
          quality: number;
        }): Promise<{ response(): Response }>;
      };
    };
  };
  GITHUB_DIFF_RATE_LIMITER?: RateLimitBinding;
  GITHUB_INBOX_RATE_LIMITER?: RateLimitBinding;
  GITHUB_REVIEW_RATE_LIMITER?: RateLimitBinding;
}

interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.protocol === "http:" && !isLocalHostname(url.hostname)) {
      url.protocol = "https:";
      return withSecurityHeaders(Response.redirect(url, 308), false, false);
    }

    const rateLimited = await rateLimitResponse(request, env);
    if (rateLimited) {
      return withSecurityHeaders(rateLimited, true, url.protocol === "https:");
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      const response = await handleImageOptimization(
        request,
        {
          fetchAsset: (path) =>
            env.ASSETS.fetch(new Request(new URL(path, request.url))),
          transformImage: async (body, { width, format, quality }) => {
            const result = await env.IMAGES.input(body)
              .transform(width > 0 ? { width } : {})
              .output({ format, quality });
            return result.response();
          },
        },
        allowedWidths,
      );
      return withSecurityHeaders(response, false, url.protocol === "https:");
    }

    return withSecurityHeaders(
      await handler.fetch(request, env, ctx),
      url.pathname.startsWith("/api/github/"),
      url.protocol === "https:",
    );
  },
};

function withSecurityHeaders(
  response: Response,
  privateResponse: boolean,
  secureTransport: boolean,
): Response {
  const headers = new Headers(response.headers);
  if (privateResponse) headers.set("Cache-Control", "no-store");
  if (secureTransport) {
    headers.set("Strict-Transport-Security", "max-age=31536000");
  }
  headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'self'",
      "connect-src 'self'",
      "font-src 'self' data:",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "img-src 'self' data: https://avatars.githubusercontent.com",
      "object-src 'none'",
      "script-src 'self' 'unsafe-inline'",
      "script-src-attr 'none'",
      "style-src 'self' 'unsafe-inline'",
      "worker-src 'self' blob:",
    ].join("; "),
  );
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "::1"
  );
}

async function rateLimitResponse(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  const limiter = rateLimiterForRequest(request, url.pathname, env);
  if (!limiter) return null;

  try {
    const result = await limiter.limit({ key: await rateLimitKey(request) });
    if (result.success) return null;
  } catch (error) {
    console.error(
      JSON.stringify({
        errorName: error instanceof Error ? error.name : "UnknownError",
        event: "github_route_rate_limit_failed",
        route: url.pathname,
      }),
    );
    return null;
  }

  return Response.json(
    {
      error: {
        code: "rate_limited",
        message: "Too many requests. Try again in a minute.",
      },
    },
    {
      headers: { "Retry-After": "60" },
      status: 429,
    },
  );
}

function rateLimiterForRequest(
  request: Request,
  pathname: string,
  env: Env,
): RateLimitBinding | null {
  if (!hasGitHubSessionCookie(request)) return null;
  if (pathname === "/api/github/inbox" && request.method === "GET") {
    return env.GITHUB_INBOX_RATE_LIMITER ?? null;
  }
  if (pathname === "/api/github/diff" && request.method === "POST") {
    return env.GITHUB_DIFF_RATE_LIMITER ?? null;
  }
  if (pathname === "/api/github/review" && request.method === "POST") {
    return env.GITHUB_REVIEW_RATE_LIMITER ?? null;
  }
  return null;
}

function hasGitHubSessionCookie(request: Request): boolean {
  return Boolean(
    request.headers
      .get("cookie")
      ?.split(";")
      .some((cookie) =>
        cookie.trim().startsWith(`${GITHUB_SESSION_COOKIE}=`),
      ),
  );
}

async function rateLimitKey(request: Request): Promise<string> {
  const address = request.headers.get("cf-connecting-ip") ?? "local";
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(address),
  );
  return Array.from(new Uint8Array(digest).slice(0, 16), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export default worker;
