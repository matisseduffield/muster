// The iPhone app's copy of the page (scripts/ios-bundle.mjs): it loads, it has
// nothing in it for things the iPhone app doesn't have, and the website and the
// Android app still have all of theirs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const SCRIPT = path.join(ROOT, 'scripts/ios-bundle.mjs');
const load = () => import('file://' + SCRIPT.replace(/\\/g, '/'));
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

// Made once, by running the script as the build does.
const OUT = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'muster-ios-')), 'web');
test.after(() => fs.rmSync(path.dirname(OUT), { recursive: true, force: true }));
const made = () => {
  if (!fs.existsSync(OUT)) execFileSync(process.execPath, [SCRIPT, '--out', OUT], { stdio: 'pipe' });
  return OUT;
};

// Named in the sources of the website; never in the iPhone copy.
const ELSEWHERE = [
  'serviceWorker', 'sw.js', 'manifest.json', 'apple-touch-icon', 'apple-mobile-web-app', 'theme-color', 'og:title', 'noindex',
  'Get the Android app', 'getApp', 'Android', 'navigator.userAgent', 'location.hostname', 'location.origin',
  '__VERSION__', 'WEB_VERSION', 'document.title', 'lib.js?v=',
  'navigator.share', 'navigator.clipboard', 'Link copied', 'google.com/maps', 'geo:0,0',
  'planIcs', 'VCALENDAR', 'muster-plan.ics', 'createObjectURL', 'text/calendar',
  'pointer: coarse', 'module.exports', 'typeof self', 'if (!shell)', 'if (shell)',
  "type: 'watch'", 'watchList', 'sendWatch',
];

test('the script makes the iPhone copy and passes its own checks', async () => {
  const { check, KEEP } = await load();
  assert.deepEqual(check(made()), []);
  for (const file of KEEP) assert.ok(fs.existsSync(path.join(made(), file)), file);
});

test('only the files the iPhone app uses are in it', async () => {
  const { KEEP, LEAVE } = await load();
  const list = dir => fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter(e => e.isFile())
    .map(e => path.relative(dir, path.join(e.parentPath || e.path, e.name)).split(path.sep).join('/')).sort();
  assert.deepEqual(list(made()), [...KEEP].sort());
  // Every file of the website is accounted for, kept or left out.
  assert.deepEqual(list(WEB), [...KEEP, ...LEAVE].sort());
  for (const file of ['sw.js', 'manifest.json', 'icons/icon.svg']) assert.ok(LEAVE.includes(file), file);
});

test('each script in it parses, and lib.js still gives the page all it asks for', async () => {
  const { pageParts } = await load();
  const out = made();
  execFileSync(process.execPath, ['--check', path.join(out, 'lib.js')], { stdio: 'pipe' });
  const { scripts } = pageParts(read(out, 'index.html'));
  assert.equal(scripts.length, 1);
  const inline = path.join(path.dirname(out), 'inline.js');
  fs.writeFileSync(inline, scripts[0]);
  execFileSync(process.execPath, ['--check', inline], { stdio: 'pipe' });
  // The copy's lib.js has no Node export, so it is run the way the page runs it.
  const sandbox = {};
  vm.runInNewContext(read(out, 'lib.js'), sandbox);
  const lib = sandbox.Muster;
  assert.equal(lib.weekKey(new Date(2026, 10, 18, 12)), '2026-11-16');
  assert.equal(lib.clock(840), '2:00 pm');
  const asked = [...new Set([...scripts[0].matchAll(/\bL\.([A-Za-z]\w*)/g)].map(m => m[1]))];
  assert.ok(asked.length > 20);
  for (const name of asked) assert.ok(name in lib, `Muster.${name}`);
  // What was cut from it is what the page never asks for.
  for (const name of ['planIcs', 'weeks', 'watchList']) {
    assert.ok(!(name in lib), name);
    assert.equal(typeof require('../web/lib.js')[name], 'function', name);
  }
});

