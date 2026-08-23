import { loadPullDiffWithToken } from "@/shared/github-api.mjs";
import {
  assertSameOrigin,
  readGitHubSession,
} from "@/lib/server/github-session";
import {
  invalidOrigin,
  invalidRequest,
  jsonError,
  notConnected,
  parseJsonBody,
} from "@/lib/server/responses";

export const dynamic = "force-dynamic";
const MAX_DIFF_REQUEST_BYTES = 4 * 1024;

export async function POST(request: Request) {
  if (!assertSameOrigin(request)) return invalidOrigin();

  try {
    const session = await readGitHubSession();
    if (!session) return notConnected();

    const parsed = await parseJsonBody(request, MAX_DIFF_REQUEST_BYTES);
    if (!parsed.ok) return invalidRequest();

    return Response.json(
      await loadPullDiffWithToken(
        session.tokenSet.accessToken,
        parsed.value,
        request.signal,
      ),
    );
  } catch (error) {
    return jsonError(error);
  }
}
