/**
 * Start-up: the Node work (the scheduled batch's tick, work picked up after a restart, the
 * background passes) is in instrumentation-node.ts.
 *
 * Important: keep this file free of direct imports of nodemailer / server-storage graphs — Next's
 * instrumentation compile can otherwise try to resolve Node builtins (`stream`, `fs`, …) in a
 * browser-like context.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { registerNode } = await import('./instrumentation-node');
    await registerNode();
  }
}
