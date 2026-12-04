import { expect } from '@playwright/test';
import { run } from './stack';

export default async function globalSetup() {
  console.log(await run('bash', ['infra/verify/doctor.sh']));
  const bitcoin = ['exec', 'satstreamr-verify-bitcoind', 'bitcoin-cli',
    '-regtest', '-rpcuser=regtest', '-rpcpassword=regtest'];
  const address = (await run('docker', [...bitcoin, 'getnewaddress'])).trim();
  await run('docker', [...bitcoin, 'generatetoaddress', '1', address]);
  for (const node of ['mint', 'customer']) {
    await expect.poll(async () => {
      const info = await run('docker', ['exec', `satstreamr-verify-lnd-${node}`,
        'lncli', '--network=regtest', 'getinfo']);
      return JSON.parse(info).synced_to_chain;
    }, { timeout: 30_000, message: `lnd-${node} must sync after mining` }).toBe(true);
  }
}
