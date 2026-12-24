import {
  authenticateUser,
  envString,
  isAdminUser,
  jsonResponse,
  readJsonBody,
} from './runtime.js';

const WINDOW_MS = 60_000;
const MAX_STATUS_REQUESTS = 12;
const MAX_START_REQUESTS = 1;
const buckets = new Map();
const OWNER = 'hilalaha1233203-tech';
const REPO = 'HJ-GROUPS-WEB';
const WORKFLOW = 'playwright.yml';
const REF = 'main';

function allowed(request) {
  const userAgent = String(request.headers.get('user-agent') || '');
  return !/bot|crawler|spider/i.test(userAgent);
}

function rateLimit(userId, action) {
  const now = Date.now();
  const key = String(userId) + ':' + action;
  const current = buckets.get(key);
  if (!current || now - current.startedAt >= WINDOW_MS) {
    buckets.set(key, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= (action === 'start' ? MAX_START_REQUESTS : MAX_STATUS_REQUESTS);
}

function githubHeaders(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: 'Bearer ' + token,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'HJ-GROUPS-Playwright-Control',
  };
}

async function github(path, token, init = {}) {
  return fetch('https://api.github.com' + path, {
    ...init,
    headers: { ...githubHeaders(token), ...(init.headers || {}) },
  });
}

function normalizeRun(run) {
  if (!run) return null;
  const created = Date.parse(run.created_at || '');
  const updated = Date.parse(run.updated_at || '');
  return {
    id: run.id,
    runNumber: run.run_number,
    status: run.status || 'unknown',
    conclusion: run.conclusion || null,
    htmlUrl: run.html_url || null,
    commitSha: run.head_sha || null,
    branch: run.head_branch || null,
    event: run.event || null,
    createdAt: run.created_at || null,
    updatedAt: run.updated_at || null,
    durationMs: Number.isFinite(created) && Number.isFinite(updated) && updated >= created
      ? updated - created
      : null,
  };
}

async function latestRun(token) {
  const response = await github(
    '/repos/' + OWNER + '/' + REPO + '/actions/workflows/' + WORKFLOW + '/runs?branch=' + REF + '&per_page=10',
    token,
  );
  if (!response.ok) throw new Error('GitHub workflow status could not be read.');
  const payload = await response.json();
  return payload.workflow_runs?.[0] || null;
}

async function runDetails(run, token) {
  if (!run?.id) return { run: null, tests: null, jobs: [], browserCoverage: [] };

  const jobsResponse = await github(
    '/repos/' + OWNER + '/' + REPO + '/actions/runs/' + encodeURIComponent(String(run.id)) + '/jobs?filter=latest&per_page=20',
    token,
  );
  const jobsPayload = jobsResponse.ok ? await jobsResponse.json() : { jobs: [] };
  const jobs = jobsPayload.jobs || [];
  const job = jobs[0];
  let logs = '';

  if (job?.id) {
    const logResponse = await github(
      '/repos/' + OWNER + '/' + REPO + '/actions/jobs/' + encodeURIComponent(String(job.id)) + '/logs',
      token,
    );
    if (logResponse.ok) logs = (await logResponse.text()).slice(-120_000);
  }

  const passed = logs.match(/(\d+) passed(?:,|\s|$)/i)?.[1];
  const failed = logs.match(/(\d+) failed(?:,|\s|$)/i)?.[1];
  const skipped = logs.match(/(\d+) skipped(?:,|\s|$)/i)?.[1];
  const flaky = logs.match(/(\d+) flaky(?:,|\s|$)/i)?.[1];
  const tests = passed || failed || skipped || flaky
    ? {
        passed: Number(passed || 0),
        failed: Number(failed || 0),
        skipped: Number(skipped || 0),
        flaky: Number(flaky || 0),
      }
    : null;

  return {
    run: normalizeRun(run),
    tests,
    jobs: jobs.map((item) => ({
      id: item.id, name: item.name, status: item.status, conclusion: item.conclusion,
      startedAt: item.started_at || null, completedAt: item.completed_at || null,
      steps: (item.steps || []).map((step) => ({ name: step.name, status: step.status, conclusion: step.conclusion, number: step.number })),
    })),
    browserCoverage: ['Chromium / Desktop Chrome', 'Admin mobile regression at 320–430px'],
    failureSummary: logs.split(/\r?\n/)
      .filter((line) => /(?:Error:|Expected:|Received:|Timeout \d+ms|tests\/(?:e2e|unit)\/|\d+ failed)/i.test(line))
      .slice(-14).join('\n').slice(0, 1800),
  };
}

export async function handleAdminPlaywright(request) {
  if (request.method !== 'POST') {
    return jsonResponse(request, 405, { error: 'Method not allowed' }, { Allow: 'POST' });
  }
  if (!allowed(request)) return jsonResponse(request, 403, { error: 'Forbidden' });

  const user = await authenticateUser(request);
  if (!user?.id) return jsonResponse(request, 401, { error: 'Unauthorized' });
  if (!isAdminUser(user)) return jsonResponse(request, 403, { error: 'Forbidden' });

  let body;
  try {
    body = await readJsonBody(request);
  } catch {
    return jsonResponse(request, 400, { error: 'Invalid JSON request' });
  }
  const action = body?.action === 'start' ? 'start' : body?.action === 'details' ? 'details' : 'status';
  if (!rateLimit(user.id, action)) {
    return jsonResponse(request, 429, { error: 'Playwright control is rate-limited. Please wait before trying again.' });
  }

  const token = envString('HJ_GITHUB_ACTIONS_TOKEN');
  if (!token) {
    return jsonResponse(request, 503, {
      status: 'not_configured',
      error: 'Playwright control is not configured. Add HJ_GITHUB_ACTIONS_TOKEN as a Cloudflare Pages Production secret.',
    });
  }

  try {
    const current = await latestRun(token);

    if (action === 'start') {
      if (current?.status && ['queued', 'in_progress', 'waiting', 'requested', 'pending'].includes(current.status)) {
        return jsonResponse(request, 200, {
          ok: true,
          status: 'already_running',
          ...(await runDetails(current, token)),
        });
      }

      const response = await github(
        '/repos/' + OWNER + '/' + REPO + '/actions/workflows/' + WORKFLOW + '/dispatches',
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: REF, inputs: { profile: 'safe' } }),
        },
      );
      if (response.status !== 204) {
        return jsonResponse(request, 502, {
          status: 'trigger_failed',
          error: 'GitHub rejected the Playwright workflow trigger.',
        });
      }

      return jsonResponse(request, 202, {
        ok: true,
        status: 'queued',
        repository: OWNER + '/' + REPO,
        workflow: WORKFLOW,
        ref: REF,
      });
    }

    if (action === 'details') {
      const runId = String(body?.runId || '');
      if (!/^\d{5,20}$/.test(runId)) return jsonResponse(request, 400, { error: 'Invalid Playwright run id.' });
      const runResponse = await github('/repos/' + OWNER + '/' + REPO + '/actions/runs/' + encodeURIComponent(runId), token);
      if (!runResponse.ok) return jsonResponse(request, 404, { error: 'Playwright run was not found.' });
      return jsonResponse(request, 200, { ok: true, ...(await runDetails(await runResponse.json(), token)) });
    }
    const historyResponse = await github('/repos/' + OWNER + '/' + REPO + '/actions/workflows/' + WORKFLOW + '/runs?branch=' + REF + '&per_page=10', token);
    const historyPayload = historyResponse.ok ? await historyResponse.json() : { workflow_runs: [] };
    return jsonResponse(request, 200, {
      ok: true, repository: OWNER + '/' + REPO, workflow: WORKFLOW, ref: REF,
      history: (historyPayload.workflow_runs || []).map(normalizeRun),
      ...(await runDetails(current, token)),
    });
  } catch (error) {
    return jsonResponse(request, 502, {
      error: 'Playwright control failed.',
      detail: String(error?.message || error).slice(0, 240),
    });
  }
}