test('the page in it is whole: tags closed, files there, every element the script names', async () => {
  const { pageParts } = await load();
  const html = read(made(), 'index.html');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<\/script>\s*<\/body>\s*<\/html>\s*$/);
  const { scripts, markup, local } = pageParts(html);
  assert.deepEqual(local.sort(), ['fonts/hanken-grotesk-latin-ext.woff2', 'fonts/hanken-grotesk-latin.woff2', 'lib.js', 'oops.js']);
  const ids = [...markup.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const asked = [...scripts[0].matchAll(/getElementById\('([A-Za-z][\w-]*)'\)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(asked)].sort(), ['app', 'sheet', 'toast']);
  for (const id of asked) assert.ok(ids.includes(id), `#${id}`);
  // The screens the iPhone app has are all still drawn.
  for (const name of ['stageParts', 'drawStage', 'board', 'groupsSheet', 'claimSheet', 'meSheet', 'invitePage', 'planPage', 'newPage', 'groupPage', 'aboutPage', 'evePage']) {
    assert.match(scripts[0], new RegExp(`\\b${name}\\b`), name);
  }
  // Every action a button names has its code, and every form too.
  const acts = scripts[0].slice(scripts[0].indexOf('const acts = {'), scripts[0].indexOf('const forms = {'));
  for (const [, act] of scripts[0].matchAll(/data-act="(\w+)"/g)) assert.match(acts, new RegExp(`\\n    ${act}\\(`), `act ${act}`);
});

