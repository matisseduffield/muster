// The App Store's product page header (iOS 27 and later): the wide looping video above the icon, kept in
// store/ios/header. fastlane does not know these, so this talks to the App Store Connect API itself.
// Run by the "iOS listing" workflow; the key comes from its secrets and is never written anywhere.
//   MODE=header-look    print the asset library's rules for the header, and what each version holds
//   MODE=header-send    upload header.mp4 and wait for Apple to finish reading it. Then, if a version is
//                       still open for changes, put it at the top of that version's page (it is reviewed with
//                       the version); if none is, send the video for review on its own
//   MODE=header-place   put an approved video (ASSET=<id>) on the newest version's page
// VERSION names the version to use when more than one is open.
import { readFileSync } from 'node:fs';
import { sign } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const { KEY_ID, ISSUER, BUNDLE, MODE = 'header-look', VERSION = '', ASSET = '' } = process.env;
const KEY = (process.env.KEY || '').replace(/\r/g, '');
const API = 'https://api.appstoreconnect.apple.com';
const FILE = path.join(here, 'header', 'header.mp4');
const SLOT = 'PRODUCT_PAGE_HEADER_ASSET';
// States in which a version's page can still be changed.
const OPEN = ['PREPARE_FOR_SUBMISSION', 'DEVELOPER_REJECTED', 'REJECTED', 'METADATA_REJECTED', 'INVALID_BINARY'];

