import { createHmac } from 'crypto';
import worker, { isPublishable, isSignedByExpo } from './release';

const env = { EXPO_WEBHOOK_SECRET: 'test-secret', GITHUB_TOKEN: 'gh-token' };

const finishedPreview = {
  id: '345801c6-7211-47a1-8e76-baa7f9c9d6ee',
  platform: 'android',
  status: 'finished',
  artifacts: { buildUrl: 'https://expo.dev/artifacts/eas/abc.apk' },
  metadata: { buildProfile: 'preview', gitCommitHash: 'ed14b59aaaa', isGitWorkingTreeDirty: false },
  completedAt: '2026-12-06T11:10:00.000Z',
};

const sign = (body: string, secret = env.EXPO_WEBHOOK_SECRET) =>
  'sha1=' + createHmac('sha1', secret).update(body).digest('hex');

const post = (body: string, signature?: string) =>
  new Request('https://release.test/', {
    method: 'POST',
    body,
    headers: signature ? { 'expo-signature': signature } : {},
  });

afterEach(() => jest.restoreAllMocks());

test('accepts only the signature EAS would send', async () => {
  const body = JSON.stringify(finishedPreview);
  expect(await isSignedByExpo(body, sign(body), env.EXPO_WEBHOOK_SECRET)).toBe(true);
  expect(await isSignedByExpo(body, sign(body, 'other-secret'), env.EXPO_WEBHOOK_SECRET)).toBe(false);
  expect(await isSignedByExpo(body + ' ', sign(body), env.EXPO_WEBHOOK_SECRET)).toBe(false);
  expect(await isSignedByExpo(body, '', env.EXPO_WEBHOOK_SECRET)).toBe(false);
  expect(await isSignedByExpo(body, sign(body, ''), '')).toBe(false);
});

test('publishes only successful Android preview builds', () => {
  expect(isPublishable(finishedPreview)).toBe(true);
  expect(isPublishable({ ...finishedPreview, status: 'errored' })).toBe(false);
  expect(isPublishable({ ...finishedPreview, platform: 'ios' })).toBe(false);
  expect(isPublishable({ ...finishedPreview, metadata: { buildProfile: 'development' } })).toBe(false);
  expect(isPublishable({ ...finishedPreview, artifacts: {} })).toBe(false);
});

test('an unsigned request never reaches GitHub', async () => {
  const fetchSpy = jest.spyOn(global, 'fetch');
  const res = await worker.fetch(post(JSON.stringify(finishedPreview)), env);
  expect(res.status).toBe(401);
  expect(fetchSpy).not.toHaveBeenCalled();
});

test('a signed preview build triggers the release workflow', async () => {
  const fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  const body = JSON.stringify(finishedPreview);

  const res = await worker.fetch(post(body, sign(body)), env);

  expect(res.status).toBe(202);
  const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
  expect(url).toBe('https://api.github.com/repos/Kishalll/threat-lens/dispatches');
  expect(JSON.parse(init.body as string)).toEqual({
    event_type: 'preview-build',
    client_payload: {
      buildId: finishedPreview.id,
      apkUrl: finishedPreview.artifacts.buildUrl,
      commit: 'ed14b59aaaa',
      dirty: false,
      completedAt: finishedPreview.completedAt,
    },
  });
});

test('a signed build of another profile is acknowledged and ignored', async () => {
  const fetchSpy = jest.spyOn(global, 'fetch');
  const body = JSON.stringify({ ...finishedPreview, metadata: { buildProfile: 'development' } });
  const res = await worker.fetch(post(body, sign(body)), env);
  expect(res.status).toBe(200);
  expect(fetchSpy).not.toHaveBeenCalled();
});