test('nothing for a thing the iPhone app lacks is in it, and the website still has it all', async () => {
  const { FORBIDDEN } = await load();
  const out = made();
  const copy = ['index.html', 'lib.js'].map(f => read(out, f)).join('\n');
  const source = ['index.html', 'lib.js', 'sw.js', 'manifest.json'].map(f => read(WEB, f)).join('\n');
  for (const word of ELSEWHERE) {
    assert.ok(!copy.toLowerCase().includes(word.toLowerCase()), `in the iPhone copy: ${word}`);
    assert.ok(source.includes(word), `gone from web/: ${word}`);
  }
  for (const [pattern, why] of FORBIDDEN) assert.doesNotMatch(copy, pattern, why);
  // The marks themselves stay in web/ and never reach the copy.
  assert.match(source, /\/\* ios:cut \*\//);
  assert.match(source, /<!-- ios:cut -->/);
  assert.doesNotMatch(copy, /\bios\b/i);
});

test('the copy talks to the app only in ways the app answers', async () => {
  const { messages, pageParts, SENDS, HEARS } = await load();
  const { sent, heard } = messages(pageParts(read(made(), 'index.html')).scripts[0]);
  const shell = read(ROOT, 'ios/Shell/Shell.swift'), swift = shell + read(ROOT, 'ios/App/App.swift');
  assert.deepEqual(sent, ['askNotifications', 'calendar', 'copy', 'haptic', 'hello', 'notify', 'openSettings', 'pushOff', 'pushToken', 'review', 'share', 'unsent']);
  assert.deepEqual(sent, [...SENDS].sort());
  for (const type of sent) assert.ok(swift.includes(`case "${type}":`), `the app has no answer for ${type}`);
  assert.deepEqual(heard, ['info', 'noMail', 'notifications', 'pushToken', 'wake']);
  assert.deepEqual(heard, [...HEARS].sort());
  for (const type of heard) assert.ok(swift.includes(`"type": "${type}"`), `the app never sends ${type}`);
  // And the app answers nothing the page does not send.
  // (The kinds of haptic are cases too, inside the haptic one: they are not messages.)
  const kinds = ['tick', 'ok', 'no'];
  for (const kind of kinds) assert.match(shell, new RegExp(`^ {12}case "${kind}": `, 'm'));
  const handled = [...swift.matchAll(/case ((?:"\w+"(?:, )?)+):/g)].flatMap(m => m[1].match(/\w+/g)).filter(t => !kinds.includes(t)).sort();
  assert.deepEqual(handled, sent);
  // What the app tells the page is what the page reads: the version, whether notifications
  // are allowed, that it takes pushes, and whether iOS refused it an address.
  const told = [...new Set([...shell.matchAll(/^\s+"(\w+)": /gm)].map(m => m[1]))].filter(k => !['html', 'png'].includes(k)).sort();
  assert.deepEqual(told, ['notifications', 'push', 'pushFailed', 'type', 'version']);
  assert.match(read(WEB, 'index.html'), /m\.push === 'a' \|\| m\.push === 'i'/);
  assert.match(read(WEB, 'index.html'), /shellRefused = m\.pushFailed === true/);
  // The iPhone app always says it takes pushes: a refused address is said apart, so the
  // New plans card stays on the page and says it can't be turned on right now.
  assert.match(shell, /static let push = "i"/);
  assert.doesNotMatch(shell, /if pushFailed \{ return false \}/);
  // An email link no mail app takes is told to the page, which shows the address to copy, on both.
  assert.match(shell, /guard !opened, url\.scheme == "mailto"[^\n]*\n\s*self\.send\(\["type": "noMail"\]\)/);
  assert.doesNotMatch(shell, /UIAlertController/);
  const android = read(ROOT, 'app/src/main/java/com/matisseduffield/muster/MainActivity.kt');
  assert.match(android, /if \(!opened && request\.url\.scheme == "mailto"\) send\(JSONObject\(\)\.put\("type", "noMail"\)\)/);
  assert.match(android, /"copy" ->/);
  assert.match(shell, /case "copy":\s*\n[^\n]*UIPasteboard\.general\.string = text/);
  // The share sheet's subject is given the public way (UIActivityItemSource), never by a
  // private key that a later iOS could drop.
  assert.doesNotMatch(swift, /setValue\(|forKey: "subject"/);
  assert.match(shell, /final class ShareText: NSObject, UIActivityItemSource/);
  assert.match(shell, /subjectForActivityType activityType: UIActivity\.ActivityType\?\) -> String \{ subject \}/);
  assert.match(shell, /activityItems: \[item\]/);
  assert.doesNotMatch(swift, /checkUpdate|installUpdate|"updates"|"platform"|androidplatform/);
  // Nor does it keep hooks for things it has none of: page dialogs, new windows, other apps' extras.
  assert.doesNotMatch(swift, /WKUIDelegate|uiDelegate|runJavaScript|createWebViewWith|UniformTypeIdentifiers|UTType|manifest|wasm|"blob"|onRestart|onReady|var info\b|var scripts\b|var answer\b|MediaPlayback/);
  // The kinds of file it serves are the kinds in the copy.
  const served = shell.match(/private static let types = \[([\s\S]*?)\]/)[1].match(/"(\w+)":/g).map(s => s.slice(1, -2)).sort();
  assert.deepEqual(served, ['html', 'js', 'png', 'txt', 'woff2']);
  // The Android app answers the same messages, so the page needs no test for which app it is in.
  const kotlin = read(ROOT, 'app/src/main/java/com/matisseduffield/muster/MainActivity.kt');
  for (const type of sent) assert.ok(kotlin.includes(`"${type}" ->`), `the Android app has no answer for ${type}`);
  // The list of groups to look in is the Android app's alone: the website's page sends it, the iPhone copy never does.
  const source = read(WEB, 'index.html');
  assert.match(source, /tell\(\{ type: 'watch', groups \}\)/);
  assert.ok(kotlin.includes('"watch" ->'));
  assert.doesNotMatch(swift, /"watch"/);
  // The push address: asked for only once notifications are allowed, sent as lower-case hex.
  assert.match(swift, /registerForRemoteNotifications\(\)/);
  assert.match(swift, /"%02x"/);
  // New plans off lets go of the address on both.
  assert.match(swift, /unregisterForRemoteNotifications\(\)/);
  assert.match(read(ROOT, 'app/src/main/java/com/matisseduffield/muster/Plans.kt'), /deleteToken\(\)/);
});

test('New plans opens its plan on both phones, by the same route as a reminder', () => {
  const app = read(ROOT, 'ios/App/App.swift'), kotlin = read(ROOT, 'app/src/main/java/com/matisseduffield/muster/MainActivity.kt');
  // A plan id is checked for its shape before it goes on the group's address.
  assert.match(app, /notification\["plan"\]/);
  assert.match(app, /\?plan=/);
  assert.match(kotlin, /\?plan=/);
  const page = read(WEB, 'index.html');
  assert.match(page, /q = new URLSearchParams\(location\.search\), p = q\.get\('plan'\), wk = q\.get\('week'\)/);
  // The weekly reminder goes the same way with its week, and opens that week's evenings.
  assert.match(page, /open: '\/g\/' \+ open\.g\.id, week: w \}/);
  assert.match(app, /notification\["week"\]/);
  assert.match(app, /\?week=/);
  assert.match(kotlin, /\?week=\$week/);
  assert.match(read(ROOT, 'ios/Shell/Shell.swift'), /content\.userInfo\["week"\] = week/);
  assert.match(read(ROOT, 'app/src/main/java/com/matisseduffield/muster/Reminders.kt'), /putExtra\(EXTRA_WEEK, it\)/);
  // The push entitlement is asked for, so the release check holds the signed app to it.
  assert.match(read(ROOT, 'ios/project.yml'), /aps-environment: production/);
});

