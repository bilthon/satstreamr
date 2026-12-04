import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const exec = promisify(execFile);

// Argument arrays avoid shell interpolation; failures retain stdout/stderr.
export async function run(command: string, args: string[]): Promise<string> {
  const { stdout } = await exec(command, args, {
    cwd: repoRoot, timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

export function payInvoice(invoice: string): Promise<string> {
  return run('bash', ['infra/verify/pay-invoice.sh', invoice]);
}
