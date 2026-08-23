import { publicError } from "../../shared/github-api.mjs";

export function jsonError(error: unknown): Response {
  const safe = publicError(error);
  return Response.json(
    { error: { code: safe.code, message: safe.message } },
    { status: safe.status },
  );
}

export function notConnected(): Response {
  return Response.json(
    {
      error: {
        code: "not_connected",
        message: "Connect GitHub to continue.",
      },
    },
    { status: 401 },
  );
}

export function invalidOrigin(): Response {
  return Response.json(
    {
      error: {
        code: "invalid_origin",
        message: "The request origin was rejected.",
      },
    },
    { status: 403 },
  );
}

export function invalidRequest(): Response {
  return Response.json(
    {
      error: {
        code: "invalid_request",
        message: "The request body was invalid or too large.",
      },
    },
    { status: 400 },
  );
}

export type ParsedJsonBody =
  | { ok: true; value: unknown }
  | { ok: false };

export async function parseJsonBody(
  request: Request,
  maxBytes: number,
): Promise<ParsedJsonBody> {
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await request.body?.cancel().catch(() => {});
    return { ok: false };
  }
  if (!request.body) return { ok: false };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return {
      ok: true,
      value: JSON.parse(new TextDecoder().decode(bytes)),
    };
  } catch {
    return { ok: false };
  }
}
