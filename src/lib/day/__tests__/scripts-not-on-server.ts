/**
 * For a test's stand-in server that keeps no scripts: a Short is written only once the server was
 * asked for its script (short-asks-server.ts), and an answer that says nothing isn't one.
 * Null for any other request.
 */
export function scriptsNotOnServer(
  input: string | URL | Request,
  init?: RequestInit
): Response | null {
  const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
  if (url.pathname !== '/api/scene-scripts' || (init?.method ?? 'GET').toUpperCase() !== 'GET')
    return null;
  return url.searchParams.get('id')
    ? Response.json({ error: 'No such script.' }, { status: 404 })
    : Response.json({ scripts: [], removedAt: {} });
}