test('the privacy manifest declares the one required-reason API the app uses', () => {
  // UserDefaults: App.swift notes once that the Thursday reminders of 1.x were taken off.
  const swift = read(ROOT, 'ios/App/App.swift') + read(ROOT, 'ios/Shell/Shell.swift') + read(ROOT, 'ios/App/Calendar.swift');
  assert.match(swift, /UserDefaults\.standard/);
  assert.match(read(ROOT, 'ios/App/PrivacyInfo.xcprivacy'), /NSPrivacyAccessedAPICategoryUserDefaults<\/string>\s*<key>NSPrivacyAccessedAPITypeReasons<\/key>\s*<array><string>CA92\.1<\/string><\/array>/);
  // None of the others (file timestamps, boot time, disk space, active keyboards).
  assert.doesNotMatch(swift, /creationDate|modificationDate|systemUptime|mach_absolute_time|volumeAvailableCapacity|activeInputModes/);
});

test('the iPhone project and both workflows bundle the copy, made first', () => {
  const project = read(ROOT, 'ios/project.yml');
  assert.match(project, /- path: bundle\/web\s+type: folder/);
  assert.doesNotMatch(project, /path: \.\.\/web/);
  for (const file of ['ios.yml', 'ios-release.yml']) {
    const flow = read(ROOT, '.github/workflows', file);
    const make = flow.search(/node scripts\/ios-bundle\.mjs\r?\n/), gen = flow.indexOf('xcodegen generate');
    assert.ok(make > 0 && make < gen, file);
    assert.match(flow, /ios-bundle\.mjs --check/);
  }
  assert.match(read(ROOT, '.gitignore'), /^ios\/bundle\/\r?$/m);
  // The Android app and the website still take web/ as it is.
  assert.match(read(ROOT, 'app/build.gradle.kts'), /assets\.srcDirs\("\.\.\/web"\)/);
  assert.match(read(ROOT, '.github/workflows/release.yml'), /cp -r web\/index\.html web\/lib\.js web\/oops\.js web\/sw\.js web\/manifest\.json web\/fonts web\/icons pub\/web\//);
});

test('a cut takes its own lines with it, or only its part of a line', async () => {
  const { strip } = await load();
  assert.equal(strip('a\n  /* ios:cut */\n  b\n  /* ios:end */\nc\n').text, 'a\nc\n');
  assert.equal(strip('a\r\n  /* ios:cut */\r\n  b\r\n  /* ios:end */\r\nc\r\n').text, 'a\r\nc\r\n');
  assert.equal(strip('  if (x/* ios:cut */ && y/* ios:end */) go();\n').text, '  if (x) go();\n');
  assert.equal(strip('  /* ios:cut */if (y) /* ios:end */go();\n').text, '  go();\n');
  assert.equal(strip('<p>a</p>\n<!-- ios:cut -->\n<p>b</p>\n<!-- ios:end -->\n<p>c</p>\n').text, '<p>a</p>\n<p>c</p>\n');
  assert.deepEqual(strip('nothing marked\n'), { text: 'nothing marked\n', cuts: 0 });
});

test('marks that do not pair up stop the build', async () => {
  const { strip } = await load();
  assert.throws(() => strip('a /* ios:cut */ b', 'x.js'), /x\.js:1: a cut with no end/);
  assert.throws(() => strip('a\n/* ios:end */', 'x.js'), /x\.js:2: an end with no cut/);
  assert.throws(() => strip('/* ios:cut */ a /* ios:cut */ b /* ios:end */'), /a cut inside the cut/);
  assert.throws(() => strip('/* ios:cut */ a <!-- ios:end -->'), /not the kind of mark/);
  assert.throws(() => strip('/* ios:cut */ a /* ios:end */ /* ios:end */'), /an end with no cut/);
  assert.throws(() => strip('/* ios:cut*/ a /* ios:end */'), /an end with no cut/);
  assert.throws(() => strip('a // ios:cut\nb'), /looks like a mark/);
  // A mark mistyped is never quietly left in the copy with what it was meant to cut.
  assert.throws(() => strip('/* iOS: cut */ a /* ios:end */'), /an end with no cut/);
  assert.throws(() => strip('/* ios : cut */ a\n'), /looks like a mark/);
  assert.throws(() => strip('<!-- IOS:END -->'), /looks like a mark/);
});

test('the check catches what the cut should have taken', async () => {
  const { check } = await load();
  const bad = path.join(path.dirname(made()), 'bad');
  fs.cpSync(made(), bad, { recursive: true });
  fs.copyFileSync(path.join(WEB, 'sw.js'), path.join(bad, 'sw.js'));
  fs.appendFileSync(path.join(bad, 'lib.js'), "\nfunction later() { if (!shell) navigator.share({}); }\n");
  const found = check(bad).join('\n');
  assert.match(found, /sw\.js: not a file the iPhone app should have/);
  assert.match(found, /lib\.js:\d+: "navigator\.share"/);
  assert.match(found, /lib\.js:\d+: "if \(!shell\)" \(a test for which edition this is\)/);
  // web/ itself, unmarked parts and all, is turned away.
  assert.ok(check(WEB).length > 40);
  assert.throws(() => execFileSync(process.execPath, [SCRIPT, '--check', WEB], { stdio: 'pipe' }));
});

test('the copy names only Muster\'s server and the page\'s links', async () => {
  const { check, HOSTS } = await load();
  const copy = ['index.html', 'lib.js'].map(f => read(made(), f)).join('\n');
  const found = [...new Set([...copy.matchAll(/https:\/\/([^\/\s"'`<>)]+)/g)].map(m => m[1]))].sort();
  assert.deepEqual(found, [...HOSTS].sort());
  assert.deepEqual(found, ['muster.teloone.au', 'teloone.au']);
  assert.doesNotMatch(copy, /http:\/\//);
  // Another address, a way of loading code, a new message, or a look at where the page is running, is turned away.
  const bad = path.join(path.dirname(made()), 'bad-host');
  fs.cpSync(made(), bad, { recursive: true });
  fs.appendFileSync(path.join(bad, 'lib.js'), "\nfetch('https://example.com/next.js').then(r => r.text()).then(t => new Function(t)());\nnew Worker('x.js');\nsetTimeout('go()', 1);\nif (navigator.userAgent) sessionStorage.x = 1;\nconst where = location.hostname;\n");
  fs.writeFileSync(path.join(bad, 'index.html'), read(made(), 'index.html').replace("tell({ type: 'hello' });", "tell({ type: 'hello' }); tell({ type: 'installUpdate' });"));
  const problems = check(bad).join('\n');
  assert.match(problems, /should not name: https:\/\/example\.com/);
  for (const word of ['Function(', 'Worker(', "setTimeout('", 'userAgent', 'sessionStorage', 'hostname', 'installUpdate']) assert.ok(problems.includes(`"${word}"`), word);
  // An address dropped from the page has to come off the list too.
  fs.writeFileSync(path.join(bad, 'lib.js'), read(made(), 'lib.js'));
  fs.writeFileSync(path.join(bad, 'index.html'), read(made(), 'index.html').replaceAll('https://teloone.au/', 'https://muster.teloone.au/'));
  assert.match(check(bad).join('\n'), /no longer names[^\n]*https:\/\/teloone\.au/);
});

test('the copy has none of the website\'s plumbing, and the sources still have all of it', () => {
  const page = read(made(), 'index.html');
  assert.match(page, /<script src="lib\.js"><\/script>/);
  assert.match(page, /^  const shell = window\.musterApp;$/m);
  assert.match(page, /^  const SITE = 'https:\/\/muster\.teloone\.au';$/m);
  assert.match(page, /^  const API = SITE;$/m);
  assert.match(page, /^    const v = appVersion;$/m);
  assert.match(page, /^    return tell\(\{ type: 'share', /m);
  assert.match(page, /^      return tell\(\{ type: 'calendar', /m);
  assert.doesNotMatch(page, /<meta name="theme-color"|<link rel=/);
  assert.match(page, /<base href="\/">/);
  assert.match(read(made(), 'lib.js'), /^  root\.Muster = factory\(\);\r?\n\}\)\(this, function \(\) \{\r?$/m);
  const source = read(WEB, 'index.html');
  assert.match(source, /<script src="lib\.js\?v=\d+"><\/script>/);
  assert.match(source, /navigator\.serviceWorker\.register\('\/sw\.js'\)/);
  assert.match(source, /<meta name="theme-color" content="#1B1A24">/);
  // In the iPhone copy a place opens Apple Maps; the website and the Android app open their own.
  assert.match(page, /^  const MAPS = 'maps:\/\/\?q=';$/m);
  assert.match(source, /<link rel="manifest" href="manifest\.json">/);
});

test('New plans is on the group page wherever the app takes pushes, and no shipped words speak of holding it back', async () => {
  const { check, FORBIDDEN } = await load();
  const source = read(WEB, 'index.html'), lib = read(WEB, 'lib.js'), copy = read(made(), 'index.html');
  // The card is drawn from the app's word (plansCard), never only when the server can send (pushKind).
  assert.match(source, /card = plansCard\(\)/);
  assert.match(source, /\$\{card \? `<section class="card remind" aria-labelledby="np-t">/);
  assert.match(copy, /Can't be turned on right now\./);
  assert.doesNotMatch(source, /\$\{pushKind\(\) \? `<section/);
  // The question about notifications is still asked only once New plans can be turned on.
  assert.match(source, /if \(\/\* ios:cut \*\/shell && \/\* ios:end \*\/pushKind\(\) && !ls\.get\('muster\.asked', false\)\)/);
  // No words about holding a feature back, in the website's and the Android app's files either.
  const held = FORBIDDEN.find(([, why]) => /held back/.test(why))[0];
  for (const text of [source, lib]) assert.doesNotMatch(text, held);
  // And the check turns such words away.
  const bad = path.join(path.dirname(made()), 'bad-words');
  fs.cpSync(made(), bad, { recursive: true });
  fs.appendFileSync(path.join(bad, 'lib.js'), '\n// the offer is hidden until the server can send\n');
  assert.match(check(bad).join('\n'), /offer is hidden/);
});

test('hide, report and the agreement are in every copy of the page', () => {
  const copy = read(made(), 'index.html'), source = read(WEB, 'index.html');
  for (const page of [copy, source]) {
    for (const name of ['personSheet', 'hiddenSheet', 'reportSheet', 'planReportSheet', 'noMailSheet', 'agreeSheet', 'agreeFirst']) assert.match(page, new RegExp(`\\b${name}\\b`), name);
    // Each asks before it acts: hiding and reporting have a step of their own, removing two taps.
    assert.match(page, /data-act="hideask" aria-label="Hide \$\{name\}">Hide</);
    assert.match(page, /data-act="reportask" aria-label="Report \$\{name\}">Report</);
    assert.match(page, /data-act="reportplan">Report this plan</);
    assert.match(page, /'Tap again to remove' : 'Remove from group'/);
    assert.match(page, /Report this group/);
    // The agreement links the terms and the privacy policy the About page links.
    assert.match(page, /<a class="link" href="https:\/\/teloone\.au\/apps\/muster\/terms\/" target="_blank" rel="noreferrer">Terms of use<\/a>/);
    assert.match(page, /<a class="link" href="https:\/\/teloone\.au\/apps\/muster\/privacy\/" target="_blank" rel="noreferrer">Privacy policy<\/a>/);
    // Hidden people are kept on the phone, and go with its address so their plans never notify it.
    assert.match(page, /ls\.set\('muster\.hidden', all\)/);
    assert.match(page, /hide: hiddenIn\(g\.id\) \}\)\);/);
    // The agreement says exactly who can remove what.
    assert.match(page, /Only whoever made a plan can delete it; we can remove groups and people who break these rules\./);
  }
  // Someone already in a group is never asked.
  assert.match(source, /if \(saved\.length && !ls\.get\('muster\.agreed', false\)\) ls\.set\('muster\.agreed', true\);/);
});
