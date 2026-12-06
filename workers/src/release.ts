// ThreatLens release hook
// EAS calls this when a build ends. A successful Android preview build
// asks GitHub to publish its APK as the latest release.

export interface ReleaseEnv {
  EXPO_WEBHOOK_SECRET: string;
  GITHUB_TOKEN: string;
}

const REPO = 'Kishalll/threat-lens';

export default {
  async fetch(request: Request, env: ReleaseEnv): Promise<Response> {
    if (request.method !== 'POST') {
      return reply('Only POST is supported.', 405);
    }

    const body = await request.text();
    const signature = request.headers.get('expo-signature') ?? '';
    if (!(await isSignedByExpo(body, signature, env.EXPO_WEBHOOK_SECRET))) {
      return reply('Bad signature.', 401);
    }

    let build: any;
    try {
      build = JSON.parse(body);
    } catch {
      return reply('Body is not JSON.', 400);
    }
    if (!isPublishable(build)) {
      return reply('Not a finished Android preview build, ignored.', 200);
    }

    const res = await fetch(`https://api.github.com/repos/${REPO}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'threatlens-release',
      },
      body: JSON.stringify({
        event_type: 'preview-build',
        client_payload: {
          buildId: build.id,
          apkUrl: build.artifacts.buildUrl,
          commit: build.metadata.gitCommitHash ?? '',
          dirty: Boolean(build.metadata.isGitWorkingTreeDirty),
          completedAt: build.completedAt ?? '',
        },
      }),
    });

    if (!res.ok) {
      // Non-2xx makes EAS retry the webhook later.
      console.error('GitHub dispatch failed', res.status, await res.text());
      return reply('GitHub refused the dispatch.', 502);
    }
    return reply('Release started.', 202);
  },
};

// EAS signs the raw body: expo-signature = "sha1=" + HMAC-SHA1(secret, body) in hex.
export async function isSignedByExpo(body: string, signature: string, secret: string): Promise<boolean> {
  const hex = /^sha1=([0-9a-f]{40})$/.exec(signature)?.[1];
  if (!secret || !hex) return false;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['verify']);
  const mac = new Uint8Array(hex.match(/../g)!.map((pair) => parseInt(pair, 16)));
  // verify() compares in constant time.
  return crypto.subtle.verify('HMAC', key, mac, enc.encode(body));
}

export function isPublishable(build: any): boolean {
  return (
    build?.platform === 'android' &&
    build.status === 'finished' &&
    build.metadata?.buildProfile === 'preview' &&
    typeof build.artifacts?.buildUrl === 'string'
  );
}

function reply(message: string, status: number): Response {
  return new Response(message, { status, headers: { 'Content-Type': 'text/plain' } });
}
