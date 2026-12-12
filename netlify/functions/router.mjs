import {getStore} from '@netlify/blobs';
import {randomInt} from 'node:crypto';

export const config = {path: ['/api/start', '/api/finish', '/api/router-status']};
const groups = ['A', 'B', 'C', 'D'];
const limit = 55;
const minimumMs = 30000;

function assignment(raw) {
  if (!raw) return null;
  // Earlier deployments stored only the letter, without a start timestamp.
  if (groups.includes(raw)) return {group: raw, started: null};
  return JSON.parse(raw);
}

export async function handle(path, data, store, now = Date.now()) {
  if (!data || typeof data.token !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.token)) {
    return {invalid: true};
  }

  const key = 'assign/' + data.token;
  const prior = assignment(await store.get(key));
  if (path === '/api/finish' && (!prior || prior.group !== data.group)) return {matched: false};
  if (prior) {
    const receipt = 'returned/' + prior.group + '/' + data.token;
    const firstFinish = 'first-finish/' + data.token;
    if (await store.get(receipt) !== null) {
      return path === '/api/finish' ? {matched: true, counted: true} : {done: true, counted: true};
    }
    if (path === '/api/finish') {
      // Freeze the first matched return before deciding; a later retry cannot qualify it.
      await store.set(firstFinish, String(now), {onlyIfNew: true});
      const first = Number(await store.get(firstFinish));
      const counted = prior.started === null || first - prior.started >= minimumMs;
      if (counted) await store.set(receipt, '1');
      return {matched: true, counted};
    }
    const savedFinish = await store.get(firstFinish);
    if (savedFinish !== null) {
      const counted = prior.started === null || Number(savedFinish) - prior.started >= minimumMs;
      if (counted) await store.set(receipt, '1');
      return {done: true, counted};
    }
  }

  const counts = await Promise.all(groups.map(async group => {
    const list = await store.list({prefix: 'returned/' + group + '/'});
    return list.blobs.length;
  }));
  const open = groups.filter((group, index) => counts[index] < limit);
  if (!open.length) return {closed: true};
  if (prior) return open.includes(prior.group) ? {group: prior.group} : {renew: true};

  const record = {group: open[randomInt(open.length)], started: now};
  await store.set(key, JSON.stringify(record), {onlyIfNew: true});
  return {group: assignment(await store.get(key)).group};
}

export default async function router(req) {
  const path = new URL(req.url).pathname;
  const headers = {'Cache-Control': 'no-store'};
  if (path === '/api/router-status' && req.method === 'GET') {
    return Response.json({router: 'timed-v3', limitPerGroup: limit, minimumSecondsInclusive: minimumMs / 1000}, {headers});
  }
  if (req.method !== 'POST' || !['/api/start','/api/finish'].includes(path)) {
    return new Response(null, {status: 405, headers});
  }
  try {
    const store = getStore({name: 'ad-study-55-v1', consistency: 'strong'});
    const result = await handle(path, await req.json(), store);
    return Response.json(result, {status: result.invalid ? 400 : 200, headers});
  } catch {
    return new Response('Unavailable', {status: 503, headers});
  }
}
