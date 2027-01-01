// Calls Grok through Microsoft Foundry (Entra ID sign-in) or the Grok API (key).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function azureToken() {
  try {
    const { stdout } = await run('az', ['account', 'get-access-token', '--resource',
      'https://ai.azure.com', '--query', 'accessToken', '-o', 'tsv'], { shell: process.platform === 'win32' });
    return stdout.trim();
  } catch {
    throw new Error('Could not get an Azure token. Run "az login" first');
  }
}

export function settingsFrom(env) {
  if (env.AZURE_ENDPOINT || env.DEPLOYMENT_NAME) {
    if (!env.AZURE_ENDPOINT || !env.DEPLOYMENT_NAME) {
      throw new Error('Set both AZURE_ENDPOINT and DEPLOYMENT_NAME');
    }
    const url = new URL(env.AZURE_ENDPOINT);
    if (url.protocol !== 'https:') throw new Error('AZURE_ENDPOINT must start with https://');
    return { url: `${url.origin}/openai/v1/responses`, model: env.DEPLOYMENT_NAME, getToken: azureToken };
  }
  if (env.XAI_API_KEY) {
    return {
      url: 'https://api.x.ai/v1/responses',
      model: env.GROK_MODEL || 'grok-4.7',
      getToken: async () => env.XAI_API_KEY,
    };
  }
  throw new Error('Set AZURE_ENDPOINT and DEPLOYMENT_NAME, or XAI_API_KEY. See .env.example');
}

export async function callGrok(input, settings, { fetchImpl = fetch, sleep = wait, attempts = 4 } = {}) {
  const token = await settings.getToken();
  let last;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let res;
    try {
      res = await fetchImpl(settings.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ model: settings.model, input }),
        signal: AbortSignal.timeout(180_000),
      });
      if (res.ok) {
        const text = ((await res.json()).output ?? [])
          .filter((item) => item.type === 'message')
          .flatMap((item) => item.content ?? [])
          .filter((part) => part.type === 'output_text')
          .map((part) => part.text)
          .join('');
        if (!text) throw new Error('Grok returned no text');
        return text;
      }
    } catch (error) {
      last = error;
      if (attempt < attempts) await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    last = new Error(`Grok returned HTTP ${res.status}`);
    if (res.status !== 429 && res.status < 500) throw last;
    const asked = Number(res.headers.get('retry-after')) * 1000;
    if (attempt < attempts) await sleep(Math.min(asked || 1000 * 2 ** (attempt - 1), 60_000));
  }
  throw last;
}