const b64 = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' }) + '.' + b64({ iss: ISSUER, iat: now, exp: now + 900, aud: 'appstoreconnect-v1' });
  return head + '.' + sign('sha256', Buffer.from(head), { key: KEY, dsaEncoding: 'ieee-p1363' }).toString('base64url');
}
// One call. Returns the answer's JSON; a refusal is thrown with Apple's own words, unless `soft`.
async function call(method, url, body, soft) {
  const res = await fetch(url.startsWith('http') ? url : API + url, {
    method, headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const why = `${method} ${url} -> ${res.status} ${json?.errors ? JSON.stringify(json.errors) : text.slice(0, 600)}`;
    if (soft) { console.log('  refused: ' + why); return { refused: true, status: res.status, errors: json?.errors || [] }; }
    throw new Error(why);
  }
  return json;
}
const rel = (type, id) => ({ data: { type, id } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function app() {
  const found = await call('GET', `/v1/apps?filter[bundleId]=${BUNDLE}&fields[apps]=bundleId,name`);
  if (!found.data.length) throw new Error('No app with bundle ' + BUNDLE);
  return found.data[0].id;
}
async function versions(appId) {
  const got = await call('GET', `/v1/apps/${appId}/appStoreVersions?filter[platform]=IOS&limit=6`);
  return got.data.map((v) => ({ id: v.id, version: v.attributes.versionString, state: v.attributes.appVersionState || v.attributes.appStoreState }));
}
async function localizations(versionId) {
  const got = await call('GET', `/v1/appStoreVersions/${versionId}/appStoreVersionLocalizations?limit=50`);
  return got.data.map((l) => ({ id: l.id, locale: l.attributes.locale }));
}
async function placements(locId) {
  const got = await call('GET', `/v1/appStoreVersionLocalizations/${locId}/placements?filter[placementType]=${SLOT}&limit=10`, null, true);
  return got.refused ? [] : got.data;
}

async function look() {
  const appId = await app();
  const lib = await call('GET', `/v1/apps/${appId}/assetLibrary`, null, true);
  console.log('Asset library:', lib.refused ? 'not readable' : `${lib.data.type} ${lib.data.id}`);
  const ref = await call('GET', '/v1/appAssetLibraryRefData', null, true);
  if (!ref.refused) {
    // Only the lines about the header: the whole answer runs to thousands.
    const lines = JSON.stringify(ref, null, 1).split('\n');
    lines.forEach((l, i) => { if (l.includes('PRODUCT_PAGE_HEADER')) console.log('  ref: ' + lines.slice(Math.max(0, i - 6), i + 10).map((s) => s.trim()).join(' ')); });
  }
  for (const v of await versions(appId)) {
    console.log(`Version ${v.version}: ${v.state}`);
    for (const l of await localizations(v.id)) {
      for (const p of await placements(l.id)) console.log(`  ${l.locale}: header ${p.id} ${p.attributes.mediaType} ${p.attributes.state} ${p.attributes.stateDetails ? JSON.stringify(p.attributes.stateDetails) : ''}`);
    }
  }
  if (ASSET) { const a = await call('GET', `/v1/appAssetLibraryVideos/${ASSET}`, null, true); if (!a.refused) console.log('Video:', JSON.stringify(a.data.attributes)); }
  const subs = await call('GET', `/v1/apps/${appId}/reviewSubmissions?filter[platform]=IOS&limit=5`, null, true);
  if (!subs.refused) for (const s of subs.data) console.log(`Review submission ${s.id}: ${s.attributes.state} ${s.attributes.submittedDate || ''}`);
}

async function upload(appId) {
  const lib = await call('GET', `/v1/apps/${appId}/assetLibrary`);
  const bytes = readFileSync(FILE);
  const made = await call('POST', '/v1/appAssetLibraryVideos', { data: {
    type: 'appAssetLibraryVideos',
    attributes: { category: 'CREATIVE_ASSETS', fileName: 'muster-header.mp4', fileSize: bytes.length, referenceName: 'Muster header ' + new Date().toISOString().slice(0, 10) },
    relationships: { assetLibrary: rel(lib.data.type, lib.data.id) },
  } });
  const id = made.data.id;
  console.log(`Video ${id} reserved, ${bytes.length} bytes`);
  for (const op of made.data.attributes.uploadOperations || []) {
    // These go to Apple's storage, not the API: only the headers Apple lists, never the key.
    const headers = Object.fromEntries((op.requestHeaders || []).map((h) => [h.name, h.value]));
    const res = await fetch(op.url, { method: op.method, headers, body: bytes.subarray(op.offset, op.offset + op.length) });
    if (!res.ok) throw new Error(`Upload part at ${op.offset} -> ${res.status} ${(await res.text()).slice(0, 300)}`);
  }
  await call('PATCH', `/v1/appAssetLibraryVideos/${id}`, { data: { type: 'appAssetLibraryVideos', id, attributes: { uploaded: true } } });
  // Apple reads the file before it can be used: wait for that (a few seconds to a few minutes).
  let state = '';
  for (let i = 0; i < 60; i++) {
    const got = await call('GET', `/v1/appAssetLibraryVideos/${id}`);
    const a = got.data.attributes;
    if (a.state !== state) { state = a.state; console.log(`  state ${state}${a.stateDetails ? ' ' + JSON.stringify(a.stateDetails) : ''}`); }
    if (state === 'FAILED') throw new Error('Apple could not read the video: ' + JSON.stringify(a.stateDetails));
    if (!['AWAITING_UPLOAD', 'UPLOAD_COMPLETE', 'PROCESSING', 'COMPLETE'].includes(state)) break;
    await wait(10000);
  }
  // The still shown before it plays: everything filled in.
  await call('PATCH', `/v1/appAssetLibraryVideos/${id}`, { data: { type: 'appAssetLibraryVideos', id, attributes: { previewFrameTimeCode: '00:00:08:00' } } }, true);
  return id;
}

// Puts the video at the top of every language of one version's page. True when all took it.
async function place(versionId, videoId) {
  let ok = true;
  for (const l of await localizations(versionId)) {
    for (const p of await placements(l.id)) await call('DELETE', `/v1/appAssetLibraryPlacements/${p.id}`, null, true);
    const body = (group) => ({ data: {
      type: 'appAssetLibraryPlacements', attributes: { placementType: SLOT, ...(group ? { placementGroup: group } : {}) },
      relationships: { video: rel('appAssetLibraryVideos', videoId), appStoreVersionLocalization: rel('appStoreVersionLocalizations', l.id) },
    } });
    let got = await call('POST', '/v1/appAssetLibraryPlacements', body(), true);
    if (got.refused) got = await call('POST', '/v1/appAssetLibraryPlacements', body('PRODUCT_PAGE_HEADER'), true);
    if (got.refused) ok = false; else console.log(`  ${l.locale}: placed, ${got.data.attributes.state}`);
  }
  return ok;
}

// Sends the video for review by itself, with no app version.
async function submitAlone(appId, videoId) {
  const sub = await call('POST', '/v1/reviewSubmissions', { data: { type: 'reviewSubmissions', attributes: { platform: 'IOS' }, relationships: { app: rel('apps', appId) } } });
  await call('POST', '/v1/reviewSubmissionItems', { data: { type: 'reviewSubmissionItems', relationships: { reviewSubmission: rel('reviewSubmissions', sub.data.id), appAssetLibraryVideo: rel('appAssetLibraryVideos', videoId) } } });
  let got;
  for (let i = 0; i < 6; i++) {
    got = await call('PATCH', `/v1/reviewSubmissions/${sub.data.id}`, { data: { type: 'reviewSubmissions', id: sub.data.id, attributes: { submitted: true } } }, true);
    if (!got.refused) break;
    await wait(30000); // "still being read": try again shortly
  }
  if (got.refused) throw new Error('Apple did not take the video for review');
  console.log(`Sent for review on its own: submission ${sub.data.id}, ${got.data.attributes.state}`);
}

async function main() {
  for (const [k, v] of Object.entries({ KEY_ID, ISSUER, KEY, BUNDLE })) if (!v) throw new Error('Missing ' + k);
  if (MODE === 'header-look') return look();
  const appId = await app();
  const all = await versions(appId);
  const open = all.find((v) => OPEN.includes(v.state) && (!VERSION || v.version === VERSION));
  if (MODE === 'header-send') {
    const id = await upload(appId);
    console.log(`VIDEO ${id}`);
    if (open) {
      console.log(`Version ${open.version} is open (${open.state}): the header goes on its page.`);
      if (await place(open.id, id)) return;
      console.log('The open version would not take it: sending it for review on its own instead.');
    } else console.log('No version is open for changes: sending the video for review on its own.');
    return submitAlone(appId, id);
  }
  if (MODE === 'header-place') {
    if (!ASSET) throw new Error('Give the video id (ASSET).');
    const target = (VERSION && all.find((v) => v.version === VERSION)) || all[0];
    console.log(`Placing on ${target.version} (${target.state})`);
    if (!(await place(target.id, ASSET))) throw new Error('Not placed');
    return;
  }
  throw new Error('Unknown MODE ' + MODE);
}
main().catch((e) => { console.error(String(e.message || e)); process.exit(1); });
